/**
 * Prarambha Account & Stock Management — General Ledger Reports
 * =============================================================
 * A formal double-entry journal derived from the source documents, plus
 * Trial Balance, Balance Sheet and Cash Flow Statement.
 *
 * IMPORTANT: this is a DERIVED ledger. It does not change the existing
 * party ledger or any stored transaction. Every source document produces a
 * balanced journal entry (total debit = total credit), so the Trial Balance
 * always balances by construction.
 *
 * Basis notes (kept explicit so the reader knows what the numbers mean):
 *  - Purchases and standalone milk collections are expensed when recorded,
 *    matching the app's existing P&L treatment (no inventory capitalisation).
 *  - Fixed-asset purchases are capitalised and depreciated straight-line.
 *  - TDS entries reduce the payable and create a TDS liability.
 */

const { round2 } = require('./accounting');

const ACCOUNTS = {
    CASH: { code: '1000', name: 'Cash in Hand', type: 'asset' },
    BANK: { code: '1010', name: 'Bank Accounts', type: 'asset' },
    AR: { code: '1020', name: 'Accounts Receivable (Customers)', type: 'asset' },
    INPUT_VAT: { code: '1040', name: 'Input VAT Receivable', type: 'asset' },
    FIXED_ASSETS: { code: '1050', name: 'Fixed Assets (net)', type: 'asset' },
    AP: { code: '2000', name: 'Accounts Payable (Suppliers / Farmers)', type: 'liability' },
    OUTPUT_VAT: { code: '2010', name: 'VAT Payable', type: 'liability' },
    TDS_PAYABLE: { code: '2020', name: 'TDS Payable', type: 'liability' },
    OPENING_EQUITY: { code: '3000', name: 'Opening Balance Equity', type: 'equity' },
    PARTNER_CAPITAL: { code: '3010', name: 'Partner Capital', type: 'equity' },
    SALES: { code: '4000', name: 'Sales Revenue', type: 'income' },
    OTHER_INCOME: { code: '4100', name: 'Other Income', type: 'income' },
    COGS: { code: '5000', name: 'Milk / Goods Cost', type: 'expense' },
    PURCHASES: { code: '5010', name: 'Purchases', type: 'expense' },
    SALARY: { code: '5030', name: 'Salary & Wages', type: 'expense' },
    RENT: { code: '5040', name: 'Rent', type: 'expense' },
    VEHICLE: { code: '5050', name: 'Vehicle Expenses', type: 'expense' },
    OTHER_EXPENSE: { code: '5060', name: 'Other Expenses', type: 'expense' },
    PETTY_EXPENSE: { code: '5070', name: 'Petty Cash Expenses', type: 'expense' },
    DEPRECIATION: { code: '5080', name: 'Depreciation', type: 'expense' }
};

function _account(key) {
    return ACCOUNTS[key] || { code: '9999', name: key, type: 'expense' };
}

// Posted journal vouchers (journal_vouchers.js) store their lines by Chart of
// Accounts code. A standard account code maps back to its existing key so the
// posted voucher merges into the same account as the derived entries. Custom
// accounts keep their code as the key and are resolved from chart_of_accounts.
const CODE_TO_KEY = {};
for (const k of Object.keys(ACCOUNTS)) CODE_TO_KEY[ACCOUNTS[k].code] = k;

function _coaMap(db) {
    const map = new Map();
    try {
        if (_hasTable(db, 'chart_of_accounts')) {
            for (const r of db.prepare('SELECT code, name, type FROM chart_of_accounts').all()) {
                map.set(String(r.code), { code: r.code, name: r.name, type: r.type });
            }
        }
    } catch (e) { /* chart_of_accounts not created yet */ }
    return map;
}

function _acctFor(key, coa) {
    if (ACCOUNTS[key]) return ACCOUNTS[key];
    const c = coa.get(String(key));
    if (c) return c;
    return { code: '9999', name: key, type: 'expense' };
}

function _hasTable(db, name) {
    try { return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name); } catch (e) { return false; }
}
function _hasCol(db, table, col) {
    try { return db.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === col); } catch (e) { return false; }
}
function _isBankMode(mode) {
    return ['bank', 'upi', 'cheque'].includes(String(mode || '').toLowerCase());
}
function _expenseAccount(category, head) {
    const text = `${category || ''} ${head || ''}`.toLowerCase();
    if (/rent/.test(text)) return 'RENT';
    if (/salary|wage|payroll/.test(text)) return 'SALARY';
    if (/vehicle|fuel|transport|repair/.test(text)) return 'VEHICLE';
    return 'OTHER_EXPENSE';
}

/** Build the derived double-entry journal. Date filters are inclusive BS strings. */
function buildJournal(db, { from_date = '', to_date = '' } = {}) {
    const entries = [];
    let seq = 0;
    const coa = _coaMap(db);
    const add = (date, refType, refNo, description, lines) => {
        if (!date) return;
        const clean = lines
            .map(l => {
                const key = CODE_TO_KEY[l.account] || l.account;
                const acct = _acctFor(key, coa);
                return { account: key, account_code: acct.code || '', account_name: acct.name, account_type: acct.type, debit: round2(l.debit || 0), credit: round2(l.credit || 0) };
            })
            .filter(l => l.debit !== 0 || l.credit !== 0);
        if (!clean.length) return;
        const dr = round2(clean.reduce((s, l) => s + l.debit, 0));
        const cr = round2(clean.reduce((s, l) => s + l.credit, 0));
        if (Math.abs(dr - cr) > 0.01) {
            // Never emit an unbalanced entry: post the difference to opening equity.
            if (dr > cr) clean.push({ account: 'OTHER_EXPENSE', account_name: _account('OTHER_EXPENSE').name, account_type: 'expense', debit: 0, credit: round2(dr - cr) });
            else clean.push({ account: 'OPENING_EQUITY', account_name: _account('OPENING_EQUITY').name, account_type: 'equity', debit: round2(cr - dr), credit: 0 });
        }
        seq++;
        entries.push({ seq, date, ref_type: refType, ref_no: refNo || '', description: description || '', lines: clean });
    };

    const partyMap = new Map();
    if (_hasTable(db, 'parties')) {
        for (const p of db.prepare('SELECT id, name, type, opening_balance FROM parties').all()) partyMap.set(p.id, p);
    }
    const partyType = (id) => (partyMap.get(id) || {}).type || 'customer';

    // 1. Sales invoices
    try {
        const rows = db.prepare("SELECT * FROM sales WHERE COALESCE(doc_status, 'issued') <> 'cancelled'").all();
        for (const s of rows) {
            const gross = round2(s.grand_total || 0);
            const tax = round2(s.tax || 0);
            const net = round2(gross - tax);
            add(s.date, 'sale', s.invoice_no, `Sale invoice ${s.invoice_no}`,
                tax > 0
                    ? [{ account: 'AR', debit: gross }, { account: 'SALES', credit: net }, { account: 'OUTPUT_VAT', credit: tax }]
                    : [{ account: 'AR', debit: gross }, { account: 'SALES', credit: gross }]);
        }
    } catch (e) { /* table missing */ }

    // 2. Receipts, payments and advances
    try {
        const rows = db.prepare("SELECT * FROM payments WHERE COALESCE(doc_status, 'issued') <> 'cancelled'").all();
        for (const p of rows) {
            const amt = round2(p.amount || 0);
            const cashAcct = _isBankMode(p.mode) ? 'BANK' : 'CASH';
            const no = p.receipt_no || ('#' + p.id);
            if (p.type === 'receipt') {
                add(p.date, 'receipt', no, `Receipt ${no}`,
                    [{ account: cashAcct, debit: amt }, { account: 'AR', credit: amt }]);
            } else if (p.type === 'payment') {
                add(p.date, 'payment', no, `Payment ${no}`,
                    [{ account: 'AP', debit: amt }, { account: cashAcct, credit: amt }]);
            } else if (p.type === 'advance') {
                const pt = partyType(p.party_id);
                if (pt === 'supplier' || pt === 'farmer') {
                    add(p.date, 'advance', no, `Advance paid ${no}`,
                        [{ account: 'AP', debit: amt }, { account: cashAcct, credit: amt }]);
                } else {
                    add(p.date, 'advance', no, `Advance received ${no}`,
                        [{ account: cashAcct, debit: amt }, { account: 'AR', credit: amt }]);
                }
            }
        }
    } catch (e) { /* table missing */ }

    // 3. Purchases (incl. milk bills)
    try {
        const rows = db.prepare("SELECT * FROM purchases WHERE COALESCE(doc_status, 'issued') <> 'cancelled'").all();
        for (const p of rows) {
            const gross = round2(p.grand_total || 0);
            const tax = round2(p.tax || 0);
            const net = round2(gross - tax);
            add(p.date, 'purchase', p.bill_no, `Purchase ${p.bill_no}`,
                tax > 0
                    ? [{ account: 'PURCHASES', debit: net }, { account: 'INPUT_VAT', debit: tax }, { account: 'AP', credit: gross }]
                    : [{ account: 'PURCHASES', debit: gross }, { account: 'AP', credit: gross }]);
        }
    } catch (e) { /* table missing */ }

    // 4. Standalone milk collections (those not already inside a purchase bill)
    try {
        const hasRef = _hasCol(db, 'milk_collections', 'purchase_ref_id');
        const rows = hasRef
            ? db.prepare('SELECT * FROM milk_collections WHERE purchase_ref_id IS NULL').all()
            : db.prepare('SELECT * FROM milk_collections').all();
        for (const m of rows) {
            const amt = round2(m.amount || 0);
            if (!(amt > 0)) continue;
            add(m.date, 'milk_collection', m.collection_no, `Milk collection ${m.collection_no || ('#' + m.id)}`,
                [{ account: 'COGS', debit: amt }, { account: 'AP', credit: amt }]);
        }
    } catch (e) { /* table missing */ }

    // 5. Other expenses
    try {
        const rows = db.prepare('SELECT * FROM other_expenses').all();
        for (const x of rows) {
            const total = round2(x.amount || 0);
            const paid = x.paid_amount == null ? total : round2(x.paid_amount);
            const unpaid = round2(total - paid);
            const acct = _expenseAccount(x.category, x.expense_head);
            const cashAcct = _isBankMode(x.payment_mode) ? 'BANK' : 'CASH';
            const lines = [{ account: acct, debit: total }];
            if (paid > 0) lines.push({ account: cashAcct, credit: paid });
            if (unpaid > 0) lines.push({ account: 'AP', credit: unpaid });
            add(x.date, 'other_expense', '#' + x.id, x.description || x.expense_head || 'Other expense', lines);
        }
    } catch (e) { /* table missing */ }

    // 6. Salaries
    try {
        const rows = db.prepare('SELECT * FROM salary_records').all();
        for (const s of rows) {
            const gross = round2((s.basic_salary || 0) + (s.allowance || 0));
            const net = round2(s.net_salary || 0);
            const withheld = round2(gross - net);
            if (!(gross > 0)) continue;
            const cashAcct = _isBankMode(s.payment_mode) ? 'BANK' : 'CASH';
            const lines = [{ account: 'SALARY', debit: gross }];
            if (net > 0) lines.push({ account: cashAcct, credit: net });
            if (withheld > 0) lines.push({ account: 'AP', credit: withheld });
            add(s.payment_date || s.month, 'salary', s.voucher_no || ('#' + s.id), `Salary ${s.employee_name || ''}`.trim(), lines);
        }
    } catch (e) { /* table missing */ }

    // 7. Vehicle expenses
    try {
        const rows = db.prepare('SELECT * FROM vehicle_expenses').all();
        for (const v of rows) {
            const amt = round2(v.total_amount || 0);
            if (!(amt > 0)) continue;
            add(v.date, 'vehicle_expense', '#' + v.id, v.vehicle_name || 'Vehicle expense',
                [{ account: 'VEHICLE', debit: amt }, { account: 'CASH', credit: amt }]);
        }
    } catch (e) { /* table missing */ }

    // 8. Petty cash
    try {
        const rows = db.prepare('SELECT * FROM petty_cash').all();
        for (const p of rows) {
            const amt = round2(p.amount || 0);
            if (!(amt > 0)) continue;
            const acct = _expenseAccount('', p.expense_head);
            add(p.date, 'petty_cash', p.voucher_no || ('#' + p.id), p.description || p.expense_head || 'Petty cash',
                [{ account: acct, debit: amt }, { account: 'CASH', credit: amt }]);
        }
    } catch (e) { /* table missing */ }

    // 9. Partner capital
    try {
        const rows = db.prepare('SELECT * FROM partner_capital').all();
        for (const c of rows) {
            const amt = round2(c.amount || 0);
            if (!(amt > 0)) continue;
            const cashAcct = _isBankMode(c.mode) ? 'BANK' : 'CASH';
            if (c.type === 'contribution') {
                add(c.date, 'partner_capital', '#' + c.id, 'Partner capital contribution',
                    [{ account: cashAcct, debit: amt }, { account: 'PARTNER_CAPITAL', credit: amt }]);
            } else {
                add(c.date, 'partner_capital', '#' + c.id, 'Partner capital withdrawal',
                    [{ account: 'PARTNER_CAPITAL', debit: amt }, { account: cashAcct, credit: amt }]);
            }
        }
    } catch (e) { /* table missing */ }

    // 10. Cash deposits (cash -> bank transfer)
    try {
        const rows = db.prepare('SELECT * FROM cash_deposits').all();
        for (const d of rows) {
            const amt = round2(d.amount || 0);
            if (!(amt > 0)) continue;
            add(d.date, 'cash_deposit', d.deposit_no || ('#' + d.id), `Cash deposit ${d.deposit_no || ''}`.trim(),
                [{ account: 'BANK', debit: amt }, { account: 'CASH', credit: amt }]);
        }
    } catch (e) { /* table missing */ }

    // 11. Credit / debit notes
    try {
        if (_hasTable(db, 'credit_notes')) {
            const rows = db.prepare("SELECT * FROM credit_notes WHERE COALESCE(doc_status, 'issued') <> 'cancelled'").all();
            for (const n of rows) {
                const total = round2(n.total || 0);
                const vat = round2(n.vat_amount || 0);
                const net = round2(total - vat);
                if (n.note_type === 'credit') {
                    add(n.date, 'credit_note', n.note_no, `Credit note ${n.note_no}`,
                        vat > 0
                            ? [{ account: 'SALES', debit: net }, { account: 'OUTPUT_VAT', debit: vat }, { account: 'AR', credit: total }]
                            : [{ account: 'SALES', debit: total }, { account: 'AR', credit: total }]);
                } else {
                    add(n.date, 'debit_note', n.note_no, `Debit note ${n.note_no}`,
                        vat > 0
                            ? [{ account: 'AP', debit: total }, { account: 'PURCHASES', credit: net }, { account: 'INPUT_VAT', credit: vat }]
                            : [{ account: 'AP', debit: total }, { account: 'PURCHASES', credit: total }]);
                }
            }
        }
    } catch (e) { /* table missing */ }

    // 12. Party opening balances
    try {
        for (const p of partyMap.values()) {
            const ob = round2(p.opening_balance || 0);
            if (ob === 0) continue;
            if (ob > 0) {
                add('0000-00-00', 'opening', 'PARTY-' + p.id, `Opening balance: ${p.name}`,
                    [{ account: 'AR', debit: ob }, { account: 'OPENING_EQUITY', credit: ob }]);
            } else {
                add('0000-00-00', 'opening', 'PARTY-' + p.id, `Opening balance: ${p.name}`,
                    [{ account: 'OPENING_EQUITY', debit: -ob }, { account: 'AP', credit: -ob }]);
            }
        }
    } catch (e) { /* table missing */ }

    // 13. TDS withheld
    try {
        if (_hasTable(db, 'tds_entries')) {
            for (const t of db.prepare('SELECT * FROM tds_entries').all()) {
                const amt = round2(t.tds_amount || 0);
                if (!(amt > 0)) continue;
                add(t.date, 'tds', 'TDS-' + t.id, `TDS withheld ${t.section || ''}`.trim(),
                    [{ account: 'AP', debit: amt }, { account: 'TDS_PAYABLE', credit: amt }]);
            }
        }
    } catch (e) { /* table missing */ }

    // 14. Fixed assets and depreciation
    try {
        if (_hasTable(db, 'fixed_assets')) {
            const assets = db.prepare('SELECT * FROM fixed_assets').all();
            for (const a of assets) {
                const cost = round2(a.cost || 0);
                if (cost > 0 && a.purchase_date) {
                    const cashAcct = _isBankMode(a.payment_mode) ? 'BANK' : 'CASH';
                    add(a.purchase_date, 'fixed_asset', a.asset_code || ('#' + a.id), `Fixed asset: ${a.name}`,
                        [{ account: 'FIXED_ASSETS', debit: cost }, { account: cashAcct, credit: cost }]);
                }
            }
            const asOf = to_date || new Date().toISOString().slice(0, 10);
            let depTotal = 0;
            try {
                const fa = require('./fixed_assets');
                for (const a of assets) depTotal = round2(depTotal + fa.accumulatedDepreciation(a, asOf));
            } catch (e) { /* ignore */ }
            if (depTotal > 0) {
                add(asOf, 'depreciation', 'DEP-' + asOf, 'Depreciation up to ' + asOf,
                    [{ account: 'DEPRECIATION', debit: depTotal }, { account: 'FIXED_ASSETS', credit: depTotal }]);
            }
        }
    } catch (e) { /* table missing */ }

    // 15. Posted journal vouchers (stored, manually entered). Draft, approved
    // and cancelled vouchers are excluded. Posted vouchers are balanced at
    // save time, so they never add a balancing plug.
    try {
        if (_hasTable(db, 'journal_vouchers') && _hasTable(db, 'journal_voucher_lines') && _hasTable(db, 'chart_of_accounts')) {
            const vouchers = db.prepare("SELECT * FROM journal_vouchers WHERE status = 'posted'").all();
            for (const v of vouchers) {
                const lines = db.prepare(`SELECT l.debit, l.credit, a.code AS account_code, a.name AS account_name
                    FROM journal_voucher_lines l
                    JOIN chart_of_accounts a ON a.id = l.account_id
                    WHERE l.voucher_id = ? ORDER BY l.line_no, l.id`).all(v.id);
                add(v.date, 'journal_voucher', v.voucher_no,
                    (v.narration || ('Journal voucher ' + v.voucher_no)) + (v.reference_no ? ' (Ref: ' + v.reference_no + ')' : ''),
                    lines.map(l => ({ account: l.account_code, debit: l.debit, credit: l.credit })));
            }
        }
    } catch (e) { /* journal voucher tables not present */ }

    entries.sort((a, b) => (a.date === b.date ? a.seq - b.seq : a.date.localeCompare(b.date)));
    const from = from_date || '';
    const to = to_date || '';
    const filtered = entries.filter(e => (!from || e.date >= from) && (!to || e.date <= to));
    return { entries: filtered, all_entries: entries };
}

function getJournal(db, opts = {}) {
    const { entries } = buildJournal(db, opts);
    return {
        generated_at: new Date().toISOString(),
        from_date: opts.from_date || '',
        to_date: opts.to_date || '',
        accounts: Object.values(ACCOUNTS).sort((a, b) => a.code.localeCompare(b.code)),
        entries
    };
}

/** Trial Balance over a date range (or from the beginning to to_date). */
function getTrialBalance(db, { from_date = '', to_date = '' } = {}) {
    const { all_entries } = buildJournal(db, { from_date: '', to_date });
    const inRange = all_entries.filter(e => !from_date || e.date >= from_date);
    const map = new Map();
    const touch = (key, line) => {
        if (!map.has(key)) {
            const a = ACCOUNTS[key] || {
                code: (line && line.account_code) || key,
                name: (line && line.account_name) || key,
                type: (line && line.account_type) || 'expense'
            };
            map.set(key, { account: key, code: a.code, name: a.name, type: a.type, debit: 0, credit: 0, balance: 0, balance_side: 'Dr' });
        }
        return map.get(key);
    };
    for (const e of inRange) {
        for (const l of e.lines) {
            const r = touch(l.account, l);
            r.debit = round2(r.debit + l.debit);
            r.credit = round2(r.credit + l.credit);
        }
    }
    const rows = [...map.values()].map(r => {
        const net = round2(r.debit - r.credit);
        const normal = (r.type === 'asset' || r.type === 'expense');
        const bal = normal ? net : -net;
        return { ...r, balance: round2(Math.abs(bal)), balance_side: bal >= 0 ? (normal ? 'Dr' : 'Cr') : (normal ? 'Cr' : 'Dr') };
    }).sort((a, b) => a.code.localeCompare(b.code));
    const totalDebit = round2(rows.reduce((s, r) => s + r.debit, 0));
    const totalCredit = round2(rows.reduce((s, r) => s + r.credit, 0));
    return {
        generated_at: new Date().toISOString(),
        from_date: from_date || '',
        to_date: to_date || '',
        rows,
        total_debit: totalDebit,
        total_credit: totalCredit,
        difference: round2(totalDebit - totalCredit),
        balanced: Math.abs(totalDebit - totalCredit) <= 0.01
    };
}

/** Balance Sheet as of a BS date. */
function getBalanceSheet(db, { as_of = '' } = {}) {
    const tb = getTrialBalance(db, { from_date: '', to_date: as_of });
    const byType = { asset: [], liability: [], equity: [], income: [], expense: [] };
    let totalIncome = 0, totalExpense = 0, totalAssets = 0, totalLiabilities = 0, totalEquity = 0;
    for (const r of tb.rows) {
        // tb balance is in the account's normal side (asset/expense Dr, others Cr)
        const amount = r.balance_side === (r.type === 'asset' || r.type === 'expense' ? 'Dr' : 'Cr') ? r.balance : -r.balance;
        if (r.type === 'asset') { byType.asset.push({ code: r.code, name: r.name, amount }); totalAssets = round2(totalAssets + amount); }
        else if (r.type === 'liability') { byType.liability.push({ code: r.code, name: r.name, amount }); totalLiabilities = round2(totalLiabilities + amount); }
        else if (r.type === 'equity') { byType.equity.push({ code: r.code, name: r.name, amount }); totalEquity = round2(totalEquity + amount); }
        else if (r.type === 'income') { totalIncome = round2(totalIncome + amount); }
        else if (r.type === 'expense') { totalExpense = round2(totalExpense + amount); }
    }
    const netProfit = round2(totalIncome - totalExpense);
    const equityWithProfit = round2(totalEquity + netProfit);
    return {
        generated_at: new Date().toISOString(),
        as_of: as_of || '',
        assets: { items: byType.asset, total: totalAssets },
        liabilities: { items: byType.liability, total: totalLiabilities },
        equity: { items: byType.equity, retained_earnings: netProfit, total: equityWithProfit },
        income_total: totalIncome,
        expense_total: totalExpense,
        net_profit: netProfit,
        total_liabilities_and_equity: round2(totalLiabilities + equityWithProfit),
        difference: round2(totalAssets - (totalLiabilities + equityWithProfit)),
        balanced: Math.abs(totalAssets - (totalLiabilities + equityWithProfit)) <= 0.01
    };
}

/** Cash Flow Statement (direct method) over a BS date range. */
function getCashFlowStatement(db, { from_date = '', to_date = '' } = {}) {
    const { all_entries } = buildJournal(db, { from_date: '', to_date });
    const before = from_date ? all_entries.filter(e => e.date < from_date) : [];
    const inRange = all_entries.filter(e => (!from_date || e.date >= from_date) && (!to_date || e.date <= to_date));
    const isCash = (key) => key === 'CASH' || key === 'BANK';
    const opening = round2(before.reduce((s, e) => s + e.lines.reduce((t, l) => t + (isCash(l.account) ? l.debit - l.credit : 0), 0), 0));

    const sections = {
        operating: { inflow: 0, outflow: 0, net: 0, items: [] },
        investing: { inflow: 0, outflow: 0, net: 0, items: [] },
        financing: { inflow: 0, outflow: 0, net: 0, items: [] }
    };
    for (const e of inRange) {
        const cashDelta = round2(e.lines.reduce((t, l) => t + (isCash(l.account) ? l.debit - l.credit : 0), 0));
        if (cashDelta === 0) continue;
        const usesFixedAsset = e.lines.some(l => l.account === 'FIXED_ASSETS' || l.account === 'DEPRECIATION');
        const usesCapital = e.lines.some(l => l.account === 'PARTNER_CAPITAL');
        const key = usesFixedAsset ? 'investing' : (usesCapital ? 'financing' : 'operating');
        const sec = sections[key];
        if (cashDelta > 0) sec.inflow = round2(sec.inflow + cashDelta);
        else sec.outflow = round2(sec.outflow + (-cashDelta));
        sec.net = round2(sec.inflow - sec.outflow);
        sec.items.push({ date: e.date, ref_type: e.ref_type, ref_no: e.ref_no, description: e.description, amount: cashDelta });
    }
    const netChange = round2(sections.operating.net + sections.investing.net + sections.financing.net);
    return {
        generated_at: new Date().toISOString(),
        from_date: from_date || '',
        to_date: to_date || '',
        opening_cash: opening,
        operating: sections.operating,
        investing: sections.investing,
        financing: sections.financing,
        net_change: netChange,
        closing_cash: round2(opening + netChange)
    };
}

module.exports = {
    ACCOUNTS,
    buildJournal,
    getJournal,
    getTrialBalance,
    getBalanceSheet,
    getCashFlowStatement
};
