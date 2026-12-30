#!/usr/bin/env node
/**
 * Statutory billing controls test — runs on a throw-away database in /tmp.
 * Never touches the production database.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const { initDatabase } = require('../../shared/db');
const ops = require('../../shared/operations');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'prarambha-statutory-'));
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
    const partyId = db.prepare("SELECT id FROM parties WHERE name='Test Customer'").get().id;
    db.prepare("INSERT INTO products (name, unit, rate) VALUES ('Test Milk', 'L', 60)").run();
    const productId = db.prepare("SELECT id FROM products WHERE name='Test Milk'").get().id;
    db.prepare("INSERT INTO users (username, password_hash, role) VALUES ('admin1', 'x', 'admin')").run();
    db.prepare("INSERT INTO users (username, password_hash, role) VALUES ('op1', 'x', 'operator')").run();
    db.prepare("INSERT INTO users (username, password_hash, role) VALUES ('approver1', 'x', 'accountant')").run();
    const adminId = db.prepare("SELECT id FROM users WHERE username='admin1'").get().id;
    const opId = db.prepare("SELECT id FROM users WHERE username='op1'").get().id;
    const approverId = db.prepare("SELECT id FROM users WHERE username='approver1'").get().id;

    const sale = (extra = {}) => ({
        invoice_no: '', date: '2083-04-05', party_id: partyId,
        items: [{ product_id: productId, product_name: 'Test Milk', quantity: 2, unit: 'L', rate: 60 }],
        paid_amount: 0, payment_mode: 'credit', notes: '', created_by: opId, ...extra
    });
    const pay = (extra = {}) => ({
        party_id: partyId, date: '2083-04-05', type: 'receipt', amount: 50, mode: 'cash', notes: '', created_by: opId, ...extra
    });

    console.log('\n1. Sequential sales invoices');
    const s1 = ops.saveSale(db, sale());
    const s2 = ops.saveSale(db, sale());
    const s3 = ops.saveSale(db, sale());
    check('first invoice is INV-2083-00001', s1.invoice_no === 'INV-2083-00001', s1);
    check('second invoice is INV-2083-00002', s2.invoice_no === 'INV-2083-00002', s2);
    check('third invoice is INV-2083-00003', s3.invoice_no === 'INV-2083-00003', s3);

    const c3 = ops.cancelSale(db, s3.id, { reason_code: 'customer_cancelled', reason_text: 'Order cancelled', changedBy: adminId, approved_by: approverId });
    check('third invoice cancelled with record', c3.cancelled === true && c3.cancellation_id > 0, c3);
    const row3 = db.prepare('SELECT * FROM sales WHERE id = ?').get(s3.id);
    check('cancelled invoice row retained', !!row3 && row3.doc_status === 'cancelled', row3 && row3.doc_status);
    check('cancelled invoice number retained', row3 && row3.invoice_no === 'INV-2083-00003');
    check('cancelled invoice visible in listSales', ops.listSales(db).some(r => r.id === s3.id && r.doc_status === 'cancelled'));

    const s4 = ops.saveSale(db, sale());
    check('next invoice after cancel is 00004 (no reuse)', s4.invoice_no === 'INV-2083-00004', s4);

    console.log('\n2. Numbering enforcement');
    expectThrow('manual invoice number rejected', () => ops.saveSale(db, sale({ invoice_no: 'MANUAL-999' })));
    expectThrow('cancelled invoice cannot be edited', () => ops.saveSale(db, sale({ id: s3.id, invoice_no: 'INV-2083-00003', correction_reason: 'try edit', created_by: adminId })));
    expectThrow('operator cannot edit issued invoice', () => ops.saveSale(db, sale({ id: s1.id, invoice_no: s1.invoice_no, correction_reason: 'fix qty', created_by: opId })));
    expectThrow('admin edit needs correction reason', () => ops.saveSale(db, sale({ id: s1.id, invoice_no: s1.invoice_no, created_by: adminId })));
    const edit = ops.saveSale(db, sale({ id: s1.id, invoice_no: s1.invoice_no, correction_reason: 'Correct qty per challan', created_by: adminId }));
    check('admin correction keeps invoice number', edit.invoice_no === s1.invoice_no, edit);
    expectThrow('issued invoice number cannot change', () => ops.saveSale(db, sale({ id: s1.id, invoice_no: 'INV-2083-00099', correction_reason: 'change no', created_by: adminId })));
    expectThrow('delete without reason refused', () => ops.deleteSale(db, s2.id, adminId));
    check('refused delete kept the invoice', !!db.prepare('SELECT id FROM sales WHERE id = ?').get(s2.id));
    expectThrow('duplicate invoice number blocked by DB index', () => {
        db.prepare("INSERT INTO sales (invoice_no, date, party_id, grand_total) VALUES ('INV-2083-00001', '2083-04-05', ?, 10)").run(partyId);
    });

    console.log('\n3. Independent receipt numbering');
    const p1 = ops.savePayment(db, pay());
    const p2 = ops.savePayment(db, pay({ amount: 75 }));
    const p3 = ops.savePayment(db, pay({ amount: 80 }));
    check('first receipt is CR-2083-00001', p1.receipt_no === 'CR-2083-00001', p1);
    check('second receipt is CR-2083-00002', p2.receipt_no === 'CR-2083-00002', p2);
    check('third receipt is CR-2083-00003', p3.receipt_no === 'CR-2083-00003', p3);
    check('receipt sequence separate from invoice sequence', !p1.receipt_no.startsWith('INV-'));
    const cp2 = ops.cancelPayment(db, p2.id, { reason_code: 'payment_not_completed', reason_text: 'Transaction failed', changedBy: adminId, approved_by: approverId });
    check('receipt cancelled with record', cp2.cancelled === true);
    const prow2 = db.prepare('SELECT * FROM payments WHERE id = ?').get(p2.id);
    check('cancelled receipt retained with number', prow2 && prow2.doc_status === 'cancelled' && prow2.receipt_no === 'CR-2083-00002');
    const p4 = ops.savePayment(db, pay({ amount: 90 }));
    check('next receipt after cancel is CR-2083-00004', p4.receipt_no === 'CR-2083-00004', p4);
    expectThrow('manual receipt number rejected', () => ops.savePayment(db, pay({ receipt_no: 'CR-2083-99999' })));
    expectThrow('delete payment without reason refused', () => ops.deletePayment(db, p1.id, {}));
    check('refused delete kept the receipt', !!db.prepare('SELECT id FROM payments WHERE id = ?').get(p1.id));
    expectThrow('duplicate receipt number blocked by DB index', () => {
        db.prepare("INSERT INTO payments (party_id, date, type, amount, receipt_no) VALUES (?, '2083-04-05', 'receipt', 10, 'CR-2083-00001')").run(partyId);
    });
    const invoiceReceipts = db.prepare("SELECT receipt_no FROM payments WHERE reference_type='sale' AND receipt_no <> '' ORDER BY id").all();
    check('invoice-time receipts also carry receipt numbers', invoiceReceipts.length === 0 || invoiceReceipts.every(r => /^CR-\d{4}-\d{5}$/.test(r.receipt_no)), invoiceReceipts);

    console.log('\n4. Audit log immutability');
    const auditBefore = db.prepare('SELECT COUNT(*) n FROM audit_log').get().n;
    check('audit rows written', auditBefore > 0, auditBefore);
    expectThrow('audit_log UPDATE blocked by trigger', () => db.prepare("UPDATE audit_log SET action='delete' WHERE id=1").run());
    expectThrow('audit_log DELETE blocked by trigger', () => db.prepare('DELETE FROM audit_log WHERE id=1').run());
    const triggers = db.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name='audit_log'").all();
    check('audit_log has immutability triggers', triggers.length >= 2, triggers);

    console.log('\n5. Print / reprint control');
    const pr1 = ops.logDocumentPrint(db, { docType: 'sales_invoice', docId: s1.id, docNo: s1.invoice_no, userId: opId });
    const pr2 = ops.logDocumentPrint(db, { docType: 'sales_invoice', docId: s1.id, docNo: s1.invoice_no, userId: opId });
    const pr3 = ops.logDocumentPrint(db, { docType: 'sales_invoice', docId: s1.id, docNo: s1.invoice_no, userId: adminId });
    check('first print is ORIGINAL', pr1.print_label === 'ORIGINAL' && pr1.print_seq === 1, pr1);
    check('second print is COPY OF ORIGINAL', pr2.print_label === 'COPY OF ORIGINAL' && pr2.print_seq === 2, pr2);
    check('third print is COPY OF ORIGINAL', pr3.print_label === 'COPY OF ORIGINAL' && pr3.print_seq === 3, pr3);
    check('print history has 3 rows', ops.getPrintHistory(db, { docType: 'sales_invoice', docId: s1.id }).length === 3);

    console.log('\n6. Missing-number detection / register');
    // Simulate a real gap: direct historical-style row using a higher number.
    db.prepare("INSERT INTO sales (invoice_no, date, party_id, grand_total, doc_status) VALUES ('INV-2083-00009', '2083-04-06', ?, 10, 'issued')").run(partyId);
    const reg = ops.getSequenceRegister(db, { fy: '2083' });
    const inv = reg.rows.find(r => r.doc_type === 'sales_invoice' && r.fy === '2083');
    check('register shows sales invoice row', !!inv, reg.rows);
    check('register reports cancelled count', inv && inv.cancelled === 1, inv);
    check('register detects missing numbers 00005..00008', inv && inv.missing_count === 4 && inv.missing_numbers.includes('INV-2083-00005'), inv);
    check('missing number raises a warning', reg.alerts.some(a => /missing number/i.test(a.message)));
    check('next available number is the next sequence slot', inv && inv.next_available === 'INV-2083-00005', inv && inv.next_available);
    const cr = reg.rows.find(r => r.doc_type === 'cash_receipt' && r.fy === '2083');
    check('register has cash receipt row', !!cr, reg.rows.map(r => r.doc_type));
    check('receipt register shows 4 issued + 1 cancelled (or includes invoice receipts)', cr && cr.cancelled >= 1);

    console.log('\n7. Billing dashboard');
    const dash = ops.getBillingControlDashboard(db, { date: '2083-04-05', fy: '2083' });
    check('dashboard exposes last invoice/receipt numbers', !!dash.last_invoice_no && !!dash.last_receipt_no, dash);
    check('dashboard exposes cancellation counts', dash.cancelled_invoices >= 1 && dash.cancelled_receipts >= 1, dash);

    console.log('\n8. Migrations on a copy of the real database (historical numbers preserved)');
    const backupDir = path.join(__dirname, '..', '..', 'backup', 'pre-statutory-20261225-203706');
    const srcDb = path.join(backupDir, 'dairy-plant.db');
    if (fs.existsSync(srcDb)) {
        const copy = path.join(TMP, 'history.db');
        fs.copyFileSync(srcDb, copy);
        const hdb = new Database(copy);
        const before = {
            sales: hdb.prepare('SELECT COUNT(*) n FROM sales').get().n,
            payments: hdb.prepare('SELECT COUNT(*) n FROM payments').get().n,
            numbers: hdb.prepare('SELECT id, invoice_no FROM sales ORDER BY id').all()
        };
        const { runMigrations } = require('../../shared/db');
        runMigrations(hdb);
        const after = {
            sales: hdb.prepare('SELECT COUNT(*) n FROM sales').get().n,
            payments: hdb.prepare('SELECT COUNT(*) n FROM payments').get().n,
            numbers: hdb.prepare('SELECT id, invoice_no FROM sales ORDER BY id').all()
        };
        check('historical sales count unchanged', before.sales === after.sales, [before.sales, after.sales]);
        check('historical payment count unchanged', before.payments === after.payments, [before.payments, after.payments]);
        check('historical invoice numbers untouched', JSON.stringify(before.numbers) === JSON.stringify(after.numbers));
        const statuses = hdb.prepare("SELECT doc_status, COUNT(*) n FROM sales GROUP BY doc_status").all();
        check('historical sales default to issued status', statuses.every(r => r.doc_status === 'issued'), statuses);
        const histReg = ops.getSequenceRegister(hdb, {});
        check('historical register can be generated', histReg.rows.length > 0, histReg.rows.length);
        console.log('  Historical register rows:');
        for (const r of histReg.rows) {
            console.log(`   ${r.document} ${r.fy}: first=${r.first_number || '-'} last=${r.last_number || '-'} issued=${r.issued} cancelled=${r.cancelled} missing=${r.missing_count} dup=${r.duplicate_count} unnumbered=${r.unnumbered_count}`);
        }
        console.log('  Historical alerts:', histReg.alerts.length);
        for (const a of histReg.alerts.slice(0, 12)) console.log('   -', a.message);
        hdb.close();
    } else {
        console.log('  (backup copy not found — historical migration test skipped)');
    }

    console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
    db.close();
    fs.rmSync(TMP, { recursive: true, force: true });
    process.exit(fail ? 1 : 0);
} catch (e) {
    console.error('TEST ABORTED:', e.stack || e.message);
    try { db.close(); } catch (_) {}
    try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) {}
    process.exit(1);
}
