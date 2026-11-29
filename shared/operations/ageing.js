/**
 * Prarambha Account & Stock Management — Receivables / Payables Ageing
 * ===================================================================
 * Buckets every party's open money by how long it has been outstanding:
 *
 *   0–15 · 16–30 · 31–60 · 60+ days        (Dr = money to collect, Cr = money to pay)
 *
 * Sources (no new tables, nothing invented):
 *   · parties          — the party master and its opening balance
 *   · sales            — open customer invoices (receivables)
 *   · purchases        — open supplier bills (payables)
 *   · payments         — receipts/payments that settle those documents
 *   · ledger_entries   — the party balance the rest of the app calls "outstanding"
 *
 * Agreeing with the rest of the app matters more than looking complete, so:
 *   · the party's Dr/Cr total is the SAME ledger balance `getReceivables()` /
 *     `getPayables()` report (same expression, same tolerance);
 *   · a sale's outstanding is the SAME settled amount `getSalesReport()` shows
 *     (`accounting.getSaleSettlements`, receipts applied oldest-invoice-first);
 *   · a purchase's outstanding is `grand_total − paid_amount`.
 *
 * A party whose ledger balance is bigger than its open documents (an opening
 * balance, a journal adjustment, an imported collection with no invoice behind
 * it) gets that remainder in the `Unallocated` column, so
 *
 *     Σ buckets + Unallocated = the ledger Dr/Cr balance   (always, exactly)
 *
 * and no rupee is hidden to make the buckets add up. Documents dated after the
 * as-of date (a future-dated invoice) fall into 0–15 and never into a negative
 * bucket.
 *
 * BS dates are strings (a month can have 32 days); age is computed by
 * converting both ends to AD and taking whole days — never by parsing a BS
 * string as a Date.
 */

const { bsToAD, todayBSDate, validateBSDate } = require('../bs-calendar');
const { round2, getSaleSettlements } = require('./accounting');
const accountingDates = require('./accounting_dates');

/** The bucket vocabulary — one definition, used by the screen, the workbook
 *  and the audit test. `max` is inclusive; the last bucket is open-ended. */
const AGEING_BUCKETS = [
    { key: 'd0_15', label: '0–15 days', max: 15 },
    { key: 'd16_30', label: '16–30 days', max: 30 },
    { key: 'd31_60', label: '31–60 days', max: 60 },
    { key: 'd60_plus', label: '60+ days', max: null }
];

const BUCKET_KEYS = AGEING_BUCKETS.map(b => b.key);

/** Which bucket a number of days falls in. Negative (future-dated) → newest. */
function bucketOf(days) {
    const n = Number(days);
    if (!Number.isFinite(n) || n <= 15) return 'd0_15';
    if (n <= 30) return 'd16_30';
    if (n <= 60) return 'd31_60';
    return 'd60_plus';
}

/**
 * Whole days between two BS dates (to − from). Returns null when either date
 * is not a valid BS date, so the caller can flag it instead of inventing an age.
 */
function daysBetweenBS(fromBS, toBS) {
    const a = bsToAD(String(fromBS || '').trim());
    const b = bsToAD(String(toBS || '').trim());
    if (!a || !b) return null;
    const ta = Date.parse(a), tb = Date.parse(b);
    if (!Number.isFinite(ta) || !Number.isFinite(tb)) return null;
    return Math.round((tb - ta) / 86400000);
}

function emptyBuckets() {
    const out = {};
    for (const key of BUCKET_KEYS) out[key] = 0;
    return out;
}

function sumBuckets(buckets) {
    return round2(BUCKET_KEYS.reduce((s, k) => s + (Number(buckets[k]) || 0), 0));
}

function tolerance(value) {
    return Math.abs(Number(value) || 0) > 0.005;
}

function hasColumn(db, table, column) {
    try {
        return db.prepare('SELECT COUNT(*) AS n FROM pragma_table_info(?) WHERE name = ?')
            .get(table, column).n > 0;
    } catch (e) {
        return false;
    }
}

function resolveAsOf(as_of_date) {
    const raw = String(as_of_date || '').trim();
    if (!raw) return todayBSDate();
    const check = validateBSDate(raw);
    if (!check.valid) throw new Error('As-of date: ' + check.reason);
    return raw;
}

/**
 * The party balance, in the exact form getReceivables()/getPayables() use.
 * The ledger_entries date is the accounting date when the book has it, so a
 * document moved to another period ages from the period it belongs to.
 */
function partyBalances(db, asOf) {
    const dateExpr = accountingDates.acctDateExpr(db, 'ledger_entries', 'le');
    return db.prepare(`
        SELECT p.id, p.name, p.phone, p.type, p.opening_balance,
               (p.opening_balance
                 + COALESCE(SUM(CASE WHEN ${dateExpr} <= ? THEN le.debit  ELSE 0 END), 0)
                 - COALESCE(SUM(CASE WHEN ${dateExpr} <= ? THEN le.credit ELSE 0 END), 0)) AS balance
          FROM parties p
          LEFT JOIN ledger_entries le ON le.party_id = p.id
         GROUP BY p.id
    `).all(asOf, asOf);
}

/** Open customer invoices, with the receipt-settled outstanding of the sales report. */
function openSales(db, asOf) {
    const dateExpr = accountingDates.acctDateExpr(db, 'sales', 's');
    const rows = db.prepare(`
        SELECT s.id, s.invoice_no, s.party_id, ${dateExpr} AS doc_date,
               s.grand_total, s.paid_amount
          FROM sales s
         WHERE ${dateExpr} <= ?
         ORDER BY s.party_id, s.date, s.id
    `).all(asOf);
    if (!rows.length) return [];

    const { by_id } = getSaleSettlements(db, { from_date: '2000-01-01', to_date: asOf });
    return rows.map(r => {
        const total = round2(r.grand_total);
        const settled = by_id.get(Number(r.id));
        // Two records can say an invoice was paid: a receipt row (allocated FIFO
        // or by reference) and the invoice's own paid_amount — cash bills and
        // imported bills often carry only the latter. Take the larger of the two
        // so money already received is never aged as overdue.
        const fromReceipts = settled ? round2(settled.received) : 0;
        const storedPaid = round2(r.paid_amount);
        const settledAmount = round2(Math.min(total, Math.max(fromReceipts, storedPaid)));
        return {
            kind: 'receivable',
            id: r.id,
            reference: r.invoice_no,
            party_id: r.party_id,
            date: r.doc_date,
            total,
            settled: settledAmount,
            outstanding: round2(Math.max(0, total - settledAmount))
        };
    });
}

/** Open supplier bills: bill value less what has already been paid on it. */
function openPurchases(db, asOf) {
    if (!accountingDates.hasTable(db, 'purchases')) return [];
    const dateExpr = accountingDates.acctDateExpr(db, 'purchases', 'pr');
    return db.prepare(`
        SELECT pr.id, pr.bill_no, pr.party_id, ${dateExpr} AS doc_date,
               pr.grand_total, pr.paid_amount
          FROM purchases pr
         WHERE ${dateExpr} <= ?
         ORDER BY pr.party_id, pr.date, pr.id
    `).all(asOf).map(r => {
        const total = round2(r.grand_total);
        const paid = round2(r.paid_amount);
        return {
            kind: 'payable',
            id: r.id,
            reference: r.bill_no,
            party_id: r.party_id,
            date: r.doc_date,
            total,
            settled: paid,
            outstanding: round2(Math.max(0, total - paid))
        };
    });
}

/** Attach an age + bucket to one document. */
function ageDocument(doc, asOf) {
    const days = daysBetweenBS(doc.date, asOf);
    return {
        ...doc,
        days: days === null ? null : Math.max(0, days),
        bucket: days === null ? 'd0_15' : bucketOf(Math.max(0, days)),
        date_unreadable: days === null
    };
}

/**
 * The ageing report.
 *
 * @param {object} db
 * @param {object} opts - { as_of_date, kind: 'all'|'receivable'|'payable', party_id }
 * @returns {object} {
 *   as_of_date, buckets, parties, totals, summary, counts
 * }
 *   parties[] — one row per party with a non-zero ledger balance:
 *     { id, name, phone, type, balance, dr, cr,
 *       receivable: { buckets, total, documents:[…], unallocated, count },
 *       payable:    { buckets, total, documents:[…], unallocated, count },
 *       oldest_days }
 *   totals.receivable / totals.payable — bucket sums across parties
 *   summary — { receivable, payable, net, overdue_60_receivable, overdue_60_payable }
 */
function getAgeingReport(db, opts = {}) {
    const asOf = resolveAsOf(opts.as_of_date);
    const kind = ['receivable', 'payable'].includes(opts.kind) ? opts.kind : 'all';
    const partyFilter = opts.party_id ? Number(opts.party_id) : null;

    const balances = partyBalances(db, asOf);
    const sales = openSales(db, asOf).filter(d => tolerance(d.outstanding)).map(d => ageDocument(d, asOf));
    const purchases = openPurchases(db, asOf).filter(d => tolerance(d.outstanding)).map(d => ageDocument(d, asOf));

    const byParty = new Map();
    for (const b of balances) {
        byParty.set(Number(b.id), {
            id: Number(b.id),
            name: b.name,
            phone: b.phone || '',
            type: b.type || '',
            balance: round2(b.balance),
            dr: 0, cr: 0,
            receivable: { buckets: emptyBuckets(), total: 0, unallocated: 0, count: 0, documents: [], oldest_days: 0 },
            payable: { buckets: emptyBuckets(), total: 0, unallocated: 0, count: 0, documents: [], oldest_days: 0 }
        });
    }

    const addDocs = (docs, side) => {
        for (const d of docs) {
            const row = byParty.get(Number(d.party_id));
            if (!row) continue;                 // an invoice with no party row cannot be aged
            const target = row[side];
            target.buckets[d.bucket] = round2(target.buckets[d.bucket] + d.outstanding);
            target.total = round2(target.total + d.outstanding);
            target.count += 1;
            target.documents.push(d);
            if (d.days !== null && d.days > target.oldest_days) target.oldest_days = d.days;
        }
    };
    if (kind !== 'payable') addDocs(sales, 'receivable');
    if (kind !== 'receivable') addDocs(purchases, 'payable');

    const parties = [];
    for (const row of byParty.values()) {
        const ledgerDr = row.balance > 0 ? row.balance : 0;
        const ledgerCr = row.balance < 0 ? -row.balance : 0;

        // What the ledger carries that no open document explains (opening
        // balance, adjustment, imported collection without an invoice). Kept in
        // its own column so the party row still sums to the ledger balance.
        row.receivable.unallocated = round2(ledgerDr - row.receivable.total);
        row.payable.unallocated = round2(ledgerCr - row.payable.total);
        row.dr = round2(row.receivable.total + row.receivable.unallocated);
        row.cr = round2(row.payable.total + row.payable.unallocated);

        if (partyFilter && row.id !== partyFilter) continue;
        // A party with nothing outstanding anywhere is not an ageing row.
        if (!tolerance(row.dr) && !tolerance(row.cr) && !row.receivable.count && !row.payable.count) continue;
        if (kind === 'receivable' && !tolerance(row.dr) && !row.receivable.count) continue;
        if (kind === 'payable' && !tolerance(row.cr) && !row.payable.count) continue;
        parties.push(row);
    }

    parties.sort((a, b) => (b.dr + b.cr) - (a.dr + a.cr) || String(a.name).localeCompare(String(b.name)));

    const totals = {
        receivable: { buckets: emptyBuckets(), unallocated: 0, total: 0, parties: 0, documents: 0 },
        payable: { buckets: emptyBuckets(), unallocated: 0, total: 0, parties: 0, documents: 0 }
    };
    for (const p of parties) {
        for (const side of ['receivable', 'payable']) {
            const src = p[side], dst = totals[side];
            for (const k of BUCKET_KEYS) dst.buckets[k] = round2(dst.buckets[k] + src.buckets[k]);
            dst.unallocated = round2(dst.unallocated + src.unallocated);
            dst.total = round2(dst.total + (side === 'receivable' ? p.dr : p.cr));
            dst.documents += src.count;
            if (side === 'receivable' ? tolerance(p.dr) : tolerance(p.cr)) dst.parties += 1;
        }
    }

    const summary = {
        receivable: totals.receivable.total,
        payable: totals.payable.total,
        net: round2(totals.receivable.total - totals.payable.total),
        overdue_60_receivable: totals.receivable.buckets.d60_plus,
        overdue_60_payable: totals.payable.buckets.d60_plus
    };

    return {
        as_of_date: asOf,
        kind,
        buckets: AGEING_BUCKETS.map(b => ({ ...b })),
        parties,
        totals,
        summary,
        counts: {
            parties: parties.length,
            receivable_documents: totals.receivable.documents,
            payable_documents: totals.payable.documents
        }
    };
}

/**
 * Drill-down: the documents inside one party's buckets.
 *
 * @returns {{ party, as_of_date, kind, buckets, documents, total, unallocated }}
 */
function getAgeingPartyDetail(db, { party_id, as_of_date, kind } = {}) {
    if (!party_id) throw new Error('A party is required');
    const report = getAgeingReport(db, { as_of_date, party_id, kind });
    const party = report.parties.find(p => p.id === Number(party_id));
    if (!party) {
        return {
            party: null, as_of_date: report.as_of_date, kind: kind || 'all',
            buckets: report.buckets, documents: [], total: 0, unallocated: 0
        };
    }
    const side = kind === 'payable' ? 'payable' : kind === 'receivable' ? 'receivable' : null;
    const documents = side
        ? party[side].documents.slice()
        : [...party.receivable.documents, ...party.payable.documents];

    documents.sort((a, b) => String(a.date).localeCompare(String(b.date)) || (b.outstanding - a.outstanding));

    return {
        party,
        as_of_date: report.as_of_date,
        kind: kind || 'all',
        buckets: report.buckets,
        documents,
        total: side ? (side === 'receivable' ? party.dr : party.cr) : round2(party.dr + party.cr),
        unallocated: side ? party[side].unallocated : round2(party.receivable.unallocated + party.payable.unallocated)
    };
}

module.exports = {
    AGEING_BUCKETS,
    BUCKET_KEYS,
    bucketOf,
    daysBetweenBS,
    getAgeingReport,
    getAgeingPartyDetail
};
