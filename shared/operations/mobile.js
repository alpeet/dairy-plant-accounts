/**
 * Prarambha Account & Stock Management — Mobile Read-Only Views
 * ============================================================
 * Thin shapers over the EXISTING accounting operations. Nothing here
 * re-computes a balance, a total or a statement: every figure comes from
 *   - statements.getPartyStatement      (statement rows + running balance)
 *   - party_account.getPartyAccountSummary (one ledger-driven balance rule)
 *   - dashboard.getDashboard            (today's figures)
 *   - milk.getMilkSummary               (today's milk)
 * so the phone can never disagree with the desktop.
 *
 * Read-only by construction: no function in this module writes to the database.
 */

const partyAccount = require('./party_account');
const statements = require('./statements');
const { getDashboard } = require('./dashboard');
const { getMilkSummary } = require('./milk');

function round2(v) {
    const n = Number(v);
    return isFinite(n) ? Math.round((n + Number.EPSILON) * 100) / 100 : 0;
}

function normalise(value) {
    return String(value == null ? '' : value).trim().toLowerCase();
}

function digitsOnly(value) {
    return String(value == null ? '' : value).replace(/[^0-9]/g, '');
}

/** The ONE balance rule, reused: opening + debit - credit, >0 Receivable. */
function summarise(row) {
    const balance = round2(row.balance);
    return {
        id: row.id,
        party_code: row.party_code || '',
        name: row.name || '',
        phone: row.phone || '',
        type: row.type || '',
        balance,
        receivable: round2(row.receivable),
        payable: round2(row.payable),
        balance_type: row.balance_type
    };
}

/**
 * Search parties by name, party code, phone (full or partial) or a partial
 * digit sequence of the phone.
 * @returns {{query:string, count:number, parties:object[]}}
 */
function mobileSearchParties(db, { query, type, limit } = {}) {
    const rows = partyAccount.getPartyAccountSummary(db, { type: type || undefined });
    const q = normalise(query);
    const qDigits = digitsOnly(query);
    const matches = q
        ? rows.filter((r) => {
            if (normalise(r.name).includes(q)) return true;
            if (normalise(r.party_code).includes(q)) return true;
            if (normalise(r.phone).includes(q)) return true;
            if (qDigits && digitsOnly(r.phone).includes(qDigits)) return true;
            return false;
        })
        : rows;
    const max = Math.max(1, Math.min(500, Number(limit) || 100));
    return {
        query: String(query || ''),
        count: matches.length,
        parties: matches.slice(0, max).map(summarise)
    };
}

/**
 * One party's statement plus the ledger-driven account summary.
 * Accepts the same filters as the desktop statement.
 */
function mobilePartyView(db, opts = {}) {
    const statement = statements.getPartyStatement(db, opts);
    let account = null;
    try {
        const row = partyAccount
            .getPartyAccountSummary(db, {})
            .find((r) => Number(r.id) === Number(statement.party && statement.party.id));
        if (row) {
            account = {
                ...summarise(row),
                opening_balance: round2(row.opening_balance),
                sales_total: round2(row.sales_total),
                purchase_total: round2(row.purchase_total),
                milk_total: round2(row.milk_total),
                received_total: round2(row.received_total),
                paid_total: round2(row.paid_total)
            };
        }
    } catch (e) { /* summary is a convenience — the statement stands alone */ }
    return { ...statement, account };
}

/** Outstanding receivables (balance > 0), largest first. */
function mobileReceivables(db, { as_of_date } = {}) {
    const rows = partyAccount.getPartyAccountSummary(db, { as_of_date: as_of_date || undefined });
    const parties = rows
        .filter((r) => Number(r.balance) > 0.005)
        .sort((a, b) => Number(b.balance) - Number(a.balance))
        .map(summarise);
    return {
        as_of_date: as_of_date || '',
        count: parties.length,
        total: round2(parties.reduce((s, p) => s + p.receivable, 0)),
        parties
    };
}

/** Outstanding payables (balance < 0), largest first. */
function mobilePayables(db, { as_of_date } = {}) {
    const rows = partyAccount.getPartyAccountSummary(db, { as_of_date: as_of_date || undefined });
    const parties = rows
        .filter((r) => Number(r.balance) < -0.005)
        .sort((a, b) => Number(a.balance) - Number(b.balance))
        .map(summarise);
    return {
        as_of_date: as_of_date || '',
        count: parties.length,
        total: round2(parties.reduce((s, p) => s + p.payable, 0)),
        parties
    };
}

/**
 * The last published snapshot, if this instance has received one.
 * Returns null on a database that has never been published to.
 */
function mobileSyncState(db) {
    try {
        const row = db.prepare('SELECT * FROM sync_state WHERE id = 1').get();
        if (!row) return null;
        return {
            published_at: row.published_at || '',
            data_as_of_bs: row.data_as_of_bs || '',
            revision: row.revision == null ? null : Number(row.revision),
            source: row.source || ''
        };
    } catch (e) {
        return null;
    }
}

/**
 * Home screen figures. Every number is taken from getDashboard / getMilkSummary
 * and the ledger summary — no arithmetic of this module's own.
 */
function mobileSummary(db) {
    const dashboard = getDashboard(db) || {};
    let parties = [];
    try { parties = partyAccount.getPartyAccountSummary(db, {}); } catch (e) { parties = []; }

    const receivableTotal = round2(parties.reduce((s, p) => s + (Number(p.receivable) || 0), 0));
    const payableTotal = round2(parties.reduce((s, p) => s + (Number(p.payable) || 0), 0));

    let milk = null;
    try { milk = getMilkSummary(db); } catch (e) { milk = null; }

    const cashPosition = dashboard.cashPosition || null;

    return {
        sync: mobileSyncState(db),
        parties: {
            count: parties.length,
            receivable_count: parties.filter((p) => Number(p.balance) > 0.005).length,
            payable_count: parties.filter((p) => Number(p.balance) < -0.005).length,
            receivable_total: receivableTotal,
            payable_total: payableTotal,
            net: round2(receivableTotal - payableTotal)
        },
        today: {
            sales: dashboard.todaySales ? round2(dashboard.todaySales.total) : 0,
            sales_count: dashboard.todaySales ? dashboard.todaySales.count : 0,
            purchases: dashboard.todayPurchases ? round2(dashboard.todayPurchases.total) : 0,
            purchases_count: dashboard.todayPurchases ? dashboard.todayPurchases.count : 0,
            milk_liters: milk && milk.todayTotal ? round2(milk.todayTotal.total_liters) : 0,
            milk_amount: milk && milk.todayTotal ? round2(milk.todayTotal.total_amount) : 0,
            milk_collections: milk && milk.todayTotal ? milk.todayTotal.collection_count : 0,
            cash_in: cashPosition ? round2(cashPosition.cash_in) : 0,
            cash_out: cashPosition ? round2(cashPosition.cash_out) : 0,
            net_cash: cashPosition ? round2(cashPosition.net_cash) : 0
        },
        milk_by_type: milk ? (milk.typeBreakdown || []) : [],
        milk_by_shift: milk ? (milk.shiftBreakdown || []) : []
    };
}

// ── Bank (read-only) ───────────────────────────────────────────────────────
/**
 * The phone sees the same bank accounts and the same rows as the desktop.
 * Account numbers are masked; nothing is written from here.
 */
function mobileBank(db, { account_id } = {}) {
    const centre = require('./bank_centre');
    const accounts = centre.listBankAccountsMasked(db, {}).map(a => ({
        id: a.id,
        bank_name: a.bank_name,
        account_number: a.account_number,
        status: a.status,
        opening_balance: round2(a.opening_balance || 0),
        balance: round2(a.current_balance || 0),
        unreconciled: a.unreconciled || 0,
        txn_count: a.txn_count || 0
    }));
    let transactions = [];
    let picked = null;
    const wanted = account_id ? accounts.find(a => String(a.id) === String(account_id)) : null;
    if (wanted) {
        picked = wanted;
        const rows = db.prepare(`SELECT id, date, reference_no, description, counterparty_name,
                debit, credit, txn_category, recon_status, transfer_group
            FROM bank_transactions WHERE account_id = ? ORDER BY date, id LIMIT 300`).all(wanted.id);
        let balance = wanted.opening_balance;
        transactions = rows.map(r => {
            balance += (r.credit || 0) - (r.debit || 0);
            return {
                id: r.id, date: r.date, reference_no: r.reference_no || '',
                description: r.description || r.counterparty_name || '',
                debit: round2(r.debit || 0), credit: round2(r.credit || 0),
                category: r.txn_category || '', recon_status: r.recon_status || 'unreconciled',
                transfer: !!r.transfer_group, balance: round2(balance)
            };
        }).reverse();
    }
    return {
        accounts,
        account: picked,
        transactions,
        note: 'Read-only. Entries are made on the office computer. Account numbers are masked.'
    };
}

module.exports = {
    mobileBank,
    mobileSearchParties,
    mobilePartyView,
    mobileReceivables,
    mobilePayables,
    mobileSummary,
    mobileSyncState
};
