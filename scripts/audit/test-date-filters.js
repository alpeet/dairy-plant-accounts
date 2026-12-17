#!/usr/bin/env node
/**
 * test-date-filters.js — date-range filtering and party-statement completeness
 * ==========================================================================
 *   node scripts/audit/test-date-filters.js
 *
 * Runs against a THROWAWAY COPY of the real database (taken with SQLite's own
 * online backup API, so a WAL database is never copied torn; the live file is
 * only ever read). Exit 0 = all checks pass, 1 = at least one failure.
 *
 * Covers:
 *   · the payment register range narrowing to one Bikram Sambat month
 *   · inclusive start / end dates and a single-day range
 *   · a month with no transactions returning nothing (not the running month)
 *   · an empty bound meaning "no filter" in the daily cash collection engine
 *   · the party statement defaulting to the whole book, so imported
 *     collections (ledger rows with no payments record) are not hidden
 *   · every party's statement carrying its own collection rows
 *   · no invented "RCPT-0" reference numbers and no duplicated rows
 *   · debit − credit reconciling with the reported closing balance
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const Database = require(path.join(ROOT, 'node_modules', 'better-sqlite3'));
const payments = require(path.join(ROOT, 'shared', 'operations', 'payments'));
const cash = require(path.join(ROOT, 'shared', 'operations', 'cash'));
const statements = require(path.join(ROOT, 'shared', 'operations', 'statements'));
const sales = require(path.join(ROOT, 'shared', 'operations', 'sales'));
const purchases = require(path.join(ROOT, 'shared', 'operations', 'purchases'));
const milk = require(path.join(ROOT, 'shared', 'operations', 'milk'));
const pettyCash = require(path.join(ROOT, 'shared', 'operations', 'petty_cash'));
const cashDeposit = require(path.join(ROOT, 'shared', 'operations', 'cash_deposit'));
const vehicle = require(path.join(ROOT, 'shared', 'operations', 'vehicle'));
const production = require(path.join(ROOT, 'shared', 'operations', 'production'));
const expenses = require(path.join(ROOT, 'shared', 'operations', 'expenses'));
const partners = require(path.join(ROOT, 'shared', 'operations', 'partners'));
const bank = require(path.join(ROOT, 'shared', 'operations', 'bank'));

let pass = 0, fail = 0;
const failures = [];
function ok(cond, name, extra) {
    if (cond) { pass++; return true; }
    fail++;
    failures.push(name + (extra ? ` — ${extra}` : ''));
    return false;
}

const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const SOURCE = process.env.DB_PATH || path.join(ROOT, 'data', 'dairy-plant.db');

async function main() {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dpa-datefilter-'));
    const dbPath = path.join(tmpDir, 'dairy-plant.db');
    const src = new Database(SOURCE, { readonly: true });
    await src.backup(dbPath);
    src.close();
    // The TEMP COPY is writable: some registers run their column migration on
    // first use (bank_transactions.account_id), exactly as the app does. The
    // live file was only ever read, above, for the backup.
    const db = new Database(dbPath);

    const maxDate = db.prepare('SELECT MAX(date) AS d FROM payments').get().d;
    const monthKey = String(maxDate || '2083-01-01').slice(0, 7);

    // ── 1. Payment register: the range narrows the results ───────────────
    {
        const all = payments.listPayments(db, {});
        const monthRows = payments.listPayments(db, { from_date: `${monthKey}-01`, to_date: `${monthKey}-32` });
        ok(all.length > 0, 'payments: the book has rows', `${all.length}`);
        ok(monthRows.length > 0, `payments: ${monthKey} returns rows`, `${monthRows.length}`);
        ok(monthRows.every(r => String(r.date).startsWith(monthKey)),
            `payments: every row of ${monthKey} is that month`,
            monthRows.filter(r => !String(r.date).startsWith(monthKey)).map(r => r.date).slice(0, 3).join(','));
        ok(monthRows.length < all.length, 'payments: a month is narrower than the whole book',
            `${monthRows.length} of ${all.length}`);

        // Bhadra 2083 is BS month 05 — a historical month with real rows.
        const bhadra = payments.listPayments(db, { from_date: '2083-05-01', to_date: '2083-05-32' });
        ok(bhadra.length > 0 && bhadra.every(r => String(r.date).startsWith('2083-05')),
            'payments: Bhadra 2083 (BS 05) returns only Bhadra rows', `${bhadra.length} rows`);

        // A month with no data must return nothing — not the running month.
        const empty = payments.listPayments(db, { from_date: '2082-12-01', to_date: '2082-12-32' });
        ok(empty.length === 0, 'payments: an empty historical month returns nothing', `${empty.length}`);

        // Inclusive end date: a row dated exactly on to_date is included.
        const oneDay = payments.listPayments(db, { from_date: maxDate, to_date: maxDate });
        ok(oneDay.length > 0 && oneDay.every(r => r.date === maxDate),
            'payments: a single-day range includes that day only', `${oneDay.length} rows`);

        // Gregorian bounds (what a native date widget gives) never match BS
        // dates — the UI converts them, so the backend must not match anything.
        const adRange = payments.listPayments(db, { from_date: '2026-08-01', to_date: '2026-08-31' });
        ok(adRange.length === 0, 'payments: an AD-dated range does not match BS rows', `${adRange.length}`);
    }

    // ── 2. Daily cash collection: empty bound = no filter ────────────────
    {
        const all = cash.getDailyCashCollection(db, {});
        ok((all.days || []).length > 0, 'cash: an empty range reports the whole book',
            `${(all.days || []).length} days`);
        ok(all.from_date === '' && all.to_date === '',
            'cash: an empty range is echoed back as empty, not as today',
            `${all.from_date}..${all.to_date}`);

        const month = cash.getDailyCashCollection(db, { from_date: `${monthKey}-01`, to_date: `${monthKey}-32` });
        ok((month.days || []).length > 0 && month.days.every(d => String(d.date).startsWith(monthKey)),
            `cash: ${monthKey} reports only that month`, `${(month.days || []).length} days`);

        const bhadra = cash.getDailyCashCollection(db, { from_date: '2083-05-01', to_date: '2083-05-32' });
        ok((bhadra.days || []).length > 0 && bhadra.days.every(d => String(d.date).startsWith('2083-05')),
            'cash: Bhadra 2083 (BS 05) reports only Bhadra days', `${(bhadra.days || []).length} days`);

        const emptyMonth = cash.getDailyCashCollection(db, { from_date: '2082-12-01', to_date: '2082-12-32' });
        ok((emptyMonth.days || []).length === 0, 'cash: an empty historical month reports nothing',
            `${(emptyMonth.days || []).length} days`);

        const oneDay = cash.getDailyCashCollection(db, { from_date: maxDate, to_date: maxDate });
        ok((oneDay.days || []).length === 1 && oneDay.days[0].date === maxDate,
            'cash: a single-day range reports that one day', `${(oneDay.days || []).length} days`);
    }

    // ── 3. Party statement: default covers the whole book ────────────────
    {
        // Pick parties that actually carry payment ledger rows — hardcoded
        // names made this check depend on one person having a collection.
        const sampleParties = db.prepare(`
            SELECT p.id, p.name, COUNT(*) AS n
              FROM ledger_entries le JOIN parties p ON p.id = le.party_id
             WHERE le.reference_type IN ('payment_received','payment_made')
             GROUP BY p.id, p.name ORDER BY n DESC LIMIT 2
        `).all();

        for (const party of sampleParties) {
            const label = party.name;
            const ledger = db.prepare(
                "SELECT COUNT(*) AS n FROM ledger_entries WHERE party_id = ? AND reference_type IN ('payment_received','payment_made')"
            ).get(party.id).n;
            const st = statements.getPartyStatement(db, { party_id: party.id });
            const receipts = (st.entries || []).filter(e =>
                ['receipt', 'payment', 'advance', 'advance_returned', 'loan_given', 'loan_received', 'loan_repayment']
                    .includes(String(e.statement_type || '')));
            ok(st.entries.length >= ledger,
                `statement: ${party.name} shows every payment row by default`,
                `${st.entries.length} entries for ${ledger} ledger payment rows`);
            ok(receipts.length > 0, `statement: ${party.name} shows its collection/advance rows`, `${receipts.length}`);

            // Totals must reconcile with the rows the statement printed.
            const dr = round2(st.entries.reduce((s, e) => s + (Number(e.debit) || 0), 0));
            const cr = round2(st.entries.reduce((s, e) => s + (Number(e.credit) || 0), 0));
            ok(Math.abs(round2((st.opening_balance || 0) + dr - cr) - round2(st.closing_balance || 0)) < 0.01,
                `statement: ${party.name} opening + debit − credit = closing`,
                `open ${st.opening_balance} dr ${dr} cr ${cr} close ${st.closing_balance}`);

            // An explicit full range must give the same answer as the default.
            const wide = statements.getPartyStatement(db, {
                party_id: party.id, from_date: '2083-01-01', to_date: '2090-12-30'
            });
            ok(wide.entries.length === st.entries.length,
                `statement: ${party.name} full range matches the default`,
                `${wide.entries.length} vs ${st.entries.length}`);
        }
        ok(sampleParties.length > 0, 'statement: at least one party has payment rows to check');
    }

    // ── 4. Party-wide audit: every party keeps its own collections ───────
    {
        const parties = db.prepare(`
            SELECT party_id, COUNT(*) AS n FROM ledger_entries
            WHERE reference_type IN ('payment_received', 'payment_made')
            GROUP BY party_id
        `).all();
        const broken = [];
        for (const p of parties) {
            const shown = (statements.getPartyStatement(db, { party_id: p.party_id }).entries || []).length;
            if (shown < p.n) broken.push(`${p.party_id}: ${shown}<${p.n}`);
        }
        ok(broken.length === 0, `statement: all ${parties.length} parties with payments show every row`,
            broken.slice(0, 5).join(', '));
    }

    // ── 5. No invented reference numbers, no duplicated rows ─────────────
    {
        let badRefs = 0, dupes = 0;
        for (const p of db.prepare('SELECT id FROM parties').all()) {
            const st = statements.getPartyStatement(db, { party_id: p.id });
            const seen = new Set();
            for (const e of st.entries || []) {
                if (/^(RCPT|PMT)-0+$/.test(String(e.reference_no || ''))) badRefs++;
                const key = e.id != null
                    ? `l${e.id}`
                    : `${e.source_table}-${e.source_id}-${e.date}-${e.debit}-${e.credit}`;
                if (seen.has(key)) dupes++;
                seen.add(key);
            }
        }
        ok(badRefs === 0, 'statement: no "RCPT-0" placeholder reference numbers', `${badRefs}`);
        ok(dupes === 0, 'statement: no row appears twice in one statement', `${dupes}`);
    }

    // ── 6. Every other date-filtered register: empty bound = all rows ────
    // The screens used to leave the picker to fill "today" into an empty
    // filter, so an empty bound only ever reached the backend after the user
    // cleared it. These checks pin the contract those screens rely on: an
    // empty bound is NO bound, and an AD range can never match BS rows.
    {
        const WIDE = { from_date: '2000-01-01', to_date: '2090-12-30' };
        const AD = { from_date: '2026-08-01', to_date: '2026-08-31' };
        const registers = [
            ['sales', sales.listSales],
            ['purchases', purchases.listPurchases],
            ['milk collections', milk.listMilkCollections],
            ['petty cash', pettyCash.listPettyCash],
            ['cash deposits', cashDeposit.listCashDeposits],
            ['vehicle expenses', vehicle.listVehicleExpenses],
            ['production batches', production.listProductionBatches],
            ['other expenses', expenses.listOtherExpenses],
            ['partner capital', partners.listPartnerCapital],
            ['bank transactions', bank.listBankTransactions]
        ];
        for (const [label, fn] of registers) {
            const empty = fn(db, {});
            const wide = fn(db, WIDE);
            const ad = fn(db, AD);
            ok(empty.length === wide.length,
                `${label}: an empty range equals the whole book`,
                `${empty.length} vs ${wide.length}`);
            ok(ad.length === 0,
                `${label}: an AD-dated range matches no BS row`,
                `${ad.length} rows`);
        }
    }

    db.close();
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) { /* temp dir */ }

    // ── 7. Renderer date layer: BS/AD, "-32", empty, filter-bar default ──
    // The browser files are plain scripts, so they run in a sandbox with a
    // minimal document. No DOM assertions — just the date rules every screen
    // depends on and the "filter bars stay empty" rule from nepali-date.js.
    {
        const vm = require('vm');
        const toasts = [];
        const sandbox = {
            console,
            setTimeout,
            clearTimeout,
            showToast: (msg) => toasts.push(msg),
            document: {
                readyState: 'complete',
                addEventListener() {},
                getElementById() { return { appendChild() {}, innerHTML: '', style: {} }; },
                createElement() { return { className: '', innerHTML: '', style: {}, dataset: {}, querySelector() { return { textContent: '' }; }, appendChild() {}, remove() {} }; },
                querySelectorAll() { return []; }
            }
        };
        sandbox.window = sandbox;
        vm.createContext(sandbox);
        const run = (file) => vm.runInContext(fs.readFileSync(path.join(ROOT, 'renderer', 'js', file), 'utf8'), sandbox, { filename: file });
        run('bs-calendar-data.js');
        run('nepali-date.js');
        run('utils.js');

        const norm = (f, t) => sandbox.normalizeFilterRange(f, t);
        const ad = norm('2026-08-17', '');
        ok(ad.from && String(ad.from).startsWith('2083-'),
            'renderer: a Gregorian picker value converts to the BS year', `${ad.from}`);
        ok(norm('2083-05-32', '2083-05-32').from === '2083-05-31',
            'renderer: a "-32" month end clamps to the real last day', norm('2083-05-32', '').from);
        const none = norm('', '');
        ok(none.from === '' && none.to === '', 'renderer: an empty range means no bound');
        const swapped = norm('2083-06-10', '2083-05-01');
        ok(swapped.from === '2083-05-01' && swapped.to === '2083-06-10',
            'renderer: a reversed range is put back in order', `${swapped.from}..${swapped.to}`);
        ok(!!norm('nonsense', '').error, 'renderer: unparseable input is reported, not queried');

        // In-place write-back keeps the input and the next query in step.
        const input = { id: 'demoFrom', tagName: 'INPUT', type: 'date', value: '2026-08-17', dataset: {}, style: {} };
        sandbox.normalizeFilterDateInput(input);
        ok(String(input.value).startsWith('2083-'),
            'renderer: a filter input is rewritten as BS before a screen reads it', input.value);
        const bad = { id: 'demoTo', tagName: 'INPUT', type: 'date', value: 'nonsense', dataset: {}, style: {} };
        sandbox.normalizeFilterDateInput(bad);
        ok(bad.value === 'nonsense',
            'renderer: an unparseable filter value is left alone, not silently queried');

        // Empty filter-bar fields must stay empty ("All"), not become today.
        sandbox.createBSPicker = () => ({ dataset: {} });
        const mkInput = (inBar) => ({
            id: 'xFrom', tagName: 'INPUT', type: 'date', value: '', readOnly: false,
            dataset: {}, style: { cssText: '' },
            closest: (sel) => (inBar && sel === '.filter-bar') ? {} : null,
            parentNode: { insertBefore() {} }, nextSibling: null, nextElementSibling: null
        });
        const barInput = mkInput(true);
        sandbox.initBSDateInput(barInput);
        ok(barInput.value === '', 'renderer: an empty filter-bar date stays empty ("All")', barInput.value);
        const formInput = mkInput(false);
        sandbox.initBSDateInput(formInput);
        ok(!!formInput.value, 'renderer: a form date still defaults to today', formInput.value);

        // Screens whose Generate button used to re-render with the default month
        // must read the stored filter and write the chosen range (Payment
        // Collection and Daybook).
        const fr = fs.readFileSync(path.join(ROOT, 'renderer', 'js', 'financial_reports.js'), 'utf8');
        ok(/pageFilterInit\('cash_collection_page'/.test(fr) && /pageFilterSet\('cash_collection_page'/.test(fr),
            'renderer: Payment Collection keeps the chosen range across Generate');
        ok(/pageFilterInit\('daybook_page'/.test(fr) && /pageFilterSet\('daybook_page'/.test(fr),
            'renderer: Daybook keeps the chosen range across View');
    }
}

main().then(() => {
    console.log(`\n${pass} passed, ${fail} failed`);
    if (fail) {
        console.log('\nFailures:');
        failures.forEach(f => console.log('  ✗ ' + f));
        process.exit(1);
    }
    console.log('All date-filter and statement checks passed.');
}).catch(err => {
    console.error('test-date-filters crashed:', err && err.stack || err);
    process.exit(1);
});
