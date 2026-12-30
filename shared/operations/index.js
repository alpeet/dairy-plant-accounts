/**
 * Prarambha Account & Stock Management — Operations Index
 * =======================================
 * Exports all shared business operations for use by
 * both the Electron desktop app (main.js) and the web server (server.js).
 *
 * Usage:
 *   const ops = require('./shared/operations');
 *   const dashboard = ops.getDashboard(db);
 *   ops.saveSale(db, saleData);
 */

const { getDashboard } = require('./dashboard');
const { globalSearch } = require('./search');
const accountingDates = require('./accounting_dates');

const {
    listParties, getParty, saveParty, deleteParty, getPartyLedger
} = require('./parties');

const whatsappApi = require('./whatsapp');
const whatsappDelivery = require('./whatsapp_delivery');

const {
    listProducts, getProduct, saveProduct, deleteProduct, getProductRateHistory
} = require('./products');

const {
    ensureUnits, listUnits, saveUnit, deactivateUnit, unitUsage, productUnitSettings
} = require('./units');
const unitConversion = require('./unit_conversion');

const {
    getCurrentStock, getStockMovements, adjustStock
} = require('./stock');

const {
    listSales, getSale, saveSale, deleteSale, cancelSale
} = require('./sales');
const documents = require('./documents');
const taxInvoice = require('./tax_invoice');
const taxSettings = require('./tax_and_statutory_settings');
const creditNotes = require('./credit_notes');
const generalLedger = require('./general_ledger');
const tds = require('./tds');
const fixedAssets = require('./fixed_assets');
const attachments = require('./attachments');
const cbms = require('./cbms');
const vatReturns = require('./vat_returns');
const periodLocks = require('./period_locks');
const statutorySchema = require('./statutory_schema');

const {
    listPurchases, getPurchase, savePurchase, deletePurchase, cancelPurchase
} = require('./purchases');

const {
    getOrCreateRawMilkProduct,
    listMilkCollections, getMilkCollection,
    saveMilkCollection, deleteMilkCollection, getMilkSummary
} = require('./milk');

const {
    getFarmerOutstanding, bulkPayFarmers
} = require('./farmer');

const {
    savePayment, listPayments, deletePayment, cancelPayment, updatePayment,
    postPaymentLedger, normalizeTransactionType,
    ensureAdvanceAllocations, applyAdvanceToPurchase, listAdvanceAllocations
} = require('./payments');

const {
    getSalesReport, getPurchasesReport, getDaybook, getReceivables, getPayables,
    getSalesRegister, getPurchaseRegister, getTodaySummary, getFarmerStatement
} = require('./reports');

const {
    getSettings, getSettingsForUi, saveSettings
} = require('./settings');

const { backupDatabase, backupDatabaseToPath, restoreDatabase, restoreDatabaseFromPath, listBackups, deleteBackup, formatFileSize, getBackupDir } = require('./backup');

// ── New modules ──
const { getPartyStatement, listPartiesWithBalance } = require('./statements');
const { getPartyAccountSummary } = require('./party_account');
const { getDailyCashCollection, saveCashCollection, deleteCashCollection } = require('./cash');
const {
    listDenominations, getDenomination, getDenominationByDate,
    saveDenomination, deleteDenomination
} = require('./denominations');
const {
    listPettyCash, getPettyCash, savePettyCash, deletePettyCash, getPettyCashSummary,
    assignPettyCashParty, getPettyCashPartyReviewStats
} = require('./petty_cash');
const {
    listSalaryRecords, getSalaryRecord, saveSalaryRecord, deleteSalaryRecord, getSalarySummary,
    listEmployees, saveEmployee, deleteEmployee,
    isValidEmployeeName, resolveEmployee, findDuplicateEmployees, mergeEmployees
} = require('./salary');
const {
    listVehicleExpenses, getVehicleExpense, saveVehicleExpense,
    deleteVehicleExpense, getVehicleExpensesSummary
} = require('./vehicle');
const {
    listOtherExpenses, getOtherExpense, saveOtherExpense,
    deleteOtherExpense, getExpenseCategories, getExpensesSummary,
    isIncomeCategory
} = require('./expenses');
const { logAudit, getAuditLogs } = require('./audit');
const bankCentre = require('./bank_centre');
const { mobileBank } = require('./mobile');
const { getFreshStartStatus, getFreshStartWipePlan, setSecurityCode, performCleanup, verifyBackupFile, FRESH_START_KEEP_TABLES } = require('./data_cleanup');
const { runIntegrityChecks } = require('./integrity');
const { getTableInfo } = require('./table_info');
const { sendEmail, getSmtpSettings, isValidEmail } = require('./email');

// ── Financial Reports ──
const { getProfitLoss, getProfitLossByMonth, getStockStatement, getEnhancedDaybook, getProfitLossHeadDetail } = require('./financial_reports');

// ── Receivables / Payables Ageing — 0–15 / 16–30 / 31–60 / 60+ buckets per party
const ageing = require('./ageing');

// ── Milk Quality Control & Laboratory — samples, analyser/lactometer/Gerber
// tests, freshness and adulteration screening, quality assessment and reports.
// Read-only with respect to money: nothing here posts to the ledger.
const lab = require('./lab');

// ── Monthly Report — period activity + per-month closing balances, income and
// expense heads, and the reconciliation checks behind every figure.
const monthlyReport = require('./monthly_report');
// ── Monthly Report drill-down: every line traced to the records behind it.
const reportDrilldown = require('./report_drilldown');

// ── Prepaid expenses (advance rent): an unused payment is an asset, and only
// the month used reaches the P&L.
const prepaidRent = require('./prepaid_rent');

// ── Company Ledger — one page with every major financial movement, grouped
// daily / weekly / monthly, proving it agrees with the P&L on every call.
const { getCompanyLedger } = require('./company_ledger');

// ── Management reports — one expense vocabulary, Expense Analysis, Board
// Report and the daily/weekly/monthly management report (Phases 11–16).
const {
    EXPENSE_CATEGORIES, normalizeExpenseCategory,
    getExpenseAnalysis, getBoardReport, getManagementReport
} = require('./management_reports');

// ── Purchase vs Sales — daily comparison of the original purchase bills and
// sales invoices (never Party_Ledger, never payments/collections).
const { getPurchaseVsSales } = require('./purchase_vs_sales');

// ── Cash Deposits ──
const {
    listCashDeposits, getCashDeposit, saveCashDeposit,
    deleteCashDeposit, getCashDepositSummary, generateDepositNo
} = require('./cash_deposit');

// ── Routes, Rates, Production, Partners ──
const { listRoutes, getRoute, saveRoute, deleteRoute, getRouteSummary } = require('./routes');
const { listRateCharts, getRateChart, saveRateChart, deleteRateChart, getEffectiveRate, calculateMilkRate, resolveMilkRate, rateOverrideError } = require('./rates');
const { listProductionBatches, getProductionBatch, saveProductionBatch, deleteProductionBatch, getProcessTypes } = require('./production');
const { listPartnerCapital, getPartnerCapital, savePartnerCapital, deletePartnerCapital, getPartnerStatement, listPartnersWithBalance } = require('./partners');

// ── Production Costing — lots, FIFO, NRV, real COGS ──
const costing = require('./production_costing');

// ── Scientific dairy costing reports — weighted-avg daily milk cost, milk flow,
// sales realization/L, product cost, stock ledger, dashboard, daily closing,
// traceability. Read-only over the lot engine + quantity ledger.
const dairyCosting = require('./dairy_costing');

// ── Production Setup — configurable processing overheads + yield standards ──
const productionSettings = require('./production_settings');

// ── Bank Transactions ──
const {
    ensureBankTable, listBankTransactions, getBankTransaction, getBankReviewQueue,
    getBankStatement, saveBankTransaction, deleteBankTransaction, setBankMatch,
    setBankAccountingClass,
    postBankToLedger, importBankRows, findPartyByName, normalizeName,
    bankRowClass, isNonPartyRow,
    // multi-bank account master
    ensureBankAccounts, migrateBankAccounts, listBankAccounts, getBankAccount,
    saveBankAccount, setBankAccountStatus, deleteBankAccount, findBankAccount,
    saveBankTransfer, reconcileBank, ACCOUNT_TYPES, TXN_CATEGORIES,
    TXN_CATEGORY_LABELS, SYSTEM_ACCOUNT_NAME
} = require('./bank');

// ── Accounting core (money precision, account mapping, settlement, reconcile) ──
const accounting = require('./accounting');

// ── Bulk (date-wise) entry — same backend as single entry & Excel import ──
const bulkEntry = require('./bulk_entry');

// ── Post-Dated Cheques (PDC register + lifecycle) ──
const {
    listPdcCheques, getPdcCheque, listPdcOpenDocuments, getPdcPosition,
    getPdcRegisterReport, getPdcDueReport, getPdcBouncedReport,
    savePdcCheque, allocatePdc, setPdcStatus, deletePdcCheque,
    ensurePdcTables, newPdcDefaults, PDC_STATUSES, PDC_TYPES,
    PDC_TRANSITIONS, PDC_PERMISSIONS, PDC_ACTIONS
} = require('./pdc');

module.exports = {
    // Dashboard
    getDashboard,

    // Global search
    globalSearch,

    // Parties
    listParties, getParty, saveParty, deleteParty, getPartyLedger,

    // WhatsApp invoice delivery — official Meta Cloud API only. 'accepted'
    // means Meta queued it; only a signed webhook can report delivered/read.
    sendInvoiceWhatsApp: whatsappDelivery.sendInvoice,
    retryWhatsAppDelivery: whatsappDelivery.retryDelivery,
    listWhatsAppDeliveries: whatsappDelivery.listDeliveries,
    getWhatsAppDeliveriesForInvoice: whatsappDelivery.listForInvoice,
    getWhatsAppDeliverySummary: whatsappDelivery.deliverySummary,
    previewWhatsAppInvoice: whatsappDelivery.previewForInvoice,
    refreshWhatsAppStatus: whatsappDelivery.refreshStatus,
    applyWhatsAppWebhookEvent: whatsappDelivery.applyWebhookEvent,
    normalizeWhatsAppNumber: whatsappApi.normalizeWhatsAppNumber,
    renderWhatsAppMessage: whatsappApi.renderInvoiceMessage,
    parseWhatsAppWebhook: whatsappApi.parseWebhookEvents,
    verifyWhatsAppSignature: whatsappApi.verifyWebhookSignature,

    // Products
    listProducts, getProduct, saveProduct, deleteProduct, getProductRateHistory,

    // Units
    ensureUnits, listUnits, saveUnit, deactivateUnit, unitUsage, productUnitSettings, unitConversion,

    // Stock
    getCurrentStock, getStockMovements, adjustStock,

    // Sales
    listSales, getSale, saveSale, deleteSale, cancelSale,

    // Statutory document control: numbering, cancellation, print log, register
    DOC_TYPES: documents.DOC_TYPES,
    CANCELLATION_REASONS: documents.CANCELLATION_REASONS,
    takeDocumentNo: documents.takeDocumentNo,
    peekDocumentNo: documents.peekDocumentNo,
    validateCancellationReason: documents.validateCancellationReason,
    recordCancellation: documents.recordCancellation,
    listCancellations: documents.listCancellations,
    logDocumentPrint: documents.logDocumentPrint,
    getPrintHistory: documents.getPrintHistory,
    getPrintCount: documents.getPrintCount,
    getSequenceRegister: documents.getSequenceRegister,
    getBillingControlDashboard: documents.getBillingControlDashboard,
    fiscalYearLabel: documents.fiscalYearLabel,

    // ── Statutory compliance modules ──
    // VAT tax invoice + product tax categories
    getTaxInvoice: taxInvoice.getTaxInvoice,
    computeVat: taxInvoice.computeVat,
    amountInWords: taxInvoice.amountInWords,
    getStatutorySettings: taxSettings.getStatutorySettings,
    saveStatutorySettings: taxSettings.saveStatutorySettings,
    TAX_CATEGORIES: taxSettings.TAX_CATEGORIES,
    productVatRate: taxSettings.productVatRate,

    // Credit / debit notes (sales & purchase returns)
    ensureCreditNoteTables: creditNotes.ensureCreditNoteTables,
    listCreditNotes: creditNotes.listCreditNotes,
    getCreditNote: creditNotes.getCreditNote,
    saveCreditNote: creditNotes.saveCreditNote,
    cancelCreditNote: creditNotes.cancelCreditNote,

    // General ledger — derived double-entry journal, TB, BS, cash flow
    GL_ACCOUNTS: generalLedger.ACCOUNTS,
    buildJournal: generalLedger.buildJournal,
    getJournal: generalLedger.getJournal,
    getTrialBalance: generalLedger.getTrialBalance,
    getBalanceSheet: generalLedger.getBalanceSheet,
    getCashFlowStatement: generalLedger.getCashFlowStatement,
    getCashFlow: generalLedger.getCashFlowStatement,

    // TDS
    TDS_SECTIONS: tds.TDS_SECTIONS,
    ensureTdsTables: tds.ensureTdsTables,
    listTds: tds.listTds,
    recordTds: tds.recordTds,
    deleteTds: tds.deleteTds,
    getTdsReport: tds.getTdsReport,

    // Fixed assets
    FIXED_ASSET_CATEGORIES: fixedAssets.CATEGORIES,
    ensureFixedAssetTables: fixedAssets.ensureFixedAssetTables,
    listFixedAssets: fixedAssets.listFixedAssets,
    getFixedAsset: fixedAssets.getFixedAsset,
    saveFixedAsset: fixedAssets.saveFixedAsset,
    disposeFixedAsset: fixedAssets.disposeFixedAsset,
    getFixedAssetReport: fixedAssets.getFixedAssetReport,
    getDepreciationSchedule: fixedAssets.getDepreciationSchedule,

    // Attachments
    ensureAttachmentTables: attachments.ensureAttachmentTables,
    listAttachments: attachments.listAttachments,
    getAttachment: attachments.getAttachment,
    saveAttachment: attachments.saveAttachment,
    readAttachment: attachments.readAttachment,
    deleteAttachment: attachments.deleteAttachment,

    // CBMS
    ensureCbmsTables: cbms.ensureCbmsTables,
    buildCbmsPayload: cbms.buildCbmsPayload,
    queueCbmsInvoice: cbms.queueCbmsInvoice,
    listCbmsSubmissions: cbms.listCbmsSubmissions,
    updateCbmsStatus: cbms.updateCbmsStatus,
    submitCbmsInvoice: cbms.submitCbmsInvoice,
    exportCbmsBatch: cbms.exportCbmsBatch,

    // VAT return registers — Annex 13 return + party schedule, Schedule 8 purchase book, sales book
    getVatReturn: vatReturns.getVatReturn,
    getVatAnnex13: vatReturns.getVatAnnex13,
    getVatSchedule8: vatReturns.getVatSchedule8,
    getVatSalesBook: vatReturns.getVatSalesBook,
    exportVatRegisterCsv: vatReturns.exportVatRegisterCsv,

    ensureStatutorySchema: statutorySchema.ensureStatutorySchema,

    // Purchases
    listPurchases, getPurchase, savePurchase, deletePurchase, cancelPurchase,

    // Milk Collections
    getOrCreateRawMilkProduct,
    listMilkCollections, getMilkCollection, saveMilkCollection,
    deleteMilkCollection, getMilkSummary,

    // Farmer Bulk Payment
    getFarmerOutstanding, bulkPayFarmers,

    // Payments
    savePayment, listPayments, deletePayment, cancelPayment, updatePayment,
    postPaymentLedger, normalizeTransactionType,
    ensureAdvanceAllocations, applyAdvanceToPurchase, listAdvanceAllocations,

    // Reports
    getSalesReport, getPurchasesReport, getDaybook, getReceivables, getPayables,
    getSalesRegister, getPurchaseRegister, getTodaySummary, getFarmerStatement,

    // Settings
    getSettings, getSettingsForUi, saveSettings,

    // Fresh Start / Handover Reset — admin password + security code gated
    getFreshStartStatus, setSecurityCode, performCleanup,

    // Backup
    backupDatabase,
    backupDatabaseToPath,
    backupDatabaseEncrypted: require('./backup').backupDatabaseEncrypted,
    decryptBackupFile: require('./backup').decryptBackupFile,
    isEncryptedBackup: require('./backup').isEncryptedBackup,
    restoreDatabase,
    restoreDatabaseFromPath,
    listBackups,
    deleteBackup,
    formatFileSize,
    getBackupDir,

    // Fresh Start / Handover Reset
    getFreshStartStatus,
    getFreshStartWipePlan,
    verifyBackupFile,
    FRESH_START_KEEP_TABLES,

    // ── New modules ──
    // Statements
    getPartyStatement, listPartiesWithBalance, getPartyAccountSummary,

    // Cash
    getDailyCashCollection, saveCashCollection, deleteCashCollection,

    // Denominations
    listDenominations, getDenomination, getDenominationByDate,
    saveDenomination, deleteDenomination,

    // Petty Cash
    listPettyCash, getPettyCash, savePettyCash, deletePettyCash, getPettyCashSummary,
    assignPettyCashParty, getPettyCashPartyReviewStats,

    // Salary
    listSalaryRecords, getSalaryRecord, saveSalaryRecord, deleteSalaryRecord, getSalarySummary,
    listEmployees, saveEmployee, deleteEmployee,
    isValidEmployeeName, resolveEmployee, findDuplicateEmployees, mergeEmployees,

    // Vehicle Expenses
    listVehicleExpenses, getVehicleExpense, saveVehicleExpense,
    deleteVehicleExpense, getVehicleExpensesSummary,

    // Other Expenses
    listOtherExpenses, getOtherExpense, saveOtherExpense,
    deleteOtherExpense, getExpenseCategories, getExpensesSummary,
    isIncomeCategory,

    // Financial Reports
    getProfitLoss, getProfitLossByMonth, getStockStatement, getEnhancedDaybook,
    // P&L per-head drill-down (the documents behind one income/expense line)
    getProfitLossHeadDetail,
    getCompanyLedger,

    // Receivables / Payables Ageing — buckets, party Dr/Cr and drill-down
    getAgeingReport: ageing.getAgeingReport,
    getAgeingPartyDetail: ageing.getAgeingPartyDetail,
    AGEING_BUCKETS: ageing.AGEING_BUCKETS,

    // Milk Quality Control & Laboratory
    getLabDashboard: lab.getLabDashboard,
    listLabSamples: lab.listSamples,
    getLabSample: lab.getSample,
    saveLabSample: lab.saveSample,
    deleteLabSample: lab.deleteSample,
    listLabCollections: lab.listCollectionsForLab,
    saveLabAnalyserTest: lab.saveAnalyserTest,
    saveLabLactometerTest: lab.saveLactometerTest,
    previewLabSnf: lab.previewLabSnf,
    approveLabResult: lab.approveLabResult,
    saveLabGerberTest: lab.saveGerberTest,
    saveLabFreshnessTest: lab.saveFreshnessTest,
    saveLabAdulterationTest: lab.saveAdulterationTest,
    saveLabPhysicalInspection: lab.savePhysicalInspection,
    saveLabMicroTest: lab.saveMicroTest,
    recomputeLabAssessment: lab.recomputeAssessment,
    reviewLabAssessment: lab.reviewAssessment,
    getLabSupplierQuality: lab.getSupplierQuality,
    getLabQualityProcurement: lab.getQualityProcurement,
    getLabReport: lab.getLabReport,
    getLabSettings: lab.getLabSettings,
    saveLabSettings: lab.saveLabSettings,
    listLabEquipment: lab.listEquipment,
    saveLabEquipment: lab.saveEquipment,
    deleteLabEquipment: lab.deleteEquipment,
    LAB_REPORT_TITLES: lab.REPORT_TITLES,
    LAB_PREVIEW_SNF: lab.previewLabSnf,
    LAB_ADULTERATION_LABELS: lab.ADULTERATION_LABELS,

    // Monthly Report (BS range / month) + prepaid expenses
    getMonthlyReport: monthlyReport.getMonthlyReport,
    getMonthlyReportBalances: monthlyReport.getBalancesAsOf,
    getMonthlyReportPeriodActivity: monthlyReport.getPeriodActivity,
    getMonthlyReportLine: reportDrilldown.getMonthlyReportLine,
    getMonthlyReportLines: reportDrilldown.listLines,
    MONTHLY_REPORT_EXPENSE_HEADS: monthlyReport.EXPENSE_HEADS,
    MONTHLY_REPORT_INCOME_HEADS: monthlyReport.INCOME_HEADS,
    listPrepaidExpenses: prepaidRent.listRecords,
    savePrepaidExpense: prepaidRent.savePrepaidExpense,
    getPrepaidSummary: prepaidRent.getPrepaidSummary,
    getPrepaidBalance: prepaidRent.getPrepaidBalance,
    seedAdvanceRent: prepaidRent.seedAdvanceRent,
    EXPENSE_CATEGORIES, normalizeExpenseCategory,
    getExpenseAnalysis, getBoardReport, getManagementReport,
    getPurchaseVsSales,

    // Cash Deposits
    listCashDeposits, getCashDeposit, saveCashDeposit,
    deleteCashDeposit, getCashDepositSummary, generateDepositNo,

    // Database Table Info
    getTableInfo,

    // Email
    sendEmail, getSmtpSettings, isValidEmail,

    // Audit
    logAudit, getAuditLogs,

    // Data Integrity Doctor (read-only)
    runIntegrityChecks,

    // Routes
    listRoutes, getRoute, saveRoute, deleteRoute, getRouteSummary,

    // Rate Charts
    listRateCharts, getRateChart, saveRateChart, deleteRateChart, getEffectiveRate, calculateMilkRate,
    resolveMilkRate, rateOverrideError,

    // Production
    listProductionBatches, getProductionBatch, saveProductionBatch, deleteProductionBatch, getProcessTypes,

    // Production Costing — raw-milk lots, finished-goods lots, FIFO COGS,
    // NRV allocation, expiry/wastage, daily reconciliation, batch margin.
    // lotTracked guards every entry point; before cutover it is all no-op/pass-through.
    getLotCutover: costing.getLotCutover,
    setLotCutover: costing.setLotCutover,
    lotTracked: costing.lotTracked,
    getMilkLots: costing.getMilkLots,
    getStockLots: costing.getStockLots,
    suggestMilkConsumption: costing.suggestMilkConsumption,
    postProductionBatch: costing.postProductionBatch,
    previewBatchCosting: costing.previewBatchCosting,
    reverseProductionBatch: costing.reverseProductionBatch,
    costSaleItem: costing.costSaleItem,
    reverseSaleCosting: costing.reverseSaleCosting,
    getExpiredLots: costing.getExpiredLots,
    writeOffExpiredStock: costing.writeOffExpiredStock,
    recordWastage: costing.recordWastage,
    getWastageReport: costing.getWastageReport,
    getDailyReconciliation: costing.getDailyReconciliation,
    getBatchMargin: costing.getBatchMargin,
    createOpeningStockLots: costing.createOpeningStockLots,

    // Scientific Dairy Costing — weighted-average milk cost, milk flow
    // reconciliation, sales realization/L, cost-vs-sales, product cost, stock
    // ledger + inventory valuation, management dashboard, formal daily closing
    // and sale→batch→milk→farmer traceability. All read-only.
    getDailyMilkCost: dairyCosting.getDailyMilkCost,
    getMilkFlow: dairyCosting.getMilkFlow,
    getDailySalesRealization: dairyCosting.getDailySalesRealization,
    getDailyMilkCostVsSales: dairyCosting.getDailyMilkCostVsSales,
    getProductCostReport: dairyCosting.getProductCostReport,
    getStockLedger: dairyCosting.getStockLedger,
    getInventoryValuation: dairyCosting.getInventoryValuation,
    getManagementDashboard: dairyCosting.getManagementDashboard,
    getDailyClosing: dairyCosting.getDailyClosing,
    getDailyStockStatement: dairyCosting.getDailyStockStatement,
    getMilkMonthReconciliation: dairyCosting.getMilkMonthReconciliation,
    stockOpeningBefore: dairyCosting.stockOpeningBefore,
    getSaleTraceability: dairyCosting.getSaleTraceability,
    getBatchTraceability: dairyCosting.getBatchTraceability,
    classifyInventoryCategory: dairyCosting.classifyInventoryCategory,

    // Production Setup — the owner-configurable overhead register that feeds
    // every batch's processing cost, and per-process expected yields.
    listProductionOverheads: productionSettings.listProductionOverheads,
    saveProductionOverhead: productionSettings.saveProductionOverhead,
    deleteProductionOverhead: productionSettings.deleteProductionOverhead,
    listYieldStandards: productionSettings.listYieldStandards,
    saveYieldStandard: productionSettings.saveYieldStandard,
    deleteYieldStandard: productionSettings.deleteYieldStandard,
    OVERHEAD_BASES: productionSettings.OVERHEAD_BASES,

    // Period Locks — admin-controlled BS date ranges that block new/changed/cancelled entries
    listPeriodLocks: periodLocks.listPeriodLocks,
    addPeriodLock: periodLocks.addPeriodLock,
    liftPeriodLock: periodLocks.liftPeriodLock,
    getPeriodLockStatus: periodLocks.getPeriodLockStatus,
    assertPeriodOpen: periodLocks.assertPeriodOpen,

    // Partner Capital
    listPartnerCapital, getPartnerCapital, savePartnerCapital, deletePartnerCapital, getPartnerStatement, listPartnersWithBalance,

    // Bank Transactions
    ensureBankTable, listBankTransactions, getBankTransaction, getBankReviewQueue,
    getBankStatement, saveBankTransaction, deleteBankTransaction, setBankMatch,
    setBankAccountingClass,
    postBankToLedger, importBankRows, findPartyByName, normalizeName,
    bankRowClass, isNonPartyRow,

    // Multi-bank account master (accounts, per-account statements, transfers,
    // reconciliation). Bank rows stay standalone: nothing here posts anywhere.
    ensureBankAccounts, migrateBankAccounts, listBankAccounts, getBankAccount,
    saveBankAccount, setBankAccountStatus, deleteBankAccount, findBankAccount,
    saveBankTransfer, reconcileBank, ACCOUNT_TYPES, TXN_CATEGORIES,
    TXN_CATEGORY_LABELS, SYSTEM_ACCOUNT_NAME,

    // Accounting Core — ONE source of truth for precision, the debit/credit
    // account mapping, milk cost recognised once, bank-row classification,
    // sale settlement from actual receipts, cash/bank position and the
    // cross-module reconciliation.
    CURRENCY_TOLERANCE: accounting.CURRENCY_TOLERANCE,
    round2: accounting.round2,
    moneyEq: accounting.moneyEq,
    paymentStatus: accounting.paymentStatus,
    ACCOUNT: accounting.ACCOUNT,
    classifyTransaction: accounting.classifyTransaction,
    classifyBankRow: accounting.classifyBankRow,
    listClassifiedBankRows: accounting.listClassifiedBankRows,
    getMilkCostSummary: accounting.getMilkCostSummary,
    getSaleSettlements: accounting.getSaleSettlements,
    getCashBankPosition: accounting.getCashBankPosition,
    getExpenseSummary: accounting.getExpenseSummary,
    getReconciliation: accounting.getReconciliation,
    getPaymentPostingRule: accounting.getPaymentPostingRule,
    getLoanAdvanceBalances: accounting.getLoanAdvanceBalances,
    getAdvanceRecoveryRegister: accounting.getAdvanceRecoveryRegister,
    TRANSACTION_TYPES: accounting.TRANSACTION_TYPES,

    // Transaction date vs accounting / effective date: one migration and one
    // audit for the whole app.
    ensureAccountingDates: accountingDates.ensureAccountingDates,
    normalizeDates: accountingDates.normalizeDates,
    acctDateExpr: accountingDates.acctDateExpr,
    getDateReviewReport: accountingDates.getDateReviewReport,
    resolveParty: accountingDates.resolveParty,
    ACCOUNTING_TABLES: accountingDates.ACCOUNTING_TABLES,

    // Bulk (date-wise) entry — Mode B data entry. Every row reuses
    // saveMilkCollection/savePurchase/saveSale, so validation, ledger, stock,
    // milk lots, audit and reports are identical to one-by-one entry.
    saveBulkCollections: bulkEntry.saveBulkCollections,
    saveBulkPurchases: bulkEntry.saveBulkPurchases,
    saveBulkSales: bulkEntry.saveBulkSales,
    loadBulkCollections: bulkEntry.loadBulkCollections,
    loadBulkSales: bulkEntry.loadBulkSales,
    loadBulkPurchases: bulkEntry.loadBulkPurchases,

    // Bank Centre — statement import (Excel/CSV) with mapping and preview,
    // reconciliation runs against the statement, the bank dashboard and the
    // twelve bank reports. It reads and writes the SAME standalone bank rows.
    listBankCategories: bankCentre.listBankCategories,
    saveBankCategory: bankCentre.saveBankCategory,
    previewBankStatement: bankCentre.previewBankStatement,
    commitBankStatement: bankCentre.commitBankStatement,
    listBankImportBatches: bankCentre.listImportBatches,
    listBankStatementLines: bankCentre.listStatementLines,
    listBankAccountsMasked: bankCentre.listBankAccountsMasked,
    maskAccountNumber: bankCentre.maskAccountNumber,
    getBankDashboard: bankCentre.getBankDashboard,
    getBankReport: bankCentre.getBankReport,
    BANK_REPORTS: bankCentre.BANK_REPORTS,
    runBankReconciliation: bankCentre.runReconciliation,
    getBankReconRun: bankCentre.getReconRun,
    listBankReconRuns: bankCentre.listReconRuns,
    confirmBankReconMatch: bankCentre.confirmReconMatch,
    closeBankReconRun: bankCentre.closeReconRun,
    reverseBankTransaction: bankCentre.reverseBankTransaction,
    mobileBank,

    // Post-Dated Cheques — an instrument, not money: nothing is posted while a
    // cheque is HELD/DEPOSITED; clearing posts one normal receipt/payment, and
    // bouncing a cleared cheque reverses exactly that row.
    listPdcCheques, getPdcCheque, listPdcOpenDocuments, getPdcPosition,
    getPdcRegisterReport, getPdcDueReport, getPdcBouncedReport,
    savePdcCheque, allocatePdc, setPdcStatus, deletePdcCheque,
    ensurePdcTables, newPdcDefaults,
    PDC_STATUSES, PDC_TYPES, PDC_TRANSITIONS, PDC_PERMISSIONS, PDC_ACTIONS,

    // Journal Vouchers & Chart of Accounts (stored vouchers; posted ones flow
    // into the derived General Ledger reports)
    journalVouchers: require('./journal_vouchers')
};
