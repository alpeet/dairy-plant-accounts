/**
 * Bank Centre — statement import, reconciliation, dashboard and reports
 * ====================================================================
 * A screen on top of the SAME standalone bank register as Bank Transactions.
 * Nothing here posts to Payment, Collection, Expense, Petty Cash, Sales or the
 * Party Ledger, and no figure in it changes a historical amount.
 */

const BC_REPORTS = [
    ['bank_book', 'Bank Book (Statement)'],
    ['account_summary', 'Account-wise Summary'],
    ['reconciliation_statement', 'Bank Reconciliation Statement'],
    ['category_analysis', 'Category Analysis'],
    ['cash_deposits', 'Cash Deposit Register'],
    ['transfers', 'Internal Transfers'],
    ['unreconciled', 'Unreconciled / Unverified Items'],
    ['daily_position', 'Daily Bank Position'],
    ['monthly_movement', 'Monthly Bank Movement'],
    ['charges_interest', 'Bank Charges and Interest'],
    ['counterparty_summary', 'Counterparty Summary'],
    ['change_log', 'Bank Change Log (Audit)']
];

const BC_STATUS_BADGE = {
    matched: 'badge-success', reconciled: 'badge-success',
    partially_matched: 'badge-warning', reviewed: 'badge-info',
    discrepancy: 'badge-danger', unmatched: 'badge-danger', pending: 'badge-secondary'
};

window._bcState = window._bcState || {
    tab: 'dashboard', account_id: '', from: '', to: '', reveal: false,
    preview: null, src: null, recon: null, report: 'bank_book', reportData: null,
    batch_id: '', busy: false
};

function bcState() { return window._bcState; }

// The desktop main process and the web server both answer with
// { success, data }. Some calls answer flat. This returns the payload either way.
function bcPayload(res) {
    if (!res) return null;
    if (res.success === false) return res;
    return (res.data && typeof res.data === 'object') ? res.data : res;
}

async function bcAccounts() {
    const res = await window.api.getBankAccountsMasked({ include_inactive: true, reveal: bcState().reveal });
    return res && res.success ? (res.data || []) : [];
}

function bcAccountOptions(accounts, selected, allLabel) {
    return `<option value="">${escapeHtml(allLabel || 'All bank accounts')}</option>` + accounts.map(a =>
        `<option value="${a.id}"${String(selected) === String(a.id) ? ' selected' : ''}>${escapeHtml(a.bank_name)}${a.account_number ? ' — ' + escapeHtml(a.account_number) : ''}</option>`
    ).join('');
}

function bcTabs() {
    const tabs = [['dashboard', '📊 Dashboard'], ['import', '📥 Import Statement'],
        ['reconcile', '✓ Reconciliation'], ['reports', '📄 Reports'], ['categories', '🏷 Categories']];
    return `<div class="segmented" style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:12px">
        ${tabs.map(([key, label]) => `<button class="btn btn-sm ${bcState().tab === key ? 'btn-primary' : 'btn-secondary'}"
            onclick="bcSwitchTab('${key}')">${label}</button>`).join('')}
    </div>`;
}

async function bcSwitchTab(tab) {
    bcState().tab = tab;
    await renderBankCentre();
}

async function renderBankCentre() {
    const container = document.getElementById('page-bank-centre');
    if (!container) return;
    document.getElementById('topActions').innerHTML = `
        <button class="btn btn-secondary btn-sm" onclick="bcToggleReveal()">${bcState().reveal ? '🙈 Hide account numbers' : '👁 Show account numbers'}</button>
        <button class="btn btn-secondary btn-sm" onclick="renderBankCentre()">↻ Refresh</button>`;
    container.innerHTML = `${bcTabs()}<div id="bcBody"><div style="padding:20px;color:var(--text-light)">Loading…</div></div>`;
    try {
        if (bcState().tab === 'dashboard') await bcRenderDashboard();
        else if (bcState().tab === 'import') await bcRenderImport();
        else if (bcState().tab === 'reconcile') await bcRenderReconcile();
        else if (bcState().tab === 'reports') await bcRenderReports();
        else await bcRenderCategories();
    } catch (err) {
        const body = document.getElementById('bcBody');
        if (body) body.innerHTML = `<div class="table-container" style="padding:20px;color:var(--danger)">Could not load this tab: ${escapeHtml(err.message)}</div>`;
    }
}

async function bcToggleReveal() {
    bcState().reveal = !bcState().reveal;
    await renderBankCentre();
}

function bcFilters(accounts, extra) {
    return `<div class="filter-bar" style="align-items:flex-end">
        <div class="form-group" style="min-width:240px"><label>Bank Account</label>
            <select class="form-control" id="bcAccount">${bcAccountOptions(accounts, bcState().account_id)}</select></div>
        <div class="form-group"><label>From</label><input type="date" class="form-control" id="bcFrom" value="${escapeHtml(bcState().from || '')}"></div>
        <div class="form-group"><label>To</label><input type="date" class="form-control" id="bcTo" value="${escapeHtml(bcState().to || '')}"></div>
        ${extra || ''}
        <div class="form-group"><label>&nbsp;</label><button class="btn btn-primary btn-sm" onclick="bcApplyFilters()">Apply</button></div>
    </div>`;
}

async function bcApplyFilters() {
    const sel = document.getElementById('bcAccount');
    bcState().account_id = sel?.value || '';
    bcState().account_name = sel && sel.selectedIndex > 0 ? sel.options[sel.selectedIndex].textContent.trim() : '';
    bcState().from = document.getElementById('bcFrom')?.value || '';
    bcState().to = document.getElementById('bcTo')?.value || '';
    bcState().batch_id = document.getElementById('bcBatch')?.value || '';
    bcState().report = document.getElementById('bcReportPick')?.value || bcState().report;
    await renderBankCentre();
}

// ── Dashboard ──────────────────────────────────────────────────────────────
async function bcRenderDashboard() {
    const accounts = await bcAccounts();
    const res = await window.api.getBankDashboard({
        account_id: bcState().account_id || undefined,
        from_date: bcState().from || undefined,
        to_date: bcState().to || undefined
    });
    const data = bcPayload(res) || {};
    if (!data.accounts) data.accounts = [];
    const cards = data.accounts.map(a => `
        <div class="summary-card" style="margin:0;padding:12px">
            <span class="label" style="font-size:11px">${escapeHtml(a.bank_name)}${a.account_number ? ' · ' + escapeHtml(a.account_number) : ''}</span>
            <span class="value" style="font-size:19px">${formatCurrency(a.closing)}</span>
            <span style="font-size:11px;color:var(--text-light)">Opening ${formatCurrency(a.opening)} · In ${formatCurrency(a.credit)} · Out ${formatCurrency(a.debit)} · ${a.txn_count} rows</span>
        </div>`).join('');
    const catRows = (data.categories || []).map(c => `<tr>
        <td>${escapeHtml(c.category || '')}</td>
        <td class="text-right">${formatCurrency(c.credit || 0)}</td>
        <td class="text-right">${formatCurrency(c.debit || 0)}</td>
        <td class="text-right">${c.n}</td></tr>`).join('');
    const recentRows = (data.recent || []).map(r => `<tr>
        <td>${formatDate(r.date)}</td><td>${escapeHtml(r.account_name || '')}</td>
        <td>${escapeHtml(r.reference_no || '')}</td><td>${escapeHtml(r.description || r.counterparty_name || '')}</td>
        <td class="text-right">${r.debit > 0 ? formatCurrency(r.debit) : '-'}</td>
        <td class="text-right">${r.credit > 0 ? formatCurrency(r.credit) : '-'}</td>
        <td><span class="badge ${r.recon_status === 'reconciled' ? 'badge-success' : 'badge-secondary'}">${escapeHtml(r.recon_status || 'unreconciled')}</span></td>
    </tr>`).join('');
    const c = data.counts || {};
    document.getElementById('bcBody').innerHTML = `
        ${bcFilters(accounts)}
        <div class="summary-cards" style="grid-template-columns:repeat(auto-fit,minmax(210px,1fr))">
            ${cards || '<div style="font-size:12px;color:var(--text-light)">No bank accounts yet.</div>'}
        </div>
        <div class="summary-cards" style="grid-template-columns:repeat(auto-fit,minmax(150px,1fr));margin-top:8px">
            <div class="summary-card card-success" style="margin:0;padding:10px"><span class="label">Money In (filter)</span>
                <span class="value" style="font-size:18px">${formatCurrency((data.totals || {}).credit || 0)}</span></div>
            <div class="summary-card card-danger" style="margin:0;padding:10px"><span class="label">Money Out (filter)</span>
                <span class="value" style="font-size:18px">${formatCurrency((data.totals || {}).debit || 0)}</span></div>
            <div class="summary-card" style="margin:0;padding:10px"><span class="label">Unreconciled rows</span>
                <span class="value" style="font-size:18px">${Number(c.unreconciled || 0)}</span></div>
            <div class="summary-card" style="margin:0;padding:10px"><span class="label">Not verified</span>
                <span class="value" style="font-size:18px">${Number(c.unverified || 0)}</span></div>
        </div>
        <p style="font-size:11px;color:var(--text-light);margin:8px 0 0">
            Balances are shown per account. They are never added into one figure, because each account has its own book.
        </p>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:12px;margin-top:12px" class="bc-grid">
            <div class="table-container">
                <h4 style="margin:0 0 6px">Movement by category</h4>
                <table><thead><tr><th>Category</th><th class="text-right">In</th><th class="text-right">Out</th><th class="text-right">Rows</th></tr></thead>
                <tbody>${catRows || '<tr><td colspan="4" style="text-align:center;padding:16px;color:var(--text-light)">No data in this range</td></tr>'}</tbody></table>
            </div>
            <div class="table-container">
                <h4 style="margin:0 0 6px">Latest 10 transactions</h4>
                <table><thead><tr><th>Date</th><th>Bank</th><th>Ref</th><th>Particulars</th><th class="text-right">Out</th><th class="text-right">In</th><th>Recon</th></tr></thead>
                <tbody>${recentRows || '<tr><td colspan="7" style="text-align:center;padding:16px;color:var(--text-light)">No transactions yet</td></tr>'}</tbody></table>
            </div>
        </div>`;
}

// ── Statement import ───────────────────────────────────────────────────────
async function bcRenderImport() {
    const accounts = await bcAccounts();
    const p = bcState().preview;
    const batchesRes = await window.api.getBankImportBatches({});
    const batches = (batchesRes && batchesRes.success) ? (batchesRes.data || []) : [];
    const batchRows = batches.map(b => `<tr>
        <td>#${b.id}</td><td>${escapeHtml(b.source_file || '')}</td>
        <td>${escapeHtml(b.account_name || '')}</td>
        <td class="text-right">${b.rows_total}</td><td class="text-right">${b.rows_imported}</td>
        <td class="text-right">${b.rows_skipped}</td><td class="text-right">${b.rows_flagged}</td>
        <td>${escapeHtml(b.status)}</td><td>${escapeHtml(b.committed_at || b.created_at || '')}</td></tr>`).join('');

    document.getElementById('bcBody').innerHTML = `
        <div class="table-container" style="padding:14px">
            <h4 style="margin:0 0 8px">1 — Choose the statement file and account</h4>
            <div class="filter-bar" style="align-items:flex-end">
                <div class="form-group" style="min-width:240px"><label>Bank Account *</label>
                    <select class="form-control" id="bcImpAccount">${bcAccountOptions(accounts, bcState().account_id, '-- Select account * --')}</select></div>
                <div class="form-group"><label>Date handling</label>
                    <select class="form-control" id="bcImpDateMode">
                        <option value="keep">Dates are already BS / as written</option>
                        <option value="ad_to_bs">Dates are AD — convert to BS</option>
                    </select></div>
                ${window.api && window.api.pickBankStatement
                    ? '<div class="form-group"><label>&nbsp;</label><button class="btn btn-primary btn-sm" onclick="bcPickFile()">📂 Choose Excel / CSV</button></div>'
                    : ''}
            </div>
            <div class="form-group" style="margin-top:8px"><label>Or paste CSV text</label>
                <textarea class="form-control" id="bcImpCsv" rows="3" placeholder="Date,Reference,Particulars,Debit,Credit,Balance"></textarea></div>
            <button class="btn btn-secondary btn-sm" onclick="bcPreviewPasted()">Preview pasted text</button>
            <p style="font-size:11px;color:var(--text-light);margin:8px 0 0">
                A preview never writes anything. Duplicates are shown with the reason and are never silently dropped.
            </p>
        </div>
        <div id="bcPreviewBox" style="margin-top:12px">${p ? bcPreviewHtml(p) : ''}</div>
        <div class="table-container" style="margin-top:12px">
            <h4 style="margin:0 0 6px">Import history</h4>
            <table><thead><tr><th>Batch</th><th>File</th><th>Account</th><th class="text-right">Lines</th>
                <th class="text-right">Imported</th><th class="text-right">Duplicates</th><th class="text-right">Flagged</th>
                <th>Status</th><th>Committed</th></tr></thead>
            <tbody>${batchRows || '<tr><td colspan="9" style="text-align:center;padding:16px;color:var(--text-light)">No statement has been imported yet</td></tr>'}</tbody></table>
        </div>`;
}

function bcPreviewHtml(p) {
    if (!p || p.success === false) {
        return `<div class="table-container" style="padding:14px;color:var(--danger)">${escapeHtml((p && p.error) || 'No preview')}</div>`;
    }
    const s = p.summary || {};
    const m = p.mapping || {};
    const field = (key, label) => `<div class="form-group" style="min-width:150px"><label>${label}</label>
        <select class="form-control" onchange="bcSetMapping('${key}', this.value)">
            <option value="-1">— none —</option>
            ${(p.headers || []).map((h, i) => `<option value="${i}"${Number(m[key]) === i ? ' selected' : ''}>${escapeHtml(h || ('Column ' + (i + 1)))}</option>`).join('')}
        </select></div>`;
    const rows = (p.rows || []).map(r => `<tr${r.outcome === 'skipped_duplicate' ? ' style="background:var(--warning-bg,#fff8e1)"' : r.outcome === 'flagged' ? ' style="background:var(--danger-bg,#fdecea)"' : ''}>
        <td>${r.line_no}</td><td>${escapeHtml(r.date || '—')}</td><td>${escapeHtml(r.reference_no || '')}</td>
        <td>${escapeHtml(r.description || '')}</td>
        <td class="text-right">${r.debit ? formatCurrency(r.debit) : '-'}</td>
        <td class="text-right">${r.credit ? formatCurrency(r.credit) : '-'}</td>
        <td>${escapeHtml(r.outcome)}</td><td style="font-size:11px">${escapeHtml(r.reason || '')}</td></tr>`).join('');
    return `
        <div class="table-container" style="padding:14px">
            <h4 style="margin:0 0 8px">2 — Check the column mapping</h4>
            <div class="filter-bar" style="align-items:flex-end;flex-wrap:wrap">
                ${field('date', 'Date')}${field('value_date', 'Value date')}${field('reference_no', 'Reference')}
                ${field('description', 'Particulars')}${field('counterparty_name', 'Counterparty')}
                ${field('debit', 'Debit / money out')}${field('credit', 'Credit / money in')}${field('balance', 'Balance')}
                ${p.sheets && p.sheets.length > 1 ? `<div class="form-group"><label>Sheet</label>
                    <select class="form-control" onchange="bcSetSheet(this.value)">${p.sheets.map(sh => `<option${sh === p.sheet ? ' selected' : ''}>${escapeHtml(sh)}</option>`).join('')}</select></div>` : ''}
                <div class="form-group"><label>Header row</label>
                    <input type="number" class="form-control" style="width:90px" value="${p.header_row}" onchange="bcSetHeaderRow(this.value)"></div>
            </div>
            <div class="summary-cards" style="grid-template-columns:repeat(auto-fit,minmax(160px,1fr));margin:10px 0">
                <div class="summary-card" style="margin:0;padding:10px"><span class="label">Lines</span><span class="value" style="font-size:17px">${s.lines || 0}</span></div>
                <div class="summary-card card-success" style="margin:0;padding:10px"><span class="label">Ready to import</span><span class="value" style="font-size:17px">${s.importable || 0}</span></div>
                <div class="summary-card card-warning" style="margin:0;padding:10px"><span class="label">Duplicates (skipped)</span><span class="value" style="font-size:17px">${s.duplicate || 0}</span></div>
                <div class="summary-card card-danger" style="margin:0;padding:10px"><span class="label">Flagged</span><span class="value" style="font-size:17px">${s.flagged || 0}</span></div>
                <div class="summary-card" style="margin:0;padding:10px"><span class="label">Statement closing</span><span class="value" style="font-size:17px">${s.statement_closing == null ? '—' : formatCurrency(s.statement_closing)}</span></div>
            </div>
            <button class="btn btn-success btn-sm" onclick="bcCommitImport()" ${s.importable ? '' : 'disabled'}>✅ Import ${s.importable || 0} line(s)</button>
            <span style="font-size:11px;color:var(--text-light);margin-left:8px">Existing rows are never edited or deleted. Imported rows are marked “pending verification”.</span>
            <div class="table-container" style="margin-top:10px;max-height:46vh;overflow:auto">
                <table><thead><tr><th>Line</th><th>Date</th><th>Reference</th><th>Particulars</th>
                    <th class="text-right">Debit</th><th class="text-right">Credit</th><th>Outcome</th><th>Reason</th></tr></thead>
                    <tbody>${rows || '<tr><td colspan="8" style="text-align:center;padding:16px;color:var(--text-light)">No data rows found. Check the header row and the column mapping.</td></tr>'}</tbody></table>
            </div>
        </div>`;
}

async function bcPickFile() {
    const accountId = document.getElementById('bcImpAccount')?.value;
    if (!accountId) { showToast('Select the bank account first', 'warning'); return; }
    const res = await window.api.pickBankStatement({ account_id: accountId, date_mode: document.getElementById('bcImpDateMode')?.value || 'keep' });
    if (!res || res.canceled) return;
    if (!res.success) { showToast(res.error || 'Could not read the file', 'error'); return; }
    bcState().account_id = accountId;
    bcState().preview = bcPayload(res);
    bcState().src = { file_path: undefined, csv_text: undefined };
    // The desktop picker keeps the path in main; ask it again on re-preview by
    // keeping the file name and re-picking is not needed because main stores it
    // per preview call. We store the returned path when the app provides one.
    if (res.file_path) bcState().src.file_path = res.file_path;
    await bcRenderImport();
    await bcRefreshPreview();
}

async function bcRefreshPreview(extra) {
    const accountId = document.getElementById('bcImpAccount')?.value || bcState().account_id;
    const src = bcState().src || {};
    const params = Object.assign({
        account_id: accountId || undefined,
        date_mode: document.getElementById('bcImpDateMode')?.value || 'keep',
        sheet: bcState().sheet,
        header_row: Number.isInteger(bcState().header_row) ? bcState().header_row : undefined,
        mapping: bcState().mapping
    }, src, extra || {});
    const res = await window.api.previewBankStatement(params);
    const data = bcPayload(res);
    if (!data || !data.success) { showToast((data && data.error) || (res && res.error) || 'Could not read the statement', 'error'); return; }
    bcState().preview = data;
    bcState().account_id = accountId || '';
    bcState().mapping = data.mapping;
    bcState().header_row = data.header_row;
    bcState().sheet = data.sheet;
    const box = document.getElementById('bcPreviewBox');
    if (box) box.innerHTML = bcPreviewHtml(data);
}

async function bcPreviewPasted() {
    const text = document.getElementById('bcImpCsv')?.value || '';
    if (!text.trim()) { showToast('Paste the statement text first', 'warning'); return; }
    const accountId = document.getElementById('bcImpAccount')?.value;
    if (!accountId) { showToast('Select the bank account first', 'warning'); return; }
    bcState().src = { csv_text: text, file_name: 'pasted.csv' };
    bcState().mapping = null;
    bcState().header_row = undefined;
    bcState().sheet = undefined;
    await bcRefreshPreview();
}

async function bcSetMapping(key, value) {
    const mapping = Object.assign({}, bcState().mapping || {});
    mapping[key] = Number(value);
    bcState().mapping = mapping;
    await bcRefreshPreview();
}

async function bcSetSheet(sheet) {
    bcState().sheet = sheet;
    bcState().header_row = undefined;
    await bcRefreshPreview();
}

async function bcSetHeaderRow(value) {
    bcState().header_row = Number(value);
    await bcRefreshPreview();
}

async function bcCommitImport() {
    if (bcState().busy) return;
    const p = bcState().preview;
    if (!p || !p.success) { showToast('Preview the statement first', 'warning'); return; }
    const n = (p.summary || {}).importable || 0;
    if (!n) { showToast('Nothing to import', 'warning'); return; }
    if (!confirm(`Import ${n} line(s) into ${p.account ? p.account.bank_name : 'this account'}?\n\n` +
        `Existing rows are not changed. Duplicate and flagged lines are recorded, not imported.`)) return;
    bcState().busy = true;
    try {
        const res = await window.api.commitBankStatement(Object.assign({
            account_id: p.account_id,
            date_mode: document.getElementById('bcImpDateMode')?.value || 'keep',
            sheet: p.sheet,
            header_row: p.header_row,
            mapping: p.mapping
        }, bcState().src || {}));
        if (!res || !res.success) { showToast((res && res.error) || 'Import failed', 'error'); return; }
        showToast(`✅ Imported ${res.imported} line(s). ${res.skipped} duplicate, ${res.flagged} flagged.`);
        bcState().preview = null;
        bcState().src = null;
        bcState().mapping = null;
        await bcRenderImport();
    } finally {
        bcState().busy = false;
    }
}

// ── Reconciliation ─────────────────────────────────────────────────────────
async function bcRenderReconcile() {
    const accounts = await bcAccounts();
    const batchesRes = await window.api.getBankImportBatches({ account_id: bcState().account_id || undefined });
    const batches = (batchesRes && batchesRes.success) ? (batchesRes.data || []) : [];
    const batchSelect = `<div class="form-group"><label>Statement batch</label>
        <select class="form-control" id="bcBatch">
            <option value="">All statement lines on this account</option>
            ${batches.map(b => `<option value="${b.id}"${String(bcState().batch_id) === String(b.id) ? ' selected' : ''}>#${b.id} · ${escapeHtml(b.source_file || '')} (${b.rows_imported} rows)</option>`).join('')}
        </select></div>`;
    const runsRes = await window.api.getBankReconRuns({ account_id: bcState().account_id || undefined });
    const runs = (runsRes && runsRes.success) ? (runsRes.data || []) : [];
    const runRows = runs.map(r => `<tr>
        <td>#${r.id}</td><td>${escapeHtml(r.account_name || '')}</td>
        <td>${escapeHtml(r.period_from || '—')} → ${escapeHtml(r.period_to || '—')}</td>
        <td class="text-right">${r.matched_count}</td><td class="text-right">${r.partial_count}</td>
        <td class="text-right">${r.unmatched_count}</td>
        <td class="text-right">${r.difference == null ? '—' : formatCurrency(r.difference)}</td>
        <td>${escapeHtml(r.status)}</td>
        <td><button class="btn btn-secondary btn-sm" onclick="bcOpenRun(${r.id})">Open</button></td></tr>`).join('');

    const box = document.getElementById('bcBody');
    box.innerHTML = `
        <div class="table-container" style="padding:14px">
            <h4 style="margin:0 0 8px">Compare the bank statement with the book</h4>
            ${bcFilters(accounts, batchSelect)}
            <button class="btn btn-primary btn-sm" onclick="bcRunRecon()">✓ Run reconciliation</button>
            <p style="font-size:11px;color:var(--text-light);margin:8px 0 0">
                The run only sets match statuses. It never changes an amount to make the difference zero.
            </p>
        </div>
        <div id="bcReconBox" style="margin-top:12px">${bcState().recon ? bcReconHtml(bcState().recon) : ''}</div>
        <div class="table-container" style="margin-top:12px">
            <h4 style="margin:0 0 6px">Reconciliation runs</h4>
            <table><thead><tr><th>Run</th><th>Account</th><th>Period</th><th class="text-right">Matched</th>
                <th class="text-right">Partial</th><th class="text-right">Unmatched</th><th class="text-right">Difference</th>
                <th>Status</th><th></th></tr></thead>
            <tbody>${runRows || '<tr><td colspan="9" style="text-align:center;padding:16px;color:var(--text-light)">No reconciliation run yet</td></tr>'}</tbody></table>
        </div>`;
}

function bcReconHtml(rec) {
    const c = rec.counts || {};
    const t = rec.totals || {};
    const rows = (rec.lines || []).map(l => `<tr>
        <td>${escapeHtml(l.date || '—')}</td>
        <td>${escapeHtml(l.source)}</td>
        <td>${escapeHtml(l.reference_no || '')}</td>
        <td>${escapeHtml(l.description || '')}</td>
        <td class="text-right">${l.debit ? formatCurrency(l.debit) : '-'}</td>
        <td class="text-right">${l.credit ? formatCurrency(l.credit) : '-'}</td>
        <td><span class="badge ${BC_STATUS_BADGE[l.status] || 'badge-secondary'}">${escapeHtml(l.status)}</span></td>
        <td style="font-size:11px">${escapeHtml(l.reason || '')}</td>
        <td>${l.match_id || l.bank_txn_id || l.statement_line_id ? `
            <button class="btn btn-success btn-sm" onclick="bcMark(${l.match_id || 'null'}, ${l.statement_line_id || 'null'}, 'reconciled')" title="Reconciled">✓</button>
            <button class="btn btn-info btn-sm" onclick="bcMark(${l.match_id || 'null'}, ${l.statement_line_id || 'null'}, 'reviewed')" title="Reviewed">👁</button>
            <button class="btn btn-danger btn-sm" onclick="bcMark(${l.match_id || 'null'}, ${l.statement_line_id || 'null'}, 'discrepancy')" title="Discrepancy">!</button>` : ''}</td>
    </tr>`).join('');
    return `<div class="table-container" style="padding:14px">
        <div class="summary-cards" style="grid-template-columns:repeat(auto-fit,minmax(150px,1fr));margin:0 0 10px">
            <div class="summary-card card-success" style="margin:0;padding:10px"><span class="label">Matched</span><span class="value" style="font-size:17px">${c.matched || 0}</span></div>
            <div class="summary-card card-warning" style="margin:0;padding:10px"><span class="label">Partial</span><span class="value" style="font-size:17px">${c.partially_matched || 0}</span></div>
            <div class="summary-card card-danger" style="margin:0;padding:10px"><span class="label">Unmatched</span><span class="value" style="font-size:17px">${c.unmatched || 0}</span></div>
            <div class="summary-card" style="margin:0;padding:10px"><span class="label">Statement closing</span><span class="value" style="font-size:17px">${t.statement_closing == null ? 'not known' : formatCurrency(t.statement_closing)}</span></div>
            <div class="summary-card" style="margin:0;padding:10px"><span class="label">App closing</span><span class="value" style="font-size:17px">${formatCurrency(t.app_closing || 0)}</span></div>
            <div class="summary-card ${t.difference ? 'card-danger' : 'card-success'}" style="margin:0;padding:10px"><span class="label">Difference</span><span class="value" style="font-size:17px">${t.difference == null ? '—' : formatCurrency(t.difference)}</span></div>
        </div>
        ${rec.no_statement_lines ? `<p style="font-size:12px;margin:0 0 8px;color:var(--warning,#8a5a00)">
            ${escapeHtml(rec.note || 'No statement lines are stored for this account or batch.')}</p>` : ''}
        ${t.difference ? `<p style="font-size:12px;color:var(--danger);margin:0 0 8px">
            The difference is reported as found. Check the unmatched rows below; the app will not adjust a transaction to close the gap.</p>` : ''}
        ${rec.run_id ? `<div style="margin-bottom:8px">
            <button class="btn btn-success btn-sm" onclick="bcCloseRun(${rec.run_id}, 'reconciled')">Close as reconciled</button>
            <button class="btn btn-secondary btn-sm" onclick="bcCloseRun(${rec.run_id}, 'reviewed')">Close as reviewed</button>
            <span style="font-size:11px;color:var(--text-light);margin-left:8px">Run #${rec.run_id} saved</span></div>` : ''}
        <div class="table-container" style="max-height:52vh;overflow:auto">
            <table><thead><tr><th>Date</th><th>Source</th><th>Reference</th><th>Particulars</th>
                <th class="text-right">Debit</th><th class="text-right">Credit</th><th>Status</th><th>Note</th><th></th></tr></thead>
            <tbody>${rows || '<tr><td colspan="9" style="text-align:center;padding:16px;color:var(--text-light)">Nothing to compare</td></tr>'}</tbody></table>
        </div>
    </div>`;
}

async function bcRunRecon() {
    const accountId = document.getElementById('bcAccount')?.value || bcState().account_id;
    if (!accountId) { showToast('Choose one bank account — reconciliation is always per account', 'warning'); return; }
    bcState().account_id = accountId;
    bcState().batch_id = document.getElementById('bcBatch')?.value || '';
    bcState().from = document.getElementById('bcFrom')?.value || '';
    bcState().to = document.getElementById('bcTo')?.value || '';
            const res = bcPayload(await window.api.runBankReconciliation({
            account_id: accountId,
            batch_id: bcState().batch_id || undefined,
            from_date: bcState().from || undefined,
            to_date: bcState().to || undefined,
            save: true
        }));
    if (!res || !res.success) { showToast((res && res.error) || 'Could not reconcile', 'error'); return; }
    bcState().recon = res;
    const run = res.run_id;
    if (run) {
        const saved = bcPayload(await window.api.getBankReconRun(run));
        if (saved && saved.success) {
            const byLine = new Map();
            for (const m of saved.matches || []) {
                if (m.statement_line_id) byLine.set(m.statement_line_id, m);
                else if (m.bank_txn_id) byLine.set('t' + m.bank_txn_id, m);
            }
            res.lines = (res.lines || []).map(l => {
                const m = l.statement_line_id ? byLine.get(l.statement_line_id) : byLine.get('t' + l.bank_txn_id);
                return m ? { ...l, match_id: m.id } : l;
            });
        }
    }
    document.getElementById('bcReconBox').innerHTML = bcReconHtml(res);
    if (res.no_statement_lines) {
        showToast('Saved the run, but there were no statement lines to match.', 'warning');
        return;
    }
    showToast(`Reconciliation saved: ${(res.counts || {}).matched || 0} matched, ${(res.counts || {}).unmatched || 0} unmatched`);
}

async function bcMark(matchId, lineId, status) {
    const res = await window.api.confirmBankReconMatch({
        match_id: matchId || undefined,
        statement_line_id: matchId ? undefined : lineId || undefined,
        status
    });
    if (!res || !res.success) { showToast((res && res.error) || 'Could not save the match', 'error'); return; }
    showToast(`✅ Marked ${status.replace('_', ' ')}`);
    await bcRenderReconcile();
}

async function bcCloseRun(runId, status) {
    const res = await window.api.closeBankReconRun({ run_id: runId, status });
    if (!res || !res.success) { showToast((res && res.error) || 'Could not close the run', 'error'); return; }
    showToast(`✅ Run #${runId} closed as ${status}`);
    await bcRenderReconcile();
}

async function bcOpenRun(runId) {
    const res = bcPayload(await window.api.getBankReconRun(runId));
    if (!res || !res.success) { showToast((res && res.error) || 'Run not found', 'error'); return; }
    const rec = {
        run_id: res.run.id,
        counts: {
            matched: res.run.matched_count, partially_matched: res.run.partial_count,
            unmatched: res.run.unmatched_count, reviewed: res.run.reviewed_count, reconciled: res.run.reconciled_count
        },
        totals: {
            statement_closing: res.run.statement_closing, app_closing: res.run.app_closing,
            difference: res.run.difference
        },
        lines: (res.matches || []).map(m => ({
            date: m.date, source: m.statement_line_id ? 'Statement' : 'Book',
            reference_no: m.reference_no, description: m.description,
            debit: m.statement_debit, credit: m.statement_credit,
            status: m.status, reason: m.remarks, match_id: m.id
        }))
    };
    bcState().recon = rec;
    const box = document.getElementById('bcReconBox');
    if (box) box.innerHTML = bcReconHtml(rec);
    if (box) box.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// ── Reports ────────────────────────────────────────────────────────────────
async function bcRenderReports() {
    const accounts = await bcAccounts();
    const picker = `<div class="form-group" style="min-width:230px"><label>Report</label>
        <select class="form-control" id="bcReportPick">
            ${BC_REPORTS.map(([key, label]) => `<option value="${key}"${bcState().report === key ? ' selected' : ''}>${label}</option>`).join('')}
        </select></div>`;
    const data = bcState().reportData && bcState().reportData.report === bcState().report ? bcState().reportData : null;
    document.getElementById('bcBody').innerHTML = `
        ${bcFilters(accounts, picker)}
        <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:10px">
            <button class="btn btn-secondary btn-sm" onclick="bcPrintReport()">🖨 Print</button>
            <button class="btn btn-secondary btn-sm" onclick="bcPdfReport()">📄 PDF</button>
            <button class="btn btn-secondary btn-sm" onclick="bcExcelReport()">⬇ Excel</button>
        </div>
        <div id="bcReportBox" style="margin-top:4px">${data ? bcReportHtml(data) : '<div class="table-container" style="padding:16px;color:var(--text-light)">Pick a report and press Apply.</div>'}</div>`;
    await bcLoadReport();
}

function bcReportHtml(rep) {
    const cols = rep.columns || [];
    const rows = (rep.rows || []).map(r => `<tr>${cols.map(c => {
        const v = r[c.key];
        if (c.type === 'money') return `<td class="text-right">${v == null || v === '' ? '-' : formatCurrency(v)}</td>`;
        return `<td style="text-align:${c.align === 'right' ? 'right' : 'left'}">${escapeHtml(v == null ? '' : v)}</td>`;
    }).join('')}</tr>`).join('');
    const totals = rep.totals ? `<tfoot><tr style="font-weight:700"><td>TOTALS</td>${cols.slice(1).map(c =>
        `<td style="text-align:${c.align === 'right' ? 'right' : 'left'}">${c.type === 'money' && rep.totals[c.key] != null ? formatCurrency(rep.totals[c.key]) : escapeHtml(rep.totals[c.key] == null ? '' : rep.totals[c.key])}</td>`).join('')}</tr></tfoot>` : '';
    return `<div class="table-container">
        <h4 style="margin:0 0 6px">${escapeHtml(rep.title)}</h4>
        <table><thead><tr>${cols.map(c => `<th style="text-align:${c.align === 'right' ? 'right' : 'left'}">${escapeHtml(c.label)}</th>`).join('')}</tr></thead>
        <tbody>${rows || `<tr><td colspan="${cols.length || 1}" style="text-align:center;padding:16px;color:var(--text-light)">No records for these filters</td></tr>`}</tbody>
        ${totals}</table>
        ${rep.notes ? `<p style="font-size:11px;color:var(--text-light);margin:8px 0 0">${escapeHtml(rep.notes)}</p>` : ''}
    </div>`;
}

async function bcLoadReport() {
    const params = {
        report: bcState().report,
        account_id: bcState().account_id || undefined,
        from_date: bcState().from || undefined,
        to_date: bcState().to || undefined
    };
    const res = bcPayload(await window.api.getBankReport(params));
    if (!res || !res.success) {
        // Say it inside the report area too, so the page never looks empty.
        const box0 = document.getElementById('bcReportBox');
        if (box0) box0.innerHTML = `<div class="table-container" style="padding:16px">
            <p style="font-size:12px;margin:0;color:var(--danger)">${escapeHtml((res && res.error) || 'Could not load the report')}</p>
            ${bcState().report === 'reconciliation_statement' ? '<p style="font-size:12px;margin:8px 0 0">Pick one bank account above, then press Apply. Reconciliation is always for one account.</p>' : ''}
        </div>`;
        bcState().reportData = null;
        return;
    }
    bcState().reportData = res;
    const box = document.getElementById('bcReportBox');
    if (box) box.innerHTML = bcReportHtml(res);
}

function bcReportParams() {
    return {
        report: bcState().report,
        account_id: bcState().account_id || undefined,
        from_date: bcState().from || undefined,
        to_date: bcState().to || undefined
    };
}

async function bcReportSettings() {
    if (typeof _settingsCache !== 'undefined' && _settingsCache) return _settingsCache;
    if (window._settingsCache) return window._settingsCache;
    if (typeof getSettingsCached === 'function') {
        try { return (await getSettingsCached()) || {}; } catch (e) { /* print anyway */ }
    }
    return {};
}

function bcBuildReportHtml(settingsIn) {
    const rep = bcState().reportData;
    if (!rep) return '';
    const settings = settingsIn || (typeof _settingsCache !== 'undefined' && _settingsCache) || window._settingsCache || {};
    const money = (v) => (v == null || v === '' ? '' : formatCurrency(v));
    const head = (rep.columns || []).map(c => `<th style="text-align:${c.align === 'right' ? 'right' : 'left'}">${escapeHtml(c.label)}</th>`).join('');
    const body = (rep.rows || []).map(r => `<tr>${(rep.columns || []).map(c => {
        const v = r[c.key];
        if (c.type === 'money') return `<td style="text-align:right">${v ? money(v) : '-'}</td>`;
        return `<td style="text-align:${c.align === 'right' ? 'right' : 'left'}">${escapeHtml(v == null ? '' : v)}</td>`;
    }).join('')}</tr>`).join('');
    const f = rep.filters || {};
    const accountLabel = bcState().account_name
        || (f.account_id ? ('Account #' + f.account_id) : 'All bank accounts');
    const period = (f.from_date || f.to_date)
        ? `${f.from_date || 'beginning'} to ${f.to_date || 'today'}`
        : 'All dates';
    const totals = rep.totals ? `<tfoot><tr><td><strong>TOTALS</strong></td>${(rep.columns || []).slice(1).map(c =>
        `<td style="text-align:${c.align === 'right' ? 'right' : 'left'}">${c.type === 'money' && rep.totals[c.key] != null
            ? formatCurrency(rep.totals[c.key]) : escapeHtml(rep.totals[c.key] == null ? '' : rep.totals[c.key])}</td>`).join('')}</tr></tfoot>` : '';
    return `<div class="header"><h1>${escapeHtml(settings.business_name || 'Prarambha Account & Stock Management')}</h1>
        <h2>${escapeHtml(rep.title)}</h2>
        <div style="font-size:12px">${escapeHtml(accountLabel)} · ${escapeHtml(period)}</div></div>
        <table><thead><tr>${head}</tr></thead><tbody>${body}</tbody>${totals}</table>
        ${rep.notes ? `<p style="font-size:11px">${escapeHtml(rep.notes)}</p>` : ''}
        <div class="footer"><div>Printed: ${new Date().toLocaleDateString('en-IN')}</div><div class="signature">Authorized Signature</div></div>`;
}

async function bcPrintReport() {
    if (!bcState().reportData || !(bcState().reportData.rows || []).length) { showToast('Load a report with data first', 'warning'); return; }
    await printHTML(bcBuildReportHtml(await bcReportSettings()));
}

async function bcPdfReport() {
    if (!bcState().reportData || !(bcState().reportData.rows || []).length) { showToast('Load a report with data first', 'warning'); return; }
    await window.api.printToPDF({ html: bcBuildReportHtml(await bcReportSettings()) });
}

async function bcExcelReport() {
    if (window.api && typeof window.api.exportBankReport === 'function') {
        const res = await window.api.exportBankReport(bcReportParams());
        if (res && res.success) { showToast('✅ Saved: ' + (res.filePath || '')); return; }
        if (res && res.canceled) return;
        showToast((res && res.error) || 'Export failed', 'error');
        return;
    }
    try {
        const headers = { 'Content-Type': 'application/json' };
        const token = localStorage.getItem('auth_token') || sessionStorage.getItem('auth_token');
        if (token) headers['Authorization'] = 'Bearer ' + token;
        const res = await fetch('/api/bank/report/export', { method: 'POST', headers, body: JSON.stringify(bcReportParams()), credentials: 'include' });
        if (!res.ok) { showToast('Export failed (HTTP ' + res.status + ')', 'error'); return; }
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url; a.download = `Bank_Report_${bcState().report}.xlsx`;
        document.body.appendChild(a); a.click(); a.remove();
        URL.revokeObjectURL(url);
    } catch (err) {
        showToast('Export failed: ' + err.message, 'error');
    }
}

// ── Categories ─────────────────────────────────────────────────────────────
function bcDirectionLabel(value) {
    return value === 'credit' ? 'Money in only' : value === 'debit' ? 'Money out only' : 'Both';
}

async function bcRenderCategories() {
    const res = await window.api.getBankCategories({ include_inactive: true });
    const rows = (res && res.success) ? (res.data || []) : [];
    document.getElementById('bcBody').innerHTML = `
        <div class="table-container" style="padding:14px">
            <h4 style="margin:0 0 8px">Bank transaction categories</h4>
            <div class="filter-bar" style="align-items:flex-end">
                <div class="form-group" style="min-width:220px"><label>New category</label>
                    <input type="text" class="form-control" id="bcCatName" placeholder="e.g. Milk Chilling Charge"></div>
                <div class="form-group"><label>Direction</label>
                    <select class="form-control" id="bcCatDir">
                        <option value="both">Both</option><option value="credit">Money in only</option><option value="debit">Money out only</option>
                    </select></div>
                <div class="form-group"><label>&nbsp;</label><button class="btn btn-primary btn-sm" onclick="bcAddCategory()">+ Add</button></div>
            </div>
        </div>
        <div class="table-container" style="margin-top:12px">
            <table><thead><tr><th>Category</th><th>Direction</th><th>Status</th><th>Rows using it</th></tr></thead>
            <tbody>${rows.map(c => `<tr><td>${escapeHtml(c.name)}</td>                <td>${escapeHtml(bcDirectionLabel(c.direction))}</td>
                <td>${c.is_active ? '<span class="badge badge-success">Active</span>' : '<span class="badge badge-secondary">Inactive</span>'}</td>
                <td>${c.usage == null ? '' : c.usage}</td></tr>`).join('') ||
                '<tr><td colspan="4" style="text-align:center;padding:16px;color:var(--text-light)">No categories</td></tr>'}</tbody></table>
        </div>`;
}

async function bcAddCategory() {
    const name = document.getElementById('bcCatName')?.value || '';
    const direction = document.getElementById('bcCatDir')?.value || 'both';
    if (!name.trim()) { showToast('Enter a category name', 'warning'); return; }
    const res = await window.api.saveBankCategory({ name, direction });
    if (!res || !res.success) { showToast((res && res.error) || 'Could not save', 'error'); return; }
    showToast('✅ Category added');
    await bcRenderCategories();
}

window.renderBankCentre = renderBankCentre;
window.bcSwitchTab = bcSwitchTab;
window.bcToggleReveal = bcToggleReveal;
window.bcApplyFilters = bcApplyFilters;
window.bcPickFile = bcPickFile;
window.bcPreviewPasted = bcPreviewPasted;
window.bcSetMapping = bcSetMapping;
window.bcSetSheet = bcSetSheet;
window.bcSetHeaderRow = bcSetHeaderRow;
window.bcCommitImport = bcCommitImport;
window.bcRunRecon = bcRunRecon;
window.bcMark = bcMark;
window.bcCloseRun = bcCloseRun;
window.bcOpenRun = bcOpenRun;
window.bcPrintReport = bcPrintReport;
window.bcPdfReport = bcPdfReport;
window.bcExcelReport = bcExcelReport;
window.bcAddCategory = bcAddCategory;
