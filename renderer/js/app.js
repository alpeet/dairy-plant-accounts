/**
 * App Router & Navigation
 * Manages page switching and initializes modules
 */

const pageModules = {
    dashboard: renderDashboard,
    sales: renderSales,
    'billing-control': () => renderBillingControl(),
    'statutory-compliance': () => renderStatutoryCompliance(),
    'journal-vouchers': () => renderJournalVouchersPage(),
    purchases: renderPurchases,
    milk: renderMilkCollection,
    stock: renderStock,
    parties: renderParties,
    'farmer-payments': renderFarmerPayments,
    routes: renderRoutes,
    reports: renderReports,
    production: renderProduction,
    'bulk-entry': () => renderBulkEntry(),
    'dairy-costing': () => renderDairyCosting(),
    'production-setup': () => renderProductionSetup(),
    statements: renderStatements,
    'invoice-generator': renderInvoiceGenerator,
    cash: renderCash,
    'petty-cash': renderPettyCash,
    salary: renderSalary,
    vehicle: renderVehicle,
    expenses: renderExpenses,
    'partner-capital': renderPartnerCapital,
    'rate-charts': renderRateCharts,
    employees: renderEmployeesMaster,
    'audit-log': renderAuditLog,
    integrity: renderIntegrityDoctor,
    'db-tables': renderDBTables,
    'profit-loss': renderFinancialReports,
    'monthly-report': () => renderMonthlyReport(),
    'receivable-payable': showReceivablePayable,
    ageing: showAgeingPage,
    lab: () => renderLabPage(),
    'cash-collection': showCashCollectionPage,
    'payment-collection': showPaymentCollectionPage,
    'advances': () => renderAdvances(),
    'cash-deposit': renderCashDeposit,
    bank: renderBank,
    'bank-centre': () => renderBankCentre(),
    pdc: renderPdcRegister,
    daybook: showDaybookPage,
    'company-ledger': () => renderCompanyLedger(),
    'management-reports': () => renderManagementReports(),
    'stock-statement': showStockStatement,
    'user-manual': renderUserManual,
    settings: renderSettings
};

const pageTitles = {
    dashboard: 'Dashboard',
    sales: 'Sales Management',
    'billing-control': 'Billing & Voucher Control / Number Sequence Register',
    'statutory-compliance': 'Statutory Compliance (VAT, Returns, Ledger, TDS, Assets, CBMS)',
    'journal-vouchers': 'Journal Vouchers & Chart of Accounts',
    purchases: 'Purchase Management',
    milk: 'Milk Collection',
    stock: 'Stock & Inventory',
    parties: 'Party Management',
    'farmer-payments': 'Farmer Payments',
    routes: 'Route / Collection Center Management',
    reports: 'Reports',
    production: 'Production / Batch Processing',
    'dairy-costing': 'Dairy Costing',
    'production-setup': 'Production Setup',
    statements: 'Customer / Supplier Statements',
    'invoice-generator': 'Invoice Generation',
    cash: 'Cash & Denomination',
    'petty-cash': 'Petty Cash',
    salary: 'Salary / Payroll',
    vehicle: 'Vehicle Expenses',
    expenses: 'Other Expenses',
    'partner-capital': 'Partner Capital Management',
    'rate-charts': 'Milk Rate Chart',
    employees: 'Employees Master',
    'audit-log': 'Audit Log',
    integrity: 'Data Integrity Check',
    'db-tables': 'Database Tables',
    'profit-loss': 'Profit & Loss',
    'monthly-report': 'Monthly Report',
    'receivable-payable': 'Receivable / Payable',
    ageing: 'Ageing Report (0–15 / 16–30 / 31–60 / 60+)',
    lab: 'Milk Quality Control & Laboratory',
    'cash-collection': 'Payment Collection',
    'payment-collection': 'Payment Register',
    'advances': 'Advance Recovery Register',
    'cash-deposit': 'Cash Deposit',
    bank: 'Bank Transactions',
    'bank-centre': 'Bank Centre — Import, Reconciliation and Reports',
    pdc: 'Cheque Register (PDC)',
    daybook: 'Daybook',
    'company-ledger': 'Company Ledger',
    'management-reports': 'Board & Management Reports',
    'stock-statement': 'Stock Statement',
    'user-manual': 'User Manual',
    settings: 'Settings'
};

let currentPage = 'dashboard';

/**
 * Role hierarchy for access control.
 * Higher index = more privileged.
 */
const ROLE_HIERARCHY = {
    'viewer': 0,   // read-only: reports and statements only
    'agent': 0,
    'staff': 1,
    'operator': 2,
    'accountant': 3,
    'admin': 4
};

/**
 * Apply role-based visibility to sidebar nav items.
 * Items with data-min-role higher than the current user's role are hidden.
 */
function applyRoleBasedVisibility() {
    const user = window._currentUser;
    if (!user || !user.role) return;

    const userLevel = ROLE_HIERARCHY[user.role] !== undefined ? ROLE_HIERARCHY[user.role] : 0;

    document.querySelectorAll('.nav-item').forEach(item => {
        const minRole = item.dataset.minRole;
        if (minRole) {
            const minLevel = ROLE_HIERARCHY[minRole];
            if (minLevel !== undefined && userLevel < minLevel) {
                item.style.display = 'none';
            } else {
                item.style.display = '';
            }
        }
    });
}

document.addEventListener('DOMContentLoaded', () => {
    // Restore nav group collapse states from localStorage
    restoreNavGroupStates();

    // Navigation
    document.querySelectorAll('.nav-item').forEach(item => {
        item.addEventListener('click', () => {
            const page = item.dataset.page;
            navigateTo(page);
        });
    });

    // Sidebar toggle (collapses on desktop, opens the drawer under 900px)
    const sidebarToggle = document.getElementById('sidebarToggle');
    if (sidebarToggle) {
        sidebarToggle.addEventListener('click', () => {
            if (typeof window.__uiToggleSidebar === 'function') window.__uiToggleSidebar();
        });
    }

    // Logout button
    const logoutBtn = document.getElementById('logoutBtn');
    if (logoutBtn) {
        logoutBtn.addEventListener('click', (e) => {
            e.preventDefault();
            if (typeof window.logout === 'function') {
                window.logout();
            }
        });
    }

    // Load initial page
    navigateTo('dashboard');

    // Ensure the active page's group is expanded
    setTimeout(() => {
        expandActiveGroup();
        applyRoleBasedVisibility();
    }, 200);
});

function navigateTo(page) {
    // Re-apply role-based visibility on each navigation
    applyRoleBasedVisibility();
    if (!pageModules[page]) return;

    currentPage = page;

    // Update nav
    document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
    const navItem = document.querySelector(`.nav-item[data-page="${page}"]`);
    if (navItem) navItem.classList.add('active');

    // Update title
    document.getElementById('pageTitle').textContent = pageTitles[page] || page;

    // Let the React shell (sidebar) mark the active module. The legacy
    // class toggle below still runs so nothing depends on the React layer.
    window.dispatchEvent(new CustomEvent('ui:page', { detail: page }));

    // Clear top actions
    document.getElementById('topActions').innerHTML = '';

    // Show page section
    document.querySelectorAll('.page-section').forEach(s => s.classList.remove('active'));
    const section = document.getElementById(`page-${page}`);
    if (section) {
        section.classList.add('active');
        // Render module
        pageModules[page]();
    }

    // Every screen gets the report-language control next to its Print / PDF
    // buttons, so the language that will be used for the printed document is
    // visible exactly where the document is produced.
    mountTopLangPicker();
}

/**
 * Put the three-way report-language selector in the page toolbar.
 * Modules overwrite #topActions asynchronously as they render, so the
 * observer below re-mounts it whenever the toolbar is rebuilt.
 */
function mountTopLangPicker() {
    const bar = document.getElementById('topActions');
    if (!bar) return;
    if (bar.querySelector('.report-lang-picker')) {
        if (bar.querySelector('.top-actions-lang') && !bar.querySelector('.btn')) {
            // The module cleared its buttons, so this screen has no print or
            // export of its own — the top-bar selector is enough there.
            bar.innerHTML = '';
            return;
        }
        if (typeof window.syncReportLangSelectors === 'function') window.syncReportLangSelectors();
        return;
    }
    if (typeof window.reportLangSelector !== 'function') return;
    // Only next to real page actions (Print / PDF / New …).
    if (!bar.querySelector('.btn')) return;
    const holder = document.createElement('span');
    holder.className = 'top-actions-lang';
    holder.innerHTML = window.reportLangSelector('topActionsLang');
    bar.appendChild(holder.firstElementChild);
    if (typeof window.syncReportLangSelectors === 'function') window.syncReportLangSelectors();
}

window.mountTopLangPicker = mountTopLangPicker;

/**
 * Redraw the screen the user is looking at after a language change.
 * The report screens that manage their own re-render register a subscriber in
 * report-lang.js, so they are skipped here to avoid drawing twice.
 */
window.rerenderActivePage = function () {
    const selfRendering = ['monthly-report', 'profit-loss', 'receivable-payable', 'statements'];
    if (!currentPage || selfRendering.indexOf(currentPage) !== -1) return;
    if (typeof pageModules !== 'undefined' && pageModules[currentPage]) {
        pageModules[currentPage]();
    }
};

(function watchTopActions() {
    function start() {
        const bar = document.getElementById('topActions');
        if (!bar) return;
        if (window.__topActionsLangObserver) window.__topActionsLangObserver.disconnect();
        window.__topActionsLangObserver = new MutationObserver(function () {
            mountTopLangPicker();
        });
        window.__topActionsLangObserver.observe(bar, { childList: true });
        mountTopLangPicker();
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
    else start();
})();

// ============================================================
// Collapsible Nav Groups
// ============================================================

/**
 * Toggle a nav group between expanded and collapsed.
 * State is persisted in localStorage.
 */
function toggleNavGroup(groupName) {
    const group = document.querySelector(`.nav-group[data-group="${groupName}"]`);
    if (!group) return;

    const isCollapsed = group.classList.toggle('collapsed');
    
    // Persist state
    try {
        const states = JSON.parse(localStorage.getItem('navGroupStates') || '{}');
        states[groupName] = isCollapsed;
        localStorage.setItem('navGroupStates', JSON.stringify(states));
    } catch (e) { /* ignore quota errors */ }
}

/**
 * Restore all nav group collapse states from localStorage.
 * Skips the group containing the active page item to avoid flash.
 */
function restoreNavGroupStates() {
    try {
        // Find the active page's group so we don't collapse it
        const activeItem = document.querySelector('.nav-item.active');
        const activeGroup = activeItem ? activeItem.closest('.nav-group') : null;
        const activeGroupName = activeGroup ? activeGroup.dataset.group : null;

        const states = JSON.parse(localStorage.getItem('navGroupStates') || '{}');
        Object.keys(states).forEach(groupName => {
            if (states[groupName] === true && groupName !== activeGroupName) {
                const group = document.querySelector(`.nav-group[data-group="${groupName}"]`);
                if (group) group.classList.add('collapsed');
            }
        });
    } catch (e) { /* ignore */ }
}

/**
 * Ensure the nav group containing the active page item is expanded.
 */
function expandActiveGroup() {
    const activeItem = document.querySelector('.nav-item.active');
    if (!activeItem) return;
    
    const group = activeItem.closest('.nav-group');
    if (!group) return;
    
    const groupName = group.dataset.group;
    if (!groupName) return;
    
    // Remove collapsed state
    group.classList.remove('collapsed');
    
    // Update localStorage
    try {
        const states = JSON.parse(localStorage.getItem('navGroupStates') || '{}');
        states[groupName] = false;
        localStorage.setItem('navGroupStates', JSON.stringify(states));
    } catch (e) { /* ignore */ }
}

// Make toggleNavGroup globally accessible
window.toggleNavGroup = toggleNavGroup;

// Make navigateTo globally accessible
window.navigateTo = navigateTo;

// ============================================================
// Forced password change (default credential still in use)
// ============================================================

/**
 * Show a blocking, non-dismissable screen that forces the user to change
 * their password before they can use the app. Called when the server reports
 * mustChangePassword (or returns 403 PASSWORD_CHANGE_REQUIRED).
 */
function forcePasswordChange() {
    if (document.getElementById('forcePasswordChangeOverlay')) return;

    const overlay = document.createElement('div');
    overlay.id = 'forcePasswordChangeOverlay';
    overlay.style.cssText = 'position:fixed;inset:0;z-index:2147483000;background:rgba(10,15,30,0.94);display:flex;align-items:center;justify-content:center;padding:20px;';
    overlay.innerHTML = `
        <div style="background:#fff;border-radius:14px;max-width:440px;width:100%;padding:28px;box-shadow:0 20px 60px rgba(0,0,0,.5)">
            <div style="font-size:34px;text-align:center">🔒</div>
            <h2 style="text-align:center;margin:8px 0 6px">Change Your Password</h2>
            <p style="text-align:center;color:#64748b;font-size:13px;margin:0 0 18px">You are using the default password (<strong>admin123</strong>). For security, you must set your own password before using the app.</p>
            <form id="forcePasswordForm">
                <div class="form-group">
                    <label>Current Password</label>
                    <input type="password" class="form-control" name="currentPassword" required autocomplete="current-password" placeholder="Enter current password">
                </div>
                <div class="form-group">
                    <label>New Password</label>
                    <input type="password" class="form-control" name="newPassword" required minlength="8" autocomplete="new-password" placeholder="At least 8 characters">
                </div>
                <div class="form-group">
                    <label>Confirm New Password</label>
                    <input type="password" class="form-control" name="confirmPassword" required minlength="8" autocomplete="new-password" placeholder="Re-enter new password">
                </div>
                <div id="forcePasswordError" style="display:none;margin-top:8px;padding:8px 12px;background:#fef2f2;border:1px solid #fecaca;border-radius:8px;color:#dc2626;font-size:13px"></div>
                <button type="submit" id="forcePasswordBtn" class="btn btn-primary" style="width:100%;margin-top:16px">Change Password &amp; Continue</button>
                <button type="button" id="forceLogoutBtn" class="btn btn-secondary" style="width:100%;margin-top:8px">Log out</button>
            </form>
        </div>`;
    document.body.appendChild(overlay);

    overlay.querySelector('#forceLogoutBtn').addEventListener('click', () => {
        if (typeof window.logout === 'function') window.logout();
    });

    overlay.querySelector('form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        const currentPassword = (fd.get('currentPassword') || '').trim();
        const newPassword = (fd.get('newPassword') || '').trim();
        const confirmPassword = (fd.get('confirmPassword') || '').trim();
        const errEl = document.getElementById('forcePasswordError');
        const btn = document.getElementById('forcePasswordBtn');

        if (newPassword !== confirmPassword) {
            errEl.textContent = 'New passwords do not match';
            errEl.style.display = 'block';
            return;
        }
        errEl.style.display = 'none';
        btn.disabled = true;
        btn.textContent = 'Changing...';

        try {
            const result = await window.api.changePassword({ currentPassword, newPassword });
            if (result && result.success) {
                // Reload — /api/auth/me now reports mustChangePassword=false
                window.location.reload();
            } else {
                errEl.textContent = (result && result.error) || 'Failed to change password';
                errEl.style.display = 'block';
                btn.disabled = false;
                btn.textContent = 'Change Password & Continue';
            }
        } catch (err) {
            errEl.textContent = 'Connection error: ' + (err && err.message ? err.message : err);
            errEl.style.display = 'block';
            btn.disabled = false;
            btn.textContent = 'Change Password & Continue';
        }
    });
}

window.forcePasswordChange = forcePasswordChange;

// ============================================================
// Error handling wrapper for async operations
// ============================================================
async function safeAsync(fn, errorMsg = 'Operation failed') {
    try {
        return await fn();
    } catch (err) {
        console.error(errorMsg, err);
        showToast(`${errorMsg}: ${err.message}`, 'error');
        return null;
    }
}
