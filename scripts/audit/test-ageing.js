#!/usr/bin/env node
/**
 * test-ageing.js — receivables / payables ageing buckets
 * ======================================================
 *   node scripts/audit/test-ageing.js
 *
 * Runs on a purpose-built throwaway database (never the live `data/` file), so
 * the bucket boundaries, the FIFO settlement and the ledger tie-out are checked
 * on known numbers instead of whatever the live book happens to contain.
 *
 * Covers:
 *   · the bucket boundaries (0–15 / 16–30 / 31–60 / 60+) at 15/16, 30/31, 60/61
 *   · each open invoice landing in the bucket its age says it belongs to
 *   · a receipt settling the OLDEST invoice first (FIFO), moving money out of 60+
 *   · a purchase bill aged by grand_total − paid_amount
 *   · an opening balance (no documents) shown as Unallocated, not as a bucket
 *   · fully-paid and future-dated documents never entering the buckets
 *   · Σ buckets + Unallocated = the ledger Dr/Cr balance, for every party
 *   · the report totals equalling the sum of the party rows
 *   · the party drill-down returning exactly the documents behind the buckets
 *   · the Excel workbook carrying the same totals as the report
 *   · the as-of date actually cutting the report off (no later documents)
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const Database = require(path.join(ROOT, 'node_modules', 'better-sqlite3'));
const { adToBS, todayBSDate } = require(path.join(ROOT, 'shared', 'bs-calendar'));
const ageing = require(path.join(ROOT, 'shared', 'operations', 'ageing'));
const { buildAgeingWorkbook } = require(path.join(ROOT, 'shared', 'export-ageing'));

let pass = 0, fail = 0;
const failures = [];
function ok(cond, name, extra) {
    if (cond) { pass++; console.log('  ✅ ' + name); }
    else {
        fail++; failures.push(name);
        console.log('  ❌ ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra) : ''));
    }
}
function near(a, b) { return Math.abs(Number(a) - Number(b)) < 0.005; }

// ── Throwaway database ──────────────────────────────────────────────────────
const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'prarambha-ageing-'));
const DB_PATH = path.join(TMP_DIR, 'ageing-test.db');
const db = new Database(DB_PATH);

db.exec(`
    CREATE TABLE parties (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        phone TEXT,
        type TEXT,
        opening_balance REAL DEFAULT 0
    );
    CREATE TABLE sales (
        id INTEGER PRIMARY KEY,
        invoice_no TEXT,
        date TEXT,
        accounting_date TEXT DEFAULT '',
        party_id INTEGER,
        grand_total REAL DEFAULT 0,
        paid_amount REAL DEFAULT 0,
        payment_mode TEXT DEFAULT 'credit',
        status TEXT DEFAULT 'unpaid'
    );
    CREATE TABLE purchases (
        id INTEGER PRIMARY KEY,
        bill_no TEXT,
        date TEXT,
        accounting_date TEXT DEFAULT '',
        party_id INTEGER,
        grand_total REAL DEFAULT 0,
        paid_amount REAL DEFAULT 0,
        payment_mode TEXT DEFAULT 'credit',
        status TEXT DEFAULT 'unpaid'
    );
    CREATE TABLE payments (
        id INTEGER PRIMARY KEY,
        party_id INTEGER,
        date TEXT,
        type TEXT,
        amount REAL DEFAULT 0,
        mode TEXT DEFAULT 'cash',
        reference_type TEXT DEFAULT '',
        reference_id INTEGER
    );
    CREATE TABLE ledger_entries (
        id INTEGER PRIMARY KEY,
        party_id INTEGER,
        date TEXT,
        accounting_date TEXT DEFAULT '',
        reference_type TEXT,
        reference_id INTEGER,
        description TEXT,
        debit REAL DEFAULT 0,
        credit REAL DEFAULT 0
    );
`);

// AD dates are the source of truth here; the app stores BS, so convert.
const bs = (ad) => adToBS(ad);
const AS_OF_AD = '2026-11-29';
const AS_OF = bs(AS_OF_AD);

const parties = [
    { id: 1, name: 'ALPHA DAIRY', phone: '9800000001', type: 'customer', opening: 0 },
    { id: 2, name: 'BETA SUPPLIERS', phone: '9800000002', type: 'supplier', opening: 0 },
    { id: 3, name: 'GAMMA TRADERS', phone: '9800000003', type: 'customer', opening: 700 },
    { id: 4, name: 'DELTA PAID', phone: '9800000004', type: 'customer', opening: 0 },
    { id: 5, name: 'EPSILON FUTURE', phone: '9800000005', type: 'customer', opening: 0 }
];
for (const p of parties) {
    db.prepare('INSERT INTO parties (id, name, phone, type, opening_balance) VALUES (?, ?, ?, ?, ?)')
        .run(p.id, p.name, p.phone, p.type, p.opening);
}

// ALPHA: four invoices, one per bucket (ages 181 / 50 / 28 / 9 days).
const SALES = [
    { id: 101, ad: '2026-06-01', amount: 4000 },   // 181 days → 60+
    { id: 102, ad: '2026-10-10', amount: 3000 },   //  50 days → 31–60
    { id: 103, ad: '2026-11-01', amount: 2000 },   //  28 days → 16–30
    { id: 104, ad: '2026-11-20', amount: 1000 }    //   9 days → 0–15
];
for (const s of SALES) {
    db.prepare(`INSERT INTO sales (id, invoice_no, date, party_id, grand_total, paid_amount, payment_mode, status)
                VALUES (?, ?, ?, 1, ?, 0, 'credit', 'unpaid')`)
        .run(s.id, 'INV-' + s.id, bs(s.ad), s.amount);
    db.prepare(`INSERT INTO ledger_entries (party_id, date, reference_type, reference_id, description, debit, credit)
                VALUES (1, ?, 'sale', ?, ?, ?, 0)`)
        .run(bs(s.ad), s.id, 'Sale INV-' + s.id, s.amount);
}

// A receipt with no invoice reference: FIFO must apply it to the OLDEST invoice.
db.prepare(`INSERT INTO payments (id, party_id, date, type, amount, mode, reference_type, reference_id)
            VALUES (201, 1, ?, 'receipt', 500, 'cash', '', NULL)`).run(bs('2026-11-25'));
db.prepare(`INSERT INTO ledger_entries (party_id, date, reference_type, reference_id, description, debit, credit)
            VALUES (1, ?, 'payment_received', 201, 'Receipt', 0, 500)`).run(bs('2026-11-25'));

// BETA: one open supplier bill (5000 − 1000 paid = 4000, 50 days → 31–60).
db.prepare(`INSERT INTO purchases (id, bill_no, date, party_id, grand_total, paid_amount, payment_mode, status)
            VALUES (301, 'BILL-301', ?, 2, 5000, 1000, 'credit', 'partial')`).run(bs('2026-10-10'));
db.prepare(`INSERT INTO ledger_entries (party_id, date, reference_type, reference_id, description, debit, credit)
            VALUES (2, ?, 'purchase', 301, 'Bill BILL-301', 0, 5000)`).run(bs('2026-10-10'));
db.prepare(`INSERT INTO ledger_entries (party_id, date, reference_type, reference_id, description, debit, credit)
            VALUES (2, ?, 'payment_made', 302, 'Paid', 1000, 0)`).run(bs('2026-10-20'));

// DELTA: fully paid invoice — must not appear anywhere.
db.prepare(`INSERT INTO sales (id, invoice_no, date, party_id, grand_total, paid_amount, payment_mode, status)
            VALUES (105, 'INV-105', ?, 4, 900, 900, 'cash', 'paid')`).run(bs('2026-11-10'));

// EPSILON: invoice dated AFTER the as-of date — not yet due, leaves the buckets.
db.prepare(`INSERT INTO sales (id, invoice_no, date, party_id, grand_total, paid_amount, payment_mode, status)
            VALUES (106, 'INV-106', ?, 5, 800, 0, 'credit', 'unpaid')`).run(bs('2026-12-05'));

console.log('Ageing buckets — ' + DB_PATH + '  (as of ' + AS_OF + ' BS)');

// ── 1. Bucket boundaries ────────────────────────────────────────────────────
console.log('\nBucket boundaries');
ok(ageing.bucketOf(0) === 'd0_15', '0 days → 0–15');
ok(ageing.bucketOf(15) === 'd0_15', '15 days → 0–15 (inclusive)');
ok(ageing.bucketOf(16) === 'd16_30', '16 days → 16–30');
ok(ageing.bucketOf(30) === 'd16_30', '30 days → 16–30 (inclusive)');
ok(ageing.bucketOf(31) === 'd31_60', '31 days → 31–60');
ok(ageing.bucketOf(60) === 'd31_60', '60 days → 31–60 (inclusive)');
ok(ageing.bucketOf(61) === 'd60_plus', '61 days → 60+');
ok(ageing.bucketOf(400) === 'd60_plus', '400 days → 60+');
ok(ageing.bucketOf(-5) === 'd0_15', 'a negative age floors into 0–15 (never a negative bucket)');
ok(ageing.daysBetweenBS(bs('2026-06-01'), AS_OF) === 181, 'daysBetweenBS counts real days (181)', ageing.daysBetweenBS(bs('2026-06-01'), AS_OF));
ok(ageing.daysBetweenBS('2083-99-99', AS_OF) === null, 'an unreadable BS date gives null, not a made-up age');

// ── 2. Report shape ─────────────────────────────────────────────────────────
const report = ageing.getAgeingReport(db, { as_of_date: AS_OF });
const alpha = report.parties.find(p => p.id === 1);
const beta = report.parties.find(p => p.id === 2);
const gamma = report.parties.find(p => p.id === 3);

console.log('\nInvoices land in the right bucket');
ok(!!alpha, 'ALPHA is in the report');
ok(near(alpha.receivable.buckets.d60_plus, 3500), '60+ holds the 4000 invoice less the 500 receipt (3500)', alpha && alpha.receivable.buckets);
ok(near(alpha.receivable.buckets.d31_60, 3000), '31–60 holds the 50-day invoice (3000)');
ok(near(alpha.receivable.buckets.d16_30, 2000), '16–30 holds the 28-day invoice (2000)');
ok(near(alpha.receivable.buckets.d0_15, 1000), '0–15 holds the 9-day invoice (1000)');
ok(near(alpha.receivable.total, 9500), 'ALPHA document total is 9500');
ok(alpha.receivable.count === 4, 'ALPHA has four open documents', alpha && alpha.receivable.count);
ok(near(alpha.dr, 9500), 'ALPHA Dr equals the ledger balance (10000 − 500)');
ok(near(alpha.receivable.unallocated, 0), 'ALPHA has nothing unallocated');
ok(alpha.payable.count === 0, 'ALPHA has no payable documents');

console.log('\nFIFO settlement');
const oldest = alpha.receivable.documents.find(d => d.id === 101);
ok(!!oldest, 'the oldest invoice is still listed');
ok(oldest && near(oldest.outstanding, 3500), 'the receipt settled the OLDEST invoice first (4000 → 3500)', oldest && oldest.outstanding);
ok(oldest && oldest.bucket === 'd60_plus', 'the settled invoice stayed in its own 60+ bucket');
ok(oldest && oldest.days === 181, 'its age is 181 days', oldest && oldest.days);

console.log('\nPayables');
ok(!!beta, 'BETA is in the report');
ok(near(beta.cr, 4000), 'BETA Cr = 5000 − 1000 paid', beta && beta.cr);
ok(near(beta.payable.buckets.d31_60, 4000), 'the 50-day bill sits in 31–60');
ok(beta.payable.count === 1, 'one open bill');
ok(beta.payable.documents[0].total === 5000 && beta.payable.documents[0].settled === 1000,
    'the bill keeps its own total and settled amount');

console.log('\nUnallocated and exclusions');
ok(!!gamma, 'GAMMA (opening balance only) is listed');
ok(near(gamma.receivable.unallocated, 700), 'the opening balance is Unallocated, not a bucket amount');
ok(near(gamma.receivable.buckets.d0_15, 0) && near(gamma.receivable.buckets.d60_plus, 0), 'no bucket is inflated to hold it');
ok(near(gamma.dr, 700), 'GAMMA Dr equals its ledger balance');
ok(!report.parties.find(p => p.id === 4), 'a fully paid invoice never appears');
ok(!report.parties.find(p => p.id === 5), 'an invoice dated after the as-of date is not aged');

// ── 3. Dr/Cr tie-out to the ledger, for every party ─────────────────────────
console.log('\nEvery party ties to the ledger');
let allTie = true;
for (const p of report.parties) {
    const drSum = ageing.BUCKET_KEYS.reduce((s, k) => s + p.receivable.buckets[k], 0) + p.receivable.unallocated;
    const crSum = ageing.BUCKET_KEYS.reduce((s, k) => s + p.payable.buckets[k], 0) + p.payable.unallocated;
    if (!near(drSum, p.dr) || !near(crSum, p.cr)) { allTie = false; console.log('    mismatch', p.name, drSum, p.dr, crSum, p.cr); }
}
ok(allTie, 'Σ buckets + Unallocated = Dr and Cr for every party');

// Every party's net Dr − Cr must equal its opening balance plus its ledger
// movement — the same sum getReceivables()/getPayables() report.
const expectedNet = db.prepare(`
    SELECT COALESCE(SUM(opening_balance), 0)
         + (SELECT COALESCE(SUM(debit - credit), 0) FROM ledger_entries) AS v
      FROM parties`).get().v;
const reportNet = report.parties.reduce((s, p) => s + p.dr - p.cr, 0);
ok(near(reportNet, expectedNet), 'Σ (Dr − Cr) over the report equals opening balances + the ledger',
    [reportNet, expectedNet]);

// ── 4. Totals and summary ───────────────────────────────────────────────────
console.log('\nTotals');
const sumDr = report.parties.reduce((s, p) => s + p.dr, 0);
const sumCr = report.parties.reduce((s, p) => s + p.cr, 0);
ok(near(report.totals.receivable.total, sumDr), 'Receivable total = Σ party Dr', [report.totals.receivable.total, sumDr]);
ok(near(report.totals.payable.total, sumCr), 'Payable total = Σ party Cr', [report.totals.payable.total, sumCr]);
ok(near(report.summary.net, sumDr - sumCr), 'Net = Receivable − Payable');
ok(near(report.summary.overdue_60_receivable, 3500), 'Over-60 receivable is the aged 60+ bucket (3500)');
ok(near(report.totals.receivable.buckets.d0_15,
    report.parties.reduce((s, p) => s + p.receivable.buckets.d0_15, 0)), 'Bucket totals are the column sums');

// ── 5. As-of cutoff ─────────────────────────────────────────────────────────
console.log('\nAs-of cutoff');
const earlier = ageing.getAgeingReport(db, { as_of_date: bs('2026-11-10') });
const alphaEarlier = earlier.parties.find(p => p.id === 1);
ok(alphaEarlier && near(alphaEarlier.receivable.buckets.d0_15, 2000),
    'the 20-Nov invoice is gone and only the 1-Nov one sits in 0–15 at the earlier date',
    alphaEarlier && alphaEarlier.receivable.buckets);
ok(alphaEarlier && alphaEarlier.receivable.count === 3, 'only three invoices remain open at the earlier date');
// The 20-Nov invoice AND the 25-Nov receipt both fall after this cutoff, so the
// ledger carries 4000 + 3000 + 2000 and the documents agree — still tied.
ok(alphaEarlier && near(alphaEarlier.dr, 9000), 'the ledger tie-out follows the same cutoff (9000)', alphaEarlier && alphaEarlier.dr);

// ── 6. Filters and drill-down ───────────────────────────────────────────────
console.log('\nFilters and drill-down');
const recOnly = ageing.getAgeingReport(db, { as_of_date: AS_OF, kind: 'receivable' });
ok(!recOnly.parties.find(p => p.id === 2), 'kind=receivable excludes the supplier');
const payOnly = ageing.getAgeingReport(db, { as_of_date: AS_OF, kind: 'payable' });
ok(!payOnly.parties.find(p => p.id === 1), 'kind=payable excludes the customer');

const detail = ageing.getAgeingPartyDetail(db, { party_id: 1, as_of_date: AS_OF, kind: 'receivable' });
ok(detail.documents.length === 4, 'drill-down returns the four invoices');
ok(near(detail.documents.reduce((s, d) => s + d.outstanding, 0), 9500), 'the drilled documents add up to the party Dr');
ok(detail.documents.every(d => ageing.BUCKET_KEYS.includes(d.bucket)), 'every drilled document carries a bucket');
ok(detail.documents[0].date <= detail.documents[3].date, 'documents are ordered oldest first');
ok(near(detail.total, alpha.dr), 'drill-down total matches the ageing row');

const betaDetail = ageing.getAgeingPartyDetail(db, { party_id: 2, as_of_date: AS_OF, kind: 'payable' });
ok(betaDetail.documents.length === 1 && near(betaDetail.documents[0].outstanding, 4000),
    'the supplier drill-down shows the open bill');

// ── 7. Workbook ─────────────────────────────────────────────────────────────
console.log('\nExcel workbook');
const built = buildAgeingWorkbook(db, { as_of_date: AS_OF });
ok(built.workbook.SheetNames.includes('Ageing'), 'workbook has the Ageing sheet');
ok(built.workbook.SheetNames.includes('Receivable_Detail'), 'workbook has Receivable_Detail');
ok(built.workbook.SheetNames.includes('Payable_Detail'), 'workbook has Payable_Detail');
const sheet = built.workbook.Sheets['Ageing'];
const rows = require(path.join(ROOT, 'node_modules', 'xlsx')).utils.sheet_to_json(sheet, { header: 1 });
const totalRow = rows[rows.length - 1];
ok(totalRow[0] === 'TOTAL', 'the Ageing sheet ends with a TOTAL row');
ok(near(totalRow[totalRow.length - 1], report.totals.payable.total), 'workbook payable total equals the report');
ok(near(totalRow[totalRow.length - 7], report.totals.receivable.total), 'workbook receivable total equals the report');

// ── Summary ─────────────────────────────────────────────────────────────────
db.close();
try { fs.rmSync(TMP_DIR, { recursive: true, force: true }); } catch (e) { /* temp dir */ }

console.log('\n' + '─'.repeat(60));
console.log(`${pass} passed, ${fail} failed`);
if (fail) {
    console.log('Failures:\n  · ' + failures.join('\n  · '));
    process.exit(1);
}
process.exit(0);
