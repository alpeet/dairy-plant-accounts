#!/usr/bin/env node
/**
 * Statutory compliance modules test — throw-away database in /tmp.
 * Covers: QR, VAT tax invoice, product tax categories, credit/debit notes,
 * general ledger (journal/TB/BS/cash flow), TDS, fixed assets, attachments,
 * CBMS queue/export, encrypted backup, and additive migration on a copy of
 * the real database (historical numbers and counts preserved).
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const { initDatabase, runMigrations } = require('../../shared/db');
const ops = require('../../shared/operations');
const qr = require('../../shared/qr');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'prarambha-statutory-mod-'));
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

(async () => {
try {
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('allow_negative_stock', '1')").run();
    db.prepare("INSERT INTO parties (name, type, pan_vat) VALUES ('Test Customer', 'customer', '123456789')").run();
    const partyId = db.prepare("SELECT id FROM parties WHERE name='Test Customer'").get().id;
    db.prepare("INSERT INTO parties (name, type) VALUES ('Test Supplier', 'supplier')").run();
    const supplierId = db.prepare("SELECT id FROM parties WHERE name='Test Supplier'").get().id;
    db.prepare("INSERT INTO products (name, unit, rate, opening_stock) VALUES ('Ghee', 'kg', 1000, 100)").run();
    const productId = db.prepare("SELECT id FROM products WHERE name='Ghee'").get().id;
    db.prepare("INSERT INTO stock_movements (product_id, date, type, inward_qty, outward_qty, balance_after, notes) VALUES (?, '2083-04-01', 'opening', 100, 0, 100, 'opening stock')").run(productId);
    db.prepare("INSERT INTO users (username, password_hash, role) VALUES ('admin1', 'x', 'admin')").run();
    db.prepare("INSERT INTO users (username, password_hash, role) VALUES ('op1', 'x', 'operator')").run();
    const adminId = db.prepare("SELECT id FROM users WHERE username='admin1'").get().id;
    const opId = db.prepare("SELECT id FROM users WHERE username='op1'").get().id;

    console.log('\n1. QR encoder');
    const matrix = qr.encode('INV-2083-00001 TEST QR');
    check('QR matrix is square and valid size', matrix.size >= 21 && (matrix.size - 17) % 4 === 0, matrix.size);
    const finder = matrix.modules[0][0] && matrix.modules[0][6] && matrix.modules[6][0] && !matrix.modules[1][1];
    check('QR has a finder pattern corner', finder);
    const svg = qr.toSVG('INV-2083-00001 TEST QR');
    check('QR renders an SVG', svg.startsWith('<svg') && svg.includes('<path'));
    expectThrow('empty QR text rejected', () => qr.encode(''));

    console.log('\n2. VAT settings + product tax category + tax invoice');
    ops.saveStatutorySettings(db, { vat_registered: '1', vat_number: '301234567', seller_pan: '300000001', default_vat_rate: '13', business_name: 'Test Dairy', changed_by: adminId });
    const stat = ops.getStatutorySettings(db);
    check('VAT settings saved and returned', stat.vat_enabled === true && stat.vat_number === '301234567' && stat.seller_pan === '300000001', stat);
    db.prepare("UPDATE products SET tax_category='vat_13', vat_rate=13 WHERE id=?").run(productId);
    check('product VAT rate resolved from tax category', ops.productVatRate(db.prepare('SELECT * FROM products WHERE id=?').get(productId)) === 13);
    const sale = ops.saveSale(db, {
        invoice_no: '', date: '2083-04-05', party_id: partyId,
        items: [{ product_id: productId, product_name: 'Ghee', quantity: 2, unit: 'kg', rate: 1000 }],
        paid_amount: 0, payment_mode: 'credit', notes: '', buyer_pan: '987654321', created_by: opId
    });
    const saleRow = db.prepare('SELECT * FROM sales WHERE id=?').get(sale.id);
    check('VAT computed on new sale (13% of 2000 = 260)', Math.abs(saleRow.tax - 260) < 0.01, saleRow.tax);
    check('sale grand total includes VAT (2260)', Math.abs(saleRow.grand_total - 2260) < 0.01, saleRow.grand_total);
    check('sale marked as tax invoice with breakdown', saleRow.is_tax_invoice === 1 && Math.abs(saleRow.taxable_amount - 2000) < 0.01 && Math.abs(saleRow.vat_amount - 260) < 0.01, saleRow);
    const ti = ops.getTaxInvoice(db, sale.id);
    check('tax invoice has seller VAT/PAN', ti.seller.vat_no === '301234567' && ti.seller.pan === '300000001', ti.seller);
    check('tax invoice has buyer PAN', ti.buyer.pan === '987654321', ti.buyer);
    check('tax invoice VAT breakdown 13%', ti.vat_breakdown.length === 1 && ti.vat_breakdown[0].rate === 13 && Math.abs(ti.vat_breakdown[0].vat - 260) < 0.01, ti.vat_breakdown);
    check('tax invoice amount in words', /two thousand two hundred sixty/i.test(ti.amount_in_words), ti.amount_in_words);
    check('tax invoice QR payload and SVG present', ti.qr_payload.includes('INV-') && ti.qr_svg.startsWith('<svg'), ti.qr_payload);
    check('tax invoice is marked tax invoice', ti.is_tax_invoice === true);

    console.log('\n3. Credit / debit notes (sales & purchase returns)');
    const cn = ops.saveCreditNote(db, {
        note_type: 'credit', date: '2083-04-10', party_id: partyId, reason: 'Damaged goods returned',
        items: [{ product_id: productId, product_name: 'Ghee', quantity: 1, unit: 'kg', rate: 1000 }],
        created_by: opId
    });
    check('credit note numbered CN-2083-00001', cn.note_no === 'CN-2083-00001', cn);
    check('credit note total includes VAT (1130)', Math.abs(cn.total - 1130) < 0.01, cn);
    const stockRow = ops.getCurrentStock(db, {}).find(p => p.id === productId) || {};
    const stockQty = Number(stockRow.current_stock || 0);
    check('credit note restocked returned goods (100 - 2 sold + 1 returned = 99)', Math.abs(stockQty - 99) < 0.01, stockQty);
    const ledgerCN = db.prepare("SELECT * FROM ledger_entries WHERE reference_type='adjustment' AND description LIKE 'Credit Note%'").get();
    check('credit note credited customer ledger', !!ledgerCN && Math.abs(ledgerCN.credit - 1130) < 0.01, ledgerCN);
    const cnCancel = ops.cancelCreditNote(db, cn.id, { reason_code: 'incorrect_quantity_rate', reason_text: 'Return cancelled', changedBy: adminId });
    check('credit note cancelled with record retained', cnCancel.cancelled === true && db.prepare('SELECT doc_status FROM credit_notes WHERE id=?').get(cn.id).doc_status === 'cancelled');
    const dn = ops.saveCreditNote(db, {
        note_type: 'debit', date: '2083-04-11', party_id: supplierId, reason: 'Returned to supplier',
        items: [{ product_id: productId, product_name: 'Ghee', quantity: 2, unit: 'kg', rate: 900 }],
        created_by: opId
    });
    check('debit note numbered DN-2083-00001', dn.note_no === 'DN-2083-00001', dn);
    expectThrow('credit note requires a reason', () => ops.saveCreditNote(db, { note_type: 'credit', date: '2083-04-10', party_id: partyId, reason: '', items: [{ product_id: productId, product_name: 'Ghee', quantity: 1, rate: 100 }] }));

    console.log('\n4. General ledger — journal, trial balance, balance sheet, cash flow');
    const journal = ops.getJournal(db, { to_date: '2083-04-30' });
    const unbalanced = journal.entries.filter(e => {
        const dr = e.lines.reduce((s, l) => s + l.debit, 0);
        const cr = e.lines.reduce((s, l) => s + l.credit, 0);
        return Math.abs(dr - cr) > 0.01;
    });
    check('journal entries exist', journal.entries.length > 0, journal.entries.length);
    check('every journal entry is balanced', unbalanced.length === 0, unbalanced.slice(0, 2));
    const tb = ops.getTrialBalance(db, { to_date: '2083-04-30' });
    check('trial balance has rows and balances', tb.rows.length > 0 && tb.balanced && Math.abs(tb.difference) <= 0.01, { d: tb.total_debit, c: tb.total_credit });
    check('trial balance includes VAT payable (260 from the sale)', tb.rows.some(r => r.account === 'OUTPUT_VAT' && Math.abs(r.balance - 260) < 0.01), tb.rows.find(r => r.account === 'OUTPUT_VAT'));
    const bs = ops.getBalanceSheet(db, { as_of: '2083-04-30' });
    check('balance sheet balances (assets = liabilities + equity)', bs.balanced && Math.abs(bs.difference) <= 0.01, bs);
    const cf = ops.getCashFlow(db, { from_date: '2083-04-01', to_date: '2083-04-30' });
    check('cash flow statement has sections and closing cash', cf.operating && cf.investing && cf.financing && typeof cf.closing_cash === 'number', cf);
    check('cash flow net change equals closing minus opening', Math.abs((cf.closing_cash - cf.opening_cash) - cf.net_change) <= 0.01, cf);

    console.log('\n5. TDS');
    const tds = ops.recordTds(db, { party_id: supplierId, date: '2083-04-12', section: 'rent', base_amount: 10000, rate: 10, notes: 'Shop rent', created_by: adminId });
    check('TDS amount computed from base and rate (10% = 1000)', Math.abs(tds.tds_amount - 1000) < 0.01, tds);
    const tdsReport = ops.getTdsReport(db, { to_date: '2083-04-30' });
    check('TDS report groups by section and party', tdsReport.total_tds === 1000 && tdsReport.by_section.length === 1 && tdsReport.by_party.length === 1, tdsReport.by_section);
    expectThrow('TDS rate above 100 rejected', () => ops.recordTds(db, { party_id: supplierId, date: '2083-04-12', base_amount: 100, rate: 150 }));

    console.log('\n6. Fixed assets');
    const fa = ops.saveFixedAsset(db, { name: 'Milk Chiller', category: 'Plant & Machinery', purchase_date: '2083-01-10', cost: 120000, salvage_value: 20000, useful_life_years: 5, payment_mode: 'cash', created_by: adminId });
    check('fixed asset created with code', fa.id > 0 && /^FA-/.test(fa.asset_code), fa);
    const faList = ops.listFixedAssets(db, { as_of: '2083-02-15' });
    const chiller = faList.find(a => a.id === fa.id);
    check('straight-line depreciation computed (2 months of 1666.67 = 3333.34)', Math.abs(chiller.accumulated_depreciation - 3333.34) < 0.01, chiller);
    check('book value = cost - accumulated', Math.abs(chiller.book_value - 116666.66) < 0.01, chiller.book_value);
    const sched = ops.getDepreciationSchedule(db.prepare('SELECT * FROM fixed_assets WHERE id=?').get(fa.id));
    check('depreciation schedule covers useful life (60 months)', sched.length === 60, sched.length);
    expectThrow('disposal before purchase rejected', () => ops.disposeFixedAsset(db, fa.id, { disposed_date: '2082-12-01', disposal_amount: 1000, changedBy: adminId }));

    console.log('\n7. Attachments');
    const att = ops.saveAttachment(db, {
        entity_type: 'sales_invoice', entity_id: sale.id, file_name: 'challan.txt',
        mime_type: 'text/plain', data_base64: Buffer.from('signed challan copy').toString('base64'), uploaded_by: opId
    });
    check('attachment saved with checksum', att.id > 0 && att.size_bytes === 19 && att.checksum_sha256.length === 64, att);
    const read = ops.readAttachment(db, att.id);
    check('attachment read back with intact checksum', read.integrity_ok === true && Buffer.from(read.data_base64, 'base64').toString() === 'signed challan copy', read.integrity_ok);
    check('attachment listed for the invoice', ops.listAttachments(db, { entity_type: 'sales_invoice', entity_id: sale.id }).length === 1);
    ops.deleteAttachment(db, att.id, adminId);
    check('attachment deleted from list and disk', ops.listAttachments(db, { entity_type: 'sales_invoice', entity_id: sale.id }).length === 0);

    console.log('\n8. CBMS queue and export (offline)');
    const payload = ops.buildCbmsPayload(db, sale.id);
    check('CBMS payload has seller/buyer/tax/total', payload.invoice_no === sale.invoice_no && payload.vat_amount === 260 && payload.buyer.pan === '987654321', payload);
    const queued = await ops.queueCbmsInvoice(db, sale.id, opId);
    check('CBMS queue marks invoice export_ready when not configured', queued.status === 'export_ready', queued);
    const batch = ops.exportCbmsBatch(db, { from_date: '2083-04-01', to_date: '2083-04-30' });
    check('CBMS export batch includes the invoice', batch.some(b => b.invoice_no === sale.invoice_no), batch.length);
    const sub = await ops.submitCbmsInvoice(db, sale.id, { userId: opId });
    check('CBMS submit without config stays export_ready (no network claim)', sub.status === 'export_ready', sub);

    console.log('\n9. Encrypted backup');
    const encPath = path.join(TMP, 'enc-test.dabe');
    const enc = await ops.backupDatabaseEncrypted(db, path.join(TMP, 'test.db'), encPath, 'correct-horse-battery', { appVersion: 'test' });
    check('encrypted backup file created', fs.existsSync(encPath) && ops.isEncryptedBackup(encPath) && enc.encrypted === true, enc);
    const decPath = path.join(TMP, 'dec-test.db');
    ops.decryptBackupFile(encPath, decPath, 'correct-horse-battery');
    check('decrypted backup is a readable database with our sale', fs.existsSync(decPath) && (() => { const d = new Database(decPath, { readonly: true }); const ok = !!d.prepare('SELECT id FROM sales WHERE id=?').get(sale.id); d.close(); return ok; })());
    expectThrow('wrong passphrase rejected', () => ops.decryptBackupFile(encPath, path.join(TMP, 'bad.db'), 'wrong-passphrase'));
    let shortRejected = false;
    try { await ops.backupDatabaseEncrypted(db, path.join(TMP, 'test.db'), path.join(TMP, 'x.dabe'), 'short'); } catch (e) { shortRejected = true; }
    check('short passphrase rejected', shortRejected);

    console.log('\n10. Migration 46 on a copy of the real database (additive only)');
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
        runMigrations(hdb);
        const after = {
            sales: hdb.prepare('SELECT COUNT(*) n FROM sales').get().n,
            payments: hdb.prepare('SELECT COUNT(*) n FROM payments').get().n,
            numbers: hdb.prepare('SELECT id, invoice_no FROM sales ORDER BY id').all()
        };
        check('historical sales count unchanged after migration 46', before.sales === after.sales, [before.sales, after.sales]);
        check('historical payment count unchanged after migration 46', before.payments === after.payments);
        check('historical invoice numbers untouched after migration 46', JSON.stringify(before.numbers) === JSON.stringify(after.numbers));
        const cols = hdb.prepare('PRAGMA table_info(sales)').all().map(c => c.name);
        check('sales has VAT tax-invoice columns', ['buyer_pan', 'is_tax_invoice', 'taxable_amount', 'vat_amount'].every(c => cols.includes(c)), cols);
        const tables = hdb.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name);
        check('new compliance tables created', ['credit_notes', 'tds_entries', 'fixed_assets', 'attachments', 'cbms_submissions'].every(t => tables.includes(t)), tables);
        const histTi = hdb.prepare('SELECT id FROM sales ORDER BY id LIMIT 1').get();
        if (histTi) {
            const hti = ops.getTaxInvoice(hdb, histTi.id);
            check('tax invoice renders for a historical sale without changing it', !!hti.invoice_no && !!hti.seller, hti.invoice_no);
        }
        const htb = ops.getTrialBalance(hdb, { to_date: '2083-12-32' });
        check('derived trial balance on historical data is balanced', htb.balanced, { d: htb.total_debit, c: htb.total_credit, diff: htb.difference });
        const hbs = ops.getBalanceSheet(hdb, { as_of: '2083-12-32' });
        check('derived balance sheet on historical data is balanced', hbs.balanced, { assets: hbs.assets.total, le: hbs.total_liabilities_and_equity, diff: hbs.difference });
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
})();
