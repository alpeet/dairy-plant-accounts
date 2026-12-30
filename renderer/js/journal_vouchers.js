/**
 * Journal Vouchers & Chart of Accounts (Sprint 1)
 * ===============================================
 * Manual double-entry vouchers with draft → approved → posted → reversal
 * workflow, plus a configurable Chart of Accounts. Only posted vouchers are
 * included in the derived General Ledger reports (Trial Balance, Balance
 * Sheet, Cash Flow). Posted vouchers are never edited or deleted.
 */

const JV_STATE = {
    tab: 'vouchers',
    accounts: [],
    register: null,
    filters: { from_date: '', to_date: '', status: '', account_id: '', search: '' },
    editing: null,
    viewing: null,
    accountForm: null
};

const JV_STATUS_LABEL = { draft: 'Draft', approved: 'Approved', posted: 'Posted', cancelled: 'Cancelled' };

function jvEsc(v) {
    return (typeof escapeHtml === 'function') ? escapeHtml(String(v == null ? '' : v)) : String(v == null ? '' : v);
}
function jvMoney(v) {
    return (typeof formatCurrency === 'function') ? formatCurrency(Number(v) || 0) : 'Rs ' + (Number(v) || 0).toFixed(2);
}
function jvUnpack(res) {
    return res && res.success ? res.data : (res && res.data !== undefined ? res.data : null);
}
function jvToast(msg, type) {
    if (typeof showToast === 'function') showToast(msg, type || 'success');
}
function jvBadge(status) {
    const colors = { draft: '#6b7280', approved: '#b45309', posted: '#1a7f37', cancelled: '#b91c1c' };
    return `<span style="display:inline-block;padding:2px 8px;border-radius:10px;font-size:11px;color:#fff;background:${colors[status] || '#6b7280'}">${jvEsc(JV_STATUS_LABEL[status] || status)}</span>`;
}

// ── Data loading ─────────────────────────────────────────────────────────────

async function renderJournalVouchersPage() {
    const c = document.getElementById('page-journal-vouchers');
    if (!c) return;
    c.innerHTML = '<div style="padding:40px;text-align:center">Loading journal vouchers...</div>';
    await jvLoadAccounts();
    await jvLoadRegister();
    jvDrawPage();
}
window.renderJournalVouchersPage = renderJournalVouchersPage;

async function jvLoadAccounts() {
    try {
        const res = await window.api.getJournalAccounts({ include_inactive: true });
        const data = jvUnpack(res);
        JV_STATE.accounts = Array.isArray(data) ? data : [];
    } catch (e) { JV_STATE.accounts = []; }
}

async function jvLoadRegister() {
    try {
        const res = await window.api.getJournalRegister({ ...JV_STATE.filters, limit: 300 });
        JV_STATE.register = jvUnpack(res);
    } catch (e) { JV_STATE.register = null; }
}

// ── Page shell ───────────────────────────────────────────────────────────────

function jvDrawPage() {
    const c = document.getElementById('page-journal-vouchers');
    if (!c) return;
    if (!c.dataset.jvBound) {
        c.dataset.jvBound = '1';
    }
    c.innerHTML = `
        <div class="card" style="margin-bottom:14px">
            <div style="padding:12px 16px;display:flex;gap:8px;flex-wrap:wrap;align-items:center">
                <button class="btn ${JV_STATE.tab === 'vouchers' ? 'btn-primary' : 'btn-secondary'}" onclick="jvSetTab('vouchers')">Journal Vouchers</button>
                <button class="btn ${JV_STATE.tab === 'accounts' ? 'btn-primary' : 'btn-secondary'}" onclick="jvSetTab('accounts')">Chart of Accounts</button>
                <span style="flex:1"></span>
                ${JV_STATE.tab === 'vouchers'
                    ? '<button class="btn btn-primary" onclick="jvOpenForm()">+ New Journal Voucher</button>'
                    : '<button class="btn btn-primary" onclick="jvOpenAccountForm()">+ New Account</button>'}
            </div>
        </div>
        <div id="jvBody">${JV_STATE.tab === 'vouchers' ? jvVouchersHtml() : jvAccountsHtml()}</div>`;
    if (JV_STATE.tab === 'vouchers' && JV_STATE.editing) jvCalcTotals();
}

window.jvSetTab = function (tab) {
    JV_STATE.tab = tab;
    JV_STATE.editing = null;
    JV_STATE.viewing = null;
    JV_STATE.accountForm = null;
    jvDrawPage();
};

// ── Vouchers tab ─────────────────────────────────────────────────────────────

function jvAccountOptions(selectedId) {
    const sel = Number(selectedId) || 0;
    const list = JV_STATE.accounts.filter(a => a.active || Number(a.id) === sel);
    const byType = {};
    for (const a of list) { (byType[a.type] = byType[a.type] || []).push(a); }
    let html = '<option value="">— Select account —</option>';
    for (const type of Object.keys(byType)) {
        html += `<optgroup label="${jvEsc(type.charAt(0).toUpperCase() + type.slice(1))}">`
            + byType[type].map(a => `<option value="${a.id}" ${Number(a.id) === sel ? 'selected' : ''}>${jvEsc(a.code)} — ${jvEsc(a.name)}</option>`).join('')
            + '</optgroup>';
    }
    return html;
}

function jvLineRow(line) {
    const l = line || {};
    return `<tr class="jv-line">
        <td><select class="form-control jv-acct">${jvAccountOptions(l.account_id)}</select></td>
        <td><input class="form-control jv-lnar" value="${jvEsc(l.narration || '')}" placeholder="Line narration (optional)"></td>
        <td><input class="form-control jv-dr" type="number" step="0.01" min="0" style="width:120px" value="${l.debit ? l.debit : ''}" oninput="jvCalcTotals()"></td>
        <td><input class="form-control jv-cr" type="number" step="0.01" min="0" style="width:120px" value="${l.credit ? l.credit : ''}" oninput="jvCalcTotals()"></td>
        <td><button class="btn btn-danger btn-sm" onclick="jvRemoveLine(this)" title="Remove line">×</button></td>
    </tr>`;
}

function jvFormHtml() {
    const v = JV_STATE.editing || {};
    const lines = (v.lines && v.lines.length) ? v.lines : [{}, {}];
    return `
        <div class="card" id="jvForm">
            <div class="card-header"><h2>${v.id ? 'Edit Draft ' + jvEsc(v.voucher_no) : 'New Journal Voucher'}</h2>
                <span style="font-size:12px;color:var(--text-light)">Debit must equal credit. Saving keeps the voucher as a draft.</span></div>
            <div style="padding:14px;display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:10px">
                <div class="form-group"><label>Date (BS)</label><input class="form-control" id="jvDate" value="${jvEsc(v.date || '')}" placeholder="2083-04-01"></div>
                <div class="form-group"><label>Reference No</label><input class="form-control" id="jvRef" value="${jvEsc(v.reference_no || '')}" placeholder="Optional reference"></div>
                <div class="form-group" style="grid-column:1/-1"><label>Narration</label><input class="form-control" id="jvNarration" value="${jvEsc(v.narration || '')}" placeholder="What this voucher records"></div>
            </div>
            <div style="padding:0 14px" class="table-container">
                <table>
                    <thead><tr><th style="min-width:240px">Account</th><th>Line Narration</th><th>Debit</th><th>Credit</th><th></th></tr></thead>
                    <tbody id="jvLines">${lines.map(jvLineRow).join('')}</tbody>
                </table>
            </div>
            <div style="padding:10px 14px;display:flex;gap:10px;align-items:center;flex-wrap:wrap">
                <button class="btn btn-secondary" onclick="jvAddLine()">+ Add Line</button>
                <span id="jvTotals" style="font-size:13px"></span>
            </div>
            <div style="padding:0 14px 16px;display:flex;gap:8px">
                <button class="btn btn-primary" onclick="jvSaveForm()">Save Draft</button>
                <button class="btn btn-secondary" onclick="jvCancelForm()">Cancel</button>
            </div>
        </div>`;
}

function jvDetailHtml(v) {
    const id = v.id;
    let actions = `<button class="btn btn-secondary btn-sm" onclick="jvCloseView()">Close</button>
        <button class="btn btn-secondary btn-sm" onclick="jvPrint(${id})">Print / PDF</button>`;
    if (v.status === 'draft') {
        actions = `<button class="btn btn-primary btn-sm" onclick="jvOpenForm(${id})">Edit</button>
            <button class="btn btn-primary btn-sm" onclick="jvApprove(${id})">Approve</button>
            <button class="btn btn-danger btn-sm" onclick="jvCancel(${id})">Cancel</button>` + actions;
    } else if (v.status === 'approved') {
        actions = `<button class="btn btn-primary btn-sm" onclick="jvPost(${id})">Post</button>
            <button class="btn btn-secondary btn-sm" onclick="jvReturn(${id})">Return for Correction</button>
            <button class="btn btn-danger btn-sm" onclick="jvCancel(${id})">Cancel</button>` + actions;
    } else if (v.status === 'posted') {
        actions = `<button class="btn btn-secondary btn-sm" onclick="jvReverse(${id})">Reverse</button>` + actions;
    }
    return `<div class="card" style="margin-bottom:14px">
        <div class="card-header">
            <h2>${jvEsc(v.voucher_no)} &nbsp; ${jvBadge(v.status)}</h2>
            <div style="display:flex;gap:6px;flex-wrap:wrap">${actions}</div>
        </div>
        <div style="padding:14px">
            <p style="margin:0 0 6px">Date (BS): <strong>${jvEsc(v.date)}</strong> · Reference: ${jvEsc(v.reference_no || '—')} · Created by: ${jvEsc(v.created_by_name || '—')}</p>
            <p style="margin:0 0 6px">Narration: ${jvEsc(v.narration || '—')}</p>
            ${v.reversal_of ? `<p style="margin:0 0 6px">Reversal of voucher ID ${jvEsc(v.reversal_of)}</p>` : ''}
            ${v.review_note ? `<p style="margin:0 0 6px;color:#b45309">Returned for correction: ${jvEsc(v.review_note)}</p>` : ''}
            ${v.cancel_reason ? `<p style="margin:0 0 6px;color:#b91c1c">Cancellation reason: ${jvEsc(v.cancel_reason)}</p>` : ''}
            <div class="table-container"><table>
                <thead><tr><th>Code</th><th>Account</th><th>Narration</th><th class="text-right">Debit</th><th class="text-right">Credit</th></tr></thead>
                <tbody>${(v.lines || []).map(l => `<tr><td>${jvEsc(l.account_code)}</td><td>${jvEsc(l.account_name)}</td><td>${jvEsc(l.narration || '')}</td><td class="text-right">${l.debit ? jvMoney(l.debit) : ''}</td><td class="text-right">${l.credit ? jvMoney(l.credit) : ''}</td></tr>`).join('')}</tbody>
                <tfoot><tr><th colspan="3" class="text-right">Total</th><th class="text-right">${jvMoney(v.total_debit)}</th><th class="text-right">${jvMoney(v.total_credit)}</th></tr></tfoot>
            </table></div>
            <p style="margin:8px 0 0;font-size:12px;color:var(--text-light)">Approved by: ${jvEsc(v.approved_by_name || '—')} · Posted by: ${jvEsc(v.posted_by_name || '—')}</p>
        </div>
    </div>`;
}

function jvVouchersHtml() {
    if (JV_STATE.editing) return jvFormHtml();
    const r = JV_STATE.register || { vouchers: [], total_debit: 0, total_credit: 0, count: 0 };
    const f = JV_STATE.filters;
    const statusOpts = ['', 'draft', 'approved', 'posted', 'cancelled']
        .map(s => `<option value="${s}" ${f.status === s ? 'selected' : ''}>${s ? JV_STATUS_LABEL[s] : 'All statuses'}</option>`).join('');
    const acctOpts = '<option value="">All accounts</option>'
        + JV_STATE.accounts.map(a => `<option value="${a.id}" ${String(f.account_id) === String(a.id) ? 'selected' : ''}>${jvEsc(a.code)} — ${jvEsc(a.name)}</option>`).join('');
    const rows = (r.vouchers || []).map(v => `<tr>
        <td><strong>${jvEsc(v.voucher_no)}</strong></td>
        <td>${jvEsc(v.date)}</td>
        <td>${jvEsc(v.reference_no || '—')}</td>
        <td>${jvEsc(v.narration || '—')}</td>
        <td class="text-right">${jvMoney(v.total_debit)}</td>
        <td class="text-right">${jvMoney(v.total_credit)}</td>
        <td>${jvBadge(v.status)}</td>
        <td><button class="btn btn-secondary btn-sm" onclick="jvView(${v.id})">View</button></td>
    </tr>`).join('');
    return `${JV_STATE.viewing ? jvDetailHtml(JV_STATE.viewing) : ''}
        <div class="card" style="margin-bottom:14px">
            <div class="card-header"><h2>Journal Voucher Register</h2>
                <span style="font-size:12px;color:var(--text-light)">Only posted vouchers affect the Trial Balance and Balance Sheet</span></div>
            <div style="padding:14px;display:flex;gap:8px;flex-wrap:wrap;align-items:flex-end">
                <div class="form-group" style="margin:0"><label>From (BS)</label><input class="form-control" id="jvFrom" value="${jvEsc(f.from_date)}" placeholder="2083-04-01"></div>
                <div class="form-group" style="margin:0"><label>To (BS)</label><input class="form-control" id="jvTo" value="${jvEsc(f.to_date)}" placeholder="2083-12-32"></div>
                <div class="form-group" style="margin:0"><label>Status</label><select class="form-control" id="jvStatus">${statusOpts}</select></div>
                <div class="form-group" style="margin:0"><label>Account</label><select class="form-control" id="jvAccount">${acctOpts}</select></div>
                <div class="form-group" style="margin:0"><label>Search</label><input class="form-control" id="jvSearch" value="${jvEsc(f.search)}" placeholder="No, reference, narration"></div>
                <button class="btn btn-primary" onclick="jvApplyFilters()">Search</button>
                <button class="btn btn-secondary" onclick="jvClearFilters()">Clear</button>
            </div>
            <div style="padding:0 16px 12px;font-size:12px;color:var(--text-light)">${r.count || 0} voucher(s) · Total debit ${jvMoney(r.total_debit || 0)} · Total credit ${jvMoney(r.total_credit || 0)}</div>
        </div>
        <div class="card"><div class="table-container" style="padding:8px">
            ${rows ? `<table>
                <thead><tr><th>Voucher No</th><th>Date (BS)</th><th>Reference</th><th>Narration</th><th class="text-right">Debit</th><th class="text-right">Credit</th><th>Status</th><th></th></tr></thead>
                <tbody>${rows}</tbody>
            </table>` : '<div style="padding:20px;color:var(--text-light)">No journal vouchers found.</div>'}
        </div></div>`;
}

// ── Voucher actions ──────────────────────────────────────────────────────────

window.jvOpenForm = async function (id) {
    if (id) {
        const res = await window.api.getJournalVoucher(id);
        const v = jvUnpack(res);
        if (!v) { jvToast('Voucher not found', 'error'); return; }
        if (v.status !== 'draft') { jvToast('Only draft vouchers can be edited', 'error'); return; }
        JV_STATE.editing = v;
        JV_STATE.viewing = null;
    } else {
        JV_STATE.editing = { id: null, date: (typeof today === 'function' ? today() : ''), reference_no: '', narration: '', lines: [{}, {}] };
        JV_STATE.viewing = null;
    }
    JV_STATE.tab = 'vouchers';
    jvDrawPage();
};

window.jvCancelForm = function () {
    JV_STATE.editing = null;
    jvDrawPage();
};

window.jvAddLine = function () {
    const body = document.getElementById('jvLines');
    if (!body) return;
    body.insertAdjacentHTML('beforeend', jvLineRow({}));
    jvCalcTotals();
};

window.jvRemoveLine = function (btn) {
    const rows = document.querySelectorAll('#jvLines .jv-line');
    if (rows.length <= 2) { jvToast('A journal voucher needs at least two lines', 'error'); return; }
    const tr = btn.closest('tr');
    if (tr) tr.remove();
    jvCalcTotals();
};

window.jvCalcTotals = function () {
    const rows = [...document.querySelectorAll('#jvLines .jv-line')];
    let dr = 0, cr = 0;
    for (const row of rows) {
        dr += Number(row.querySelector('.jv-dr')?.value || 0);
        cr += Number(row.querySelector('.jv-cr')?.value || 0);
    }
    dr = Math.round(dr * 100) / 100;
    cr = Math.round(cr * 100) / 100;
    const diff = Math.round((dr - cr) * 100) / 100;
    const box = document.getElementById('jvTotals');
    if (box) box.innerHTML = `Total debit: <strong>${jvMoney(dr)}</strong> · Total credit: <strong>${jvMoney(cr)}</strong> · Difference: <strong style="color:${diff === 0 ? '#1a7f37' : '#b91c1c'}">${jvMoney(diff)}</strong>`;
};

window.jvSaveForm = async function () {
    const v = JV_STATE.editing || {};
    const payload = {
        date: document.getElementById('jvDate')?.value || '',
        reference_no: document.getElementById('jvRef')?.value || '',
        narration: document.getElementById('jvNarration')?.value || '',
        lines: [...document.querySelectorAll('#jvLines .jv-line')].map(row => ({
            account_id: Number(row.querySelector('.jv-acct')?.value || 0),
            narration: row.querySelector('.jv-lnar')?.value || '',
            debit: Number(row.querySelector('.jv-dr')?.value || 0),
            credit: Number(row.querySelector('.jv-cr')?.value || 0)
        }))
    };
    if (v.id) payload.id = v.id;
    const res = await window.api.saveJournalVoucher(payload);
    if (res && res.success) {
        jvToast('Journal voucher saved as draft');
        JV_STATE.editing = null;
        JV_STATE.viewing = jvUnpack(res);
        await jvLoadRegister();
        jvDrawPage();
    } else {
        jvToast('Error: ' + ((res && res.error) || 'Could not save the voucher'), 'error');
    }
};

function jvAfterAction(res, message) {
    if (res && res.success) {
        jvToast(message || 'Done');
        JV_STATE.viewing = jvUnpack(res) || null;
        return true;
    }
    jvToast('Error: ' + ((res && res.error) || 'Request failed'), 'error');
    return false;
}

window.jvView = async function (id) {
    const res = await window.api.getJournalVoucher(id);
    const v = jvUnpack(res);
    if (!v) { jvToast('Voucher not found', 'error'); return; }
    JV_STATE.viewing = v;
    JV_STATE.editing = null;
    JV_STATE.tab = 'vouchers';
    jvDrawPage();
};

window.jvCloseView = function () {
    JV_STATE.viewing = null;
    jvDrawPage();
};

window.jvApprove = async function (id) {
    if (!window.confirm('Approve this journal voucher?')) return;
    const res = await window.api.approveJournalVoucher(id);
    if (jvAfterAction(res, 'Voucher approved')) { await jvLoadRegister(); jvDrawPage(); }
};

window.jvPost = async function (id) {
    if (!window.confirm('Post this voucher? Posted vouchers affect the Trial Balance and Balance Sheet and cannot be edited or deleted.')) return;
    const res = await window.api.postJournalVoucher(id);
    if (jvAfterAction(res, 'Voucher posted')) { await jvLoadRegister(); jvDrawPage(); }
};

window.jvReturn = async function (id) {
    const reason = window.prompt('Reason for returning this voucher for correction (min 3 characters):');
    if (reason == null) return;
    const res = await window.api.returnJournalVoucher({ id, reason });
    if (jvAfterAction(res, 'Voucher returned to draft')) { await jvLoadRegister(); jvDrawPage(); }
};

window.jvCancel = async function (id) {
    const reason = window.prompt('Reason for cancelling this voucher (min 3 characters). The voucher number is kept and never reused:');
    if (reason == null) return;
    const res = await window.api.cancelJournalVoucher({ id, reason });
    if (jvAfterAction(res, 'Voucher cancelled')) { await jvLoadRegister(); jvDrawPage(); }
};

window.jvReverse = async function (id) {
    const v = JV_STATE.viewing || {};
    const date = window.prompt('Reversal date (BS). Leave as shown to use the voucher date:', v.date || '');
    if (date == null) return;
    const reason = window.prompt('Reason for the reversal (optional):') || '';
    const res = await window.api.reverseJournalVoucher({ id, date, reason });
    if (jvAfterAction(res, 'Reversal voucher posted')) { await jvLoadRegister(); jvDrawPage(); }
};

window.jvApplyFilters = async function () {
    JV_STATE.filters = {
        from_date: document.getElementById('jvFrom')?.value || '',
        to_date: document.getElementById('jvTo')?.value || '',
        status: document.getElementById('jvStatus')?.value || '',
        account_id: document.getElementById('jvAccount')?.value || '',
        search: document.getElementById('jvSearch')?.value || ''
    };
    await jvLoadRegister();
    jvDrawPage();
};

window.jvClearFilters = async function () {
    JV_STATE.filters = { from_date: '', to_date: '', status: '', account_id: '', search: '' };
    await jvLoadRegister();
    jvDrawPage();
};

window.jvPrint = async function (id) {
    const res = await window.api.getJournalVoucher(id);
    const v = jvUnpack(res);
    if (!v) { jvToast('Voucher not found', 'error'); return; }
    const html = `<div style="font-family:Arial,sans-serif;padding:16px">
        <h2 style="margin:0 0 4px">Journal Voucher</h2>
        <p style="margin:0 0 10px"><strong>${jvEsc(v.voucher_no)}</strong> · Date (BS): ${jvEsc(v.date)} · Status: ${jvEsc(JV_STATUS_LABEL[v.status] || v.status)}</p>
        <p>Reference: ${jvEsc(v.reference_no || '—')}<br>Narration: ${jvEsc(v.narration || '—')}</p>
        <table style="width:100%;border-collapse:collapse" border="1" cellpadding="6">
            <thead><tr><th>Code</th><th>Account</th><th>Narration</th><th style="text-align:right">Debit</th><th style="text-align:right">Credit</th></tr></thead>
            <tbody>${(v.lines || []).map(l => `<tr><td>${jvEsc(l.account_code)}</td><td>${jvEsc(l.account_name)}</td><td>${jvEsc(l.narration || '')}</td><td style="text-align:right">${l.debit ? jvMoney(l.debit) : ''}</td><td style="text-align:right">${l.credit ? jvMoney(l.credit) : ''}</td></tr>`).join('')}</tbody>
            <tfoot><tr><th colspan="3" style="text-align:right">Total</th><th style="text-align:right">${jvMoney(v.total_debit)}</th><th style="text-align:right">${jvMoney(v.total_credit)}</th></tr></tfoot>
        </table>
        <p style="margin-top:12px">Created by: ${jvEsc(v.created_by_name || '—')} · Approved by: ${jvEsc(v.approved_by_name || '—')} · Posted by: ${jvEsc(v.posted_by_name || '—')}</p>
    </div>`;
    if (typeof printHTML === 'function') printHTML(html);
    else window.print();
};

// ── Chart of Accounts tab ────────────────────────────────────────────────────

function jvAccountsHtml() {
    const a = JV_STATE.accountForm;
    let form = '';
    if (a !== null) {
        const isEdit = !!a.id;
        form = `<div class="card" style="margin-bottom:14px">
            <div class="card-header"><h2>${isEdit ? 'Edit Account' : 'New Account'}</h2>
                ${a.is_system ? '<span style="font-size:12px;color:var(--text-light)">Standard account: code and type are locked</span>' : ''}</div>
            <div style="padding:14px;display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px">
                <div class="form-group"><label>Account Code</label><input class="form-control" id="jvaCode" value="${jvEsc(a.code || '')}" ${a.is_system ? 'readonly' : ''}></div>
                <div class="form-group"><label>Account Name</label><input class="form-control" id="jvaName" value="${jvEsc(a.name || '')}"></div>
                <div class="form-group"><label>Account Type</label><select class="form-control" id="jvaType" ${a.is_system ? 'disabled' : ''}>
                    ${['asset', 'liability', 'equity', 'income', 'expense'].map(t => `<option value="${t}" ${String(a.type || 'asset') === t ? 'selected' : ''}>${t.charAt(0).toUpperCase() + t.slice(1)}</option>`).join('')}
                </select></div>
                <div class="form-group"><label>Group</label><input class="form-control" id="jvaGroup" value="${jvEsc(a.group_name || '')}" placeholder="e.g. Current Assets"></div>
                <div class="form-group"><label>Status</label><select class="form-control" id="jvaActive">
                    <option value="1" ${Number(a.active) === 0 ? '' : 'selected'}>Active</option>
                    <option value="0" ${Number(a.active) === 0 ? 'selected' : ''}>Inactive</option>
                </select></div>
            </div>
            <div style="padding:0 14px 16px;display:flex;gap:8px">
                <button class="btn btn-primary" onclick="jvSaveAccountForm()">Save Account</button>
                <button class="btn btn-secondary" onclick="jvCloseAccountForm()">Cancel</button>
            </div>
        </div>`;
    }
    const rows = JV_STATE.accounts.map(x => `<tr>
        <td>${jvEsc(x.code)}</td>
        <td>${jvEsc(x.name)}${x.is_system ? ' <span style="font-size:11px;color:var(--text-light)">(standard)</span>' : ''}</td>
        <td>${jvEsc(x.type)}</td>
        <td>${jvEsc(x.group_name || '—')}</td>
        <td>${Number(x.active) ? 'Active' : 'Inactive'}</td>
        <td class="text-right">${Number(x.usage_count) || 0}</td>
        <td>
            <button class="btn btn-secondary btn-sm" onclick="jvEditAccount(${x.id})">Edit</button>
            ${x.is_system ? '' : `<button class="btn btn-danger btn-sm" onclick="jvDeleteAccount(${x.id})">Delete</button>`}
        </td>
    </tr>`).join('');
    return `${form}
        <div class="card">
            <div class="card-header"><h2>Chart of Accounts</h2>
                <span style="font-size:12px;color:var(--text-light)">Standard accounts use the codes of the General Ledger. An account with voucher lines cannot be deleted.</span></div>
            <div class="table-container" style="padding:8px">
                <table>
                    <thead><tr><th>Code</th><th>Name</th><th>Type</th><th>Group</th><th>Status</th><th class="text-right">Used in vouchers</th><th></th></tr></thead>
                    <tbody>${rows}</tbody>
                </table>
            </div>
        </div>`;
}

window.jvOpenAccountForm = function () {
    JV_STATE.accountForm = { id: null, code: '', name: '', type: 'expense', group_name: '', active: 1, is_system: 0 };
    JV_STATE.tab = 'accounts';
    jvDrawPage();
};

window.jvEditAccount = function (id) {
    const acct = JV_STATE.accounts.find(a => Number(a.id) === Number(id));
    if (!acct) { jvToast('Account not found', 'error'); return; }
    JV_STATE.accountForm = { ...acct };
    jvDrawPage();
};

window.jvCloseAccountForm = function () {
    JV_STATE.accountForm = null;
    jvDrawPage();
};

window.jvSaveAccountForm = async function () {
    const a = JV_STATE.accountForm || {};
    const payload = {
        code: document.getElementById('jvaCode')?.value || '',
        name: document.getElementById('jvaName')?.value || '',
        type: document.getElementById('jvaType')?.value || 'expense',
        group_name: document.getElementById('jvaGroup')?.value || '',
        active: Number(document.getElementById('jvaActive')?.value || 1)
    };
    if (a.id) payload.id = a.id;
    const res = await window.api.saveJournalAccount(payload);
    if (res && res.success) {
        jvToast('Account saved');
        JV_STATE.accountForm = null;
        await jvLoadAccounts();
        jvDrawPage();
    } else {
        jvToast('Error: ' + ((res && res.error) || 'Could not save the account'), 'error');
    }
};

window.jvDeleteAccount = async function (id) {
    if (!window.confirm('Delete this account? Accounts used in vouchers cannot be deleted; deactivate them instead.')) return;
    const res = await window.api.deleteJournalAccount(id);
    if (res && res.success) {
        jvToast('Account deleted');
        await jvLoadAccounts();
        jvDrawPage();
    } else {
        jvToast('Error: ' + ((res && res.error) || 'Could not delete the account'), 'error');
    }
};
