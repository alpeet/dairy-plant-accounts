/**
 * Prarambha Account & Stock Management — WhatsApp invoice delivery
 * ===============================================================
 * Orchestrates one invoice notification through the official Cloud API and
 * records every step so the UI can show honest state:
 *
 *   not_sent → pending → accepted → sent → delivered → read
 *                    ↘ failed / skipped / blocked
 *
 * Rules enforced here (not in the UI):
 *   - only finalized sales are sendable (never draft/cancelled/deleted);
 *   - a party must be enabled, consented and have a valid WhatsApp number;
 *   - `UNIQUE(invoice_id, notification_type)` makes a second send of the same
 *     finalized invoice impossible — the duplicate is refused, not queued;
 *   - "accepted" is NOT "delivered". Delivered/read only ever arrive from a
 *     signed webhook (or the explicit Refresh status action).
 *
 * The accounting tables are read, never written, by this module.
 */

const { getSettings } = require('./settings');
const wa = require('./whatsapp');
const documents = require('./documents');

const NOTIFICATION_TYPE = 'invoice';

function getSaleForWhatsApp(db, invoiceId) {
    return db.prepare(
        `SELECT s.id, s.invoice_no, s.date, s.party_id, s.grand_total, s.status,
                p.name AS party_name, p.phone AS party_phone,
                p.whatsapp_number, p.whatsapp_country_code, p.whatsapp_enabled,
                p.whatsapp_consent, p.preferred_language
         FROM sales s
         LEFT JOIN parties p ON p.id = s.party_id
         WHERE s.id = ?`
    ).get(invoiceId);
}

function getDelivery(db, invoiceId, type = NOTIFICATION_TYPE) {
    return db.prepare(
        'SELECT * FROM whatsapp_deliveries WHERE invoice_id = ? AND notification_type = ?'
    ).get(invoiceId, type);
}

function getDeliveryById(db, id) {
    return db.prepare('SELECT * FROM whatsapp_deliveries WHERE id = ?').get(id);
}

/** Insert a delivery row once; later calls keep the original row. */
function ensureDelivery(db, { invoiceId, partyId, toNumber, language, templateName, status = 'not_sent' }) {
    db.prepare(
        `INSERT OR IGNORE INTO whatsapp_deliveries
            (invoice_id, notification_type, party_id, to_number, language, template_name, status)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(invoiceId, NOTIFICATION_TYPE, partyId || null, toNumber || '', language || 'en',
        templateName || '', status);
    return getDelivery(db, invoiceId);
}

/**
 * Record why a message was not sent. Never overwrites a successful delivery.
 */
function recordSkip(db, invoiceId, { partyId, toNumber, language, templateName, reason, status = 'skipped' }) {
    ensureDelivery(db, { invoiceId, partyId, toNumber, language, templateName });
    db.prepare(
        `UPDATE whatsapp_deliveries
            SET status = ?, error_code = NULL, error_message = ?, updated_at = datetime('now','localtime')
          WHERE invoice_id = ? AND notification_type = ? AND status NOT IN ('pending','accepted','sent','delivered','read')`
    ).run(status, String(reason || '').slice(0, 500), invoiceId, NOTIFICATION_TYPE);
    return getDelivery(db, invoiceId);
}

function logAttempt(db, deliveryId, attemptNo, { outcome, httpStatus, wamid, errorCode, errorMessage }) {
    db.prepare(
        `INSERT INTO whatsapp_attempts
            (delivery_id, attempt_no, outcome, http_status, wamid, error_code, error_message)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(deliveryId, attemptNo, outcome, httpStatus || null, wamid || null,
        errorCode || null, errorMessage ? String(errorMessage).slice(0, 1000) : null);
}

/**
 * Send one invoice to its party.
 *
 * @param {object} db
 * @param {object} opts
 * @param {number} opts.invoice_id
 * @param {Buffer|string} [opts.pdfBuffer]  PDF bytes, or base64 (from the renderer IPC)
 * @param {string} [opts.language]          'en' | 'ne' (defaults to the party's preference)
 * @param {boolean} [opts.manual]           operator pressed the button: allowed
 *                                          even when auto-send is off, and may
 *                                          retry a failed delivery
 * @param {Function} [opts.fetchImpl]       injected fetch for tests
 * @param {object} [opts.settings]          pre-loaded settings (tests / batch)
 */
async function sendInvoice(db, opts = {}) {
    const invoiceId = Number(opts.invoice_id);
    if (!invoiceId) return { success: false, error: 'A valid invoice is required' };

    const settings = opts.settings || getSettings(db);
    const manual = !!opts.manual;

    if (!manual && String(settings.wa_auto_send || '') !== '1') {
        return { success: false, skipped: true, reason: 'Automatic WhatsApp sending is turned off in Settings' };
    }

    let sale;
    try {
        sale = getSaleForWhatsApp(db, invoiceId);
    } catch (e) {
        return { success: false, error: `Could not read the invoice: ${e.message}` };
    }
    if (!sale) return { success: false, error: 'Invoice not found' };

    const language = wa.normalizeLanguage(opts.language || sale.preferred_language || 'en');
    const normalized = wa.normalizeWhatsAppNumber(sale.whatsapp_number, sale.whatsapp_country_code);
    const tplName = wa.templateName(settings);

    // 1. Never send a draft / cancelled / deleted document.
    if (!wa.isFinalizedSaleStatus(sale.status)) {
        return {
            success: false,
            skipped: true,
            reason: `Invoice ${sale.invoice_no} is ${sale.status} — only a finalized invoice can be sent`,
            delivery: recordSkip(db, invoiceId, {
                partyId: sale.party_id, toNumber: normalized.e164 || '', language, templateName: tplName,
                reason: `Invoice status is ${sale.status}`, status: 'blocked'
            })
        };
    }

    // 2. Existing delivery: refuse a duplicate unless this is the documented
    //    retry of a failed message.
    const existing = getDelivery(db, invoiceId);
    if (existing) {
        if (wa.isSentState(existing.status)) {
            return {
                success: false,
                duplicate: true,
                reason: `Invoice ${sale.invoice_no} was already sent on ${existing.created_at} (status: ${existing.status})`,
                delivery: existing
            };
        }
        if (existing.status === 'failed' && !manual) {
            return {
                success: false,
                skipped: true,
                reason: `The previous attempt for invoice ${sale.invoice_no} failed. Use the Retry action to send it again.`,
                delivery: existing
            };
        }
    }

    // 3. Party eligibility — a registered phone number is not a WhatsApp number.
    if (!normalized.ok) {
        return {
            success: false, skipped: true,
            reason: normalized.reason,
            delivery: recordSkip(db, invoiceId, {
                partyId: sale.party_id, toNumber: '', language, templateName: tplName,
                reason: normalized.reason
            })
        };
    }
    if (String(sale.whatsapp_enabled || '0') !== '1') {
        const reason = `WhatsApp notifications are turned off for ${sale.party_name || 'this party'}`;
        return {
            success: false, skipped: true, reason,
            delivery: recordSkip(db, invoiceId, {
                partyId: sale.party_id, toNumber: normalized.e164, language, templateName: tplName, reason
            })
        };
    }
    if (String(sale.whatsapp_consent || '') !== 'granted') {
        const reason = `No WhatsApp consent recorded for ${sale.party_name || 'this party'} (consent: ${sale.whatsapp_consent || 'not set'})`;
        return {
            success: false, skipped: true, reason,
            delivery: recordSkip(db, invoiceId, {
                partyId: sale.party_id, toNumber: normalized.e164, language, templateName: tplName,
                reason, status: 'blocked'
            })
        };
    }

    // 4. Configuration must be complete before we touch the network.
    if (String(settings.wa_enabled || '') !== '1') {
        const reason = 'WhatsApp sending is turned off in Settings → WhatsApp';
        return {
            success: false, skipped: true, reason,
            delivery: recordSkip(db, invoiceId, {
                partyId: sale.party_id, toNumber: normalized.e164, language, templateName: tplName, reason
            })
        };
    }
    if (!String(settings.wa_phone_number_id || '').trim() || !String(settings.wa_access_token || '').trim()) {
        const reason = 'WhatsApp is not configured: add the Phone Number ID and access token in Settings → WhatsApp';
        return {
            success: false, skipped: true, reason,
            delivery: recordSkip(db, invoiceId, {
                partyId: sale.party_id, toNumber: normalized.e164, language, templateName: tplName,
                reason, status: 'blocked'
            })
        };
    }

    // 5. PDF attachment.
    let pdfBuffer = opts.pdfBuffer;
    if (typeof pdfBuffer === 'string') pdfBuffer = Buffer.from(pdfBuffer, 'base64');
    if (!pdfBuffer || !pdfBuffer.length) {
        return { success: false, error: 'The invoice PDF could not be prepared, so nothing was sent.' };
    }

    const businessName = String(settings.business_name || 'Prarambha Account & Stock Management');
    const message = wa.renderInvoiceMessage(settings, {
        partyName: sale.party_name,
        invoiceNo: sale.invoice_no,
        date: sale.date,
        amount: sale.grand_total,
        businessName,
        language
    });

    // 6. Claim the send in one transaction (row + attempt), then go to network.
    const delivery = ensureDelivery(db, {
        invoiceId, partyId: sale.party_id, toNumber: normalized.e164,
        language, templateName: tplName, status: 'not_sent'
    });
    const attemptNo = (delivery.attempts || 0) + 1;
    db.prepare(
        `UPDATE whatsapp_deliveries
            SET status = 'pending', to_number = ?, language = ?, template_name = ?, party_id = ?,
                attempts = ?, error_code = NULL, error_message = ?, updated_at = datetime('now','localtime')
          WHERE id = ?`
    ).run(normalized.e164, language, tplName, sale.party_id || null, attemptNo, '', delivery.id);

    const filename = `Invoice-${String(sale.invoice_no || invoiceId).replace(/[^\w-]+/g, '_')}.pdf`;
    try {
        const sent = await wa.sendInvoiceTemplate(settings, {
            to: normalized.e164,
            message,
            pdfBuffer,
            filename,
            fetchImpl: opts.fetchImpl
        });

        db.prepare(
            `UPDATE whatsapp_deliveries
                SET status = 'accepted', wamid = ?, error_code = NULL, error_message = NULL,
                    updated_at = datetime('now','localtime')
              WHERE id = ?`
        ).run(sent.wamid, delivery.id);
        logAttempt(db, delivery.id, attemptNo, { outcome: 'accepted', httpStatus: sent.httpStatus, wamid: sent.wamid });

        // The invoice PDF was generated and shared: record it in the same
        // ORIGINAL / COPY OF ORIGINAL print log as a print or PDF export.
        try {
            documents.logDocumentPrint(db, {
                docType: 'sales_invoice', docId: invoiceId, docNo: sale.invoice_no || '',
                userId: opts.userId || null, outputKind: 'whatsapp'
            });
        } catch (e) { /* a print-log failure must never undo a sent invoice */ }

        return {
            success: true,
            accepted: true,
            wamid: sent.wamid,
            // Deliberately not "delivered": only the webhook can say that.
            status: 'accepted',
            delivery: getDeliveryById(db, delivery.id),
            message
        };
    } catch (err) {
        const code = err && err.code ? String(err.code) : null;
        const messageText = err && err.message ? err.message : 'Unknown WhatsApp API error';
        db.prepare(
            `UPDATE whatsapp_deliveries
                SET status = 'failed', error_code = ?, error_message = ?,
                    failed_at = datetime('now','localtime'), updated_at = datetime('now','localtime')
              WHERE id = ?`
        ).run(code, messageText.slice(0, 1000), delivery.id);
        logAttempt(db, delivery.id, attemptNo, {
            outcome: 'failed', httpStatus: err && err.httpStatus, errorCode: code, errorMessage: messageText
        });
        return { success: false, error: messageText, errorCode: code, delivery: getDeliveryById(db, delivery.id) };
    }
}

/** A retry is just a manual send of a failed delivery. */
async function retryDelivery(db, opts = {}) {
    const existing = opts.delivery_id
        ? getDeliveryById(db, Number(opts.delivery_id))
        : getDelivery(db, Number(opts.invoice_id));
    if (!existing) return { success: false, error: 'No WhatsApp delivery found for this invoice' };
    if (existing.status !== 'failed' && existing.status !== 'skipped') {
        return { success: false, error: `Only a failed or skipped delivery can be retried (current: ${existing.status})` };
    }
    return sendInvoice(db, { ...opts, invoice_id: existing.invoice_id, manual: true });
}

/**
 * Apply one webhook status event. Returns { applied, reason }.
 */
function applyWebhookEvent(db, event, { rawPayload = null } = {}) {
    if (!event || !event.wamid || !event.status) return { applied: false, reason: 'incomplete event' };

    // Store every event (append-only audit of what Meta actually told us).
    try {
        db.prepare(
            `INSERT OR IGNORE INTO whatsapp_events (wamid, event_type, status, event_key, payload)
             VALUES (?, ?, ?, ?, ?)`
        ).run(event.wamid, 'status', event.status, event.eventKey || null,
            rawPayload ? JSON.stringify(rawPayload).slice(0, 20000) : null);
    } catch (e) {
        // A duplicate event key is expected on webhook retries.
    }

    const delivery = db.prepare('SELECT * FROM whatsapp_deliveries WHERE wamid = ?').get(event.wamid);
    if (!delivery) return { applied: false, reason: 'no delivery matches this message id' };
    if (!wa.shouldApplyStatus(delivery.status, event.status)) {
        return { applied: false, reason: `status ${event.status} does not advance ${delivery.status}` };
    }

    const sets = ['status = ?', "updated_at = datetime('now','localtime')"];
    const params = [event.status];
    if (event.status === 'failed') {
        sets.push('error_code = ?', 'error_message = ?', "failed_at = datetime('now','localtime')");
        params.push(event.errorCode || null, event.errorMessage || 'Delivery failed');
    } else if (event.status === 'sent') {
        sets.push("sent_at = COALESCE(sent_at, datetime('now','localtime'))");
    } else if (event.status === 'delivered') {
        sets.push("delivered_at = COALESCE(delivered_at, datetime('now','localtime'))");
    } else if (event.status === 'read') {
        sets.push("read_at = COALESCE(read_at, datetime('now','localtime'))");
    }
    params.push(delivery.id);
    db.prepare(`UPDATE whatsapp_deliveries SET ${sets.join(', ')} WHERE id = ?`).run(...params);
    return { applied: true, status: event.status, deliveryId: delivery.id };
}

/** Explicit "Refresh status" (Graph GET). Never used to claim delivery on its own. */
async function refreshStatus(db, { delivery_id, fetchImpl } = {}) {
    const delivery = getDeliveryById(db, Number(delivery_id));
    if (!delivery) return { success: false, error: 'Delivery not found' };
    if (!delivery.wamid) return { success: false, error: 'This message has no WhatsApp message id yet' };
    try {
        const settings = getSettings(db);
        const remote = await wa.fetchMessageStatus(settings, delivery.wamid, { fetchImpl });
        if (!remote.status) return { success: false, error: 'The WhatsApp API returned no status' };
        const applied = applyWebhookEvent(db, {
            wamid: delivery.wamid,
            status: remote.status,
            errorCode: remote.errorCode,
            errorMessage: remote.errorMessage,
            eventKey: `${delivery.wamid}:refresh:${Date.now()}`
        });
        return { success: true, data: { remote, applied, delivery: getDeliveryById(db, delivery.id) } };
    } catch (err) {
        return { success: false, error: err.message };
    }
}

/** Deliveries for one invoice (invoice detail panel). */
function listForInvoice(db, invoiceId) {
    return db.prepare(
        `SELECT * FROM whatsapp_deliveries WHERE invoice_id = ? ORDER BY id DESC`
    ).all(invoiceId);
}

/**
 * Delivery history / report rows.
 * `from_date`/`to_date` compare the INVOICE date (a BS string), which is what
 * the operator filters by everywhere else in the app.
 */
function listDeliveries(db, filters = {}) {
    const where = [];
    const params = [];
    if (filters.invoice_id) { where.push('d.invoice_id = ?'); params.push(Number(filters.invoice_id)); }
    if (filters.status) { where.push('d.status = ?'); params.push(String(filters.status)); }
    if (filters.party_id) { where.push('d.party_id = ?'); params.push(Number(filters.party_id)); }
    if (filters.from_date) { where.push('s.date >= ?'); params.push(String(filters.from_date)); }
    if (filters.to_date) { where.push('s.date <= ?'); params.push(String(filters.to_date)); }
    if (filters.invoice_no) { where.push('s.invoice_no LIKE ?'); params.push(`%${String(filters.invoice_no)}%`); }
    if (filters.failed_only) { where.push("d.status IN ('failed','blocked')"); }
    const limit = Math.min(Math.max(parseInt(filters.limit, 10) || 500, 1), 5000);

    return db.prepare(
        `SELECT d.*, s.invoice_no, s.date AS invoice_date, s.grand_total, s.status AS invoice_status,
                p.name AS party_name
           FROM whatsapp_deliveries d
           LEFT JOIN sales s ON s.id = d.invoice_id
           LEFT JOIN parties p ON p.id = d.party_id
          ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
          ORDER BY d.id DESC
          LIMIT ${limit}`
    ).all(...params);
}

/** Counts for the report summary. */
function deliverySummary(db, filters = {}) {
    const rows = listDeliveries(db, { ...filters, limit: 5000 });
    const summary = {
        total: rows.length,
        not_sent: 0, pending: 0, accepted: 0, sent: 0, delivered: 0, read: 0,
        failed: 0, skipped: 0, blocked: 0
    };
    for (const row of rows) {
        if (summary[row.status] != null) summary[row.status] += 1;
    }
    summary.sent_total = summary.accepted + summary.sent + summary.delivered + summary.read;
    // Meta bills per delivered message; accepted-but-not-delivered is not billed.
    summary.billable_delivered = summary.delivered + summary.read;
    return summary;
}

/** Preview used by the invoice panel before sending. */
function previewForInvoice(db, invoiceId, language) {
    const settings = getSettings(db);
    const sale = getSaleForWhatsApp(db, invoiceId);
    if (!sale) return null;
    const normalized = wa.normalizeWhatsAppNumber(sale.whatsapp_number, sale.whatsapp_country_code);
    const message = wa.renderInvoiceMessage(settings, {
        partyName: sale.party_name,
        invoiceNo: sale.invoice_no,
        date: sale.date,
        amount: sale.grand_total,
        businessName: settings.business_name || 'Prarambha Account & Stock Management',
        language: language || sale.preferred_language || 'en'
    });
    return {
        invoice: sale,
        to: normalized.e164,
        number_ok: normalized.ok,
        number_reason: normalized.reason,
        enabled: String(sale.whatsapp_enabled || '0') === '1',
        consent: sale.whatsapp_consent || '',
        language: message.language,
        message,
        delivery: getDelivery(db, invoiceId),
        settings_ready: String(settings.wa_enabled || '') === '1'
            && !!String(settings.wa_phone_number_id || '').trim()
            && !!String(settings.wa_access_token || '').trim()
            && !!String(settings.wa_template_name || '').trim()
    };
}

module.exports = {
    NOTIFICATION_TYPE,
    getSaleForWhatsApp,
    getDelivery,
    getDeliveryById,
    ensureDelivery,
    recordSkip,
    sendInvoice,
    retryDelivery,
    applyWebhookEvent,
    refreshStatus,
    listForInvoice,
    listDeliveries,
    deliverySummary,
    previewForInvoice
};
