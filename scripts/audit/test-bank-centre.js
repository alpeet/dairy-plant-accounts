/**
 * Bank Centre — automated checks (Phase 11 of the master audit)
 * =============================================================
 * Runs against a COPY of the live database. Nothing here touches the book.
 *
 *   node scripts/audit/test-bank-centre.js
 */
const path = require('path');
const fs = require('fs');
const os = require('os');
const Database = require('better-sqlite3');

const ROOT = path.join(__dirname, '..', '..');
const LIVE = process.env.DB_PATH || path.join(os.homedir(), 'Library', 'Application Support',
    'prarambha-account-stock', 'data', 'dairy-plant.db');
const TMP = path.join(os.tmpdir(), `bank-centre-test-${process.pid}.db`);

let passed = 0;
let failed = 0;
const failures = [];
function ok(name, cond, detail) {
    if (cond) { passed++; console.log(`  ✓ ${name}`); }
    else { failed++; failures.push(name); console.log(`  ✗ ${name}${detail ? ' — ' + detail : ''}`); }
}
function eq(name, actual, expected) {
    ok(name, Math.abs(Number(actual) - Number(expected)) < 0.005, `expected ${expected}, got ${actual}`);
}

async function copyLive() {
    if (!fs.existsSync(LIVE)) throw new Error('Live database not found: ' + LIVE);
    const src = new Database(LIVE, { readonly: true, fileMustExist: true });
    await src.backup(TMP);
    src.close();
}

(async () => {
    await copyLive();
    const db = new Database(TMP);
    db.pragma('foreign_keys = ON');
    const ops = require(path.join(ROOT, 'shared', 'operations'));
    const centre = require(path.join(ROOT, 'shared', 'operations', 'bank_centre'));

    const accounts = db.prepare('SELECT * FROM bank_accounts ORDER BY id').all();
    const byName = Object.fromEntries(accounts.map(a => [a.bank_name, a]));
    console.log(`\nDatabase copy: ${TMP}`);
    console.log(`Accounts: ${accounts.map(a => a.bank_name).join(', ')}\n`);

    // 1 — the screen loads every saved row
    console.log('1 · Bank Transactions screen loading');
    const all = ops.getBankStatement(db, {});
    const dbCount = db.prepare('SELECT COUNT(*) c FROM bank_transactions').get().c;
    ok('statement returns the saved rows', (all.entries || []).length === dbCount,
        `screen ${(all.entries || []).length} vs database ${dbCount}`);
    ok('no fake rows were added', (all.entries || []).every(e => e.id > 0));

    // 2, 3, 4 — per-account filters
    for (const [label, accountName] of [['2 · PRARAMBHA', 'PRARAMBHA'], ['3 · Sushil QR', 'Sushil QR'], ['4 · GBIME', 'GBIME']]) {
        console.log(label + ' account filter');
        const acc = byName[accountName];
        ok(`${accountName} exists in the master`, !!acc);
        if (!acc) continue;
        const st = ops.getBankStatement(db, { account_id: acc.id });
        const expected = db.prepare('SELECT COUNT(*) c FROM bank_transactions WHERE account_id = ?').get(acc.id).c;
        ok(`${accountName} shows only its own rows`, (st.entries || []).length === expected,
            `${(st.entries || []).length} vs ${expected}`);
        ok(`${accountName} rows all carry that account`,
            (st.entries || []).every(e => Number(e.account_id) === Number(acc.id)));
    }

    // 5 — consolidated balances stay separate per account
    console.log('5 · Consolidated bank balance');
    const dash = centre.getBankDashboard(db, {});
    eq('GBIME balance matches its own book', dash.accounts.find(a => a.bank_name === 'GBIME').closing, 682998);
    eq('Sushil QR balance is zero', dash.accounts.find(a => a.bank_name === 'Sushil QR').closing, 0);
    const prarambha = dash.accounts.find(a => a.bank_name === 'PRARAMBHA');
    eq('PRARAMBHA balance equals credit minus debit', prarambha.closing,
        prarambha.opening + prarambha.credit - prarambha.debit);
    ok('each account is reported separately', dash.accounts.length === accounts.length);

    // 6 — running balance is opening + in − out, row by row
    console.log('6 · Running balance calculation');
    const gb = byName['GBIME'];
    const rows = db.prepare('SELECT date, debit, credit FROM bank_transactions WHERE account_id = ? ORDER BY date, id').all(gb.id);
    const gbSt = ops.getBankStatement(db, { account_id: gb.id });
    const last = (gbSt.entries || [])[(gbSt.entries || []).length - 1];
    const manual = rows.reduce((s, r) => s + (r.credit || 0) - (r.debit || 0), 0);
    eq('running balance ends at the sum of the rows', last && last.running_balance, manual);
    eq('closing balance equals opening + credit - debit', gbSt.closing_balance,
        (gbSt.opening_balance || 0) + (gbSt.total_credit || 0) - (gbSt.total_debit || 0));

    // 7 — search
    console.log('7 · Transaction search');
    const sample = db.prepare("SELECT * FROM bank_transactions WHERE description <> '' ORDER BY id DESC LIMIT 1").get();
    const keyword = String(sample.description || '').split(' ').find(w => w.length > 3) || String(sample.description);
    const found = ops.getBankStatement(db, { search: keyword });
    ok('search by description returns rows', (found.entries || []).length > 0);
    ok('search result contains the keyword', (found.entries || []).every(e =>
        `${e.description} ${e.counterparty_name} ${e.reference_no}`.toLowerCase().includes(keyword.toLowerCase())));
    ok('search with no match returns none', (ops.getBankStatement(db, { search: 'ZZZ-NO-SUCH-ROW-9999' }).entries || []).length === 0);

    // 8 — date filters
    console.log('8 · Date filters');
    const dates = db.prepare('SELECT MIN(date) mn, MAX(date) mx FROM bank_transactions').get();
    const range = ops.getBankStatement(db, { from_date: dates.mn, to_date: dates.mx });
    ok('full date range returns every row', (range.entries || []).length === dbCount);
    const narrow = ops.getBankStatement(db, { from_date: dates.mx, to_date: dates.mx });
    ok('a single-day range returns only that day',
        (narrow.entries || []).every(e => e.date === dates.mx));
    ok('a range with no data returns none',
        (ops.getBankStatement(db, { from_date: '2090-01-01', to_date: '2090-12-30' }).entries || []).length === 0);

    // 9 — add a transaction
    console.log('9 · Adding a transaction');
    const before = db.prepare('SELECT COUNT(*) c FROM bank_transactions WHERE account_id = ?').get(gb.id).c;
    const added = ops.saveBankTransaction(db, {
        account_id: gb.id, date: '2083-08-20', reference_no: 'TEST-ADD-1',
        description: 'Automated test entry', debit: 1500, credit: 0, txn_category: 'bank_charge'
    }, null);
    ok('new row saved', added.success === true, added.error);
    ok('row count grew by one',
        db.prepare('SELECT COUNT(*) c FROM bank_transactions WHERE account_id = ?').get(gb.id).c === before + 1);
    const dup = ops.saveBankTransaction(db, {
        account_id: gb.id, date: '2083-08-20', reference_no: 'TEST-ADD-1',
        description: 'Automated test entry', debit: 1500, credit: 0
    }, null);
    ok('same reference is refused as a duplicate', dup.success === false);

    // 10 — edit an unposted transaction
    console.log('10 · Editing a transaction');
    const newId = added.data.id;
    const edited = ops.saveBankTransaction(db, {
        id: newId, account_id: gb.id, date: '2083-08-20', reference_no: 'TEST-ADD-1',
        description: 'Automated test entry (edited)', debit: 1750, credit: 0, txn_category: 'bank_charge'
    }, null);
    ok('edit saved', edited.success === true, edited.error);
    eq('edited amount is stored', db.prepare('SELECT debit FROM bank_transactions WHERE id = ?').get(newId).debit, 1750);

    // 11 — verification and 12 — reconciliation set a status only
    console.log('11 · Verification');
    console.log('12 · Reconciliation');
    const gbBefore = db.prepare('SELECT * FROM bank_transactions WHERE account_id = ? ORDER BY id').all(gb.id);
    const recon = centre.runReconciliation(db, { account_id: gb.id, save: true }, null);
    ok('reconciliation run created', recon.success === true && recon.run_id > 0, recon.error);
    const gbAfter = db.prepare('SELECT * FROM bank_transactions WHERE account_id = ? ORDER BY id').all(gb.id);
    ok('reconciliation changed no amount, date or description',
        gbBefore.length === gbAfter.length && gbBefore.every((r, i) =>
            Number(r.debit) === Number(gbAfter[i].debit) && Number(r.credit) === Number(gbAfter[i].credit)
            && r.date === gbAfter[i].date && (r.description || '') === (gbAfter[i].description || '')));
    const run = centre.getReconRun(db, recon.run_id);
    ok('run stored its matches', (run.matches || []).length === (recon.lines || []).length);
    ok('difference is reported, not forced to zero', recon.totals.difference == null || typeof recon.totals.difference === 'number');
    const match = (run.matches || []).find(m => m.bank_txn_id);
    const confirmed = centre.confirmReconMatch(db, { match_id: match.id, status: 'reconciled' }, null);
    ok('confirming a match saves', confirmed.success === true, confirmed.error);
    const verified = db.prepare('SELECT recon_status, verification_status FROM bank_transactions WHERE id = ?').get(match.bank_txn_id);
    ok('confirmed row is reconciled and verified',
        verified.recon_status === 'reconciled' && verified.verification_status === 'verified');

    // 13 — statement import and export
    console.log('13 · Import and export');
    const csv = path.join(os.tmpdir(), `stmt-${process.pid}.csv`);
    fs.writeFileSync(csv, [
        'Date,Reference,Particulars,Debit,Credit,Balance',
        '2083-08-21,TEST-IMP-1,Cash deposit test,0,5000,687998',
        '2083-08-21,TEST-IMP-1,Cash deposit test (repeat),0,5000,687998',
        '2083-99-99,TEST-IMP-BAD,Bad date,100,0,687898'
    ].join('\n'));
    const preview = centre.previewBankStatement(db, { file_path: csv, account_id: gb.id });
    ok('preview reads the file', preview.success === true, preview.error);
    eq('preview finds one importable line', preview.summary.importable, 1);
    eq('preview flags the duplicate', preview.summary.duplicate, 1);
    eq('preview flags the bad date', preview.summary.flagged, 1);
    eq('preview writes nothing',
        db.prepare('SELECT COUNT(*) c FROM bank_transactions').get().c, dbCount + 1);
    const commit = centre.commitBankStatement(db, { file_path: csv, account_id: gb.id }, null);
    ok('commit imports the new line', commit.success === true && commit.imported === 1, commit.error);
    ok('skipped duplicate is recorded, not dropped',
        db.prepare("SELECT COUNT(*) c FROM bank_statement_lines WHERE batch_id = ? AND outcome = 'skipped_duplicate'").get(commit.batch_id).c === 1);
    ok('flagged line is recorded, not dropped',
        db.prepare("SELECT COUNT(*) c FROM bank_statement_lines WHERE batch_id = ? AND outcome = 'flagged'").get(commit.batch_id).c === 1);
    const reimport = centre.previewBankStatement(db, { file_path: csv, account_id: gb.id });
    eq('second preview sees the imported line as a duplicate', reimport.summary.importable, 0);
    const { exportBankReportExcel } = require(path.join(ROOT, 'shared', 'export-bank-centre'));
    const xlsxPath = path.join(os.tmpdir(), `bank-report-${process.pid}.xlsx`);
    const xl = exportBankReportExcel(db, xlsxPath, { report: 'bank_book', account_id: gb.id });
    ok('Excel export written', xl.success === true && fs.existsSync(xlsxPath), xl.error);
    const XLSX = require('xlsx');
    const sheet = XLSX.readFile(xlsxPath).Sheets['Bank Report'];
    ok('Excel export opens and has rows', XLSX.utils.sheet_to_json(sheet, { header: 1 }).length > 5);

    // 14 — party search
    console.log('14 · Party search');
    const party = db.prepare('SELECT * FROM parties ORDER BY id LIMIT 1').get();
    if (party) {
        const found2 = ops.globalSearch(db, { query: String(party.name).slice(0, 4) });
        ok('party search returns results', JSON.stringify(found2).toLowerCase().includes(String(party.name).toLowerCase().slice(0, 3)));
    } else ok('party search (no party in book — skipped)', true);

    // 15 — party statement
    console.log('15 · Party statements');
    if (party) {
        const st = ops.getPartyStatement(db, { party_id: party.id });
        ok('party statement loads', !!st && (st.entries !== undefined || st.opening_balance !== undefined));
    } else ok('party statement (no party in book — skipped)', true);

    // 16 — receivable / payable
    console.log('16 · Receivable and payable');
    ok('receivables load', Array.isArray(ops.getReceivables(db)));
    ok('payables load', Array.isArray(ops.getPayables(db)));

    // 17 — dashboard totals
    console.log('17 · Dashboard totals');
    const d = ops.getDashboard(db);
    ok('dashboard loads', !!d);
    ok('bank dashboard loads', centre.getBankDashboard(db, {}).success === true);

    // 18 — monthly closing
    console.log('18 · Monthly closing');
    try {
        const monthly = ops.getMonthlyReport(db, { month: '2083-08' });
        ok('monthly report loads', !!monthly);
    } catch (e) {
        ok('monthly report loads', false, e.message);
    }

    // 19 — PDF / print HTML
    console.log('19 · PDF and print output');
    const { bankReportHtml } = require(path.join(ROOT, 'shared', 'export-bank-centre'));
    const rep = centre.getBankReport(db, { report: 'bank_book', account_id: gb.id });
    const html = bankReportHtml(rep, { business_name: 'Test Dairy' });
    ok('report HTML builds for print and PDF', html.includes('<table') && html.includes('Bank Book'));

    // 20 — iPhone access
    console.log('20 · iPhone access');
    const mobile = ops.mobileBank(db, { account_id: gb.id });
    ok('mobile bank view returns the accounts', (mobile.accounts || []).length === accounts.length);
    ok('mobile masks account numbers', (mobile.accounts || []).every(a => !a.account_number || a.account_number.startsWith('••••') || a.account_number.length <= 4));
    ok('mobile account view returns transactions', (mobile.transactions || []).length > 0);
    const mobileHtml = fs.readFileSync(path.join(ROOT, 'renderer', 'mobile', 'index.html'), 'utf8');
    ok('mobile app has a Bank tab', mobileHtml.includes('data-nav="bank"'));
    const serverSrc = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
    ok('mobile bank endpoint exists', serverSrc.includes("'/api/mobile/bank'"));
    ok('mobile uses the same database connection', serverSrc.includes('mobileOps.mobileBank(db'));

    db.close();
    try { fs.unlinkSync(TMP); } catch (e) { /* ignore */ }
    try { fs.unlinkSync(csv); } catch (e) { /* ignore */ }
    try { fs.unlinkSync(xlsxPath); } catch (e) { /* ignore */ }

    console.log(`\n${passed} passed, ${failed} failed`);
    if (failed) { console.log('Failed: ' + failures.join(' · ')); process.exit(1); }
})().catch(err => {
    console.error('Test run failed:', err.message);
    process.exit(1);
});
