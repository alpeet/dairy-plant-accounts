/**
 * Prarambha Account & Stock Management — Purchase Operations
 * ==========================================
 * Single source of truth for purchase CRUD with stock and ledger updates.
 * Used by both Electron (main.js) and Web (server.js).
 *
 * All save/delete operations are transactional — they update stock movements
 * and ledger entries atomically.
 */

const { logAudit } = require('./audit');
const { round2, paymentStatus } = require('./accounting');
const bsCalendar = require('../bs-calendar');
const accountingDates = require('./accounting_dates');
const { toStock, withDisplayUnits } = require('./unit_conversion');

/**
 * List purchases with optional filters.
 */
function listPurchases(db, { search, from_date, to_date, party_id } = {}) {
    let query = "SELECT pr.*, p.name as party_name FROM purchases pr LEFT JOIN parties p ON pr.party_id = p.id WHERE 1=1";
    const params = [];
    if (search) {
        query += " AND (pr.bill_no LIKE ? OR p.name LIKE ?)";
        params.push(`%${search}%`, `%${search}%`);
    }
    if (from_date) { query += " AND pr.date >= ?"; params.push(from_date); }
    if (to_date) { query += " AND pr.date <= ?"; params.push(to_date); }
    if (party_id) { query += " AND pr.party_id = ?"; params.push(party_id); }
    query += " ORDER BY pr.date DESC, pr.id DESC";
    return db.prepare(query).all(...params);
}

/**
 * Get a single purchase with items.
 */
function getPurchase(db, id) {
    const purchase = db.prepare(
        `SELECT pr.*, p.name as party_name, p.address as party_address,
                p.phone as party_phone, p.pan_vat as party_pan
         FROM purchases pr LEFT JOIN parties p ON pr.party_id = p.id WHERE pr.id = ?`
    ).get(id);
    if (!purchase) return null;
    // `unit` is the display unit; `unit_recorded` is the stored label the edit
    // form must save back, so opening an old bill never rewrites history.
    const items = withDisplayUnits(db.prepare("SELECT * FROM purchase_items WHERE purchase_id = ?").all(id));
    return { ...purchase, items };
}

/**
 * Create or update a purchase.
 * - New purchase: inserts purchase record, items, increases stock, adds ledger entry
 * - Update: reverses old stock/ledger, re-inserts items with new stock/ledger
 */
function savePurchase(db, purchaseData) {
    // A BS date must be a real BS date. `2083-00-08` was accepted once and it
    // made every report whose range started "before" it fail validation.
    const dateCheck = bsCalendar.validateBSDate(purchaseData && purchaseData.date);
    if (!dateCheck.valid) throw new Error('Purchase date: ' + dateCheck.reason);
    // Purchase date = when the goods were bought; accounting date = the period
    // the purchase is recognised in. Defaults to the purchase date and is
    // stored independently from then on.
    const dates = accountingDates.normalizeDates({
        date: purchaseData.date,
        accounting_date: purchaseData.accounting_date
    });
    const periodLocks = require('./period_locks');
    periodLocks.assertPeriodOpen(db, [dates.date, dates.accounting_date], 'Purchase');
    if (purchaseData.id) {
        const prevPurchase = db.prepare('SELECT date, accounting_date FROM purchases WHERE id = ?').get(purchaseData.id);
        if (prevPurchase) periodLocks.assertPeriodOpen(db, [prevPurchase.date, prevPurchase.accounting_date], 'Purchase correction');
    }
    const trx = db.transaction(() => {
        const { id, bill_no, party_id, items: rawItems, subtotal: _subtotal, discount: _discount, tax: _tax,
                transport_charges: _transport, extra_charges: _extra, grand_total: _grandTotal, paid_amount: _paidAmount,
                payment_mode, status, notes } = purchaseData;
        // SECURITY: derive every money value on the server. Client totals and
        // line amounts are never trusted; a mismatched claimed total is refused.
        if (!Array.isArray(rawItems) || rawItems.length === 0) throw new Error('At least one purchase item is required');
        if (!Number.isFinite(Number(party_id)) || Number(party_id) <= 0) throw new Error('A valid supplier is required');
        if (!db.prepare('SELECT id FROM parties WHERE id = ?').get(party_id)) throw new Error('Supplier not found');
        const money = (v, label) => {
            const n = Number(v == null || v === '' ? 0 : v);
            if (!Number.isFinite(n) || n < 0 || n > 1e12) throw new Error(`${label} must be a non-negative number`);
            return round2(n);
        };
        const items = rawItems.map(it => {
            const qty = Number(it.quantity);
            const rate = Number(it.rate);
            if (!Number.isFinite(qty) || qty <= 0 || qty > 1e9) throw new Error('Each purchase quantity must be greater than 0');
            if (!Number.isFinite(rate) || rate < 0 || rate > 1e9) throw new Error('Each purchase rate must be a non-negative number');
            const product = it.product_id
                ? db.prepare('SELECT * FROM products WHERE id = ?').get(it.product_id)
                : null;
            if (!product) throw new Error('Selected product was not found');
            const productName = String(it.product_name || it.name || product.name || '').trim();
            if (productName.length > 100) throw new Error('Purchase item name is too long (max 100 characters)');
            const conv = toStock(product, qty, it.unit);
            if (!conv.ok) throw new Error(`${productName || 'Purchase line'}: ${conv.error}`);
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
        const discount = money(_discount, 'Discount');
        if (discount > subtotal + 0.005) throw new Error('Discount cannot exceed the subtotal');
        const tax = money(_tax, 'Tax');
        const transport_charges = money(_transport, 'Transport charges');
        const extra_charges = money(_extra, 'Extra charges');
        const grand_total = round2(subtotal - discount + tax + transport_charges + extra_charges);
        if (grand_total < 0) throw new Error('Purchase total cannot be negative');
        const paid_amount = money(_paidAmount, 'Paid amount');
        if (paid_amount > grand_total + 0.005) throw new Error('Paid amount cannot exceed the purchase total');
        if (_grandTotal !== undefined && _grandTotal !== null && _grandTotal !== '' && Math.abs(round2(_grandTotal) - grand_total) > 0.01) {
            throw new Error(`Purchase total does not match the items (expected ${grand_total}, received ${round2(_grandTotal)})`);
        }
        const derivedStatus = paymentStatus(paid_amount, grand_total);
        const { date, accounting_date } = dates;

        if (id) {
            // ── Revert old purchase ──
            const oldPurchase = db.prepare("SELECT * FROM purchases WHERE id = ?").get(id);
            const oldItems = db.prepare("SELECT * FROM purchase_items WHERE purchase_id = ?").all(id);

            // Reverse stock for old items (subtract what was added)
            for (const item of oldItems) {
                const lastBalance = db.prepare(
                    "SELECT balance_after FROM stock_movements WHERE product_id = ? ORDER BY id DESC LIMIT 1"
                ).get(item.product_id);
                const currentBal = lastBalance ? lastBalance.balance_after : 0;
                // Historical rows before migration 39 have no stock_quantity;
                // their entered quantity WAS the stock quantity.
                const oldStockQty = item.stock_quantity != null ? Number(item.stock_quantity) : Number(item.quantity) || 0;
                const newBalance = currentBal - oldStockQty;
                db.prepare(
                    "INSERT INTO stock_movements (product_id, date, type, inward_qty, outward_qty, balance_after, rate, notes, reference_type, reference_id) VALUES (?, ?, 'adjustment', 0, ?, ?, ?, 'Reversal of purchase #' || ?, 'purchase', ?)"
                ).run(item.product_id, oldPurchase.date, oldStockQty, newBalance, item.rate, oldPurchase.bill_no, id);
            }

            // Remove old ledger and items
            db.prepare("DELETE FROM ledger_entries WHERE reference_type = 'purchase' AND reference_id = ?").run(id);
            db.prepare("DELETE FROM purchase_items WHERE purchase_id = ?").run(id);

            // Update purchase record
            db.prepare(
                "UPDATE purchases SET bill_no=?, date=?, accounting_date=?, accounting_date_source=?, party_id=?, subtotal=?, discount=?, tax=?, transport_charges=?, extra_charges=?, grand_total=?, paid_amount=?, payment_mode=?, status=?, notes=?, updated_at=datetime('now','localtime') WHERE id=?"
            ).run(bill_no, date, accounting_date, dates.source, party_id, subtotal, discount, tax,
                  transport_charges || 0, extra_charges || 0,
                  grand_total, paid_amount, payment_mode, derivedStatus, notes, id);

            // Re-insert items with stock addition
            for (const item of items) {
                db.prepare(
                    "INSERT INTO purchase_items (purchase_id, product_id, product_name, quantity, unit, rate, amount, stock_quantity, stock_unit) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
                ).run(id, item.product_id, item.product_name || item.name, item.quantity, item.unit || 'kg', item.rate, item.amount, item.stock_quantity, item.stock_unit);

                const lastBalance = db.prepare(
                    "SELECT balance_after FROM stock_movements WHERE product_id = ? ORDER BY id DESC LIMIT 1"
                ).get(item.product_id);
                const currentBal = lastBalance ? lastBalance.balance_after : 0;
                const newBalance = currentBal + item.stock_quantity;
                db.prepare(
                    "INSERT INTO stock_movements (product_id, date, type, inward_qty, outward_qty, balance_after, rate, notes, reference_type, reference_id) VALUES (?, ?, 'purchase', ?, 0, ?, ?, 'Purchase ' || ?, 'purchase', ?)"
                ).run(item.product_id, date, item.stock_quantity, newBalance, item.rate, bill_no, id);
            }

            // Add ledger entry
            const outstanding = grand_total - paid_amount;
            db.prepare(
                "INSERT INTO ledger_entries (party_id, date, accounting_date, reference_type, reference_id, description, credit, debit, balance) VALUES (?, ?, ?, 'purchase', ?, ?, ?, 0, ?)"
            ).run(party_id, date, accounting_date, id, `Purchase Bill ${bill_no}`, grand_total, outstanding);

            logAudit(db, 'purchases', id, 'update', oldPurchase, purchaseData, purchaseData.created_by);
            return { id };
        } else {
            // ── New purchase ──
            const result = db.prepare(
                "INSERT INTO purchases (bill_no, date, accounting_date, accounting_date_source, party_id, subtotal, discount, tax, transport_charges, extra_charges, grand_total, paid_amount, payment_mode, status, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
            ).run(bill_no, date, accounting_date, dates.source, party_id, subtotal, discount, tax,
                  transport_charges || 0, extra_charges || 0,
                  grand_total, paid_amount, payment_mode, derivedStatus, notes);
            const purchaseId = result.lastInsertRowid;

            for (const item of items) {
                db.prepare(
                    "INSERT INTO purchase_items (purchase_id, product_id, product_name, quantity, unit, rate, amount, stock_quantity, stock_unit) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
                ).run(purchaseId, item.product_id, item.product_name || item.name, item.quantity, item.unit || 'kg', item.rate, item.amount, item.stock_quantity, item.stock_unit);

                const lastBalance = db.prepare(
                    "SELECT balance_after FROM stock_movements WHERE product_id = ? ORDER BY id DESC LIMIT 1"
                ).get(item.product_id);
                const currentBal = lastBalance ? lastBalance.balance_after : 0;
                const newBalance = currentBal + item.stock_quantity;
                db.prepare(
                    "INSERT INTO stock_movements (product_id, date, type, inward_qty, outward_qty, balance_after, rate, notes, reference_type, reference_id) VALUES (?, ?, 'purchase', ?, 0, ?, ?, 'Purchase ' || ?, 'purchase', ?)"
                ).run(item.product_id, date, item.stock_quantity, newBalance, item.rate, bill_no, purchaseId);
            }

            const outstanding = grand_total - paid_amount;
            db.prepare(
                "INSERT INTO ledger_entries (party_id, date, accounting_date, reference_type, reference_id, description, credit, debit, balance) VALUES (?, ?, ?, 'purchase', ?, ?, ?, 0, ?)"
            ).run(party_id, date, accounting_date, purchaseId, `Purchase Bill ${bill_no}`, grand_total, outstanding);

            logAudit(db, 'purchases', purchaseId, 'create', null, purchaseData, purchaseData.created_by);
            return { id: purchaseId };
        }
    });
    return trx();
}

/**
 * Delete a purchase with stock reversal and ledger cleanup.
 */
function deletePurchase(db, id, changedBy = null) {
    const trx = db.transaction(() => {
        const purchase = db.prepare("SELECT * FROM purchases WHERE id = ?").get(id);
        if (purchase) require('./period_locks').assertPeriodOpen(db, [purchase.date, purchase.accounting_date], 'Purchase delete');
        const items = db.prepare("SELECT * FROM purchase_items WHERE purchase_id = ?").all(id);

        // Reverse stock (subtract what was added)
        for (const item of items) {
            const lastBalance = db.prepare(
                "SELECT balance_after FROM stock_movements WHERE product_id = ? ORDER BY id DESC LIMIT 1"
            ).get(item.product_id);
            const currentBal = lastBalance ? lastBalance.balance_after : 0;
            const stockQty = item.stock_quantity != null ? Number(item.stock_quantity) : Number(item.quantity) || 0;
            const newBalance = currentBal - stockQty;
            db.prepare(
                "INSERT INTO stock_movements (product_id, date, type, outward_qty, balance_after, rate, notes, reference_type, reference_id) VALUES (?, ?, 'purchase', ?, ?, ?, 'Deleted Purchase ' || ?, 'purchase', ?)"
            ).run(item.product_id, purchase.date, stockQty, newBalance, item.rate, purchase.bill_no, id);
        }

        // Remove ledger and purchase
        db.prepare("DELETE FROM ledger_entries WHERE reference_type = 'purchase' AND reference_id = ?").run(id);
        db.prepare("DELETE FROM purchases WHERE id = ?").run(id);
        logAudit(db, 'purchases', id, 'delete', purchase, null, changedBy);
        return { deleted: true };
    });
    return trx();
}

module.exports = { listPurchases, getPurchase, savePurchase, deletePurchase };
