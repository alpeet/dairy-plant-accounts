/**
 * Receivables / Payables Ageing — 0–15 / 16–30 / 31–60 / 60+ days
 * ==============================================================
 * Every figure on this page comes from shared/operations/ageing.js (the same
 * engine as the print view, the Excel workbook and the audit test). Nothing is
 * recalculated here: the browser only formats and expands.
 *
 * A party's Dr column plus Unallocated equals the ledger balance the
 * Receivable / Payable page shows; Unallocated is what the ledger carries with
 * no open invoice behind it (opening balance, adjustment, imported collection),
 * so the buckets never have to be fudged to add up.
 */

let _ageingState = { as_of: '', kind: 'all', search: '' };
let _ageingData = null;
const _ageingDetailCache = {};

const AGEING_LABELS = {
    d0_15: '0–15',
    d16_30: '16–30',
    d31_60: '31–60',
    d60_plus: '60+'
};

function ageingBucketKeys() {
    return ['d0_15', 'd16_30', 'd31_60', 'd60_plus'];
}

function ageingMoney(value) {
    const n = Number(value) || 0;
    if (Math.abs(n) < 0.005) return '<span style="color:var(--text-light)">—</span>';
    const colour = n < 0 ? 'var(--danger)' : 'inherit';
    return `<span style="color:${colour}">${formatCurrency(n)}</span>`;
}

async function showAgeingPage() {
    const container = document.getElementById('page-ageing');
    if (!container) return;
    document.getElementById('topActions').innerHTML = '';

    if (!_ageingState.as_of) {
        const preset = getDatePreset('today');
        _ageingState.as_of = preset.to;
    }

    container.innerHTML = `<div style="text-align:center;padding:24px;color:var(--text-light)">⏳ Loading ageing…</div>`;
    await loadAgeing();
}

async function loadAgeing() {
    const result = await window.api.getAgeingReport({
        as_of_date: _ageingState.as_of,
        kind: _ageingState.kind
    });
    if (!result.success) {
        showToast(result.error || 'Failed to load the ageing report', 'error');
        return;
    }
    _ageingData = result.data;
    renderAgeingPage();
    if (typeof initBSDateInput === 'function') {
        const input = document.getElementById('ageAsOf');
        if (input) initBSDateInput(input);
    }
}

function ageingApply() {
    const asOf = (document.getElementById('ageAsOf')?.value || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf)) {
        showToast('Enter the as-of date as a BS date (YYYY-MM-DD)', 'warning');
        return;
    }
    _ageingState.as_of = asOf;
    _ageingState.kind = document.getElementById('ageKind')?.value || 'all';
    _ageingState.search = document.getElementById('ageSearch')?.value || '';
    for (const k of Object.keys(_ageingDetailCache)) delete _ageingDetailCache[k];
    loadAgeing();
}

function ageingSearch() {
    _ageingState.search = document.getElementById('ageSearch')?.value || '';
    renderAgeingPage();
}

function ageingSetAsOf(date) {
    _ageingState.as_of = date;
    for (const k of Object.keys(_ageingDetailCache)) delete _ageingDetailCache[k];
    loadAgeing();
}

function ageingToggle(partyId, side) {
    const id = `ageDetail-${side}-${partyId}`;
    const row = document.getElementById(id);
    if (!row) return;
    const open = row.dataset.open === '1';
    if (open) {
        row.style.display = 'none';
        row.dataset.open = '0';
        return;
    }
    row.dataset.open = '1';
    row.style.display = '';

    const key = `${side}-${partyId}`;
    if (_ageingDetailCache[key]) {
        row.querySelector('td').innerHTML = _ageingDetailCache[key];
        return;
    }
    row.querySelector('td').innerHTML = '<div style="padding:8px 0;color:var(--text-light)">⏳ Loading documents…</div>';
    window.api.getAgeingPartyDetail({
        party_id: partyId,
        as_of_date: _ageingState.as_of,
        kind: side === 'receivable' ? 'receivable' : 'payable'
    }).then(res => {
        if (!res.success) {
            row.querySelector('td').innerHTML = `<div style="padding:8px 0;color:var(--danger)">${escapeHtml(res.error || 'Failed to load documents')}</div>`;
            return;
        }
        const html = ageingDetailHtml(res.data, side);
        _ageingDetailCache[key] = html;
        row.querySelector('td').innerHTML = html;
    });
}

function ageingDetailHtml(detail, side) {
    const docs = detail.documents || [];
    if (!docs.length) {
        return `<div style="padding:8px 0;color:var(--text-light)">
            No open ${side === 'receivable' ? 'invoices' : 'bills'} for this party.
            ${Math.abs(detail.unallocated) > 0.005 ? `The balance is carried as ${formatCurrency(detail.unallocated)} unallocated (opening balance or adjustment).` : ''}
        </div>`;
    }
    return `
        <div style="padding:6px 0">
            <table style="margin:0;font-size:12px">
                <thead><tr>
                    <th>Date (BS)</th><th>${side === 'receivable' ? 'Invoice' : 'Bill'}</th>
                    <th class="text-right">Amount</th><th class="text-right">Settled</th>
                    <th class="text-right">Outstanding</th><th class="text-right">Age</th><th>Bucket</th>
                </tr></thead>
                <tbody>
                    ${docs.map(d => `<tr>
                        <td>${formatDate(d.date)}</td>
                        <td>${escapeHtml(d.reference || '-')}</td>
                        <td class="text-right">${formatCurrency(d.total)}</td>
                        <td class="text-right">${formatCurrency(d.settled)}</td>
                        <td class="text-right" style="font-weight:600">${formatCurrency(d.outstanding)}</td>
                        <td class="text-right">${d.days === null ? '—' : d.days}</td>
                        <td>${AGEING_LABELS[d.bucket] || d.bucket}${d.date_unreadable ? ' ⚠' : ''}</td>
                    </tr>`).join('')}
                </tbody>
                <tfoot><tr>
                    <td colspan="4"><strong>Documents total</strong></td>
                    <td class="text-right"><strong>${formatCurrency(docs.reduce((s, d) => s + d.outstanding, 0))}</strong></td>
                    <td colspan="2"></td>
                </tr></tfoot>
            </table>
            ${Math.abs(detail.unallocated) > 0.005 ? `<div style="margin-top:6px;font-size:12px;color:var(--text-light)">
                Unallocated (opening balance / adjustment): <strong>${formatCurrency(detail.unallocated)}</strong>
            </div>` : ''}
        </div>`;
}

function ageingTable(side) {
    const data = _ageingData;
    if (!data) return '';
    const isRec = side === 'receivable';
    const keys = ageingBucketKeys();
    const search = (_ageingState.search || '').toLowerCase();
    const parties = data.parties
        .filter(p => (isRec ? (Math.abs(p.dr) > 0.005 || p.receivable.count) : (Math.abs(p.cr) > 0.005 || p.payable.count)))
        .filter(p => !search || String(p.name).toLowerCase().includes(search));

    const totals = data.totals[side];
    const header = keys.map(k => `<th class="text-right">${AGEING_LABELS[k]}</th>`).join('');

    return `
        <div class="card" style="margin-bottom:16px">
            <div class="card-header" style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px">
                <h3 style="margin:0">${isRec ? '💰 Receivable ageing (customers owe you)' : '⚠️ Payable ageing (you owe suppliers)'}</h3>
                <span style="font-size:13px;color:var(--text-light)">
                    ${parties.length} ${isRec ? 'customer' : 'supplier'}${parties.length === 1 ? '' : 's'} · total
                    <strong style="color:${isRec ? 'var(--accent)' : 'var(--danger)'}">${formatCurrency(totals.total)}</strong>
                </span>
            </div>
            <div class="table-container">
                <table>
                    <thead><tr>
                        <th>${isRec ? 'Customer' : 'Supplier'}</th>
                        ${header}
                        <th class="text-right">Unallocated</th>
                        <th class="text-right">Total ${isRec ? 'Dr' : 'Cr'}</th>
                    </tr></thead>
                    <tbody>
                        ${parties.map(p => {
                            const src = p[side];
                            const total = isRec ? p.dr : p.cr;
                            const detailId = `ageDetail-${side}-${p.id}`;
                            return `
                            <tr class="mr-line" onclick="ageingToggle(${p.id}, '${side}')" title="Click to see the ${isRec ? 'invoices' : 'bills'} in each bucket">
                                <td><span class="mr-line-open">🔍</span> <strong>${escapeHtml(p.name)}</strong>${p.phone ? `<br><span style="font-size:11px;color:var(--text-light)">${escapeHtml(p.phone)}</span>` : ''}</td>
                                ${keys.map(k => `<td class="text-right">${ageingMoney(src.buckets[k])}</td>`).join('')}
                                <td class="text-right">${ageingMoney(src.unallocated)}</td>
                                <td class="text-right"><strong style="color:${isRec ? 'var(--accent)' : 'var(--danger)'}">${formatCurrency(total)}</strong></td>
                            </tr>
                            <tr id="${detailId}" data-open="0" style="display:none"><td colspan="${keys.length + 3}" style="background:#f8fafc"></td></tr>`;
                        }).join('')}
                        ${parties.length === 0 ? `<tr><td colspan="${keys.length + 3}" style="text-align:center;padding:20px;color:var(--text-light)">Nothing outstanding</td></tr>` : ''}
                    </tbody>
                    <tfoot><tr>
                        <td><strong>Total</strong></td>
                        ${keys.map(k => `<td class="text-right"><strong>${ageingMoney(totals.buckets[k])}</strong></td>`).join('')}
                        <td class="text-right"><strong>${ageingMoney(totals.unallocated)}</strong></td>
                        <td class="text-right"><strong>${formatCurrency(totals.total)}</strong></td>
                    </tr></tfoot>
                </table>
            </div>
        </div>`;
}

function renderAgeingPage() {
    const container = document.getElementById('page-ageing');
    const data = _ageingData;
    if (!container || !data) return;

    const preset = getDatePreset('today');
    const showRec = _ageingState.kind !== 'payable';
    const showPay = _ageingState.kind !== 'receivable';

    container.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px;flex-wrap:wrap;gap:10px">
            <h2 style="margin:0">📅 Ageing Report</h2>
            <div style="display:flex;gap:8px;align-items:flex-end;flex-wrap:wrap">
                <button class="btn btn-success btn-sm" onclick="ageingExportExcel()">📥 Excel</button>
                <button class="btn btn-info btn-sm" onclick="ageingPrint()">🖨 Print</button>
            </div>
        </div>

        <div class="filter-bar">
            <div class="form-group">
                <label>As of (BS)</label>
                <input type="text" class="form-control" id="ageAsOf" data-bs-date value="${_ageingState.as_of}" placeholder="${preset.to}">
            </div>
            <div class="form-group">
                <label>Show</label>
                <select class="form-control" id="ageKind">
                    <option value="all" ${_ageingState.kind === 'all' ? 'selected' : ''}>Receivable &amp; Payable</option>
                    <option value="receivable" ${_ageingState.kind === 'receivable' ? 'selected' : ''}>Receivable only</option>
                    <option value="payable" ${_ageingState.kind === 'payable' ? 'selected' : ''}>Payable only</option>
                </select>
            </div>
            <div class="form-group">
                <label>Search party</label>
                <input type="text" class="form-control" id="ageSearch" value="${escapeHtml(_ageingState.search || '')}" oninput="ageingSearch()" placeholder="Name…">
            </div>
            <div class="form-group"><label>&nbsp;</label><button class="btn btn-primary btn-sm" onclick="ageingApply()">Generate</button></div>
            <div class="form-group"><label>&nbsp;</label>
                <button class="btn btn-secondary btn-sm" onclick="ageingSetAsOf('${preset.to}')">Today</button>
            </div>
        </div>

        <div class="summary-cards" style="grid-template-columns:repeat(4,1fr);margin-bottom:16px">
            <div class="summary-card card-success" style="margin:0;padding:12px">
                <span class="label">💰 Receivable</span>
                <span class="value" style="font-size:20px">${formatCurrency(data.summary.receivable)}</span>
                <span class="sub">${data.counts.receivable_documents} open invoices</span>
            </div>
            <div class="summary-card card-danger" style="margin:0;padding:12px">
                <span class="label">⚠️ Payable</span>
                <span class="value" style="font-size:20px">${formatCurrency(data.summary.payable)}</span>
                <span class="sub">${data.counts.payable_documents} open bills</span>
            </div>
            <div class="summary-card ${data.summary.net >= 0 ? 'card-primary' : 'card-warning'}" style="margin:0;padding:12px">
                <span class="label">📊 Net position</span>
                <span class="value" style="font-size:20px">${formatCurrency(data.summary.net)}</span>
                <span class="sub">${data.summary.net >= 0 ? 'Net receivable' : 'Net payable'}</span>
            </div>
            <div class="summary-card card-warning" style="margin:0;padding:12px">
                <span class="label">⏰ Over 60 days</span>
                <span class="value" style="font-size:20px">${formatCurrency(data.summary.overdue_60_receivable)}</span>
                <span class="sub">Receivable · payable ${formatCurrency(data.summary.overdue_60_payable)}</span>
            </div>
        </div>

        ${showRec ? ageingTable('receivable') : ''}
        ${showPay ? ageingTable('payable') : ''}

        <div class="card" style="padding:10px 14px;font-size:12px;color:var(--text-light)">
            As of <strong>${data.as_of_date}</strong> (BS). Age is counted from each invoice/bill date.
            <strong>Unallocated</strong> is the part of the party's ledger balance that no open invoice or bill explains —
            an opening balance, a journal adjustment or a collection recorded without an invoice. Buckets + Unallocated
            always equal the balance on the Receivable / Payable page. Click a party to see the documents.
        </div>
    `;
}

async function ageingExportExcel() {
    try {
        const result = await window.api.exportAgeing({
            as_of_date: _ageingState.as_of,
            kind: _ageingState.kind
        });
        if (result && result.success) {
            showToast(`✅ Ageing exported: ${result.filePath || ''}`, 'success');
        } else if (result && !result.cancelled) {
            showToast('⚠️ Export failed: ' + ((result && result.error) || 'unknown error'), 'error');
        }
    } catch (err) {
        showToast('Export failed: ' + err.message, 'error');
    }
}

async function ageingPrint() {
    const data = _ageingData;
    if (!data) { showToast('Load the ageing report first', 'warning'); return; }
    const settings = typeof getSettingsCached === 'function' ? await getSettingsCached() : {};
    const keys = ageingBucketKeys();
    const tableFor = (side) => {
        const isRec = side === 'receivable';
        const totals = data.totals[side];
        const parties = data.parties.filter(p => isRec ? (Math.abs(p.dr) > 0.005 || p.receivable.count) : (Math.abs(p.cr) > 0.005 || p.payable.count));
        return `
            <h3>${isRec ? 'Receivable ageing (customers owe you)' : 'Payable ageing (you owe suppliers)'}</h3>
            <table>
                <thead><tr>
                    <th>${isRec ? 'Customer' : 'Supplier'}</th>
                    ${keys.map(k => `<th class="text-right">${AGEING_LABELS[k]}</th>`).join('')}
                    <th class="text-right">Unallocated</th>
                    <th class="text-right">Total ${isRec ? 'Dr' : 'Cr'}</th>
                </tr></thead>
                <tbody>
                    ${parties.map(p => {
                        const src = p[side];
                        return `<tr>
                            <td>${escapeHtml(p.name)}</td>
                            ${keys.map(k => `<td class="text-right">${formatCurrency(src.buckets[k])}</td>`).join('')}
                            <td class="text-right">${formatCurrency(src.unallocated)}</td>
                            <td class="text-right">${formatCurrency(isRec ? p.dr : p.cr)}</td>
                        </tr>`;
                    }).join('')}
                    ${parties.length === 0 ? `<tr><td colspan="${keys.length + 3}">Nothing outstanding</td></tr>` : ''}
                </tbody>
                <tfoot><tr>
                    <td><strong>Total</strong></td>
                    ${keys.map(k => `<td class="text-right"><strong>${formatCurrency(totals.buckets[k])}</strong></td>`).join('')}
                    <td class="text-right"><strong>${formatCurrency(totals.unallocated)}</strong></td>
                    <td class="text-right"><strong>${formatCurrency(totals.total)}</strong></td>
                </tr></tfoot>
            </table>`;
    };

    const html = `
        <div class="header">
            <h1>${escapeHtml(settings.business_name || 'Prarambha Account & Stock Management')}</h1>
            <h2>Ageing Report — Receivables &amp; Payables</h2>
            <p>As of ${data.as_of_date} (BS) · 0–15 / 16–30 / 31–60 / 60+ days</p>
        </div>
        <div class="value-cards">
            <div class="value-card"><div class="value-label">Receivable</div><div class="value-number">${formatCurrency(data.summary.receivable)}</div></div>
            <div class="value-card" style="border-color:var(--danger)"><div class="value-label">Payable</div><div class="value-number">${formatCurrency(data.summary.payable)}</div></div>
            <div class="value-card"><div class="value-label">Net</div><div class="value-number">${formatCurrency(data.summary.net)}</div></div>
            <div class="value-card" style="border-color:var(--danger)"><div class="value-label">Over 60 days (Dr)</div><div class="value-number">${formatCurrency(data.summary.overdue_60_receivable)}</div></div>
        </div>
        ${data.kind !== 'payable' ? tableFor('receivable') : ''}
        ${data.kind !== 'receivable' ? tableFor('payable') : ''}
        <p style="margin-top:10px;font-size:10pt;color:#666">
            Age is counted from each invoice/bill date to the as-of date. Unallocated is the part of a party's ledger
            balance with no open invoice or bill behind it. Buckets + Unallocated = the party's balance.
        </p>
        <div class="footer"><div>Printed: ${new Date().toLocaleDateString('en-IN')}</div><div class="signature">Authorized Signature</div></div>
    `;
    printHTML(html);
}

window.showAgeingPage = showAgeingPage;
window.loadAgeing = loadAgeing;
window.ageingApply = ageingApply;
window.ageingSearch = ageingSearch;
window.ageingSetAsOf = ageingSetAsOf;
window.ageingToggle = ageingToggle;
window.ageingPrint = ageingPrint;
window.ageingExportExcel = ageingExportExcel;
