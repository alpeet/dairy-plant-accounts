const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
    // App info
    getAppVersion: () => ipcRenderer.invoke('app:version'),

    // Dashboard
    getDashboard: () => ipcRenderer.invoke('db:dashboard'),
    globalSearch: (opts) => ipcRenderer.invoke('db:search', opts),

    // Parties
    getParties: (opts) => ipcRenderer.invoke('db:parties:list', opts),
    getParty: (id) => ipcRenderer.invoke('db:parties:get', id),
    saveParty: (party) => ipcRenderer.invoke('db:parties:save', party),
    deleteParty: (id) => ipcRenderer.invoke('db:parties:delete', id),
    getLedger: (opts) => ipcRenderer.invoke('db:parties:ledger', opts),

    // Products
    getProducts: (opts) => ipcRenderer.invoke('db:products:list', opts),
    getProduct: (id) => ipcRenderer.invoke('db:products:get', id),
    saveProduct: (product) => ipcRenderer.invoke('db:products:save', product),
    getUnits: (opts) => ipcRenderer.invoke('db:units:list', opts || {}),
    saveUnit: (unit) => ipcRenderer.invoke('db:units:save', unit),
    deactivateUnit: (code) => ipcRenderer.invoke('db:units:deactivate', code),
    getUnitUsage: (code) => ipcRenderer.invoke('db:units:usage', code),
    getProductUnitSettings: (opts) => ipcRenderer.invoke('db:units:product-settings', opts || {}),
    deleteProduct: (id) => ipcRenderer.invoke('db:products:delete', id),
    getProductRateHistory: (opts) => ipcRenderer.invoke('db:products:rate-history', opts),

    // Stock
    getStockCurrent: (opts) => ipcRenderer.invoke('db:stock:current', opts),
    getStockMovements: (opts) => ipcRenderer.invoke('db:stock:movements', opts),
    adjustStock: (data) => ipcRenderer.invoke('db:stock:adjust', data),

    // Sales
    getSales: (opts) => ipcRenderer.invoke('db:sales:list', opts),
    getSale: (id) => ipcRenderer.invoke('db:sales:get', id),
    saveSale: (sale) => ipcRenderer.invoke('db:sales:save', sale),
    deleteSale: (id, opts = {}) => ipcRenderer.invoke('db:sales:delete', { id, ...(opts || {}) }),
    cancelSale: (payload) => ipcRenderer.invoke('db:sales:cancel', payload),

    // Billing & Voucher Control
    getSequenceRegister: (opts) => ipcRenderer.invoke('db:documents:sequence-register', opts || {}),
    getBillingDashboard: (opts) => ipcRenderer.invoke('db:documents:billing-dashboard', opts || {}),
    peekDocumentNo: (opts) => ipcRenderer.invoke('db:documents:peek-number', opts || {}),
    logDocumentPrint: (opts) => ipcRenderer.invoke('db:documents:print-log', opts || {}),
    getPrintHistory: (opts) => ipcRenderer.invoke('db:documents:print-history', opts || {}),
    getCancellations: (opts) => ipcRenderer.invoke('db:documents:cancellations', opts || {}),

    // Statutory compliance
    getTaxInvoice: (opts) => ipcRenderer.invoke('db:tax-invoice:get', opts || {}),
    getStatutorySettings: () => ipcRenderer.invoke('db:statutory:settings-get'),
    saveStatutorySettings: (data) => ipcRenderer.invoke('db:statutory:settings-save', data),
    getCreditNotes: (opts) => ipcRenderer.invoke('db:credit-notes:list', opts || {}),
    getCreditNote: (id) => ipcRenderer.invoke('db:credit-notes:get', id),
    saveCreditNote: (data) => ipcRenderer.invoke('db:credit-notes:save', data),
    cancelCreditNote: (payload) => ipcRenderer.invoke('db:credit-notes:cancel', payload),
    getJournal: (opts) => ipcRenderer.invoke('db:general-ledger:journal', opts || {}),
    getTrialBalance: (opts) => ipcRenderer.invoke('db:general-ledger:trial-balance', opts || {}),
    getBalanceSheet: (opts) => ipcRenderer.invoke('db:general-ledger:balance-sheet', opts || {}),
    getCashFlow: (opts) => ipcRenderer.invoke('db:general-ledger:cash-flow', opts || {}),
    getTds: (opts) => ipcRenderer.invoke('db:tds:list', opts || {}),
    recordTds: (data) => ipcRenderer.invoke('db:tds:record', data),
    deleteTds: (id) => ipcRenderer.invoke('db:tds:delete', id),
    getTdsReport: (opts) => ipcRenderer.invoke('db:tds:report', opts || {}),
    getJournalAccounts: (opts) => ipcRenderer.invoke('db:journal:accounts:list', opts || {}),
    saveJournalAccount: (data) => ipcRenderer.invoke('db:journal:accounts:save', data),
    deleteJournalAccount: (id) => ipcRenderer.invoke('db:journal:accounts:delete', id),
    getJournalVouchers: (opts) => ipcRenderer.invoke('db:journal:list', opts || {}),
    getJournalRegister: (opts) => ipcRenderer.invoke('db:journal:register', opts || {}),
    getJournalVoucher: (id) => ipcRenderer.invoke('db:journal:get', id),
    getJournalAccountLedger: (opts) => ipcRenderer.invoke('db:journal:account-ledger', opts || {}),
    saveJournalVoucher: (data) => ipcRenderer.invoke('db:journal:save', data),
    approveJournalVoucher: (id) => ipcRenderer.invoke('db:journal:approve', id),
    returnJournalVoucher: (payload) => ipcRenderer.invoke('db:journal:return', payload),
    postJournalVoucher: (id) => ipcRenderer.invoke('db:journal:post', id),
    cancelJournalVoucher: (payload) => ipcRenderer.invoke('db:journal:cancel', payload),
    reverseJournalVoucher: (payload) => ipcRenderer.invoke('db:journal:reverse', payload),
    getFixedAssets: (opts) => ipcRenderer.invoke('db:fixed-assets:list', opts || {}),
    getFixedAsset: (id) => ipcRenderer.invoke('db:fixed-assets:get', id),
    saveFixedAsset: (data) => ipcRenderer.invoke('db:fixed-assets:save', data),
    disposeFixedAsset: (payload) => ipcRenderer.invoke('db:fixed-assets:dispose', payload),
    getFixedAssetReport: (opts) => ipcRenderer.invoke('db:fixed-assets:report', opts || {}),
    getDepreciationSchedule: (id) => ipcRenderer.invoke('db:fixed-assets:schedule', id),
    getAttachments: (opts) => ipcRenderer.invoke('db:attachments:list', opts || {}),
    saveAttachment: (data) => ipcRenderer.invoke('db:attachments:save', data),
    readAttachment: (id) => ipcRenderer.invoke('db:attachments:get', id),
    deleteAttachment: (id) => ipcRenderer.invoke('db:attachments:delete', id),
    getCbmsPayload: (id) => ipcRenderer.invoke('db:cbms:payload', id),
    queueCbmsInvoice: (id) => ipcRenderer.invoke('db:cbms:queue', id),
    submitCbmsInvoice: (id) => ipcRenderer.invoke('db:cbms:submit', id),
    getCbmsSubmissions: (opts) => ipcRenderer.invoke('db:cbms:list', opts || {}),
    exportCbmsBatch: (opts) => ipcRenderer.invoke('db:cbms:export', opts || {}),
    updateCbmsStatus: (payload) => ipcRenderer.invoke('db:cbms:update-status', payload),
    getVatReturn: (opts) => ipcRenderer.invoke('db:vat-returns:get', opts || {}),
    getVatAnnex13: (opts) => ipcRenderer.invoke('db:vat-returns:annex13', opts || {}),
    getVatSchedule8: (opts) => ipcRenderer.invoke('db:vat-returns:schedule8', opts || {}),
    getVatSalesBook: (opts) => ipcRenderer.invoke('db:vat-returns:sales-book', opts || {}),
    exportVatRegisterCsv: (opts) => ipcRenderer.invoke('db:vat-returns:export', opts || {}),
    getPeriodLocks: (opts) => ipcRenderer.invoke('db:period-locks:list', opts || {}),
    addPeriodLock: (data) => ipcRenderer.invoke('db:period-locks:add', data || {}),
    liftPeriodLock: (payload) => ipcRenderer.invoke('db:period-locks:lift', payload || {}),

    // Purchases
    getPurchases: (opts) => ipcRenderer.invoke('db:purchases:list', opts),
    getPurchase: (id) => ipcRenderer.invoke('db:purchases:get', id),
    savePurchase: (purchase) => ipcRenderer.invoke('db:purchases:save', purchase),
    deletePurchase: (id) => ipcRenderer.invoke('db:purchases:delete', id),
    cancelPurchase: (payload) => ipcRenderer.invoke('db:purchases:cancel', payload),

    // Milk Collections
    getMilkCollections: (opts) => ipcRenderer.invoke('db:milk:list', opts),
    getMilkCollection: (id) => ipcRenderer.invoke('db:milk:get', id),
    saveMilkCollection: (data) => ipcRenderer.invoke('db:milk:save', data),
    deleteMilkCollection: (id) => ipcRenderer.invoke('db:milk:delete', id),
    getMilkSummary: (opts) => ipcRenderer.invoke('db:milk:summary', opts),

    // Milk Quality Control & Laboratory
    getLabDashboard: (opts) => ipcRenderer.invoke('db:lab:dashboard', opts),
    getLabSamples: (opts) => ipcRenderer.invoke('db:lab:samples', opts),
    getLabSample: (id) => ipcRenderer.invoke('db:lab:sample', id),
    saveLabSample: (data) => ipcRenderer.invoke('db:lab:sample-save', data),
    deleteLabSample: (id) => ipcRenderer.invoke('db:lab:sample-delete', id),
    getLabCollections: (opts) => ipcRenderer.invoke('db:lab:collections', opts),
    saveLabAnalyser: (data) => ipcRenderer.invoke('db:lab:analyser', data),
    saveLabLactometer: (data) => ipcRenderer.invoke('db:lab:lactometer', data),
    previewLabSnf: (data) => ipcRenderer.invoke('db:lab:preview', data),
    approveLabResult: (data) => ipcRenderer.invoke('db:lab:approve', data),
    saveLabGerber: (data) => ipcRenderer.invoke('db:lab:gerber', data),
    saveLabFreshness: (data) => ipcRenderer.invoke('db:lab:freshness', data),
    saveLabAdulteration: (data) => ipcRenderer.invoke('db:lab:adulteration', data),
    saveLabPhysical: (data) => ipcRenderer.invoke('db:lab:physical', data),
    saveLabMicro: (data) => ipcRenderer.invoke('db:lab:micro', data),
    reviewLabAssessment: (data) => ipcRenderer.invoke('db:lab:review', data),
    getLabSupplierQuality: (opts) => ipcRenderer.invoke('db:lab:supplier-quality', opts),
    getLabProcurement: (opts) => ipcRenderer.invoke('db:lab:procurement', opts),
    getLabReport: (opts) => ipcRenderer.invoke('db:lab:report', opts),
    getLabSettings: () => ipcRenderer.invoke('db:lab:settings-get'),
    saveLabSettings: (data) => ipcRenderer.invoke('db:lab:settings-save', data),
    getLabEquipment: () => ipcRenderer.invoke('db:lab:equipment'),
    saveLabEquipment: (data) => ipcRenderer.invoke('db:lab:equipment-save', data),
    deleteLabEquipment: (id) => ipcRenderer.invoke('db:lab:equipment-delete', id),
    exportLab: (opts) => ipcRenderer.invoke('export:lab', opts),
    exportLabReport: (opts) => ipcRenderer.invoke('export:lab-report', opts),

    // Farmer Payments
    getFarmerOutstanding: () => ipcRenderer.invoke('db:farmer:outstanding'),
    bulkPayFarmers: (data) => ipcRenderer.invoke('db:farmer:bulk-pay', data),

    // Reports
    getSalesReport: (opts) => ipcRenderer.invoke('db:reports:sales', opts),
    getPurchasesReport: (opts) => ipcRenderer.invoke('db:reports:purchases', opts),
    getDayBook: (opts) => ipcRenderer.invoke('db:reports:daybook', opts),
    getReceivables: () => ipcRenderer.invoke('db:reports:receivables'),
    getPayables: () => ipcRenderer.invoke('db:reports:payables'),
    getAgeingReport: (opts) => ipcRenderer.invoke('db:reports:ageing', opts),
    getAgeingPartyDetail: (opts) => ipcRenderer.invoke('db:reports:ageing-party', opts),
    getProfitLossHeadDetail: (opts) => ipcRenderer.invoke('db:reports:profit-loss-head', opts),
    getPurchaseVsSales: (opts) => ipcRenderer.invoke('db:reports:purchase-vs-sales', opts),
    getPurchaseVsSalesHTML: (opts) => ipcRenderer.invoke('db:reports:purchase-vs-sales-html', opts),
    getSalesRegister: (opts) => ipcRenderer.invoke('db:reports:sales-register', opts),
    getPurchaseRegister: (opts) => ipcRenderer.invoke('db:reports:purchase-register', opts),
    getProfitLoss: (opts) => ipcRenderer.invoke('db:reports:profit-loss', opts),
    getProfitLossByMonth: (opts) => ipcRenderer.invoke('db:reports:profit-loss-by-month', opts),
    getMonthlyReport: (opts) => ipcRenderer.invoke('db:reports:monthly-report', opts),
    getMonthlyReportLine: (opts) => ipcRenderer.invoke('db:reports:monthly-report-line', opts),
    listPrepaidExpenses: (opts) => ipcRenderer.invoke('db:prepaid-expenses:list', opts),
    savePrepaidExpense: (data) => ipcRenderer.invoke('db:prepaid-expenses:save', data),
    getPrepaidSummary: (opts) => ipcRenderer.invoke('db:prepaid-expenses:summary', opts),
    seedAdvanceRent: () => ipcRenderer.invoke('db:prepaid-expenses:seed-advance-rent'),
    exportMonthlyReport: (opts) => ipcRenderer.invoke('export:monthly-report', opts),
    getCompanyLedger: (opts) => ipcRenderer.invoke('db:reports:company-ledger', opts),
    getExpenseAnalysis: (opts) => ipcRenderer.invoke('db:reports:expense-analysis', opts),
    getBoardReport: (opts) => ipcRenderer.invoke('db:reports:board-report', opts),
    getManagementReport: (opts) => ipcRenderer.invoke('db:reports:management', opts),
    getStockStatement: (opts) => ipcRenderer.invoke('db:reports:stock-statement', opts),
    getEnhancedDaybook: (opts) => ipcRenderer.invoke('db:reports:enhanced-daybook', opts),
    getTodaySummary: () => ipcRenderer.invoke('db:reports:today-summary'),
    getFarmerStatement: (opts) => ipcRenderer.invoke('db:reports:farmer-statement', opts),

    // Accounting core — cash/bank position, sale settlements, reconciliation
    getCashBankPosition: (opts) => ipcRenderer.invoke('db:accounting:cash-bank', opts),
    getSaleSettlements: (opts) => ipcRenderer.invoke('db:accounting:sale-settlements', opts),
    getAccountingReconciliation: (opts) => ipcRenderer.invoke('db:accounting:reconciliation', opts),
    classifyBankRow: (row) => ipcRenderer.invoke('db:accounting:classify-bank-row', row),

    // Statements
    getPartyStatement: (opts) => ipcRenderer.invoke('db:statements:party', opts),
    getPartyAccountSummary: (opts) => ipcRenderer.invoke('db:parties:account-summary', opts),
    getPartiesWithBalance: (opts) => ipcRenderer.invoke('db:statements:parties-with-balance', opts),

    // Daily Cash Collection
    getDailyCashCollection: (opts) => ipcRenderer.invoke('db:cash:daily-collection', opts),
    saveCashCollection: (data) => ipcRenderer.invoke('db:cash:collection-save', data),
    deleteCashCollection: (id) => ipcRenderer.invoke('db:cash:collection-delete', id),

    // Denomination
    getDenominations: (opts) => ipcRenderer.invoke('db:denominations:list', opts),
    getDenomination: (id) => ipcRenderer.invoke('db:denominations:get', id),
    getDenominationByDate: (date) => ipcRenderer.invoke('db:denominations:get-by-date', { date }),
    saveDenomination: (data) => ipcRenderer.invoke('db:denominations:save', data),
    deleteDenomination: (id) => ipcRenderer.invoke('db:denominations:delete', id),

    // Petty Cash
    getPettyCashList: (opts) => ipcRenderer.invoke('db:petty-cash:list', opts),
    getPettyCash: (id) => ipcRenderer.invoke('db:petty-cash:get', id),
    savePettyCash: (data) => ipcRenderer.invoke('db:petty-cash:save', data),
    deletePettyCash: (id) => ipcRenderer.invoke('db:petty-cash:delete', id),
    getPettyCashSummary: (opts) => ipcRenderer.invoke('db:petty-cash:summary', opts),
    assignPettyCashParty: (data) => ipcRenderer.invoke('db:petty-cash:assign-party', data),
    getPettyCashPartyReview: () => ipcRenderer.invoke('db:petty-cash:party-review'),

    // Bank Transactions
    getBankList: (opts) => ipcRenderer.invoke('db:bank:list', opts),
    getBankTransaction: (id) => ipcRenderer.invoke('db:bank:get', id),
    saveBankTransaction: (data) => ipcRenderer.invoke('db:bank:save', data),
    deleteBankTransaction: (id) => ipcRenderer.invoke('db:bank:delete', id),
    getBankReviewQueue: () => ipcRenderer.invoke('db:bank:review-queue'),
    getBankStatement: (opts) => ipcRenderer.invoke('db:bank:statement', opts),
    matchBankTransaction: (data) => ipcRenderer.invoke('db:bank:match', data),
    setBankAccountingClass: (data) => ipcRenderer.invoke('db:bank:class', data),
    postBankToLedger: (id) => ipcRenderer.invoke('db:bank:post', id),
    // Multi-bank accounts
    getBankAccounts: (opts) => ipcRenderer.invoke('db:bank:accounts', opts),
    getBankAccount: (id) => ipcRenderer.invoke('db:bank:account-get', id),
    saveBankAccount: (data) => ipcRenderer.invoke('db:bank:account-save', data),
    setBankAccountStatus: (data) => ipcRenderer.invoke('db:bank:account-status', data),
    deleteBankAccount: (id) => ipcRenderer.invoke('db:bank:account-delete', id),
    saveBankTransfer: (data) => ipcRenderer.invoke('db:bank:transfer', data),
    reconcileBank: (data) => ipcRenderer.invoke('db:bank:reconcile', data),
    exportBankStatement: (opts) => ipcRenderer.invoke('export:bank-statement', opts),
    // Bank Centre — categories, statement import, reconciliation, dashboard, reports
    getBankCategories: (opts) => ipcRenderer.invoke('db:bank:categories', opts),
    saveBankCategory: (data) => ipcRenderer.invoke('db:bank:category-save', data),
    getBankAccountsMasked: (opts) => ipcRenderer.invoke('db:bank:accounts-masked', opts),
    getBankDashboard: (params) => ipcRenderer.invoke('db:bank:dashboard', params),
    getBankReport: (params) => ipcRenderer.invoke('db:bank:report', params),
    pickBankStatement: (params) => ipcRenderer.invoke('db:bank:statement-pick', params),
    previewBankStatement: (params) => ipcRenderer.invoke('db:bank:statement-preview', params),
    commitBankStatement: (params) => ipcRenderer.invoke('db:bank:statement-commit', params),
    getBankImportBatches: (params) => ipcRenderer.invoke('db:bank:import-batches', params),
    getBankStatementLines: (params) => ipcRenderer.invoke('db:bank:statement-lines', params),
    runBankReconciliation: (params) => ipcRenderer.invoke('db:bank:recon-run', params),
    getBankReconRuns: (params) => ipcRenderer.invoke('db:bank:recon-runs', params),
    getBankReconRun: (id) => ipcRenderer.invoke('db:bank:recon-get', id),
    confirmBankReconMatch: (data) => ipcRenderer.invoke('db:bank:recon-confirm', data),
    closeBankReconRun: (data) => ipcRenderer.invoke('db:bank:recon-close', data),
    reverseBankTransaction: (data) => ipcRenderer.invoke('db:bank:reverse', data),
    exportBankReport: (opts) => ipcRenderer.invoke('export:bank-report', opts),

    // Salary
    getSalaryList: (opts) => ipcRenderer.invoke('db:salary:list', opts),
    getSalaryRecord: (id) => ipcRenderer.invoke('db:salary:get', id),
    saveSalaryRecord: (data) => ipcRenderer.invoke('db:salary:save', data),
    deleteSalaryRecord: (id) => ipcRenderer.invoke('db:salary:delete', id),
    getSalarySummary: (opts) => ipcRenderer.invoke('db:salary:summary', opts),
    listEmployees: (opts) => ipcRenderer.invoke('db:salary:employees', opts),
    saveEmployee: (data) => ipcRenderer.invoke('db:salary:employees-save', data),
    findDuplicateEmployees: () => ipcRenderer.invoke('db:salary:employees-dupes'),
    mergeEmployees: (params) => ipcRenderer.invoke('db:salary:employees-merge', params),
    deleteEmployee: (id) => ipcRenderer.invoke('db:salary:employees-delete', id),

    // Vehicle Expenses
    getVehicleExpenses: (opts) => ipcRenderer.invoke('db:vehicle-expenses:list', opts),
    getVehicleExpense: (id) => ipcRenderer.invoke('db:vehicle-expenses:get', id),
    saveVehicleExpense: (data) => ipcRenderer.invoke('db:vehicle-expenses:save', data),
    deleteVehicleExpense: (id) => ipcRenderer.invoke('db:vehicle-expenses:delete', id),
    getVehicleExpensesSummary: (opts) => ipcRenderer.invoke('db:vehicle-expenses:summary', opts),

    // Other Expenses
    getOtherExpenses: (opts) => ipcRenderer.invoke('db:other-expenses:list', opts),
    getOtherExpense: (id) => ipcRenderer.invoke('db:other-expenses:get', id),
    saveOtherExpense: (data) => ipcRenderer.invoke('db:other-expenses:save', data),
    deleteOtherExpense: (id) => ipcRenderer.invoke('db:other-expenses:delete', id),
    getExpenseCategories: () => ipcRenderer.invoke('db:other-expenses:categories'),
    getExpensesSummary: (opts) => ipcRenderer.invoke('db:other-expenses:summary', opts),

    // Routes
    getRoutes: (opts) => ipcRenderer.invoke('db:routes:list', opts),
    getRoute: (id) => ipcRenderer.invoke('db:routes:get', id),
    saveRoute: (data) => ipcRenderer.invoke('db:routes:save', data),
    deleteRoute: (id) => ipcRenderer.invoke('db:routes:delete', id),
    getRouteSummary: (opts) => ipcRenderer.invoke('db:routes:summary', opts),

    // Rate Charts
    getRateCharts: () => ipcRenderer.invoke('db:rates:list'),
    getRateChart: (id) => ipcRenderer.invoke('db:rates:get', id),
    saveRateChart: (data) => ipcRenderer.invoke('db:rates:save', data),
    deleteRateChart: (id) => ipcRenderer.invoke('db:rates:delete', id),
    getEffectiveRate: (date, opts) => ipcRenderer.invoke('db:rates:effective', Object.assign({ date }, opts || {})),
    resolveMilkRate: (data) => ipcRenderer.invoke('db:rates:resolve', data),
    calculateMilkRate: (data) => ipcRenderer.invoke('db:rates:calculate', data),

    // Production
    getProductionBatches: (opts) => ipcRenderer.invoke('db:production:list', opts),
    getProductionBatch: (id) => ipcRenderer.invoke('db:production:get', id),
    saveProductionBatch: (data) => ipcRenderer.invoke('db:production:save', data),
    deleteProductionBatch: (id) => ipcRenderer.invoke('db:production:delete', id),
    getProcessTypes: () => ipcRenderer.invoke('db:production:process-types'),

    // Production Costing — lots, FIFO COGS, NRV, wastage, reconciliation
    getLotCutover: () => ipcRenderer.invoke('db:costing:lot-cutover'),
    setLotCutover: (date) => ipcRenderer.invoke('db:costing:lot-cutover', { date }),
    getMilkLots: (opts) => ipcRenderer.invoke('db:costing:milk-lots', opts),
    getStockLots: (opts) => ipcRenderer.invoke('db:costing:stock-lots', opts),
    suggestMilkConsumption: (params) => ipcRenderer.invoke('db:costing:suggest-consumption', params),
    previewBatchCosting: (data) => ipcRenderer.invoke('db:costing:preview-batch', data),
    postProductionBatchCosted: (data) => ipcRenderer.invoke('db:costing:post-batch', data),
    reverseProductionBatch: (id, reason) => ipcRenderer.invoke('db:costing:reverse-batch', { id, reason }),
    getExpiredLots: (params) => ipcRenderer.invoke('db:costing:expired-lots', params),
    writeOffExpiredStock: (params) => ipcRenderer.invoke('db:costing:write-off-expired', params),
    recordWastage: (data) => ipcRenderer.invoke('db:costing:record-wastage', data),
    getWastageReport: (opts) => ipcRenderer.invoke('db:costing:wastage-report', opts),
    getDailyReconciliation: (opts) => ipcRenderer.invoke('db:costing:daily-reconciliation', opts),
    getBatchMargin: (opts) => ipcRenderer.invoke('db:costing:batch-margin', opts),
    createOpeningStockLots: (data) => ipcRenderer.invoke('db:costing:opening-lots', data),

    // Scientific Dairy Costing reports (read-only)
    getDailyMilkCost: (params) => ipcRenderer.invoke('db:dairy:daily-milk-cost', params),
    getMilkFlow: (params) => ipcRenderer.invoke('db:dairy:milk-flow', params),
    getDailySalesRealization: (params) => ipcRenderer.invoke('db:dairy:sales-realization', params),
    getDailyMilkCostVsSales: (params) => ipcRenderer.invoke('db:dairy:cost-vs-sales', params),
    getProductCostReport: (params) => ipcRenderer.invoke('db:dairy:product-cost', params),
    getStockLedger: (params) => ipcRenderer.invoke('db:dairy:stock-ledger', params),
    getInventoryValuation: (params) => ipcRenderer.invoke('db:dairy:inventory-valuation', params),
    getManagementDashboard: (params) => ipcRenderer.invoke('db:dairy:dashboard', params),
    getDailyClosing: (params) => ipcRenderer.invoke('db:dairy:daily-closing', params),
    getDailyStockStatement: (params) => ipcRenderer.invoke('db:dairy:daily-stock-statement', params),
    getMilkMonthReconciliation: (params) => ipcRenderer.invoke('db:dairy:milk-month-reconciliation', params),
    getSaleTraceability: (params) => ipcRenderer.invoke('db:dairy:sale-traceability', params),
    getBatchTraceability: (params) => ipcRenderer.invoke('db:dairy:batch-traceability', params),

    // Production Setup (processing overheads + yield standards)
    getProductionOverheads: (params) => ipcRenderer.invoke('db:prod-settings:overheads', params),
    saveProductionOverhead: (data) => ipcRenderer.invoke('db:prod-settings:overheads-save', data),
    deleteProductionOverhead: (id) => ipcRenderer.invoke('db:prod-settings:overheads-delete', { id }),
    getYieldStandards: (params) => ipcRenderer.invoke('db:prod-settings:yields', params),
    saveYieldStandard: (data) => ipcRenderer.invoke('db:prod-settings:yields-save', data),
    deleteYieldStandard: (id) => ipcRenderer.invoke('db:prod-settings:yields-delete', { id }),

    // Bulk (date-wise) entry — same backend as single entry & Excel import
    saveBulkCollections: (data) => ipcRenderer.invoke('db:bulk:save-collections', data),
    saveBulkPurchases: (data) => ipcRenderer.invoke('db:bulk:save-purchases', data),
    saveBulkSales: (data) => ipcRenderer.invoke('db:bulk:save-sales', data),
    loadBulkCollections: (params) => ipcRenderer.invoke('db:bulk:load-collections', params),
    loadBulkPurchases: (params) => ipcRenderer.invoke('db:bulk:load-purchases', params),
    loadBulkSales: (params) => ipcRenderer.invoke('db:bulk:load-sales', params),

    // Payment accounting by transaction type
    getPaymentTransactionTypes: () => ipcRenderer.invoke('db:payments:transaction-types'),
    getAdvanceRecoveryRegister: (params) => ipcRenderer.invoke('db:payments:advance-register', params),
    getLoanAdvanceBalances: (params) => ipcRenderer.invoke('db:payments:loan-advance-balances', params),

    // Partner Capital
    getPartnerCapitalList: (opts) => ipcRenderer.invoke('db:partners:capital-list', opts),
    getPartnerCapital: (id) => ipcRenderer.invoke('db:partners:capital-get', id),
    savePartnerCapital: (data) => ipcRenderer.invoke('db:partners:capital-save', data),
    deletePartnerCapital: (id) => ipcRenderer.invoke('db:partners:capital-delete', id),
    getPartnerStatement: (opts) => ipcRenderer.invoke('db:partners:statement', opts),
    getPartnersWithBalance: () => ipcRenderer.invoke('db:partners:with-balance'),

    // Post-Dated Cheques (PDC register)
    getPdcList: (opts) => ipcRenderer.invoke('db:pdc:list', opts),
    getPdcCheque: (id) => ipcRenderer.invoke('db:pdc:get', id),
    getPdcPosition: () => ipcRenderer.invoke('db:pdc:position'),
    getPdcOpenDocuments: (opts) => ipcRenderer.invoke('db:pdc:open-documents', opts),
    savePdcCheque: (data) => ipcRenderer.invoke('db:pdc:save', data),
    allocatePdc: (data) => ipcRenderer.invoke('db:pdc:allocate', data),
    depositPdc: (data) => ipcRenderer.invoke('db:pdc:deposit', data),
    clearPdc: (data) => ipcRenderer.invoke('db:pdc:clear', data),
    bouncePdc: (data) => ipcRenderer.invoke('db:pdc:bounce', data),
    cancelPdc: (data) => ipcRenderer.invoke('db:pdc:cancel', data),
    deletePdcCheque: (id) => ipcRenderer.invoke('db:pdc:delete', id),
    getPdcRegisterReport: (opts) => ipcRenderer.invoke('db:pdc:register-report', opts),
    getPdcDueReport: (opts) => ipcRenderer.invoke('db:pdc:due-report', opts),
    getPdcBouncedReport: (opts) => ipcRenderer.invoke('db:pdc:bounced-report', opts),

    // Audit
    getAuditLogs: (opts) => ipcRenderer.invoke('db:audit:logs', opts),

    // Payments
    savePayment: (payment) => ipcRenderer.invoke('db:payments:save', payment),
    getPayments: (opts) => ipcRenderer.invoke('db:payments:list', opts),
    deletePayment: (id, opts = {}) => ipcRenderer.invoke('db:payments:delete', { id, ...(opts || {}) }),
    cancelPayment: (payload) => ipcRenderer.invoke('db:payments:cancel', payload),
    updatePayment: (data) => ipcRenderer.invoke('db:payments:update', data),
    allocateAdvance: (data) => ipcRenderer.invoke('db:advances:allocate', data),
    getAdvanceAllocations: (params) => ipcRenderer.invoke('db:advances:allocations', params),
    getDateReview: () => ipcRenderer.invoke('db:dates:review'),

    // Cash Deposits
    getCashDeposits: (opts) => ipcRenderer.invoke('db:cash-deposits:list', opts),
    getCashDeposit: (id) => ipcRenderer.invoke('db:cash-deposits:get', id),
    saveCashDeposit: (data) => ipcRenderer.invoke('db:cash-deposits:save', data),
    deleteCashDeposit: (id) => ipcRenderer.invoke('db:cash-deposits:delete', id),
    getCashDepositSummary: (opts) => ipcRenderer.invoke('db:cash-deposits:summary', opts),

    // Settings
    getSettings: () => ipcRenderer.invoke('db:settings:get'),
    saveSettings: (settings) => ipcRenderer.invoke('db:settings:save', settings),
    getTableInfo: () => ipcRenderer.invoke('db:table-info'),

    // Data Integrity Doctor (read-only)
    runIntegrityCheck: (opts) => ipcRenderer.invoke('db:integrity:run', opts),

    // Email
    sendEmail: (opts) => ipcRenderer.invoke('email:send', opts),

    // CSV data exchange
    getCSVTables: () => ipcRenderer.invoke('data-csv:tables'),
    getCSVSample: (table) => ipcRenderer.invoke('data-csv:sample', { table }),
    exportCSV: (table) => ipcRenderer.invoke('data-csv:export', { table }),
    importCSV: (table, csv) => ipcRenderer.invoke('data-csv:import', { table, csv }),
    exportAllCSV: () => ipcRenderer.invoke('data-csv:export-all'),

    // Authentication (desktop)
    getAuthStatus: () => ipcRenderer.invoke('auth:status'),
    setupAdmin: (data) => ipcRenderer.invoke('auth:setup', data),
    login: (data) => ipcRenderer.invoke('auth:login', data),
    logout: () => ipcRenderer.invoke('auth:logout'),
    getCurrentUser: () => ipcRenderer.invoke('auth:me'),

    // User management (desktop, admin only)
    listUsers: () => ipcRenderer.invoke('auth:users:list'),
    createUser: (data) => ipcRenderer.invoke('auth:users:create', data),
    deleteUser: (id) => ipcRenderer.invoke('auth:users:delete', id),
    changePassword: (data) => ipcRenderer.invoke('auth:users:change-password', data),

    // Export to Daily Account Pro Excel
    exportDailyAccount: (opts) => ipcRenderer.invoke('export:daily-account', opts),
    exportStockStatement: (opts) => ipcRenderer.invoke('export:stock-statement', opts),
    exportAgeing: (opts) => ipcRenderer.invoke('export:ageing', opts),
    exportPurchaseVsSales: (opts) => ipcRenderer.invoke('export:purchase-vs-sales', opts),

    // Import from Dairy Account Pro Excel (filePath optional — shows a picker when omitted)
    importExcelFromFile: (opts) => ipcRenderer.invoke('excel:import-file', opts),
    syncExcel: (opts) => ipcRenderer.invoke('excel:sync', opts),

    // Fresh Start / Handover Reset (backup-first workflow)
    getCleanupStatus: () => ipcRenderer.invoke('db:cleanup:status'),
    getStorageInfo: () => ipcRenderer.invoke('db:storage-info'),
    setSecurityCode: (payload) => ipcRenderer.invoke('db:cleanup:security-code', payload),
    performDataCleanup: (payload) => ipcRenderer.invoke('db:cleanup:perform', payload),
    freshStartBackupSaveAs: () => ipcRenderer.invoke('db:fresh-start:backup-save-as'),

    // Backup
    backupDatabase: () => ipcRenderer.invoke('db:backup'),
    listBackups: () => ipcRenderer.invoke('db:backup:list'),
    deleteBackup: (filename) => ipcRenderer.invoke('db:backup:delete', filename),
    downloadBackupFile: (filename) => ipcRenderer.invoke('db:backup:download', filename),
    restoreBackup: (filename) => ipcRenderer.invoke('db:restore', filename),
    restoreBackupFromFile: () => ipcRenderer.invoke('db:restore:from-file'),
    getDatabasePath: () => ipcRenderer.invoke('db:path'),

    // Print / PDF
    printToPDF: (opts) => ipcRenderer.invoke('print:pdf', opts),
    printToPDFBuffer: (opts) => ipcRenderer.invoke('print:pdfBuffer', opts),

    // WhatsApp invoice delivery (official Cloud API — the message itself is
    // sent by the main process so the token never reaches the renderer)
    previewWhatsApp: (opts) => ipcRenderer.invoke('wa:preview', opts),
    sendWhatsAppInvoice: (opts) => ipcRenderer.invoke('wa:send-invoice', opts),
    retryWhatsAppDelivery: (opts) => ipcRenderer.invoke('wa:retry', opts),
    getWhatsAppDeliveries: (opts) => ipcRenderer.invoke('wa:deliveries', opts),
    getWhatsAppReport: (opts) => ipcRenderer.invoke('wa:report', opts),
    refreshWhatsAppStatus: (opts) => ipcRenderer.invoke('wa:refresh-status', opts),
    checkWhatsAppNumber: (opts) => ipcRenderer.invoke('wa:number', opts),

    // Dialog
    showSaveDialog: (opts) => ipcRenderer.invoke('dialog:save', opts)
});
