/**
 * Prarambha Account & Stock Management — VAT Return Registers
 * ===========================================================
 * Read-only VAT registers built from the documents that already exist:
 * sales invoices, purchase bills, credit notes (sales returns) and debit
 * notes (purchase returns).
 *
 *  - VAT Return (Annex 13 form layout): the period summary boxes
 *    (taxable/exempt sales, taxable/exempt purchases, output/input VAT,
 *    net payable) and the document counts.
 *  - Annex 13 party schedule: one line per customer/supplier, with PAN,
 *    opening and closing balance, and the period's sales and purchases
 *    split into taxable and exempt (net of credit/debit notes).
 *  - Schedule 8 (Purchase Book, VAT Rules 2053): one line per purchase bill
 *    and debit note.
 *  - Sales Book: one line per sales invoice and credit note.
 *
 * Nothing is written and no document is changed. Cancelled sales invoices
 * and cancelled credit/debit notes are excluded (they stay in the database
 * with their cancellation record).
 *
 * Limits of the data the app holds — reported as notes with every result:
 *  - There is no import/export document register, so import and export
 *    boxes are 0.
 *  - Purchases have no "capital goods" flag, so the capital column is 0.
 *  - The previous month's carried credit is not stored; the caller passes
 *    it in (`previous_credit`), default 0.
 *  - Party records hold one registration number (pan_vat); the goods /
 *    services split is not stored.
 *  - The exported CSV is a working register for review by the accountant.
 *    It is not an IRD upload file.
 */

const bsCalendar = require('../bs-calendar');
const { round2 } = require('./accounting');
const settingsOps = require('./tax_and_statutory_settings');

const ZERO_FROM = '0000-00-00';
const ZERO_TO = '9999-99-99';

const DATA_NOTES = [
    'Built from sales invoices, purchase bills, credit notes and debit notes saved in this app. No document is changed.',
    'Imports and exports have no register in this app, so those boxes show 0.',
    'Purchases have no capital-goods flag, so the capital purchase columns show 0.',
    'The previous credit is not stored. Enter the figure from the previous month\'s return.',
    'The app stores one registration number per party (PAN/VAT) and does not split goods and services.',
    'This is a working register for review by your accountant. It is not an IRD upload file.'
];

function _parsePeriod({ from_date, to_date } = {}) {
    const from = String(from_date || '').trim();
    const to = String(to_date || '').trim();
    for (const [label, value] of [['From date', from], ['To date', to]]) {
        if (!value) continue;
        const check = bsCalendar.validateBSDate(value);
        if (!check.valid) throw new Error(`${label}: ${check.reason}`);
    }
    if (from && to && from > to) throw new Error('From date must not be after To date');
    return { from, to, fromKey: from || ZERO_FROM, toKey: to || ZERO_TO };
}

function _seller(db) {
    const s = settingsOps.getStatutorySettings(db);
    return {
        name: s.business_name || '',
        address: s.business_address || '',
        pan: s.business_pan || s.seller_pan || '',
        vat_no: s.vat_number || '',
        vat_registered: !!s.vat_enabled
    };
}

/** Find out whether `table` has any of the optional VAT columns. */
function _tableInfo(db, table) {
    try {
        return db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name);
    } catch (e) {
        return [];
    }
}

// ── Document readers ──────────────────────────────────────────

function _loadSales(db, fromKey, toKey) {
    const cols = _tableInfo(db, 'sales');
    if (!cols.length) return [];
    const colsSql = cols.includes('doc_status') ? "COALESCE(s.doc_status, 'issued') <> 'cancelled' AND " : '';
    return db.prepare(
        `SELECT s.*, p.name AS party_name, p.pan_vat AS party_pan, p.type AS party_type
         FROM sales s LEFT JOIN parties p ON s.party_id = p.id
         WHERE ${colsSql} s.date >= ? AND s.date <= ?
         ORDER BY s.date, s.id`
    ).all(fromKey, toKey);
}

function _loadPurchases(db, fromKey, toKey) {
    const cols = _tableInfo(db, 'purchases');
    if (!cols.length) return [];
    return db.prepare(
        `SELECT p.*, pt.name AS party_name, pt.pan_vat AS party_pan, pt.type AS party_type
         FROM purchases p LEFT JOIN parties pt ON p.party_id = pt.id
         WHERE p.date >= ? AND p.date <= ?
         ORDER BY p.date, p.id`
    ).all(fromKey, toKey);
}

function _loadNotes(db, fromKey, toKey) {
    try {
        const noteCols = _tableInfo(db, 'credit_notes');
        if (!noteCols.length) return [];
        const colsSql = noteCols.includes('doc_status') ? "COALESCE(n.doc_status, 'issued') <> 'cancelled' AND " : '';
        const notes = db.prepare(
            `SELECT n.*, p.name AS party_name, p.pan_vat AS party_pan, p.type AS party_type
             FROM credit_notes n LEFT JOIN parties p ON n.party_id = p.id
             WHERE ${colsSql} n.date >= ? AND n.date <= ?
             ORDER BY n.date, n.id`
        ).all(fromKey, toKey);
        if (!notes.length) return [];
        const ids = notes.map(n => n.id);
        const placeholders = ids.map(() => '?').join(',');
        const items = db.prepare(`SELECT note_id, amount, vat_rate, vat_amount FROM credit_note_items WHERE note_id IN (${placeholders})`).all(...ids);
        const byNote = new Map();
        for (const it of items) {
            if (!byNote.has(it.note_id)) byNote.set(it.note_id, []);
            byNote.get(it.note_id).push(it);
        }
        return notes.map(n => ({ ...n, items: byNote.get(n.id) || [] }));
    } catch (e) {
        return [];
    }
}

// ── VAT amount resolution from stored columns ─────────────────

function _saleVat(sale) {
    const net = round2((Number(sale.subtotal) || 0) - (Number(sale.discount) || 0));
    const vat = round2(Number(sale.vat_amount) > 0 ? sale.vat_amount : (Number(sale.tax) || 0));
    let taxable = round2(Number(sale.taxable_amount) || 0);
    let exempt = round2(Number(sale.exempt_amount) || 0);
    if (taxable + exempt <= 0.004 && net > 0) {
        if (vat > 0) taxable = net; else exempt = net;
    }
    const total = round2(Number(sale.grand_total) || (net + vat));
    return { net, vat, taxable, exempt, total };
}

function _purchaseVat(row) {
    const net = round2((Number(row.subtotal) || 0) - (Number(row.discount) || 0));
    const vat = round2(Number(row.vat_amount) > 0 ? row.vat_amount : (Number(row.tax) || 0));
    let taxable = round2(Number(row.taxable_amount) || 0);
    if (taxable <= 0.004 && vat > 0) taxable = net;
    const exempt = round2(Math.max(0, net - taxable));
    const extra = round2((Number(row.transport_charges) || 0) + (Number(row.extra_charges) || 0));
    const total = round2(Number(row.grand_total) || (net + vat + extra));
    return { net, vat, taxable, exempt, total };
}

/** Split a credit/debit note into taxable and exempt value using its items. */
function _noteVat(note) {
    const vat = round2(Number(note.vat_amount) || 0);
    const subtotal = round2(Number(note.subtotal) || 0);
    let taxable = 0, exempt = 0;
    const items = Array.isArray(note.items) ? note.items : [];
    if (items.length) {
        for (const it of items) {
            const amt = round2(Number(it.amount) || 0);
            if (Number(it.vat_amount) > 0 || Number(it.vat_rate) > 0) taxable = round2(taxable + amt);
            else exempt = round2(exempt + amt);
        }
    } else if (vat > 0) {
        taxable = subtotal;
    } else {
        exempt = subtotal;
    }
    return { vat, taxable, exempt, total: round2(Number(note.total) || (subtotal + vat)) };
}

// ── Sales Book & Schedule 8 (Purchase Book) ───────────────────

/**
 * Sales Book: every sales invoice and credit note in the period, in date order.
 * Credit notes are shown as their own lines; totals are net of them.
 */
function getVatSalesBook(db, opts = {}) {
    const period = _parsePeriod(opts);
    const sales = _loadSales(db, period.fromKey, period.toKey);
    const notes = _loadNotes(db, period.fromKey, period.toKey).filter(n => n.note_type === 'credit');

    const rows = [];
    for (const s of sales) {
        const v = _saleVat(s);
        rows.push({
            date: s.date,
            type: 'Sale',
            doc_no: s.invoice_no || '',
            party_id: s.party_id,
            party_name: s.party_name || s.buyer_name || '',
            party_pan: s.buyer_pan || s.party_pan || '',
            total: v.total,
            exempt: v.exempt,
            taxable: v.taxable,
            vat: v.vat
        });
    }
    for (const n of notes) {
        const v = _noteVat(n);
        rows.push({
            date: n.date,
            type: 'Credit Note',
            doc_no: n.note_no || '',
            party_id: n.party_id,
            party_name: n.party_name || '',
            party_pan: n.party_pan || '',
            total: v.total,
            exempt: v.exempt,
            taxable: v.taxable,
            vat: v.vat
        });
    }
    rows.sort((a, b) => (a.date === b.date ? (a.type === b.type ? 0 : (a.type === 'Sale' ? -1 : 1)) : (a.date < b.date ? -1 : 1)));

    const totals = {
        total: 0, exempt: 0, taxable: 0, vat: 0,
        sales_total: 0, sales_taxable: 0, sales_exempt: 0, sales_vat: 0,
        sales_count: 0,
        credit_note_total: 0, credit_note_taxable: 0, credit_note_exempt: 0, credit_note_vat: 0,
        credit_note_count: 0
    };
    for (const r of rows) {
        const sign = r.type === 'Sale' ? 1 : -1;
        totals.total = round2(totals.total + sign * r.total);
        totals.exempt = round2(totals.exempt + sign * r.exempt);
        totals.taxable = round2(totals.taxable + sign * r.taxable);
        totals.vat = round2(totals.vat + sign * r.vat);
        if (r.type === 'Sale') {
            totals.sales_count++;
            totals.sales_total = round2(totals.sales_total + r.total);
            totals.sales_taxable = round2(totals.sales_taxable + r.taxable);
            totals.sales_exempt = round2(totals.sales_exempt + r.exempt);
            totals.sales_vat = round2(totals.sales_vat + r.vat);
        } else {
            totals.credit_note_count++;
            totals.credit_note_total = round2(totals.credit_note_total + r.total);
            totals.credit_note_taxable = round2(totals.credit_note_taxable + r.taxable);
            totals.credit_note_exempt = round2(totals.credit_note_exempt + r.exempt);
            totals.credit_note_vat = round2(totals.credit_note_vat + r.vat);
        }
    }
    return {
        register: 'sales_book',
        title: 'Sales Book (Bikri Khata)',
        period: { from_date: period.from, to_date: period.to },
        seller: _seller(db),
        rows,
        totals,
        notes: DATA_NOTES,
        generated_at: new Date().toISOString()
    };
}

/**
 * Schedule 8 — Purchase Book (VAT Rules, 2053). Every purchase bill and debit
 * note in the period. Totals are net of debit notes.
 */
function getVatSchedule8(db, opts = {}) {
    const period = _parsePeriod(opts);
    const purchases = _loadPurchases(db, period.fromKey, period.toKey);
    const notes = _loadNotes(db, period.fromKey, period.toKey).filter(n => n.note_type === 'debit');

    const rows = [];
    for (const p of purchases) {
        const v = _purchaseVat(p);
        rows.push({
            date: p.date,
            type: 'Purchase',
            doc_no: p.bill_no || '',
            party_id: p.party_id,
            party_name: p.party_name || '',
            party_pan: p.party_pan || '',
            total_amount: v.total,
            taxable_amount: v.taxable,
            tax_amount: v.vat,
            exempt_amount: v.exempt,
            capital_amount: 0,
            capital_tax: 0
        });
    }
    for (const n of notes) {
        const v = _noteVat(n);
        rows.push({
            date: n.date,
            type: 'Debit Note',
            doc_no: n.note_no || '',
            party_id: n.party_id,
            party_name: n.party_name || '',
            party_pan: n.party_pan || '',
            total_amount: v.total,
            taxable_amount: v.taxable,
            tax_amount: v.vat,
            exempt_amount: v.exempt,
            capital_amount: 0,
            capital_tax: 0
        });
    }
    rows.sort((a, b) => (a.date === b.date ? (a.type === b.type ? 0 : (a.type === 'Purchase' ? -1 : 1)) : (a.date < b.date ? -1 : 1)));

    const totals = {
        total_amount: 0, taxable_amount: 0, tax_amount: 0, exempt_amount: 0,
        capital_amount: 0, capital_tax: 0,
        purchase_total: 0, purchase_taxable: 0, purchase_tax: 0, purchase_exempt: 0,
        purchase_count: 0,
        debit_note_total: 0, debit_note_taxable: 0, debit_note_tax: 0, debit_note_exempt: 0,
        debit_note_count: 0
    };
    for (const r of rows) {
        const sign = r.type === 'Purchase' ? 1 : -1;
        totals.total_amount = round2(totals.total_amount + sign * r.total_amount);
        totals.taxable_amount = round2(totals.taxable_amount + sign * r.taxable_amount);
        totals.tax_amount = round2(totals.tax_amount + sign * r.tax_amount);
        totals.exempt_amount = round2(totals.exempt_amount + sign * r.exempt_amount);
        if (r.type === 'Purchase') {
            totals.purchase_count++;
            totals.purchase_total = round2(totals.purchase_total + r.total_amount);
            totals.purchase_taxable = round2(totals.purchase_taxable + r.taxable_amount);
            totals.purchase_tax = round2(totals.purchase_tax + r.tax_amount);
            totals.purchase_exempt = round2(totals.purchase_exempt + r.exempt_amount);
        } else {
            totals.debit_note_count++;
            totals.debit_note_total = round2(totals.debit_note_total + r.total_amount);
            totals.debit_note_taxable = round2(totals.debit_note_taxable + r.taxable_amount);
            totals.debit_note_tax = round2(totals.debit_note_tax + r.tax_amount);
            totals.debit_note_exempt = round2(totals.debit_note_exempt + r.exempt_amount);
        }
    }
    return {
        register: 'schedule8',
        title: 'Schedule 8 — Purchase Book (Kharid Khata)',
        period: { from_date: period.from, to_date: period.to },
        seller: _seller(db),
        rows,
        totals,
        notes: DATA_NOTES,
        generated_at: new Date().toISOString()
    };
}

// ── VAT Return summary (Annex 13 form layout) ─────────────────

function getVatReturn(db, opts = {}) {
    const period = _parsePeriod(opts);
    const previousCredit = round2(Number(opts.previous_credit) || 0);
    if (previousCredit < 0) throw new Error('Previous credit cannot be negative');

    const salesBook = getVatSalesBook(db, opts);
    const purchaseBook = getVatSchedule8(db, opts);
    const s = salesBook.totals;
    const p = purchaseBook.totals;

    const salesTaxable = round2(s.sales_taxable - s.credit_note_taxable);
    const salesExempt = round2(s.sales_exempt - s.credit_note_exempt);
    const outputVat = round2(s.sales_vat - s.credit_note_vat);
    const purchaseTaxable = round2(p.purchase_taxable - p.debit_note_taxable);
    const purchaseExempt = round2(p.purchase_exempt - p.debit_note_exempt);
    const inputVat = round2(p.purchase_tax - p.debit_note_tax);

    const boxes = [
        { code: '1.1', label: 'Taxable sales', value: salesTaxable, credit: 0, debit: outputVat },
        { code: '1.2', label: 'Exports', value: 0, credit: 0, debit: 0 },
        { code: '1.3', label: 'Exempt sales', value: salesExempt, credit: 0, debit: 0 },
        { code: '2.1', label: 'Taxable purchases', value: purchaseTaxable, credit: inputVat, debit: 0 },
        { code: '2.2', label: 'Taxable imports', value: 0, credit: 0, debit: 0 },
        { code: '2.3', label: 'Exempt purchases', value: purchaseExempt, credit: 0, debit: 0 },
        { code: '2.4', label: 'Exempt imports', value: 0, credit: 0, debit: 0 },
        { code: '3.1', label: 'Other adjustments', value: 0, credit: 0, debit: 0 }
    ];
    const totalValue = round2(boxes.reduce((acc, b) => acc + b.value, 0));
    const totalCredit = round2(boxes.reduce((acc, b) => acc + b.credit, 0));
    const totalDebit = round2(boxes.reduce((acc, b) => acc + b.debit, 0));
    const debitCredit = round2(totalDebit - totalCredit);
    const netPayable = round2(debitCredit - previousCredit);
    boxes.push({ code: '4', label: 'Total', value: totalValue, credit: totalCredit, debit: totalDebit });

    const warnings = [];
    if (!salesBook.seller.vat_registered) warnings.push('VAT registration is not switched on in Statutory Settings. The figures below still follow the saved documents.');
    if (!salesBook.seller.pan && !salesBook.seller.vat_no) warnings.push('Seller PAN and VAT number are empty in Statutory Settings.');
    if (!period.from || !period.to) warnings.push('The period is open on one side. Choose a From and To BS date for the return month.');

    return {
        register: 'vat_return',
        title: 'VAT Return — Annex 13',
        period: { from_date: period.from, to_date: period.to },
        seller: salesBook.seller,
        boxes,
        totals: {
            sales_taxable: salesTaxable,
            sales_exempt: salesExempt,
            sales_zero_rated: 0,
            output_vat: outputVat,
            purchases_taxable: purchaseTaxable,
            purchases_exempt: purchaseExempt,
            purchases_import: 0,
            input_vat: inputVat,
            other_adjustments: 0,
            total_value: totalValue,
            total_credit: totalCredit,
            total_debit: totalDebit,
            debit_credit: debitCredit,
            previous_credit: previousCredit,
            net_payable: netPayable,
            is_payable: netPayable >= 0,
            carried_forward: netPayable < 0 ? round2(-netPayable) : 0
        },
        counts: {
            sales_invoices: s.sales_count,
            credit_notes: s.credit_note_count,
            purchase_bills: p.purchase_count,
            debit_notes: p.debit_note_count
        },
        return_notes: warnings,
        notes: DATA_NOTES,
        generated_at: new Date().toISOString()
    };
}

// ── Annex 13 party schedule ───────────────────────────────────

/**
 * Annex 13 — party-wise schedule. One line per customer / supplier traded in
 * the period. Sales and purchases are net of credit and debit notes.
 * Opening and closing balances come from the party ledger (debit balance is
 * positive = receivable; negative = payable).
 */
function getVatAnnex13(db, opts = {}) {
    const period = _parsePeriod(opts);
    const salesBook = getVatSalesBook(db, opts);
    const purchaseBook = getVatSchedule8(db, opts);

    const map = new Map();
    function entry(party_id, name, pan, type) {
        const key = party_id == null ? `name:${name}` : party_id;
        if (!map.has(key)) {
            map.set(key, {
                party_id: party_id == null ? null : party_id,
                name: name || '',
                pan: pan || '',
                party_type: type || '',
                sales_taxable: 0, sales_exempt: 0, sales_vat: 0, sales_total: 0,
                purchases_taxable: 0, purchases_exempt: 0, purchases_vat: 0, purchases_total: 0,
                opening_balance: 0, closing_balance: 0
            });
        }
        const e = map.get(key);
        if (!e.pan && pan) e.pan = pan;
        if (!e.name && name) e.name = name;
        if (!e.party_type && type) e.party_type = type;
        return e;
    }

    for (const r of salesBook.rows) {
        const e = entry(r.party_id, r.party_name, r.party_pan, '');
        const sign = r.type === 'Sale' ? 1 : -1;
        e.sales_taxable = round2(e.sales_taxable + sign * r.taxable);
        e.sales_exempt = round2(e.sales_exempt + sign * r.exempt);
        e.sales_vat = round2(e.sales_vat + sign * r.vat);
        e.sales_total = round2(e.sales_total + sign * r.total);
    }
    for (const r of purchaseBook.rows) {
        const e = entry(r.party_id, r.party_name, r.party_pan, '');
        const sign = r.type === 'Purchase' ? 1 : -1;
        e.purchases_taxable = round2(e.purchases_taxable + sign * r.taxable_amount);
        e.purchases_exempt = round2(e.purchases_exempt + sign * r.exempt_amount);
        e.purchases_vat = round2(e.purchases_vat + sign * r.tax_amount);
        e.purchases_total = round2(e.purchases_total + sign * r.total_amount);
    }

    // Party ledger balances: balance = debit - credit (positive = receivable).
    let openingMap = new Map(), closingMap = new Map(), typeMap = new Map();
    try {
        const ops1 = db.prepare('SELECT party_id, SUM(debit - credit) AS bal FROM ledger_entries WHERE date < ? GROUP BY party_id').all(period.fromKey);
        const ops2 = db.prepare('SELECT party_id, SUM(debit - credit) AS bal FROM ledger_entries WHERE date <= ? GROUP BY party_id').all(period.toKey);
        openingMap = new Map(ops1.map(r => [r.party_id, round2(Number(r.bal) || 0)]));
        closingMap = new Map(ops2.map(r => [r.party_id, round2(Number(r.bal) || 0)]));
        for (const row of db.prepare('SELECT id, type FROM parties').all()) typeMap.set(row.id, row.type || '');
    } catch (e) { /* ledger or parties missing in a minimal test DB */ }

    const rows = [...map.values()].map(e => ({
        ...e,
        party_type: e.party_type || typeMap.get(e.party_id) || '',
        opening_balance: e.party_id == null ? 0 : round2(openingMap.get(e.party_id) || 0),
        closing_balance: e.party_id == null ? 0 : round2(closingMap.get(e.party_id) || 0),
        total_value: round2(e.sales_total + e.purchases_total)
    }));
    rows.sort((a, b) => String(a.name).localeCompare(String(b.name)) || (a.party_id || 0) - (b.party_id || 0));

    const totals = {
        sales_taxable: 0, sales_exempt: 0, sales_vat: 0, sales_total: 0,
        purchases_taxable: 0, purchases_exempt: 0, purchases_vat: 0, purchases_total: 0,
        opening_balance: 0, closing_balance: 0, total_value: 0,
        parties: rows.length
    };
    for (const r of rows) {
        for (const key of Object.keys(totals)) {
            if (key === 'parties') continue;
            totals[key] = round2(totals[key] + (Number(r[key]) || 0));
        }
    }
    const missingPan = rows.filter(r => !r.pan).map(r => ({ party_id: r.party_id, name: r.name }));
    const warnings = [];
    if (missingPan.length) warnings.push(`${missingPan.length} part${missingPan.length === 1 ? 'y has' : 'ies have'} no PAN/VAT number. The department cannot match those lines.`);

    return {
        register: 'annex13',
        title: 'Annex 13 — Party-wise Schedule',
        period: { from_date: period.from, to_date: period.to },
        seller: _seller(db),
        rows,
        totals,
        missing_pan: missingPan,
        return_notes: warnings,
        notes: DATA_NOTES,
        generated_at: new Date().toISOString()
    };
}

// ── CSV export ────────────────────────────────────────────────

function _cell(v) {
    const s = v == null ? '' : String(v);
    if (/[",\r\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
    return s;
}
function _csvLine(cols) { return cols.map(_cell).join(','); }
function _money(v) { return (Math.round((Number(v) || 0) * 100) / 100).toFixed(2); }
function _periodTag(period) {
    const f = period.from_date || 'start';
    const t = period.to_date || 'end';
    return `${f}_to_${t}`;
}
function _fileHeader(title, data) {
    const lines = [];
    lines.push(_csvLine([title]));
    lines.push(_csvLine(['Business', data.seller.name || '']));
    lines.push(_csvLine(['PAN', data.seller.pan || '', 'VAT No', data.seller.vat_no || '']));
    lines.push(_csvLine(['Period (BS)', data.period.from_date || '', 'to', data.period.to_date || '']));
    lines.push('');
    return lines;
}

/**
 * Export one register as CSV text.
 * register: 'vat_return' | 'annex13' | 'schedule8' | 'sales_book'
 */
function exportVatRegisterCsv(db, opts = {}) {
    const register = String(opts.register || 'vat_return');
    let data, filename, lines;

    if (register === 'vat_return') {
        data = getVatReturn(db, opts);
        filename = `VAT_Return_Annex13_${_periodTag(data.period)}.csv`;
        lines = _fileHeader('VAT Return — Annex 13', data);
        lines.push(_csvLine(['Box', 'Particulars', 'Transaction value', 'Purchase tax credit', 'Sales tax debit']));
        for (const b of data.boxes) {
            lines.push(_csvLine([b.code, b.label, _money(b.value), _money(b.credit), _money(b.debit)]));
        }
        lines.push('');
        lines.push(_csvLine(['5. Debit-Credit (net)', _money(data.totals.debit_credit)]));
        lines.push(_csvLine(['6. Previous credit', _money(data.totals.previous_credit)]));
        lines.push(_csvLine(['7. Net tax payable', _money(data.totals.net_payable)]));
        lines.push('');
        lines.push(_csvLine(['Sales invoices', data.counts.sales_invoices, 'Credit notes', data.counts.credit_notes, 'Purchase bills', data.counts.purchase_bills, 'Debit notes', data.counts.debit_notes]));
        lines.push('');
        for (const n of data.notes) lines.push(_csvLine([n]));
    } else if (register === 'annex13') {
        data = getVatAnnex13(db, opts);
        filename = `Annex13_Party_Schedule_${_periodTag(data.period)}.csv`;
        lines = _fileHeader('Annex 13 — Party-wise Schedule', data);
        lines.push(_csvLine([
            'Party', 'PAN/VAT', 'Type', 'Opening balance', 'Closing balance',
            'Sales taxable', 'Sales exempt', 'Sales VAT', 'Sales total',
            'Purchases taxable', 'Purchases exempt', 'Purchases VAT', 'Purchases total'
        ]));
        for (const r of data.rows) {
            lines.push(_csvLine([
                r.name, r.pan, r.party_type, _money(r.opening_balance), _money(r.closing_balance),
                _money(r.sales_taxable), _money(r.sales_exempt), _money(r.sales_vat), _money(r.sales_total),
                _money(r.purchases_taxable), _money(r.purchases_exempt), _money(r.purchases_vat), _money(r.purchases_total)
            ]));
        }
        const t = data.totals;
        lines.push(_csvLine([
            'Total', '', '', _money(t.opening_balance), _money(t.closing_balance),
            _money(t.sales_taxable), _money(t.sales_exempt), _money(t.sales_vat), _money(t.sales_total),
            _money(t.purchases_taxable), _money(t.purchases_exempt), _money(t.purchases_vat), _money(t.purchases_total)
        ]));
        lines.push('');
        for (const n of [...data.return_notes, ...data.notes]) lines.push(_csvLine([n]));
    } else if (register === 'schedule8') {
        data = getVatSchedule8(db, opts);
        filename = `Schedule8_Purchase_Book_${_periodTag(data.period)}.csv`;
        lines = _fileHeader('Schedule 8 — Purchase Book (Kharid Khata)', data);
        lines.push(_csvLine([
            'Date (BS)', 'Type', 'Bill / Note No', 'Supplier', 'Supplier PAN/VAT',
            'Total purchase amount', 'Taxable purchase amount', 'Taxable purchase tax',
            'Tax exempted purchase', 'Capitalized taxable purchase', 'Capital tax'
        ]));
        for (const r of data.rows) {
            lines.push(_csvLine([
                r.date, r.type, r.doc_no, r.party_name, r.party_pan,
                _money(r.total_amount), _money(r.taxable_amount), _money(r.tax_amount),
                _money(r.exempt_amount), _money(r.capital_amount), _money(r.capital_tax)
            ]));
        }
        const t = data.totals;
        lines.push(_csvLine([
            'Total', '', '', '', '', _money(t.total_amount), _money(t.taxable_amount), _money(t.tax_amount),
            _money(t.exempt_amount), _money(t.capital_amount), _money(t.capital_tax)
        ]));
        lines.push('');
        for (const n of data.notes) lines.push(_csvLine([n]));
    } else if (register === 'sales_book') {
        data = getVatSalesBook(db, opts);
        filename = `Sales_Book_${_periodTag(data.period)}.csv`;
        lines = _fileHeader('Sales Book (Bikri Khata)', data);
        lines.push(_csvLine(['Date (BS)', 'Type', 'Invoice / Note No', 'Buyer', 'Buyer PAN/VAT', 'Total sales', 'Exempt / zero-rated', 'Taxable sales', 'VAT']));
        for (const r of data.rows) {
            lines.push(_csvLine([r.date, r.type, r.doc_no, r.party_name, r.party_pan, _money(r.total), _money(r.exempt), _money(r.taxable), _money(r.vat)]));
        }
        const t = data.totals;
        lines.push(_csvLine(['Total', '', '', '', '', _money(t.total), _money(t.exempt), _money(t.taxable), _money(t.vat)]));
        lines.push('');
        for (const n of data.notes) lines.push(_csvLine([n]));
    } else {
        throw new Error('Unknown VAT register');
    }

    return { register, filename, csv: lines.join('\r\n') + '\r\n', generated_at: data.generated_at };
}

module.exports = {
    getVatReturn,
    getVatAnnex13,
    getVatSchedule8,
    getVatSalesBook,
    exportVatRegisterCsv,
    DATA_NOTES
};
