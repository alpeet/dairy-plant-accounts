/**
 * Prarambha Account & Stock Management — Statutory Document Control
 * ==================================================================
 * One controlled numbering, cancellation and print-control layer for every
 * official document type (sales invoices, cash receipts, payment vouchers,
 * advances, credit/debit notes, returns, journals and contra vouchers).
 *
 * Rules enforced here (trusted backend):
 *  - The server allocates every official number. A caller cannot invent one.
 *  - Numbers are per fiscal year (Shrawan 1 → Ashadh end) and per outlet.
 *  - The allocation runs inside the caller's SQLite transaction, so a failed
 *    save never burns a number and two saves never share one.
 *  - A cancelled document keeps its number and stays visible in the register.
 *  - A missing number is reported, never filled in or fabricated.
 *  - Every print appends to document_print_logs: first print = ORIGINAL,
 *    later prints = COPY OF ORIGINAL. The counter cannot be reset by the UI.
 */

const OUTLET_DEFAULT = 'MAIN';

const DOC_TYPES = {
    sales_invoice: { prefix: 'INV', label: 'Sales Invoice', table: 'sales', numberCol: 'invoice_no', dateCol: 'date', where: '' },
    cash_receipt: { prefix: 'CR', label: 'Cash Collection Receipt', table: 'payments', numberCol: 'receipt_no', dateCol: 'date', where: "type = 'receipt'" },
    payment_voucher: { prefix: 'PV', label: 'Payment Voucher', table: 'payments', numberCol: 'receipt_no', dateCol: 'date', where: "type = 'payment'" },
    advance_receipt: { prefix: 'AV', label: 'Advance Receipt / Payment', table: 'payments', numberCol: 'receipt_no', dateCol: 'date', where: "type = 'advance'" },
    purchase_voucher: { prefix: 'PU', label: 'Purchase Voucher', table: 'purchases', numberCol: 'purchase_no', dateCol: 'date', where: '' },
    credit_note: { prefix: 'CN', label: 'Credit Note (Sales Return)', table: 'credit_notes', numberCol: 'note_no', dateCol: 'date', where: "note_type = 'credit'" },
    debit_note: { prefix: 'DN', label: 'Debit Note (Purchase Return)', table: 'credit_notes', numberCol: 'note_no', dateCol: 'date', where: "note_type = 'debit'" }
};

const CANCELLATION_REASONS = [
    { code: 'customer_cancelled', label: 'Customer cancelled order before completion' },
    { code: 'incorrect_customer', label: 'Incorrect customer details' },
    { code: 'incorrect_quantity_rate', label: 'Incorrect quantity or rate' },
    { code: 'duplicate_invoice', label: 'Duplicate invoice creation' },
    { code: 'wrong_product', label: 'Wrong product entered' },
    { code: 'printing_error', label: 'Printing or technical error' },
    { code: 'payment_not_completed', label: 'Payment or transaction not completed' },
    { code: 'other', label: 'Other documented reason' }
];

/** Nepali fiscal year label for a BS date (Shrawan 1 → Ashadh end). */
function fiscalYearOf(dateStr) {
    const m = String(dateStr || '').match(/^(\d{4})-(\d{1,2})-\d{1,2}$/);
    if (!m) throw new Error('A valid Bikram Sambat date is required to number a document');
    const year = parseInt(m[1], 10);
    const month = parseInt(m[2], 10);
    if (month < 1 || month > 12) throw new Error('A valid Bikram Sambat date is required to number a document');
    return month >= 4 ? year : year - 1;
}

function fiscalYearLabel(fy) {
    const y = parseInt(fy, 10);
    return `${y}/${String((y + 1) % 100).padStart(2, '0')}`;
}

function formatDocumentNo(docType, fy, seq) {
    const def = DOC_TYPES[docType];
    if (!def) throw new Error(`Unknown document type: ${docType}`);
    return `${def.prefix}-${fy}-${String(seq).padStart(5, '0')}`;
}

function parseDocumentNo(docType, fy, number) {
    const def = DOC_TYPES[docType];
    if (!def || !number) return null;
    const m = String(number).match(new RegExp(`^${def.prefix}-${fy}-(\\d+)$`));
    if (!m) return null;
    const n = parseInt(m[1], 10);
    return Number.isFinite(n) && n > 0 ? n : null;
}

function ensureDocumentTables(db) {
    db.exec(`
        CREATE TABLE IF NOT EXISTS document_sequences (
            doc_type TEXT NOT NULL,
            fy TEXT NOT NULL,
            outlet TEXT NOT NULL DEFAULT 'MAIN',
            next_no INTEGER NOT NULL DEFAULT 1,
            updated_at TEXT DEFAULT (datetime('now', 'localtime')),
            PRIMARY KEY (doc_type, fy, outlet)
        );
        CREATE TABLE IF NOT EXISTS document_cancellations (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            doc_type TEXT NOT NULL,
            doc_id INTEGER NOT NULL,
            doc_no TEXT NOT NULL DEFAULT '',
            fy TEXT NOT NULL DEFAULT '',
            outlet TEXT NOT NULL DEFAULT 'MAIN',
            reason_code TEXT NOT NULL,
            reason_text TEXT DEFAULT '',
            cancelled_by INTEGER DEFAULT NULL,
            approved_by INTEGER DEFAULT NULL,
            cancelled_at TEXT DEFAULT (datetime('now', 'localtime')),
            reversal_ref TEXT DEFAULT '',
            adjustment_status TEXT DEFAULT 'reversed'
        );
        CREATE TABLE IF NOT EXISTS document_print_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            doc_type TEXT NOT NULL,
            doc_id INTEGER NOT NULL,
            doc_no TEXT NOT NULL DEFAULT '',
            print_seq INTEGER NOT NULL DEFAULT 1,
            print_label TEXT NOT NULL DEFAULT 'ORIGINAL',
            output_kind TEXT NOT NULL DEFAULT 'print',
            printed_by INTEGER DEFAULT NULL,
            printed_at TEXT DEFAULT (datetime('now', 'localtime'))
        );
        CREATE INDEX IF NOT EXISTS idx_doc_cancel_doc ON document_cancellations(doc_type, doc_id);
        CREATE INDEX IF NOT EXISTS idx_doc_print_doc ON document_print_logs(doc_type, doc_id);
        CREATE TABLE IF NOT EXISTS credit_notes (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            note_type TEXT NOT NULL CHECK(note_type IN ('credit', 'debit')),
            note_no TEXT NOT NULL DEFAULT '',
            date TEXT NOT NULL DEFAULT (date('now', 'localtime')),
            party_id INTEGER NOT NULL,
            against_type TEXT DEFAULT '',
            against_id INTEGER DEFAULT NULL,
            against_no TEXT DEFAULT '',
            reason TEXT DEFAULT '',
            subtotal REAL DEFAULT 0.0,
            vat_amount REAL DEFAULT 0.0,
            total REAL DEFAULT 0.0,
            restock INTEGER NOT NULL DEFAULT 1,
            doc_status TEXT NOT NULL DEFAULT 'issued',
            issued_at TEXT DEFAULT '',
            issued_by INTEGER DEFAULT NULL,
            cancelled_at TEXT DEFAULT '',
            cancelled_by INTEGER DEFAULT NULL,
            cancellation_id INTEGER DEFAULT NULL,
            notes TEXT DEFAULT '',
            created_by INTEGER DEFAULT NULL,
            created_at TEXT DEFAULT (datetime('now', 'localtime')),
            updated_at TEXT DEFAULT (datetime('now', 'localtime'))
        );
        CREATE TABLE IF NOT EXISTS credit_note_items (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            note_id INTEGER NOT NULL,
            product_id INTEGER DEFAULT NULL,
            product_name TEXT NOT NULL DEFAULT '',
            quantity REAL NOT NULL DEFAULT 0.0,
            unit TEXT DEFAULT 'kg',
            rate REAL NOT NULL DEFAULT 0.0,
            amount REAL NOT NULL DEFAULT 0.0,
            stock_quantity REAL DEFAULT 0.0,
            stock_unit TEXT DEFAULT '',
            vat_rate REAL DEFAULT 0.0,
            vat_amount REAL DEFAULT 0.0,
            restock INTEGER NOT NULL DEFAULT 1
        );
        CREATE INDEX IF NOT EXISTS idx_credit_notes_party ON credit_notes(party_id);
        CREATE INDEX IF NOT EXISTS idx_credit_notes_date ON credit_notes(date);
        CREATE INDEX IF NOT EXISTS idx_credit_note_items_note ON credit_note_items(note_id);
    `);
}

function _checkDocType(docType) {
    if (!DOC_TYPES[docType]) throw new Error(`Unknown document type: ${docType}`);
}

/**
 * Reserve the next number for a document type and fiscal year.
 * MUST be called inside the caller's transaction.
 */
function takeDocumentNo(db, docType, dateOrFy, outlet = OUTLET_DEFAULT) {
    _checkDocType(docType);
    const def = DOC_TYPES[docType];
    const fy = /^\d{4}$/.test(String(dateOrFy)) ? String(dateOrFy) : String(fiscalYearOf(dateOrFy));
    const out = String(outlet || OUTLET_DEFAULT);
    ensureDocumentTables(db);
    db.prepare('INSERT OR IGNORE INTO document_sequences (doc_type, fy, outlet, next_no) VALUES (?, ?, ?, 1)')
        .run(docType, fy, out);
    let seq = db.prepare('SELECT next_no FROM document_sequences WHERE doc_type = ? AND fy = ? AND outlet = ?')
        .get(docType, fy, out).next_no;
    // Never reuse a number already stored on any document row (historical/imported).
    const extraWhere = def.where ? ` AND ${def.where}` : '';
    const used = db.prepare(`SELECT 1 FROM ${def.table} WHERE ${def.numberCol} = ?${extraWhere}`);
    const candidateExists = (s) => !!used.get(formatDocumentNo(docType, fy, s));
    while (candidateExists(seq)) seq++;
    db.prepare("UPDATE document_sequences SET next_no = ?, updated_at = datetime('now','localtime') WHERE doc_type = ? AND fy = ? AND outlet = ?")
        .run(seq + 1, docType, fy, out);
    return formatDocumentNo(docType, fy, seq);
}

/** Preview the next number without reserving it. */
function peekDocumentNo(db, docType, dateOrFy, outlet = OUTLET_DEFAULT) {
    _checkDocType(docType);
    const def = DOC_TYPES[docType];
    const fy = /^\d{4}$/.test(String(dateOrFy)) ? String(dateOrFy) : String(fiscalYearOf(dateOrFy));
    const out = String(outlet || OUTLET_DEFAULT);
    ensureDocumentTables(db);
    const row = db.prepare('SELECT next_no FROM document_sequences WHERE doc_type = ? AND fy = ? AND outlet = ?')
        .get(docType, fy, out);
    let seq = row ? row.next_no : 1;
    const extraWhere = def.where ? ` AND ${def.where}` : '';
    const used = db.prepare(`SELECT 1 FROM ${def.table} WHERE ${def.numberCol} = ?${extraWhere}`);
    while (used.get(formatDocumentNo(docType, fy, seq))) seq++;
    return formatDocumentNo(docType, fy, seq);
}

/** Validate a cancellation request and return the normalised reason. */
function validateCancellationReason(reasonCode, reasonText) {
    const code = String(reasonCode || '').trim();
    const text = String(reasonText || '').trim();
    const known = CANCELLATION_REASONS.find(r => r.code === code);
    if (!known) throw new Error('A valid cancellation reason is required');
    if (code === 'other' && text.length < 3) {
        throw new Error('Explain the cancellation reason (minimum 3 characters) when "Other" is selected');
    }
    return { code: known.code, label: known.label, text };
}

/**
 * Maker-checker: a cancellation needs a second user's approval.
 * The approver can be given as username + password (verified here) or, for
 * trusted internal callers/tests, as an approved_by user id. The approver must
 * be an active administrator or accountant and must differ from the maker.
 */
function resolveCancellationApprover(db, options, changedBy) {
    const o = options || {};
    let approverId = o.approved_by || o.approvedBy || null;
    const username = String(o.approver_username || o.approverUsername || '').trim();
    const password = o.approver_password || o.approverPassword || '';
    if (username || password) {
        if (!username || !password) throw new Error('Enter both the approver username and password');
        const auth = require('../auth');
        const user = auth.getUserByUsername(db, username);
        if (!user || !user.is_active || !auth.verifyPassword(password, user.password_hash)) {
            throw new Error('Approver username or password is incorrect');
        }
        approverId = user.id;
    }
    if (!approverId) throw new Error('A second user must approve this cancellation (maker-checker)');
    if (Number(approverId) === Number(changedBy)) {
        throw new Error('The same user cannot approve their own cancellation; a second user is required');
    }
    const approver = db.prepare('SELECT id, role, is_active FROM users WHERE id = ?').get(approverId);
    if (!approver || !approver.is_active || !['admin', 'accountant'].includes(approver.role)) {
        throw new Error('The approver must be an active administrator or accountant');
    }
    return approver.id;
}

/** Record the cancellation of one document (called inside the caller's transaction). */
function recordCancellation(db, data) {
    ensureDocumentTables(db);
    const reason = validateCancellationReason(data.reasonCode, data.reasonText);
    const date = data.date || '';
    let fy = data.fy || '';
    if (!fy && date) { try { fy = String(fiscalYearOf(date)); } catch (e) { fy = ''; } }
    const result = db.prepare(`
        INSERT INTO document_cancellations
            (doc_type, doc_id, doc_no, fy, outlet, reason_code, reason_text, cancelled_by, approved_by, reversal_ref, adjustment_status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
        data.docType, data.docId, data.docNo || '', fy, data.outlet || OUTLET_DEFAULT,
        reason.code, reason.text, data.cancelledBy || null, data.approvedBy || null,
        data.reversalRef || '', data.adjustmentStatus || 'reversed'
    );
    return { id: result.lastInsertRowid, fy, reason };
}

function listCancellations(db, { doc_type, doc_id } = {}) {
    ensureDocumentTables(db);
    let q = 'SELECT * FROM document_cancellations WHERE 1=1';
    const p = [];
    if (doc_type) { q += ' AND doc_type = ?'; p.push(doc_type); }
    if (doc_id) { q += ' AND doc_id = ?'; p.push(doc_id); }
    q += ' ORDER BY cancelled_at DESC, id DESC';
    return db.prepare(q).all(...p);
}

/**
 * Append a print event and return the label for this print.
 * First print = ORIGINAL, every later print = COPY OF ORIGINAL.
 */
function logDocumentPrint(db, { docType, docId, docNo = '', userId = null, outputKind = 'print' }) {
    _checkDocType(docType);
    ensureDocumentTables(db);
    const trx = db.transaction(() => {
        const row = db.prepare('SELECT COUNT(*) n FROM document_print_logs WHERE doc_type = ? AND doc_id = ?')
            .get(docType, docId);
        const seq = Number(row.n) + 1;
        const label = seq === 1 ? 'ORIGINAL' : 'COPY OF ORIGINAL';
        db.prepare(`
            INSERT INTO document_print_logs (doc_type, doc_id, doc_no, print_seq, print_label, output_kind, printed_by)
            VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(docType, docId, docNo || '', seq, label, outputKind, userId || null);
        return { print_seq: seq, print_label: label, is_reprint: seq > 1 };
    });
    return trx();
}

function getPrintHistory(db, { docType, docId }) {
    ensureDocumentTables(db);
    return db.prepare(
        'SELECT * FROM document_print_logs WHERE doc_type = ? AND doc_id = ? ORDER BY print_seq ASC'
    ).all(docType, docId);
}

/** Count of prints for a document without adding a print event (for UI). */
function getPrintCount(db, docType, docId) {
    ensureDocumentTables(db);
    return db.prepare('SELECT COUNT(*) n FROM document_print_logs WHERE doc_type = ? AND doc_id = ?')
        .get(docType, docId).n;
}

/**
 * Billing & Voucher Control / Number Sequence Register.
 * Reconciles the controlled sequence against the actual document rows.
 * Missing numbers are reported as alerts — never filled in.
 */
function getSequenceRegister(db, { fy = '' } = {}) {
    ensureDocumentTables(db);
    const alerts = [];
    const rows = [];
    for (const [docType, def] of Object.entries(DOC_TYPES)) {
        const where = def.where ? `WHERE ${def.where}` : '';
        const docs = db.prepare(
            `SELECT id, ${def.numberCol} AS doc_no, ${def.dateCol} AS doc_date, doc_status FROM ${def.table} ${where}`
        ).all();
        const byFy = new Map();
        for (const d of docs) {
            let docFy;
            try { docFy = String(fiscalYearOf(d.doc_date)); } catch (e) { docFy = 'INVALID'; }
            if (fy && String(fy) !== docFy) continue;
            if (!byFy.has(docFy)) byFy.set(docFy, []);
            byFy.get(docFy).push(d);
        }
        // Make sure the current sequence year is visible even with no documents yet.
        const seqRows = fy
            ? db.prepare('SELECT fy, next_no, outlet FROM document_sequences WHERE doc_type = ? AND fy = ?').all(docType, String(fy))
            : db.prepare('SELECT fy, next_no, outlet FROM document_sequences WHERE doc_type = ?').all(docType);
        for (const s of seqRows) {
            if (!byFy.has(s.fy)) byFy.set(s.fy, []);
        }
        const years = [...byFy.keys()].sort();
        for (const y of years) {
            const list = byFy.get(y);
            const numbered = list.filter(d => String(d.doc_no || '').trim() !== '');
            const unnumbered = list.length - numbered.length;
            const cancelled = list.filter(d => d.doc_status === 'cancelled').length;
            const issued = list.length - cancelled;
            const counts = new Map();
            for (const d of numbered) {
                const key = String(d.doc_no).trim();
                counts.set(key, (counts.get(key) || 0) + 1);
            }
            const dupes = [...counts.entries()].filter(([, c]) => c > 1).map(([n]) => n);
            const seqs = numbered
                .map(d => parseDocumentNo(docType, y, String(d.doc_no).trim()))
                .filter(n => n !== null);
            const first = seqs.length ? Math.min(...seqs) : null;
            const last = seqs.length ? Math.max(...seqs) : null;
            const present = new Set(seqs);
            const missing = [];
            if (first !== null) {
                for (let n = 1; n <= last; n++) {
                    if (!present.has(n)) missing.push(formatDocumentNo(docType, y, n));
                }
            }
            const seqRow = db.prepare(
                'SELECT next_no FROM document_sequences WHERE doc_type = ? AND fy = ? AND outlet = ?'
            ).get(docType, y, OUTLET_DEFAULT);
            const allocated = seqRow ? seqRow.next_no - 1 : 0;
            const nextAvailable = seqRow ? peekDocumentNo(db, docType, y) : formatDocumentNo(docType, y, 1);
            const row = {
                doc_type: docType,
                document: def.label,
                fy: y,
                fy_label: /^\d{4}$/.test(y) ? fiscalYearLabel(y) : y,
                outlet: OUTLET_DEFAULT,
                first_number: first !== null ? formatDocumentNo(docType, y, first) : '',
                last_number: last !== null ? formatDocumentNo(docType, y, last) : '',
                allocated,
                issued,
                cancelled,
                voided: 0,
                missing_count: missing.length,
                missing_numbers: missing,
                duplicate_count: dupes.length,
                duplicate_numbers: dupes,
                unnumbered_count: unnumbered,
                last_generated: last !== null ? formatDocumentNo(docType, y, last) : '',
                next_available: nextAvailable
            };
            rows.push(row);
            if (missing.length) {
                alerts.push({ severity: 'warning', doc_type: docType, fy: y, message: `${def.label} ${y}: ${missing.length} missing number(s): ${missing.join(', ')} — investigation required` });
            }
            if (dupes.length) {
                alerts.push({ severity: 'critical', doc_type: docType, fy: y, message: `${def.label} ${y}: duplicate number(s): ${dupes.join(', ')}` });
            }
            if (unnumbered > 0) {
                alerts.push({ severity: 'warning', doc_type: docType, fy: y, message: `${def.label} ${y}: ${unnumbered} historical row(s) have no controlled number` });
            }
        }
    }
    rows.sort((a, b) => (a.fy === b.fy ? a.doc_type.localeCompare(b.doc_type) : b.fy.localeCompare(a.fy)));
    return { generated_at: new Date().toISOString(), fiscal_year: fy || null, rows, alerts };
}

/** Dashboard counts for today (BS date string) and current year. */
function getBillingControlDashboard(db, { date, fy } = {}) {
    ensureDocumentTables(db);
    const d = date || '';
    const count = (sql, params = []) => db.prepare(sql).get(...params).n;
    const todayInvoices = d ? count("SELECT COUNT(*) n FROM sales WHERE date = ? AND doc_status <> 'cancelled'", [d]) : 0;
    const todayReceipts = d ? count("SELECT COUNT(*) n FROM payments WHERE date = ? AND type = 'receipt' AND doc_status <> 'cancelled'", [d]) : 0;
    const lastInvoice = db.prepare("SELECT invoice_no FROM sales WHERE invoice_no LIKE 'INV-%' ORDER BY id DESC LIMIT 1").get();
    const lastReceipt = db.prepare("SELECT receipt_no FROM payments WHERE receipt_no LIKE 'CR-%' ORDER BY id DESC LIMIT 1").get();
    const cancelledInvoices = count("SELECT COUNT(*) n FROM sales WHERE doc_status = 'cancelled'");
    const cancelledReceipts = count("SELECT COUNT(*) n FROM payments WHERE doc_status = 'cancelled'");
    const register = getSequenceRegister(db, { fy: fy || '' });
    return {
        date: d,
        today_invoices: todayInvoices,
        today_receipts: todayReceipts,
        last_invoice_no: lastInvoice ? lastInvoice.invoice_no : '',
        last_receipt_no: lastReceipt ? lastReceipt.receipt_no : '',
        cancelled_invoices: cancelledInvoices,
        cancelled_receipts: cancelledReceipts,
        alerts: register.alerts,
        register
    };
}

module.exports = {
    OUTLET_DEFAULT,
    DOC_TYPES,
    CANCELLATION_REASONS,
    fiscalYearOf,
    fiscalYearLabel,
    formatDocumentNo,
    parseDocumentNo,
    ensureDocumentTables,
    takeDocumentNo,
    peekDocumentNo,
    validateCancellationReason,
    resolveCancellationApprover,
    recordCancellation,
    listCancellations,
    logDocumentPrint,
    getPrintHistory,
    getPrintCount,
    getSequenceRegister,
    getBillingControlDashboard
};
