/**
 * Dairy Account Pro — mobile app (iPhone / PWA)
 * =============================================
 * A read-only client. It calls the /api/mobile/* endpoints, which are thin
 * wrappers over the SAME accounting operations the desktop uses, so every
 * balance and statement line is identical.
 *
 * Security: the login token lives ONLY in the httpOnly cookie the server sets.
 * Nothing here reads or writes localStorage / sessionStorage — there is no
 * token, password or accounting data in browser storage.
 */
(function () {
    'use strict';

    const API = '/api';

    const state = {
        user: null,
        view: 'home',
        sync: null,
        parties: [],
        party: null,
        partyStatement: null,
        receivables: null,
        payables: null,
        summary: null,
        filters: { from_date: '', to_date: '', milk_type: '', shift: '' },
        bank: null,
        searchTerm: '',
        searchTimer: null
    };

    const el = (id) => document.getElementById(id);

    // ── Helpers ─────────────────────────────────────────────
    function esc(value) {
        return String(value == null ? '' : value)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    function money(value) {
        const n = Number(value) || 0;
        try {
            return 'रु ' + n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        } catch (e) {
            return 'रु ' + n.toFixed(2);
        }
    }

    function qty(value) {
        const n = Number(value);
        if (!isFinite(n)) return '';
        return (Math.round(n * 100) / 100).toLocaleString('en-IN');
    }

    function shortDate(value) {
        return String(value || '');
    }

    async function post(path, body) {
        const response = await fetch(API + path, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body || {})
        });
        if (response.status === 401) {
            showLogin();
            throw new Error('Your session has ended. Please sign in again.');
        }
        let json = null;
        try { json = await response.json(); } catch (e) { /* handled below */ }
        if (!json) throw new Error('Server error (' + response.status + ')');
        if (!json.success) throw new Error(json.error || 'Request failed');
        return json.data;
    }

    function loadingHtml(text) {
        return '<div class="loading"><div class="spinner"></div>' + esc(text || 'Loading…') + '</div>';
    }

    function errorHtml(message) {
        return '<div class="error-box">' + esc(message) + '</div>';
    }

    // ── Views ───────────────────────────────────────────────
    function showLogin() {
        state.user = null;
        el('appView').hidden = true;
        el('loginView').hidden = false;
        el('loginError').hidden = true;
        setTimeout(function () { el('loginUsername').focus(); }, 50);
    }

    function showApp() {
        el('loginView').hidden = true;
        el('appView').hidden = false;
    }

    function setHeader(title, sub) {
        el('pageTitle').textContent = title;
        el('pageSub').textContent = sub || '';
        el('backBtn').hidden = state.view !== 'statement';
    }

    function setActiveTab(view) {
        document.querySelectorAll('.tab').forEach(function (tab) {
            const name = tab.getAttribute('data-nav');
            const active = name === view || (view === 'statement' && (name === 'parties'));
            tab.classList.toggle('active', active);
        });
    }

    function updateStatusBanner() {
        const banner = el('statusBanner');
        const sync = state.sync;
        if (sync && sync.data_as_of_bs) {
            const when = sync.published_at ? new Date(sync.published_at) : null;
            const stamp = when && !isNaN(when.getTime())
                ? when.toLocaleString(undefined, { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })
                : 'unknown';
            banner.textContent = 'Data as of ' + sync.data_as_of_bs + ' BS · last published ' + stamp;
            banner.hidden = false;
        } else {
            banner.hidden = true;
        }
    }

    // ── Home ────────────────────────────────────────────────
    async function renderHome() {
        state.view = 'home';
        setHeader('Dashboard', 'Overview');
        setActiveTab('home');
        el('main').innerHTML = loadingHtml('Loading dashboard…');
        try {
            const summary = await post('/mobile/summary');
            state.summary = summary;
            state.sync = summary.sync;
            updateStatusBanner();

            const p = summary.parties || {};
            const today = summary.today || {};

            const milkRows = (summary.milk_by_type || []).map(function (row) {
                return '<div class="kv"><span class="k">' + esc((row.milk_type || 'Other')) + '</span>' +
                    '<span class="v">' + qty(row.liters) + ' L · ' + money(row.amount) + '</span></div>';
            }).join('');

            el('main').innerHTML =
                '<div class="stats-2">' +
                    '<div class="stat green"><div class="label">Receivable</div><div class="value">' + money(p.receivable_total) + '</div><div class="note">' + (p.receivable_count || 0) + ' parties</div></div>' +
                    '<div class="stat red"><div class="label">Payable</div><div class="value">' + money(p.payable_total) + '</div><div class="note">' + (p.payable_count || 0) + ' parties</div></div>' +
                '</div>' +
                '<div class="card"><div class="card-title">Today</div>' +
                    '<div class="kv"><span class="k">Milk collected</span><span class="v">' + qty(today.milk_liters) + ' L</span></div>' +
                    '<div class="kv"><span class="k">Milk amount</span><span class="v">' + money(today.milk_amount) + '</span></div>' +
                    '<div class="kv"><span class="k">Sales</span><span class="v">' + money(today.sales) + '</span></div>' +
                    '<div class="kv"><span class="k">Purchases</span><span class="v">' + money(today.purchases) + '</span></div>' +
                    '<div class="kv"><span class="k">Cash in / out</span><span class="v">' + money(today.cash_in) + ' / ' + money(today.cash_out) + '</span></div>' +
                '</div>' +
                (milkRows ? '<div class="card"><div class="card-title">Milk today by type</div>' + milkRows + '</div>' : '') +
                '<div class="card"><div class="card-title">Parties</div>' +
                    '<div class="kv"><span class="k">Total parties</span><span class="v">' + (p.count || 0) + '</span></div>' +
                    '<div class="kv"><span class="k">Net receivable − payable</span><span class="v">' + money(p.net) + '</span></div>' +
                '</div>' +
                '<p class="tap-hint">Tap Parties, Receivable or Payable below.</p>';
        } catch (err) {
            el('main').innerHTML = errorHtml(err.message);
        }
    }

    // ── Party search / list ─────────────────────────────────
    function partyRow(party) {
        const cls = party.balance > 0 ? 'dr' : party.balance < 0 ? 'cr' : '';
        const badge = party.balance_type === 'Receivable'
            ? '<span class="badge dr">Dr</span>'
            : party.balance_type === 'Payable'
                ? '<span class="badge cr">Cr</span>'
                : '<span class="badge neutral">Settled</span>';
        const meta = [party.party_code, party.phone].filter(Boolean).join(' · ');
        return '<button class="row-item" data-party="' + party.id + '" type="button">' +
            '<span class="row-main"><span class="row-name">' + esc(party.name) + '</span>' +
            '<span class="row-meta">' + (meta ? esc(meta) + ' · ' : '') + badge + '</span></span>' +
            '<span class="row-amt ' + cls + '">' + money(Math.abs(party.balance)) + '</span>' +
            '<svg class="chev" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18l6-6-6-6"/></svg>' +
            '</button>';
    }

    function rowsHtml(list) {
        if (!list.length) {
            return '<div class="empty"><strong>Nothing found</strong>Try a different name, party code or phone number.</div>';
        }
        return '<div class="list">' + list.map(partyRow).join('') + '</div>';
    }

    async function renderParties(term) {
        state.view = 'parties';
        setHeader('Parties', 'Search name, code or phone');
        setActiveTab('parties');
        el('main').innerHTML =
            '<div class="search-box">' +
                '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.2-3.2"/></svg>' +
                '<input id="partySearch" type="search" inputmode="search" placeholder="Search party" value="' + esc(term || '') + '" autocomplete="off">' +
                (term ? '<button class="search-clear" id="clearSearch" type="button" aria-label="Clear">&times;</button>' : '') +
            '</div>' +
            '<div id="partyList">' + loadingHtml('Searching…') + '</div>';

        const input = el('partySearch');
        const list = el('partyList');

        async function load(value) {
            list.innerHTML = loadingHtml('Searching…');
            try {
                const result = await post('/mobile/parties', { query: value });
                state.parties = result.parties || [];
                list.innerHTML = '<p class="muted" style="margin:0 4px 8px">' +
                    (result.count || 0) + ' part' + (result.count === 1 ? 'y' : 'ies') + '</p>' + rowsHtml(state.parties);
            } catch (err) {
                list.innerHTML = errorHtml(err.message);
            }
        }

        input.addEventListener('input', function () {
            const value = input.value;
            clearTimeout(state.searchTimer);
            state.searchTimer = setTimeout(function () { load(value); }, 250);
        });

        const clear = el('clearSearch');
        if (clear) {
            clear.addEventListener('click', function () {
                input.value = '';
                load('');
            });
        }

        load(term || '');
    }

    async function renderBalances(kind) {
        state.view = kind;
        const isReceivable = kind === 'receivable';
        setHeader(isReceivable ? 'Receivable' : 'Payable', isReceivable ? 'Parties who owe us' : 'Parties we owe');
        setActiveTab(kind);
        el('main').innerHTML = loadingHtml('Loading…');
        try {
            const data = await post(isReceivable ? '/mobile/receivables' : '/mobile/payables');
            if (isReceivable) state.receivables = data; else state.payables = data;
            const list = data.parties || [];
            el('main').innerHTML =
                '<div class="stats-2">' +
                    '<div class="stat ' + (isReceivable ? 'green' : 'red') + '">' +
                        '<div class="label">Total ' + (isReceivable ? 'receivable' : 'payable') + '</div>' +
                        '<div class="value">' + money(data.total) + '</div>' +
                        '<div class="note">' + (data.count || 0) + ' parties</div>' +
                    '</div>' +
                    '<div class="stat"><div class="label">Basis</div><div class="value" style="font-size:15px">' + (data.as_of_date ? 'As of ' + esc(data.as_of_date) : 'All entries') + '</div><div class="note">Ledger balance</div></div>' +
                '</div>' +
                (list.length ? '<div class="list">' + list.map(partyRow).join('') + '</div>'
                    : '<div class="empty"><strong>Nothing outstanding</strong>No party has a ' + (isReceivable ? 'receivable' : 'payable') + ' balance.</div>');
        } catch (err) {
            el('main').innerHTML = errorHtml(err.message);
        }
    }

    // ── Statement ───────────────────────────────────────────
    function statementRow(entry) {
        const debit = Number(entry.debit) || 0;
        const credit = Number(entry.credit) || 0;
        const memo = entry.is_memo || (debit === 0 && credit === 0);
        const amountHtml = memo
            ? '<span class="tx-amt memo">' + money(entry.pdc_amount || 0) + ' memo</span>'
            : debit
                ? '<span class="tx-amt dr">Dr ' + money(debit) + '</span>'
                : '<span class="tx-amt cr">Cr ' + money(credit) + '</span>';

        const lines = Array.isArray(entry.display_lines) ? entry.display_lines : [];
        const linesHtml = lines.map(function (line) {
            const bits = [];
            if (line.product_name) bits.push(esc(line.product_name));
            if (line.quantity) bits.push(qty(line.quantity) + ' ' + esc(line.unit || ''));
            if (line.rate != null) bits.push('@ ' + qty(line.rate));
            if (line.shift_label) bits.push(esc(line.shift_label));
            if (line.milk_type_label) bits.push(esc(line.milk_type_label));
            return '<div class="tx-line"><span>' + bits.join(' · ') + '</span>' +
                (line.amount != null ? '<span class="q">' + money(line.amount) + '</span>' : '') + '</div>';
        }).join('');

        const sub = [entry.reference_no, entry.source_module].filter(Boolean).join(' · ');

        return '<div class="tx">' +
            '<div class="tx-top"><span class="tx-date">' + esc(shortDate(entry.transaction_date || entry.date)) + '</span>' + amountHtml + '</div>' +
            '<div class="tx-desc">' + esc(entry.description || entry.statement_type || '') + '</div>' +
            (sub ? '<div class="tx-sub">' + esc(sub) + '</div>' : '') +
            (linesHtml ? '<div class="tx-lines">' + linesHtml + '</div>' : '') +
            '<div class="tx-bal">Balance ' + money(entry.running_balance) + '</div>' +
        '</div>';
    }

    async function renderStatement(partyId, filters) {
        state.view = 'statement';
        setHeader('Statement', 'Loading…');
        setActiveTab('statement');
        el('main').innerHTML = loadingHtml('Building statement…');
        try {
            const data = await post('/mobile/party', Object.assign({ party_id: partyId }, filters || {}));
            state.partyStatement = data;
            state.party = data.party;
            state.filters = Object.assign({ from_date: '', to_date: '', milk_type: '', shift: '' }, filters || {});

            const party = data.party || {};
            const entries = data.entries || [];
            const account = data.account || null;
            const balanceType = account ? account.balance_type : (data.closing_balance > 0 ? 'Receivable' : data.closing_balance < 0 ? 'Payable' : 'Settled');
            const badgeClass = balanceType === 'Receivable' ? 'dr' : balanceType === 'Payable' ? 'cr' : 'neutral';

            setHeader(party.name || 'Statement', [party.party_code, party.phone].filter(Boolean).join(' · '));

            const filterValue = state.filters;
            const mo = '<option value="">All</option>';
            const typeOptions = mo +
                ['cow', 'buffalo', 'mixed'].map(function (t) {
                    return '<option value="' + t + '"' + (filterValue.milk_type === t ? ' selected' : '') + '>' + t.charAt(0).toUpperCase() + t.slice(1) + '</option>';
                }).join('');
            const shiftOptions = mo +
                ['morning', 'evening'].map(function (s) {
                    return '<option value="' + s + '"' + (filterValue.shift === s ? ' selected' : '') + '>' + s.charAt(0).toUpperCase() + s.slice(1) + '</option>';
                }).join('');

            el('main').innerHTML =
                '<div class="card">' +
                    '<div style="display:flex;justify-content:space-between;gap:10px;align-items:flex-start">' +
                        '<div style="min-width:0"><div style="font-weight:700;font-size:16px">' + esc(party.name || '') + '</div>' +
                        '<div class="muted">' + esc([party.party_code, party.phone, party.type].filter(Boolean).join(' · ')) + '</div></div>' +
                        '<div style="text-align:right"><span class="badge ' + badgeClass + '">' + esc(balanceType) + '</span>' +
                        '<div style="font-weight:700;margin-top:4px;font-variant-numeric:tabular-nums">' + money(Math.abs(account ? account.balance : data.closing_balance)) + '</div></div>' +
                    '</div>' +
                '</div>' +
                '<div class="filters">' +
                    '<div class="filter-grid">' +
                        '<label>From (BS)<input id="fFrom" type="text" inputmode="numeric" placeholder="2083-04-01" value="' + esc(filterValue.from_date) + '"></label>' +
                        '<label>To (BS)<input id="fTo" type="text" inputmode="numeric" placeholder="2083-04-32" value="' + esc(filterValue.to_date) + '"></label>' +
                        '<label>Milk type<select id="fMilk">' + typeOptions + '</select></label>' +
                        '<label>Shift<select id="fShift">' + shiftOptions + '</select></label>' +
                    '</div>' +
                    '<div class="filter-actions">' +
                        '<button class="btn btn-primary" id="applyFilters" type="button">Apply</button>' +
                        '<button class="btn btn-ghost" id="resetFilters" type="button">Reset</button>' +
                    '</div>' +
                '</div>' +
                '<div class="summary-strip">' +
                    '<div><div class="l">Opening</div><div class="v">' + money(data.opening_balance) + '</div></div>' +
                    '<div><div class="l">Debit</div><div class="v">' + money(data.total_debit) + '</div></div>' +
                    '<div><div class="l">Credit</div><div class="v">' + money(data.total_credit) + '</div></div>' +
                '</div>' +
                '<div class="card"><div class="kv"><span class="k"><strong>Closing balance</strong></span>' +
                    '<span class="v">' + money(data.closing_balance) + '</span></div>' +
                    '<div class="kv"><span class="k">Entries shown</span><span class="v">' + entries.length + '</span></div>' +
                    (data.qty_summary && data.qty_summary.has_quantity
                        ? '<div class="kv"><span class="k">Purchased qty</span><span class="v">' + qty(data.qty_summary.purchase.total_qty) + '</span></div>' +
                          '<div class="kv"><span class="k">Sold qty</span><span class="v">' + qty(data.qty_summary.sales.total_qty) + '</span></div>'
                        : '') +
                    (data.pdc && (data.pdc.received_held_count || data.pdc.issued_held_count)
                        ? '<div class="kv"><span class="k">Cheques pending (not in balance)</span><span class="v">' + money((data.pdc.received_held || 0) + (data.pdc.issued_held || 0)) + '</span></div>'
                        : '') +
                '</div>' +
                (entries.length
                    ? entries.map(statementRow).join('')
                    : '<div class="empty"><strong>No entries in this range</strong>Try a wider BS date range or clear the filters.</div>');

            el('applyFilters').addEventListener('click', function () {
                renderStatement(partyId, {
                    from_date: el('fFrom').value.trim(),
                    to_date: el('fTo').value.trim(),
                    milk_type: el('fMilk').value,
                    shift: el('fShift').value
                });
            });
            el('resetFilters').addEventListener('click', function () {
                renderStatement(partyId, {});
            });
        } catch (err) {
            el('main').innerHTML = errorHtml(err.message);
        }
    }

    // ── Bank (read-only) ────────────────────────────────────
    async function renderBank(accountId) {
        state.view = 'bank';
        setHeader('Bank', 'Same book as the office computer');
        setActiveTab('bank');
        el('main').innerHTML = loadingHtml('Loading bank…');
        try {
            const data = await post('/mobile/bank', accountId ? { account_id: accountId } : {});
            state.bank = data;
            const accounts = data.accounts || [];
            const cards = accounts.map(function (a) {
                const active = data.account && String(data.account.id) === String(a.id);
                return '<button class="card" type="button" data-bank="' + a.id + '" style="width:100%;text-align:left;' +
                    (active ? 'outline:2px solid #3b6ef0;' : '') + '">' +
                    '<div class="card-title">' + esc(a.bank_name) +
                        (a.account_number ? ' <span class="muted" style="font-weight:400">' + esc(a.account_number) + '</span>' : '') +
                    '</div>' +
                    '<div class="stat" style="padding:0;border:0;background:none">' +
                        '<div class="value">' + money(a.balance) + '</div>' +
                        '<div class="note">' + a.txn_count + ' rows · ' + a.unreconciled + ' not reconciled</div>' +
                    '</div></button>';
            }).join('');
            let txnHtml = '';
            if (data.account) {
                const rows = (data.transactions || []).map(function (t) {
                    return '<div class="list-row" style="display:flex;justify-content:space-between;gap:8px;padding:10px 0;border-bottom:1px solid #eee">' +
                        '<div style="min-width:0">' +
                            '<div style="font-weight:600;font-size:14px">' + esc(t.description || '—') + '</div>' +
                            '<div class="muted" style="font-size:12px">' + esc(t.date) +
                                (t.reference_no ? ' · ' + esc(t.reference_no) : '') + '</div>' +
                        '</div>' +
                        '<div style="text-align:right;white-space:nowrap;font-size:14px">' +
                            (t.credit > 0 ? '<div style="color:#137333">+' + money(t.credit) + '</div>' : '') +
                            (t.debit > 0 ? '<div style="color:#b3261e">-' + money(t.debit) + '</div>' : '') +
                            '<div class="muted" style="font-size:12px">' + money(t.balance) + '</div>' +
                        '</div></div>';
                }).join('');
                txnHtml = '<div class="card"><div class="card-title">' + esc(data.account.bank_name) + ' — last transactions</div>' +
                    (rows || '<div class="empty">No transactions on this account yet.</div>') + '</div>';
            }
            el('main').innerHTML = (accounts.length
                ? '<div class="card"><div class="card-title">Bank accounts</div>' + cards + '</div>'
                : '<div class="empty"><strong>No bank account</strong>Add a bank account on the office computer.</div>') +
                txnHtml +
                '<p class="tap-hint">' + esc(data.note || '') + '</p>';
        } catch (err) {
            el('main').innerHTML = errorHtml(err.message);
        }
    }

    // ── Settings ────────────────────────────────────────────
    async function renderSettings() {
        state.view = 'settings';
        setHeader('Settings', 'Account and app');
        setActiveTab('settings');
        const user = state.user || {};
        const sync = state.sync;
        const syncText = sync && sync.data_as_of_bs
            ? 'Data as of ' + esc(sync.data_as_of_bs) + ' BS (revision ' + esc(sync.revision) + ')'
            : 'No publish information available from this server.';

        el('main').innerHTML =
            '<div class="card">' +
                '<div class="card-title">Signed in</div>' +
                '<div class="kv"><span class="k">Username</span><span class="v">' + esc(user.username || '—') + '</span></div>' +
                '<div class="kv"><span class="k">Role</span><span class="v">' + esc(user.role || '—') + (user.role === 'viewer' ? ' (read-only)' : '') + '</span></div>' +
            '</div>' +
            '<div class="card">' +
                '<div class="card-title">Data freshness</div>' +
                '<div class="kv"><span class="k">Snapshot</span><span class="v" style="font-weight:500">' + syncText + '</span></div>' +
                '<p class="muted" style="margin:10px 0 0">This phone reads a copy published from the office computer. Figures are exactly the office figures as of the publish time; new entries appear after the next publish.</p>' +
            '</div>' +
            '<div class="settings-h">Install on iPhone</div>' +
            '<div class="card">' +
                '<ol class="install-steps">' +
                    '<li>Open this page in <strong>Safari</strong>.</li>' +
                    '<li>Tap the <strong>Share</strong> button (square with an arrow).</li>' +
                    '<li>Choose <strong>Add to Home Screen</strong>, then <strong>Add</strong>.</li>' +
                    '<li>Open <strong>Dairy Account Pro</strong> from the Home Screen.</li>' +
                '</ol>' +
            '</div>' +
            '<div class="card">' +
                '<div class="card-title">Account</div>' +
                '<button class="btn btn-danger btn-block" id="logoutBtn" type="button">Sign out</button>' +
            '</div>' +
            '<p class="tap-hint">Dairy Account Pro · read-only mobile access</p>';

        el('logoutBtn').addEventListener('click', async function () {
            try { await post('/auth/logout'); } catch (e) { /* sign out locally anyway */ }
            state.user = null;
            showLogin();
        });
    }

    // ── Navigation ──────────────────────────────────────────
    function navigate(view) {
        if (view === 'home') return renderHome();
        if (view === 'bank') return renderBank(null);
        if (view === 'parties') return renderParties('');
        if (view === 'receivable' || view === 'payable') return renderBalances(view);
        if (view === 'settings') return renderSettings();
    }

    // ── Boot ────────────────────────────────────────────────
    async function boot() {
        el('main').innerHTML = loadingHtml('Connecting…');
        try {
            const response = await fetch(API + '/auth/verify', {
                method: 'POST',
                credentials: 'same-origin',
                headers: { 'Content-Type': 'application/json' },
                body: '{}'
            });
            const result = await response.json();
            if (!result.success) { showLogin(); return; }
        } catch (err) {
            showLogin();
            return;
        }
        try {
            const me = await post('/auth/me');
            state.user = { username: me.username, role: me.role, id: me.id };
            if (me.mustChangePassword) {
                showLogin();
                const box = el('loginError');
                box.hidden = false;
                box.textContent = 'The default password is still in use. Change it on the office computer, then sign in here with the new one.';
                return;
            }
        } catch (e) { /* /auth/me is a convenience; verify already succeeded */ }
        showApp();
        renderHome();
    }

    // ── Events ──────────────────────────────────────────────
    document.addEventListener('DOMContentLoaded', function () {
        el('loginForm').addEventListener('submit', async function (event) {
            event.preventDefault();
            const button = el('loginBtn');
            const error = el('loginError');
            const username = el('loginUsername').value.trim();
            const password = el('loginPassword').value;
            error.hidden = true;
            if (!username || !password) {
                error.hidden = false;
                error.textContent = 'Enter your username and password.';
                return;
            }
            button.disabled = true;
            button.textContent = 'Signing in…';
            try {
                await post('/auth/login', { username: username, password: password, mobile_client: true });
                el('loginPassword').value = '';
                const me = await post('/auth/me');
                state.user = { username: me.username, role: me.role, id: me.id };
                showApp();
                renderHome();
            } catch (err) {
                error.hidden = false;
                error.textContent = err.message || 'Sign in failed.';
            } finally {
                button.disabled = false;
                button.textContent = 'Sign in';
            }
        });

        document.querySelectorAll('.tab').forEach(function (tab) {
            tab.addEventListener('click', function () {
                navigate(tab.getAttribute('data-nav'));
            });
        });

        el('backBtn').addEventListener('click', function () {
            if (state.view === 'bank') { renderBank(null); return; }
            renderParties(state.searchTerm || '');
        });

        el('refreshBtn').addEventListener('click', function () {
            if (state.view === 'statement' && state.party) {
                renderStatement(state.party.id, state.filters);
            } else {
                navigate(state.view === 'statement' ? 'parties' : state.view);
            }
        });

        document.addEventListener('click', function (event) {
            const bank = event.target.closest('[data-bank]');
            if (bank) {
                renderBank(Number(bank.getAttribute('data-bank')));
                return;
            }
            const row = event.target.closest('[data-party]');
            if (row) {
                renderStatement(Number(row.getAttribute('data-party')), {});
            }
        });

        function updateOnline() {
            el('offlineBanner').hidden = navigator.onLine !== false;
        }
        window.addEventListener('online', updateOnline);
        window.addEventListener('offline', updateOnline);
        updateOnline();

        // Auto-refresh the sync banner when the app comes back to the foreground.
        document.addEventListener('visibilitychange', function () {
            if (document.visibilityState === 'visible' && state.view === 'home') {
                post('/mobile/sync-state').then(function (sync) {
                    state.sync = sync;
                    updateStatusBanner();
                }).catch(function () { /* ignore */ });
            }
        });

        boot();
    });

    // Service worker: app shell only (never API responses).
    if ('serviceWorker' in navigator) {
        window.addEventListener('load', function () {
            navigator.serviceWorker.register('/m/sw.js', { scope: '/m/' }).catch(function () {
                /* PWA install simply falls back to normal web behaviour */
            });
        });
    }
})();
