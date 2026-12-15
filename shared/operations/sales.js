/**
 * Prarambha Account & Stock Management — Sales Operations
 * =======================================
 * Single source of truth for sales CRUD with stock and ledger updates.
 * Used by both Electron (main.js) and Web (server.js).
 *
 * All save/delete operations are transactional — they update stock movements
 * and ledger entries atomically.
 */

const { logAudit } = require('./audit');
const { getSaleSettlements, paymentStatus, round2 } = require('./accounting');
const { toStock, withDisplayUnits } = require('./unit_conversion');
// Lot costing is optional at runtime (tables may pre-date migration 23).
let _costing = null;
function lotCosting() {
    if (!_costing) {
        try { _costing = require('./production_costing'); } catch (e) { _costing = null; }
    }
    return _costing;
}

/** Money modes a receipt can be recorded under. */
const RECEIPT_MODES = ['cash', 'bank', 'upi', 'cheque'];

// ============================================================
// Invoice numbering (server-side, per fiscal year)
// ============================================================
// An invoice number must be sequential and unique within a fiscal year. The
// browser used to invent one with Math.random(), which produced duplicates and
// gaps. Numbers now come from `invoice_sequences(fy, next_no)` and are taken
// inside the same transaction that writes the sale, so two concurrent saves can
// never receive the same number.

/** Nepali fiscal year label for a BS date (Shrawan 1 → Ashadh end). */
function fiscalYearOf(dateStr) {
    const m = String(dateStr || '').match(/^(\d{4})-(\d{1,2})-\d{1,2}$/);
    if (!m) throw new Error('A valid Bikram Sambat date is required to number an invoice');
    const year = parseInt(m[1], 10);
    const month = parseInt(m[2], 10);
    if (month < 1 || month > 12) throw new Error('A valid Bikram Sambat date is required to number an invoice');
    return month >= 4 ? year : year - 1;
}

// The table is created by schema.sql and migration 42; this only covers DBs
// built by scripts/tests that create the sales table by hand.
const _sequenceReady = new WeakSet();
function _ensureSequenceTable(db) {
    if (_sequenceReady.has(db)) return;
    db.exec('CREATE TABLE IF NOT EXISTS invoice_sequences (fy TEXT PRIMARY KEY, next_no INTEGER NOT NULL DEFAULT 1)');
    _sequenceReady.add(db);
}

/** Format a sequence value, e.g. INV-2083-00042. */
function formatInvoiceNo(fy, seq) {
    return `INV-${fy}-${String(seq).padStart(5, '0')}`;
}

/**
 * Reserve the next invoice number for the date's fiscal year.
 * Must be called inside the caller's transaction: the increment and the sale
 * insert then commit or roll back together, so a failed save never burns a
 * number and two saves never share one.
 */
function takeInvoiceNo(db, date) {
    const fy = fiscalYearOf(date);
    _ensureSequenceTable(db);
    db.prepare('INSERT OR IGNORE INTO invoice_sequences (fy, next_no) VALUES (?, 1)').run(fy);
    let seq = db.prepare('SELECT next_no FROM invoice_sequences WHERE fy = ?').get(fy).next_no;
    // Skip numbers a historical/imported row already uses (e.g. INV-2083-00001).
    const used = db.prepare('SELECT 1 FROM sales WHERE invoice_no = ?');
    while (used.get(formatInvoiceNo(fy, seq))) seq++;
    db.prepare('UPDATE invoice_sequences SET next_no = ? WHERE fy = ?').run(seq + 1, fy);
    return formatInvoiceNo(fy, seq);
}

/** The number the next sale on `date` would receive (preview only, no reservation). */
function peekInvoiceNo(db, date) {
    if (!date) return '';
    try {
        _ensureSequenceTable(db);
        const fy = fiscalYearOf(date);
        const row = db.prepare('SELECT next_no FROM invoice_sequences WHERE fy = ?').get(fy);
        let seq = row ? row.next_no : 1;
        const used = db.prepare('SELECT 1 FROM sales WHERE invoice_no = ?');
        while (used.get(formatInvoiceNo(fy, seq))) seq++;
        return formatInvoiceNo(fy, seq);
    } catch (e) {
        return '';
    }
}

/**
 * Decide the invoice number for a save: keep an explicitly typed one (edits and
 * imported/manual documents) and assign a sequence number for blank / 'AUTO'.
 * Refuses a number another invoice already uses.
 * @private
 */
function _resolveInvoiceNo(db, requested, date, id) {
    const wanted = String(requested == null ? '' : requested).trim();
    const number = (!wanted || wanted.toUpperCase() === 'AUTO') ? takeInvoiceNo(db, date) : wanted;
    // Editing an invoice that already carries this number is not a collision:
    // a historical duplicate must stay editable (the audit found 7) instead of
    // making the document impossible to correct.
    if (id) {
        const current = db.prepare('SELECT invoice_no FROM sales WHERE id = ?').get(id);
        if (current && String(current.invoice_no || '').trim() === number) return number;
    }
    const clash = db.prepare('SELECT id, date FROM sales WHERE invoice_no = ? AND id <> ?').get(number, id || 0);
    if (clash) {
        throw new Error(`Invoice number ${number} is already used by invoice #${clash.id} (${clash.date}) — nothing was saved`);
    }
    return number;
}

/**
 * Post the money received with the invoice as a REAL receipt transaction
 * (Cash/Bank DR · Customer/Receivable CR) instead of leaving it only as a
 * denormalised paid_amount. Payment status is then derived from actual receipt
 * transactions everywhere, which is what keeps Sales, Receivable, Cash and the
 * Daybook in agreement on the same invoice.
 *
 * Invoice-time receipts are tagged reference_type='sale' with the sale id, so
 * they can be re-written or reversed with the invoice and never confused with
 * collections recorded from the Payment Collection screen.
 * @private
 */
function _clearSaleReceipts(db, saleId) {
    db.prepare(
        "DELETE FROM ledger_entries WHERE reference_type = 'payment_received' AND reference_id IN (SELECT id FROM payments WHERE reference_type = 'sale' AND reference_id = ?)"
    ).run(saleId);
    db.prepare("DELETE FROM payments WHERE reference_type = 'sale' AND reference_id = ?").run(saleId);
}

/** @private */
function _postSaleReceipt(db, saleId, { party_id, date, amount, mode, invoice_no }) {
    const received = round2(amount);
    if (!(received > 0)) return;
    const receiptMode = RECEIPT_MODES.includes(String(mode || '').toLowerCase()) ? String(mode).toLowerCase() : 'cash';
    const ins = db.prepare(
        "INSERT INTO payments (party_id, date, type, amount, mode, reference_type, reference_id, notes) VALUES (?, ?, 'receipt', ?, ?, 'sale', ?, ?)"
    ).run(party_id, date, received, receiptMode, saleId, `Received on invoice ${invoice_no || ('#' + saleId)}`);
    db.prepare(
        "INSERT INTO ledger_entries (party_id, date, reference_type, reference_id, description, debit, credit, balance) VALUES (?, ?, 'payment_received', ?, ?, 0, ?, 0)"
    ).run(party_id, date, ins.lastInsertRowid, `Received on invoice ${invoice_no || ('#' + saleId)}`, received);
}

/**
 * List sales with optional filters.
 * `status` / `received_amount` / `outstanding_amount` are derived from the
 * actual receipts against each invoice (currency-precision aware), so a
 * Rs 1,000 receipt against a Rs 10,000 invoice reads Partial.
 */
function listSales(db, { search, from_date, to_date, party_id } = {}) {
    let query = `SELECT s.*, p.name as party_name,
                    (SELECT COUNT(*) FROM sales_items WHERE sale_id = s.id) as item_count,
                    wd.status as whatsapp_status, wd.error_message as whatsapp_error,
                    wd.to_number as whatsapp_number
                 FROM sales s
                 LEFT JOIN parties p ON s.party_id = p.id
                 LEFT JOIN whatsapp_deliveries wd
                        ON wd.invoice_id = s.id AND wd.notification_type = 'invoice'
                 WHERE 1=1`;
    const params = [];
    if (search) {
        query += " AND (s.invoice_no LIKE ? OR p.name LIKE ?)";
        params.push(`%${search}%`, `%${search}%`);
    }
    if (from_date) { query += " AND s.date >= ?"; params.push(from_date); }
    if (to_date) { query += " AND s.date <= ?"; params.push(to_date); }
    if (party_id) { query += " AND s.party_id = ?"; params.push(party_id); }
    query += " ORDER BY s.date DESC, s.id DESC";
    const rows = db.prepare(query).all(...params);
    if (!rows.length) return rows;
    // Settle against the party's whole history so the oldest-invoice-first
    // allocation is right even when the list is filtered to a date range.
    const partyIds = [...new Set(rows.map(r => r.party_id).filter(v => v != null))];
    const { by_id } = getSaleSettlements(db, { party_ids: partyIds });
    return rows.map(r => {
        const st = by_id.get(Number(r.id));
        if (!st) return r;
        return { ...r, received_amount: st.received, outstanding_amount: st.outstanding, status: st.status, status_source: 'receipts' };
    });
}

/**
 * Get a single sale with items and its actual settlement.
 */
function getSale(db, id) {
    const sale = db.prepare(
        `SELECT s.*, p.name as party_name, p.address as party_address,
                p.phone as party_phone, p.pan_vat as party_pan
         FROM sales s LEFT JOIN parties p ON s.party_id = p.id WHERE s.id = ?`
    ).get(id);
    if (!sale) return null;
    // `unit` is the display unit; `unit_recorded` is the stored label the edit
    // form must save back, so opening an old document never rewrites history.
    const items = withDisplayUnits(db.prepare("SELECT * FROM sales_items WHERE sale_id = ?").all(id));
    const st = getSaleSettlements(db, { party_id: sale.party_id }).by_id.get(Number(id));
    return {
        ...sale,
        items,
        received_amount: st ? st.received : round2(sale.paid_amount || 0),
        outstanding_amount: st ? st.outstanding : Math.max(0, round2((sale.grand_total || 0) - (sale.paid_amount || 0))),
        status: st ? st.status : sale.status,
        status_source: st ? 'receipts' : 'document'
    };
}

/**
 * Create or update a sale.
 * - New sale: inserts sale record, sale items, deducts stock, adds ledger entry
 * - Update: reverses old stock/ledger, re-inserts items with new stock/ledger
 * - Checks for negative stock (respects allow_negative_stock setting)
 */
function saveSale(db, saleData) {
    // Reject an impossible BS date at the door (e.g. month 00 or 13) — the
    // stored value would poison every date range that includes it.
    const dateCheck = require('../bs-calendar').validateBSDate(saleData && saleData.date);
    if (!dateCheck.valid) throw new Error('Sale date: ' + dateCheck.reason);
    const trx = db.transaction(() => {
        const { id, invoice_no: _invoiceNo, date, party_id, items: rawItems, subtotal: _subtotal, discount: _discount,
                discount_percent, tax: _tax, grand_total: _grandTotal, paid_amount: _paidAmount, payment_mode, notes } = saleData;
        // The browser may leave the number blank ("auto"): the server owns it.
        const invoice_no = _resolveInvoiceNo(db, _invoiceNo, date, id);
        // SECURITY: financial values are calculated here, never trusted from
        // the renderer/API. The client can only propose line quantity/rate and
        // discount inputs; the server derives line amounts, subtotal and total.
        if (!Array.isArray(rawItems) || rawItems.length === 0) throw new Error('At least one sale item is required');
        if (!Number.isFinite(Number(party_id)) || Number(party_id) <= 0) throw new Error('A valid customer is required');
        if (!db.prepare('SELECT id FROM parties WHERE id = ?').get(party_id)) throw new Error('Customer not found');
        const money = (v, label) => {
            const n = Number(v == null || v === '' ? 0 : v);
            if (!Number.isFinite(n) || n < 0 || n > 1e12) throw new Error(`${label} must be a non-negative number`);
            return round2(n);
        };
        const items = rawItems.map(it => {
            const qty = Number(it.quantity);
            const rate = Number(it.rate);
            if (!Number.isFinite(qty) || qty <= 0 || qty > 1e9) throw new Error('Each sale quantity must be greater than 0');
            if (!Number.isFinite(rate) || rate < 0 || rate > 1e9) throw new Error('Each sale rate must be a non-negative number');
            const product = it.product_id
                ? db.prepare('SELECT * FROM products WHERE id = ?').get(it.product_id)
                : null;
            if (it.product_id && !product) throw new Error('Selected product was not found');
            const productName = String(it.product_name || it.name || '').trim();
            if (!product && !productName) throw new Error('Manual sale item needs a name');
            if (productName.length > 100) throw new Error('Sale item name is too long (max 100 characters)');
            const conv = toStock(product, qty, it.unit);
            if (!conv.ok) throw new Error(`${productName || 'Sale line'}: ${conv.error}`);
            return {
                ...it,
                product_name: productName || it.product_name || it.name,
                quantity: qty,
                rate: round2(rate),
                amount: round2(qty * rate),
                stock_quantity: conv.stock_qty,
                stock_unit: conv.stock_unit
            };
        });
        const subtotal = round2(items.reduce((s, it) => s + it.amount, 0));
        const discountPct = money(discount_percent, 'Discount percent');
        if (discountPct > 100) throw new Error('Discount percent cannot exceed 100');
        let discount = money(_discount, 'Discount');
        if (discountPct > 0) discount = round2((subtotal * discountPct) / 100);
        if (discount > subtotal + 0.005) throw new Error('Discount cannot exceed the subtotal');
        const tax = money(_tax, 'Tax');
        const grand_total = round2(subtotal - discount + tax);
        if (grand_total < 0) throw new Error('Invoice total cannot be negative');
        const paid_amount = money(_paidAmount, 'Paid amount');
        if (paid_amount > grand_total + 0.005) throw new Error('Paid amount cannot exceed the invoice total');
        // Reject a tampered/incorrect client total instead of silently storing
        // it. A matching total from the normal form passes unchanged.
        if (_grandTotal !== undefined && _grandTotal !== null && _grandTotal !== '' && Math.abs(round2(_grandTotal) - grand_total) > 0.01) {
            throw new Error(`Invoice total does not match the items (expected ${grand_total}, received ${round2(_grandTotal)})`);
        }
        // The stored status is derived from the money received at invoice time
        // (currency-precision aware) — the dropdown value is not trusted, and
        // every read recomputes it from the actual receipts anyway.
        const status = paymentStatus(paid_amount, grand_total);

        if (id) {
            // ── Revert old sale ──
            const oldSale = db.prepare("SELECT * FROM sales WHERE id = ?").get(id);
            const oldItems = db.prepare("SELECT * FROM sales_items WHERE sale_id = ?").all(id);

            // Restore the FIFO lot consumptions made by the old sale.
            const costing = lotCosting();
            if (costing && oldSale) {
                try { costing.reverseSaleCosting(db, id); } catch (e) { /* pre-migration DB */ }
            }

            // Reverse stock for old items (manual items without stock tracking are skipped)
            for (const item of oldItems) {
                if (!item.product_id) continue;
                const lastBalance = db.prepare(
                    "SELECT balance_after FROM stock_movements WHERE product_id = ? ORDER BY id DESC LIMIT 1"
                ).get(item.product_id);
                const currentBal = lastBalance ? lastBalance.balance_after : 0;
                const oldStockQty = item.stock_quantity != null ? Number(item.stock_quantity) : Number(item.quantity) || 0;
                const newBalance = currentBal + oldStockQty;
                db.prepare(
                    "INSERT INTO stock_movements (product_id, date, type, inward_qty, outward_qty, balance_after, rate, notes, reference_type, reference_id) VALUES (?, ?, 'adjustment', ?, 0, ?, ?, 'Reversal of sale #' || ?, 'sale', ?)"
                ).run(item.product_id, oldSale.date, oldStockQty, newBalance, item.rate, oldSale.invoice_no, id);
            }

            // Remove old ledger, invoice-time receipt and items
            db.prepare("DELETE FROM ledger_entries WHERE reference_type = 'sale' AND reference_id = ?").run(id);
            _clearSaleReceipts(db, id);
            db.prepare("DELETE FROM sales_items WHERE sale_id = ?").run(id);

            // Update sale record
            db.prepare(
                "UPDATE sales SET invoice_no=?, date=?, party_id=?, subtotal=?, discount=?, discount_percent=?, tax=?, grand_total=?, paid_amount=?, payment_mode=?, status=?, notes=?, updated_at=datetime('now','localtime') WHERE id=?"
            ).run(invoice_no, date, party_id, subtotal, discount, discountPct, tax, grand_total, paid_amount, payment_mode, status, notes, id);

            // Re-insert items with stock deduction (manual items without product_id skip stock)
            for (const item of items) {
                db.prepare(
                    "INSERT INTO sales_items (sale_id, product_id, product_name, quantity, unit, rate, amount, stock_quantity, stock_unit) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
                ).run(id, item.product_id || null, item.product_name || item.name, item.quantity, item.unit || 'kg', item.rate, item.amount, item.stock_quantity, item.stock_unit);

                if (!item.product_id) continue;

                const lastBalance = db.prepare(
                    "SELECT balance_after FROM stock_movements WHERE product_id = ? ORDER BY id DESC LIMIT 1"
                ).get(item.product_id);
                const currentBal = lastBalance ? lastBalance.balance_after : 0;
                const newBalance = currentBal - item.stock_quantity;

                _checkNegativeStock(db, newBalance, item.product_name || item.name);

                db.prepare(
                    "INSERT INTO stock_movements (product_id, date, type, inward_qty, outward_qty, balance_after, rate, notes, reference_type, reference_id) VALUES (?, ?, 'sale', 0, ?, ?, ?, 'Sale ' || ?, 'sale', ?)"
                ).run(item.product_id, date, item.stock_quantity, newBalance, item.rate, invoice_no, id);
            }

            // Add ledger entry (Customer/Receivable DR · Sales CR)
            const outstanding = grand_total - paid_amount;
            db.prepare(
                "INSERT INTO ledger_entries (party_id, date, reference_type, reference_id, description, debit, credit, balance) VALUES (?, ?, 'sale', ?, ?, ?, 0, ?)"
            ).run(party_id, date, id, `Sale Invoice ${invoice_no}`, grand_total, outstanding);

            // Re-post the money received with the invoice as a real receipt
            _clearSaleReceipts(db, id);
            _postSaleReceipt(db, id, { party_id, date, amount: paid_amount, mode: payment_mode, invoice_no });

            // FIFO lot consumption for the new items (real COGS, oldest lots first).
            let lotCogs = 0;
            const costingUpd = lotCosting();
            if (costingUpd) {
                for (const item of items) {
                    if (!item.product_id) continue;
                    try {
                        const c = costingUpd.costSaleItem(db, { saleId: id, product_id: item.product_id, quantity: item.stock_quantity, date });
                        lotCogs = round2(lotCogs + c.cogs);
                    } catch (e) {
                        if (/Insufficient lot stock|phantom stock/.test(e.message)) throw e;
                        // pre-migration DB without lots: sale proceeds, cogs stays 0
                    }
                }
                db.prepare('UPDATE sales SET lot_cogs = ? WHERE id = ?').run(lotCogs, id);
            }

            logAudit(db, 'sales', id, 'update', oldSale, saleData, saleData.created_by);
            return { id, invoice_no, lot_cogs: lotCogs };
        } else {
            // ── New sale ──
            const result = db.prepare(
                "INSERT INTO sales (invoice_no, date, party_id, subtotal, discount, discount_percent, tax, grand_total, paid_amount, payment_mode, status, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
            ).run(invoice_no, date, party_id, subtotal, discount, discountPct, tax, grand_total, paid_amount, payment_mode, status, notes);
            const saleId = result.lastInsertRowid;

            for (const item of items) {
                db.prepare(
                    "INSERT INTO sales_items (sale_id, product_id, product_name, quantity, unit, rate, amount, stock_quantity, stock_unit) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
                ).run(saleId, item.product_id || null, item.product_name || item.name, item.quantity, item.unit || 'kg', item.rate, item.amount, item.stock_quantity, item.stock_unit);

                // Manual (custom-typed) items without a product skip stock tracking
                if (!item.product_id) continue;

                const lastBalance = db.prepare(
                    "SELECT balance_after FROM stock_movements WHERE product_id = ? ORDER BY id DESC LIMIT 1"
                ).get(item.product_id);
                const currentBal = lastBalance ? lastBalance.balance_after : 0;
                const newBalance = currentBal - item.stock_quantity;

                _checkNegativeStock(db, newBalance, item.product_name || item.name);

                db.prepare(
                    "INSERT INTO stock_movements (product_id, date, type, inward_qty, outward_qty, balance_after, rate, notes, reference_type, reference_id) VALUES (?, ?, 'sale', 0, ?, ?, ?, 'Sale ' || ?, 'sale', ?)"
                ).run(item.product_id, date, item.stock_quantity, newBalance, item.rate, invoice_no, saleId);
            }

            // Customer/Receivable DR · Sales CR
            const outstanding = grand_total - paid_amount;
            db.prepare(
                "INSERT INTO ledger_entries (party_id, date, reference_type, reference_id, description, debit, credit, balance) VALUES (?, ?, 'sale', ?, ?, ?, 0, ?)"
            ).run(party_id, date, saleId, `Sale Invoice ${invoice_no}`, grand_total, outstanding);

            // Money received with the invoice, recorded as a real receipt so the
            // payment status is derived from transactions, not from a flag.
            _postSaleReceipt(db, saleId, { party_id, date, amount: paid_amount, mode: payment_mode, invoice_no });

            // FIFO lot consumption (real COGS, oldest lots first).
            let lotCogs = 0;
            const costing = lotCosting();
            if (costing) {
                for (const item of items) {
                    if (!item.product_id) continue;
                    try {
                        const c = costing.costSaleItem(db, { saleId, product_id: item.product_id, quantity: item.stock_quantity, date });
                        lotCogs = round2(lotCogs + c.cogs);
                    } catch (e) {
                        if (/Insufficient lot stock|phantom stock/.test(e.message)) throw e;
                    }
                }
                db.prepare('UPDATE sales SET lot_cogs = ? WHERE id = ?').run(lotCogs, saleId);
            }

            logAudit(db, 'sales', saleId, 'create', null, saleData, saleData.created_by);
            return { id: saleId, invoice_no, lot_cogs: lotCogs };
        }
    });
    return trx();
}

/**
 * Delete a sale with stock reversal and ledger cleanup.
 */
function deleteSale(db, id, changedBy = null) {
    const trx = db.transaction(() => {
        const sale = db.prepare("SELECT * FROM sales WHERE id = ?").get(id);
        const items = db.prepare("SELECT * FROM sales_items WHERE sale_id = ?").all(id);

        // Restore FIFO lot consumptions before the stock movements are undone.
        const costing = lotCosting();
        if (costing && sale) {
            try { costing.reverseSaleCosting(db, id); } catch (e) { /* pre-migration DB */ }
        }

        // Reverse stock (manual items without stock tracking are skipped)
        for (const item of items) {
            if (!item.product_id) continue;
            const lastBalance = db.prepare(
                "SELECT balance_after FROM stock_movements WHERE product_id = ? ORDER BY id DESC LIMIT 1"
            ).get(item.product_id);
            const currentBal = lastBalance ? lastBalance.balance_after : 0;
            const stockQty = item.stock_quantity != null ? Number(item.stock_quantity) : Number(item.quantity) || 0;
            const newBalance = currentBal + stockQty;
            db.prepare(
                "INSERT INTO stock_movements (product_id, date, type, inward_qty, outward_qty, balance_after, rate, notes, reference_type, reference_id) VALUES (?, ?, 'adjustment', ?, 0, ?, ?, 'Deleted Sale ' || ?, 'sale', ?)"
            ).run(item.product_id, sale.date, stockQty, newBalance, item.rate, sale.invoice_no, id);
        }

        // Remove ledger, invoice-time receipt and sale
        db.prepare("DELETE FROM ledger_entries WHERE reference_type = 'sale' AND reference_id = ?").run(id);
        _clearSaleReceipts(db, id);
        db.prepare("DELETE FROM sales WHERE id = ?").run(id);
        logAudit(db, 'sales', id, 'delete', sale, null, changedBy);
        return { deleted: true };
    });
    return trx();
}

/**
 * Check if a new stock balance would be negative.
 * Throws unless the allow_negative_stock setting is '1'.
 * @private
 */
function _checkNegativeStock(db, newBalance, productName) {
    if (newBalance < 0) {
        const allowNeg = db.prepare("SELECT value FROM settings WHERE key = 'allow_negative_stock'").get();
        if (!allowNeg || allowNeg.value !== '1') {
            throw new Error(`Negative stock not allowed for: ${productName}`);
        }
    }
}

module.exports = {
    listSales, getSale, saveSale, deleteSale, RECEIPT_MODES,
    fiscalYearOf, takeInvoiceNo, peekInvoiceNo
};
