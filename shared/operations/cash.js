/**
 * Prarambha Account & Stock Management — Daily Cash Collection Operations
 * =======================================================
 * Generates daily cash collection reports by aggregating
 * cash sales, cash receipts, and cash payments.
 *
 * Used by both Electron (main.js) and Web (server.js).
 */

const { logAudit } = require('./audit');
const { todayBSDate } = require('../excel-import');

/**
 * Get daily cash collection report for a given date range.
 * Aggregates: cash sales, cash receipts, cash payments, payment mode breakdown.
 *
 * @param {object} db - better-sqlite3 database instance
 * @param {object} opts - { from_date, to_date }
 * @returns {object} { days[], total_cash_in, total_cash_out, net_cash }
 */
// ============================================================
// Manual Cash Collection Records (user-entered daily summaries)
// ============================================================

/**
 * Save a manual daily payment collection record.
 * These records supplement auto-aggregated data from sales/payments.
 * Supports payment modes: cash, cheque, online/upi, bank transfer.
 * When a party_id is provided, also creates payments + ledger entries
 * so the data flows into party statements, daybook, and reports.
 */
function saveCashCollection(db, { id, date, cash_sales, cash_receipts, cash_payments, other_receipts, payment_mode, party_id, notes, ref_no } = {}, userId = null) {
    const oldRow = id ? db.prepare('SELECT * FROM cash_collections WHERE id = ?').get(id) : null;
    const periodLocks = require('./period_locks');
    periodLocks.assertPeriodOpen(db, [date, oldRow && oldRow.date], 'Cash collection');
    // Ensure the table exists with all columns
    db.exec(`
        CREATE TABLE IF NOT EXISTS cash_collections (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            date TEXT NOT NULL DEFAULT (date('now', 'localtime')),
            ref_no TEXT DEFAULT '',
            payment_mode TEXT DEFAULT 'cash',
            party_id INTEGER DEFAULT NULL,
            cash_sales REAL DEFAULT 0.0,
            cash_receipts REAL DEFAULT 0.0,
            cash_payments REAL DEFAULT 0.0,
            other_receipts REAL DEFAULT 0.0,
            notes TEXT DEFAULT '',
            created_at TEXT DEFAULT (datetime('now', 'localtime')),
            updated_at TEXT DEFAULT (datetime('now', 'localtime'))
        )
    `);
    
    // Add columns if missing (migration for existing tables)
    try { db.exec("ALTER TABLE cash_collections ADD COLUMN payment_mode TEXT DEFAULT 'cash'"); } catch (e) { /* ok */ }
    try { db.exec("ALTER TABLE cash_collections ADD COLUMN party_id INTEGER DEFAULT NULL"); } catch (e) { /* ok */ }
    try { db.exec("ALTER TABLE cash_collections ADD COLUMN ref_no TEXT DEFAULT ''"); } catch (e) { /* ok */ }

    const saveAndCreateLedger = db.transaction(() => {
        // 1. Save / update the cash_collections record
        let cashId;
        if (id) {
            db.prepare(`
                UPDATE cash_collections SET
                    date = ?, ref_no = ?, payment_mode = ?, party_id = ?, cash_sales = ?, cash_receipts = ?, 
                    cash_payments = ?, other_receipts = ?, notes = ?,
                    updated_at = datetime('now', 'localtime')
                WHERE id = ?
            `).run(date, ref_no || '', payment_mode || 'cash', party_id || null, cash_sales || 0, cash_receipts || 0, 
                   cash_payments || 0, other_receipts || 0, notes || '', id);
            cashId = id;
        } else {
            const r = db.prepare(`
                INSERT INTO cash_collections (date, ref_no, payment_mode, party_id, cash_sales, cash_receipts, cash_payments, other_receipts, notes)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            `).run(date, ref_no || '', payment_mode || 'cash', party_id || null, cash_sales || 0, cash_receipts || 0, 
                   cash_payments || 0, other_receipts || 0, notes || '');
            cashId = r.lastInsertRowid;
        }

        // 2. If a party was selected, create payment records + ledger entries
        //    so the amounts flow into party statements, daybook, and reports.
        if (party_id) {
            const amount = parseFloat(cash_sales || 0) + parseFloat(cash_receipts || 0) + parseFloat(other_receipts || 0);
            const paymentsOut = parseFloat(cash_payments || 0);

            // First get existing payment IDs for this cash record, so we can clean up properly
            const oldPaymentIds = db.prepare(
                "SELECT id FROM payments WHERE reference_type = 'cash_collection' AND reference_id = ?"
            ).all(cashId).map(p => p.id);

            // Delete old ledger entries linked to those payments, then delete the payments
            if (oldPaymentIds.length > 0) {
                const ph = oldPaymentIds.map(() => '?').join(',');
                db.prepare(`DELETE FROM ledger_entries WHERE reference_id IN (${ph}) AND (reference_type = 'payment_received' OR reference_type = 'payment_made')`)
                  .run(...oldPaymentIds);
                db.prepare(`DELETE FROM payments WHERE id IN (${ph})`).run(...oldPaymentIds);
            }

            // Create payment receipt for incoming amounts (sales + receipts + other)
            if (amount > 0) {
                const pRes = db.prepare(
                    "INSERT INTO payments (party_id, date, type, amount, mode, reference_type, reference_id, notes) VALUES (?, ?, 'receipt', ?, ?, 'cash_collection', ?, ?)"
                ).run(party_id, date, amount, payment_mode || 'cash', cashId, notes || 'Payment Collection');

                db.prepare(
                    "INSERT INTO ledger_entries (party_id, date, reference_type, reference_id, description, debit, credit, balance) VALUES (?, ?, 'payment_received', ?, ?, 0, ?, 0)"
                ).run(party_id, date, pRes.lastInsertRowid, 'Payment Collection - Received', amount);
            }

            // Create payment record for outgoing amounts
            if (paymentsOut > 0) {
                const pRes = db.prepare(
                    "INSERT INTO payments (party_id, date, type, amount, mode, reference_type, reference_id, notes) VALUES (?, ?, 'payment', ?, ?, 'cash_collection', ?, ?)"
                ).run(party_id, date, paymentsOut, payment_mode || 'cash', cashId, notes || 'Payment Collection');

                db.prepare(
                    "INSERT INTO ledger_entries (party_id, date, reference_type, reference_id, description, debit, credit, balance) VALUES (?, ?, 'payment_made', ?, ?, ?, 0, 0)"
                ).run(party_id, date, pRes.lastInsertRowid, 'Payment Collection - Paid', paymentsOut);
            }
        }

        return { id: cashId };
    });

    const result = saveAndCreateLedger();
    logAudit(db, 'cash_collections', result.id, oldRow ? 'update' : 'create', oldRow || null,
        db.prepare('SELECT * FROM cash_collections WHERE id = ?').get(result.id), userId);
    return result;
}

/**
 * Delete a manual cash collection record.
 */
function deleteCashCollection(db, id, userId = null) {
    const oldRow = db.prepare('SELECT * FROM cash_collections WHERE id = ?').get(id);
    if (oldRow) require('./period_locks').assertPeriodOpen(db, [oldRow.date], 'Cash collection delete');
    const del = db.transaction(() => {
        // Find related payment IDs to clean up ledger entries
        const paymentIds = db.prepare(
            "SELECT id FROM payments WHERE reference_type = 'cash_collection' AND reference_id = ?"
        ).all(id).map(p => p.id);

        if (paymentIds.length > 0) {
            const ph = paymentIds.map(() => '?').join(',');
            db.prepare(`DELETE FROM ledger_entries WHERE reference_id IN (${ph}) AND (reference_type = 'payment_received' OR reference_type = 'payment_made')`)
              .run(...paymentIds);
            db.prepare(`DELETE FROM payments WHERE id IN (${ph})`).run(...paymentIds);
        }

        // Delete the cash collection record itself
        db.prepare("DELETE FROM cash_collections WHERE id = ?").run(id);
    });
    del();
    if (oldRow) logAudit(db, 'cash_collections', id, 'delete', oldRow, null, userId);
    return { success: true };
}

function getDailyCashCollection(db, { from_date, to_date } = {}) {
    // An empty bound means "no filter" — the contract every register and
    // preset bar follows (see getDatePreset('all')). Treating an empty bound as
    // "today" made the All preset report a single empty day for a book with
    // months of cash history, which read as "the date filter is ignored".
    const from = from_date || '0000-00-00';
    const to = to_date || '9999-12-31';

    // Total sales for the day — this is the EXPECTED money for the day
    // (expected vs actually-received), taken from the sales records themselves.
    // It is deliberately NOT derived from cash transactions, bank deposits,
    // daybook debits or duplicated payment rows.
    const totalSales = db.prepare(`
        SELECT s.date, COUNT(*) as count,
               COALESCE(SUM(s.grand_total), 0) as total,
               COALESCE(SUM(s.paid_amount), 0) as paid,
               COALESCE(SUM(CASE WHEN LOWER(s.payment_mode) = 'cash'
                                 AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.reference_type = 'sale' AND p.reference_id = s.id)
                            THEN s.paid_amount ELSE 0 END), 0) as cash_paid
        FROM sales s
        WHERE s.date >= ? AND s.date <= ? AND COALESCE(s.doc_status, 'issued') <> 'cancelled'
        GROUP BY s.date ORDER BY s.date
    `).all(from, to);

    // Cash sales (payment_mode = 'cash')
    const cashSales = db.prepare(`
        SELECT date, COUNT(*) as count, COALESCE(SUM(grand_total), 0) as total, COALESCE(SUM(paid_amount), 0) as paid
        FROM sales
        WHERE date >= ? AND date <= ? AND payment_mode = 'cash' AND COALESCE(doc_status, 'issued') <> 'cancelled'
        GROUP BY date ORDER BY date
    `).all(from, to);

    // Cash receipts from payments table
    const cashReceipts = db.prepare(`
        SELECT date, COUNT(*) as count, COALESCE(SUM(amount), 0) as total
        FROM payments
        WHERE date >= ? AND date <= ? AND type = 'receipt' AND mode = 'cash' AND COALESCE(doc_status, 'issued') <> 'cancelled'
        GROUP BY date ORDER BY date
    `).all(from, to);

    // Cash payments made
    const cashPayments = db.prepare(`
        SELECT date, COUNT(*) as count, COALESCE(SUM(amount), 0) as total
        FROM payments
        WHERE date >= ? AND date <= ? AND type = 'payment' AND mode = 'cash' AND COALESCE(doc_status, 'issued') <> 'cancelled'
        GROUP BY date ORDER BY date
    `).all(from, to);

    // Build daily breakdown
    const dateMap = {};
    const blankDay = (date) => ({
        date,
        total_sales: 0, sales_count: 0, sales_paid: 0,
        cash_sales_count: 0, cash_sales_total: 0,
        cash_receipts_count: 0, cash_receipts_total: 0,
        cash_payments_count: 0, cash_payments_total: 0,
        other_receipts_total: 0, manual_entry: false,
        // Expected = total sales · Actual = cash received against them
        cash_received: 0, expected_amount: 0, difference: 0
    });
    const day = (d) => dateMap[d] || (dateMap[d] = blankDay(d));

    // Expected amount for the day, straight from the sales register.
    totalSales.forEach(s => {
        const d = day(s.date);
        d.total_sales = s.total;
        d.sales_count = s.count;
        d.sales_paid = s.paid;
        d.expected_amount = s.total;
        d.cash_sales_from_sales = s.cash_paid;
    });

    cashSales.forEach(s => {
        const d = day(s.date);
        d.cash_sales_count = s.count;
        d.cash_sales_total = s.total;
    });

    cashReceipts.forEach(r => {
        const d = day(r.date);
        d.cash_receipts_count = r.count;
        d.cash_receipts_total = r.total;
    });

    cashPayments.forEach(p => {
        const d = day(p.date);
        d.cash_payments_count = p.count;
        d.cash_payments_total = p.total;
    });

    // Also get sales by other modes (bank, upi, credit) for completeness
    const otherSales = db.prepare(`
        SELECT date, payment_mode, COALESCE(SUM(paid_amount), 0) as total
        FROM sales
        WHERE date >= ? AND date <= ? AND payment_mode != 'cash'
        GROUP BY date, payment_mode ORDER BY date
    `).all(from, to);

    otherSales.forEach(s => {
        day(s.date).other_receipts_total += s.total;
    });

    // Include manual cash collection entries
    let manual_entries = [];
    try {
        // Ensure table exists first (might not on fresh DB)
        db.exec(`CREATE TABLE IF NOT EXISTS cash_collections (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            date TEXT NOT NULL DEFAULT (date('now', 'localtime')),
            ref_no TEXT DEFAULT '',
            payment_mode TEXT DEFAULT 'cash',
            party_id INTEGER DEFAULT NULL,
            cash_sales REAL DEFAULT 0.0,
            cash_receipts REAL DEFAULT 0.0,
            cash_payments REAL DEFAULT 0.0,
            other_receipts REAL DEFAULT 0.0,
            notes TEXT DEFAULT '',
            created_at TEXT DEFAULT (datetime('now', 'localtime')),
            updated_at TEXT DEFAULT (datetime('now', 'localtime'))
        )`);
        // Migration: add columns if missing
        try { db.exec("ALTER TABLE cash_collections ADD COLUMN ref_no TEXT DEFAULT ''"); } catch (e) { /* ok */ }
        try { db.exec("ALTER TABLE cash_collections ADD COLUMN payment_mode TEXT DEFAULT 'cash'"); } catch (e) { /* ok */ }
        try { db.exec("ALTER TABLE cash_collections ADD COLUMN party_id INTEGER DEFAULT NULL"); } catch (e) { /* ok */ }

        manual_entries = db.prepare(`
            SELECT cc.*, p.name as party_name
            FROM cash_collections cc
            LEFT JOIN parties p ON cc.party_id = p.id
            WHERE cc.date >= ? AND cc.date <= ?
            ORDER BY cc.date
        `).all(from, to);

        manual_entries.forEach(e => {
            const d = day(e.date);
            if (!Array.isArray(d.party_names)) d.party_names = [];
            // Merge manual entries on top of auto-aggregated
            d.cash_sales_total += (e.cash_sales || 0);
            d.cash_receipts_total += (e.cash_receipts || 0);
            d.cash_payments_total += (e.cash_payments || 0);
            d.other_receipts_total += (e.other_receipts || 0);
            d.manual_entry = true;
            d.payment_mode = e.payment_mode || 'cash';
            // Collect unique party names for display in the main report table
            if (e.party_name && e.party_name.trim()) {
                if (!d.party_names.includes(e.party_name)) {
                    d.party_names.push(e.party_name);
                }
            }
        });
    } catch (err) {
        // Table might not exist yet, that's fine
    }

    const days = Object.values(dateMap).sort((a, b) => a.date.localeCompare(b.date));
    const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

    // Per-day figures. `expected_amount` is the day's total sales; `cash_received`
    // is the cash actually collected against those sales (cash receipts plus any
    // money taken in at the counter on the sale itself); the difference is the
    // money still to be received.
    days.forEach(d => {
        d.total_cash_in = r2(d.cash_sales_total + d.cash_receipts_total + d.other_receipts_total);
        d.total_cash_out = r2(d.cash_payments_total);
        d.net_cash = r2(d.total_cash_in - d.total_cash_out);
        const cashAtCounter = r2(d.cash_sales_from_sales || 0);
        d.cash_received = r2(d.cash_receipts_total + cashAtCounter);
        d.expected_amount = r2(d.total_sales || 0);
        d.difference = r2(d.expected_amount - d.cash_received);
        d.received_total = r2(d.sales_paid || 0);
        d.outstanding = r2((d.total_sales || 0) - (d.sales_paid || 0));
    });

    // Totals
    const total_cash_in = r2(days.reduce((s, d) => s + d.total_cash_in, 0));
    const total_cash_out = r2(days.reduce((s, d) => s + d.total_cash_out, 0));
    const net_cash = r2(total_cash_in - total_cash_out);
    const total_sales = r2(days.reduce((s, d) => s + (d.total_sales || 0), 0));
    const cash_received = r2(days.reduce((s, d) => s + (d.cash_received || 0), 0));

    return {
        days,
        manual_entries,
        total_cash_in,
        total_cash_out,
        net_cash,
        // Expected vs actual — Expected is TOTAL SALES, never a cash-only figure.
        total_sales,
        expected_amount: total_sales,
        cash_received,
        difference: r2(total_sales - cash_received),
        from_date: from_date || '',
        to_date: to_date || ''
    };
}

module.exports = { getDailyCashCollection, saveCashCollection, deleteCashCollection };
