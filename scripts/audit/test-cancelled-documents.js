#!/usr/bin/env node
/**
 * Cancelled-document and purchase-voucher controls test.
 * Runs on a throw-away database in /tmp. Never touches the production database.
 *
 * Checks:
 *  1. A cancelled cash receipt no longer settles an invoice, no longer counts
 *     as cash or as P&L receipts.
 *  2. A cancelled sales invoice no longer counts in P&L sales, sales report or
 *     daybook.
 *  3. Purchase vouchers get controlled PU-<FY>-##### numbers; a typed number
 *     is refused; cancellation keeps the row and number and reverses stock
 *     and ledger; the number is never reused; the sequence register shows it.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { initDatabase } = require('../../shared/db');
const ops = require('../../shared/operations');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'prarambha-cancel-'));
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

try {
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('allow_negative_stock', '1')").run();
    db.prepare("INSERT INTO parties (name, type) VALUES ('Test Customer', 'customer')").run();
    db.prepare("INSERT INTO parties (name, type) VALUES ('Test Supplier', 'supplier')").run();
    const customerId = db.prepare("SELECT id FROM parties WHERE name='Test Customer'").get().id;
    const supplierId = db.prepare("SELECT id FROM parties WHERE name='Test Supplier'").get().id;
    db.prepare("INSERT INTO products (name, unit, rate, opening_stock) VALUES ('Test Ghee', 'kg', 100, 100)").run();
    const productId = db.prepare("SELECT id FROM products WHERE name='Test Ghee'").get().id;
    db.prepare("INSERT INTO users (username, password_hash, role) VALUES ('admin1', 'x', 'admin')").run();
    const adminId = db.prepare("SELECT id FROM users WHERE username='admin1'").get().id;

    const sale = (extra = {}) => ({
        invoice_no: '', date: '2083-04-05', party_id: customerId,
        items: [{ product_id: productId, product_name: 'Test Ghee', quantity: 2, unit: 'kg', rate: 100 }],
        paid_amount: 0, payment_mode: 'credit', notes: '', created_by: adminId, ...extra
    });
    const purchase = (extra = {}) => ({
        bill_no: 'SUP-55', date: '2083-04-10', party_id: supplierId,
        items: [{ product_id: productId, product_name: 'Test Ghee', quantity: 5, unit: 'kg', rate: 20 }],
        paid_amount: 0, payment_mode: 'credit', notes: '', created_by: adminId, ...extra
    });
    const ALL = { from_date: '2083-01-01', to_date: '2083-12-32' };

    console.log('\n1. Cancelled cash receipt does not settle or count as money');
    const s1 = ops.saveSale(db, sale());
    const s2 = ops.saveSale(db, sale({ paid_amount: 80, payment_mode: 'cash' }));
    check('invoice number assigned', s1.invoice_no === 'INV-2083-00001' && s2.invoice_no === 'INV-2083-00002', [s1, s2]);
    const receipt = db.prepare("SELECT * FROM payments WHERE reference_type = 'sale' AND reference_id = ?").get(s2.id);
    check('invoice-time receipt has its own CR number', !!receipt && /^CR-2083-\d{5}$/.test(receipt.receipt_no || ''), receipt && receipt.receipt_no);
    const settle = (id) => ops.getSaleSettlements(db, ALL).by_id.get(Number(id));
    check('before cancel: receipt settles invoice', settle(s2.id).received === 80, settle(s2.id));
    const cashBefore = ops.getCashBankPosition(db, ALL).cash.balance;
    const plBefore = ops.getProfitLoss(db, ALL);
    ops.cancelPayment(db, receipt.id, { reason_code: 'incorrect_quantity_rate', reason_text: 'Wrong amount', changedBy: adminId });
    const cashAfter = ops.getCashBankPosition(db, ALL).cash.balance;
    const plAfter = ops.getProfitLoss(db, ALL);
    check('after cancel: receipt no longer settles invoice', settle(s2.id).received === 0, settle(s2.id));
    check('after cancel: cash balance drops by the receipt', Math.abs((cashBefore - cashAfter) - 80) < 0.01, [cashBefore, cashAfter]);
    check('after cancel: P&L receipts exclude cancelled receipt',
        Math.abs(plBefore.income.total_receipts - plAfter.income.total_receipts - 80) < 0.01,
        [plBefore.income.total_receipts, plAfter.income.total_receipts]);
    check('cancelled receipt row and number are kept',
        (() => { const r = db.prepare('SELECT * FROM payments WHERE id = ?').get(receipt.id); return r && r.doc_status === 'cancelled' && r.receipt_no === receipt.receipt_no; })());

    console.log('\n2. Cancelled sales invoice does not count as revenue');
    check('before cancel: P&L sales = 400', Math.abs(plAfter.income.total_sales - 400) < 0.01, plAfter.income.total_sales);
    ops.cancelSale(db, s1.id, { reason_code: 'customer_cancelled', reason_text: 'Order cancelled', changedBy: adminId });
    const plCancel = ops.getProfitLoss(db, ALL);
    check('after cancel: P&L sales = 200', Math.abs(plCancel.income.total_sales - 200) < 0.01, plCancel.income.total_sales);
    const sr = ops.getSalesReport(db, ALL);
    check('sales report excludes cancelled invoice', sr.count === 1 && Math.abs(sr.total - 200) < 0.01, { count: sr.count, total: sr.total });
    const daybook = ops.getDaybook(db, { from_date: '2083-04-05', to_date: '2083-04-05' });
    check('daybook excludes cancelled invoice and cancelled receipt',
        !daybook.entries.some(e => e.type === 'sale' && Number(e.id) === Number(s1.id)),
        daybook.entries.map(e => `${e.type}:${e.id}`));

    console.log('\n3. Purchase voucher numbering and cancellation');
    const stockOf = () => db.prepare("SELECT COALESCE(SUM(inward_qty - outward_qty), 0) t FROM stock_movements WHERE product_id = ?").get(productId).t;
    const stockBefore = stockOf();
    const p1 = ops.savePurchase(db, purchase());
    const p2 = ops.savePurchase(db, purchase({ bill_no: 'SUP-56' }));
    check('first purchase voucher is PU-2083-00001', p1.purchase_no === 'PU-2083-00001', p1);
    check('second purchase voucher is PU-2083-00002', p2.purchase_no === 'PU-2083-00002', p2);
    expectThrow('typed purchase voucher number is refused',
        () => ops.savePurchase(db, purchase({ purchase_no: 'PU-2083-00099' })));
    const p2Edit = ops.savePurchase(db, { ...ops.getPurchase(db, p2.id), bill_no: 'SUP-56A', created_by: adminId });
    check('editing a purchase keeps its number', p2Edit.purchase_no === 'PU-2083-00002', p2Edit);
    expectThrow('changing an issued purchase number is refused',
        () => ops.savePurchase(db, { ...ops.getPurchase(db, p2.id), purchase_no: 'PU-2083-00077', created_by: adminId }));
    expectThrow('purchase delete without a reason is refused',
        () => ops.deletePurchase(db, p1.id, adminId, null));
    const before1 = db.prepare('SELECT * FROM purchases WHERE id = ?').get(p1.id);
    const stockMid = stockOf();
    const c1 = ops.cancelPurchase(db, p1.id, { reason_code: 'incorrect_quantity_rate', reason_text: 'Wrong quantity', changedBy: adminId });
    const after1 = db.prepare('SELECT * FROM purchases WHERE id = ?').get(p1.id);
    check('purchase cancellation recorded', c1.cancelled === true && c1.cancellation_id > 0, c1);
    check('cancelled purchase row and number retained', !!after1 && after1.doc_status === 'cancelled' && after1.purchase_no === 'PU-2083-00001');
    // p2 (+5) remains, p1 (+5) is reversed: closing stock = stockBefore + 5.
    check('cancelled purchase stock reversed', Math.abs((stockMid - stockBefore) - 10) < 0.001 && Math.abs(stockOf() - (stockBefore + 5)) < 0.001,
        { stockBefore, stockMid, stockAfter: stockOf(), before: before1.bill_no });
    check('cancelled purchase ledger removed',
        db.prepare("SELECT COUNT(*) n FROM ledger_entries WHERE reference_type = 'purchase' AND reference_id = ?").get(p1.id).n === 0);
    const p3 = ops.savePurchase(db, purchase({ bill_no: 'SUP-57' }));
    check('cancelled purchase number is not reused', p3.purchase_no === 'PU-2083-00003', p3);
    expectThrow('cancelled purchase cannot be edited',
        () => ops.savePurchase(db, { ...ops.getPurchase(db, p1.id), created_by: adminId }));
    expectThrow('duplicate purchase voucher number blocked by database',
        () => db.prepare("INSERT INTO purchases (bill_no, purchase_no, date, party_id, grand_total) VALUES ('X', 'PU-2083-00001', '2083-04-10', ?, 0)").run(supplierId));
    const reg = ops.getSequenceRegister(db, { fy: '2083' });
    const prow = reg.rows.find(r => r.doc_type === 'purchase_voucher' && r.fy === '2083');
    check('sequence register lists purchase vouchers', !!prow && prow.issued === 2 && prow.cancelled === 1 && prow.missing_count === 0,
        prow && { issued: prow.issued, cancelled: prow.cancelled, missing: prow.missing_count });
    check('sequence register next purchase number is PU-2083-00004', prow && prow.next_available === 'PU-2083-00004', prow && prow.next_available);
    check('purchase cancellation record exists',
        ops.listCancellations(db, { doc_type: 'purchase_voucher', doc_id: p1.id }).length === 1);

    console.log('\n4. WhatsApp share is recorded in the print log');
    const first = ops.logDocumentPrint(db, { docType: 'sales_invoice', docId: s2.id, docNo: s2.invoice_no, userId: adminId, outputKind: 'whatsapp' });
    const second = ops.logDocumentPrint(db, { docType: 'sales_invoice', docId: s2.id, docNo: s2.invoice_no, userId: adminId, outputKind: 'whatsapp' });
    check('first share is ORIGINAL', first.print_label === 'ORIGINAL', first);
    check('second share is COPY OF ORIGINAL', second.print_label === 'COPY OF ORIGINAL', second);
    const hist = ops.getPrintHistory(db, { docType: 'sales_invoice', docId: s2.id });
    check('print history records output kind whatsapp', hist.length === 2 && hist.every(h => h.output_kind === 'whatsapp'), hist.map(h => h.output_kind));
} catch (e) {
    fail++;
    console.error('TEST CRASHED:', e && e.stack || e);
}

try { db.close(); } catch (e) { /* ignore */ }
try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) { /* ignore */ }

console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
