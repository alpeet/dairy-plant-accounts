/**
 * Web API Client
 * Drop-in replacement for Electron's preload.js (contextBridge)
 * Uses fetch() instead of ipcRenderer.invoke()
 * All methods return { success: true, data: result } or { success: false, error: message }
 *
 * IMPORTANT: In Electron, the preload.js already sets window.api via contextBridge.
 * This file only provides the API when running in a web browser (no Electron).
 */

// Check if we're running in Electron — if so, preload.js via contextBridge handles the API
// In Electron, loadFile() uses file:// protocol. In web browser, it's http:// or https://
if (typeof location !== 'undefined' && location.protocol === 'file:') {
    console.log('Electron mode: using IPC-based API from preload.js');
} else {
    // Web browser mode — provide fetch-based API
    const API_BASE = '/api';

    async function apiPost(endpoint, data = {}) {
        try {
            const headers = { 'Content-Type': 'application/json' };
            // Include Bearer token from localStorage (Remember Me) or sessionStorage as fallback for cookie
            try {
                const token = localStorage.getItem('auth_token') || sessionStorage.getItem('auth_token');
                if (token) {
                    headers['Authorization'] = 'Bearer ' + token;
                }
            } catch (e) { /* storage unavailable */ }

            const response = await fetch(`${API_BASE}${endpoint}`, {
                method: 'POST',
                headers: headers,
                body: JSON.stringify(data)
            });
            
            // Read response as text first to handle empty body gracefully
            const text = await response.text();
            
            // Check for non-OK status
            if (!response.ok) {
                // Forced password change: show the blocking change-password screen
                if (response.status === 403) {
                    try {
                        const parsed = JSON.parse(text);
                        if (parsed && parsed.code === 'PASSWORD_CHANGE_REQUIRED') {
                            if (typeof window.forcePasswordChange === 'function') {
                                window.forcePasswordChange();
                            }
                            return { success: false, error: parsed.error || 'You must change the default password first' };
                        }
                    } catch (e) { /* not JSON — fall through */ }
                }
                return { 
                    success: false, 
                    error: `Server error (${response.status}): ${response.statusText}` 
                };
            }
            
            // Check for empty body
            if (!text || text.trim().length === 0) {
                return { 
                    success: false, 
                    error: `Server returned empty response for ${endpoint}` 
                };
            }
            
            // Parse JSON
            try {
                return JSON.parse(text);
            } catch (parseErr) {
                console.error(`API Parse Error (${endpoint}):`, text.substring(0, 200));
                return { 
                    success: false, 
                    error: `Invalid JSON response: ${text.substring(0, 100)}` 
                };
            }
        } catch (err) {
            console.error(`API Error (${endpoint}):`, err);
            return { success: false, error: `Connection error: ${err.message}` };
        }
    }

    window.api = {
        // App info (server returns {version} — normalize to a plain string like Electron does)
        getAppVersion: () => apiPost('/version').then(j => (j && j.success && j.data && typeof j.data === 'object') ? { success: true, data: j.data.version } : j),

        // Dashboard
        getDashboard: () => apiPost('/dashboard'),
        globalSearch: (opts) => apiPost('/search', opts),

        // Parties
        getParties: (opts) => apiPost('/parties/list', opts || {}),
        getParty: (id) => apiPost('/parties/get', { id }),
        saveParty: (party) => apiPost('/parties/save', party),
        deleteParty: (id) => apiPost('/parties/delete', { id }),
        getLedger: (opts) => apiPost('/parties/ledger', opts || {}),

        // Products
        getProducts: (opts) => apiPost('/products/list', opts || {}),
        getProduct: (id) => apiPost('/products/get', { id }),
        saveProduct: (product) => apiPost('/products/save', product),
        deleteProduct: (id) => apiPost('/products/delete', { id }),
        getProductRateHistory: (opts) => apiPost('/products/rate-history', opts || {}),

        // Units of measure
        getUnits: (opts) => apiPost('/units/list', opts || {}),
        saveUnit: (unit) => apiPost('/units/save', unit),
        deactivateUnit: (code) => apiPost('/units/deactivate', { code }),
        getUnitUsage: (code) => apiPost('/units/usage', { code }),
        getProductUnitSettings: (opts) => apiPost('/units/product-settings', opts || {}),

        // Stock
        getStockCurrent: (opts) => apiPost('/stock/current', opts || {}),
        getStockMovements: (opts) => apiPost('/stock/movements', opts || {}),
        adjustStock: (data) => apiPost('/stock/adjust', data),

        // Sales
        getSales: (opts) => apiPost('/sales/list', opts || {}),
        getSale: (id) => apiPost('/sales/get', { id }),
        saveSale: (sale) => apiPost('/sales/save', sale),
        deleteSale: (id, opts = {}) => apiPost('/sales/delete', { id, ...(opts || {}) }),
        cancelSale: (payload) => apiPost('/sales/cancel', payload),

        // Billing & Voucher Control
        getSequenceRegister: (opts) => apiPost('/documents/sequence-register', opts || {}),
        getBillingDashboard: (opts) => apiPost('/documents/billing-dashboard', opts || {}),
        peekDocumentNo: (opts) => apiPost('/documents/peek-number', opts || {}),
        logDocumentPrint: (opts) => apiPost('/documents/print-log', opts || {}),
        getPrintHistory: (opts) => apiPost('/documents/print-history', opts || {}),
        getCancellations: (opts) => apiPost('/documents/cancellations', opts || {}),

        // Statutory compliance
        getTaxInvoice: (opts) => apiPost('/tax-invoice/get', opts || {}),
        getStatutorySettings: () => apiPost('/statutory/settings-get', {}),
        saveStatutorySettings: (data) => apiPost('/statutory/settings-save', data || {}),
        getCreditNotes: (opts) => apiPost('/credit-notes/list', opts || {}),
        getCreditNote: (id) => apiPost('/credit-notes/get', { id }),
        saveCreditNote: (data) => apiPost('/credit-notes/save', data || {}),
        cancelCreditNote: (payload) => apiPost('/credit-notes/cancel', payload || {}),
        getJournal: (opts) => apiPost('/general-ledger/journal', opts || {}),
        getTrialBalance: (opts) => apiPost('/general-ledger/trial-balance', opts || {}),
        getBalanceSheet: (opts) => apiPost('/general-ledger/balance-sheet', opts || {}),
        getCashFlow: (opts) => apiPost('/general-ledger/cash-flow', opts || {}),
        getTds: (opts) => apiPost('/tds/list', opts || {}),
        recordTds: (data) => apiPost('/tds/record', data || {}),
        deleteTds: (id) => apiPost('/tds/delete', { id }),
        getTdsReport: (opts) => apiPost('/tds/report', opts || {}),
        getJournalAccounts: (opts) => apiPost('/journal/accounts/list', opts || {}),
        saveJournalAccount: (data) => apiPost('/journal/accounts/save', data || {}),
        deleteJournalAccount: (id) => apiPost('/journal/accounts/delete', { id }),
        getJournalVouchers: (opts) => apiPost('/journal/list', opts || {}),
        getJournalRegister: (opts) => apiPost('/journal/register', opts || {}),
        getJournalVoucher: (id) => apiPost('/journal/get', { id }),
        getJournalAccountLedger: (opts) => apiPost('/journal/account-ledger', opts || {}),
        saveJournalVoucher: (data) => apiPost('/journal/save', data || {}),
        approveJournalVoucher: (id) => apiPost('/journal/approve', { id }),
        returnJournalVoucher: (payload) => apiPost('/journal/return', payload || {}),
        postJournalVoucher: (id) => apiPost('/journal/post', { id }),
        cancelJournalVoucher: (payload) => apiPost('/journal/cancel', payload || {}),
        reverseJournalVoucher: (payload) => apiPost('/journal/reverse', payload || {}),
        getFixedAssets: (opts) => apiPost('/fixed-assets/list', opts || {}),
        getFixedAsset: (id) => apiPost('/fixed-assets/get', { id }),
        saveFixedAsset: (data) => apiPost('/fixed-assets/save', data || {}),
        disposeFixedAsset: (payload) => apiPost('/fixed-assets/dispose', payload || {}),
        getFixedAssetReport: (opts) => apiPost('/fixed-assets/report', opts || {}),
        getDepreciationSchedule: (id) => apiPost('/fixed-assets/schedule', { id }),
        getAttachments: (opts) => apiPost('/attachments/list', opts || {}),
        saveAttachment: (data) => apiPost('/attachments/save', data || {}),
        readAttachment: (id) => apiPost('/attachments/get', { id }),
        deleteAttachment: (id) => apiPost('/attachments/delete', { id }),
        getCbmsPayload: (id) => apiPost('/cbms/payload', { id }),
        queueCbmsInvoice: (id) => apiPost('/cbms/queue', { id }),
        submitCbmsInvoice: (id) => apiPost('/cbms/submit', { id }),
        getCbmsSubmissions: (opts) => apiPost('/cbms/list', opts || {}),
        exportCbmsBatch: (opts) => apiPost('/cbms/export', opts || {}),
        updateCbmsStatus: (payload) => apiPost('/cbms/update-status', payload || {}),
        getVatReturn: (opts) => apiPost('/vat-returns/get', opts || {}),
        getVatAnnex13: (opts) => apiPost('/vat-returns/annex13', opts || {}),
        getVatSchedule8: (opts) => apiPost('/vat-returns/schedule8', opts || {}),
        getVatSalesBook: (opts) => apiPost('/vat-returns/sales-book', opts || {}),
        exportVatRegisterCsv: (opts) => apiPost('/vat-returns/export', opts || {}),
        getPeriodLocks: (opts) => apiPost('/period-locks/list', opts || {}),
        addPeriodLock: (data) => apiPost('/period-locks/add', data || {}),
        liftPeriodLock: (payload) => apiPost('/period-locks/lift', payload || {}),

        // Purchases
        getPurchases: (opts) => apiPost('/purchases/list', opts || {}),
        getPurchase: (id) => apiPost('/purchases/get', { id }),
        savePurchase: (purchase) => apiPost('/purchases/save', purchase),
        deletePurchase: (id) => apiPost('/purchases/delete', { id }),
        cancelPurchase: (payload) => apiPost('/purchases/cancel', payload || {}),

        // Milk Collections
        getMilkCollections: (opts) => apiPost('/milk/list', opts || {}),
        getMilkCollection: (id) => apiPost('/milk/get', { id }),
        saveMilkCollection: (data) => apiPost('/milk/save', data),
        deleteMilkCollection: (id) => apiPost('/milk/delete', { id }),
        getMilkSummary: (opts) => apiPost('/milk/summary', opts || {}),

        // Farmer Payments
        getFarmerOutstanding: () => apiPost('/farmer/outstanding'),
        bulkPayFarmers: (data) => apiPost('/farmer/bulk-pay', data),

        // Reports
        // Reports
        getSalesReport: (opts) => apiPost('/reports/sales', opts || {}),
        getPurchasesReport: (opts) => apiPost('/reports/purchases', opts || {}),

        // Purchase vs Sales — daily comparison of the original bills/invoices
        getPurchaseVsSales: (opts) => apiPost('/reports/purchase-vs-sales', opts || {}),
        getPurchaseVsSalesHTML: (opts) => apiPost('/reports/purchase-vs-sales/html', opts || {}),
        exportPurchaseVsSales: async (opts) => {
            try {
                const headers = { 'Content-Type': 'application/json' };
                try {
                    const token = localStorage.getItem('auth_token') || sessionStorage.getItem('auth_token');
                    if (token) headers['Authorization'] = 'Bearer ' + token;
                } catch (e) { /* storage unavailable */ }
                const body = opts || {};
                const response = await fetch('/api/export/purchase-vs-sales', {
                    method: 'POST',
                    headers,
                    credentials: 'include',
                    body: JSON.stringify(body)
                });
                if (!response.ok) {
                    return { success: false, error: 'Export failed (HTTP ' + response.status + ')' };
                }
                const fileName = `Purchase_vs_Sales_${body.from_date || 'start'}_to_${body.to_date || 'end'}.xlsx`;
                const blob = await response.blob();
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = fileName;
                document.body.appendChild(a);
                a.click();
                a.remove();
                URL.revokeObjectURL(url);
                return { success: true, filePath: fileName };
            } catch (err) {
                return { success: false, error: err.message };
            }
        },
        getDayBook: (opts) => apiPost('/reports/daybook', opts || {}),
        getFarmerStatement: (opts) => apiPost('/reports/farmer-statement', opts || {}),
        getReceivables: () => apiPost('/reports/receivables'),
        getPayables: () => apiPost('/reports/payables'),

        // Receivables / Payables Ageing — buckets per party, plus drill-down
        getAgeingReport: (opts) => apiPost('/reports/ageing', opts || {}),
        getAgeingPartyDetail: (opts) => apiPost('/reports/ageing/party', opts || {}),

        // Milk Quality Control & Laboratory
        getLabDashboard: (opts) => apiPost('/lab/dashboard', opts || {}),
        getLabSamples: (opts) => apiPost('/lab/samples', opts || {}),
        getLabSample: (id) => apiPost('/lab/sample', { id }),
        saveLabSample: (data) => apiPost('/lab/sample-save', data),
        deleteLabSample: (id) => apiPost('/lab/sample-delete', { id }),
        getLabCollections: (opts) => apiPost('/lab/collections', opts || {}),
        saveLabAnalyser: (data) => apiPost('/lab/analyser', data),
        saveLabLactometer: (data) => apiPost('/lab/lactometer', data),
        previewLabSnf: (data) => apiPost('/lab/preview', data),
        approveLabResult: (data) => apiPost('/lab/approve', data),
        saveLabGerber: (data) => apiPost('/lab/gerber', data),
        saveLabFreshness: (data) => apiPost('/lab/freshness', data),
        saveLabAdulteration: (data) => apiPost('/lab/adulteration', data),
        saveLabPhysical: (data) => apiPost('/lab/physical', data),
        saveLabMicro: (data) => apiPost('/lab/micro', data),
        reviewLabAssessment: (data) => apiPost('/lab/review', data),
        getLabSupplierQuality: (opts) => apiPost('/lab/supplier-quality', opts || {}),
        getLabProcurement: (opts) => apiPost('/lab/procurement', opts || {}),
        getLabReport: (opts) => apiPost('/lab/report', opts || {}),
        getLabSettings: () => apiPost('/lab/settings'),
        saveLabSettings: (data) => apiPost('/lab/settings-save', data),
        getLabEquipment: () => apiPost('/lab/equipment'),
        saveLabEquipment: (data) => apiPost('/lab/equipment-save', data),
        deleteLabEquipment: (id) => apiPost('/lab/equipment-delete', { id }),

        // Laboratory workbook downloads (web): fetch the file and save it.
        exportLab: async (opts) => {
            try {
                const response = await fetch(`${API_BASE}/export/lab`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(opts || {})
                });
                if (!response.ok) return { success: false, error: `Export failed (${response.status})` };
                const blob = await response.blob();
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = 'Laboratory_Export.xlsx';
                document.body.appendChild(a);
                a.click();
                a.remove();
                setTimeout(() => URL.revokeObjectURL(url), 4000);
                return { success: true, filePath: 'Laboratory_Export.xlsx' };
            } catch (err) {
                return { success: false, error: err.message };
            }
        },
        exportLabReport: async (opts) => {
            try {
                const response = await fetch(`${API_BASE}/export/lab-report`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(opts || {})
                });
                if (!response.ok) return { success: false, error: `Export failed (${response.status})` };
                const blob = await response.blob();
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = `Lab_${(opts && opts.kind) || 'report'}.xlsx`;
                document.body.appendChild(a);
                a.click();
                a.remove();
                setTimeout(() => URL.revokeObjectURL(url), 4000);
                return { success: true, filePath: a.download };
            } catch (err) {
                return { success: false, error: err.message };
            }
        },
        exportAgeing: async (opts) => {
            try {
                const headers = { 'Content-Type': 'application/json' };
                try {
                    const token = localStorage.getItem('auth_token') || sessionStorage.getItem('auth_token');
                    if (token) headers['Authorization'] = 'Bearer ' + token;
                } catch (e) { /* storage unavailable */ }
                const body = opts || {};
                const response = await fetch('/api/export/ageing', {
                    method: 'POST',
                    headers,
                    credentials: 'include',
                    body: JSON.stringify(body)
                });
                if (!response.ok) {
                    return { success: false, error: 'Export failed (HTTP ' + response.status + ')' };
                }
                const fileName = `Ageing_${body.as_of_date || 'today'}.xlsx`;
                const blob = await response.blob();
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = fileName;
                document.body.appendChild(a);
                a.click();
                a.remove();
                URL.revokeObjectURL(url);
                return { success: true, filePath: fileName };
            } catch (err) {
                return { success: false, error: err.message };
            }
        },
        // The documents behind one Profit & Loss head (expand a P&L line)
        getProfitLossHeadDetail: (opts) => apiPost('/reports/profit-loss-head', opts || {}),
        getSalesRegister: (opts) => apiPost('/reports/sales-register', opts || {}),
        getPurchaseRegister: (opts) => apiPost('/reports/purchase-register', opts || {}),
        getProfitLoss: (opts) => apiPost('/reports/profit-loss', opts || {}),
        getCompanyLedger: (opts) => apiPost('/reports/company-ledger', opts || {}),
        getExpenseAnalysis: (opts) => apiPost('/reports/expense-analysis', opts || {}),
        getBoardReport: (opts) => apiPost('/reports/board-report', opts || {}),
        getManagementReport: (opts) => apiPost('/reports/management', opts || {}),
        getProfitLossByMonth: (opts) => apiPost('/reports/profit-loss-by-month', opts || {}),
        getMonthlyReport: (opts) => apiPost('/reports/monthly-report', opts || {}),
        getMonthlyReportLine: (opts) => apiPost('/reports/monthly-report-line', opts || {}),
        listPrepaidExpenses: (opts) => apiPost('/prepaid-expenses/list', opts || {}),
        savePrepaidExpense: (data) => apiPost('/prepaid-expenses/save', data || {}),
        getPrepaidSummary: (opts) => apiPost('/prepaid-expenses/summary', opts || {}),
        seedAdvanceRent: () => apiPost('/prepaid-expenses/seed-advance-rent', {}),
        getStockStatement: (opts) => apiPost('/reports/stock-statement', opts || {}),
        getEnhancedDaybook: (opts) => apiPost('/reports/enhanced-daybook', opts || {}),
        getTodaySummary: () => apiPost('/reports/today-summary'),

        // Accounting core — cash/bank position, sale settlements, reconciliation
        getCashBankPosition: (opts) => apiPost('/accounting/cash-bank', opts || {}),
        getSaleSettlements: (opts) => apiPost('/accounting/sale-settlements', opts || {}),
        getAccountingReconciliation: (opts) => apiPost('/accounting/reconciliation', opts || {}),
        classifyBankRow: (row) => apiPost('/accounting/classify-bank-row', row || {}),

        // Statements
        getPartyStatement: (opts) => apiPost('/statements/party', opts || {}),
        getPartyAccountSummary: (opts) => apiPost('/parties/account-summary', opts || {}),
        getPartiesWithBalance: (opts) => apiPost('/statements/parties-with-balance', opts || {}),

        // Daily Cash Collection
        getDailyCashCollection: (opts) => apiPost('/cash/daily-collection', opts || {}),
        saveCashCollection: (data) => apiPost('/cash/collection-save', data),
        deleteCashCollection: (id) => apiPost('/cash/collection-delete', { id }),

        // Denomination
        getDenominations: (opts) => apiPost('/denominations/list', opts || {}),
        getDenomination: (id) => apiPost('/denominations/get', { id }),
        getDenominationByDate: (date) => apiPost('/denominations/get-by-date', { date }),
        saveDenomination: (data) => apiPost('/denominations/save', data),
        deleteDenomination: (id) => apiPost('/denominations/delete', { id }),

        // Petty Cash
        getPettyCashList: (opts) => apiPost('/petty-cash/list', opts || {}),
        getPettyCash: (id) => apiPost('/petty-cash/get', { id }),
        savePettyCash: (data) => apiPost('/petty-cash/save', data),
        deletePettyCash: (id) => apiPost('/petty-cash/delete', { id }),
        getPettyCashSummary: (opts) => apiPost('/petty-cash/summary', opts || {}),
        assignPettyCashParty: (data) => apiPost('/petty-cash/assign-party', data || {}),
        getPettyCashPartyReview: () => apiPost('/petty-cash/party-review', {}),

        // Bank Transactions
        getBankList: (opts) => apiPost('/bank/list', opts || {}),
        getBankTransaction: (id) => apiPost('/bank/get', { id }),
        saveBankTransaction: (data) => apiPost('/bank/save', data),
        deleteBankTransaction: (id) => apiPost('/bank/delete', { id }),
        getBankReviewQueue: () => apiPost('/bank/review-queue'),
        getBankStatement: (opts) => apiPost('/bank/statement', opts || {}),
        matchBankTransaction: (data) => apiPost('/bank/match', data),
        setBankAccountingClass: (data) => apiPost('/bank/classify', data),
        postBankToLedger: (id) => apiPost('/bank/post', { id }),
        // Multi-bank accounts
        getBankAccounts: (opts) => apiPost('/bank/accounts', opts || {}),
        getBankAccount: (id) => apiPost('/bank/account/get', { id }),
        saveBankAccount: (data) => apiPost('/bank/account/save', data),
        setBankAccountStatus: (data) => apiPost('/bank/account/status', data),
        deleteBankAccount: (id) => apiPost('/bank/account/delete', { id }),
        saveBankTransfer: (data) => apiPost('/bank/transfer', data),
        reconcileBank: (data) => apiPost('/bank/reconcile', data),
        // Bank Centre — statement import, reconciliation, dashboard, reports
        getBankCategories: (opts) => apiPost('/bank/categories', opts || {}),
        saveBankCategory: (data) => apiPost('/bank/category/save', data),
        getBankAccountsMasked: (opts) => apiPost('/bank/accounts-masked', opts || {}),
        getBankDashboard: (params) => apiPost('/bank/dashboard', params || {}),
        getBankReport: (params) => apiPost('/bank/report', params || {}),
        previewBankStatement: (params) => apiPost('/bank/statement/preview', params || {}),
        commitBankStatement: (params) => apiPost('/bank/statement/commit', params || {}),
        getBankImportBatches: (params) => apiPost('/bank/import-batches', params || {}),
        getBankStatementLines: (params) => apiPost('/bank/statement-lines', params || {}),
        runBankReconciliation: (params) => apiPost('/bank/recon/run', params || {}),
        getBankReconRuns: (params) => apiPost('/bank/recon/runs', params || {}),
        getBankReconRun: (id) => apiPost('/bank/recon/get', { id }),
        confirmBankReconMatch: (data) => apiPost('/bank/recon/confirm', data),
        closeBankReconRun: (data) => apiPost('/bank/recon/close', data),
        reverseBankTransaction: (data) => apiPost('/bank/reverse', data),

        // Salary
        getSalaryList: (opts) => apiPost('/salary/list', opts || {}),
        getSalaryRecord: (id) => apiPost('/salary/get', { id }),
        saveSalaryRecord: (data) => apiPost('/salary/save', data),
        deleteSalaryRecord: (id) => apiPost('/salary/delete', { id }),
        getSalarySummary: (opts) => apiPost('/salary/summary', opts || {}),
        listEmployees: (opts) => apiPost('/salary/employees', opts || {}),
        saveEmployee: (data) => apiPost('/salary/employees/save', data || {}),
        findDuplicateEmployees: () => apiPost('/salary/employees/dupes', {}),
        mergeEmployees: (params) => apiPost('/salary/employees/merge', params || {}),
        deleteEmployee: (id) => apiPost('/salary/employees/delete', { id }),

        // Vehicle Expenses
        getVehicleExpenses: (opts) => apiPost('/vehicle-expenses/list', opts || {}),
        getVehicleExpense: (id) => apiPost('/vehicle-expenses/get', { id }),
        saveVehicleExpense: (data) => apiPost('/vehicle-expenses/save', data),
        deleteVehicleExpense: (id) => apiPost('/vehicle-expenses/delete', { id }),
        getVehicleExpensesSummary: (opts) => apiPost('/vehicle-expenses/summary', opts || {}),

        // Other Expenses
        getOtherExpenses: (opts) => apiPost('/other-expenses/list', opts || {}),
        getOtherExpense: (id) => apiPost('/other-expenses/get', { id }),
        saveOtherExpense: (data) => apiPost('/other-expenses/save', data),
        deleteOtherExpense: (id) => apiPost('/other-expenses/delete', { id }),
        getExpenseCategories: () => apiPost('/other-expenses/categories'),
        getExpensesSummary: (opts) => apiPost('/other-expenses/summary', opts || {}),

        // Routes
        getRoutes: (opts) => apiPost('/routes/list', opts || {}),
        getRoute: (id) => apiPost('/routes/get', { id }),
        saveRoute: (data) => apiPost('/routes/save', data),
        deleteRoute: (id) => apiPost('/routes/delete', { id }),
        getRouteSummary: (opts) => apiPost('/routes/summary', opts || {}),

        // Rate Charts
        getRateCharts: () => apiPost('/rates/list'),
        getRateChart: (id) => apiPost('/rates/get', { id }),
        saveRateChart: (data) => apiPost('/rates/save', data),
        deleteRateChart: (id) => apiPost('/rates/delete', { id }),
        getEffectiveRate: (date, opts) => apiPost('/rates/effective', Object.assign({ date }, opts || {})),
        resolveMilkRate: (data) => apiPost('/rates/resolve', data),
        calculateMilkRate: (data) => apiPost('/rates/calculate', data),

        // Production
        getProductionBatches: (opts) => apiPost('/production/list', opts || {}),
        getProductionBatch: (id) => apiPost('/production/get', { id }),
        saveProductionBatch: (data) => apiPost('/production/save', data),
        deleteProductionBatch: (id) => apiPost('/production/delete', { id }),
        getProcessTypes: () => apiPost('/production/process-types'),

        // Production Costing — lots, FIFO COGS, NRV, wastage, reconciliation
        getLotCutover: () => apiPost('/costing/lot-cutover'),
        setLotCutover: (date) => apiPost('/costing/lot-cutover', { date }),
        getMilkLots: (opts) => apiPost('/costing/milk-lots', opts || {}),
        getStockLots: (opts) => apiPost('/costing/stock-lots', opts || {}),
        suggestMilkConsumption: (params) => apiPost('/costing/suggest-consumption', params || {}),
        previewBatchCosting: (data) => apiPost('/costing/preview-batch', data || {}),
        postProductionBatchCosted: (data) => apiPost('/costing/post-batch', data || {}),
        reverseProductionBatch: (id, reason) => apiPost('/costing/reverse-batch', { id, reason }),
        getExpiredLots: (params) => apiPost('/costing/expired-lots', params || {}),
        writeOffExpiredStock: (params) => apiPost('/costing/write-off-expired', params || {}),
        recordWastage: (data) => apiPost('/costing/record-wastage', data || {}),
        getWastageReport: (opts) => apiPost('/costing/wastage-report', opts || {}),
        getDailyReconciliation: (opts) => apiPost('/costing/daily-reconciliation', opts || {}),
        getBatchMargin: (opts) => apiPost('/costing/batch-margin', opts || {}),
        createOpeningStockLots: (data) => apiPost('/costing/opening-lots', data || {}),

        // Scientific Dairy Costing reports (read-only)
        getDailyMilkCost: (params) => apiPost('/dairy/daily-milk-cost', params || {}),
        getMilkFlow: (params) => apiPost('/dairy/milk-flow', params || {}),
        getDailySalesRealization: (params) => apiPost('/dairy/sales-realization', params || {}),
        getDailyMilkCostVsSales: (params) => apiPost('/dairy/cost-vs-sales', params || {}),
        getProductCostReport: (params) => apiPost('/dairy/product-cost', params || {}),
        getStockLedger: (params) => apiPost('/dairy/stock-ledger', params || {}),
        getInventoryValuation: (params) => apiPost('/dairy/inventory-valuation', params || {}),
        getManagementDashboard: (params) => apiPost('/dairy/dashboard', params || {}),
        getDailyClosing: (params) => apiPost('/dairy/daily-closing', params || {}),
        getDailyStockStatement: (params) => apiPost('/dairy/daily-stock-statement', params || {}),
        getMilkMonthReconciliation: (params) => apiPost('/dairy/milk-month-reconciliation', params || {}),
        getSaleTraceability: (params) => apiPost('/dairy/sale-traceability', params || {}),
        getBatchTraceability: (params) => apiPost('/dairy/batch-traceability', params || {}),

        // Production Setup (processing overheads + yield standards)
        getProductionOverheads: (params) => apiPost('/production-settings/overheads', params || {}),
        saveProductionOverhead: (data) => apiPost('/production-settings/overheads/save', data || {}),
        deleteProductionOverhead: (id) => apiPost('/production-settings/overheads/delete', { id }),
        getYieldStandards: (params) => apiPost('/production-settings/yields', params || {}),
        saveYieldStandard: (data) => apiPost('/production-settings/yields/save', data || {}),
        deleteYieldStandard: (id) => apiPost('/production-settings/yields/delete', { id }),

        // Bulk (date-wise) entry — same backend as single entry & Excel import
        saveBulkCollections: (data) => apiPost('/bulk/collections', data || {}),
        saveBulkPurchases: (data) => apiPost('/bulk/purchases', data || {}),
        saveBulkSales: (data) => apiPost('/bulk/sales', data || {}),
        loadBulkCollections: (params) => apiPost('/bulk/load-collections', params || {}),
        loadBulkPurchases: (params) => apiPost('/bulk/load-purchases', params || {}),
        loadBulkSales: (params) => apiPost('/bulk/load-sales', params || {}),

        // Payment accounting by transaction type
        getPaymentTransactionTypes: () => apiPost('/payments/transaction-types'),
        getAdvanceRecoveryRegister: (params) => apiPost('/payments/advance-register', params || {}),
        getLoanAdvanceBalances: (params) => apiPost('/payments/loan-advance-balances', params || {}),

        // Partner Capital
        getPartnerCapitalList: (opts) => apiPost('/partners/capital-list', opts || {}),
        getPartnerCapital: (id) => apiPost('/partners/capital-get', { id }),
        savePartnerCapital: (data) => apiPost('/partners/capital-save', data),
        deletePartnerCapital: (id) => apiPost('/partners/capital-delete', { id }),
        getPartnerStatement: (opts) => apiPost('/partners/statement', opts || {}),
        getPartnersWithBalance: () => apiPost('/partners/with-balance'),

        // Post-Dated Cheques (PDC register)
        getPdcList: (opts) => apiPost('/pdc/list', opts || {}),
        getPdcCheque: (id) => apiPost('/pdc/get', { id }),
        getPdcPosition: () => apiPost('/pdc/position'),
        getPdcOpenDocuments: (opts) => apiPost('/pdc/open-documents', opts || {}),
        savePdcCheque: (data) => apiPost('/pdc/save', data),
        allocatePdc: (data) => apiPost('/pdc/allocate', data),
        depositPdc: (data) => apiPost('/pdc/deposit', data),
        clearPdc: (data) => apiPost('/pdc/clear', data),
        bouncePdc: (data) => apiPost('/pdc/bounce', data),
        cancelPdc: (data) => apiPost('/pdc/cancel', data),
        deletePdcCheque: (id) => apiPost('/pdc/delete', { id }),
        getPdcRegisterReport: (opts) => apiPost('/pdc/register-report', opts || {}),
        getPdcDueReport: (opts) => apiPost('/pdc/due-report', opts || {}),
        getPdcBouncedReport: (opts) => apiPost('/pdc/bounced-report', opts || {}),

        // Audit
        getAuditLogs: (opts) => apiPost('/audit/logs', opts || {}),

        // Data Integrity Doctor (read-only)
        runIntegrityCheck: (opts) => apiPost('/integrity/run', opts || {}),

        // Payments
        // Cash Deposits
        getCashDeposits: (opts) => apiPost('/cash-deposits/list', opts || {}),
        getCashDeposit: (id) => apiPost('/cash-deposits/get', { id }),
        saveCashDeposit: (data) => apiPost('/cash-deposits/save', data),
        deleteCashDeposit: (id) => apiPost('/cash-deposits/delete', { id }),
        getCashDepositSummary: (opts) => apiPost('/cash-deposits/summary', opts || {}),

        savePayment: (payment) => apiPost('/payments/save', payment),
        getPayments: (opts) => apiPost('/payments/list', opts || {}),
        deletePayment: (id, opts = {}) => apiPost('/payments/delete', { id, ...(opts || {}) }),
        cancelPayment: (payload) => apiPost('/payments/cancel', payload),
        updatePayment: (data) => apiPost('/payments/update', data),
        allocateAdvance: (data) => apiPost('/advances/allocate', data),
        getAdvanceAllocations: (params) => apiPost('/advances/allocations', params || {}),
        getDateReview: () => apiPost('/dates/review', {}),

        // Users (auth management)
        listUsers: () => apiPost('/auth/users/list'),
        createUser: (data) => apiPost('/auth/users/create', data),
        deleteUser: (id) => apiPost('/auth/users/delete', { id }),
        changePassword: (data) => apiPost('/auth/users/change-password', data),

        // Settings
        getSettings: () => apiPost('/settings/get'),
        saveSettings: (settings) => apiPost('/settings/save', settings),

        // Email
        sendEmail: (opts) => apiPost('/email/send', opts),

        // WhatsApp delivery history/report (sending is desktop-only because the
        // invoice PDF is rendered by Electron's print engine)
        previewWhatsApp: (opts) => apiPost('/whatsapp/deliveries', opts || {}),
        getWhatsAppDeliveries: (opts) => apiPost('/whatsapp/deliveries', opts || {}),
        getWhatsAppReport: (opts) => apiPost('/whatsapp/report', opts || {}),
        sendWhatsAppInvoice: () => Promise.resolve({
            success: false,
            error: 'WhatsApp invoices are sent from the desktop app, which builds the invoice PDF.'
        }),
        retryWhatsAppDelivery: () => Promise.resolve({
            success: false,
            error: 'WhatsApp invoices are sent from the desktop app, which builds the invoice PDF.'
        }),
        refreshWhatsAppStatus: () => Promise.resolve({
            success: false,
            error: 'Delivery status refreshes on the desktop app.'
        }),
        checkWhatsAppNumber: async (opts) => {
            const number = String((opts && opts.number) || '').replace(/\D/g, '');
            return {
                success: true,
                data: { ok: number.length >= 8, e164: number ? '+' + number : '', reason: number.length >= 8 ? '' : 'Too short' }
            };
        },
        printToPDFBuffer: async () => ({
            success: false,
            error: 'PDF bytes are only available in the desktop app'
        }),

        // Fresh Start / Handover Reset (backup-first workflow)
        getCleanupStatus: () => apiPost('/cleanup/status'),
        setSecurityCode: (payload) => apiPost('/cleanup/security-code', payload),
        performDataCleanup: (payload) => apiPost('/cleanup/perform', payload),
        // Web: the server snapshots the DB to its own backups folder — the user
        // can download the file from Backup History (browsers cannot show a
        // native "Save As" dialog for server-side files).
        freshStartBackupSaveAs: () => apiPost('/fresh-start/backup'),

        // Backup
        backupDatabase: () => apiPost('/backup'),
        listBackups: () => apiPost('/backup/list'),
        deleteBackup: (filename) => apiPost('/backup/delete', { filename }),
        restoreBackup: (filename) => apiPost('/backup/restore', { filename }),
        restoreBackupFromFile: (sourcePath) => apiPost('/backup/restore-from-file', { path: sourcePath }),
        getTableInfo: () => apiPost('/db/table-info'),
        getDatabasePath: () => apiPost('/db-path'),
        getStorageInfo: () => apiPost('/storage-info'),

        // Print / PDF (web version: returns HTML, use window.print() instead)
        printToPDF: async (opts) => {
            // For web: open HTML in new window for printing/saving as PDF
            if (opts && opts.html) {
                // Determine paper size: from opts first, then settings cache
                let paperSize = opts.pageSize || 'A4';
                if (!opts.pageSize) {
                    try {
                        const cached = typeof _settingsCache !== 'undefined' && _settingsCache;
                        if (cached && cached.paper_size) {
                            paperSize = cached.paper_size;
                        } else if (typeof getSettingsCached === 'function') {
                            const settings = await getSettingsCached();
                            if (settings && settings.paper_size) paperSize = settings.paper_size;
                        }
                    } catch(e) {}
                }

            // Move tfoot totals into tbody so they print only on the final page
            if (typeof window.moveTotalsIntoBody === 'function') {
                opts.html = window.moveTotalsIntoBody(opts.html);
            }
            // Use hidden iframe for printing (avoids popup blocker)
            let iframe = document.getElementById('print-iframe');
            if (!iframe) {
                    iframe = document.createElement('iframe');
                    iframe.id = 'print-iframe';
                    iframe.style.cssText = 'position:fixed;top:0;left:0;width:0;height:0;border:none;visibility:hidden;';
                    document.body.appendChild(iframe);
                }
                const css = window.PRINT_CSS || '';
                const doc = iframe.contentDocument || iframe.contentWindow.document;
                doc.open();
                doc.write('<html><head><title>Print</title>');
                doc.write('<style>');
                doc.write(css);
                doc.write(`@page { size: ${paperSize}; }`);
                doc.write('</style></head><body>');
                doc.write(opts.html);
                doc.write('</body></html>');
                doc.close();
                // Auto-open print dialog after a short delay
                setTimeout(() => {
                    try {
                        iframe.contentWindow.focus();
                        iframe.contentWindow.print();
                    } catch(e) {}
                }, 600);
                return { success: true, path: 'printed' };
            }
            return { success: false, error: 'No HTML content' };
        },

        // Dialog (web version: no native dialogs, just return mock)
        showSaveDialog: async (opts) => {
            return { canceled: true };
        }
    };
}
