/**
 * WhatsApp Invoice Delivery — UI
 * ==============================
 * Talks only to the desktop IPC handlers (main.js), which own the access token
 * and the PDF renderer. Nothing here stores or logs a credential.
 *
 * The status vocabulary is deliberately honest:
 *   accepted = Meta queued the message.
 *   sent / delivered / read = a signed webhook said so.
 */

const WA_STATUS_META = {
    not_sent: { label: 'Not sent', color: 'var(--text-light)' },
    pending: { label: 'Sending…', color: 'var(--warning)' },
    accepted: { label: 'Accepted by Meta', color: 'var(--info)' },
    sent: { label: 'Sent', color: 'var(--info)' },
    delivered: { label: 'Delivered', color: 'var(--accent)' },
    read: { label: 'Read', color: 'var(--accent)' },
    failed: { label: 'Failed', color: 'var(--danger)' },
    skipped: { label: 'Skipped', color: 'var(--text-light)' },
    blocked: { label: 'Blocked', color: 'var(--danger)' }
};

const _waLanguage = {};

function waStatusLabel(status) {
    return (WA_STATUS_META[status] || {}).label || 'Not sent';
}

function waStatusBadge(status) {
    const key = String(status || 'not_sent');
    const meta = WA_STATUS_META[key] || WA_STATUS_META.not_sent;
    return `<span class="badge" style="background:transparent;border:1px solid ${meta.color};color:${meta.color};font-size:11px">${escapeHtml(meta.label)}</span>`;
}

/** The invoice PDF attached to the WhatsApp message (same print stylesheet). */
function waInvoiceHtml(sale, settings) {
    const businessName = settings.business_name || 'Prarambha Account & Stock Management';
    const items = Array.isArray(sale.items) ? sale.items : [];
    return `
        <div class="header">
            <h1>${escapeHtml(businessName)}</h1>
            <p>${escapeHtml(settings.business_address || '')}</p>
            <p>${escapeHtml(settings.business_phone || '')}${settings.business_pan ? ' | PAN: ' + escapeHtml(settings.business_pan) : ''}</p>
            <h2 style="margin-top:10px;font-size:16px">SALE INVOICE</h2>
        </div>
        <div style="display:flex;justify-content:space-between;margin:10px 0">
            <div>
                <p><strong>Invoice No:</strong> ${escapeHtml(sale.invoice_no)}</p>
                <p><strong>Date:</strong> ${escapeHtml(sale.date)}</p>
                <p><strong>Status:</strong> ${escapeHtml(String(sale.status || '').toUpperCase())}</p>
            </div>
            <div>
                <p><strong>Party:</strong> ${escapeHtml(sale.party_name || '')}</p>
                <p>${escapeHtml(sale.party_address || '')}</p>
                <p>${escapeHtml(sale.party_phone || '')}</p>
            </div>
        </div>
        <table>
            <thead>
                <tr>
                    <th>#</th>
                    <th>Product</th>
                    <th class="text-right">Qty</th>
                    <th>Unit</th>
                    <th class="text-right">Rate</th>
                    <th class="text-right">Amount</th>
                </tr>
            </thead>
            <tbody>
                ${items.map((item, i) => `
                    <tr>
                        <td>${i + 1}</td>
                        <td>${escapeHtml(item.product_name)}</td>
                        <td class="text-right">${formatNumber(item.quantity)}</td>
                        <td>${escapeHtml(item.unit)}</td>
                        <td class="text-right">${formatCurrency(item.rate)}</td>
                        <td class="text-right">${formatCurrency(item.amount)}</td>
                    </tr>
                `).join('')}
            </tbody>
        </table>
        <div class="summary">
            <div class="summary-row"><span>Subtotal:</span><span>${formatCurrency(sale.subtotal)}</span></div>
            ${sale.discount > 0 ? `<div class="summary-row"><span>Discount:</span><span>-${formatCurrency(sale.discount)}</span></div>` : ''}
            <div class="summary-row" style="font-weight:700;font-size:14px"><span>Grand Total:</span><span>${formatCurrency(sale.grand_total)}</span></div>
            <div class="summary-row"><span>Paid:</span><span>${formatCurrency(sale.paid_amount)}</span></div>
            <div class="summary-row"><span>Outstanding:</span><span>${formatCurrency(Math.max(0, (sale.outstanding_amount != null ? sale.outstanding_amount : (sale.grand_total - sale.paid_amount))))}</span></div>
        </div>
        ${sale.notes ? `<p><strong>Notes:</strong> ${escapeHtml(sale.notes)}</p>` : ''}
        <div class="footer">
            <div>Sent from ${escapeHtml(businessName)}</div>
            <div class="signature">Authorized Signature</div>
        </div>
    `;
}

// ============================================================
// Invoice panel (inside the sale detail modal)
// ============================================================

async function waRenderPanel(invoiceId) {
    const box = document.getElementById('waPanelBody');
    if (!box) return;
    box.innerHTML = '<p style="font-size:12px;color:var(--text-light)">Loading WhatsApp status…</p>';

    const [previewRes, deliveriesRes] = await Promise.all([
        window.api.previewWhatsApp({ invoice_id: invoiceId }),
        window.api.getWhatsAppDeliveries({ invoice_id: invoiceId })
    ]);

    const preview = previewRes && previewRes.success ? previewRes.data : null;
    const deliveries = (deliveriesRes && deliveriesRes.success && Array.isArray(deliveriesRes.data))
        ? deliveriesRes.data : [];
    const latest = deliveries[0] || (preview && preview.delivery) || null;
    const lang = _waLanguage[invoiceId] || (preview ? preview.language : 'en');

    if (!preview) {
        box.innerHTML = '<p style="font-size:12px;color:var(--danger)">WhatsApp preview is unavailable here (desktop app required for PDF invoices).</p>';
        return;
    }

    const problems = [];
    if (!preview.number_ok) problems.push(preview.number_reason);
    if (!preview.enabled) problems.push('WhatsApp notifications are turned off for this party');
    if (preview.consent !== 'granted') problems.push(`No consent recorded (consent: ${preview.consent || 'not set'})`);
    if (!preview.settings_ready) problems.push('WhatsApp is not fully configured in Settings → WhatsApp');

    const canSend = problems.length === 0 && !['pending', 'accepted', 'sent', 'delivered', 'read'].includes(latest && latest.status);
    const canRetry = latest && (latest.status === 'failed' || latest.status === 'skipped');

    box.innerHTML = `
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;font-size:12px;margin-bottom:10px">
            <div><strong>Number:</strong> ${escapeHtml(preview.to || '(none)')}</div>
            <div><strong>Status:</strong> ${waStatusBadge(latest ? latest.status : 'not_sent')}</div>
            <div><strong>Party language:</strong> ${preview.language === 'ne' ? 'Nepali' : 'English'}</div>
            <div><strong>Consent:</strong> ${escapeHtml(preview.consent || 'not set')}</div>
            ${latest && latest.wamid ? `<div style="grid-column:1/-1"><strong>Message ID:</strong> <code style="font-size:11px">${escapeHtml(latest.wamid)}</code></div>` : ''}
            ${latest && latest.error_message ? `<div style="grid-column:1/-1;color:var(--danger)"><strong>Reason:</strong> ${escapeHtml(latest.error_message)}</div>` : ''}
        </div>
        ${problems.length ? `<div style="font-size:12px;color:var(--warning);margin-bottom:10px">${problems.map(p => '• ' + escapeHtml(p)).join('<br>')}</div>` : ''}
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:10px">
            <select class="form-control" style="max-width:150px" onchange="waSetLanguage(${invoiceId}, this.value)">
                <option value="en" ${lang === 'en' ? 'selected' : ''}>English</option>
                <option value="ne" ${lang === 'ne' ? 'selected' : ''}>नेपाली</option>
            </select>
            <button class="btn btn-success btn-sm" onclick="waSendInvoice(${invoiceId})" ${canSend ? '' : 'disabled'}>💬 Send via WhatsApp</button>
            ${canRetry ? `<button class="btn btn-warning btn-sm" onclick="waRetryInvoice(${invoiceId})">🔁 Retry</button>` : ''}
            ${latest && latest.wamid ? `<button class="btn btn-secondary btn-sm" onclick="waRefreshStatus(${invoiceId}, ${latest.id})">🔄 Refresh status</button>` : ''}
        </div>
        <details style="font-size:12px">
            <summary style="cursor:pointer;color:var(--primary)">Preview the message the customer receives</summary>
            <pre style="white-space:pre-wrap;background:var(--bg);border:1px solid var(--border);border-radius:6px;padding:8px;margin-top:6px;font-family:inherit">${escapeHtml(preview.message ? preview.message.bodyText : '')}</pre>
        </details>
        <p style="font-size:11px;color:var(--text-light);margin-top:8px">
            “Accepted by Meta” only means the Cloud API queued the message. Delivered / Read appear after Meta sends a signed webhook.
        </p>
    `;
}

function waSetLanguage(invoiceId, language) {
    _waLanguage[invoiceId] = language === 'ne' ? 'ne' : 'en';
    waRenderPanel(invoiceId);
}

async function waInvoiceHtmlFor(invoiceId) {
    const saleRes = await window.api.getSale(invoiceId);
    if (!saleRes || !saleRes.success || !saleRes.data) return null;
    const settings = await getSettingsCached();
    return waInvoiceHtml(saleRes.data, settings);
}

async function waSendInvoice(invoiceId) {
    const html = await waInvoiceHtmlFor(invoiceId);
    if (!html) { showToast('Invoice not found', 'error'); return; }
    const res = await window.api.sendWhatsAppInvoice({
        invoice_id: invoiceId,
        html,
        language: _waLanguage[invoiceId],
        manual: true
    });
    if (res && res.success) {
        showToast('💬 Meta accepted the invoice. Delivery status will update from the webhook.', 'success');
    } else {
        showToast(`WhatsApp: ${(res && (res.reason || res.error)) || 'send failed'}`, 'error');
    }
    waRenderPanel(invoiceId);
    if (typeof renderSales === 'function') renderSales();
}

async function waRetryInvoice(invoiceId) {
    const html = await waInvoiceHtmlFor(invoiceId);
    if (!html) { showToast('Invoice not found', 'error'); return; }
    const res = await window.api.retryWhatsAppDelivery({
        invoice_id: invoiceId,
        html,
        language: _waLanguage[invoiceId]
    });
    if (res && res.success) showToast('🔁 Retry accepted by Meta', 'success');
    else showToast(`WhatsApp: ${(res && (res.reason || res.error)) || 'retry failed'}`, 'error');
    waRenderPanel(invoiceId);
    if (typeof renderSales === 'function') renderSales();
}

async function waRefreshStatus(invoiceId, deliveryId) {
    const res = await window.api.refreshWhatsAppStatus({ delivery_id: deliveryId });
    if (res && res.success) showToast('Status refreshed from the WhatsApp API');
    else showToast(`WhatsApp: ${(res && res.error) || 'could not refresh'}`, 'error');
    waRenderPanel(invoiceId);
}

/**
 * Called right after a sale is saved. Never throws into the save path: the
 * invoice is already committed, and WhatsApp must not affect accounting.
 */
async function waAutoSendAfterSave(invoiceId) {
    if (!invoiceId) return;
    try {
        const settings = await getSettingsCached();
        if (String(settings.wa_auto_send || '') !== '1') return;
        const html = await waInvoiceHtmlFor(invoiceId);
        if (!html) return;
        const res = await window.api.sendWhatsAppInvoice({
            invoice_id: invoiceId,
            html,
            manual: false
        });
        if (res && res.success) {
            showToast('💬 Invoice accepted by WhatsApp — delivery status will update from the webhook.', 'success');
        } else if (res && (res.reason || res.error)) {
            showToast(`WhatsApp: ${res.reason || res.error}`, 'error');
        }
    } catch (e) {
        console.error('WhatsApp auto-send skipped:', e.message);
    }
}

// ============================================================
// WhatsApp notification report
// ============================================================

function showWhatsAppReport() {
    if (!window.api || typeof window.api.getWhatsAppReport !== 'function') {
        showToast('The WhatsApp report is not available here', 'error');
        return;
    }
    showModal(`
        <div class="modal-header">
            <h2>💬 WhatsApp Invoice Delivery Report</h2>
            <button class="close-btn" onclick="closeModal()">&times;</button>
        </div>
        <div class="modal-body" style="max-height:74vh;overflow-y:auto">
            <div class="filter-bar" style="margin-bottom:12px">
                <div class="form-group">
                    <label>From (BS)</label>
                    <input type="text" class="form-control" id="waReportFrom" placeholder="2083-01-01">
                </div>
                <div class="form-group">
                    <label>To (BS)</label>
                    <input type="text" class="form-control" id="waReportTo" placeholder="2083-12-32">
                </div>
                <div class="form-group">
                    <label>Invoice No.</label>
                    <input type="text" class="form-control" id="waReportInvoice" placeholder="INV-...">
                </div>
                <div class="form-group">
                    <label>Status</label>
                    <select class="form-control" id="waReportStatus">
                        <option value="">All</option>
                        <option value="failed">Failed only</option>
                        <option value="blocked">Blocked (no consent/number)</option>
                        <option value="accepted">Accepted</option>
                        <option value="sent">Sent</option>
                        <option value="delivered">Delivered</option>
                        <option value="read">Read</option>
                        <option value="skipped">Skipped</option>
                    </select>
                </div>
                <div class="form-group">
                    <label>&nbsp;</label>
                    <button class="btn btn-primary btn-sm" onclick="waLoadReport()">Apply</button>
                </div>
            </div>
            <div id="waReportBody"></div>
        </div>
        <div class="modal-footer">
            <button class="btn btn-secondary" onclick="closeModal()">Close</button>
            <button class="btn btn-info" onclick="waPrintReport()">🖨 Print</button>
        </div>
    `);
    waLoadReport();
}

let _waReportRows = [];

async function waLoadReport() {
    const body = document.getElementById('waReportBody');
    if (!body) return;
    body.innerHTML = '<p style="font-size:13px;color:var(--text-light)">Loading…</p>';

    const filters = {
        from_date: (document.getElementById('waReportFrom')?.value || '').trim(),
        to_date: (document.getElementById('waReportTo')?.value || '').trim(),
        invoice_no: (document.getElementById('waReportInvoice')?.value || '').trim(),
        status: (document.getElementById('waReportStatus')?.value || '').trim()
    };
    const res = await window.api.getWhatsAppReport(filters);
    if (!res || !res.success) {
        body.innerHTML = `<p style="color:var(--danger)">Could not load the report: ${escapeHtml((res && res.error) || 'unknown error')}</p>`;
        return;
    }
    const rows = Array.isArray(res.data.rows) ? res.data.rows : [];
    const summary = res.data.summary || {};
    _waReportRows = rows;

    body.innerHTML = `
        <div class="ledger-summary" style="margin-bottom:12px">
            <div class="ledger-stat"><div class="stat-label">Rows</div><div class="stat-value">${summary.total || 0}</div></div>
            <div class="ledger-stat"><div class="stat-label">Accepted</div><div class="stat-value">${summary.accepted || 0}</div></div>
            <div class="ledger-stat"><div class="stat-label">Delivered / Read</div><div class="stat-value positive">${(summary.delivered || 0) + (summary.read || 0)}</div></div>
            <div class="ledger-stat"><div class="stat-label">Failed / Blocked</div><div class="stat-value negative">${(summary.failed || 0) + (summary.blocked || 0)}</div></div>
            <div class="ledger-stat"><div class="stat-label">Not sent / Skipped</div><div class="stat-value">${(summary.not_sent || 0) + (summary.skipped || 0)}</div></div>
        </div>
        <div class="table-container" style="max-height:44vh;overflow-y:auto">
            <table>
                <thead>
                    <tr>
                        <th>Invoice</th><th>Date</th><th>Party</th><th>Number</th>
                        <th>Lang</th><th>Status</th><th class="text-right">Attempts</th>
                        <th>Last update</th><th>Reason / error</th>
                    </tr>
                </thead>
                <tbody>
                    ${rows.length === 0
                        ? '<tr><td colspan="9" style="text-align:center;padding:22px;color:var(--text-light)">No WhatsApp deliveries in this range</td></tr>'
                        : rows.map(r => `
                            <tr>
                                <td><strong>${escapeHtml(r.invoice_no || '(deleted)')}</strong></td>
                                <td>${escapeHtml(r.invoice_date || '')}</td>
                                <td>${escapeHtml(r.party_name || '-')}</td>
                                <td style="font-size:12px">${escapeHtml(r.to_number || '-')}</td>
                                <td>${r.language === 'ne' ? 'NE' : 'EN'}</td>
                                <td>${waStatusBadge(r.status)}</td>
                                <td class="text-right">${r.attempts || 0}</td>
                                <td style="font-size:11px">${escapeHtml(String(r.updated_at || '').replace('T', ' '))}</td>
                                <td style="font-size:11px;color:var(--danger)">${escapeHtml(r.error_message || '')}</td>
                            </tr>
                        `).join('')}
                </tbody>
            </table>
        </div>
        <p style="font-size:11px;color:var(--text-light);margin-top:8px">
            Meta bills utility messages per delivered message, so “Delivered + Read” is the billable count.
        </p>
    `;
}

function waPrintReport() {
    if (!_waReportRows.length) { showToast('Nothing to print — apply a filter first', 'error'); return; }
    const html = `
        <div class="header">
            <h1>WhatsApp Invoice Delivery Report</h1>
            <p>${new Date().toLocaleDateString('en-GB')}</p>
        </div>
        <table>
            <thead><tr><th>Invoice</th><th>Date</th><th>Party</th><th>Number</th><th>Status</th><th class="text-right">Attempts</th><th>Reason / error</th></tr></thead>
            <tbody>
                ${_waReportRows.map(r => `
                    <tr>
                        <td>${escapeHtml(r.invoice_no || '(deleted)')}</td>
                        <td>${escapeHtml(r.invoice_date || '')}</td>
                        <td>${escapeHtml(r.party_name || '-')}</td>
                        <td>${escapeHtml(r.to_number || '-')}</td>
                        <td>${escapeHtml(waStatusLabel(r.status))}</td>
                        <td class="text-right">${r.attempts || 0}</td>
                        <td>${escapeHtml(r.error_message || '')}</td>
                    </tr>
                `).join('')}
            </tbody>
        </table>
    `;
    printHTML(html);
}

window.waStatusLabel = waStatusLabel;
window.waStatusBadge = waStatusBadge;
window.waRenderPanel = waRenderPanel;
window.waSetLanguage = waSetLanguage;
window.waSendInvoice = waSendInvoice;
window.waRetryInvoice = waRetryInvoice;
window.waRefreshStatus = waRefreshStatus;
window.waAutoSendAfterSave = waAutoSendAfterSave;
window.showWhatsAppReport = showWhatsAppReport;
window.waLoadReport = waLoadReport;
window.waPrintReport = waPrintReport;
