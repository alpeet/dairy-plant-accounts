#!/usr/bin/env node
/**
 * Period locks test — throw-away database in /tmp.
 * Covers: lock add/list/lift, overlap and date validation, blocking new /
 * changed / cancelled entries in a locked period across the core registers,
 * allowing entries outside the lock, and keeping lifted locks in history.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { initDatabase } = require('../../shared/db');
const ops = require('../../shared/operations');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'prarambha-period-locks-'));
const db = initDatabase(TMP, 'test.db');

let pass = 0, fail = 0;
function check(name, cond, detail) {
    if (cond) { pass++; console.log(`PASS  ${name}`); }
    else { fail++; console.log(`FAIL  ${name}${detail !== undefined ? ' :: ' + JSON.stringify(detail) : ''}`); }
}
function expectThrow(name, fn) {
    try { fn(); check(name, false, 'no error thrown'); }
    catch (e) { check(name, true); }
}
function expectThrowMatch(name, fn, re) {
    try { fn(); check(name, false, 'no error thrown'); }
    catch (e) { check(name, re.test(e.message), e.message); }
}

try {
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('allow_negative_stock', '1')").run();
    db.prepare("INSERT INTO parties (name, type, pan_vat) VALUES ('Lock Customer', 'customer', '987654321')").run();
    const customerId = db.prepare("SELECT id FROM parties WHERE name='Lock Customer'").get().id;
    db.prepare("INSERT INTO parties (name, type) VALUES ('Lock Supplier', 'supplier')").run();
    const supplierId = db.prepare("SELECT id FROM parties WHERE name='Lock Supplier'").get().id;
    db.prepare("INSERT INTO parties (name, type) VALUES ('Lock Farmer', 'farmer')").run();
    const farmerId = db.prepare("SELECT id FROM parties WHERE name='Lock Farmer'").get().id;
    db.prepare("INSERT INTO users (username, password_hash, role) VALUES ('admin1', 'x', 'admin')").run();
    const adminId = db.prepare("SELECT id FROM users WHERE username='admin1'").get().id;
    db.prepare("INSERT INTO products (name, unit, rate, opening_stock) VALUES ('Ghee', 'kg', 1000, 100)").run();
    const gheeId = db.prepare("SELECT id FROM products WHERE name='Ghee'").get().id;
    db.prepare("INSERT INTO stock_movements (product_id, date, type, inward_qty, outward_qty, balance_after, notes) VALUES (?, '2083-04-01', 'opening', 100, 0, 100, 'opening')").run(gheeId);

    console.log('\n1. Lock table and validation');
    const empty = ops.listPeriodLocks(db, {});
    check('empty lock list starts with no active locks', empty.active.length === 0 && empty.history.length === 0, empty);
    expectThrowMatch('invalid BS from date rejected', () => ops.addPeriodLock(db, { from_date: '2083-13-01', to_date: '2083-04-30', reason: 'test' }), /From date/);
    expectThrowMatch('invalid BS to date rejected', () => ops.addPeriodLock(db, { from_date: '2083-04-01', to_date: '2083-04-32', reason: 'test' }), /To date/);
    expectThrowMatch('reversed range rejected', () => ops.addPeriodLock(db, { from_date: '2083-05-01', to_date: '2083-04-01', reason: 'test' }), /on or before/);
    expectThrowMatch('short reason rejected', () => ops.addPeriodLock(db, { from_date: '2083-04-01', to_date: '2083-04-30', reason: 'x' }), /reason/);

    console.log('\n2. Documents created in April before the lock');
    const sale = ops.saveSale(db, {
        date: '2083-04-05', party_id: customerId,
        items: [{ product_id: gheeId, product_name: 'Ghee', quantity: 1, unit: 'kg', rate: 1000 }],
        paid_amount: 0, payment_mode: 'credit', created_by: adminId
    });
    const purchase = ops.savePurchase(db, {
        bill_no: 'PB-LOCK-1', date: '2083-04-12', party_id: supplierId,
        items: [{ product_id: gheeId, product_name: 'Ghee', quantity: 2, unit: 'kg', rate: 1000 }],
        paid_amount: 0, payment_mode: 'credit', created_by: adminId
    });
    const payment = ops.savePayment(db, {
        party_id: customerId, date: '2083-04-20', type: 'receipt', amount: 500, mode: 'cash', created_by: adminId
    });
    const note = ops.saveCreditNote(db, {
        note_type: 'credit', date: '2083-04-18', party_id: customerId, reason: 'Damaged goods',
        items: [{ product_id: gheeId, product_name: 'Ghee', quantity: 1, unit: 'kg', rate: 500 }], created_by: adminId
    });
    check('sale, purchase, payment and credit note created before lock', !!(sale.id && purchase.id && payment.id && note.id));

    console.log('\n3. Add lock for 2083-04-01 to 2083-04-30');
    const lock = ops.addPeriodLock(db, { from_date: '2083-04-01', to_date: '2083-04-30', reason: 'April VAT return filed', locked_by: adminId });
    check('lock created with id and active status', lock.id > 0 && lock.active === true && lock.reason === 'April VAT return filed', lock);
    const listed = ops.listPeriodLocks(db, {});
    check('lock appears in active list with the admin name', listed.active.length === 1 && listed.active[0].locked_by_name === 'admin1' && listed.history.length === 0, listed);
    expectThrowMatch('overlapping lock rejected', () => ops.addPeriodLock(db, { from_date: '2083-04-15', to_date: '2083-05-15', reason: 'Overlap' }), /overlaps/);
    check('status lookup reports inside date as locked', ops.getPeriodLockStatus(db, '2083-04-15').locked === true);
    check('status lookup reports outside date as open', ops.getPeriodLockStatus(db, '2083-05-01').locked === false);

    console.log('\n4. New entries blocked inside the locked period');
    expectThrowMatch('new sale inside lock rejected', () => ops.saveSale(db, {
        date: '2083-04-10', party_id: customerId,
        items: [{ product_id: gheeId, product_name: 'Ghee', quantity: 1, unit: 'kg', rate: 1000 }],
        paid_amount: 0, payment_mode: 'credit', created_by: adminId
    }), /locked/);
    expectThrowMatch('new purchase inside lock rejected', () => ops.savePurchase(db, {
        bill_no: 'PB-LOCK-2', date: '2083-04-11', party_id: supplierId,
        items: [{ product_id: gheeId, product_name: 'Ghee', quantity: 1, unit: 'kg', rate: 1000 }],
        paid_amount: 0, payment_mode: 'credit', created_by: adminId
    }), /locked/);
    expectThrowMatch('new payment inside lock rejected', () => ops.savePayment(db, {
        party_id: customerId, date: '2083-04-21', type: 'receipt', amount: 100, mode: 'cash', created_by: adminId
    }), /locked/);
    expectThrowMatch('new credit note inside lock rejected', () => ops.saveCreditNote(db, {
        note_type: 'credit', date: '2083-04-22', party_id: customerId, reason: 'Test return',
        items: [{ product_id: gheeId, product_name: 'Ghee', quantity: 1, unit: 'kg', rate: 100 }], created_by: adminId
    }), /locked/);
    expectThrowMatch('new milk collection inside lock rejected', () => ops.saveMilkCollection(db, {
        date: '2083-04-09', party_id: farmerId, milk_type: 'cow', quantity_liters: 10, rate: 50, created_by: adminId
    }), /locked/);
    expectThrowMatch('new expense inside lock rejected', () => ops.saveOtherExpense(db, {
        date: '2083-04-09', category: 'expense', expense_head: 'Rent', amount: 1000, created_by: adminId
    }), /locked/);
    expectThrowMatch('new petty cash inside lock rejected', () => ops.savePettyCash(db, {
        voucher_no: 'PC-LOCK', date: '2083-04-09', expense_head: 'Fuel', amount: 100, created_by: adminId
    }), /locked/);
    expectThrowMatch('stock adjustment inside lock rejected', () => ops.adjustStock(db, {
        product_id: gheeId, date: '2083-04-09', quantity: -1, rate: 1000, notes: 'test'
    }, adminId), /locked/);

    console.log('\n5. Changes, cancellations and deletes blocked inside the locked period');
    expectThrowMatch('editing a sale inside lock rejected', () => ops.saveSale(db, {
        id: sale.id, date: '2083-04-05', party_id: customerId, correction_reason: 'Fix rate',
        items: [{ product_id: gheeId, product_name: 'Ghee', quantity: 1, unit: 'kg', rate: 900 }],
        paid_amount: 0, payment_mode: 'credit', created_by: adminId
    }), /locked/);
    expectThrowMatch('moving an outside sale into the lock rejected', () => {
        const outside = ops.saveSale(db, {
            date: '2083-05-05', party_id: customerId,
            items: [{ product_id: gheeId, product_name: 'Ghee', quantity: 1, unit: 'kg', rate: 1000 }],
            paid_amount: 0, payment_mode: 'credit', created_by: adminId
        });
        ops.saveSale(db, {
            id: outside.id, date: '2083-04-06', party_id: customerId, correction_reason: 'Move date',
            items: [{ product_id: gheeId, product_name: 'Ghee', quantity: 1, unit: 'kg', rate: 1000 }],
            paid_amount: 0, payment_mode: 'credit', created_by: adminId
        });
    }, /locked/);
    expectThrowMatch('cancelling a sale inside lock rejected', () => ops.cancelSale(db, sale.id, {
        reason_code: 'other', reason_text: 'Test cancel', changedBy: adminId
    }), /locked/);
    expectThrowMatch('deleting a purchase inside lock rejected', () => ops.deletePurchase(db, purchase.id, adminId), /locked/);
    expectThrowMatch('cancelling a payment inside lock rejected', () => ops.deletePayment(db, payment.id, {
        reason_code: 'other', reason_text: 'Test cancel', changedBy: adminId
    }), /locked/);
    expectThrowMatch('cancelling a credit note inside lock rejected', () => ops.cancelCreditNote(db, note.id, {
        reason_code: 'other', reason_text: 'Test cancel', changedBy: adminId
    }), /locked/);

    console.log('\n6. Outside the lock still works');
    const maySale = ops.saveSale(db, {
        date: '2083-05-05', party_id: customerId,
        items: [{ product_id: gheeId, product_name: 'Ghee', quantity: 1, unit: 'kg', rate: 1000 }],
        paid_amount: 0, payment_mode: 'credit', created_by: adminId
    });
    check('sale in an unlocked month succeeds', !!maySale.id);
    const saleRow = db.prepare('SELECT date FROM sales WHERE id = ?').get(sale.id);
    check('locked sale row is unchanged', saleRow && saleRow.date === '2083-04-05', saleRow);

    console.log('\n7. Lift the lock');
    expectThrowMatch('lifting with short reason rejected', () => ops.liftPeriodLock(db, lock.id, { reason: 'x', lifted_by: adminId }), /reason/);
    const lifted = ops.liftPeriodLock(db, lock.id, { reason: 'Correction approved by owner', lifted_by: adminId });
    check('lock marked lifted with lift fields', lifted.active === false && !!lifted.lifted_at && lifted.lift_reason === 'Correction approved by owner', lifted);
    const afterLift = ops.listPeriodLocks(db, {});
    check('lock moved from active to history', afterLift.active.length === 0 && afterLift.history.length === 1 && afterLift.history[0].lifted_by_name === 'admin1', afterLift);
    expectThrowMatch('lifting an already lifted lock rejected', () => ops.liftPeriodLock(db, lock.id, { reason: 'Again', lifted_by: adminId }), /already lifted/);
    const aprilSale = ops.saveSale(db, {
        date: '2083-04-10', party_id: customerId,
        items: [{ product_id: gheeId, product_name: 'Ghee', quantity: 1, unit: 'kg', rate: 1000 }],
        paid_amount: 0, payment_mode: 'credit', created_by: adminId
    });
    check('new entry in April succeeds after the lock is lifted', !!aprilSale.id);
    db.prepare("INSERT INTO users (username, password_hash, role) VALUES ('lockApprover', 'x', 'accountant')").run();
    const lockApproverId = db.prepare("SELECT id FROM users WHERE username='lockApprover'").get().id;
    const cancelled = ops.cancelSale(db, sale.id, {
        reason_code: 'other', reason_text: 'Now allowed', changedBy: adminId, approved_by: lockApproverId
    });
    check('cancelling the April sale succeeds after lift', cancelled && cancelled.cancelled === true);

    console.log('\n8. Another lock range (May) blocks only May');
    const mayLock = ops.addPeriodLock(db, { from_date: '2083-05-01', to_date: '2083-05-31', reason: 'May closed', locked_by: adminId });
    check('non-overlapping May lock accepted after April lock was lifted', mayLock.id > 0 && mayLock.active === true);
    expectThrowMatch('May entry blocked', () => ops.saveSale(db, {
        date: '2083-05-06', party_id: customerId,
        items: [{ product_id: gheeId, product_name: 'Ghee', quantity: 1, unit: 'kg', rate: 1000 }],
        paid_amount: 0, payment_mode: 'credit', created_by: adminId
    }), /locked/);
    const juneSale = ops.saveSale(db, {
        date: '2083-06-06', party_id: customerId,
        items: [{ product_id: gheeId, product_name: 'Ghee', quantity: 1, unit: 'kg', rate: 1000 }],
        paid_amount: 0, payment_mode: 'credit', created_by: adminId
    });
    check('June entry still allowed while May is locked', !!juneSale.id);

    console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
    db.close();
    fs.rmSync(TMP, { recursive: true, force: true });
    process.exit(fail ? 1 : 0);
} catch (e) {
    console.error('TEST ABORTED:', e.stack || e.message);
    try { db.close(); } catch (_) { }
    try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) { }
    process.exit(1);
}
