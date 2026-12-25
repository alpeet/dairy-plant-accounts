#!/usr/bin/env node
/**
 * Historical sequence reconciliation — READ ONLY.
 * Reads the live database with readonly:true and writes a Markdown report plus
 * an exception CSV. It never changes the database or any app record.
 *   node scripts/audit/sequence-reconciliation.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');

const ROOT = path.join(__dirname, '..', '..');
const LIVE_DB = process.env.DB_PATH || path.join(os.homedir(), 'Library', 'Application Support', 'prarambha-account-stock', 'data', 'dairy-plant.db');
const TODAY = new Date();
const stamp = `${TODAY.getFullYear()}-${String(TODAY.getMonth() + 1).padStart(2, '0')}-${String(TODAY.getDate()).padStart(2, '0')}`;
const OUT_MD = path.join(ROOT, 'audit-output', `Historical-Sequence-Reconciliation-${stamp}.md`);
const OUT_CSV = path.join(ROOT, 'audit-output', `Historical-Sequence-Exceptions-${stamp}.csv`);

const { fiscalYearOf, formatDocumentNo } = require(path.join(ROOT, 'shared', 'operations', 'documents'));

const db = new Database(LIVE_DB, { readonly: true });
const fyOf = (d) => { try { return String(fiscalYearOf(d)); } catch (e) { return 'INVALID'; } };

const colsOf = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map(c => c.name);
const salesCols = colsOf('sales');
const payCols = colsOf('payments');
const sales = db.prepare(`SELECT id, invoice_no, date, party_id, grand_total, ${salesCols.includes('doc_status') ? 'doc_status' : "'issued' AS doc_status"} FROM sales ORDER BY id`).all();
const payments = db.prepare(`SELECT id, date, type, amount, ${payCols.includes('receipt_no') ? 'receipt_no' : "'' AS receipt_no"}, ${payCols.includes('doc_status') ? 'doc_status' : "'issued' AS doc_status"} FROM payments ORDER BY id`).all();

const DUP_SQL = db.prepare("SELECT invoice_no, COUNT(*) n FROM sales GROUP BY invoice_no HAVING n > 1 ORDER BY n DESC").all();
const dupes = db.prepare("SELECT id, invoice_no, date, party_id, grand_total FROM sales WHERE invoice_no IN (SELECT invoice_no FROM sales GROUP BY invoice_no HAVING COUNT(*) > 1) ORDER BY invoice_no, id").all();
const blanks = sales.filter(r => !String(r.invoice_no || '').trim());
const legacyBill = sales.filter(r => /^BILL-/.test(r.invoice_no));
const opening = sales.filter(r => /^OPN-/.test(r.invoice_no));
const otherPattern = sales.filter(r => !/^BILL-/.test(r.invoice_no) && !/^OPN-/.test(r.invoice_no) && !/^INV-\d{4}-\d{5}$/.test(r.invoice_no));
const invSeries = sales.filter(r => /^INV-\d{4}-\d{5}$/.test(r.invoice_no));
const badDates = sales.filter(r => !/^\d{4}-\d{2}-\d{2}$/.test(String(r.date || '')));
const debtors = payments.filter(r => !String(r.receipt_no || '').trim());

const salesByFy = new Map();
for (const s of sales) {
    const fy = fyOf(s.date);
    if (!salesByFy.has(fy)) salesByFy.set(fy, []);
    salesByFy.get(fy).push(s);
}
const payByFyType = new Map();
for (const p of payments) {
    const key = `${fyOf(p.date)}|${p.type}`;
    if (!payByFyType.has(key)) payByFyType.set(key, []);
    payByFyType.get(key).push(p);
}

const exceptions = [];
const addEx = (priority, docType, docNo, docId, date, issue, recommendation) => {
    exceptions.push({ priority, doc_type: docType, doc_no: docNo, record_id: docId, date, issue, recommendation });
};
for (const r of dupes) {
    addEx('High', 'Sales Invoice', r.invoice_no, r.id, r.date, 'Duplicate invoice number in historical data', 'Investigate the duplicate pair; correct only after authorised review. Keep the original number history.');
}
for (const r of otherPattern) {
    addEx('Medium', 'Sales Invoice', r.invoice_no || '(blank)', r.id, r.date, 'Non-standard historical invoice number pattern', 'Keep as-is. It predates the controlled series. Do not renumber without approval.');
}
for (const r of blanks) {
    addEx('High', 'Sales Invoice', '(blank)', r.id, r.date, 'Blank invoice number', 'Do not invent a historical number. Investigate and document the authorised correction.');
}
for (const p of debtors) {
    addEx('Medium', p.type === 'receipt' ? 'Cash Receipt' : (p.type === 'payment' ? 'Payment Voucher' : 'Advance Voucher'),
        '(none)', p.id, p.date, 'Historical receipt/payment has no controlled number', 'Keep existing record. New documents after upgrade get controlled numbers. Link to manual receipt book where available.');
}

const lines = [];
lines.push(`# Historical Sequence Reconciliation Report`);
lines.push('');
lines.push(`**Date:** ${stamp}  `);
lines.push(`**Database (read-only):** \`${LIVE_DB}\`  `);
lines.push(`**Scope:** Existing sales invoices and receipt/payment/advance rows before the statutory numbering upgrade.  `);
lines.push(`**Mode:** READ ONLY. No historical number was changed, reused, deleted or fabricated.`);
lines.push('');
lines.push(`## 1. Summary`);
lines.push('');
lines.push(`| Document / check | Count |`);
lines.push(`|---|---:|`);
lines.push(`| Sales invoices total | ${sales.length} |`);
lines.push(`| Legacy \`BILL-\` numbers | ${legacyBill.length} |`);
lines.push(`| Opening \`OPN-\` numbers | ${opening.length} |`);
lines.push(`| Controlled \`INV-YYYY-NNNNN\` numbers | ${invSeries.length} |`);
lines.push(`| Other non-standard numbers | ${otherPattern.length} |`);
lines.push(`| Blank invoice numbers | ${blanks.length} |`);
lines.push(`| Duplicate invoice numbers (groups) | ${DUP_SQL.length} |`);
lines.push(`| Rows inside duplicate groups | ${dupes.length} |`);
lines.push(`| Invalid / non-standard invoice dates | ${badDates.length} |`);
lines.push(`| Payments/receipts/advances total | ${payments.length} |`);
lines.push(`| Historical receipts/payments without a controlled receipt number | ${debtors.length} |`);
lines.push('');
lines.push(`## 2. Sales invoices by fiscal year`);
lines.push('');
lines.push(`| Fiscal Year | Invoices | First Date | Last Date | Cancelled | Duplicate Numbers |`);
lines.push(`|---|---:|---|---|---:|---:|`);
for (const fy of [...salesByFy.keys()].sort()) {
    const list = salesByFy.get(fy);
    const dates = list.map(x => x.date).sort();
    const dupCount = DUP_SQL.filter(d => list.some(x => x.invoice_no === d.invoice_no)).length;
    lines.push(`| ${fy} | ${list.length} | ${dates[0] || ''} | ${dates[dates.length - 1] || ''} | ${list.filter(x => x.doc_status === 'cancelled').length} | ${dupCount} |`);
}
lines.push('');
lines.push(`## 3. Receipts, payments and advances by fiscal year`);
lines.push('');
lines.push(`| Fiscal Year | Type | Count | Controlled Numbered | Unnumbered |`);
lines.push(`|---|---|---:|---:|---:|`);
const typeLabel = { receipt: 'Cash Collection Receipt', payment: 'Payment Voucher', advance: 'Advance Receipt / Payment' };
for (const key of [...payByFyType.keys()].sort()) {
    const [fy, type] = key.split('|');
    const list = payByFyType.get(key);
    const numbered = list.filter(x => String(x.receipt_no || '').trim() !== '').length;
    lines.push(`| ${fy} | ${typeLabel[type] || type} | ${list.length} | ${numbered} | ${list.length - numbered} |`);
}
lines.push('');
lines.push(`## 4. Duplicate invoice numbers (do not silently renumber)`);
lines.push('');
if (dupes.length === 0) {
    lines.push('No duplicates found.');
} else {
    lines.push(`| Invoice No | Record ID | Date | Party ID | Total |`);
    lines.push(`|---|---:|---|---:|---:|`);
    for (const d of dupes) lines.push(`| ${d.invoice_no} | ${d.id} | ${d.date} | ${d.party_id} | ${Number(d.grand_total || 0).toFixed(2)} |`);
}
lines.push('');
lines.push(`## 5. Missing-number analysis`);
lines.push('');
lines.push('Historical sales use legacy `BILL-` and opening `OPN-` numbers, not the controlled `INV-YYYY-NNNNN` series. Because the old numbers were manually created, a numerical gap between them cannot be treated as a missing official sequence. The register reports them as legacy/unnumbered. For new documents, gaps will be detected automatically by the Number Sequence Register.');
lines.push('');
if (invSeries.length) {
    const byFy = new Map();
    for (const r of invSeries) {
        const m = r.invoice_no.match(/^INV-(\d{4})-(\d+)$/);
        if (!byFy.has(m[1])) byFy.set(m[1], new Set());
        byFy.get(m[1]).add(parseInt(m[2], 10));
    }
    for (const [fy, set] of byFy) {
        const max = Math.max(...set);
        const missing = [];
        for (let n = 1; n <= max; n++) if (!set.has(n)) missing.push(formatDocumentNo('sales_invoice', fy, n));
        lines.push(`- FY ${fy}: controlled series max ${max}, missing ${missing.length}${missing.length ? ' (' + missing.join(', ') + ')' : ''}`);
    }
}
lines.push('');
lines.push(`## 6. Exceptions register (${exceptions.length} rows)`);
lines.push('');
lines.push(`The full list is in \`${path.basename(OUT_CSV)}\`.`);
lines.push('');
lines.push(`| Priority | Document Type | Number | Record ID | Date | Issue | Recommendation |`);
lines.push(`|---|---|---|---:|---|---|---|`);
for (const e of exceptions.slice(0, 80)) {
    lines.push(`| ${e.priority} | ${e.doc_type} | ${e.doc_no} | ${e.record_id} | ${e.date} | ${e.issue} | ${e.recommendation} |`);
}
if (exceptions.length > 80) lines.push(`| … | | | | | ${exceptions.length - 80} more rows in CSV | |`);
lines.push('');
lines.push(`## 7. Migration decision`);
lines.push('');
lines.push('- Existing invoice numbers were not renamed, renumbered or deleted.');
lines.push('- Existing receipts keep their legacy identity; new receipts start from `CR-<FY>-00001` in the controlled series.');
lines.push('- The sequence starts after the highest existing controlled `INV-` number for each fiscal year, if any.');
lines.push('- Missing or duplicate historical items require authorised review and a documented correction; the app does not fabricate them.');
lines.push('');
lines.push(`_Generated read-only by \`scripts/audit/sequence-reconciliation.js\`._`);

fs.mkdirSync(path.join(ROOT, 'audit-output'), { recursive: true });
fs.writeFileSync(OUT_MD, lines.join('\n') + '\n');

const esc = (v) => {
    const s = v == null ? '' : String(v);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};
const csv = ['priority,doc_type,doc_no,record_id,date,issue,recommendation'];
for (const e of exceptions) csv.push([e.priority, e.doc_type, e.doc_no, e.record_id, e.date, e.issue, e.recommendation].map(esc).join(','));
fs.writeFileSync(OUT_CSV, csv.join('\n') + '\n');

db.close();
console.log('Wrote', OUT_MD);
console.log('Wrote', OUT_CSV);
console.log('Exceptions:', exceptions.length);
