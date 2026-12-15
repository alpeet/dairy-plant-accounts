/**
 * Bank Centre — statement import, reconciliation, dashboard and reports
 * ====================================================================
 * Everything here works on the SAME standalone bank register used by
 * shared/operations/bank.js. No operation in this file creates a Payment,
 * Collection, Expense, Petty Cash, Sales or Party Ledger entry, and none of
 * them changes an existing amount, date, description or account.
 *
 * Rules enforced here:
 *  - A statement import never deletes and never edits an existing row. A row
 *    that looks like a duplicate is SKIPPED and reported with its reason.
 *  - Reconciliation only sets a status, a remark and a match. It never
 *    adjusts an amount to force the difference to zero.
 *  - A reconciliation run records the statement closing, the app closing and
 *    the open difference exactly as found.
 */

const { ensureBankAccounts, saveBankTransaction, TXN_CATEGORY_LABELS } = require('./bank');
const { logAudit } = require('./audit');
const bs = require('../bs-calendar');

// ── Small helpers ──────────────────────────────────────────────────────────
function _num(v) {
    if (v == null || v === '') return 0;
    const n = parseFloat(String(v).replace(/,/g, '').replace(/[^0-9.\-]/g, ''));
    return isFinite(n) ? n : 0;
}

function _clean(v) {
    return String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
}

/** Keep only the last four characters of an account number. */
function maskAccountNumber(value) {
    const raw = _clean(value);
    if (!raw) return '';
    const tail = raw.slice(-4);
    return raw.length <= 4 ? raw : '••••' + tail;
}

/** A user id that really exists, or null — FK-safe audit and create columns. */
function _safeUser(db, userId) {
    if (!userId) return null;
    try {
        const row = db.prepare('SELECT id FROM users WHERE id = ?').get(Number(userId));
        return row ? row.id : null;
    } catch (e) { return null; }
}

function _todayBS() {
    try { return bs.todayBSDate(); } catch (e) { return new Date().toISOString().slice(0, 10); }
}

/**
 * Turn a cell into the date text this book uses.
 * mode: 'keep' (default) keeps BS text as it is; 'ad_to_bs' converts an AD
 * date (text or Excel date object) to BS. Invalid dates are returned with an
 * `error` so the preview can flag the line instead of guessing.
 */
function _normalizeDate(value, mode) {
    if (value == null || value === '') return { date: '', error: 'no date' };
    let text;
    if (value instanceof Date && !isNaN(value.getTime())) {
        text = `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`;
    } else if (typeof value === 'number' && value > 20000 && value < 80000) {
        // Excel serial date.
        const ms = Math.round((value - 25569) * 86400000);
        const d = new Date(ms);
        text = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
    } else {
        text = _clean(value);
    }
    text = text.replace(/[\/.]/g, '-');
    let m = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    if (!m) {
        // Nepal-style D-M-YYYY or M/D/YYYY is ambiguous: flag it, never guess.
        return { date: '', error: `unreadable date "${text}"` };
    }
    const iso = `${m[1]}-${String(m[2]).padStart(2, '0')}-${String(m[3]).padStart(2, '0')}`;
    const year = parseInt(m[1], 10);
    // BS years in this book are 2080-2090; AD years are around 2020-2040.
    // A supported BS year is a BS date, everything else is read as AD.
    const isBS = typeof bs.isSupportedYear === 'function' ? bs.isSupportedYear(year) : (year >= 2070 && year <= 2100);
    if (!isBS) {
        if (mode === 'ad_to_bs') {
            const converted = bs.adToBS(iso);
            if (!converted) return { date: '', error: `AD date ${iso} is outside the BS calendar range` };
            return { date: converted, error: '' };
        }
        return { date: iso, error: '' };
    }
    const check = bs.validateBSDate(iso);
    if (!check.valid) return { date: '', error: `invalid BS date ${iso}: ${check.reason}` };
    return { date: iso, error: '' };
}

// ── Categories ─────────────────────────────────────────────────────────────
function listBankCategories(db, opts = {}) {
    const where = opts.include_inactive ? '1=1' : 'is_active = 1';
    return db.prepare(`SELECT c.*,
            (SELECT COUNT(*) FROM bank_transactions t WHERE t.category_id = c.id) usage
        FROM bank_categories c WHERE ${where.replace(/\bis_active\b/g, 'c.is_active')}
        ORDER BY c.sort_order, c.name`).all();
}

function saveBankCategory(db, data = {}, userId = null) {
    userId = _safeUser(db, userId);
    const name = _clean(data.name);
    if (!name) return { success: false, error: 'Category name is required' };
    const direction = ['credit', 'debit', 'both'].includes(data.direction) ? data.direction : 'both';
    const notes = _clean(data.notes);
    const active = data.is_active === 0 || data.is_active === false ? 0 : 1;
    const existing = db.prepare('SELECT * FROM bank_categories WHERE name = ? COLLATE NOCASE').get(name);
    if (data.id) {
        const old = db.prepare('SELECT * FROM bank_categories WHERE id = ?').get(data.id);
        if (!old) return { success: false, error: 'Category not found' };
        db.prepare(`UPDATE bank_categories SET name = ?, direction = ?, is_active = ?, notes = ?,
            updated_at = datetime('now','localtime') WHERE id = ?`).run(name, direction, active, notes, data.id);
        logAudit(db, 'bank_categories', data.id, 'update', old,
            db.prepare('SELECT * FROM bank_categories WHERE id = ?').get(data.id), userId);
        return { success: true, data: db.prepare('SELECT * FROM bank_categories WHERE id = ?').get(data.id) };
    }
    if (existing) return { success: false, error: `Category "${name}" already exists` };
    const max = db.prepare('SELECT COALESCE(MAX(sort_order), 0) m FROM bank_categories').get().m;
    const info = db.prepare(`INSERT INTO bank_categories (name, direction, is_system, is_active, sort_order, notes, created_by)
        VALUES (?, ?, 0, ?, ?, ?, ?)`).run(name, direction, active, max + 1, notes, userId);
    const row = db.prepare('SELECT * FROM bank_categories WHERE id = ?').get(Number(info.lastInsertRowid));
    logAudit(db, 'bank_categories', row.id, 'create', null, row, userId);
    return { success: true, data: row };
}

// ── Statement file reading ─────────────────────────────────────────────────
const HEADER_SYNONYMS = {
    date: ['date', 'txn date', 'transaction date', 'value date', 'miti', 'bs date', 'ad date', 'posting date'],
    value_date: ['value date', 'value dt', 'clearing date'],
    reference_no: ['reference', 'ref', 'ref no', 'reference no', 'cheque no', 'chq no', 'txn id', 'transaction id', 'voucher no'],
    description: ['description', 'particulars', 'narration', 'details', 'remarks', 'transaction'],
    counterparty_name: ['counterparty', 'party', 'name', 'payee', 'payer'],
    debit: ['debit', 'withdrawal', 'withdrawals', 'dr', 'debit amount', 'paid out', 'payment'],
    credit: ['credit', 'deposit', 'deposits', 'cr', 'credit amount', 'paid in', 'receipt'],
    balance: ['balance', 'closing balance', 'running balance', 'amount']
};

function guessMapping(headers) {
    const map = {};
    const lower = headers.map(h => _clean(h).toLowerCase());
    for (const [field, words] of Object.entries(HEADER_SYNONYMS)) {
        let idx = -1;
        for (const word of words) {
            idx = lower.findIndex(h => h === word);
            if (idx >= 0) break;
        }
        if (idx < 0) {
            for (const word of words) {
                idx = lower.findIndex(h => h && h.indexOf(word) >= 0);
                if (idx >= 0) break;
            }
        }
        map[field] = idx;
    }
    // The "amount" column may be a signed single column, never both debit and
    // credit; the preview shows the numbers so the operator can correct it.
    return map;
}

function parseCsvText(text) {
    const rows = [];
    {
        let row = [];
        let cell = '';
        let quoted = false;
        for (let i = 0; i < text.length; i++) {
            const ch = text[i];
            if (quoted) {
                if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
                else if (ch === '"') quoted = false;
                else cell += ch;
            } else if (ch === '"') quoted = true;
            else if (ch === ',') { row.push(cell); cell = ''; }
            else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
            else if (ch !== '\r') cell += ch;
        }
        if (cell.length || row.length) { row.push(cell); rows.push(row); }
    }
    return rows;
}

function readStatementFile(filePath) {
    const path = require('path');
    const fs = require('fs');
    if (!filePath || !fs.existsSync(filePath)) throw new Error('File not found: ' + filePath);
    const ext = path.extname(filePath).toLowerCase();
    if (ext === '.csv' || ext === '.txt') {
        const text = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
        const rows = [];
        let row = [];
        let cell = '';
        let quoted = false;
        for (let i = 0; i < text.length; i++) {
            const ch = text[i];
            if (quoted) {
                if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
                else if (ch === '"') quoted = false;
                else cell += ch;
            } else if (ch === '"') quoted = true;
            else if (ch === ',') { row.push(cell); cell = ''; }
            else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
            else if (ch !== '\r') cell += ch;
        }
        if (cell.length || row.length) { row.push(cell); rows.push(row); }
        return { file: path.basename(filePath), sheets: ['CSV'], sheet: 'CSV', rows };
    }
    const XLSX = require('xlsx');
    const wb = XLSX.readFile(filePath, { cellDates: true });
    const sheets = wb.SheetNames.slice();
    const sheet = wb.SheetNames[0];
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[sheet], { header: 1, defval: '', raw: true, blankrows: false });
    return { file: path.basename(filePath), sheets, sheet, rows };
}

function _findHeaderRow(rows) {
    for (let i = 0; i < Math.min(rows.length, 20); i++) {
        const cells = (rows[i] || []).map(c => _clean(c).toLowerCase());
        const hits = cells.filter(c => Object.values(HEADER_SYNONYMS).some(list => list.includes(c))).length;
        if (hits >= 2) return i;
    }
    return -1;
}

/**
 * Read a statement file and turn it into staged line objects. Writes nothing.
 */
function previewBankStatement(db, params = {}) {
    ensureBankAccounts(db);
    let file;
    if (!params.file_path && params.csv_text) {
        file = { file: params.file_name || 'pasted.csv', sheets: ['CSV'], sheet: 'CSV', rows: parseCsvText(String(params.csv_text)) };
    } else {
        try {
            file = readStatementFile(params.file_path);
        } catch (e) {
            return { success: false, error: e.message };
        }
    }
    const sheet = params.sheet && file.sheets.includes(params.sheet) ? params.sheet : file.sheet;
    let rows = file.rows;
    if (sheet !== file.sheet && params.file_path) {
        const XLSX = require('xlsx');
        rows = XLSX.utils.sheet_to_json(XLSX.readFile(params.file_path, { cellDates: true }).Sheets[sheet],
            { header: 1, defval: '', raw: true, blankrows: false });
    }
    let headerRow = Number.isInteger(params.header_row) ? params.header_row : _findHeaderRow(rows);
    if (headerRow < 0) headerRow = 0;
    const headers = (rows[headerRow] || []).map(h => _clean(h));
    const mapping = Object.assign(guessMapping(headers), params.mapping || {});
    const accountId = params.account_id ? Number(params.account_id) : null;
    const account = accountId ? db.prepare('SELECT * FROM bank_accounts WHERE id = ?').get(accountId) : null;

    const out = [];
    for (let r = headerRow + 1; r < rows.length; r++) {
        const raw = rows[r] || [];
        if (!raw.some(c => _clean(c) !== '')) continue;
        const pick = (field) => (mapping[field] >= 0 && mapping[field] != null ? raw[mapping[field]] : '');
        const dc = _normalizeDate(pick('date'), params.date_mode || 'keep');
        let debit = _num(pick('debit'));
        let credit = _num(pick('credit'));
        const desc = _clean(pick('description'));
        if (mapping.debit === mapping.credit && mapping.debit >= 0) {
            // One signed amount column: negative is money out.
            if (debit < 0) { credit = 0; debit = Math.abs(debit); }
        }
        const notes = [];
        if (dc.error) notes.push(dc.error);
        if (!debit && !credit) notes.push('no amount');
        if (debit && credit) notes.push('both debit and credit — needs review');
        out.push({
            line_no: r + 1,
            date: dc.date,
            value_date: _clean(pick('value_date')),
            reference_no: _clean(pick('reference_no')),
            description: desc,
            counterparty_name: _clean(pick('counterparty_name')),
            debit, credit,
            balance: _clean(pick('balance')) === '' ? null : _num(pick('balance')),
            issues: notes
        });
    }

    // Duplicate detection against the book and inside the file itself.
    const accountRows = accountId ? db.prepare(
        'SELECT id, date, reference_no, description, debit, credit, counterparty_name FROM bank_transactions WHERE account_id = ?'
    ).all(accountId) : [];
    const seen = new Map();
    const seenRefs = new Map();
    let duplicates = 0;
    let invalid = 0;
    for (const line of out) {
        if (line.issues.length) invalid++;
        const key = [line.date, line.debit.toFixed(2), line.credit.toFixed(2), line.reference_no.toLowerCase(), line.description.toLowerCase()].join('|');
        const moneyKey = [line.date, line.debit.toFixed(2), line.credit.toFixed(2), line.reference_no.toLowerCase()].join('|');
        const refKey = line.reference_no.toLowerCase();
        if (seen.has(key)) { line.outcome = 'skipped_duplicate'; line.reason = `Repeats line ${seen.get(key)} in this file`; duplicates++; continue; }
        seen.set(key, line.line_no);
        if (refKey && seenRefs.has(refKey)) {
            line.outcome = 'skipped_duplicate';
            line.reason = `Reference ${line.reference_no} already appears on line ${seenRefs.get(refKey)} of this file`;
            duplicates++;
            continue;
        }
        if (refKey) seenRefs.set(refKey, line.line_no);
        const sameRef = line.reference_no && accountRows.find(t =>
            _clean(t.reference_no).toLowerCase() === line.reference_no.toLowerCase());
        const sameMoney = accountRows.find(t =>
            _clean(t.date) === line.date && Math.abs((t.debit || 0) - line.debit) < 0.005 && Math.abs((t.credit || 0) - line.credit) < 0.005);
        const sameMoneyRef = accountRows.find(t => [
            t.date, (t.debit || 0).toFixed(2), (t.credit || 0).toFixed(2), _clean(t.reference_no).toLowerCase()
        ].join('|') === moneyKey);
        if (sameMoneyRef) {
            line.outcome = 'skipped_duplicate';
            line.reason = `Already in the book as transaction #${sameMoneyRef.id}`;
            line.existing_id = sameMoneyRef.id;
            duplicates++;
        } else if (sameRef) {
            line.outcome = 'skipped_duplicate';
            line.reason = `Reference ${line.reference_no} already used by transaction #${sameRef.id} (different amount or date) — check it`;
            line.existing_id = sameRef.id;
            duplicates++;
        } else if (sameMoney) {
            line.outcome = 'skipped_duplicate';
            line.reason = `Same date and amount as transaction #${sameMoney.id} with different wording`;
            line.existing_id = sameMoney.id;
            duplicates++;
        } else if (line.issues.length) {
            line.outcome = 'flagged';
            line.reason = line.issues.join('; ');
        } else {
            line.outcome = 'pending';
            line.reason = '';
        }
    }
    const importable = out.filter(l => l.outcome === 'pending');
    return {
        success: true,
        file: file.file,
        sheets: file.sheets,
        sheet,
        header_row: headerRow,
        headers,
        mapping,
        account_id: accountId,
        account: account ? { id: account.id, bank_name: account.bank_name, account_number: maskAccountNumber(account.account_number) } : null,
        rows: out,
        summary: {
            lines: out.length,
            importable: importable.length,
            duplicate: out.filter(l => l.outcome === 'skipped_duplicate').length,
            flagged: out.filter(l => l.outcome === 'flagged').length,
            debit: importable.reduce((s, l) => s + l.debit, 0),
            credit: importable.reduce((s, l) => s + l.credit, 0),
            statement_closing: (() => {
                for (let i = out.length - 1; i >= 0; i--) {
                    if (out[i].balance != null && out[i].balance !== '') return out[i].balance;
                }
                return null;
            })()
        }
    };
}

/**
 * Commit a previewed statement. A line that is a duplicate or invalid is
 * recorded with its outcome and reason — never silently dropped, never
 * written as a transaction.
 */
function commitBankStatement(db, params = {}, userId = null) {
    userId = _safeUser(db, userId);
    const preview = previewBankStatement(db, params);
    if (!preview.success) return preview;
    if (!preview.account_id) return { success: false, error: 'Choose the bank account this statement belongs to' };
    if (preview.summary.importable === 0) {
        return { success: false, error: 'No new line to import — every line is a duplicate or flagged' };
    }
    const batchInfo = db.prepare(`INSERT INTO bank_import_batches
        (account_id, source_file, source_kind, mapping_json, rows_total, rows_imported, rows_skipped, rows_flagged,
         closing_balance, status, notes, created_by)
        VALUES (?, ?, ?, ?, ?, 0, 0, 0, ?, 'preview', ?, ?)`).run(
        preview.account_id, preview.file,
        String(params.file_path || '').toLowerCase().endsWith('.csv') ? 'csv' : 'excel',
        JSON.stringify(preview.mapping), preview.summary.lines,
        preview.summary.statement_closing, _clean(params.notes), userId);
    const batchId = Number(batchInfo.lastInsertRowid);

    const insertLine = db.prepare(`INSERT INTO bank_statement_lines
        (batch_id, account_id, line_no, date, value_date, description, counterparty_name, reference_no,
         debit, credit, balance, raw_json, dedupe_key, outcome, reason, bank_txn_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);

    let imported = 0;
    let skipped = 0;
    let flagged = 0;
    const errors = [];
    const run = db.transaction(() => {
        for (const line of preview.rows) {
            let txnId = null;
            let outcome = line.outcome;
            let reason = line.reason;
            if (outcome === 'pending') {
                const res = saveBankTransaction(db, {
                    account_id: preview.account_id,
                    date: line.date,
                    reference_no: line.reference_no,
                    description: line.description,
                    counterparty_name: line.counterparty_name,
                    debit: line.debit,
                    credit: line.credit,
                    payment_mode: 'Bank'
                }, userId);
                if (res && res.success && res.data) {
                    txnId = res.data.id;
                    db.prepare(`UPDATE bank_transactions SET source = 'statement_import', batch_id = ?,
                        statement_ref = ?, verification_status = 'pending',
                        status = 'posted', category_id = (SELECT id FROM bank_categories WHERE name = ? LIMIT 1)
                        WHERE id = ?`).run(batchId, line.reference_no || '', 'Miscellaneous Expense', txnId);
                    imported++;
                } else {
                    outcome = 'flagged';
                    reason = (res && res.error) || 'could not be saved';
                    flagged++;
                    errors.push(`line ${line.line_no}: ${reason}`);
                }
            } else if (outcome === 'skipped_duplicate') skipped++;
            else flagged++;
            insertLine.run(batchId, preview.account_id, line.line_no, line.date, line.value_date || '',
                line.description, line.counterparty_name, line.reference_no, line.debit, line.credit,
                line.balance == null ? null : line.balance, JSON.stringify(line), '', outcome, reason || '', txnId);
        }
        db.prepare(`UPDATE bank_import_batches SET rows_imported = ?, rows_skipped = ?, rows_flagged = ?,
            status = 'committed', committed_at = datetime('now','localtime') WHERE id = ?`)
            .run(imported, skipped, flagged, batchId);
    });
    run();
    const batch = db.prepare('SELECT * FROM bank_import_batches WHERE id = ?').get(batchId);
    logAudit(db, 'bank_import_batches', batchId, 'create', null, batch, userId);
    return {
        success: true,
        batch_id: batchId,
        batch,
        imported, skipped, flagged,
        errors,
        note: 'Imported rows are standalone bank records. No other module was changed.'
    };
}

function listImportBatches(db, params = {}) {
    const where = [];
    const args = [];
    if (params.account_id) { where.push('b.account_id = ?'); args.push(Number(params.account_id)); }
    return db.prepare(`SELECT b.*, COALESCE(a.bank_name, '') account_name,
            (SELECT COUNT(*) FROM bank_statement_lines l WHERE l.batch_id = b.id AND l.outcome = 'skipped_duplicate') duplicates
        FROM bank_import_batches b LEFT JOIN bank_accounts a ON a.id = b.account_id
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY b.id DESC`).all(...args);
}

function listStatementLines(db, params = {}) {
    const where = [];
    const args = [];
    if (params.batch_id) { where.push('l.batch_id = ?'); args.push(Number(params.batch_id)); }
    if (params.account_id) { where.push('l.account_id = ?'); args.push(Number(params.account_id)); }
    if (params.outcome) { where.push('l.outcome = ?'); args.push(params.outcome); }
    return db.prepare(`SELECT l.* FROM bank_statement_lines l
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY l.date, l.line_no LIMIT 2000`).all(...args);
}

// ── Account masks ──────────────────────────────────────────────────────────
function listBankAccountsMasked(db, opts = {}) {
    ensureBankAccounts(db);
    const rows = db.prepare(`SELECT a.*,
            (SELECT COUNT(*) FROM bank_transactions t WHERE t.account_id = a.id) txn_count,
            COALESCE(a.opening_balance, 0)
              + COALESCE((SELECT SUM(t.credit) - SUM(t.debit) FROM bank_transactions t WHERE t.account_id = a.id), 0)
              AS current_balance,
            (SELECT COUNT(*) FROM bank_transactions t WHERE t.account_id = a.id AND t.recon_status <> 'reconciled') unreconciled
        FROM bank_accounts a
        ${opts.include_inactive ? '' : "WHERE a.status = 'Active'"}
        ORDER BY a.id`).all();
    return rows.map(a => ({
        ...a,
        account_number_full: a.account_number || '',
        account_number: opts.reveal ? (a.account_number || '') : maskAccountNumber(a.account_number)
    }));
}

// ── Dashboard ──────────────────────────────────────────────────────────────
function getBankDashboard(db, params = {}) {
    ensureBankAccounts(db);
    const from = params.from_date || '';
    const to = params.to_date || '';
    const accountId = params.account_id ? Number(params.account_id) : null;
    const accounts = accountId
        ? db.prepare('SELECT * FROM bank_accounts WHERE id = ? ORDER BY id').all(accountId)
        : db.prepare('SELECT * FROM bank_accounts ORDER BY id').all();
    const perAccount = accounts.map(a => {
        const before = from
            ? db.prepare(`SELECT COALESCE(SUM(credit),0) c, COALESCE(SUM(debit),0) d FROM bank_transactions
                WHERE account_id = ? AND date < ?`).get(a.id, from)
            : { c: 0, d: 0 };
        const period = db.prepare(`SELECT COALESCE(SUM(credit),0) c, COALESCE(SUM(debit),0) d, COUNT(*) n
            FROM bank_transactions WHERE account_id = ?
            ${from ? 'AND date >= ?' : ''} ${to ? 'AND date <= ?' : ''}`
        ).get(...[a.id, ...(from ? [from] : []), ...(to ? [to] : [])]);
        const open = (a.opening_balance || 0) + before.c - before.d;
        return {
            id: a.id, bank_name: a.bank_name, account_number: maskAccountNumber(a.account_number),
            status: a.status, opening: open, credit: period.c, debit: period.d,
            closing: open + period.c - period.d, txn_count: period.n
        };
    });
    const totals = {
        credit: perAccount.reduce((s, a) => s + a.credit, 0),
        debit: perAccount.reduce((s, a) => s + a.debit, 0),
        net: perAccount.reduce((s, a) => s + a.credit - a.debit, 0)
    };
    const where = [];
    const catArgs = [];
    if (accountId) { where.push('b.account_id = ?'); catArgs.push(accountId); }
    if (from) { where.push('b.date >= ?'); catArgs.push(from); }
    if (to) { where.push('b.date <= ?'); catArgs.push(to); }
    // A category with a row in bank_categories shows its name; a legacy value
    // (the built-in ones such as 'withdrawal') shows a readable label, never the
    // raw key.
    const categories = db.prepare(`SELECT COALESCE(NULLIF(c.name, ''), CASE COALESCE(b.txn_category, 'other')
                WHEN 'withdrawal' THEN 'Withdrawal'
                WHEN 'deposit' THEN 'Deposit'
                WHEN 'transfer_in' THEN 'Transfer In'
                WHEN 'transfer_out' THEN 'Transfer Out'
                WHEN 'bank_charge' THEN 'Bank Charge'
                WHEN 'interest' THEN 'Interest'
                WHEN 'other' THEN 'Other'
                ELSE COALESCE(b.txn_category, 'Other') END) category,
            COALESCE(SUM(b.credit),0) credit, COALESCE(SUM(b.debit),0) debit, COUNT(*) n
        FROM bank_transactions b LEFT JOIN bank_categories c ON c.id = b.category_id
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        GROUP BY 1 ORDER BY (SUM(b.credit) + SUM(b.debit)) DESC`).all(...catArgs);
    const recent = db.prepare(`SELECT b.id, b.date, b.reference_no, b.description, b.counterparty_name,
            b.debit, b.credit, b.txn_category, b.recon_status, COALESCE(a.bank_name,'') account_name
        FROM bank_transactions b LEFT JOIN bank_accounts a ON a.id = b.account_id
        ${accountId ? 'WHERE b.account_id = ?' : ''}
        ORDER BY b.date DESC, b.id DESC LIMIT 10`).all(...(accountId ? [accountId] : []));
    const counts = db.prepare(`SELECT
            COALESCE(SUM(CASE WHEN recon_status <> 'reconciled' OR recon_status IS NULL THEN 1 ELSE 0 END),0) unreconciled,
            COALESCE(SUM(CASE WHEN COALESCE(verification_status,'') <> 'verified' THEN 1 ELSE 0 END),0) unverified,
            COALESCE(SUM(CASE WHEN COALESCE(status,'posted') <> 'posted' THEN 1 ELSE 0 END),0) not_posted,
            COALESCE(SUM(CASE WHEN reference_no IS NULL OR reference_no = '' OR reference_no = 'QR-089' THEN 1 ELSE 0 END),0) weak_reference,
            COUNT(*) total
        FROM bank_transactions ${accountId ? 'WHERE account_id = ?' : ''}`).get(...(accountId ? [accountId] : []));
    return { success: true, from_date: from, to_date: to, accounts: perAccount, totals, categories, recent, counts };
}

// ── Reports (12) ───────────────────────────────────────────────────────────
function _filterSql(params, alias = 'b') {
    const where = [];
    const args = [];
    if (params.account_id) { where.push(`${alias}.account_id = ?`); args.push(Number(params.account_id)); }
    if (params.from_date) { where.push(`${alias}.date >= ?`); args.push(params.from_date); }
    if (params.to_date) { where.push(`${alias}.date <= ?`); args.push(params.to_date); }
    return { where: where.length ? 'WHERE ' + where.join(' AND ') : '', args };
}

const BANK_REPORTS = [
    { key: 'bank_book', title: 'Bank Book (Statement)' },
    { key: 'account_summary', title: 'Account-wise Summary' },
    { key: 'reconciliation_statement', title: 'Bank Reconciliation Statement' },
    { key: 'category_analysis', title: 'Category Analysis' },
    { key: 'cash_deposits', title: 'Cash Deposit Register' },
    { key: 'transfers', title: 'Internal Transfers' },
    { key: 'unreconciled', title: 'Unreconciled / Unverified Items' },
    { key: 'daily_position', title: 'Daily Bank Position' },
    { key: 'monthly_movement', title: 'Monthly Bank Movement' },
    { key: 'charges_interest', title: 'Bank Charges and Interest' },
    { key: 'counterparty_summary', title: 'Counterparty Summary' },
    { key: 'change_log', title: 'Bank Change Log (Audit)' }
];

function getBankReport(db, params = {}) {
    ensureBankAccounts(db);
    const key = params.report || 'bank_book';
    const def = BANK_REPORTS.find(r => r.key === key);
    if (!def) return { success: false, error: 'Unknown report: ' + key };
    const f = _filterSql(params);
    const money = (key2, label, width) => ({ key: key2, label, align: 'right', type: 'money', width: width || 110 });
    let columns = [];
    let rows = [];
    let totals = null;
    let notes = '';

    if (key === 'bank_book') {
        columns = [
            { key: 'date', label: 'Date', width: 90 },
            { key: 'account_name', label: 'Bank / Account', width: 150 },
            { key: 'reference_no', label: 'Reference', width: 100 },
            { key: 'description', label: 'Particulars', width: 230 },
            { key: 'txn_category', label: 'Type', width: 90 },
            money('debit', 'Debit'), money('credit', 'Credit'), money('running_balance', 'Balance')
        ];
        const raw = db.prepare(`SELECT b.*, COALESCE(a.bank_name,'') account_name FROM bank_transactions b
            LEFT JOIN bank_accounts a ON a.id = b.account_id ${f.where} ORDER BY b.date, b.id`).all(...f.args);
        let running = 0;
        rows = raw.map(r => {
            running += (r.credit || 0) - (r.debit || 0);
            return { ...r, txn_category: TXN_CATEGORY_LABELS[r.txn_category] || r.txn_category || '', running_balance: running };
        });
        totals = { debit: rows.reduce((s, r) => s + (r.debit || 0), 0), credit: rows.reduce((s, r) => s + (r.credit || 0), 0) };
    } else if (key === 'account_summary') {
        columns = [
            { key: 'bank_name', label: 'Bank', width: 150 },
            { key: 'account_number', label: 'Account No', width: 120 },
            { key: 'opening', label: 'Opening', align: 'right', type: 'money' },
            money('credit', 'Credits'), money('debit', 'Debits'), money('closing', 'Closing'),
            { key: 'txn_count', label: 'Rows', align: 'right', width: 60 }
        ];
        const dash = getBankDashboard(db, params);
        rows = dash.accounts;
        totals = { credit: dash.totals.credit, debit: dash.totals.debit };
        notes = 'Balances are reported per account and never added into one figure.';
    } else if (key === 'reconciliation_statement') {
        const run = runReconciliation(db, { ...params, save: false });
        if (!run.success) return run;
        rows = (run.lines || []).map(l => ({ ...l }));
        columns = [
            { key: 'date', label: 'Date', width: 90 },
            { key: 'source', label: 'Source', width: 90 },
            { key: 'reference_no', label: 'Reference', width: 100 },
            { key: 'description', label: 'Particulars', width: 220 },
            money('debit', 'Debit'), money('credit', 'Credit'),
            { key: 'status', label: 'Status', width: 110 },
            { key: 'reason', label: 'Note', width: 220 }
        ];
        totals = { debit: run.totals.statement_debit, credit: run.totals.statement_credit };
        const fmtAmt = v => (v == null || v === '' || isNaN(Number(v))) ? 'not known' : Number(v).toFixed(2);
        notes = `Statement closing ${fmtAmt(run.totals.statement_closing)} · ` +
            `App closing ${fmtAmt(run.totals.app_closing)} · difference ${fmtAmt(run.totals.difference)}. ` +
            'Nothing was adjusted to make the difference zero.';
        if (run.no_statement_lines && run.note) notes += ' ' + run.note;
    } else if (key === 'category_analysis') {
        columns = [
            { key: 'category_name', label: 'Category', width: 220 },
            { key: 'direction', label: 'Direction', width: 90 },
            money('credit', 'Credits'), money('debit', 'Debits'),
            { key: 'n', label: 'Rows', align: 'right', width: 60 }
        ];
        rows = db.prepare(`SELECT COALESCE(c.name, b.txn_category, 'Other') category_name,
                CASE COALESCE(c.direction, 'both') WHEN 'credit' THEN 'Money in only'
                    WHEN 'debit' THEN 'Money out only' ELSE 'Both' END direction,
                SUM(b.credit) credit, SUM(b.debit) debit, COUNT(*) n
            FROM bank_transactions b
            LEFT JOIN bank_categories c ON c.name = CASE b.txn_category
                WHEN 'deposit' THEN 'Customer Receipt' WHEN 'withdrawal' THEN 'Supplier Payment'
                WHEN 'bank_charge' THEN 'Bank Charges' WHEN 'interest' THEN 'Other Income'
                WHEN 'transfer_in' THEN 'Cash Deposit' WHEN 'transfer_out' THEN 'Cash Withdrawal' ELSE 'Miscellaneous Expense' END
            ${f.where} GROUP BY category_name, direction ORDER BY (SUM(b.credit) + SUM(b.debit)) DESC`).all(...f.args);
        totals = { credit: rows.reduce((s, r) => s + r.credit, 0), debit: rows.reduce((s, r) => s + r.debit, 0) };
    } else if (key === 'cash_deposits') {
        columns = [
            { key: 'date', label: 'Date', width: 90 },
            { key: 'account_name', label: 'Bank', width: 140 },
            { key: 'reference_no', label: 'Reference', width: 100 },
            { key: 'description', label: 'Particulars', width: 260 },
            money('credit', 'Amount In')
        ];
        const sql = `${f.where ? f.where + ' AND ' : 'WHERE '} (b.txn_category = 'transfer_in'
            OR b.accounting_class = 'cash_to_bank_transfer'
            OR UPPER(b.description) LIKE '%DEBOSIT%' OR UPPER(b.description) LIKE '%DEPOSIT%'
            OR UPPER(b.description) LIKE '%CASH%')`;
        rows = db.prepare(`SELECT b.*, COALESCE(a.bank_name,'') account_name FROM bank_transactions b
            LEFT JOIN bank_accounts a ON a.id = b.account_id ${sql} ORDER BY b.date, b.id`).all(...f.args);
        totals = { credit: rows.reduce((s, r) => s + (r.credit || 0), 0) };
        notes = 'A cash deposit is an internal transfer: cash goes down, bank goes up. It is never income or a sale.';
    } else if (key === 'transfers') {
        columns = [
            { key: 'date', label: 'Date', width: 90 },
            { key: 'transfer_group', label: 'Transfer ID', width: 130 },
            { key: 'account_name', label: 'Account', width: 140 },
            { key: 'description', label: 'Particulars', width: 250 },
            money('debit', 'Out'), money('credit', 'In')
        ];
        const sql = `${f.where ? f.where + ' AND ' : 'WHERE '} b.transfer_group IS NOT NULL AND b.transfer_group <> ''`;
        rows = db.prepare(`SELECT b.*, COALESCE(a.bank_name,'') account_name FROM bank_transactions b
            LEFT JOIN bank_accounts a ON a.id = b.account_id ${sql} ORDER BY b.transfer_group, b.id`).all(...f.args);
        totals = { debit: rows.reduce((s, r) => s + (r.debit || 0), 0), credit: rows.reduce((s, r) => s + (r.credit || 0), 0) };
        notes = 'Each transfer has two linked legs with one transfer ID. Never income or expense.'
            + (rows.length ? '' : ' No linked transfer is recorded yet. Older rows with a Transfer In or Transfer Out category have no second leg, so they are not listed here.');
    } else if (key === 'unreconciled') {
        columns = [
            { key: 'date', label: 'Date', width: 90 },
            { key: 'account_name', label: 'Bank', width: 140 },
            { key: 'reference_no', label: 'Reference', width: 100 },
            { key: 'description', label: 'Particulars', width: 240 },
            money('debit', 'Debit'), money('credit', 'Credit'),
            { key: 'recon_status', label: 'Reconciliation', width: 120 },
            { key: 'verification_status', label: 'Verification', width: 110 }
        ];
        const sql = `${f.where ? f.where + ' AND ' : 'WHERE '} (b.recon_status IS NULL OR b.recon_status <> 'reconciled'
            OR COALESCE(b.verification_status,'') <> 'verified')`;
        rows = db.prepare(`SELECT b.*, COALESCE(a.bank_name,'') account_name FROM bank_transactions b
            LEFT JOIN bank_accounts a ON a.id = b.account_id ${sql} ORDER BY b.date, b.id`).all(...f.args);
        totals = { debit: rows.reduce((s, r) => s + (r.debit || 0), 0), credit: rows.reduce((s, r) => s + (r.credit || 0), 0) };
    } else if (key === 'daily_position') {
        columns = [
            { key: 'date', label: 'Date', width: 100 },
            money('opening', 'Opening'), money('credit', 'Credits'), money('debit', 'Debits'),
            money('closing', 'Closing'), { key: 'n', label: 'Rows', align: 'right', width: 60 }
        ];
        const raw = db.prepare(`SELECT b.date, SUM(b.credit) credit, SUM(b.debit) debit, COUNT(*) n
            FROM bank_transactions b ${f.where} GROUP BY b.date ORDER BY b.date`).all(...f.args);
        const acc = params.account_id
            ? db.prepare('SELECT * FROM bank_accounts WHERE id = ?').get(Number(params.account_id)) : null;
        let opening = acc ? (acc.opening_balance || 0) : 0;
        if (acc && params.from_date) {
            const before = db.prepare(`SELECT COALESCE(SUM(credit),0) c, COALESCE(SUM(debit),0) d FROM bank_transactions
                WHERE account_id = ? AND date < ?`).get(acc.id, params.from_date);
            opening += before.c - before.d;
        }
        rows = raw.map(r => {
            const close = opening + r.credit - r.debit;
            const out = { date: r.date, opening, credit: r.credit, debit: r.debit, closing: close, n: r.n };
            opening = close;
            return out;
        });
        totals = { credit: rows.reduce((s, r) => s + r.credit, 0), debit: rows.reduce((s, r) => s + r.debit, 0) };
        if (!acc) notes = 'All accounts together show net movement only; per-account balances are in Account-wise Summary.';
    } else if (key === 'monthly_movement') {
        columns = [
            { key: 'month', label: 'Month (BS)', width: 110 },
            money('opening', 'Opening'), money('credit', 'Credits'), money('debit', 'Debits'), money('closing', 'Closing')
        ];
        const raw = db.prepare(`SELECT SUBSTR(b.date,1,7) month, SUM(b.credit) credit, SUM(b.debit) debit
            FROM bank_transactions b ${f.where} GROUP BY month ORDER BY month`).all(...f.args);
        const acc = params.account_id
            ? db.prepare('SELECT * FROM bank_accounts WHERE id = ?').get(Number(params.account_id)) : null;
        let opening = acc ? (acc.opening_balance || 0) : 0;
        rows = raw.map(r => {
            const close = opening + r.credit - r.debit;
            const out = { month: r.month, opening, credit: r.credit, debit: r.debit, closing: close };
            opening = close;
            return out;
        });
        totals = { credit: rows.reduce((s, r) => s + r.credit, 0), debit: rows.reduce((s, r) => s + r.debit, 0) };
    } else if (key === 'charges_interest') {
        columns = [
            { key: 'date', label: 'Date', width: 90 },
            { key: 'account_name', label: 'Bank', width: 150 },
            { key: 'description', label: 'Particulars', width: 260 },
            { key: 'kind', label: 'Kind', width: 100 },
            money('debit', 'Charged'), money('credit', 'Received')
        ];
        const sql = `${f.where ? f.where + ' AND ' : 'WHERE '} (b.txn_category IN ('bank_charge','interest')
            OR UPPER(b.description) LIKE '%CHARGE%' OR UPPER(b.description) LIKE '%INTEREST%'
            OR UPPER(b.description) LIKE '%COMMISSION%')`;
        rows = db.prepare(`SELECT b.*, COALESCE(a.bank_name,'') account_name FROM bank_transactions b
            LEFT JOIN bank_accounts a ON a.id = b.account_id ${sql} ORDER BY b.date, b.id`).all(...f.args);
        rows = rows.map(r => ({ ...r, kind: (r.credit || 0) > 0 ? 'Interest / income' : 'Charge / expense' }));
        totals = { debit: rows.reduce((s, r) => s + (r.debit || 0), 0), credit: rows.reduce((s, r) => s + (r.credit || 0), 0) };
    } else if (key === 'counterparty_summary') {
        columns = [
            { key: 'counterparty_name', label: 'Counterparty', width: 240 },
            money('credit', 'Received'), money('debit', 'Paid'), money('net', 'Net'),
            { key: 'n', label: 'Rows', align: 'right', width: 60 }
        ];
        const sql = `${f.where ? f.where + ' AND ' : 'WHERE '} COALESCE(b.counterparty_name,'') <> ''`;
        rows = db.prepare(`SELECT b.counterparty_name, SUM(b.credit) credit, SUM(b.debit) debit,
                SUM(b.credit) - SUM(b.debit) net, COUNT(*) n
            FROM bank_transactions b ${sql} GROUP BY LOWER(b.counterparty_name)
            ORDER BY (SUM(b.credit) + SUM(b.debit)) DESC`).all(...f.args);
        totals = { credit: rows.reduce((s, r) => s + r.credit, 0), debit: rows.reduce((s, r) => s + r.debit, 0) };
    } else if (key === 'change_log') {
        columns = [
            { key: 'created_at', label: 'When', width: 140 },
            { key: 'action', label: 'Action', width: 80 },
            { key: 'record_id', label: 'Row', width: 60 },
            { key: 'user_name', label: 'User', width: 110 },
            { key: 'details', label: 'Details', width: 300 }
        ];
        const limit = Math.min(Number(params.limit) || 500, 2000);
        let raw = [];
        try {
            raw = db.prepare(`SELECT * FROM audit_log WHERE table_name = 'bank_transactions'
                ORDER BY id DESC LIMIT ?`).all(limit);
        } catch (e) { raw = []; }
        rows = raw.map(r => {
            let oldV = {};
            let newV = {};
            try { oldV = JSON.parse(r.old_values || '{}') || {}; } catch (e) { /* ignore */ }
            try { newV = JSON.parse(r.new_values || '{}') || {}; } catch (e) { /* ignore */ }
            const bits = [];
            for (const field of ['date', 'debit', 'credit', 'description', 'reference_no', 'recon_status', 'status']) {
                if (newV[field] != null && String(oldV[field]) !== String(newV[field])) {
                    bits.push(`${field}: ${oldV[field] == null ? '—' : oldV[field]} → ${newV[field]}`);
                }
            }
            return { created_at: r.created_at, action: r.action, record_id: r.record_id,
                user_name: r.user_name || r.user_id || '', details: bits.join('; ') || (r.action || '') };
        });
        notes = 'Every bank change is written here by the audit log. Amounts cannot be changed silently.';
    }

    return {
        success: true,
        report: key,
        title: def.title,
        columns,
        rows,
        totals,
        notes,
        filters: { account_id: params.account_id || null, from_date: params.from_date || '', to_date: params.to_date || '' },
        generated_at: new Date().toISOString(),
        list: BANK_REPORTS
    };
}

// ── Reconciliation ─────────────────────────────────────────────────────────
function _bookRows(db, params) {
    const where = ['t.account_id = ?'];
    const args = [Number(params.account_id)];
    if (params.from_date) { where.push('t.date >= ?'); args.push(params.from_date); }
    if (params.to_date) { where.push('t.date <= ?'); args.push(params.to_date); }
    return db.prepare(`SELECT t.* FROM bank_transactions t WHERE ${where.join(' AND ')} ORDER BY t.date, t.id`).all(...args);
}

function _openingBalance(db, account, fromDate) {
    let opening = account.opening_balance || 0;
    if (fromDate) {
        const before = db.prepare(`SELECT COALESCE(SUM(credit),0) c, COALESCE(SUM(debit),0) d
            FROM bank_transactions WHERE account_id = ? AND date < ?`).get(account.id, fromDate);
        opening += (before.c || 0) - (before.d || 0);
    }
    return opening;
}

/** Days between two date strings. BS dates are converted to AD first. */
function _dayGap(a, b) {
    const toAD = (s) => {
        const text = String(s || '').trim();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
        const year = parseInt(text.slice(0, 4), 10);
        const isBS = typeof bs.isSupportedYear === 'function' && bs.isSupportedYear(year);
        const ad = isBS ? bs.bsToAD(text) : text;
        return ad || null;
    };
    const x = toAD(a);
    const y = toAD(b);
    if (!x || !y) return 999;
    const days = Math.round((Date.parse(x + 'T00:00:00') - Date.parse(y + 'T00:00:00')) / 86400000);
    return Math.abs(isFinite(days) ? days : 999);
}

/**
 * Compare the book with one statement batch (or every statement line on the
 * account). Produces match rows for review. With save:true it stores one run
 * and its matches. No amount is ever changed.
 */
function runReconciliation(db, params = {}, userId = null) {
    ensureBankAccounts(db);
    userId = _safeUser(db, userId);
    const accountId = params.account_id ? Number(params.account_id) : null;
    if (!accountId) return { success: false, error: 'Choose a bank account to reconcile' };
    const account = db.prepare('SELECT * FROM bank_accounts WHERE id = ?').get(accountId);
    if (!account) return { success: false, error: 'Bank account not found' };
    const tolerance = Number.isFinite(Number(params.tolerance)) ? Number(params.tolerance) : 0.005;
    const window = Number.isFinite(Number(params.window_days)) ? Number(params.window_days) : 3;

    let lines;
    if (params.batch_id) {
        lines = db.prepare('SELECT * FROM bank_statement_lines WHERE batch_id = ? ORDER BY date, line_no')
            .all(Number(params.batch_id));
    } else {
        const where = ['account_id = ?'];
        const args = [accountId];
        if (params.from_date) { where.push('date >= ?'); args.push(params.from_date); }
        if (params.to_date) { where.push('date <= ?'); args.push(params.to_date); }
        lines = db.prepare(`SELECT * FROM bank_statement_lines WHERE ${where.join(' AND ')} ORDER BY date, line_no`).all(...args);
    }
    const book = _bookRows(db, { account_id: accountId, from_date: params.from_date, to_date: params.to_date });

    // A history import (for example the workbook sheets) put its rows straight
    // into the book and stored no statement lines. Such a run has nothing to
    // match, so tell the user why every row is "only in the book".
    const noStatementLines = lines.length === 0;
    const noLinesNote = noStatementLines
        ? 'No statement lines are stored for this account or batch, so there is nothing to match. '
            + 'The rows below come from an older history import and are already in the book. '
            + 'Import the bank statement here to compare it line by line.'
        : '';

    const used = new Set();
    const rows = [];

    for (const line of lines) {
        if (line.outcome === 'ignored') continue;
        const amount = (line.credit || 0) > 0 ? line.credit : line.debit;
        const side = (line.credit || 0) > 0 ? 'credit' : 'debit';
        const candidates = book.filter(t => !used.has(t.id)
            && Math.abs((t[side] || 0) - amount) < tolerance
            && _dayGap(t.date, line.date) <= window);
        let pick = null;
        let status = 'unmatched';
        let reason = '';
        if (candidates.length === 1) { pick = candidates[0]; status = 'matched'; }
        else if (candidates.length > 1) {
            const sameRef = candidates.find(c => _clean(c.reference_no).toLowerCase() === _clean(line.reference_no).toLowerCase());
            const sameDay = candidates.find(c => _clean(c.date) === _clean(line.date));
            pick = sameRef || sameDay || null;
            status = pick ? 'matched' : 'partially_matched';
            reason = pick ? 'Several rows of the same amount — the closest one was chosen; check it'
                : `${candidates.length} rows of the same amount — choose the correct one`;
            if (sameRef) reason += ' (same reference)';
        } else {
            const sameRef = book.find(t => !used.has(t.id) && _clean(t.reference_no)
                && _clean(t.reference_no).toLowerCase() === _clean(line.reference_no).toLowerCase());
            if (sameRef) {
                pick = sameRef;
                status = 'discrepancy';
                reason = `Same reference, different amount (book ${((sameRef.debit || 0) + (sameRef.credit || 0)).toFixed(2)} vs statement ${amount.toFixed(2)})`;
            } else {
                status = line.outcome === 'skipped_duplicate' ? 'unmatched' : 'unmatched';
                reason = line.outcome === 'skipped_duplicate'
                    ? 'Already in the book — no matching row found in this period'
                    : 'Only on the statement — not in the book yet';
            }
        }
        if (pick) used.add(pick.id);
        rows.push({
            statement_line_id: line.id,
            bank_txn_id: pick ? pick.id : null,
            date: line.date,
            source: 'Statement',
            reference_no: line.reference_no,
            description: line.description,
            debit: line.debit,
            credit: line.credit,
            status,
            matched_amount: pick ? amount : 0,
            difference: pick ? amount - ((pick[side] || 0)) : amount,
            reason
        });
    }
    // Book rows the statement does not show: book-only (e.g. unpresented, or a
    // row dated after the statement period).
    for (const t of book) {
        if (used.has(t.id)) continue;
        rows.push({
            statement_line_id: null,
            bank_txn_id: t.id,
            date: t.date,
            source: 'Book',
            reference_no: t.reference_no,
            description: t.description || t.counterparty_name,
            debit: t.debit || 0,
            credit: t.credit || 0,
            status: 'unmatched',
            matched_amount: 0,
            difference: (t.credit || 0) - (t.debit || 0),
            reason: 'Only in the book — not on this statement (cheque not cleared, or outside the period)'
        });
    }

    const counts = {
        matched: rows.filter(r => r.status === 'matched').length,
        partially_matched: rows.filter(r => r.status === 'partially_matched').length,
        discrepancy: rows.filter(r => r.status === 'discrepancy').length,
        unmatched: rows.filter(r => r.status === 'unmatched').length,
        reviewed: rows.filter(r => r.status === 'reviewed').length,
        reconciled: rows.filter(r => r.status === 'reconciled').length,
        pending: rows.filter(r => r.status === 'pending').length
    };

    const bookTotal = book.reduce((s, t) => s + (t.credit || 0) - (t.debit || 0), 0);
    const opening = _openingBalance(db, account, params.from_date);
    const statementClosing = lines.length
        ? (lines[lines.length - 1].balance != null ? Number(lines[lines.length - 1].balance) : null) : null;
    const appClosing = opening + bookTotal;
    const totals = {
        statement_credit: lines.reduce((s, l) => s + (l.credit || 0), 0),
        statement_debit: lines.reduce((s, l) => s + (l.debit || 0), 0),
        book_credit: book.reduce((s, t) => s + (t.credit || 0), 0),
        book_debit: book.reduce((s, t) => s + (t.debit || 0), 0),
        app_opening: opening,
        app_closing: appClosing,
        statement_closing: statementClosing,
        difference: statementClosing == null ? null : statementClosing - appClosing
    };

    if (params.save) {
        const info = db.prepare(`INSERT INTO bank_recon_runs
            (account_id, period_from, period_to, statement_opening, statement_closing, app_opening, app_closing,
             difference, pending_count, matched_count, partial_count, unmatched_count, reviewed_count, reconciled_count,
             status, notes, created_by)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'in_progress', ?, ?)`).run(
            accountId, params.from_date || '', params.to_date || '', null, statementClosing, opening, appClosing,
            totals.difference, counts.pending, counts.matched, counts.partially_matched, counts.unmatched,
            counts.reviewed, counts.reconciled, _clean(params.notes), userId);
        const runId = Number(info.lastInsertRowid);
        const ins = db.prepare(`INSERT INTO bank_matches
            (run_id, statement_line_id, bank_txn_id, status, matched_amount, difference, remarks, created_by)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
        db.transaction(() => {
            for (const r of rows) {
                ins.run(runId, r.statement_line_id, r.bank_txn_id, r.status, r.matched_amount || 0, r.difference || 0, r.reason || '', userId);
            }
        })();
        logAudit(db, 'bank_recon_runs', runId, 'create', null,
            db.prepare('SELECT * FROM bank_recon_runs WHERE id = ?').get(runId), userId);
        return { success: true, run_id: runId, lines: rows, counts, totals, saved: true,
            no_statement_lines: noStatementLines, account_name: account.bank_name, note: noLinesNote };
    }
    return { success: true, lines: rows, counts, totals, saved: false,
        no_statement_lines: noStatementLines, account_name: account.bank_name, note: noLinesNote };
}

function getReconRun(db, runId) {
    const run = db.prepare(`SELECT r.*, COALESCE(a.bank_name,'') account_name FROM bank_recon_runs r
        LEFT JOIN bank_accounts a ON a.id = r.account_id WHERE r.id = ?`).get(Number(runId));
    if (!run) return { success: false, error: 'Reconciliation run not found' };
    const matches = db.prepare(`SELECT m.*, l.date, l.description, l.reference_no,
            l.debit statement_debit, l.credit statement_credit
        FROM bank_matches m LEFT JOIN bank_statement_lines l ON l.id = m.statement_line_id
        WHERE m.run_id = ? ORDER BY COALESCE(l.date, ''), m.id`).all(Number(runId));
    return { success: true, run, matches };
}

function listReconRuns(db, params = {}) {
    const where = params.account_id ? 'WHERE r.account_id = ?' : '';
    const args = params.account_id ? [Number(params.account_id)] : [];
    return db.prepare(`SELECT r.*, COALESCE(a.bank_name,'') account_name FROM bank_recon_runs r
        LEFT JOIN bank_accounts a ON a.id = r.account_id ${where} ORDER BY r.id DESC LIMIT 100`).all(...args);
}

/**
 * Attach a statement line to a book row (or confirm the suggested match).
 * Only status/remarks/verification are written. The transaction's money is
 * untouched.
 */
function confirmReconMatch(db, data = {}, userId = null) {
    ensureBankAccounts(db);
    userId = _safeUser(db, userId);
    const matchId = data.match_id ? Number(data.match_id) : null;
    const status = ['pending', 'matched', 'partially_matched', 'unmatched', 'discrepancy', 'reviewed', 'reconciled']
        .includes(data.status) ? data.status : 'matched';
    let match = null;
    if (matchId) {
        match = db.prepare('SELECT * FROM bank_matches WHERE id = ?').get(matchId);
        if (!match) return { success: false, error: 'Match not found' };
    } else if (data.statement_line_id) {
        match = db.prepare('SELECT * FROM bank_matches WHERE statement_line_id = ? ORDER BY id DESC LIMIT 1')
            .get(Number(data.statement_line_id));
    }
    if (!match) return { success: false, error: 'Nothing to confirm — run the reconciliation first' };
    const txnId = data.bank_txn_id ? Number(data.bank_txn_id) : match.bank_txn_id;
    const remarks = _clean(data.remarks) || match.remarks;
    db.prepare(`UPDATE bank_matches SET bank_txn_id = ?, status = ?, remarks = ?,
        updated_at = datetime('now','localtime') WHERE id = ?`).run(txnId || null, status, remarks, match.id);
    let txnChanged = false;
    if (txnId) {
        const txn = db.prepare('SELECT * FROM bank_transactions WHERE id = ?').get(txnId);
        if (txn) {
            const reconStatus = status === 'reconciled' || status === 'matched' ? 'reconciled'
                : status === 'discrepancy' ? 'disputed' : 'unreconciled';
            const verification = status === 'reconciled' || status === 'matched' ? 'verified' : (txn.verification_status || 'pending');
            db.prepare(`UPDATE bank_transactions SET recon_status = ?, recon_date = ?,
                recon_remarks = ?, verification_status = ?, updated_at = datetime('now','localtime')
                WHERE id = ?`).run(reconStatus, _clean(data.recon_date) || _todayBS(), remarks, verification, txnId);
            logAudit(db, 'bank_transactions', txnId, 'update', txn,
                db.prepare('SELECT * FROM bank_transactions WHERE id = ?').get(txnId), userId);
            txnChanged = true;
        }
    }
    const run = db.prepare('SELECT * FROM bank_recon_runs WHERE id = ?').get(match.run_id);
    if (run) {
        const c = db.prepare(`SELECT
            SUM(CASE WHEN status = 'matched' THEN 1 ELSE 0 END) matched,
            SUM(CASE WHEN status = 'partially_matched' THEN 1 ELSE 0 END) partial,
            SUM(CASE WHEN status = 'unmatched' THEN 1 ELSE 0 END) unmatched,
            SUM(CASE WHEN status = 'reviewed' THEN 1 ELSE 0 END) reviewed,
            SUM(CASE WHEN status = 'reconciled' THEN 1 ELSE 0 END) reconciled,
            COUNT(*) total FROM bank_matches WHERE run_id = ?`).get(match.run_id);
        db.prepare(`UPDATE bank_recon_runs SET matched_count = ?, partial_count = ?, unmatched_count = ?,
            reviewed_count = ?, reconciled_count = ? WHERE id = ?`).run(
            c.matched || 0, c.partial || 0, c.unmatched || 0, c.reviewed || 0, c.reconciled || 0, match.run_id);
    }
    return { success: true, match_id: match.id, status, transaction_updated: txnChanged };
}

function closeReconRun(db, data = {}, userId = null) {
    const runId = Number(data.run_id);
    const run = db.prepare('SELECT * FROM bank_recon_runs WHERE id = ?').get(runId);
    if (!run) return { success: false, error: 'Reconciliation run not found' };
    const status = ['in_progress', 'reviewed', 'reconciled'].includes(data.status) ? data.status : 'reviewed';
    db.prepare(`UPDATE bank_recon_runs SET status = ?, notes = ?, completed_at = datetime('now','localtime')
        WHERE id = ?`).run(status, _clean(data.notes) || run.notes || '', runId);
    logAudit(db, 'bank_recon_runs', runId, 'update', run,
        db.prepare('SELECT * FROM bank_recon_runs WHERE id = ?').get(runId), userId);
    return { success: true, run: db.prepare('SELECT * FROM bank_recon_runs WHERE id = ?').get(runId) };
}

// ── Reversal (history kept) ────────────────────────────────────────────────
/**
 * Void a bank row by writing an equal and opposite reversal row. The original
 * stays in the book, marked 'reversed', so no history is lost.
 */
function reverseBankTransaction(db, data = {}, userId = null) {
    ensureBankAccounts(db);
    userId = _safeUser(db, userId);
    const id = Number(data.id);
    const reason = _clean(data.reason) || 'Reversed';
    const original = db.prepare('SELECT * FROM bank_transactions WHERE id = ?').get(id);
    if (!original) return { success: false, error: 'Transaction not found' };
    if (original.status === 'reversed') return { success: false, error: 'This transaction is already reversed' };
    if (original.reversal_of) return { success: false, error: 'A reversal row cannot be reversed again' };
    if (!original.account_id) return { success: false, error: 'Assign a bank account before reversing this row' };
    const ref = `REV-${original.reference_no || original.id}`;
    const info = db.prepare(`INSERT INTO bank_transactions
        (date, reference_no, counterparty_name, description, debit, credit, amount, payment_mode,
         bank_account, txn_type, party_id, match_status, accounting_class, remarks, created_by,
         txn_uid, account_id, txn_category, recon_status, status, reversal_of, source, verification_status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'none', ?, ?, ?, ?, ?, ?, 'reconciled', 'posted', ?, 'reversal', 'verified')`).run(
        data.date || _todayBS(), ref, original.counterparty_name || '',
        `Reversal of #${original.id}: ${original.description || ''}`.trim(),
        original.credit || 0, original.debit || 0, original.amount || 0, original.payment_mode || 'Bank',
        original.bank_account || '', original.txn_type || '', original.accounting_class || 'unclassified',
        `Reversed: ${reason}`, userId, 'rev:' + original.id + ':' + Date.now(), original.account_id,
        original.txn_category || 'other', original.id);
    const reversalId = Number(info.lastInsertRowid);
    db.prepare(`UPDATE bank_transactions SET status = 'reversed', updated_at = datetime('now','localtime') WHERE id = ?`).run(id);
    logAudit(db, 'bank_transactions', id, 'reverse', original,
        db.prepare('SELECT * FROM bank_transactions WHERE id = ?').get(id), userId);
    logAudit(db, 'bank_transactions', reversalId, 'create', null,
        db.prepare('SELECT * FROM bank_transactions WHERE id = ?').get(reversalId), userId);
    return {
        success: true, reversal_id: reversalId,
        original: db.prepare('SELECT * FROM bank_transactions WHERE id = ?').get(id),
        reversal: db.prepare('SELECT * FROM bank_transactions WHERE id = ?').get(reversalId),
        note: 'The original row is kept and marked reversed. Both rows are in the book.'
    };
}

module.exports = {
    BANK_REPORTS,
    _normalizeDate,
    maskAccountNumber,
    listBankCategories,
    saveBankCategory,
    readStatementFile,
    parseCsvText,
    guessMapping,
    previewBankStatement,
    commitBankStatement,
    listImportBatches,
    listStatementLines,
    listBankAccountsMasked,
    getBankDashboard,
    getBankReport,
    runReconciliation,
    getReconRun,
    listReconRuns,
    confirmReconMatch,
    closeReconRun,
    reverseBankTransaction
};
