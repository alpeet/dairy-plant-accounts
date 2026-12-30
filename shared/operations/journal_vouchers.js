/**
 * Prarambha Account & Stock Management — Journal Vouchers & Chart of Accounts
 * ==========================================================================
 * A stored, manually entered double-entry journal, separate from the derived
 * journal in general_ledger.js. Only vouchers with status 'posted' are
 * included in the derived General Ledger (Trial Balance, Balance Sheet, Cash
 * Flow). Posting a voucher never edits a sales, purchase, bank, collection or
 * payment document, and no historical document is changed.
 *
 * Lifecycle: draft → approved → posted
 *            draft/approved → cancelled (number is kept, never reused)
 *            posted → reversal voucher (the posted voucher stays unchanged)
 */

const bsCalendar = require('../bs-calendar');
const { round2 } = require('./accounting');
const { logAudit } = require('./audit');
const { fiscalYearOf } = require('./documents');
const { assertPeriodOpen } = require('./period_locks');
const GL = require('./general_ledger');

const ACCOUNT_TYPES = ['asset', 'liability', 'equity', 'income', 'expense'];
const STATUSES = ['draft', 'approved', 'posted', 'cancelled'];
const GROUP_BY_TYPE = {
    asset: 'Current Assets',
    liability: 'Current Liabilities',
    equity: 'Capital & Reserves',
    income: 'Revenue',
    expense: 'Operating Expenses'
};
const BALANCE_TOLERANCE = 0.001;

function ensureJournalTables(db) {
    db.exec(`
        CREATE TABLE IF NOT EXISTS chart_of_accounts (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            code TEXT NOT NULL UNIQUE,
            name TEXT NOT NULL,
            type TEXT NOT NULL CHECK(type IN ('asset', 'liability', 'equity', 'income', 'expense')),
            group_name TEXT DEFAULT '',
            parent_id INTEGER DEFAULT NULL,
            opening_balance REAL DEFAULT 0.0,
            is_system INTEGER NOT NULL DEFAULT 0,
            active INTEGER NOT NULL DEFAULT 1,
            notes TEXT DEFAULT '',
            created_at TEXT DEFAULT (datetime('now', 'localtime')),
            updated_at TEXT DEFAULT (datetime('now', 'localtime')),
            FOREIGN KEY (parent_id) REFERENCES chart_of_accounts(id)
        );
        CREATE TABLE IF NOT EXISTS journal_vouchers (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            voucher_no TEXT NOT NULL UNIQUE,
            fy TEXT NOT NULL DEFAULT '',
            date TEXT NOT NULL,
            reference_no TEXT DEFAULT '',
            narration TEXT DEFAULT '',
            status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft', 'approved', 'posted', 'cancelled')),
            total_debit REAL NOT NULL DEFAULT 0.0,
            total_credit REAL NOT NULL DEFAULT 0.0,
            reversal_of INTEGER DEFAULT NULL,
            review_note TEXT DEFAULT '',
            cancel_reason TEXT DEFAULT '',
            created_by INTEGER DEFAULT NULL,
            created_at TEXT DEFAULT (datetime('now', 'localtime')),
            updated_at TEXT DEFAULT (datetime('now', 'localtime')),
            approved_by INTEGER DEFAULT NULL,
            approved_at TEXT DEFAULT NULL,
            posted_by INTEGER DEFAULT NULL,
            posted_at TEXT DEFAULT NULL,
            cancelled_by INTEGER DEFAULT NULL,
            cancelled_at TEXT DEFAULT NULL
        );
        CREATE TABLE IF NOT EXISTS journal_voucher_lines (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            voucher_id INTEGER NOT NULL,
            account_id INTEGER NOT NULL,
            narration TEXT DEFAULT '',
            debit REAL NOT NULL DEFAULT 0.0,
            credit REAL NOT NULL DEFAULT 0.0,
            line_no INTEGER NOT NULL DEFAULT 1,
            FOREIGN KEY (voucher_id) REFERENCES journal_vouchers(id) ON DELETE CASCADE,
            FOREIGN KEY (account_id) REFERENCES chart_of_accounts(id)
        );
        CREATE TABLE IF NOT EXISTS journal_sequences (
            fy TEXT PRIMARY KEY,
            next_no INTEGER NOT NULL DEFAULT 1
        );
        CREATE INDEX IF NOT EXISTS idx_jv_date ON journal_vouchers(date);
        CREATE INDEX IF NOT EXISTS idx_jv_status ON journal_vouchers(status);
        CREATE INDEX IF NOT EXISTS idx_jvl_voucher ON journal_voucher_lines(voucher_id);
        CREATE INDEX IF NOT EXISTS idx_jvl_account ON journal_voucher_lines(account_id);
    `);

    // Seed the standard accounts that the derived ledger already uses. The
    // codes are the same codes general_ledger.js uses, so posted vouchers
    // merge into the existing accounts and never create a second copy.
    const seed = db.prepare(`INSERT OR IGNORE INTO chart_of_accounts
        (code, name, type, group_name, is_system, active) VALUES (?, ?, ?, ?, 1, 1)`);
    for (const key of Object.keys(GL.ACCOUNTS)) {
        const a = GL.ACCOUNTS[key];
        seed.run(a.code, a.name, a.type, GROUP_BY_TYPE[a.type] || '');
    }
}

// ── Chart of Accounts ───────────────────────────────────────────────────────

function getAccount(db, id) {
    ensureJournalTables(db);
    return db.prepare('SELECT * FROM chart_of_accounts WHERE id = ?').get(id) || null;
}

function listAccounts(db, { include_inactive = false } = {}) {
    ensureJournalTables(db);
    const q = `SELECT a.*,
        (SELECT COUNT(*) FROM journal_voucher_lines l
           JOIN journal_vouchers v ON v.id = l.voucher_id
          WHERE l.account_id = a.id AND v.status <> 'cancelled') AS usage_count
        FROM chart_of_accounts a
        ${include_inactive ? '' : 'WHERE a.active = 1'}
        ORDER BY a.code, a.id`;
    return db.prepare(q).all();
}

function saveAccount(db, data = {}, changedBy = null) {
    ensureJournalTables(db);
    const code = String(data.code || '').trim();
    const name = String(data.name || '').trim();
    const type = String(data.type || '').trim().toLowerCase();
    const groupName = String(data.group_name || '').trim();
    const active = data.active === undefined ? 1 : (Number(data.active) ? 1 : 0);
    if (!code) throw new Error('Account code is required');
    if (!name) throw new Error('Account name is required');
    if (!ACCOUNT_TYPES.includes(type)) throw new Error('Account type must be one of: ' + ACCOUNT_TYPES.join(', '));

    if (data.id) {
        const cur = db.prepare('SELECT * FROM chart_of_accounts WHERE id = ?').get(data.id);
        if (!cur) throw new Error('Account not found');
        if (cur.is_system && code !== cur.code) throw new Error('The code of a standard account cannot be changed');
        if (cur.is_system && type !== cur.type) throw new Error('The type of a standard account cannot be changed');
        const dup = db.prepare('SELECT id FROM chart_of_accounts WHERE code = ? AND id <> ?').get(code, cur.id);
        if (dup) throw new Error(`Account code ${code} already exists`);
        db.prepare(`UPDATE chart_of_accounts
                    SET code = ?, name = ?, type = ?, group_name = ?, active = ?,
                        updated_at = datetime('now', 'localtime')
                    WHERE id = ?`).run(code, name, type, groupName, active, cur.id);
        logAudit(db, 'chart_of_accounts', cur.id, 'update', cur,
            { code, name, type, group_name: groupName, active }, changedBy);
        return getAccount(db, cur.id);
    }

    const dup = db.prepare('SELECT id FROM chart_of_accounts WHERE code = ?').get(code);
    if (dup) throw new Error(`Account code ${code} already exists`);
    const res = db.prepare(`INSERT INTO chart_of_accounts
        (code, name, type, group_name, is_system, active) VALUES (?, ?, ?, ?, 0, ?)`)
        .run(code, name, type, groupName, active);
    logAudit(db, 'chart_of_accounts', res.lastInsertRowid, 'create', null,
        { code, name, type, group_name: groupName, active }, changedBy);
    return getAccount(db, res.lastInsertRowid);
}

function deleteAccount(db, id, changedBy = null) {
    ensureJournalTables(db);
    const cur = db.prepare('SELECT * FROM chart_of_accounts WHERE id = ?').get(id);
    if (!cur) throw new Error('Account not found');
    if (cur.is_system) throw new Error('Standard accounts cannot be deleted. Deactivate the account instead.');
    const used = db.prepare('SELECT COUNT(*) AS c FROM journal_voucher_lines WHERE account_id = ?').get(id).c;
    if (used > 0) throw new Error('This account has journal voucher lines and cannot be deleted. Deactivate it instead.');
    db.prepare('DELETE FROM chart_of_accounts WHERE id = ?').run(id);
    logAudit(db, 'chart_of_accounts', id, 'delete', cur, null, changedBy);
    return { deleted: true, id };
}

// ── Voucher validation & numbering ──────────────────────────────────────────

function _cleanLines(db, lines) {
    if (!Array.isArray(lines) || lines.length < 2) throw new Error('A journal voucher needs at least two lines');
    const out = [];
    for (let i = 0; i < lines.length; i++) {
        const l = lines[i] || {};
        const accountId = Number(l.account_id || 0);
        if (!accountId) throw new Error(`Line ${i + 1}: select an account`);
        const acct = db.prepare('SELECT id, code, name, active FROM chart_of_accounts WHERE id = ?').get(accountId);
        if (!acct) throw new Error(`Line ${i + 1}: account not found`);
        if (!acct.active) throw new Error(`Line ${i + 1}: account ${acct.code} ${acct.name} is inactive`);
        const debit = round2(Number(l.debit || 0));
        const credit = round2(Number(l.credit || 0));
        if (!Number.isFinite(debit) || !Number.isFinite(credit)) throw new Error(`Line ${i + 1}: debit and credit must be numbers`);
        if (debit < 0 || credit < 0) throw new Error(`Line ${i + 1}: debit and credit cannot be negative`);
        if (debit > 0 && credit > 0) throw new Error(`Line ${i + 1}: enter a debit or a credit, not both`);
        if (debit === 0 && credit === 0) throw new Error(`Line ${i + 1}: enter a debit or a credit`);
        out.push({
            account_id: acct.id,
            code: acct.code,
            account_name: acct.name,
            narration: String(l.narration || '').trim(),
            debit,
            credit,
            line_no: out.length + 1
        });
    }
    const totalDebit = round2(out.reduce((s, l) => s + l.debit, 0));
    const totalCredit = round2(out.reduce((s, l) => s + l.credit, 0));
    if (!(totalDebit > 0)) throw new Error('Total debit must be greater than zero');
    const diff = round2(totalDebit - totalCredit);
    if (Math.abs(diff) > BALANCE_TOLERANCE) {
        throw new Error(`Voucher is not balanced. Total debit ${totalDebit.toFixed(2)}, total credit ${totalCredit.toFixed(2)}, difference ${diff.toFixed(2)}`);
    }
    return { lines: out, totalDebit, totalCredit };
}

function _takeVoucherNo(db, date) {
    const fy = fiscalYearOf(date);
    const row = db.prepare('SELECT next_no FROM journal_sequences WHERE fy = ?').get(String(fy));
    const next = row ? Number(row.next_no) || 1 : 1;
    if (row) db.prepare('UPDATE journal_sequences SET next_no = ? WHERE fy = ?').run(next + 1, String(fy));
    else db.prepare('INSERT INTO journal_sequences (fy, next_no) VALUES (?, ?)').run(String(fy), next + 1);
    return { voucherNo: `JV-${fy}-${String(next).padStart(5, '0')}`, fy: String(fy) };
}

function _lineSignature(lines) {
    return lines.map(l => `${l.account_id}:${round2(l.debit)}:${round2(l.credit)}`).sort().join('|');
}

/** Block a second live voucher with the same date, reference and lines. */
function _findDuplicate(db, { date, reference_no, lines, excludeId = 0 }) {
    const candidates = db.prepare(`SELECT id, voucher_no FROM journal_vouchers
        WHERE status IN ('draft', 'approved', 'posted') AND date = ?
          AND IFNULL(reference_no, '') = ? AND id <> ?`)
        .all(date, reference_no || '', excludeId || 0);
    if (!candidates.length) return null;
    const sig = _lineSignature(lines);
    for (const c of candidates) {
        const existing = db.prepare('SELECT account_id, debit, credit FROM journal_voucher_lines WHERE voucher_id = ?').all(c.id);
        if (_lineSignature(existing) === sig) return c;
    }
    return null;
}

function _insertLines(db, voucherId, lines) {
    const ins = db.prepare(`INSERT INTO journal_voucher_lines
        (voucher_id, account_id, narration, debit, credit, line_no) VALUES (?, ?, ?, ?, ?, ?)`);
    for (const l of lines) ins.run(voucherId, l.account_id, l.narration || '', l.debit, l.credit, l.line_no);
}

function _shortDate(value) {
    const s = String(value || '');
    return s.length >= 10 ? s.slice(0, 10) : s;
}

function _periodOpen(db, date) {
    // Period locks are additive. If the table does not exist yet (older book
    // that has not been opened by this version), do not fail the write.
    try { assertPeriodOpen(db, _shortDate(date), 'Journal voucher'); } catch (e) {
        if (/locked/i.test(e.message)) throw e;
    }
}

// ── Voucher reads ───────────────────────────────────────────────────────────

function getVoucher(db, id) {
    ensureJournalTables(db);
    const v = db.prepare(`SELECT v.*,
            cu.username AS created_by_name, au.username AS approved_by_name,
            pu.username AS posted_by_name, xu.username AS cancelled_by_name
        FROM journal_vouchers v
        LEFT JOIN users cu ON cu.id = v.created_by
        LEFT JOIN users au ON au.id = v.approved_by
        LEFT JOIN users pu ON pu.id = v.posted_by
        LEFT JOIN users xu ON xu.id = v.cancelled_by
        WHERE v.id = ?`).get(id);
    if (!v) return null;
    v.lines = db.prepare(`SELECT l.*, a.code AS account_code, a.name AS account_name, a.type AS account_type
        FROM journal_voucher_lines l
        JOIN chart_of_accounts a ON a.id = l.account_id
        WHERE l.voucher_id = ? ORDER BY l.line_no, l.id`).all(id);
    return v;
}

function listVouchers(db, { from_date = '', to_date = '', status = '', account_id = 0, search = '', limit = 200 } = {}) {
    ensureJournalTables(db);
    let q = `SELECT v.*, cu.username AS created_by_name, au.username AS approved_by_name, pu.username AS posted_by_name
        FROM journal_vouchers v
        LEFT JOIN users cu ON cu.id = v.created_by
        LEFT JOIN users au ON au.id = v.approved_by
        LEFT JOIN users pu ON pu.id = v.posted_by
        WHERE 1 = 1`;
    const params = [];
    if (from_date) { q += ' AND v.date >= ?'; params.push(from_date); }
    if (to_date) { q += ' AND v.date <= ?'; params.push(to_date); }
    if (status) { q += ' AND v.status = ?'; params.push(status); }
    if (account_id) {
        q += ' AND EXISTS (SELECT 1 FROM journal_voucher_lines l WHERE l.voucher_id = v.id AND l.account_id = ?)';
        params.push(Number(account_id));
    }
    if (search) {
        q += ' AND (v.voucher_no LIKE ? OR v.reference_no LIKE ? OR v.narration LIKE ?)';
        const s = `%${search}%`;
        params.push(s, s, s);
    }
    q += ' ORDER BY v.date DESC, v.id DESC LIMIT ?';
    const lim = Math.max(1, Math.min(Number(limit) || 200, 1000));
    params.push(lim);
    return db.prepare(q).all(...params);
}

function getVoucherRegister(db, opts = {}) {
    const vouchers = listVouchers(db, opts);
    const totalDebit = round2(vouchers.reduce((s, v) => s + (v.total_debit || 0), 0));
    const totalCredit = round2(vouchers.reduce((s, v) => s + (v.total_credit || 0), 0));
    return {
        generated_at: new Date().toISOString(),
        filters: {
            from_date: opts.from_date || '', to_date: opts.to_date || '',
            status: opts.status || '', account_id: opts.account_id || 0, search: opts.search || ''
        },
        vouchers,
        count: vouchers.length,
        total_debit: totalDebit,
        total_credit: totalCredit
    };
}

/** Posted journal-voucher movement on one account (does not include the derived source entries). */
function getAccountLedger(db, { account_id, from_date = '', to_date = '' } = {}) {
    ensureJournalTables(db);
    const account = getAccount(db, account_id);
    if (!account) throw new Error('Account not found');
    const rows = db.prepare(`SELECT v.id AS voucher_id, v.voucher_no, v.date, v.reference_no,
            v.narration AS voucher_narration, l.narration AS line_narration,
            l.debit, l.credit, l.line_no
        FROM journal_voucher_lines l
        JOIN journal_vouchers v ON v.id = l.voucher_id
        WHERE v.status = 'posted' AND l.account_id = ?
        ORDER BY v.date, v.id, l.line_no`).all(Number(account_id));
    let opening = 0;
    for (const r of rows) if (from_date && r.date < from_date) opening = round2(opening + r.debit - r.credit);
    let running = from_date ? opening : 0;
    const lines = [];
    for (const r of rows) {
        if (!from_date && !to_date) { /* include all */ }
        if (from_date && r.date < from_date) continue;
        if (to_date && r.date > to_date) continue;
        running = round2(running + r.debit - r.credit);
        lines.push({ ...r, balance: running });
    }
    return { account, opening_balance: opening, closing_balance: running, lines };
}

// ── Voucher writes ──────────────────────────────────────────────────────────

function saveVoucher(db, data = {}) {
    ensureJournalTables(db);
    const userId = data.changed_by || data.created_by || null;
    const date = String(data.date || '').trim();
    const check = bsCalendar.validateBSDate(date);
    if (!check.valid) throw new Error('Voucher date: ' + check.reason);
    _periodOpen(db, date);
    const cleaned = _cleanLines(db, data.lines);
    const referenceNo = String(data.reference_no || '').trim();
    const narration = String(data.narration || '').trim();

    return db.transaction(() => {
        if (data.id) {
            const cur = db.prepare('SELECT * FROM journal_vouchers WHERE id = ?').get(data.id);
            if (!cur) throw new Error('Journal voucher not found');
            if (cur.status !== 'draft') {
                throw new Error(`Only draft vouchers can be edited (this voucher is ${cur.status}). Use a reversal or adjustment entry.`);
            }
            const dup = _findDuplicate(db, { date, reference_no: referenceNo, lines: cleaned.lines, excludeId: cur.id });
            if (dup) throw new Error(`This voucher duplicates ${dup.voucher_no} (same date, reference and lines)`);
            db.prepare(`UPDATE journal_vouchers
                        SET date = ?, reference_no = ?, narration = ?, total_debit = ?, total_credit = ?,
                            updated_at = datetime('now', 'localtime')
                        WHERE id = ?`)
                .run(date, referenceNo, narration, cleaned.totalDebit, cleaned.totalCredit, cur.id);
            db.prepare('DELETE FROM journal_voucher_lines WHERE voucher_id = ?').run(cur.id);
            _insertLines(db, cur.id, cleaned.lines);
            logAudit(db, 'journal_vouchers', cur.id, 'update',
                { date: cur.date, reference_no: cur.reference_no, narration: cur.narration, total_debit: cur.total_debit, total_credit: cur.total_credit },
                { date, reference_no: referenceNo, narration, total_debit: cleaned.totalDebit, total_credit: cleaned.totalCredit, lines: cleaned.lines.length },
                userId);
            return getVoucher(db, cur.id);
        }

        const dup = _findDuplicate(db, { date, reference_no: referenceNo, lines: cleaned.lines });
        if (dup) throw new Error(`This voucher duplicates ${dup.voucher_no} (same date, reference and lines)`);
        const { voucherNo, fy } = _takeVoucherNo(db, date);
        const res = db.prepare(`INSERT INTO journal_vouchers
            (voucher_no, fy, date, reference_no, narration, status, total_debit, total_credit, created_by)
            VALUES (?, ?, ?, ?, ?, 'draft', ?, ?, ?)`)
            .run(voucherNo, fy, date, referenceNo, narration, cleaned.totalDebit, cleaned.totalCredit, userId);
        _insertLines(db, res.lastInsertRowid, cleaned.lines);
        logAudit(db, 'journal_vouchers', res.lastInsertRowid, 'create', null,
            { voucher_no: voucherNo, date, reference_no: referenceNo, narration, total_debit: cleaned.totalDebit, total_credit: cleaned.totalCredit, lines: cleaned.lines.length },
            userId);
        return getVoucher(db, res.lastInsertRowid);
    })();
}

function approveVoucher(db, id, userId = null) {
    ensureJournalTables(db);
    return db.transaction(() => {
        const row = db.prepare('SELECT * FROM journal_vouchers WHERE id = ?').get(id);
        if (!row) throw new Error('Journal voucher not found');
        if (row.status !== 'draft') throw new Error(`Only draft vouchers can be approved (this voucher is ${row.status})`);
        // Segregation of duties is opt-in through the setting table.
        let seg = '0';
        try {
            const s = db.prepare("SELECT value FROM settings WHERE key = 'segregation_of_duties'").get();
            if (s) seg = String(s.value);
        } catch (e) { /* settings table missing */ }
        if (seg === '1' && userId && row.created_by && String(userId) === String(row.created_by)) {
            throw new Error('Segregation of duties is enabled: the person who created a voucher cannot approve it');
        }
        db.prepare(`UPDATE journal_vouchers
                    SET status = 'approved', approved_by = ?, approved_at = datetime('now', 'localtime'),
                        review_note = ?, updated_at = datetime('now', 'localtime')
                    WHERE id = ?`).run(userId, '', id);
        logAudit(db, 'journal_vouchers', id, 'update', { status: row.status }, { status: 'approved', approved_by: userId }, userId);
        return getVoucher(db, id);
    })();
}

function returnVoucher(db, id, userId = null, reason = '') {
    ensureJournalTables(db);
    const text = String(reason || '').trim();
    if (text.length < 3) throw new Error('Enter a reason of at least 3 characters for returning the voucher');
    return db.transaction(() => {
        const row = db.prepare('SELECT * FROM journal_vouchers WHERE id = ?').get(id);
        if (!row) throw new Error('Journal voucher not found');
        if (row.status !== 'approved') throw new Error('Only an approved voucher can be returned for correction');
        db.prepare(`UPDATE journal_vouchers
                    SET status = 'draft', approved_by = NULL, approved_at = NULL,
                        review_note = ?, updated_at = datetime('now', 'localtime')
                    WHERE id = ?`).run(text, id);
        logAudit(db, 'journal_vouchers', id, 'update', { status: row.status }, { status: 'draft', review_note: text }, userId);
        return getVoucher(db, id);
    })();
}

function postVoucher(db, id, userId = null) {
    ensureJournalTables(db);
    return db.transaction(() => {
        const row = db.prepare('SELECT * FROM journal_vouchers WHERE id = ?').get(id);
        if (!row) throw new Error('Journal voucher not found');
        if (row.status !== 'approved') throw new Error(`Only an approved voucher can be posted (this voucher is ${row.status})`);
        const check = bsCalendar.validateBSDate(row.date);
        if (!check.valid) throw new Error('Voucher date: ' + check.reason);
        _periodOpen(db, row.date);
        db.prepare(`UPDATE journal_vouchers
                    SET status = 'posted', posted_by = ?, posted_at = datetime('now', 'localtime'),
                        updated_at = datetime('now', 'localtime')
                    WHERE id = ?`).run(userId, id);
        logAudit(db, 'journal_vouchers', id, 'update', { status: row.status }, { status: 'posted', posted_by: userId }, userId);
        return getVoucher(db, id);
    })();
}

function cancelVoucher(db, id, userId = null, reason = '') {
    ensureJournalTables(db);
    const text = String(reason || '').trim();
    if (text.length < 3) throw new Error('Enter a reason of at least 3 characters to cancel the voucher');
    return db.transaction(() => {
        const row = db.prepare('SELECT * FROM journal_vouchers WHERE id = ?').get(id);
        if (!row) throw new Error('Journal voucher not found');
        if (row.status === 'posted') throw new Error('A posted voucher cannot be cancelled. Post a reversal voucher instead.');
        if (row.status === 'cancelled') throw new Error('This voucher is already cancelled');
        db.prepare(`UPDATE journal_vouchers
                    SET status = 'cancelled', cancelled_by = ?, cancelled_at = datetime('now', 'localtime'),
                        cancel_reason = ?, updated_at = datetime('now', 'localtime')
                    WHERE id = ?`).run(userId, text, id);
        logAudit(db, 'journal_vouchers', id, 'update', { status: row.status }, { status: 'cancelled', cancel_reason: text }, userId);
        return getVoucher(db, id);
    })();
}

/** Create a posted voucher that swaps the debit and credit lines of a posted voucher. */
function reverseVoucher(db, id, userId = null, { date = '', reason = '' } = {}) {
    ensureJournalTables(db);
    return db.transaction(() => {
        const src = db.prepare('SELECT * FROM journal_vouchers WHERE id = ?').get(id);
        if (!src) throw new Error('Journal voucher not found');
        if (src.status !== 'posted') throw new Error('Only a posted voucher can be reversed');
        if (src.reversal_of) throw new Error('A reversal voucher cannot itself be reversed');
        const already = db.prepare("SELECT id FROM journal_vouchers WHERE reversal_of = ? AND status = 'posted'").get(src.id);
        if (already) throw new Error('This voucher has already been reversed');
        const rDate = String(date || src.date).trim();
        const check = bsCalendar.validateBSDate(rDate);
        if (!check.valid) throw new Error('Reversal date: ' + check.reason);
        _periodOpen(db, rDate);
        const srcLines = db.prepare('SELECT * FROM journal_voucher_lines WHERE voucher_id = ? ORDER BY line_no, id').all(src.id);
        const swapped = srcLines.map(l => ({
            account_id: l.account_id, narration: l.narration || '',
            debit: round2(l.credit), credit: round2(l.debit), line_no: l.line_no
        }));
        const totalDebit = round2(swapped.reduce((s, l) => s + l.debit, 0));
        const totalCredit = round2(swapped.reduce((s, l) => s + l.credit, 0));
        const { voucherNo, fy } = _takeVoucherNo(db, rDate);
        const note = String(reason || '').trim();
        const narration = `Reversal of ${src.voucher_no}${note ? ': ' + note : ''}`;
        const res = db.prepare(`INSERT INTO journal_vouchers
            (voucher_no, fy, date, reference_no, narration, status, total_debit, total_credit,
             reversal_of, created_by, approved_by, approved_at, posted_by, posted_at)
            VALUES (?, ?, ?, ?, ?, 'posted', ?, ?, ?, ?, ?, datetime('now', 'localtime'), ?, datetime('now', 'localtime'))`)
            .run(voucherNo, fy, rDate, src.reference_no || '', narration, totalDebit, totalCredit,
                src.id, userId, userId, userId);
        _insertLines(db, res.lastInsertRowid, swapped);
        logAudit(db, 'journal_vouchers', res.lastInsertRowid, 'create', null,
            { voucher_no: voucherNo, date: rDate, reversal_of: src.id, status: 'posted', total_debit: totalDebit, total_credit: totalCredit },
            userId);
        return getVoucher(db, res.lastInsertRowid);
    })();
}

module.exports = {
    ACCOUNT_TYPES,
    STATUSES,
    ensureJournalTables,
    getAccount,
    listAccounts,
    saveAccount,
    deleteAccount,
    getVoucher,
    listVouchers,
    getVoucherRegister,
    getAccountLedger,
    saveVoucher,
    approveVoucher,
    returnVoucher,
    postVoucher,
    cancelVoucher,
    reverseVoucher
};
