/**
 * Prarambha Account & Stock Management — CBMS Integration
 * =======================================================
 * Prepares a tax-invoice payload for Nepal's Central Billing Monitoring
 * System (CBMS). Credentials and the official endpoint must be supplied by
 * the business; without them the module works offline as an export queue
 * (`export_ready`) so the accountant can upload the batch manually.
 *
 * It does NOT claim IRD approval or successful submission unless a response
 * was actually received from the configured endpoint.
 */

const settingsOps = require('./tax_and_statutory_settings');
const taxInvoice = require('./tax_invoice');
const { logAudit } = require('./audit');

const STATUSES = ['queued', 'export_ready', 'submitted', 'failed', 'not_required'];

function ensureCbmsTables(db) {
    db.exec(`
        CREATE TABLE IF NOT EXISTS cbms_submissions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            invoice_id INTEGER NOT NULL,
            invoice_no TEXT DEFAULT '',
            fy TEXT DEFAULT '',
            payload TEXT DEFAULT '',
            status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued', 'export_ready', 'submitted', 'failed', 'not_required')),
            response TEXT DEFAULT '',
            submitted_by INTEGER DEFAULT NULL,
            submitted_at TEXT DEFAULT '',
            created_at TEXT DEFAULT (datetime('now', 'localtime')),
            updated_at TEXT DEFAULT (datetime('now', 'localtime')),
            UNIQUE(invoice_id)
        );
        CREATE INDEX IF NOT EXISTS idx_cbms_status ON cbms_submissions(status);
    `);
}

function _fyOf(date) {
    try { return require('./documents').fiscalYearOf(date); } catch (e) { return ''; }
}

/** Fiscal year label such as 2083/84 for display and storage. */
function _fyLabelOf(date) {
    const fy = _fyOf(date);
    try { return fy === '' ? '' : require('./documents').fiscalYearLabel(fy); } catch (e) { return ''; }
}

/** Build the CBMS payload for one invoice (no side effects). */
function buildCbmsPayload(db, saleId) {
    const invoice = taxInvoice.getTaxInvoice(db, saleId);
    return {
        invoice_no: invoice.invoice_no,
        invoice_date: invoice.date,
        fiscal_year: (() => { try { return require('./documents').fiscalYearLabel(_fyOf(invoice.date)); } catch (e) { return ''; } })(),
        seller: {
            name: invoice.seller.name,
            pan: invoice.seller.pan,
            vat_no: invoice.seller.vat_no,
            address: invoice.seller.address
        },
        buyer: {
            name: invoice.buyer.name,
            pan: invoice.buyer.pan,
            address: invoice.buyer.address
        },
        taxable_amount: invoice.taxable_amount,
        exempt_amount: invoice.exempt_amount,
        vat_amount: invoice.vat_amount,
        total_amount: invoice.grand_total,
        vat_breakdown: invoice.vat_breakdown,
        lines: invoice.lines.map(l => ({
            description: l.product_name,
            quantity: l.quantity,
            unit: l.unit,
            rate: l.rate,
            amount: l.amount,
            vat_rate: l.vat_rate,
            vat_amount: l.vat_amount
        })),
        qr_payload: invoice.qr_payload
    };
}

/** Queue one invoice for CBMS export / submission (idempotent per invoice). */
function queueCbmsInvoice(db, saleId, userId = null) {
    ensureCbmsTables(db);
    const sale = db.prepare("SELECT * FROM sales WHERE id = ?").get(saleId);
    if (!sale) throw new Error('Sale not found');
    if (sale.doc_status === 'cancelled') throw new Error('A cancelled invoice cannot be queued for CBMS');
    const settings = settingsOps.getStatutorySettings(db);
    const payload = buildCbmsPayload(db, saleId);
    const status = settings.cbms_enabled === '1' && settings.cbms_url ? 'queued' : 'export_ready';
    const existing = db.prepare('SELECT * FROM cbms_submissions WHERE invoice_id = ?').get(saleId);
    if (existing && existing.status === 'submitted') {
        return { id: existing.id, status: existing.status, invoice_no: sale.invoice_no, already_submitted: true };
    }
    if (existing) {
        db.prepare("UPDATE cbms_submissions SET invoice_no=?, fy=?, payload=?, status=?, updated_at=datetime('now','localtime') WHERE id=?")
            .run(sale.invoice_no, _fyLabelOf(sale.date), JSON.stringify(payload), status, existing.id);
        return { id: existing.id, status, invoice_no: sale.invoice_no };
    }
    const res = db.prepare(
        "INSERT INTO cbms_submissions (invoice_id, invoice_no, fy, payload, status) VALUES (?, ?, ?, ?, ?)"
    ).run(saleId, sale.invoice_no, _fyLabelOf(sale.date), JSON.stringify(payload), status);
    logAudit(db, 'cbms_submissions', res.lastInsertRowid, 'create', null,
        { invoice_id: saleId, invoice_no: sale.invoice_no, status }, userId);
    return { id: res.lastInsertRowid, status, invoice_no: sale.invoice_no };
}

function listCbmsSubmissions(db, { from_date, to_date, status } = {}) {
    ensureCbmsTables(db);
    let q = 'SELECT * FROM cbms_submissions WHERE 1=1';
    const params = [];
    if (status) { q += ' AND status = ?'; params.push(status); }
    if (from_date) { q += ' AND substr(created_at, 1, 10) >= ?'; params.push(from_date); }
    if (to_date) { q += ' AND substr(created_at, 1, 10) <= ?'; params.push(to_date); }
    q += ' ORDER BY created_at DESC, id DESC';
    return db.prepare(q).all(...params);
}

function updateCbmsStatus(db, invoiceId, status, response = '', userId = null) {
    ensureCbmsTables(db);
    if (!STATUSES.includes(status)) throw new Error('Invalid CBMS status');
    const row = db.prepare('SELECT * FROM cbms_submissions WHERE invoice_id = ?').get(invoiceId);
    if (!row) throw new Error('CBMS submission not found');
    db.prepare("UPDATE cbms_submissions SET status=?, response=?, submitted_by=COALESCE(?, submitted_by), submitted_at=CASE WHEN ?='submitted' THEN datetime('now','localtime') ELSE submitted_at END, updated_at=datetime('now','localtime') WHERE invoice_id=?")
        .run(status, response || '', userId || null, status, invoiceId);
    return db.prepare('SELECT * FROM cbms_submissions WHERE invoice_id = ?').get(invoiceId);
}

/**
 * Attempt to submit one queued invoice to the configured CBMS endpoint.
 * Without credentials/URL it stays as an export-ready item (no network call).
 */
async function submitCbmsInvoice(db, saleId, { userId = null, fetchImpl = null } = {}) {
    ensureCbmsTables(db);
    const settings = settingsOps.getStatutorySettings(db);
    const queued = queueCbmsInvoice(db, saleId, userId);
    if (queued.already_submitted) return { status: 'submitted', message: 'Already submitted' };
    if (settings.cbms_enabled !== '1' || !settings.cbms_url) {
        return { status: 'export_ready', message: 'CBMS is not configured. Use the export batch instead.' };
    }
    const fetchFn = fetchImpl || (typeof fetch === 'function' ? fetch : null);
    if (!fetchFn) {
        return { status: 'failed', message: 'No HTTP client is available in this runtime' };
    }
    try {
        const row = db.prepare('SELECT payload FROM cbms_submissions WHERE invoice_id = ?').get(saleId);
        const headers = { 'Content-Type': 'application/json' };
        if (settings.cbms_api_key) headers.Authorization = `Bearer ${settings.cbms_api_key}`;
        const resp = await fetchFn(settings.cbms_url, { method: 'POST', headers, body: row.payload });
        const text = await resp.text();
        const status = resp.ok ? 'submitted' : 'failed';
        updateCbmsStatus(db, saleId, status, `${resp.status} ${text}`.slice(0, 2000), userId);
        return { status, http_status: resp.status, message: text.slice(0, 500) };
    } catch (e) {
        updateCbmsStatus(db, saleId, 'failed', String(e.message || e), userId);
        return { status: 'failed', message: String(e.message || e) };
    }
}

/** Build an export batch of tax-invoice payloads for a BS date range. */
function exportCbmsBatch(db, { from_date = '', to_date = '' } = {}) {
    const rows = db.prepare(
        "SELECT id FROM sales WHERE COALESCE(doc_status,'issued') <> 'cancelled' AND date >= ? AND date <= ? ORDER BY date, id"
    ).all(from_date || '0000-00-00', to_date || '9999-99-99');
    return rows.map(r => buildCbmsPayload(db, r.id));
}

module.exports = {
    STATUSES,
    ensureCbmsTables,
    buildCbmsPayload,
    queueCbmsInvoice,
    listCbmsSubmissions,
    updateCbmsStatus,
    submitCbmsInvoice,
    exportCbmsBatch
};
