/**
 * Prarambha Account & Stock Management — VAT Tax Invoice
 * ======================================================
 * Builds the statutory tax-invoice content for one sale: seller details,
 * buyer PAN, line-level VAT breakdown, totals in words and a QR payload.
 *
 * Notes:
 *  - This does not claim IRD approval. The QR payload is an internal /
 *    CBMS-export payload until an approved CBMS integration is configured.
 *  - Historical invoices are shown with the tax data that exists on the row;
 *    nothing on the stored invoice is rewritten.
 */

const qr = require('../qr');
const { round2 } = require('./accounting');
const settingsOps = require('./tax_and_statutory_settings');

const ONES = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
    'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];

function twoDigits(n) {
    if (n < 20) return ONES[n];
    const t = Math.floor(n / 10);
    const o = n % 10;
    return TENS[t] + (o ? '-' + ONES[o] : '');
}

function belowThousand(n) {
    const h = Math.floor(n / 100);
    const rest = n % 100;
    const parts = [];
    if (h) parts.push(ONES[h] + ' hundred');
    if (rest) parts.push(twoDigits(rest));
    return parts.join(' ');
}

/** Convert an amount to English words in the Nepalese numbering system. */
function amountInWords(amount) {
    const value = round2(Number(amount) || 0);
    const negative = value < 0;
    let n = Math.floor(Math.abs(value));
    const paise = Math.round((Math.abs(value) - n) * 100);
    if (n === 0 && paise === 0) return 'Zero Rupees Only';
    const parts = [];
    const crore = Math.floor(n / 10000000); n %= 10000000;
    const lakh = Math.floor(n / 100000); n %= 100000;
    const thousand = Math.floor(n / 1000); n %= 1000;
    const rest = n;
    if (crore) parts.push(`${belowThousand(crore)} crore`);
    if (lakh) parts.push(`${belowThousand(lakh)} lakh`);
    if (thousand) parts.push(`${belowThousand(thousand)} thousand`);
    if (rest) parts.push(belowThousand(rest));
    let words = parts.join(' ').replace(/\s+/g, ' ').trim();
    if (!words) words = 'zero';
    let out = `${negative ? 'minus ' : ''}${words} rupees`;
    if (paise) out += ` and ${twoDigits(paise)} paise`;
    return out.charAt(0).toUpperCase() + out.slice(1) + ' only';
}

/**
 * Split a sale-level discount across lines in proportion to their amounts.
 * Returns an array of discounts aligned with the input lines.
 */
function allocateDiscount(lines, discount) {
    const total = lines.reduce((s, l) => s + l.amount, 0);
    if (!(discount > 0) || !(total > 0)) return lines.map(() => 0);
    const allocated = lines.map(l => round2((l.amount / total) * discount));
    // Put any rounding remainder on the last line.
    const sum = round2(allocated.reduce((s, v) => s + v, 0));
    const diff = round2(discount - sum);
    if (allocated.length && Math.abs(diff) > 0) allocated[allocated.length - 1] = round2(allocated[allocated.length - 1] + diff);
    return allocated;
}

/**
 * Compute VAT for a set of sale lines.
 * @param {object} db
 * @param {Array} lines - [{ product_id, amount, vat_rate (optional) }]
 * @param {object} opts  - { discount, settings, effective_rate }
 * @returns {{taxable_amount:number, exempt_amount:number, vat_amount:number, tax:number, breakdown:Array, is_tax_invoice:number}}
 */
function computeVat(db, lines, opts = {}) {
    const settings = opts.settings || settingsOps.getStatutorySettings(db);
    const discount = round2(opts.discount || 0);
    const lineDiscounts = allocateDiscount(lines, discount);
    const breakdownMap = new Map();
    let taxable = 0, exempt = 0, vatTotal = 0;
    const effectiveRate = Number(opts.effective_rate) > 0 ? Number(opts.effective_rate) : 0;

    lines.forEach((line, idx) => {
        const product = line.product_id
            ? db.prepare('SELECT id, tax_category, vat_rate, gst_rate FROM products WHERE id = ?').get(line.product_id)
            : null;
        let rate = line.vat_rate != null && line.vat_rate !== '' ? Number(line.vat_rate)
            : settingsOps.productVatRate(product, effectiveRate || settings.default_vat_rate);
        // Respect exempt / zero categories even when a default rate exists.
        if (product && (product.tax_category === 'exempt' || product.tax_category === 'zero')) rate = 0;
        if (!settings.vat_enabled && !(rate > 0)) rate = 0;
        const net = round2(Math.max(0, line.amount - (lineDiscounts[idx] || 0)));
        const vat = round2((net * rate) / 100);
        if (rate > 0) taxable = round2(taxable + net);
        else exempt = round2(exempt + net);
        vatTotal = round2(vatTotal + vat);
        if (!breakdownMap.has(rate)) breakdownMap.set(rate, { rate, taxable: 0, vat: 0 });
        const b = breakdownMap.get(rate);
        if (rate > 0) b.taxable = round2(b.taxable + net);
        b.vat = round2(b.vat + vat);
    });

    return {
        taxable_amount: taxable,
        exempt_amount: exempt,
        vat_amount: vatTotal,
        tax: vatTotal,
        breakdown: [...breakdownMap.values()].sort((a, b) => b.rate - a.rate),
        is_tax_invoice: settings.vat_enabled ? 1 : 0
    };
}

/** Find the seller VAT/PAN block used on the invoice. */
function getSeller(db) {
    const s = settingsOps.getStatutorySettings(db);
    return {
        name: s.business_name || '',
        address: s.business_address || '',
        phone: s.business_phone || '',
        email: s.business_email || '',
        pan: s.business_pan || s.seller_pan || '',
        vat_no: s.vat_number || '',
        vat_registered: !!s.vat_enabled,
        invoice_footer: s.invoice_footer || ''
    };
}

/**
 * Build the complete tax-invoice document for one sale.
 * Nothing is written; the return value is safe to print.
 */
function getTaxInvoice(db, saleId) {
    const sale = db.prepare(
        `SELECT s.*, p.name as party_name, p.address as party_address, p.phone as party_phone,
                p.pan_vat as party_pan
         FROM sales s LEFT JOIN parties p ON s.party_id = p.id WHERE s.id = ?`
    ).get(saleId);
    if (!sale) throw new Error('Sale not found');

    const items = db.prepare('SELECT * FROM sales_items WHERE sale_id = ? ORDER BY id').all(saleId);
    const settings = settingsOps.getStatutorySettings(db);
    const seller = getSeller(db);

    const storedTax = round2(sale.tax || 0);
    const netTotal = round2((sale.subtotal || 0) - (sale.discount || 0));
    // If the invoice carries tax but no rate was recorded on the sale, derive
    // the effective rate so the historic document still shows a clean breakdown.
    let effectiveRate = Number(sale.vat_rate) > 0 ? Number(sale.vat_rate)
        : (storedTax > 0 && netTotal > 0 ? round2((storedTax / netTotal) * 100) : 0);
    const lines = items.map(it => ({
        product_id: it.product_id,
        product_name: it.product_name,
        quantity: it.quantity,
        unit: it.unit,
        rate: it.rate,
        amount: round2(it.amount || 0),
        vat_rate: (() => {
            const p = it.product_id ? db.prepare('SELECT tax_category, vat_rate, gst_rate FROM products WHERE id = ?').get(it.product_id) : null;
            return settingsOps.productVatRate(p, effectiveRate || 0);
        })()
    }));

    const computed = computeVat(db, lines, { discount: sale.discount || 0, settings, effective_rate: effectiveRate });
    // Prefer the stored invoice tax when the invoice was saved before VAT mode.
    const vatAmount = storedTax > 0 && !settings.vat_enabled ? storedTax : (Number(sale.vat_amount) > 0 ? round2(sale.vat_amount) : computed.vat_amount);
    const taxableAmount = Number(sale.taxable_amount) > 0 ? round2(sale.taxable_amount)
        : (vatAmount > 0 ? round2(netTotal) : computed.taxable_amount);
    const exemptAmount = Number(sale.exempt_amount) > 0 ? round2(sale.exempt_amount)
        : (vatAmount > 0 ? 0 : computed.exempt_amount);

    const breakdown = computed.breakdown.length
        ? computed.breakdown
        : (vatAmount > 0 ? [{ rate: effectiveRate || settings.default_vat_rate, taxable: taxableAmount, vat: vatAmount }] : []);
    const isTaxInvoice = !!(Number(sale.is_tax_invoice) === 1 || vatAmount > 0 || settings.vat_enabled);

    const buyerPan = sale.buyer_pan || sale.party_pan || '';
    const buyerName = sale.buyer_name || sale.party_name || '';

    // QR payload: a compact, deterministic representation of the invoice.
    // Keys are short so the payload always fits in QR version 10 (<= 213 bytes).
    // Not an IRD-approved QR format until CBMS credentials are configured.
    const qrPayloadObj = {
        t: 'TI',
        sp: seller.pan,
        sv: seller.vat_no,
        bp: buyerPan,
        i: sale.invoice_no,
        d: sale.date,
        tx: taxableAmount,
        v: vatAmount,
        tt: round2(sale.grand_total || 0)
    };
    const qrPayload = JSON.stringify(qrPayloadObj);
    let qrSvg = '';
    try { qrSvg = qr.toSVG(qrPayload, { scale: 4 }); } catch (e) { qrSvg = ''; }

    return {
        sale_id: sale.id,
        invoice_no: sale.invoice_no,
        date: sale.date,
        doc_status: sale.doc_status || 'issued',
        status: sale.status,
        seller,
        buyer: {
            id: sale.party_id,
            name: buyerName,
            address: sale.party_address || '',
            phone: sale.party_phone || '',
            pan: buyerPan
        },
        is_tax_invoice: isTaxInvoice,
        vat_rate: effectiveRate,
        lines: lines.map((l, i) => {
            const net = round2(Math.max(0, l.amount - allocateDiscount(lines, sale.discount || 0)[i]));
            const vat = round2((net * (l.vat_rate || 0)) / 100);
            return { ...l, net_amount: net, vat_amount: vat, gross_amount: round2(net + vat) };
        }),
        subtotal: round2(sale.subtotal || 0),
        discount: round2(sale.discount || 0),
        taxable_amount: taxableAmount,
        exempt_amount: exemptAmount,
        vat_amount: vatAmount,
        grand_total: round2(sale.grand_total || 0),
        paid_amount: round2(sale.paid_amount || 0),
        payment_mode: sale.payment_mode || 'cash',
        vat_breakdown: breakdown,
        amount_in_words: amountInWords(sale.grand_total || 0),
        qr_payload: qrPayload,
        qr_svg: qrSvg,
        notes: sale.notes || '',
        footer: seller.invoice_footer || ''
    };
}

module.exports = {
    amountInWords,
    allocateDiscount,
    computeVat,
    getSeller,
    getTaxInvoice
};
