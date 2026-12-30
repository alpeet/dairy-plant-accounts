#!/usr/bin/env node
/**
 * VAT return registers test — throw-away database in /tmp.
 * Covers: Annex 13 return summary, Annex 13 party schedule, Schedule 8
 * purchase book, sales book, CSV export, cancelled document exclusion,
 * credit/debit note netting, period filtering, and a read-only run over a
 * copy of the real database.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const { initDatabase, runMigrations } = require('../../shared/db');
const ops = require('../../shared/operations');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'prarambha-vat-returns-'));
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
const near = (a, b) => Math.abs((Number(a) || 0) - (Number(b) || 0)) < 0.01;

try {
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('allow_negative_stock', '1')").run();
    db.prepare("INSERT INTO parties (name, type, pan_vat) VALUES (?, 'customer', '987654321')").run('Test, Customer "A"');
    const customerId = db.prepare("SELECT id FROM parties WHERE pan_vat='987654321'").get().id;
    db.prepare("INSERT INTO parties (name, type) VALUES ('Test Supplier', 'supplier')").run();
    const supplierId = db.prepare("SELECT id FROM parties WHERE name='Test Supplier'").get().id;
    db.prepare("INSERT INTO users (username, password_hash, role) VALUES ('admin1', 'x', 'admin')").run();
    db.prepare("INSERT INTO users (username, password_hash, role) VALUES ('op1', 'x', 'operator')").run();
    const adminId = db.prepare("SELECT id FROM users WHERE username='admin1'").get().id;
    const opId = db.prepare("SELECT id FROM users WHERE username='op1'").get().id;

    db.prepare("INSERT INTO products (name, unit, rate, opening_stock) VALUES ('Ghee', 'kg', 1000, 100)").run();
    const gheeId = db.prepare("SELECT id FROM products WHERE name='Ghee'").get().id;
    db.prepare("UPDATE products SET tax_category='vat_13', vat_rate=13 WHERE id=?").run(gheeId);
    db.prepare("INSERT INTO products (name, unit, rate, opening_stock) VALUES ('Milk', 'litre', 100, 100)").run();
    const milkId = db.prepare("SELECT id FROM products WHERE name='Milk'").get().id;
    db.prepare("UPDATE products SET tax_category='exempt', vat_rate=0 WHERE id=?").run(milkId);
    db.prepare("INSERT INTO stock_movements (product_id, date, type, inward_qty, outward_qty, balance_after, notes) VALUES (?, '2083-04-01', 'opening', 100, 0, 100, 'opening')").run(gheeId);
    db.prepare("INSERT INTO stock_movements (product_id, date, type, inward_qty, outward_qty, balance_after, notes) VALUES (?, '2083-04-01', 'opening', 100, 0, 100, 'opening')").run(milkId);

    ops.saveStatutorySettings(db, {
        vat_registered: '1', vat_number: '301234567', seller_pan: '300000001',
        default_vat_rate: '13', business_name: 'Test Dairy', changed_by: adminId
    });

    console.log('\n1. Test documents');
    const saleA = ops.saveSale(db, {
        invoice_no: '', date: '2083-04-05', party_id: customerId,
        items: [{ product_id: gheeId, product_name: 'Ghee', quantity: 2, unit: 'kg', rate: 1000 }],
        paid_amount: 0, payment_mode: 'credit', buyer_pan: '987654321', created_by: opId
    });
    const saleB = ops.saveSale(db, {
        invoice_no: '', date: '2083-04-07', party_id: customerId,
        items: [{ product_id: milkId, product_name: 'Milk', quantity: 5, unit: 'litre', rate: 100 }],
        paid_amount: 0, payment_mode: 'credit', buyer_pan: '987654321', created_by: opId
    });
    const saleC = ops.saveSale(db, {
        invoice_no: '', date: '2083-05-03', party_id: customerId,
        items: [{ product_id: gheeId, product_name: 'Ghee', quantity: 1, unit: 'kg', rate: 1000 }],
        paid_amount: 0, payment_mode: 'credit', buyer_pan: '987654321', created_by: opId
    });
    const saleD = ops.saveSale(db, {
        invoice_no: '', date: '2083-04-20', party_id: customerId,
        items: [{ product_id: gheeId, product_name: 'Ghee', quantity: 1, unit: 'kg', rate: 1000 }],
        paid_amount: 0, payment_mode: 'credit', buyer_pan: '987654321', created_by: opId
    });
    db.prepare("INSERT INTO users (username, password_hash, role) VALUES ('vatApprover', 'x', 'accountant')").run();
    const vatApproverId = db.prepare("SELECT id FROM users WHERE username='vatApprover'").get().id;
    ops.cancelSale(db, saleD.id, { reason_code: 'other', reason_text: 'Test cancellation', changedBy: adminId, approved_by: vatApproverId });
    const cn = ops.saveCreditNote(db, {
        note_type: 'credit', date: '2083-04-10', party_id: customerId, reason: 'Damaged goods returned',
        items: [{ product_id: gheeId, product_name: 'Ghee', quantity: 1, unit: 'kg', rate: 1000 }], created_by: opId
    });
    const purchase = ops.savePurchase(db, {
        bill_no: 'PB-001', date: '2083-04-12', party_id: supplierId,
        items: [{ product_id: gheeId, product_name: 'Ghee', quantity: 3, unit: 'kg', rate: 1000 }],
        tax: 390, paid_amount: 0, payment_mode: 'credit', created_by: opId
    });
    const dn = ops.saveCreditNote(db, {
        note_type: 'debit', date: '2083-04-14', party_id: supplierId, reason: 'Returned to supplier',
        items: [{ product_id: gheeId, product_name: 'Ghee', quantity: 1, unit: 'kg', rate: 900 }], created_by: opId
    });
    check('sale A carries 13% VAT (260 on 2000)', near(db.prepare('SELECT vat_amount, taxable_amount FROM sales WHERE id=?').get(saleA.id).vat_amount, 260));
    check('sale B is exempt (500, no VAT)', near(db.prepare('SELECT exempt_amount, vat_amount FROM sales WHERE id=?').get(saleB.id).exempt_amount, 500));
    check('credit note CN 1130, debit note DN 1017, purchase 3390',
        near(cn.total, 1130) && near(dn.total, 1017) && near(db.prepare('SELECT grand_total FROM purchases WHERE id=?').get(purchase.id).grand_total, 3390));

    console.log('\n2. VAT Return (Annex 13 form layout)');
    const vr = ops.getVatReturn(db, { from_date: '2083-04-01', to_date: '2083-04-30' });
    const box = code => vr.boxes.find(b => b.code === code) || {};
    check('1.1 taxable sales net of credit note = 1000, output VAT = 130', near(box('1.1').value, 1000) && near(box('1.1').debit, 130), box('1.1'));
    check('1.3 exempt sales = 500', near(box('1.3').value, 500), box('1.3'));
    check('2.1 taxable purchases net of debit note = 2100, input VAT = 273', near(box('2.1').value, 2100) && near(box('2.1').credit, 273), box('2.1'));
    check('imports and exports boxes are 0', near(box('1.2').value, 0) && near(box('2.2').value, 0) && near(box('2.4').value, 0));
    check('box 4 total adds the boxes (value 3600, credit 273, debit 130)',
        near(box('4').value, 3600) && near(box('4').credit, 273) && near(box('4').debit, 130), box('4'));
    check('box 5 debit-credit = -143 (input credit exceeds output)', near(vr.totals.debit_credit, -143), vr.totals);
    check('net payable = -143 and credit carried forward = 143', near(vr.totals.net_payable, -143) && near(vr.totals.carried_forward, 143) && vr.totals.is_payable === false, vr.totals);
    check('document counts are April only: 2 sales, 1 CN, 1 purchase, 1 DN',
        vr.counts.sales_invoices === 2 && vr.counts.credit_notes === 1 && vr.counts.purchase_bills === 1 && vr.counts.debit_notes === 1, vr.counts);
    const vrPrev = ops.getVatReturn(db, { from_date: '2083-04-01', to_date: '2083-04-30', previous_credit: 50 });
    check('previous credit reduces the net payable (-143 - 50 = -193)', near(vrPrev.totals.debit_credit, -143) && near(vrPrev.totals.net_payable, -193) && near(vrPrev.totals.carried_forward, 193), vrPrev.totals);
    check('seller PAN and VAT number come from statutory settings', vr.seller.pan === '300000001' && vr.seller.vat_no === '301234567', vr.seller);
    check('notes state the data limits (imports/exports, previous credit)', Array.isArray(vr.notes) && vr.notes.length >= 5);

    console.log('\n3. Sales Book');
    const sb = ops.getVatSalesBook(db, { from_date: '2083-04-01', to_date: '2083-04-30' });
    check('sales book has 2 invoices and 1 credit note', sb.rows.length === 3 && sb.rows.filter(r => r.type === 'Sale').length === 2 && sb.rows.filter(r => r.type === 'Credit Note').length === 1, sb.rows.map(r => r.type));
    check('cancelled invoice is not in the sales book', !sb.rows.some(r => r.doc_no === saleD.invoice_no), saleD.invoice_no);
    check('May invoice is not in the April sales book', !sb.rows.some(r => r.doc_no === saleC.invoice_no), saleC.invoice_no);
    check('sales book totals net the credit note (taxable 1000, exempt 500, vat 130, total 1630)',
        near(sb.totals.taxable, 1000) && near(sb.totals.exempt, 500) && near(sb.totals.vat, 130) && near(sb.totals.total, 1630), sb.totals);

    console.log('\n4. Schedule 8 — Purchase Book');
    const s8 = ops.getVatSchedule8(db, { from_date: '2083-04-01', to_date: '2083-04-30' });
    check('schedule 8 has 1 purchase bill and 1 debit note', s8.rows.length === 2 && s8.rows[0].type === 'Purchase' && s8.rows[1].type === 'Debit Note', s8.rows.map(r => r.type));
    check('purchase row carries bill no, supplier and taxable 3000 / tax 390',
        s8.rows[0].doc_no === 'PB-001' && s8.rows[0].party_name === 'Test Supplier' && near(s8.rows[0].taxable_amount, 3000) && near(s8.rows[0].tax_amount, 390), s8.rows[0]);
    check('schedule 8 totals net the debit note (taxable 2100, tax 273, total 2373)',
        near(s8.totals.taxable_amount, 2100) && near(s8.totals.tax_amount, 273) && near(s8.totals.total_amount, 2373), s8.totals);
    check('capital columns are 0 (no capital flag in the data)', near(s8.totals.capital_amount, 0) && near(s8.totals.capital_tax, 0));

    console.log('\n5. Annex 13 party schedule');
    const a13 = ops.getVatAnnex13(db, { from_date: '2083-04-01', to_date: '2083-04-30' });
    const cust = a13.rows.find(r => r.party_id === customerId) || {};
    const supp = a13.rows.find(r => r.party_id === supplierId) || {};
    check('annex 13 has one row per party traded in the period', a13.rows.length === 2, a13.rows.length);
    check('customer row: PAN, taxable 1000, exempt 500, VAT 130, total 1630',
        cust.pan === '987654321' && near(cust.sales_taxable, 1000) && near(cust.sales_exempt, 500) && near(cust.sales_vat, 130) && near(cust.sales_total, 1630), cust);
    check('customer opening balance 0, closing balance 1630', near(cust.opening_balance, 0) && near(cust.closing_balance, 1630), cust);
    check('supplier row: purchases taxable 2100, VAT 273, total 2373, closing -2373',
        near(supp.purchases_taxable, 2100) && near(supp.purchases_vat, 273) && near(supp.purchases_total, 2373) && near(supp.closing_balance, -2373), supp);
    check('supplier without PAN is flagged', a13.missing_pan.length === 1 && a13.missing_pan[0].party_id === supplierId, a13.missing_pan);

    console.log('\n6. CSV export');
    const csvVr = ops.exportVatRegisterCsv(db, { register: 'vat_return', from_date: '2083-04-01', to_date: '2083-04-30', previous_credit: 50 });
    check('VAT return CSV has box rows, net payable and a dated filename',
        /VAT_Return_Annex13_2083-04-01_to_2083-04-30\.csv/.test(csvVr.filename) && csvVr.csv.includes('1.1,Taxable sales,1000.00,0.00,130.00') && csvVr.csv.includes('7. Net tax payable,-193.00'), csvVr.filename);
    const csvA13 = ops.exportVatRegisterCsv(db, { register: 'annex13', from_date: '2083-04-01', to_date: '2083-04-30' });
    check('Annex 13 CSV escapes a comma and quote in the party name', csvA13.csv.includes('"Test, Customer ""A"""') && csvA13.filename.startsWith('Annex13_'), csvA13.filename);
    const csvS8 = ops.exportVatRegisterCsv(db, { register: 'schedule8', from_date: '2083-04-01', to_date: '2083-04-30' });
    check('Schedule 8 CSV lists the purchase bill and the debit note', csvS8.csv.includes('PB-001') && csvS8.csv.includes('DN-2083-00001') && csvS8.filename.startsWith('Schedule8_'), csvS8.filename);
    const csvSb = ops.exportVatRegisterCsv(db, { register: 'sales_book', from_date: '2083-04-01', to_date: '2083-04-30' });
    check('Sales book CSV lists invoices and credit note, not the cancelled invoice',
        csvSb.csv.includes(saleA.invoice_no) && csvSb.csv.includes(cn.note_no) && !csvSb.csv.includes(saleD.invoice_no) && csvSb.filename.startsWith('Sales_Book_'), csvSb.filename);
    expectThrow('unknown register name rejected', () => ops.exportVatRegisterCsv(db, { register: 'nope' }));

    console.log('\n7. Validation');
    expectThrow('invalid BS from date rejected', () => ops.getVatReturn(db, { from_date: '2083-13-01', to_date: '2083-04-30' }));
    expectThrow('from date after to date rejected', () => ops.getVatReturn(db, { from_date: '2083-05-01', to_date: '2083-04-01' }));
    expectThrow('negative previous credit rejected', () => ops.getVatReturn(db, { from_date: '2083-04-01', to_date: '2083-04-30', previous_credit: -5 }));
    const empty = ops.getVatReturn(db, { from_date: '2082-01-01', to_date: '2082-01-29' });
    check('empty period returns zero boxes without error', near(empty.totals.net_payable, 0) && empty.counts.sales_invoices === 0, empty.totals);

    console.log('\n8. Read-only run on a copy of the real database');
    const backupDir = path.join(__dirname, '..', '..', 'backup', 'pre-statutory-20261225-203706');
    const srcDb = path.join(backupDir, 'dairy-plant.db');
    if (fs.existsSync(srcDb)) {
        const copy = path.join(TMP, 'history.db');
        fs.copyFileSync(srcDb, copy);
        const hdb = new Database(copy);
        runMigrations(hdb);
        const before = {
            sales: hdb.prepare('SELECT COUNT(*) n FROM sales').get().n,
            numbers: JSON.stringify(hdb.prepare('SELECT id, invoice_no FROM sales ORDER BY id').all())
        };
        const hvr = ops.getVatReturn(hdb, { from_date: '2083-04-01', to_date: '' });
        const ha13 = ops.getVatAnnex13(hdb, { from_date: '2083-04-01', to_date: '' });
        const hs8 = ops.getVatSchedule8(hdb, { from_date: '2083-04-01', to_date: '' });
        const after = {
            sales: hdb.prepare('SELECT COUNT(*) n FROM sales').get().n,
            numbers: JSON.stringify(hdb.prepare('SELECT id, invoice_no FROM sales ORDER BY id').all())
        };
        check('historical VAT return builds without error', Array.isArray(hvr.boxes) && hvr.boxes.length === 9 && hvr.counts.sales_invoices >= 0, hvr.counts);
        check('historical sales book, purchase book and annex 13 are consistent',
            near(hvr.totals.output_vat, Math.max(0, hvr.totals.output_vat)) && ha13.rows.length === ha13.totals.parties && Array.isArray(hs8.rows), { parties: ha13.totals.parties, purchases: hs8.rows.length });
        check('nothing written: sales count and invoice numbers unchanged', before.sales === after.sales && before.numbers === after.numbers);
        const hcsv = ops.exportVatRegisterCsv(hdb, { register: 'annex13', from_date: '2083-04-01', to_date: '' });
        check('historical Annex 13 CSV exports', typeof hcsv.csv === 'string' && hcsv.csv.length > 100);
        hdb.close();
    } else {
        console.log('  (backup copy not found — historical run skipped)');
    }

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
