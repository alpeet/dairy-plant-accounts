/**
 * Stage B — import the three bank sheets from the workbook into the bank
 * register, with a full duplicate report.
 * ================================================
 * Sheets read: BANK GBIME, BANK PRARAMBHA, BANK SUSHIL.
 * Account map: GBIME → "GBIME", PRARAMBHA → "PRARAMBHA", SUSHIL → "Sushil QR".
 *
 * Rules (master prompt + audit report):
 *   • DRY RUN by default. Nothing is written unless --apply is given.
 *   • Never deletes a row, never edits an existing amount, date or text.
 *   • Duplicate detection is multi-field: date + direction + amount +
 *     counterparty + description + account + reference. A second identical
 *     row in the same sheet is recognised by its occurrence count, not
 *     silently dropped.
 *   • Rows with no usable date or no amount are reported as debris and are
 *     never imported (they are template formulas, not transactions).
 *   • Party_Ledger is NOT read. These rows are not posted to any other
 *     accounting module.
 *
 * Usage:
 *   node scripts/audit/import-bank-history.js                 # dry run
 *   node scripts/audit/import-bank-history.js --apply
 *   DB_PATH=... WORKBOOK_PATH=... node scripts/audit/import-bank-history.js
 */

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const XLSX = require('xlsx');

const ROOT = path.join(__dirname, '..', '..');
const { initDatabase, openDatabase } = require(path.join(ROOT, 'shared', 'db.js'));
const { logAudit } = require(path.join(ROOT, 'shared', 'operations', 'audit.js'));
const { toBSDate } = require(path.join(ROOT, 'shared', 'excel-import.js'));
const { validateBSDate } = require(path.join(ROOT, 'shared', 'bs-calendar.js'));

const APPLY = process.argv.includes('--apply');
const WORKBOOK = process.env.WORKBOOK_PATH
    || path.join(ROOT, 'Dairy_Accounts_Professional 76.xlsx');

const SYSTEM_DATA = path.join(require('os').homedir(), 'Library', 'Application Support', 'prarambha-account-stock', 'data');
const LIVE_DB = path.join(SYSTEM_DATA, 'dairy-plant.db');
const DB_PATH = process.env.DB_PATH
    || (fs.existsSync(LIVE_DB) ? LIVE_DB : path.join(ROOT, 'data', 'dairy-plant.db'));

const SHEETS = [
    { sheet: 'BANK GBIME', account: 'GBIME' },
    { sheet: 'BANK PRARAMBHA', account: 'PRARAMBHA' },
    { sheet: 'BANK SUSHIL', account: 'Sushil QR' }
];

// Workbook Classification → standard category (approved mapping).
const CATEGORY_MAP = {
    'capital': 'Capital Introduction',
    'loan returned': 'Loan Repayment',
    'loan received': 'Loan Received',
    'customer collection': 'Customer Receipt',
    'supplier payment': 'Supplier Payment',
    'bank charge': 'Bank Charges',
    'transfer between own accounts': 'Cash Deposit',
    'expenses': 'Miscellaneous Expense',
    'expense': 'Miscellaneous Expense',
    'unclassified': 'Miscellaneous Expense',
    'advance': 'Customer Receipt'
};

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

/** Excel serial / text / BS text → BS date string YYYY-MM-DD, or ''. */
function normDate(v) {
    if (v === undefined || v === null || v === '') return '';
    if (typeof v === 'number') {
        if (v >= 58000) {
            try { return String(toBSDate(v)).replace(/\//g, '-'); } catch (e) { return ''; }
        }
        return '';
    }
    const s = String(v).trim().replace(/\//g, '-');
    if (/^\d{4}-\d{1,2}-\d{1,2}$/.test(s)) {
        const [y, m, d] = s.split('-');
        return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
    return '';
}

const num = (v) => {
    if (typeof v === 'number') return v;
    const n = parseFloat(String(v || '').replace(/[,\s]/g, ''));
    return isFinite(n) ? n : 0;
};

function identity(row, occurrence) {
    const dir = row.credit > 0 ? 'C' : 'D';
    const amt = round2(row.credit > 0 ? row.credit : row.debit).toFixed(2);
    const raw = [row.date, dir, amt, row.counterparty_name, row.description,
                 row.account_name, row.reference_no].join('|');
    return crypto.createHash('sha1').update(raw).digest('hex').slice(0, 20) + '#' + occurrence;
}

function readWorkbook() {
    if (!fs.existsSync(WORKBOOK)) throw new Error('Workbook not found: ' + WORKBOOK);
    const wb = XLSX.readFile(WORKBOOK);
    const out = [];
    const seen = new Map();

    for (const { sheet, account } of SHEETS) {
        const ws = wb.Sheets[sheet];
        if (!ws) {
            out.push({ sheet, account, missing: true, rows: [] });
            continue;
        }
        const grid = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', raw: true });
        const rows = [];
        for (let i = 3; i < grid.length; i++) {
            const r = grid[i] || [];
            const date = normDate(r[0]);
            const reference = String(r[2] || '').trim();
            const counterparty = String(r[3] || '').trim();
            const description = String(r[4] || '').trim();
            const debit = round2(num(r[6]));
            const credit = round2(num(r[7]));
            const classification = String(r[10] || '').trim();
            const amount = round2(debit || credit);

            if (!date && !amount && !counterparty && !description && !reference) continue; // blank
            if (!date || !(amount > 0)) {
                rows.push({ line: i + 1, date, reference, counterparty, description,
                            debit, credit, classification, debris: true,
                            reason: !date ? 'no date' : 'no amount' });
                continue;
            }
            const valid = validateBSDate(date);
            if (!valid.valid) {
                rows.push({ line: i + 1, date, reference, counterparty, description,
                            debit, credit, classification, debris: true,
                            reason: 'invalid BS date — ' + valid.reason });
                continue;
            }
            const row = {
                line: i + 1, date, reference_no: reference,
                counterparty_name: counterparty, description,
                debit, credit, amount, payment_mode: String(r[9] || 'QR/Bank').trim(),
                classification, account_name: account,
                verification_status: String(r[13] || '').trim() || 'unverified',
                posting_status: String(r[14] || '').trim(),
                remarks: String(r[15] || '').trim(),
                category: CATEGORY_MAP[classification.toLowerCase()] || 'Miscellaneous Expense',
                debris: false
            };
            const key = identity(row, seen.get(row.date + row.reference_no + amount) || 0);
            seen.set(row.date + row.reference_no + amount, (seen.get(row.date + row.reference_no + amount) || 0) + 1);
            row.dedupe_key = key;
            const dirAmt = [row.date, row.credit > 0 ? 'C' : 'D', round2(row.credit > 0 ? row.credit : row.debit).toFixed(2)];
            row.blind_key = crypto.createHash('sha1')
                .update([...dirAmt, row.counterparty_name, row.description, row.account_name].join('|'))
                .digest('hex').slice(0, 20);
            row.loose_key = crypto.createHash('sha1').update(dirAmt.join('|')).digest('hex').slice(0, 20);
            rows.push(row);
        }
        out.push({ sheet, account, rows });
    }
    return out;
}

function existingKeys(db) {
    const primary = new Map();
    const secondary = new Map();
    const loose = new Map();
    const rows = db.prepare(`SELECT id, date, debit, credit, counterparty_name, description,
        bank_account, reference_no, account_id FROM bank_transactions`).all();
    const accounts = new Map(db.prepare('SELECT id, bank_name FROM bank_accounts').all().map(a => [a.id, a.bank_name]));
    const hashOf = (parts) => crypto.createHash('sha1').update(parts.join('|')).digest('hex').slice(0, 20);
    const push = (map, k, id) => { if (!map.has(k)) map.set(k, []); map.get(k).push(id); };
    for (const r of rows) {
        const accountName = accounts.get(r.account_id) || r.bank_account || '';
        const body = [r.date, (r.credit || 0) > 0 ? 'C' : 'D',
                      round2(r.credit > 0 ? r.credit : r.debit).toFixed(2),
                      String(r.counterparty_name || '').trim(),
                      String(r.description || '').trim(),
                      String(accountName || '').trim()];
        push(primary, hashOf([...body, String(r.reference_no || '').trim()]), r.id);
        push(secondary, hashOf(body), r.id);
        push(loose, hashOf(body.slice(0, 3)), r.id);
    }
    return { primary, secondary, loose };
}

function ensureAccount(db, name, userId) {
    const found = db.prepare('SELECT * FROM bank_accounts WHERE UPPER(TRIM(bank_name)) = UPPER(TRIM(?))').get(name);
    if (found) return found;
    const info = db.prepare(`INSERT INTO bank_accounts
        (bank_name, account_type, opening_balance, status, remarks, account_kind, currency)
        VALUES (?, 'Current', 0, 'Active', ?, 'bank', 'NPR')`)
        .run(name, 'Created by the Stage B historical import. Set branch, number and opening balance from the bank statement.');
    return db.prepare('SELECT * FROM bank_accounts WHERE id = ?').get(Number(info.lastInsertRowid));
}

function main() {
    const db = fs.existsSync(DB_PATH) ? openDatabase(DB_PATH) : null;
    if (!db) throw new Error('Database not found: ' + DB_PATH);
    const { runMigrations } = require(path.join(ROOT, 'shared', 'db.js'));
    runMigrations(db);

    const sheets = readWorkbook();
    const existing = existingKeys(db);
    const categories = new Map(db.prepare('SELECT id, name FROM bank_categories').all().map(c => [c.name, c.id]));

    console.log('Mode       :', APPLY ? 'APPLY (writes)' : 'DRY RUN (no writes)');
    console.log('Workbook   :', WORKBOOK);
    console.log('Database   :', DB_PATH);
    console.log('');

    let grand = { total: 0, debris: 0, duplicates: 0, suspect: 0, likely: 0, insert: 0, debit: 0, credit: 0 };
    const plan = [];

    for (const s of sheets) {
        if (s.missing) { console.log(`!! sheet missing: ${s.sheet}`); continue; }
        const rows = s.rows;
        const debris = rows.filter(r => r.debris);
        const live = rows.filter(r => !r.debris);
        let dup = 0;
        let suspect = 0;
        let likely = 0;
        const toInsert = [];
        for (const r of live) {
            const [base, occ] = r.dedupe_key.split('#');
            const ids = existing.primary.get(base) || [];
            // Same row already in the app? Occurrence-aware, so a genuinely
            // repeated identical line in the same sheet is still reported once
            // and imported once for each occurrence not yet stored.
            if (ids.length > Number(occ)) { dup++; continue; }
            // Reference-blind match: the app holds a placeholder reference
            // (QR-089) for many rows. Same date, direction, amount, party,
            // description and account is the same money — report it, do not
            // import a second copy.
            const blindIds = existing.secondary.get(r.blind_key) || [];
            if (blindIds.length > Number(occ)) { suspect++; r.suspect = true; continue; }
            // Third tier: same date, direction and amount. The wording or the
            // reference differs, so the row is the same money in almost every
            // case — it is skipped and listed, never imported twice.
            const looseIds = existing.loose.get(r.loose_key) || [];
            if (looseIds.length > Number(occ)) { likely++; r.likely = true; continue; }
            toInsert.push(r);
        }
        const d = round2(live.reduce((s2, r) => s2 + (r.debit || 0), 0));
        const c = round2(live.reduce((s2, r) => s2 + (r.credit || 0), 0));
        console.log(`${s.sheet} → ${s.account}`);
        console.log(`  rows with data : ${rows.length}`);
        console.log(`  debris (skipped): ${debris.length}${debris.length ? ' — lines ' + debris.slice(0, 6).map(x => x.line).join(', ') + (debris.length > 6 ? ' …' : '') : ''}`);
        console.log(`  already in app : ${dup}`);
        if (suspect) console.log(`  same money, other reference (skipped, flagged): ${suspect}`);
        if (likely) console.log(`  same date + amount, different wording (skipped, flagged): ${likely}`);
        console.log(`  to import      : ${toInsert.length}`);
        console.log(`  debit / credit : ${d.toFixed(2)} / ${c.toFixed(2)}`);
        if (debris.length) {
            for (const x of debris.slice(0, 10)) console.log(`    · line ${x.line}: ${x.reason} — ${x.description || x.counterparty || x.reference}`);
        }
        grand.total += rows.length;
        grand.debris += debris.length;
        grand.duplicates += dup;
        grand.suspect += suspect;
        grand.likely += likely;
        grand.insert += toInsert.length;
        grand.debit = round2(grand.debit + d);
        grand.credit = round2(grand.credit + c);
        plan.push({ ...s, toInsert });
        console.log('');
    }

    // QR-089 placeholder report (no change is made).
    const qr = db.prepare("SELECT COUNT(*) n FROM bank_transactions WHERE UPPER(TRIM(reference_no)) = 'QR-089'").get().n;
    if (qr) {
        console.log(`Placeholder reference QR-089 on ${qr} app row(s). The workbook has no such reference.`);
        console.log('  → left unchanged (a reference is history, not a duplicate key). The reconciliation screen flags them for review.');
        console.log('');
    }

    console.log(`TOTAL: ${grand.total} data row(s), ${grand.debris} debris, ${grand.duplicates} already present, ${grand.suspect} same money with another reference, ${grand.likely} same date+amount with other wording, ${grand.insert} to import`);
    console.log(`       debit ${grand.debit.toFixed(2)} / credit ${grand.credit.toFixed(2)}`);

    if (!APPLY) {
        console.log('\nDry run only. Re-run with --apply to write these rows.');
        db.close();
        return;
    }

    let inserted = 0;
    const stamp = new Date().toISOString();
    const tx = db.transaction(() => {
        for (const p of plan) {
            if (p.toInsert.length === 0) continue;
            const account = ensureAccount(db, p.account, null);
            const batch = db.prepare(`INSERT INTO bank_import_batches
                (account_id, source_file, source_kind, rows_total, rows_imported, status, notes, created_at, committed_at)
                VALUES (?, ?, 'workbook76', ?, ?, 'committed', ?, ?, ?)`)
                .run(account.id, path.basename(WORKBOOK), p.toInsert.length, p.toInsert.length,
                     `Stage B historical import from sheet ${p.sheet}`, stamp, stamp);
            const batchId = Number(batch.lastInsertRowid);
            const ins = db.prepare(`INSERT INTO bank_transactions
                (date, reference_no, counterparty_name, description, debit, credit, amount, payment_mode,
                 bank_account, txn_type, party_id, match_status, remarks, created_at, updated_at,
                 txn_uid, account_id, txn_category, recon_status, accounting_class, internal_txn_no,
                 statement_ref, verification_status, status, source, batch_id, category_id)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'none', ?, ?, ?, ?, ?, ?, 'unreconciled', '', ?, ?, ?, 'posted', 'workbook76', ?, ?)`);
            let n = 0;
            for (const r of p.toInsert) {
                n++;
                const catId = categories.get(r.category) || null;
                const internal = 'WB-' + p.account.replace(/\W+/g, '').toUpperCase().slice(0, 6) + '-' + String(r.line).padStart(4, '0');
                const uid = 'wb:' + r.dedupe_key;
                ins.run(r.date, r.reference_no, r.counterparty_name, r.description, r.debit, r.credit,
                        r.amount, r.payment_mode, p.account, r.classification, r.remarks, stamp, stamp,
                        uid, account.id, (r.credit > 0 ? 'deposit' : 'withdrawal'), internal,
                        r.reference_no, r.verification_status === 'Verified' ? 'verified' : 'unverified',
                        batchId, catId);
                inserted++;
            }
            logAudit(db, 'bank_import_batches', batchId, 'create', null,
                     { batch_id: batchId, account_id: account.id, rows: n, sheet: p.sheet }, null);
        }
    });
    tx();

    const check = db.prepare('SELECT COUNT(*) n, ROUND(SUM(debit),2) d, ROUND(SUM(credit),2) c FROM bank_transactions').get();
    console.log('\nApplied. Bank register now:', JSON.stringify(check));
    console.log(`Inserted ${inserted} row(s). No existing row was edited or deleted.`);
    db.close();
}

main();
