/**
 * Prarambha Account & Stock Management — WhatsApp Business Cloud API
 * ==================================================================
 * Official Meta WhatsApp Business Platform (Cloud API) only. There is no
 * browser automation, WhatsApp Web scripting or unofficial gateway here: every
 * message is a pre-approved template sent from the business phone number.
 *
 * This module holds the pure/transport pieces:
 *   - E.164 number normalisation (country code defaults to Nepal, +977)
 *   - template parameter rendering (English / Nepali)
 *   - Graph API calls (media upload + template message)
 *   - webhook signature verification and status-event parsing
 *
 * Database bookkeeping (idempotency, attempts, webhook state) lives in
 * ./whatsapp_delivery.js. Nothing here writes a credential to a log.
 */

const DEFAULT_GRAPH_BASE = 'https://graph.facebook.com';
const DEFAULT_API_VERSION = 'v21.0';
const DEFAULT_COUNTRY_CODE = '+977';

// Document statuses that must never be sent: a draft has not been issued yet,
// and a cancelled/deleted/void invoice is not a valid tax document.
const NON_SENDABLE_STATUSES = new Set(['draft', 'cancelled', 'canceled', 'deleted', 'void']);

// Status ranking so a late "sent" webhook can never overwrite "read".
const STATUS_RANK = {
    not_sent: 0,
    skipped: 0,
    blocked: 0,
    pending: 1,
    accepted: 2,
    sent: 3,
    delivered: 4,
    read: 5
};

const SENT_STATES = new Set(['pending', 'accepted', 'sent', 'delivered', 'read']);

/** A sale whose status is draft/cancelled may not be sent. */
function isFinalizedSaleStatus(status) {
    return !NON_SENDABLE_STATUSES.has(String(status || '').toLowerCase());
}

function isSentState(status) {
    return SENT_STATES.has(String(status || ''));
}

/**
 * Normalise a party's phone number to E.164 for the Cloud API.
 *
 * @param {string} rawNumber  what the operator typed (e.g. "984-1234567")
 * @param {string} countryCode dialling code, "+977" by default
 * @returns {{ok: boolean, e164: string, reason: string}}
 */
function normalizeWhatsAppNumber(rawNumber, countryCode = DEFAULT_COUNTRY_CODE) {
    const raw = String(rawNumber == null ? '' : rawNumber).trim();
    if (!raw) return { ok: false, e164: '', reason: 'No WhatsApp number on file' };

    const cc = String(countryCode || DEFAULT_COUNTRY_CODE).replace(/\D/g, '');
    if (!cc) return { ok: false, e164: '', reason: 'Country code is missing' };

    const hadPlus = raw.startsWith('+');
    let digits = raw.replace(/\D/g, '');
    if (!digits) return { ok: false, e164: '', reason: 'The number has no digits' };

    if (!hadPlus) {
        if (digits.startsWith('00')) {
            digits = digits.slice(2);
        } else if (digits.startsWith(cc) && digits.length >= cc.length + 8) {
            // Already written with the country code (9779812345678).
        } else {
            digits = digits.replace(/^0+/, '');
            digits = cc + digits;
        }
    }

    if (digits.length < 8 || digits.length > 15) {
        return { ok: false, e164: '', reason: 'A WhatsApp number must have 8–15 digits including the country code' };
    }

    if (cc === '977') {
        const local = digits.slice(3);
        if (digits.length !== 13 || !/^9[78]\d{8}$/.test(local)) {
            return {
                ok: false,
                e164: '',
                reason: 'A Nepali mobile number has 10 digits and starts with 97 or 98'
            };
        }
    }

    return { ok: true, e164: '+' + digits, reason: '' };
}

/** Format an amount for a template parameter (no currency symbol: it is in the copy). */
function formatAmount(value) {
    const n = Number(value || 0);
    return n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/**
 * The approved template body, rendered locally so the operator can see exactly
 * what the customer will receive. The parameter ORDER is the contract with the
 * template approved in Meta Business Manager:
 *
 *   {{1}} party name   {{2}} invoice number   {{3}} invoice date
 *   {{4}} amount       {{5}} business name
 */
const INVOICE_COPY = {
    en: {
        title: 'Invoice',
        body: p => `Dear ${p.party_name},\n\nPlease find attached invoice ${p.invoice_no} dated ${p.date} for NPR ${p.amount}.\n\nThank you,\n${p.business_name}`
    },
    ne: {
        title: 'बिजक',
        body: p => `नमस्ते ${p.party_name},\n\nतपाईंको बिजक नं. ${p.invoice_no} (मिति ${p.date}), रकम रु. ${p.amount} संलग्न छ।\n\nधन्यवाद,\n${p.business_name}`
    }
};

function normalizeLanguage(language) {
    const l = String(language || '').trim().toLowerCase();
    if (l === 'ne' || l === 'nepali' || l === 'np') return 'ne';
    return 'en';
}

function templateLanguageCode(settings, language) {
    const lang = normalizeLanguage(language);
    if (lang === 'ne') return String(settings.wa_template_lang_ne || 'ne').trim() || 'ne';
    return String(settings.wa_template_lang_en || 'en_US').trim() || 'en_US';
}

function templateName(settings) {
    return String(settings.wa_template_name || 'invoice_delivery').trim() || 'invoice_delivery';
}

/**
 * Values that go into the approved template, in the documented order.
 */
function buildTemplateParams({ partyName, invoiceNo, date, amount, businessName }) {
    return [
        String(partyName || 'Customer'),
        String(invoiceNo || ''),
        String(date || ''),
        formatAmount(amount),
        String(businessName || '')
    ];
}

/** Render the message the customer will see (preview + delivery history). */
function renderInvoiceMessage(settings, { partyName, invoiceNo, date, amount, businessName, language }) {
    const lang = normalizeLanguage(language);
    const params = buildTemplateParams({ partyName, invoiceNo, date, amount, businessName });
    const copy = INVOICE_COPY[lang] || INVOICE_COPY.en;
    return {
        language: lang,
        languageCode: templateLanguageCode(settings, lang),
        templateName: templateName(settings),
        headerText: copy.title,
        bodyText: copy.body({
            party_name: params[0],
            invoice_no: params[1],
            date: params[2],
            amount: params[3],
            business_name: params[4]
        }),
        bodyParams: params
    };
}

function graphBase(settings) {
    return String(settings.wa_graph_base || DEFAULT_GRAPH_BASE).replace(/\/+$/, '');
}

function apiVersion(settings) {
    return String(settings.wa_api_version || DEFAULT_API_VERSION).trim() || DEFAULT_API_VERSION;
}

function graphUrl(settings, pathName) {
    return `${graphBase(settings)}/${apiVersion(settings)}${pathName}`;
}

class WhatsAppError extends Error {
    constructor(message, { httpStatus = null, code = null } = {}) {
        super(message);
        this.name = 'WhatsAppError';
        this.httpStatus = httpStatus;
        this.code = code;
    }
}

async function readJson(response) {
    try {
        return await response.json();
    } catch (e) {
        return null;
    }
}

function errorFromGraph(json, httpStatus) {
    const err = json && json.error ? json.error : {};
    const details = err.error_data && err.error_data.details ? err.error_data.details : '';
    const message = [err.message || 'The WhatsApp API rejected the message', details]
        .filter(Boolean).join(' — ');
    return new WhatsAppError(message, {
        httpStatus,
        code: err.code != null ? String(err.code) : null
    });
}

/**
 * Upload the invoice PDF as WhatsApp media. Media ids are valid for 30 days;
 * we upload per send so a retry never depends on an expired id.
 */
async function uploadDocument(settings, { pdfBuffer, filename, fetchImpl }) {
    const doFetch = fetchImpl || globalThis.fetch;
    if (typeof doFetch !== 'function') throw new WhatsAppError('This runtime has no fetch() for the WhatsApp API');
    if (!pdfBuffer || !pdfBuffer.length) throw new WhatsAppError('The invoice PDF could not be prepared');

    const phoneNumberId = String(settings.wa_phone_number_id || '').trim();
    if (!phoneNumberId) throw new WhatsAppError('WhatsApp Phone Number ID is not configured (Settings → WhatsApp)');
    const token = String(settings.wa_access_token || '').trim();
    if (!token) throw new WhatsAppError('WhatsApp access token is not configured (Settings → WhatsApp)');

    const form = new FormData();
    form.append('messaging_product', 'whatsapp');
    form.append('type', 'application/pdf');
    form.append('file', new Blob([pdfBuffer], { type: 'application/pdf' }), filename || 'invoice.pdf');

    const response = await doFetch(graphUrl(settings, `/${encodeURIComponent(phoneNumberId)}/media`), {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: form
    });
    const json = await readJson(response);
    if (!response.ok || !json || !json.id) throw errorFromGraph(json, response.status);
    return json.id;
}

/**
 * Send the approved template with a DOCUMENT header (the invoice PDF) and body
 * parameters. Returns the WhatsApp message id (wamid) — accepted, not delivered.
 */
async function sendInvoiceTemplate(settings, { to, message, pdfBuffer, filename, fetchImpl }) {
    const doFetch = fetchImpl || globalThis.fetch;
    const phoneNumberId = String(settings.wa_phone_number_id || '').trim();
    if (!phoneNumberId) throw new WhatsAppError('WhatsApp Phone Number ID is not configured (Settings → WhatsApp)');
    const token = String(settings.wa_access_token || '').trim();
    if (!token) throw new WhatsAppError('WhatsApp access token is not configured (Settings → WhatsApp)');

    const mediaId = await uploadDocument(settings, { pdfBuffer, filename, fetchImpl: doFetch });

    const payload = {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: String(to || '').replace(/\D/g, ''),
        type: 'template',
        template: {
            name: message.templateName,
            language: { code: message.languageCode },
            components: [
                {
                    type: 'header',
                    parameters: [
                        { type: 'document', document: { id: mediaId, filename: filename || 'invoice.pdf' } }
                    ]
                },
                {
                    type: 'body',
                    parameters: message.bodyParams.map(text => ({ type: 'text', text }))
                }
            ]
        }
    };

    const response = await doFetch(graphUrl(settings, `/${encodeURIComponent(phoneNumberId)}/messages`), {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify(payload)
    });
    const json = await readJson(response);
    if (!response.ok || !json) throw errorFromGraph(json, response.status);
    const wamid = json.messages && json.messages[0] ? json.messages[0].id : null;
    if (!wamid) throw new WhatsAppError('The WhatsApp API did not return a message id', { httpStatus: response.status });
    return { wamid, httpStatus: response.status };
}

/**
 * Ask the Graph API for the current status of a message. Used only by the
 * manual "Refresh status" action — a webhook remains the authoritative source.
 */
async function fetchMessageStatus(settings, wamid, { fetchImpl } = {}) {
    const doFetch = fetchImpl || globalThis.fetch;
    const token = String(settings.wa_access_token || '').trim();
    if (!token) throw new WhatsAppError('WhatsApp access token is not configured (Settings → WhatsApp)');
    const response = await doFetch(
        graphUrl(settings, `/${encodeURIComponent(wamid)}?fields=status,errors`),
        { method: 'GET', headers: { Authorization: `Bearer ${token}` } }
    );
    const json = await readJson(response);
    if (!response.ok || !json) throw errorFromGraph(json, response.status);
    const err = Array.isArray(json.errors) ? json.errors[0] : null;
    return {
        status: json.status ? String(json.status).toLowerCase() : null,
        errorCode: err && err.code != null ? String(err.code) : null,
        errorMessage: err ? (err.title || err.message || null) : null
    };
}

/**
 * Constant-time comparison of the Meta webhook signature
 * (`X-Hub-Signature-256: sha256=<hex>` over the RAW request body).
 */
function verifyWebhookSignature(rawBody, signatureHeader, appSecret) {
    const secret = String(appSecret || '');
    const header = String(signatureHeader || '');
    if (!secret || !header) return false;
    const crypto = require('crypto');
    const expected = 'sha256=' + crypto.createHmac('sha256', secret).update(rawBody || Buffer.alloc(0)).digest('hex');
    const a = Buffer.from(expected, 'utf8');
    const b = Buffer.from(header.trim(), 'utf8');
    if (a.length !== b.length) return false;
    try {
        return crypto.timingSafeEqual(a, b);
    } catch (e) {
        return false;
    }
}

/**
 * Flatten a Cloud API webhook payload into delivery-status events.
 * Inbound customer messages are ignored: this app sends invoices, it does not
 * run a chat inbox.
 */
function parseWebhookEvents(payload) {
    const events = [];
    const entries = (payload && Array.isArray(payload.entry)) ? payload.entry : [];
    for (const entry of entries) {
        const changes = Array.isArray(entry.changes) ? entry.changes : [];
        for (const change of changes) {
            const value = change && change.value ? change.value : {};
            const statuses = Array.isArray(value.statuses) ? value.statuses : [];
            for (const st of statuses) {
                const status = String(st.status || '').toLowerCase();
                const mapped = ['sent', 'delivered', 'read', 'failed'].includes(status) ? status : null;
                if (!mapped || !st.id) continue;
                const err = Array.isArray(st.errors) && st.errors.length ? st.errors[0] : null;
                events.push({
                    wamid: String(st.id),
                    status: mapped,
                    timestamp: st.timestamp != null ? String(st.timestamp) : '',
                    recipientId: st.recipient_id ? String(st.recipient_id) : null,
                    errorCode: err && err.code != null ? String(err.code) : null,
                    errorMessage: err ? (err.title || err.message || null) : null,
                    eventKey: `${st.id}:${mapped}:${st.timestamp != null ? st.timestamp : ''}`
                });
            }
        }
    }
    return events;
}

/**
 * Decide whether an incoming status may replace the stored one.
 * A late duplicate "sent" must not erase "read"; a failure after delivery is
 * accepted because Meta can revoke a message.
 */
function shouldApplyStatus(currentStatus, incomingStatus) {
    const current = String(currentStatus || 'not_sent');
    const incoming = String(incomingStatus || '');
    if (!incoming) return false;
    if (incoming === 'failed') {
        return current !== 'failed';
    }
    const currentRank = STATUS_RANK[current] != null ? STATUS_RANK[current] : 0;
    const incomingRank = STATUS_RANK[incoming] != null ? STATUS_RANK[incoming] : 0;
    return incomingRank > currentRank;
}

module.exports = {
    DEFAULT_COUNTRY_CODE,
    DEFAULT_API_VERSION,
    NON_SENDABLE_STATUSES,
    SENT_STATES,
    WhatsAppError,
    isFinalizedSaleStatus,
    isSentState,
    normalizeWhatsAppNumber,
    normalizeLanguage,
    formatAmount,
    templateLanguageCode,
    templateName,
    buildTemplateParams,
    renderInvoiceMessage,
    graphUrl,
    uploadDocument,
    sendInvoiceTemplate,
    fetchMessageStatus,
    verifyWebhookSignature,
    parseWebhookEvents,
    shouldApplyStatus
};
