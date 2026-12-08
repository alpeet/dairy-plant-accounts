-- Prarambha Account & Stock Management - Database Schema
-- SQLite
-- 27 tables grouped into 8 functional categories
--
-- ════════════════════════════════════════════════════════════
-- FUNCTIONAL TABLE CLASSIFICATION
-- ════════════════════════════════════════════════════════════
--
-- 👥 MASTER DATA (5 tables)
--   parties, products, routes, users, settings
--   → Core entities that everything else references
--
-- 🥛 MILK OPERATIONS (2 tables)
--   milk_collections, milk_rate_chart
--   → Daily milk intake from farmers + pricing rules
--
-- 💰 TRANSACTIONS (5 tables)
--   sales, sales_items, purchases, purchase_items, payments
--   → Buy/Sell invoices, payments, receipts
--
-- 📊 FINANCIAL LEDGER (1 table)
--   ledger_entries
--   → Double-entry bookkeeping for all party transactions
--
-- 🏭 PRODUCTION (3 tables)
--   production_batches, production_inputs, production_outputs
--   → Raw milk processing into finished products
--
-- 📦 INVENTORY (1 table)
--   stock_movements
--   → Inventory movement tracking (inward/outward/balance)
--
-- 💵 CASH & BANKING (5 tables)
--   denomination_counts, petty_cash, cash_deposits, pdc_cheques, pdc_allocations
--   → Cash counting, small expenses, bank deposits, post-dated cheque register
--
--   NOTE (post-dated cheques): a PDC is an INSTRUMENT, not money. While it is
--   HELD/DEPOSITED it posts nothing — no payments row, no ledger row, so the
--   bank balance and the receivable/payable are untouched. Clearing it writes a
--   normal receipt/payment (mode 'cheque') exactly once; bouncing a cleared
--   cheque removes that row again. See shared/operations/pdc.js.
--
-- 💸 FINANCIAL (4 tables)
--   salary_records, vehicle_expenses, other_expenses, partner_capital
--   → Payroll, operational costs, partner investments
--
-- 📋 AUDIT & SYSTEM (3 tables)
--   audit_log, milk_rate_chart_history (future)
--   → Change tracking, system monitoring
--
-- Total: 25 tables across 9 functional groups
-- ════════════════════════════════════════════════════════════

PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

-- ============================================================
-- PARTIES (Customers, Suppliers, Farmers, Partners, Mixed)
-- ============================================================
CREATE TABLE IF NOT EXISTS parties (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    party_code TEXT DEFAULT '',
    name TEXT NOT NULL,
    phone TEXT DEFAULT '',
    email TEXT DEFAULT '',
    address TEXT DEFAULT '',
    pan_vat TEXT DEFAULT '',
    type TEXT NOT NULL CHECK(type IN ('customer', 'supplier', 'both', 'farmer', 'partner')) DEFAULT 'customer',
    opening_balance REAL DEFAULT 0.0,
    route_id INTEGER DEFAULT NULL,
    route_name TEXT DEFAULT '',
    profit_share_percent REAL DEFAULT 0.0,
    partner_type TEXT DEFAULT '' CHECK(partner_type IN ('', 'active', 'silent')),
    notes TEXT DEFAULT '',
    archived INTEGER DEFAULT 0,
    whatsapp_number TEXT DEFAULT '',
    whatsapp_country_code TEXT DEFAULT '+977',
    whatsapp_enabled INTEGER DEFAULT 0,
    whatsapp_consent TEXT DEFAULT '',
    whatsapp_consent_at TEXT DEFAULT '',
    whatsapp_consent_source TEXT DEFAULT '',
    preferred_language TEXT DEFAULT 'en',
    created_at TEXT DEFAULT (datetime('now', 'localtime')),
    updated_at TEXT DEFAULT (datetime('now', 'localtime')),
    FOREIGN KEY (route_id) REFERENCES routes(id)
);

-- ============================================================
-- ROUTES / COLLECTION CENTERS
-- ============================================================
CREATE TABLE IF NOT EXISTS routes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    area TEXT DEFAULT '',
    assigned_vehicle TEXT DEFAULT '',
    assigned_staff TEXT DEFAULT '',
    notes TEXT DEFAULT '',
    created_at TEXT DEFAULT (datetime('now', 'localtime')),
    updated_at TEXT DEFAULT (datetime('now', 'localtime'))
);

-- ============================================================
-- PRODUCTS (Master list)
-- ============================================================
-- ============================================================
-- UNITS (standard + custom codes; a code is the stored identity)
-- ============================================================
CREATE TABLE IF NOT EXISTS units (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'other',
    to_base REAL NOT NULL DEFAULT 1,
    base_code TEXT NOT NULL DEFAULT '',
    is_system INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1,
    sort_order INTEGER NOT NULL DEFAULT 100,
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS products (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    unit TEXT NOT NULL DEFAULT 'kg',
    purchase_unit TEXT DEFAULT '',
    sales_unit TEXT DEFAULT '',
    stock_unit TEXT DEFAULT '',
    purchase_factor REAL DEFAULT 1,
    sales_factor REAL DEFAULT 1,
    decimal_precision INTEGER DEFAULT 2,
    category TEXT DEFAULT '',
    opening_stock REAL DEFAULT 0.0,
    reorder_level REAL DEFAULT 0.0,
    rate REAL DEFAULT 0.0,
    gst_rate REAL DEFAULT 0.0,
    hsn_code TEXT DEFAULT '',
    expiry_days INTEGER DEFAULT 0,
    notes TEXT DEFAULT '',
    code TEXT DEFAULT '',
    active INTEGER DEFAULT 1,
    is_stocked INTEGER DEFAULT 1,
    is_saleable INTEGER DEFAULT 1,
    is_purchaseable INTEGER DEFAULT 1,
    is_produced INTEGER DEFAULT 1,
    created_at TEXT DEFAULT (datetime('now', 'localtime')),
    updated_at TEXT DEFAULT (datetime('now', 'localtime'))
);

-- Product rate history (D9): every rate change records prev → new with
-- effective date, reason, user and timestamp. Sales keep their own line rate.
CREATE TABLE IF NOT EXISTS product_rate_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id INTEGER NOT NULL,
    old_rate REAL DEFAULT 0,
    new_rate REAL DEFAULT 0,
    effective_from TEXT DEFAULT '',
    reason TEXT DEFAULT '',
    changed_by INTEGER DEFAULT NULL,
    created_at TEXT DEFAULT (datetime('now', 'localtime'))
);

-- ============================================================
-- MILK RATE CHART (dated rate history)
-- ============================================================
CREATE TABLE IF NOT EXISTS milk_rate_chart (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    effective_from TEXT NOT NULL,
    rate_type TEXT NOT NULL DEFAULT 'formula' CHECK(rate_type IN ('formula', 'fixed')),
    fat_multiplier REAL DEFAULT 7.15,
    snf_multiplier REAL DEFAULT 4.55,
    extra_per_unit REAL DEFAULT 0.0,
    fixed_rate REAL DEFAULT 0.0,
    notes TEXT DEFAULT '',
    -- Supplier-specific pricing (Migration 26): NULL party_id = the plant-wide
    -- chart every supplier follows unless a more specific row wins.
    party_id INTEGER DEFAULT NULL,
    effective_to TEXT DEFAULT NULL,
    milk_type TEXT DEFAULT '',
    is_active INTEGER DEFAULT 1,
    created_at TEXT DEFAULT (datetime('now', 'localtime')),
    FOREIGN KEY (party_id) REFERENCES parties(id)
);
-- ============================================================
-- STOCK MOVEMENTS (inventory ledger)
-- ============================================================
CREATE TABLE IF NOT EXISTS stock_movements (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id INTEGER NOT NULL,
    date TEXT NOT NULL DEFAULT (date('now', 'localtime')),
    type TEXT NOT NULL CHECK(type IN ('opening', 'purchase', 'sale', 'adjustment', 'return_in', 'return_out', 'milk_collection', 'production_input', 'production_output')),
    reference_type TEXT DEFAULT '',
    reference_id INTEGER DEFAULT NULL,
    inward_qty REAL DEFAULT 0.0,
    outward_qty REAL DEFAULT 0.0,
    balance_after REAL DEFAULT 0.0,
    rate REAL DEFAULT 0.0,
    notes TEXT DEFAULT '',
    created_at TEXT DEFAULT (datetime('now', 'localtime')),
    FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
);

-- ============================================================
-- SALES
-- ============================================================
CREATE TABLE IF NOT EXISTS sales (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    invoice_no TEXT NOT NULL,
    date TEXT NOT NULL DEFAULT (date('now', 'localtime')),
    -- Accounting / effective date: the period the invoice belongs to. Empty
    -- means "same as date" (see shared/operations/accounting_dates.js).
    accounting_date TEXT DEFAULT '',
    accounting_date_source TEXT DEFAULT '',
    party_id INTEGER NOT NULL,
    subtotal REAL DEFAULT 0.0,
    discount REAL DEFAULT 0.0,
    discount_percent REAL DEFAULT 0.0,
    tax REAL DEFAULT 0.0,
    grand_total REAL DEFAULT 0.0,
    paid_amount REAL DEFAULT 0.0,
    payment_mode TEXT DEFAULT 'cash' CHECK(payment_mode IN ('cash', 'credit', 'bank', 'upi')),
    status TEXT DEFAULT 'paid' CHECK(status IN ('paid', 'unpaid', 'partial')),
    lot_cogs REAL DEFAULT 0.0,
    notes TEXT DEFAULT '',
    created_by INTEGER DEFAULT NULL,
    created_at TEXT DEFAULT (datetime('now', 'localtime')),
    updated_at TEXT DEFAULT (datetime('now', 'localtime')),
    FOREIGN KEY (party_id) REFERENCES parties(id),
    FOREIGN KEY (created_by) REFERENCES users(id)
);

-- ============================================================
-- SALES ITEMS
-- ============================================================
-- Per-fiscal-year invoice numbering. Each row is the next number the server
-- will hand out for that fiscal year (Shrawan 1 → Ashadh end). Numbers are
-- allocated inside the sale transaction, so they are sequential and unique;
-- the browser never invents one.
CREATE TABLE IF NOT EXISTS invoice_sequences (
    fy TEXT PRIMARY KEY,
    next_no INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS sales_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sale_id INTEGER NOT NULL,
    product_id INTEGER,
    product_name TEXT NOT NULL,
    quantity REAL NOT NULL DEFAULT 1.0,
    unit TEXT DEFAULT 'kg',
    rate REAL NOT NULL DEFAULT 0.0,
    amount REAL NOT NULL DEFAULT 0.0,
    FOREIGN KEY (sale_id) REFERENCES sales(id) ON DELETE CASCADE,
    FOREIGN KEY (product_id) REFERENCES products(id)
);

-- ============================================================
-- PURCHASES (non-milk purchases: packaging, consumables, services)
-- ============================================================
CREATE TABLE IF NOT EXISTS purchases (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    bill_no TEXT NOT NULL,
    date TEXT NOT NULL DEFAULT (date('now', 'localtime')),
    -- Purchase date and the accounting period the purchase is recognised in.
    accounting_date TEXT DEFAULT '',
    accounting_date_source TEXT DEFAULT '',
    party_id INTEGER NOT NULL,
    subtotal REAL DEFAULT 0.0,
    discount REAL DEFAULT 0.0,
    tax REAL DEFAULT 0.0,
    transport_charges REAL DEFAULT 0.0,
    extra_charges REAL DEFAULT 0.0,
    grand_total REAL DEFAULT 0.0,
    paid_amount REAL DEFAULT 0.0,
    payment_mode TEXT DEFAULT 'cash' CHECK(payment_mode IN ('cash', 'credit', 'bank', 'upi')),
    status TEXT DEFAULT 'paid' CHECK(status IN ('paid', 'unpaid', 'partial')),
    notes TEXT DEFAULT '',
    created_by INTEGER DEFAULT NULL,
    created_at TEXT DEFAULT (datetime('now', 'localtime')),
    updated_at TEXT DEFAULT (datetime('now', 'localtime')),
    FOREIGN KEY (party_id) REFERENCES parties(id),
    FOREIGN KEY (created_by) REFERENCES users(id)
);

-- ============================================================
-- PURCHASE ITEMS
-- ============================================================
CREATE TABLE IF NOT EXISTS purchase_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    purchase_id INTEGER NOT NULL,
    product_id INTEGER NOT NULL,
    product_name TEXT NOT NULL,
    quantity REAL NOT NULL DEFAULT 1.0,
    unit TEXT DEFAULT 'kg',
    rate REAL NOT NULL DEFAULT 0.0,
    amount REAL NOT NULL DEFAULT 0.0,
    FOREIGN KEY (purchase_id) REFERENCES purchases(id) ON DELETE CASCADE,
    FOREIGN KEY (product_id) REFERENCES products(id)
);

-- ============================================================
-- LEDGER ENTRIES (party-wise financial ledger)
-- ============================================================
CREATE TABLE IF NOT EXISTS ledger_entries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    party_id INTEGER NOT NULL,
    date TEXT NOT NULL DEFAULT (date('now', 'localtime')),
    accounting_date TEXT DEFAULT '',
    reference_type TEXT NOT NULL CHECK(reference_type IN ('sale', 'purchase', 'payment_received', 'payment_made', 'opening', 'adjustment', 'milk_collection', 'production', 'partner_contribution', 'partner_withdrawal', 'advance')),
    reference_id INTEGER DEFAULT NULL,
    description TEXT DEFAULT '',
    debit REAL DEFAULT 0.0,
    credit REAL DEFAULT 0.0,
    balance REAL DEFAULT 0.0,
    created_at TEXT DEFAULT (datetime('now', 'localtime')),
    FOREIGN KEY (party_id) REFERENCES parties(id) ON DELETE CASCADE
);

-- ============================================================
-- MILK COLLECTIONS (daily milk intake from farmers)
-- ============================================================
CREATE TABLE IF NOT EXISTS milk_collections (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    collection_no TEXT NOT NULL,
    date TEXT NOT NULL DEFAULT (date('now', 'localtime')),
    accounting_date TEXT DEFAULT '',
    accounting_date_source TEXT DEFAULT '',
    party_id INTEGER NOT NULL,
    route_id INTEGER DEFAULT NULL,
    milk_type TEXT DEFAULT 'cow' CHECK(milk_type IN ('cow', 'buffalo', 'mixed')),
    quantity_liters REAL NOT NULL DEFAULT 0.0,
    fat_percent REAL DEFAULT 0.0,
    snf_percent REAL DEFAULT 0.0,
    clr_percent REAL DEFAULT 0.0,
    adulteration_test TEXT DEFAULT 'not_tested' CHECK(adulteration_test IN ('pass', 'fail', 'not_tested')),
    rate_type TEXT DEFAULT 'formula' CHECK(rate_type IN ('formula', 'fixed')),
    extra_per_unit REAL DEFAULT 0.0,
    fixed_rate REAL DEFAULT 0.0,
    fat_multiplier REAL DEFAULT 7.15,
    snf_multiplier REAL DEFAULT 4.55,
    calculated_rate REAL DEFAULT 0.0,
    rate REAL DEFAULT 0.0,
    amount REAL DEFAULT 0.0,
    shift TEXT DEFAULT 'morning' CHECK(shift IN ('morning', 'evening', 'combined')),
    status TEXT DEFAULT 'pending' CHECK(status IN ('pending', 'processed', 'paid')),
    notes TEXT DEFAULT '',
    purchase_ref_id INTEGER DEFAULT NULL,
    rate_override_reason TEXT DEFAULT '',
    created_by INTEGER DEFAULT NULL,
    created_at TEXT DEFAULT (datetime('now', 'localtime')),
    updated_at TEXT DEFAULT (datetime('now', 'localtime')),
    FOREIGN KEY (party_id) REFERENCES parties(id),
    FOREIGN KEY (route_id) REFERENCES routes(id),
    FOREIGN KEY (created_by) REFERENCES users(id)
);

-- ============================================================
-- PAYMENTS (separate payment tracking)
-- ============================================================
CREATE TABLE IF NOT EXISTS payments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    party_id INTEGER NOT NULL,
    date TEXT NOT NULL DEFAULT (date('now', 'localtime')),
    type TEXT NOT NULL CHECK(type IN ('receipt', 'payment', 'advance')),
    transaction_type TEXT DEFAULT NULL,
    -- Actual money-movement date (`date`) and the period it settles/expenses.
    accounting_date TEXT DEFAULT '',
    accounting_date_source TEXT DEFAULT '',
    amount REAL NOT NULL DEFAULT 0.0,
    mode TEXT DEFAULT 'cash' CHECK(mode IN ('cash', 'bank', 'upi', 'cheque')),
    reference_type TEXT DEFAULT '',
    reference_id INTEGER DEFAULT NULL,
    notes TEXT DEFAULT '',
    created_by INTEGER DEFAULT NULL,
    created_at TEXT DEFAULT (datetime('now', 'localtime')),
    -- D10: one transaction ID across payment ↔ bank statement row ↔ ledger.
    bank_txn_id INTEGER DEFAULT NULL,
    bank_account TEXT DEFAULT '',
    bank_reference TEXT DEFAULT '',
    FOREIGN KEY (party_id) REFERENCES parties(id),
    FOREIGN KEY (created_by) REFERENCES users(id)
);

-- ============================================================
-- BANK TRANSACTIONS (separate from cash / petty cash)
-- ============================================================
-- ============================================================
-- BANK ACCOUNT MASTER (multi-bank)
-- ============================================================
-- One row per company bank account; `bank_transactions.account_id` points here.
-- The row named "Unassigned / Existing Bank" (is_system=1) holds historical
-- transactions whose bank was never recorded: they are flagged for manual
-- review and that account can never be deleted.
CREATE TABLE IF NOT EXISTS bank_accounts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    bank_name TEXT NOT NULL DEFAULT '',
    branch_name TEXT DEFAULT '',
    account_holder TEXT DEFAULT '',
    account_number TEXT DEFAULT '',
    account_type TEXT DEFAULT 'Current' CHECK(account_type IN ('Current', 'Savings', 'Other')),
    opening_balance REAL DEFAULT 0.0,
    opening_balance_date TEXT DEFAULT '',
    status TEXT DEFAULT 'Active' CHECK(status IN ('Active', 'Inactive')),
    remarks TEXT DEFAULT '',
    is_system INTEGER DEFAULT 0,
    created_by INTEGER DEFAULT NULL,
    created_at TEXT DEFAULT (datetime('now', 'localtime')),
    updated_at TEXT DEFAULT (datetime('now', 'localtime')),
    FOREIGN KEY (created_by) REFERENCES users(id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_bank_accounts_number ON bank_accounts(account_number) WHERE account_number <> '';
CREATE INDEX IF NOT EXISTS idx_bank_accounts_name ON bank_accounts(bank_name);

CREATE TABLE IF NOT EXISTS bank_transactions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    date TEXT NOT NULL DEFAULT (date('now', 'localtime')),
    reference_no TEXT DEFAULT '',
    counterparty_name TEXT DEFAULT '',
    description TEXT DEFAULT '',
    debit REAL DEFAULT 0.0,
    credit REAL DEFAULT 0.0,
    amount REAL DEFAULT 0.0,
    payment_mode TEXT DEFAULT 'QR/Bank',
    bank_account TEXT DEFAULT '',
    txn_type TEXT DEFAULT '',
    party_id INTEGER DEFAULT NULL,
    match_status TEXT DEFAULT 'none' CHECK(match_status IN ('auto', 'review', 'unmatched', 'none')),
    ledger_posted INTEGER DEFAULT 0,
    ledger_entry_id INTEGER DEFAULT NULL,
    remarks TEXT DEFAULT '',
    created_by INTEGER DEFAULT NULL,
    created_at TEXT DEFAULT (datetime('now', 'localtime')),
    updated_at TEXT DEFAULT (datetime('now', 'localtime')),
    accounting_class TEXT DEFAULT '',
    txn_uid TEXT DEFAULT NULL,
    account_id INTEGER DEFAULT NULL,
    txn_category TEXT DEFAULT '',
    transfer_group TEXT DEFAULT '',
    recon_status TEXT DEFAULT 'unreconciled',
    recon_date TEXT DEFAULT '',
    recon_remarks TEXT DEFAULT '',
    account_review INTEGER DEFAULT 0,
    FOREIGN KEY (party_id) REFERENCES parties(id),
    FOREIGN KEY (created_by) REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS idx_bank_transactions_date ON bank_transactions(date);
CREATE INDEX IF NOT EXISTS idx_bank_transactions_party ON bank_transactions(party_id);
-- NOTE: indexes on account_id / txn_uid are created by shared/operations/bank.js
-- AFTER its ALTER TABLE adds those columns. A CREATE INDEX here would fail on an
-- existing book that has not run that migration yet, because this whole file is
-- executed before any migration.

-- ============================================================
-- POST-DATED CHEQUES (PDC register)
-- ============================================================
-- A post-dated cheque received from a customer or issued to a supplier, tracked
-- from receipt through deposit/clearance, with bounce and cancellation as
-- terminal states. Money only moves at CLEARED (a real receipt/payment row is
-- written then), so a Held cheque never inflates the bank balance.
CREATE TABLE IF NOT EXISTS pdc_cheques (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    pdc_no TEXT DEFAULT '',
    pdc_type TEXT NOT NULL CHECK(pdc_type IN ('received', 'issued')),
    party_id INTEGER NOT NULL,
    cheque_no TEXT NOT NULL,
    cheque_date TEXT NOT NULL,
    txn_date TEXT NOT NULL,
    bank_name TEXT DEFAULT '',
    bank_account_no TEXT DEFAULT '',
    amount REAL NOT NULL DEFAULT 0.0,
    status TEXT NOT NULL DEFAULT 'HELD' CHECK(status IN ('HELD', 'DEPOSITED', 'CLEARED', 'BOUNCED', 'CANCELLED')),
    reference_no TEXT DEFAULT '',
    remarks TEXT DEFAULT '',
    deposit_date TEXT DEFAULT NULL,
    deposit_bank TEXT DEFAULT '',
    deposit_remarks TEXT DEFAULT '',
    clearance_date TEXT DEFAULT NULL,
    clearance_bank TEXT DEFAULT '',
    clearance_ref TEXT DEFAULT '',
    clearance_remarks TEXT DEFAULT '',
    bounce_date TEXT DEFAULT NULL,
    bounce_reason TEXT DEFAULT '',
    bounce_charge REAL DEFAULT 0.0,
    cancel_date TEXT DEFAULT NULL,
    cancel_reason TEXT DEFAULT '',
    payment_id INTEGER DEFAULT NULL,
    created_by INTEGER DEFAULT NULL,
    created_at TEXT DEFAULT (datetime('now', 'localtime')),
    updated_by INTEGER DEFAULT NULL,
    updated_at TEXT DEFAULT (datetime('now', 'localtime')),
    FOREIGN KEY (party_id) REFERENCES parties(id),
    FOREIGN KEY (created_by) REFERENCES users(id)
);

-- Invoice-level allocation of one cheque (never a comma-separated list of ids).
-- invoice_type = 'sale' (received PDC) | 'purchase' (issued PDC) | 'on_account'.
CREATE TABLE IF NOT EXISTS pdc_allocations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    pdc_id INTEGER NOT NULL,
    invoice_type TEXT DEFAULT 'on_account' CHECK(invoice_type IN ('sale', 'purchase', 'on_account')),
    invoice_id INTEGER DEFAULT NULL,
    allocated_amount REAL NOT NULL DEFAULT 0.0,
    payment_id INTEGER DEFAULT NULL,
    created_by INTEGER DEFAULT NULL,
    created_at TEXT DEFAULT (datetime('now', 'localtime')),
    FOREIGN KEY (pdc_id) REFERENCES pdc_cheques(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_pdc_cheques_party ON pdc_cheques(party_id);
CREATE INDEX IF NOT EXISTS idx_pdc_cheques_status ON pdc_cheques(status);
CREATE INDEX IF NOT EXISTS idx_pdc_cheques_cheque_date ON pdc_cheques(cheque_date);
CREATE INDEX IF NOT EXISTS idx_pdc_cheques_txn_date ON pdc_cheques(txn_date);
CREATE INDEX IF NOT EXISTS idx_pdc_allocations_pdc ON pdc_allocations(pdc_id);
CREATE INDEX IF NOT EXISTS idx_pdc_allocations_invoice ON pdc_allocations(invoice_type, invoice_id);
-- Duplicate-cheque backstop: only one LIVE cheque per (type, cheque no, bank,
-- party). Cancelled/bounced cheques drop out so they can be re-registered.
CREATE UNIQUE INDEX IF NOT EXISTS idx_pdc_active_cheque
    ON pdc_cheques(pdc_type, cheque_no, bank_name, party_id)
    WHERE status IN ('HELD', 'DEPOSITED', 'CLEARED');

-- ============================================================
-- PRODUCTION BATCHES (processing: raw milk → products)
-- ============================================================
CREATE TABLE IF NOT EXISTS production_batches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    batch_no TEXT NOT NULL,
    date TEXT NOT NULL DEFAULT (date('now', 'localtime')),
    shift TEXT DEFAULT 'morning' CHECK(shift IN ('morning', 'evening', 'combined')),
    process_type TEXT NOT NULL DEFAULT '',
    input_quantity REAL DEFAULT 0.0,
    input_unit TEXT DEFAULT 'liter',
    output_quantity REAL DEFAULT 0.0,
    output_unit TEXT DEFAULT 'kg',
    standard_yield_percent REAL DEFAULT 0.0,
    actual_yield_percent REAL DEFAULT 0.0,
    wastage_quantity REAL DEFAULT 0.0,
    wastage_reason TEXT DEFAULT '',
    operator_name TEXT DEFAULT '',
    remarks TEXT DEFAULT '',
    input_cost REAL DEFAULT 0.0,
    processing_cost REAL DEFAULT 0.0,
    total_cost REAL DEFAULT 0.0,
    cost_allocation TEXT DEFAULT 'single',
    cost_approximate INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'posted' CHECK(status IN ('posted', 'reversed')),
    yield_note TEXT DEFAULT '',
    labour_cost REAL DEFAULT 0.0,
    fuel_cost REAL DEFAULT 0.0,
    electricity_cost REAL DEFAULT 0.0,
    packaging_cost REAL DEFAULT 0.0,
    water_cost REAL DEFAULT 0.0,
    cip_cost REAL DEFAULT 0.0,
    refrigeration_cost REAL DEFAULT 0.0,
    other_processing_cost REAL DEFAULT 0.0,
    overhead_cost REAL DEFAULT 0.0,
    expected_output_quantity REAL DEFAULT 0.0,
    yield_variance_percent REAL DEFAULT 0.0,
    yield_flag TEXT DEFAULT 'ok',
    input_fat_percent REAL DEFAULT 0.0,
    output_fat_percent REAL DEFAULT 0.0,
    created_by INTEGER DEFAULT NULL,
    created_at TEXT DEFAULT (datetime('now', 'localtime')),
    updated_at TEXT DEFAULT (datetime('now', 'localtime')),
    FOREIGN KEY (created_by) REFERENCES users(id)
);

-- ============================================================
-- PRODUCTION OVERHEADS (configurable processing-cost register, spec §13)
-- ============================================================
CREATE TABLE IF NOT EXISTS production_overheads (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    basis TEXT NOT NULL DEFAULT 'per_batch'
        CHECK(basis IN ('per_input_liter','per_batch','percent_of_input_cost')),
    rate REAL NOT NULL DEFAULT 0.0,
    active INTEGER NOT NULL DEFAULT 1,
    notes TEXT DEFAULT '',
    created_at TEXT DEFAULT (datetime('now', 'localtime'))
);

-- ============================================================
-- YIELD STANDARDS (expected yield % per process, spec §14)
-- ============================================================
CREATE TABLE IF NOT EXISTS yield_standards (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    process_type TEXT NOT NULL DEFAULT '',
    output_product_id INTEGER DEFAULT NULL,
    expected_yield_percent REAL NOT NULL DEFAULT 0.0,
    warn_low_percent REAL NOT NULL DEFAULT 0.0,
    warn_high_percent REAL NOT NULL DEFAULT 0.0,
    notes TEXT DEFAULT '',
    created_at TEXT DEFAULT (datetime('now', 'localtime'))
);
CREATE INDEX IF NOT EXISTS idx_yield_standards_process ON yield_standards(process_type);

-- ============================================================
-- PRODUCTION INPUTS (what raw materials were consumed)
-- ============================================================
CREATE TABLE IF NOT EXISTS production_inputs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    batch_id INTEGER NOT NULL,
    product_id INTEGER NOT NULL,
    product_name TEXT NOT NULL,
    quantity REAL NOT NULL DEFAULT 0.0,
    unit TEXT DEFAULT 'liter',
    rate REAL DEFAULT 0.0,
    amount REAL DEFAULT 0.0,
    FOREIGN KEY (batch_id) REFERENCES production_batches(id) ON DELETE CASCADE,
    FOREIGN KEY (product_id) REFERENCES products(id)
);

-- ============================================================
-- PRODUCTION OUTPUTS (what products were produced)
-- ============================================================
CREATE TABLE IF NOT EXISTS production_outputs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    batch_id INTEGER NOT NULL,
    product_id INTEGER NOT NULL,
    product_name TEXT NOT NULL,
    quantity REAL NOT NULL DEFAULT 0.0,
    unit TEXT DEFAULT 'kg',
    rate REAL DEFAULT 0.0,
    amount REAL DEFAULT 0.0,
    FOREIGN KEY (batch_id) REFERENCES production_batches(id) ON DELETE CASCADE,
    FOREIGN KEY (product_id) REFERENCES products(id)
);

-- ============================================================
-- MILK LOTS (raw milk cost layers — one per collection, FIFO consumed)
-- ============================================================
CREATE TABLE IF NOT EXISTS milk_lots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    collection_id INTEGER NOT NULL,
    milk_type TEXT NOT NULL DEFAULT 'cow' CHECK(milk_type IN ('cow', 'buffalo', 'mixed')),
    party_id INTEGER DEFAULT NULL,
    date TEXT NOT NULL,
    shift TEXT DEFAULT 'morning',
    quantity REAL NOT NULL DEFAULT 0.0,
    fat_percent REAL DEFAULT 0.0,
    snf_percent REAL DEFAULT 0.0,
    unit_cost REAL NOT NULL DEFAULT 0.0,
    total_cost REAL NOT NULL DEFAULT 0.0,
    qty_remaining REAL NOT NULL DEFAULT 0.0,
    created_at TEXT DEFAULT (datetime('now', 'localtime')),
    FOREIGN KEY (collection_id) REFERENCES milk_collections(id)
);
CREATE INDEX IF NOT EXISTS idx_milk_lots_remaining ON milk_lots(milk_type, qty_remaining);
CREATE INDEX IF NOT EXISTS idx_milk_lots_date ON milk_lots(date);

-- ============================================================
-- STOCK LOTS (finished-goods cost layers — one per production output,
-- plus estimated opening lots at the lot-tracking cutover date)
-- ============================================================
CREATE TABLE IF NOT EXISTS stock_lots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    batch_id INTEGER DEFAULT NULL,
    product_id INTEGER NOT NULL,
    produced_date TEXT NOT NULL,
    expires_date TEXT DEFAULT NULL,
    quantity REAL NOT NULL DEFAULT 0.0,
    qty_remaining REAL NOT NULL DEFAULT 0.0,
    unit_cost REAL NOT NULL DEFAULT 0.0,
    estimated_opening_cost INTEGER NOT NULL DEFAULT 0,
    notes TEXT DEFAULT '',
    created_at TEXT DEFAULT (datetime('now', 'localtime')),
    FOREIGN KEY (batch_id) REFERENCES production_batches(id),
    FOREIGN KEY (product_id) REFERENCES products(id)
);
CREATE INDEX IF NOT EXISTS idx_stock_lots_remaining ON stock_lots(product_id, qty_remaining);
CREATE INDEX IF NOT EXISTS idx_stock_lots_batch ON stock_lots(batch_id);
CREATE INDEX IF NOT EXISTS idx_stock_lots_expiry ON stock_lots(expires_date);

-- ============================================================
-- LOT CONSUMPTIONS (FIFO audit trail: which lot fed which document)
-- ============================================================
CREATE TABLE IF NOT EXISTS lot_consumptions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lot_type TEXT NOT NULL CHECK(lot_type IN ('milk', 'stock')),
    lot_id INTEGER NOT NULL,
    reference_type TEXT NOT NULL,
    reference_id INTEGER DEFAULT NULL,
    date TEXT NOT NULL,
    quantity REAL NOT NULL DEFAULT 0.0,
    unit_cost REAL NOT NULL DEFAULT 0.0,
    total_cost REAL NOT NULL DEFAULT 0.0,
    created_at TEXT DEFAULT (datetime('now', 'localtime'))
);
CREATE INDEX IF NOT EXISTS idx_lot_consumptions_lot ON lot_consumptions(lot_type, lot_id);
CREATE INDEX IF NOT EXISTS idx_lot_consumptions_ref ON lot_consumptions(reference_type, reference_id);

-- ============================================================
-- WASTAGE RECORDS (expiry/write-offs at actual lot cost)
-- ============================================================
CREATE TABLE IF NOT EXISTS wastage_records (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lot_type TEXT NOT NULL CHECK(lot_type IN ('milk', 'stock')),
    lot_id INTEGER DEFAULT NULL,
    product_id INTEGER DEFAULT NULL,
    date TEXT NOT NULL,
    quantity REAL NOT NULL DEFAULT 0.0,
    unit_cost REAL NOT NULL DEFAULT 0.0,
    total_cost REAL NOT NULL DEFAULT 0.0,
    reason TEXT DEFAULT '',
    reference_type TEXT DEFAULT 'wastage',
    reference_id INTEGER DEFAULT NULL,
    created_by INTEGER DEFAULT NULL,
    created_at TEXT DEFAULT (datetime('now', 'localtime'))
);
CREATE INDEX IF NOT EXISTS idx_wastage_date ON wastage_records(date);
CREATE INDEX IF NOT EXISTS idx_wastage_lot ON wastage_records(lot_type, lot_id);

-- ============================================================
-- PARTNER CAPITAL TRANSACTIONS
-- ============================================================
CREATE TABLE IF NOT EXISTS partner_capital (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    party_id INTEGER NOT NULL,
    date TEXT NOT NULL DEFAULT (date('now', 'localtime')),
    type TEXT NOT NULL CHECK(type IN ('contribution', 'withdrawal')),
    amount REAL NOT NULL DEFAULT 0.0,
    mode TEXT DEFAULT 'bank' CHECK(mode IN ('cash', 'bank', 'upi', 'cheque')),
    reference_no TEXT DEFAULT '',
    notes TEXT DEFAULT '',
    created_by INTEGER DEFAULT NULL,
    created_at TEXT DEFAULT (datetime('now', 'localtime')),
    updated_at TEXT DEFAULT (datetime('now', 'localtime')),
    FOREIGN KEY (party_id) REFERENCES parties(id),
    FOREIGN KEY (created_by) REFERENCES users(id)
);

-- ============================================================
-- USERS (authentication + roles)
-- ============================================================
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'operator' CHECK(role IN ('admin', 'operator', 'accountant', 'staff', 'agent', 'viewer')),
    assigned_route_id INTEGER DEFAULT NULL,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT DEFAULT (datetime('now', 'localtime')),
    updated_at TEXT DEFAULT (datetime('now', 'localtime')),
    FOREIGN KEY (assigned_route_id) REFERENCES routes(id)
);

-- ============================================================
-- SESSIONS (login tokens that survive a server restart)
-- Additive: no accounting data. See shared/operations/sessions.js
-- ============================================================
CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    created_at INTEGER NOT NULL,
    ttl_ms INTEGER NOT NULL,
    user_id INTEGER DEFAULT NULL,
    role TEXT DEFAULT NULL,
    username TEXT DEFAULT NULL,
    remember_me INTEGER NOT NULL DEFAULT 0
);

-- ============================================================
-- SYNC STATE (last published mobile snapshot)
-- Additive: one row describing where the read-only mirror's data came from.
-- ============================================================
CREATE TABLE IF NOT EXISTS sync_state (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    published_at TEXT DEFAULT '',
    data_as_of_bs TEXT DEFAULT '',
    revision INTEGER DEFAULT 0,
    source TEXT DEFAULT '',
    checksum TEXT DEFAULT ''
);

-- ============================================================
-- SETTINGS
-- ============================================================
CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT DEFAULT ''
);

-- Default settings
INSERT OR IGNORE INTO settings (key, value) VALUES ('business_name', '');
INSERT OR IGNORE INTO settings (key, value) VALUES ('business_address', '');
INSERT OR IGNORE INTO settings (key, value) VALUES ('business_phone', '');
INSERT OR IGNORE INTO settings (key, value) VALUES ('business_email', '');
INSERT OR IGNORE INTO settings (key, value) VALUES ('business_pan', '');
INSERT OR IGNORE INTO settings (key, value) VALUES ('tax_rate', '0');
INSERT OR IGNORE INTO settings (key, value) VALUES ('currency_symbol', 'रु');
INSERT OR IGNORE INTO settings (key, value) VALUES ('allow_negative_stock', '0');
INSERT OR IGNORE INTO settings (key, value) VALUES ('backup_path', '');
INSERT OR IGNORE INTO settings (key, value) VALUES ('app_version', '1.0.0');
INSERT OR IGNORE INTO settings (key, value) VALUES ('default_fat_multiplier', '7.15');
INSERT OR IGNORE INTO settings (key, value) VALUES ('default_snf_multiplier', '4.55');
INSERT OR IGNORE INTO settings (key, value) VALUES ('smtp_host', '');
INSERT OR IGNORE INTO settings (key, value) VALUES ('smtp_port', '587');
INSERT OR IGNORE INTO settings (key, value) VALUES ('smtp_secure', '0');
INSERT OR IGNORE INTO settings (key, value) VALUES ('smtp_user', '');
INSERT OR IGNORE INTO settings (key, value) VALUES ('smtp_pass', '');
INSERT OR IGNORE INTO settings (key, value) VALUES ('smtp_from', '');
INSERT OR IGNORE INTO settings (key, value) VALUES ('smtp_from_name', '');

-- ============================================================
-- DENOMINATION COUNTS (daily cash counting)
-- ============================================================
CREATE TABLE IF NOT EXISTS denomination_counts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    date TEXT NOT NULL DEFAULT (date('now', 'localtime')),
    note_1000 INTEGER DEFAULT 0,
    note_500 INTEGER DEFAULT 0,
    note_100 INTEGER DEFAULT 0,
    note_50 INTEGER DEFAULT 0,
    note_20 INTEGER DEFAULT 0,
    note_10 INTEGER DEFAULT 0,
    note_5 INTEGER DEFAULT 0,
    note_other INTEGER DEFAULT 0,
    note_other_value REAL DEFAULT 0.0,
    coin_5 INTEGER DEFAULT 0,
    coin_2 INTEGER DEFAULT 0,
    coin_1 INTEGER DEFAULT 0,
    total_cash REAL DEFAULT 0.0,
    expected_cash REAL DEFAULT 0.0,
    difference REAL DEFAULT 0.0,
    remarks TEXT DEFAULT '',
    counted_by TEXT DEFAULT '',
    created_at TEXT DEFAULT (datetime('now', 'localtime')),
    updated_at TEXT DEFAULT (datetime('now', 'localtime'))
);

-- ============================================================
-- PETTY CASH ENTRIES
-- ============================================================
CREATE TABLE IF NOT EXISTS petty_cash (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    voucher_no TEXT NOT NULL,
    date TEXT NOT NULL DEFAULT (date('now', 'localtime')),
    accounting_date TEXT DEFAULT '',
    accounting_date_source TEXT DEFAULT '',
    -- Party paid, when the voucher settles/advances a supplier account.
    party_id INTEGER DEFAULT NULL,
    party_review INTEGER DEFAULT 0,
    expense_head TEXT NOT NULL DEFAULT '',
    description TEXT DEFAULT '',
    amount REAL NOT NULL DEFAULT 0.0,
    paid_to TEXT DEFAULT '',
    approved_by TEXT DEFAULT '',
    payment_mode TEXT DEFAULT 'cash' CHECK(payment_mode IN ('cash', 'bank', 'upi')),
    remarks TEXT DEFAULT '',
    created_by INTEGER DEFAULT NULL,
    created_at TEXT DEFAULT (datetime('now', 'localtime')),
    updated_at TEXT DEFAULT (datetime('now', 'localtime')),
    FOREIGN KEY (created_by) REFERENCES users(id)
);

-- ============================================================
-- MANUAL CASH COLLECTIONS (one row per day the operator records by hand)
-- shared/operations/cash.js used to CREATE this table at query time, so a fresh
-- install ran with a schema that differed from a migrated one. It belongs here.
-- ============================================================
CREATE TABLE IF NOT EXISTS cash_collections (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    date TEXT NOT NULL DEFAULT (date('now', 'localtime')),
    ref_no TEXT DEFAULT '',
    payment_mode TEXT DEFAULT 'cash',
    party_id INTEGER DEFAULT NULL,
    cash_sales REAL DEFAULT 0.0,
    cash_receipts REAL DEFAULT 0.0,
    cash_payments REAL DEFAULT 0.0,
    other_receipts REAL DEFAULT 0.0,
    notes TEXT DEFAULT '',
    created_at TEXT DEFAULT (datetime('now', 'localtime')),
    updated_at TEXT DEFAULT (datetime('now', 'localtime')),
    FOREIGN KEY (party_id) REFERENCES parties(id)
);

-- ============================================================
-- CASH DEPOSITS (bank deposits from cash)
-- ============================================================
CREATE TABLE IF NOT EXISTS cash_deposits (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    date TEXT NOT NULL DEFAULT (date('now', 'localtime')),
    deposit_no TEXT NOT NULL,
    bank_name TEXT NOT NULL DEFAULT '',
    branch TEXT DEFAULT '',
    account_no TEXT DEFAULT '',
    amount REAL NOT NULL DEFAULT 0.0,
    cash_source TEXT DEFAULT '' CHECK(cash_source IN ('sales', 'receipts', 'mixed', 'other')),
    deposit_mode TEXT DEFAULT 'cash' CHECK(deposit_mode IN ('cash', 'cheque', 'transfer', 'online')),
    reference_no TEXT DEFAULT '',
    remarks TEXT DEFAULT '',
    deposited_by TEXT DEFAULT '',
    created_by INTEGER DEFAULT NULL,
    bank_txn_id INTEGER DEFAULT NULL,
    created_at TEXT DEFAULT (datetime('now', 'localtime')),
    updated_at TEXT DEFAULT (datetime('now', 'localtime')),
    FOREIGN KEY (created_by) REFERENCES users(id)
);

-- ============================================================
-- SALARY / PAYROLL RECORDS
-- ============================================================
CREATE TABLE IF NOT EXISTS employees (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    code TEXT DEFAULT '',
    name TEXT NOT NULL,
    position TEXT DEFAULT '',
    phone TEXT DEFAULT '',
    monthly_salary REAL DEFAULT 0.0,
    active INTEGER DEFAULT 1,
    notes TEXT DEFAULT '',
    created_at TEXT DEFAULT (datetime('now','localtime')),
    updated_at TEXT DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS salary_records (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    employee_id INTEGER DEFAULT NULL,
    employee_name TEXT NOT NULL,
    position TEXT DEFAULT '',
    month TEXT NOT NULL,
    basic_salary REAL DEFAULT 0.0,
    allowance REAL DEFAULT 0.0,
    advance REAL DEFAULT 0.0,
    deduction REAL DEFAULT 0.0,
    net_salary REAL DEFAULT 0.0,
    payment_date TEXT,
    payment_mode TEXT DEFAULT 'cash' CHECK(payment_mode IN ('cash', 'bank', 'upi')),
    remarks TEXT DEFAULT '',
    voucher_no TEXT DEFAULT '',
    created_by INTEGER DEFAULT NULL,
    created_at TEXT DEFAULT (datetime('now', 'localtime')),
    updated_at TEXT DEFAULT (datetime('now', 'localtime')),
    FOREIGN KEY (created_by) REFERENCES users(id),
    FOREIGN KEY (employee_id) REFERENCES employees(id)
);

-- ============================================================
-- VEHICLE EXPENSES
-- ============================================================
CREATE TABLE IF NOT EXISTS vehicle_expenses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    date TEXT NOT NULL DEFAULT (date('now', 'localtime')),
    vehicle_name TEXT NOT NULL DEFAULT '',
    driver_name TEXT DEFAULT '',
    route_id INTEGER DEFAULT NULL,
    expense_type TEXT DEFAULT '' CHECK(expense_type IN ('fuel', 'repair', 'maintenance', 'toll_parking', 'other')),
    fuel_amount REAL DEFAULT 0.0,
    repair_amount REAL DEFAULT 0.0,
    maintenance_amount REAL DEFAULT 0.0,
    toll_parking_amount REAL DEFAULT 0.0,
    other_amount REAL DEFAULT 0.0,
    total_amount REAL DEFAULT 0.0,
    remarks TEXT DEFAULT '',
    created_by INTEGER DEFAULT NULL,
    created_at TEXT DEFAULT (datetime('now', 'localtime')),
    updated_at TEXT DEFAULT (datetime('now', 'localtime')),
    FOREIGN KEY (created_by) REFERENCES users(id),
    FOREIGN KEY (route_id) REFERENCES routes(id)
);

-- ============================================================
-- OTHER EXPENSES REGISTER
-- ============================================================
CREATE TABLE IF NOT EXISTS other_expenses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    date TEXT NOT NULL DEFAULT (date('now', 'localtime')),
    accounting_date TEXT DEFAULT '',
    accounting_date_source TEXT DEFAULT '',
    category TEXT NOT NULL DEFAULT '',
    expense_head TEXT NOT NULL DEFAULT '',
    description TEXT DEFAULT '',
    amount REAL NOT NULL DEFAULT 0.0,
    -- Amount actually paid now; less than amount = a recognised payable.
    paid_amount REAL DEFAULT NULL,
    payment_status TEXT DEFAULT 'paid',
    -- Party paid, when this expense is on a supplier's account.
    party_id INTEGER DEFAULT NULL,
    party_review INTEGER DEFAULT 0,
    paid_to TEXT DEFAULT '',
    payment_mode TEXT DEFAULT 'cash' CHECK(payment_mode IN ('cash', 'bank', 'upi', 'cheque')),
    reference_no TEXT DEFAULT '',
    remarks TEXT DEFAULT '',
    created_by INTEGER DEFAULT NULL,
    created_at TEXT DEFAULT (datetime('now', 'localtime')),
    updated_at TEXT DEFAULT (datetime('now', 'localtime')),
    FOREIGN KEY (created_by) REFERENCES users(id)
);

-- ============================================================
-- AUDIT LOG
-- ============================================================
CREATE TABLE IF NOT EXISTS audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    table_name TEXT NOT NULL,
    record_id INTEGER,
    action TEXT NOT NULL CHECK(action IN ('create', 'update', 'delete')),
    old_values TEXT DEFAULT '',
    new_values TEXT DEFAULT '',
    changed_by INTEGER DEFAULT NULL,
    changed_at TEXT DEFAULT (datetime('now', 'localtime')),
    FOREIGN KEY (changed_by) REFERENCES users(id)
);

-- ============================================================
-- INDEXES
-- ============================================================
CREATE INDEX IF NOT EXISTS idx_sales_party ON sales(party_id);
CREATE INDEX IF NOT EXISTS idx_sales_invoice_no ON sales(invoice_no);
CREATE INDEX IF NOT EXISTS idx_sales_date ON sales(date);
CREATE INDEX IF NOT EXISTS idx_purchases_party ON purchases(party_id);
CREATE INDEX IF NOT EXISTS idx_purchases_date ON purchases(date);
CREATE INDEX IF NOT EXISTS idx_stock_movements_product ON stock_movements(product_id);
CREATE INDEX IF NOT EXISTS idx_stock_movements_date ON stock_movements(date);
CREATE INDEX IF NOT EXISTS idx_ledger_entries_party ON ledger_entries(party_id);
CREATE INDEX IF NOT EXISTS idx_ledger_entries_date ON ledger_entries(date);
CREATE INDEX IF NOT EXISTS idx_milk_date ON milk_collections(date);
CREATE INDEX IF NOT EXISTS idx_milk_party ON milk_collections(party_id);
CREATE INDEX IF NOT EXISTS idx_milk_route ON milk_collections(route_id);
CREATE INDEX IF NOT EXISTS idx_payments_party ON payments(party_id);
CREATE INDEX IF NOT EXISTS idx_sales_items_sale ON sales_items(sale_id);
CREATE INDEX IF NOT EXISTS idx_purchase_items_purchase ON purchase_items(purchase_id);
CREATE INDEX IF NOT EXISTS idx_denomination_date ON denomination_counts(date);
CREATE INDEX IF NOT EXISTS idx_petty_cash_date ON petty_cash(date);
CREATE INDEX IF NOT EXISTS idx_salary_month ON salary_records(month);
CREATE INDEX IF NOT EXISTS idx_vehicle_date ON vehicle_expenses(date);
CREATE INDEX IF NOT EXISTS idx_other_expenses_date ON other_expenses(date);
CREATE INDEX IF NOT EXISTS idx_audit_log_table ON audit_log(table_name);
CREATE INDEX IF NOT EXISTS idx_audit_log_changed ON audit_log(changed_at);
CREATE INDEX IF NOT EXISTS idx_rate_chart_date ON milk_rate_chart(effective_from);
CREATE INDEX IF NOT EXISTS idx_production_date ON production_batches(date);
CREATE INDEX IF NOT EXISTS idx_partner_capital_party ON partner_capital(party_id);
CREATE INDEX IF NOT EXISTS idx_parties_route ON parties(route_id);
CREATE INDEX IF NOT EXISTS idx_cash_deposits_date ON cash_deposits(date);
CREATE INDEX IF NOT EXISTS idx_cash_deposits_bank ON cash_deposits(bank_name);

-- ============================================================
-- PREPAID EXPENSES (advance rent)
-- ============================================================
-- A payment covering FUTURE periods (e.g. six months' rent paid at once) is an
-- asset, not an expense. One row per payment; the monthly recognition is
-- derived (shared/operations/prepaid_rent.js) so the same rent can never be
-- expensed twice. `start_month` is the first BS month consumed ('YYYY-MM').
CREATE TABLE IF NOT EXISTS prepaid_expenses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'Rent',
    party_id INTEGER DEFAULT NULL,
    party_name TEXT DEFAULT '',
    payment_date TEXT NOT NULL,
    amount REAL NOT NULL DEFAULT 0.0,
    months INTEGER NOT NULL DEFAULT 1,
    start_month TEXT NOT NULL,
    payment_mode TEXT DEFAULT 'cash',
    reference_no TEXT DEFAULT '',
    source TEXT DEFAULT 'manual',
    notes TEXT DEFAULT '',
    created_by INTEGER DEFAULT NULL,
    created_at TEXT DEFAULT (datetime('now', 'localtime')),
    FOREIGN KEY (party_id) REFERENCES parties(id)
);
CREATE INDEX IF NOT EXISTS idx_prepaid_expenses_date ON prepaid_expenses(payment_date);

-- ============================================================
-- WHATSAPP INVOICE DELIVERY (official Meta Cloud API only)
-- One row per invoice + notification type, so the same finalized invoice can
-- never be queued twice. Status is 'accepted' until a signed webhook says the
-- message was actually sent/delivered/read.
-- ============================================================
CREATE TABLE IF NOT EXISTS whatsapp_deliveries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    invoice_id INTEGER NOT NULL,
    notification_type TEXT NOT NULL DEFAULT 'invoice',
    party_id INTEGER DEFAULT NULL,
    to_number TEXT DEFAULT '',
    language TEXT DEFAULT 'en',
    template_name TEXT DEFAULT '',
    status TEXT NOT NULL DEFAULT 'not_sent',
    wamid TEXT DEFAULT NULL,
    error_code TEXT DEFAULT NULL,
    error_message TEXT DEFAULT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now','localtime')),
    updated_at TEXT DEFAULT (datetime('now','localtime')),
    sent_at TEXT DEFAULT NULL,
    delivered_at TEXT DEFAULT NULL,
    read_at TEXT DEFAULT NULL,
    failed_at TEXT DEFAULT NULL,
    UNIQUE(invoice_id, notification_type)
);
CREATE TABLE IF NOT EXISTS whatsapp_attempts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    delivery_id INTEGER NOT NULL,
    attempt_no INTEGER NOT NULL,
    requested_at TEXT DEFAULT (datetime('now','localtime')),
    outcome TEXT NOT NULL,
    http_status INTEGER DEFAULT NULL,
    wamid TEXT DEFAULT NULL,
    error_code TEXT DEFAULT NULL,
    error_message TEXT DEFAULT NULL,
    FOREIGN KEY (delivery_id) REFERENCES whatsapp_deliveries(id)
);
CREATE TABLE IF NOT EXISTS whatsapp_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    wamid TEXT DEFAULT NULL,
    event_type TEXT NOT NULL DEFAULT 'status',
    status TEXT DEFAULT NULL,
    event_key TEXT UNIQUE,
    payload TEXT DEFAULT NULL,
    received_at TEXT DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_whatsapp_deliveries_status ON whatsapp_deliveries(status);
CREATE INDEX IF NOT EXISTS idx_whatsapp_deliveries_wamid ON whatsapp_deliveries(wamid);
CREATE INDEX IF NOT EXISTS idx_whatsapp_attempts_delivery ON whatsapp_attempts(delivery_id);
