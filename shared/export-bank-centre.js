/**
 * Export a Bank Centre report to Excel or print HTML.
 * Uses the same rows and columns the screen shows — one source of truth.
 */
const XLSX = require('xlsx');

function exportBankReportExcel(db, savePath, params = {}) {
    const { getBankReport } = require('./operations/bank_centre');
    const report = getBankReport(db, params || {});
    if (!report.success) return { success: false, error: report.error };
    const header = report.columns.map(c => c.label);
    const body = report.rows.map(r => report.columns.map(c => {
        const v = r[c.key];
        return c.type === 'money' ? Number(v || 0) : (v == null ? '' : v);
    }));
    const footer = [];
    if (report.totals) {
        const line = report.columns.map(c => (report.totals[c.key] != null ? report.totals[c.key] : ''));
        line[0] = 'TOTALS';
        footer.push(line);
    }
    const aoa = [[report.title], [`Generated: ${new Date().toLocaleString('en-IN')}`], [], header, ...body, ...footer];
    if (report.notes) aoa.push([], [report.notes]);
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    const widths = report.columns.map(c => ({ wch: Math.max(10, Math.round((c.width || 100) / 7)) }));
    ws['!cols'] = widths;
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Bank Report');
    XLSX.writeFile(wb, savePath);
    return { success: true, filePath: savePath, rows: report.rows.length, report: report.report };
}

function _esc(v) {
    return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;')
        .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function bankReportHtml(report, options = {}) {
    const money = (v) => (v == null || v === '' ? '' : Number(v).toLocaleString('en-IN', {
        minimumFractionDigits: 2, maximumFractionDigits: 2
    }));
    const head = report.columns.map(c => `<th style="text-align:${c.align === 'right' ? 'right' : 'left'}">${_esc(c.label)}</th>`).join('');
    const body = report.rows.map(r => `<tr>${report.columns.map(c => {
        const v = r[c.key];
        return `<td style="text-align:${c.align === 'right' ? 'right' : 'left'}">${c.type === 'money' ? money(v) : _esc(v)}</td>`;
    }).join('')}</tr>`).join('');
    const totals = report.totals ? `<tr style="font-weight:700;background:#f2f2f2"><td>TOTALS</td>${report.columns.slice(1)
        .map(c => `<td style="text-align:${c.align === 'right' ? 'right' : 'left'}">${c.type === 'money' && report.totals[c.key] != null ? money(report.totals[c.key]) : _esc(report.totals[c.key] || '')}</td>`).join('')}</tr>` : '';
    return `<div class="header"><h1>${_esc(options.business_name || 'Prarambha Account & Stock Management')}</h1>
        <h2>${_esc(report.title)}</h2>
        <div style="font-size:12px">${report.filters && report.filters.account_id ? 'One account' : 'All bank accounts'}
        · ${_esc(report.filters && report.filters.from_date || 'beginning')} → ${_esc(report.filters && report.filters.to_date || 'today')}</div></div>
        <table><thead><tr>${head}</tr></thead><tbody>${body}${totals}</tbody></table>
        ${report.notes ? `<p style="font-size:11px">${_esc(report.notes)}</p>` : ''}
        <div class="footer"><div>Printed: ${new Date().toLocaleDateString('en-IN')}</div><div class="signature">Authorized Signature</div></div>`;
}

module.exports = { exportBankReportExcel, bankReportHtml };
