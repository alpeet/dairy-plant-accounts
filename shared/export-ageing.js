/**
 * Prarambha Account & Stock Management — Ageing workbook export
 * =============================================================
 * Writes the receivables/payables ageing report to .xlsx with the same figures
 * the screen shows — there is no second ageing calculation here: every sheet is
 * built from `getAgeingReport()` (shared/operations/ageing.js), the engine the
 * on-screen report, the print view and the audit test all read.
 *
 * Sheets:
 *   Ageing         — one row per party with the Dr and Cr bucket columns,
 *                    unallocated, totals, and a totals row that must tie to the
 *                    ledger balance.
 *   Receivable_Detail / Payable_Detail — every open document with its age and
 *                    bucket, so a bucket value can be traced to invoices/bills.
 *
 * Usage:
 *   const { exportAgeingExcel } = require('./shared/export-ageing');
 *   exportAgeingExcel(db, '/tmp/ageing.xlsx', { as_of_date: '2083-08-15' });
 */

const XLSX = require('xlsx');
const path = require('path');
const fs = require('fs');

const { getAgeingReport, AGEING_BUCKETS, BUCKET_KEYS } = require('./operations/ageing');

const AGEING_HEADERS = [
    'Party', 'Phone', 'Type',
    ...AGEING_BUCKETS.map(b => 'Dr ' + b.label),
    'Dr Unallocated', 'Total Dr',
    ...AGEING_BUCKETS.map(b => 'Cr ' + b.label),
    'Cr Unallocated', 'Total Cr'
];

const DETAIL_HEADERS = [
    'Party', 'Date (BS)', 'Reference', 'Document Total', 'Settled',
    'Outstanding', 'Age (days)', 'Bucket'
];

function bucketLabel(key) {
    const hit = AGEING_BUCKETS.find(b => b.key === key);
    return hit ? hit.label : key;
}

/** Build (but do not write) the ageing workbook. */
function buildAgeingWorkbook(db, opts = {}) {
    const report = getAgeingReport(db, opts);
    const asOf = report.as_of_date;

    const ageingAoa = [
        [`Receivables / Payables Ageing — as of ${asOf} (BS)`],
        [],
        AGEING_HEADERS
    ];
    for (const p of report.parties) {
        ageingAoa.push([
            p.name, p.phone, p.type,
            ...BUCKET_KEYS.map(k => p.receivable.buckets[k]),
            p.receivable.unallocated, p.dr,
            ...BUCKET_KEYS.map(k => p.payable.buckets[k]),
            p.payable.unallocated, p.cr
        ]);
    }
    ageingAoa.push([
        'TOTAL', '', '',
        ...BUCKET_KEYS.map(k => report.totals.receivable.buckets[k]),
        report.totals.receivable.unallocated, report.totals.receivable.total,
        ...BUCKET_KEYS.map(k => report.totals.payable.buckets[k]),
        report.totals.payable.unallocated, report.totals.payable.total
    ]);

    const detailAoa = (side) => {
        const aoa = [[`${side === 'receivable' ? 'Receivable' : 'Payable'} documents — as of ${asOf} (BS)`], [], DETAIL_HEADERS];
        for (const p of report.parties) {
            const docs = p[side].documents || [];
            for (const d of docs) {
                aoa.push([
                    p.name, d.date, d.reference,
                    d.total, d.settled, d.outstanding, d.days, bucketLabel(d.bucket)
                ]);
            }
        }
        return aoa;
    };

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(ageingAoa), 'Ageing');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(detailAoa('receivable')), 'Receivable_Detail');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(detailAoa('payable')), 'Payable_Detail');

    return { workbook: wb, report, ageingRows: report.parties.length };
}

/**
 * Write the ageing workbook to `outputPath`.
 * @returns {{ success:boolean, filePath?:string, as_of_date?:string, parties?:number, error?:string }}
 */
function exportAgeingExcel(db, outputPath, opts = {}) {
    try {
        const built = buildAgeingWorkbook(db, opts);
        const dir = path.dirname(outputPath);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        XLSX.writeFile(built.workbook, outputPath, { bookType: 'xlsx', type: 'file' });
        return {
            success: true,
            filePath: outputPath,
            as_of_date: built.report.as_of_date,
            parties: built.ageingRows,
            receivable: built.report.summary.receivable,
            payable: built.report.summary.payable
        };
    } catch (err) {
        return { success: false, error: err.message };
    }
}

module.exports = { exportAgeingExcel, buildAgeingWorkbook };
