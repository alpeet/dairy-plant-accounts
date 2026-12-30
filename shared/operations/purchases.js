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
const documents = require('./documents');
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
        query += " AND (pr.bill_no LIKE ? OR pr.purchase_no LIKE ? OR p.name LIKE ?)";
        params.push(`%${search}%`, `%${search}%`, `%${search}%`);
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
 * Decide the purchase voucher number for a save. New purchases always get the
 * next controlled PU-<FY>-##### number from the server; an existing voucher
 * keeps its number, and a cancelled voucher is read-only.
 * @private
 */
function _resolvePurchaseNo(db, requested, date, id) {
    const wanted = String(requested == null ? '' : requested).trim();
    if (id) {
        const current = db.prepare('SELECT * FROM purchases WHERE id = ?').get(id);
        if (!current) throw new Error('Purchase not found');
        if (current.doc_status === 'cancelled') {
            throw new Error('A cancelled purchase voucher is read-only and cannot be changed');
        }
        const existingNo = String(current.purchase_no || '').trim();
        if (wanted && wanted.toUpperCase() !== 'AUTO' && wanted !== existingNo) {
            throw new Error(`Issued purchase voucher number ${existingNo || '(legacy)'} cannot be changed`);
        }
        return existingNo;
    }
    if (wanted && wanted.toUpperCase() !== 'AUTO') {
        throw new Error('Purchase voucher numbers are assigned by the system and cannot be typed manually');
    }
    return documents.takeDocumentNo(db, 'purchase_voucher', date);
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
        const { id, bill_no, purchase_no: _purchaseNo, party_id, items: rawItems, subtotal: _subtotal, discount: _discount, tax: _tax,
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
        const purchase_no = _resolvePurchaseNo(db, _purchaseNo, date, id);

        if (id) {
            // Issued purchase vouchers can only be corrected by an authorized
            // user with a documented correction reason (same rule as sales).
            const existing = db.prepare('SELECT * FROM purchases WHERE id = ?').get(id);
            if (!existing) throw new Error('Purchase not found');
            if (existing.doc_status === 'cancelled') throw new Error('A cancelled purchase voucher is read-only and cannot be changed');
            const actor = purchaseData.created_by
                ? db.prepare('SELECT id, role FROM users WHERE id = ?').get(purchaseData.created_by)
                : null;
            if (!actor || !['admin', 'accountant'].includes(actor.role)) {
                throw new Error('Only an administrator or accountant can correct an issued purchase voucher');
            }
            if (!String(purchaseData.correction_reason || '').trim() || String(purchaseData.correction_reason).trim().length < 3) {
                throw new Error('A correction reason is required to change an issued purchase voucher');
            }
            // ── Revert old purchase ──
            const oldPurchase = db.prepare("SELECT * FROM purchases WHERE id = ?").get(id);
            if (!oldPurchase) throw new Error('Purchase not found');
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
            return { id, purchase_no: oldPurchase.purchase_no || '' };
        } else {
            // ── New purchase ──
            const result = db.prepare(
                "INSERT INTO purchases (bill_no, purchase_no, date, accounting_date, accounting_date_source, party_id, subtotal, discount, tax, transport_charges, extra_charges, grand_total, paid_amount, payment_mode, status, notes, doc_status, issued_at, issued_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'issued', datetime('now','localtime'), ?)"
            ).run(bill_no, purchase_no, date, accounting_date, dates.source, party_id, subtotal, discount, tax,
                  transport_charges || 0, extra_charges || 0,
                  grand_total, paid_amount, payment_mode, derivedStatus, notes, purchaseData.created_by || null);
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

            logAudit(db, 'purchases', purchaseId, 'create', null, { ...purchaseData, purchase_no }, purchaseData.created_by);
            return { id: purchaseId, purchase_no };
        }
    });
    return trx();
}

/**
 * Cancel an issued purchase voucher. The row, its lines and its controlled
 * number stay in the register with doc_status = 'cancelled'. Stock and ledger
 * effects are reversed and a cancellation record (reason, user, time) is written.
 */
function cancelPurchase(db, id, options = {}) {
    const reasonCode = options.reason_code || options.reasonCode || '';
    const reasonText = options.reason_text || options.reasonText || '';
    const changedBy = options.changedBy || options.changed_by || null;
    const trx = db.transaction(() => {
        const purchase = db.prepare("SELECT * FROM purchases WHERE id = ?").get(id);
        if (!purchase) throw new Error('Purchase not found');
        const docNo = purchase.purchase_no || purchase.bill_no || '';
        if (purchase.doc_status === 'cancelled') throw new Error(`Purchase voucher ${docNo} is already cancelled`);
        require('./period_locks').assertPeriodOpen(db, [purchase.date, purchase.accounting_date], 'Purchase cancellation');
        const approverId = documents.resolveCancellationApprover(db, options, changedBy);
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
                "INSERT INTO stock_movements (product_id, date, type, outward_qty, balance_after, rate, notes, reference_type, reference_id) VALUES (?, ?, 'purchase', ?, ?, ?, 'Cancelled Purchase ' || ?, 'purchase', ?)"
            ).run(item.product_id, purchase.date, stockQty, newBalance, item.rate, docNo, id);
        }

        // Reverse the supplier ledger effect; the voucher row and number stay.
        db.prepare("DELETE FROM ledger_entries WHERE reference_type = 'purchase' AND reference_id = ?").run(id);

        const cancel = documents.recordCancellation(db, {
            docType: 'purchase_voucher', docId: id, docNo, date: purchase.date,
            reasonCode, reasonText, cancelledBy: changedBy, approvedBy: approverId,
            reversalRef: `Stock/ledger reversed for purchase ${docNo}`, adjustmentStatus: 'reversed'
        });

        db.prepare("UPDATE purchases SET doc_status = 'cancelled', cancelled_at = datetime('now','localtime'), cancelled_by = ?, cancellation_id = ?, updated_at = datetime('now','localtime') WHERE id = ?")
            .run(changedBy, cancel.id, id);
        logAudit(db, 'purchases', id, 'update', purchase, { ...purchase, doc_status: 'cancelled', cancellation_id: cancel.id, reason_code: cancel.reason.code, reason_text: cancel.reason.text }, changedBy);
        logAudit(db, 'document_cancellations', cancel.id, 'create', null, { doc_type: 'purchase_voucher', doc_id: id, doc_no: docNo, reason_code: cancel.reason.code, reason_text: cancel.reason.text }, changedBy);
        return { cancelled: true, id, purchase_no: purchase.purchase_no || '', cancellation_id: cancel.id };
    });
    return trx();
}

/**
 * Old delete endpoint. Issued purchase vouchers are never physically deleted:
 * this is a controlled cancellation and therefore requires a reason.
 */
function deletePurchase(db, id, changedBy = null, reason = null) {
    const existing = db.prepare('SELECT date, accounting_date FROM purchases WHERE id = ?').get(id);
    if (existing) require('./period_locks').assertPeriodOpen(db, [existing.date, existing.accounting_date], 'Purchase cancellation');
    const opts = (reason && typeof reason === 'object') ? { ...reason, changedBy } : { reason_code: reason, changedBy };
    if (!opts.reason_code && !opts.reasonCode) {
        throw new Error('Issued purchase vouchers cannot be deleted. Use Cancel with a documented reason.');
    }
    return cancelPurchase(db, id, opts);
}

module.exports = { listPurchases, getPurchase, savePurchase, deletePurchase, cancelPurchase };
