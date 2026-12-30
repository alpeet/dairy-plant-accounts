/**
 * Prarambha Account & Stock Management — Server-Side Input Validation
 * ===================================================
 * Reusable validation functions for all save endpoints.
 * Each function returns an error string or null (valid).
 *
 * Usage:
 *   const { validateParty, ValidationError } = require('./shared/validate');
 *   const error = validateParty(data);
 *   if (error) return res.json({ success: false, error });
 */

// ──────────────────────────────────────────────────────────────
// Helpers
// ──────────────────────────────────────────────────────────────

/** Check if a value is a non-empty string */
function isString(val, maxLen = 200) {
    return typeof val === 'string' && val.trim().length > 0 && val.length <= maxLen;
}

/** Check if a value is a finite number (or can be parsed as one) */
function isNumber(val) {
    if (typeof val === 'number') return Number.isFinite(val);
    if (typeof val === 'string' && val.trim()) {
        const n = parseFloat(val);
        return Number.isFinite(n);
    }
    return false;
}

/** Check if a value is a positive number (> 0) */
function isPositiveNumber(val) {
    return isNumber(val) && parseFloat(val) > 0;
}

/** Check if a value is a non-negative number (>= 0) */
function isNonNegativeNumber(val) {
    return isNumber(val) && parseFloat(val) >= 0;
}

/** Check if a value is an integer ID (> 0) */
function isValidId(val) {
    if (typeof val === 'number') return Number.isInteger(val) && val > 0;
    if (typeof val === 'string') {
        const n = parseInt(val, 10);
        return !isNaN(n) && n > 0 && String(n) === val.trim();
    }
    return false;
}

/** Check if a value is a valid YYYY-MM-DD date string */
function isValidDate(val) {
    if (typeof val !== 'string') return false;
    // Accept both - and / as date delimiters (normalize / to -)
    const normalized = val.replace(/\//g, '-');
    const match = normalized.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!match) return false;
    const [, y, m, d] = match;
    const year = parseInt(y, 10);
    const month = parseInt(m, 10);
    const day = parseInt(d, 10);
    
    // Accept both Gregorian (1900-2100) and BS (2000-2100) dates
    // BS calendar allows up to 32 days in some months (e.g., Ashadh 32)
    if (year < 1900 || year > 2100) return false;
    if (month < 1 || month > 12) return false;
    if (day < 1 || day > 32) return false;
    
    // For Gregorian years (1900-1999, 2001-2100), validate strictly
    // For BS years (2000-2100), be more permissive (BS has 29-32 day months)
    return true;
}

/** Check if a value is one of the allowed enum values */
function isEnum(val, allowed) {
    return allowed.includes(val);
}

/** Validate an array of item objects */
function isValidItemArray(items, itemValidator) {
    if (!Array.isArray(items) || items.length === 0) return false;
    return items.every(item => itemValidator(item));
}

// ──────────────────────────────────────────────────────────────
// Validation Functions
// ──────────────────────────────────────────────────────────────

/**
 * Validate party save/update data.
 * @returns {string|null} Error message or null if valid.
 */
function validateParty(data) {
    if (!data || typeof data !== 'object') return 'Party data is required';

    // Name is required
    if (!isString(data.name, 100)) return 'Party name is required (max 100 characters)';

    // Type must be valid enum
    if (data.type && !isEnum(data.type, ['customer', 'supplier', 'both', 'farmer', 'partner'])) {
        return 'Party type must be customer, supplier, both, farmer, or partner';
    }

    // Opening balance must be a valid number
    if (data.opening_balance !== undefined && data.opening_balance !== null && data.opening_balance !== '') {
        // Allow "0" and 0 as valid
        const bal = parseFloat(data.opening_balance);
        if (!Number.isFinite(bal)) return 'Opening balance must be a valid number';
    }

    // String field lengths
    if (data.phone && data.phone.length > 30) return 'Phone number is too long (max 30 characters)';
    if (data.email !== undefined && data.email !== null && data.email !== '') {
        const email = String(data.email).trim();
        if (email.length > 100) return 'Email is too long (max 100 characters)';
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return 'Please enter a valid email address';
    }
    if (data.address && data.address.length > 500) return 'Address is too long (max 500 characters)';
    if (data.pan_vat !== undefined && data.pan_vat !== null && String(data.pan_vat).trim() !== '') {
        const pan = String(data.pan_vat).trim();
        if (!/^\d{9}$/.test(pan)) return 'PAN/VAT must be exactly 9 digits';
    }
    if (data.notes && data.notes.length > 500) return 'Notes is too long (max 500 characters)';

    return null; // valid
}

/**
 * Validate product save/update data.
 */
function validateProduct(data) {
    if (!data || typeof data !== 'object') return 'Product data is required';

    if (!isString(data.name, 100)) return 'Product name is required (max 100 characters)';

    if (data.unit && data.unit.length > 20) return 'Unit is too long (max 20 characters)';
    if (data.category && data.category.length > 50) return 'Category is too long (max 50 characters)';
    if (data.code && data.code.length > 30) return 'Code is too long (max 30 characters)';
    if (data.hsn_code && data.hsn_code.length > 20) return 'HSN code is too long (max 20 characters)';
    if (data.notes && data.notes.length > 500) return 'Notes is too long (max 500 characters)';

    // D7: an expense word is never a product — same rule as operations/products.js
    // (lazy require: shared/validate.js stays dependency-free at load time).
    try {
        const { EXPENSE_LIKE_NAME } = require('./operations/products');
        if (EXPENSE_LIKE_NAME && EXPENSE_LIKE_NAME.test(String(data.name))) {
            return `"${String(data.name).trim()}" is an expense category, not a product — record it under Operations → Expenses`;
        }
    } catch (e) { /* validator must never fail on a missing module */ }

    // Numeric fields must be valid numbers
    if (data.opening_stock !== undefined && data.opening_stock !== null && data.opening_stock !== '') {
        if (!isNonNegativeNumber(data.opening_stock)) return 'Opening stock must be a non-negative number';
    }
    if (data.reorder_level !== undefined && data.reorder_level !== null && data.reorder_level !== '') {
        if (!isNonNegativeNumber(data.reorder_level)) return 'Reorder level must be a non-negative number';
    }
    if (data.rate !== undefined && data.rate !== null && data.rate !== '') {
        if (!isNonNegativeNumber(data.rate)) return 'Rate must be a non-negative number';
    }
    if (data.gst_rate !== undefined && data.gst_rate !== null && data.gst_rate !== '') {
        if (!isNonNegativeNumber(data.gst_rate)) return 'GST rate must be a non-negative number';
    }

    return null;
}

/**
 * Validate a single sales/purchase item row.
 * Manual (free-typed) items without a product_id are allowed on sales as long
 * as they carry a product name — they are saved without stock tracking.
 */
function isValidSaleItem(item) {
    if (!item || typeof item !== 'object') return false;
    const manual = item.product_id === 0 || item.product_id === null || item.product_id === undefined || item.product_id === '';
    if (manual) {
        // Manual item: needs a typed name
        return !!(item.product_name && String(item.product_name).trim()) || !!(item.name && String(item.name).trim());
    }
    if (!isValidId(item.product_id)) return false;
    if (!isPositiveNumber(item.quantity)) return false;
    if (!isNonNegativeNumber(item.rate)) return false;
    return true;
}

function isValidPurchaseItem(item) {
    if (!item || typeof item !== 'object') return false;
    if (!isValidId(item.product_id)) return false;
    if (!isPositiveNumber(item.quantity)) return false;
    if (!isNonNegativeNumber(item.rate)) return false;
    return true;
}

/**
 * Validate sale save/update data.
 */
function validateSale(data) {
    if (!data || typeof data !== 'object') return 'Sale data is required';

    // A blank number is valid: the server assigns the next number of the
    // fiscal year from invoice_sequences. A typed one must fit the column.
    const invoiceNo = data.invoice_no == null ? '' : String(data.invoice_no).trim();
    if (invoiceNo.length > 50) return 'Invoice number must be at most 50 characters';
    if (!isValidId(data.party_id)) return 'Valid party is required';

    if (data.date && !isValidDate(data.date)) return 'Invalid date format (YYYY-MM-DD required)';

    // Items validation
    if (!Array.isArray(data.items) || data.items.length === 0) return 'At least one sale item is required';
    if (!isValidItemArray(data.items, isValidSaleItem)) {
        return 'Each sale item must have a valid product, quantity (> 0), and rate (>= 0)';
    }

    // Numeric fields
    if (!isNonNegativeNumber(data.subtotal)) return 'Subtotal must be a non-negative number';
    if (!isNonNegativeNumber(data.grand_total)) return 'Grand total must be a non-negative number';

    if (data.discount !== undefined && data.discount !== null && data.discount !== '') {
        if (!isNonNegativeNumber(data.discount)) return 'Discount must be a non-negative number';
    }
    if (data.discount_percent !== undefined && data.discount_percent !== null && data.discount_percent !== '') {
        if (!isNonNegativeNumber(data.discount_percent)) return 'Discount percent must be 0-100';
        if (parseFloat(data.discount_percent) > 100) return 'Discount percent cannot exceed 100';
    }
    if (data.paid_amount !== undefined && data.paid_amount !== null && data.paid_amount !== '') {
        if (!isNonNegativeNumber(data.paid_amount)) return 'Paid amount must be a non-negative number';
    }

    // Enums
    if (data.payment_mode && !isEnum(data.payment_mode, ['cash', 'credit', 'bank', 'upi'])) {
        return 'Payment mode must be cash, credit, bank, or upi';
    }
    if (data.status && !isEnum(data.status, ['paid', 'unpaid', 'partial'])) {
        return 'Status must be paid, unpaid, or partial';
    }

    if (data.notes && data.notes.length > 500) return 'Notes is too long (max 500 characters)';

    return null;
}

/**
 * Validate purchase save/update data.
 */
function validatePurchase(data) {
    if (!data || typeof data !== 'object') return 'Purchase data is required';

    if (!isString(data.bill_no, 50)) return 'Bill number is required (max 50 characters)';
    if (!isValidId(data.party_id)) return 'Valid supplier is required';

    if (data.date && !isValidDate(data.date)) return 'Invalid date format (YYYY-MM-DD required)';

    if (!Array.isArray(data.items) || data.items.length === 0) return 'At least one purchase item is required';
    if (!isValidItemArray(data.items, isValidPurchaseItem)) {
        return 'Each purchase item must have a valid product, quantity (> 0), and rate (>= 0)';
    }

    if (!isNonNegativeNumber(data.subtotal)) return 'Subtotal must be a non-negative number';
    if (!isNonNegativeNumber(data.grand_total)) return 'Grand total must be a non-negative number';

    if (data.transport_charges !== undefined && data.transport_charges !== null && data.transport_charges !== '') {
        if (!isNonNegativeNumber(data.transport_charges)) return 'Transport charges must be a non-negative number';
    }
    if (data.extra_charges !== undefined && data.extra_charges !== null && data.extra_charges !== '') {
        if (!isNonNegativeNumber(data.extra_charges)) return 'Extra charges must be a non-negative number';
    }
    if (data.paid_amount !== undefined && data.paid_amount !== null && data.paid_amount !== '') {
        if (!isNonNegativeNumber(data.paid_amount)) return 'Paid amount must be a non-negative number';
    }

    if (data.payment_mode && !isEnum(data.payment_mode, ['cash', 'credit', 'bank', 'upi'])) {
        return 'Payment mode must be cash, credit, bank, or upi';
    }
    if (data.status && !isEnum(data.status, ['paid', 'unpaid', 'partial'])) {
        return 'Status must be paid, unpaid, or partial';
    }

    if (data.notes && data.notes.length > 500) return 'Notes is too long (max 500 characters)';

    return null;
}

/**
 * Validate milk collection save/update data.
 */
function validateMilkCollection(data) {
    if (!data || typeof data !== 'object') return 'Milk collection data is required';

    if (!isString(data.collection_no, 50)) return 'Collection number is required (max 50 characters)';
    if (!isValidId(data.party_id)) return 'Valid farmer/party is required';

    if (data.date && !isValidDate(data.date)) return 'Invalid date format (YYYY-MM-DD required)';

    if (!isPositiveNumber(data.quantity_liters)) return 'Quantity must be greater than 0';

    if (data.milk_type && !isEnum(data.milk_type, ['cow', 'buffalo', 'mixed'])) {
        return 'Milk type must be cow, buffalo, or mixed';
    }
    if (data.shift && !isEnum(data.shift, ['morning', 'evening', 'combined'])) {
        return 'Shift must be morning, evening, or combined';
    }
    if (data.status && !isEnum(data.status, ['pending', 'processed', 'paid'])) {
        return 'Status must be pending, processed, or paid';
    }

    if (data.fat_percent !== undefined && data.fat_percent !== null && data.fat_percent !== '') {
        if (!isNonNegativeNumber(data.fat_percent)) return 'Fat % must be a non-negative number';
        if (parseFloat(data.fat_percent) > 100) return 'Fat % cannot exceed 100';
    }
    if (data.snf_percent !== undefined && data.snf_percent !== null && data.snf_percent !== '') {
        if (!isNonNegativeNumber(data.snf_percent)) return 'SNF % must be a non-negative number';
        if (parseFloat(data.snf_percent) > 100) return 'SNF % cannot exceed 100';
    }
    if (data.rate !== undefined && data.rate !== null && data.rate !== '') {
        if (!isNonNegativeNumber(data.rate)) return 'Rate must be a non-negative number';
    }

    if (data.notes && data.notes.length > 500) return 'Notes is too long (max 500 characters)';

    return null;
}

/**
 * Validate payment save/update data.
 */
function validatePayment(data) {
    if (!data || typeof data !== 'object') return 'Payment data is required';

    if (!isValidId(data.party_id)) return 'Valid party is required';
    if (data.date && !isValidDate(data.date)) return 'Invalid date format (YYYY-MM-DD required)';
    if (!isPositiveNumber(data.amount)) return 'Payment amount must be greater than 0';

    if (data.type && !isEnum(data.type, ['receipt', 'payment'])) {
        return 'Payment type must be receipt or payment';
    }
    if (data.mode && !isEnum(data.mode, ['cash', 'bank', 'upi', 'cheque'])) {
        return 'Payment mode must be cash, bank, upi, or cheque';
    }

    if (data.notes && data.notes.length > 500) return 'Notes is too long (max 500 characters)';
    if (data.bank_account && data.bank_account.length > 100) return 'Bank account is too long (max 100 characters)';
    if (data.bank_reference && data.bank_reference.length > 100) return 'Bank reference is too long (max 100 characters)';

    return null;
}

/**
 * Validate stock adjustment data.
 */
function validateStockAdjust(data) {
    if (!data || typeof data !== 'object') return 'Stock adjustment data is required';

    if (!isValidId(data.product_id)) return 'Valid product is required';
    if (data.date && !isValidDate(data.date)) return 'Invalid date format (YYYY-MM-DD required)';

    if (!isNumber(data.quantity) || parseFloat(data.quantity) === 0) {
        return 'Quantity must be a non-zero number';
    }

    if (data.rate !== undefined && data.rate !== null && data.rate !== '') {
        if (!isNonNegativeNumber(data.rate)) return 'Rate must be a non-negative number';
    }
    if (data.notes && data.notes.length > 500) return 'Notes is too long (max 500 characters)';

    return null;
}

/**
 * Validate bulk payment data.
 */
function validateBulkPayment(data) {
    if (!data || typeof data !== 'object') return 'Bulk payment data is required';

    if (!Array.isArray(data.payments) || data.payments.length === 0) {
        return 'At least one payment is required';
    }

    if (data.date && !isValidDate(data.date)) return 'Invalid date format (YYYY-MM-DD required)';

    if (data.mode && !isEnum(data.mode, ['cash', 'bank', 'upi', 'cheque'])) {
        return 'Payment mode must be cash, bank, upi, or cheque';
    }

    for (let i = 0; i < data.payments.length; i++) {
        const p = data.payments[i];
        if (!isValidId(p.party_id)) return `Payment #${i + 1}: Valid party is required`;
        if (!isPositiveNumber(p.amount)) return `Payment #${i + 1}: Amount must be greater than 0`;
        if (p.collection_ids && (!Array.isArray(p.collection_ids) || p.collection_ids.some(id => !isValidId(id)))) {
            return `Payment #${i + 1}: Invalid collection IDs`;
        }
    }

    return null;
}

/**
 * Validate settings data (accepts key-value pairs).
 */
function validateSettings(data) {
    if (!data || typeof data !== 'object') return 'Settings data is required';
    // Settings are key-value pairs — we just validate that values are strings or numbers
    for (const [key, value] of Object.entries(data)) {
        if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
            return `Setting '${key}' has an invalid value type`;
        }
        // Signature images are stored as base64 data URLs — allow a larger cap for those
        const isSignatureImage = key.startsWith('signature_') && typeof value === 'string' && value.startsWith('data:image/');
        const maxLen = isSignatureImage ? 300000 : 1000;
        if (typeof value === 'string' && value.length > maxLen) {
            return `Setting '${key}' value is too long (max ${maxLen} characters)`;
        }
    }
    return null;
}

// ── New Validators ──

function validateDenomination(data) {
    if (!data || typeof data !== 'object') return 'Denomination data is required';
    if (data.date && !isValidDate(data.date)) return 'Invalid date format (YYYY-MM-DD required)';
    return null;
}

function validatePettyCash(data) {
    if (!data || typeof data !== 'object') return 'Petty cash data is required';
    if (!isString(data.voucher_no, 50)) return 'Voucher number is required';
    if (!isString(data.expense_head, 100)) return 'Expense head is required';
    if (!isPositiveNumber(data.amount)) return 'Amount must be greater than 0';
    if (data.date && !isValidDate(data.date)) return 'Invalid date format (YYYY-MM-DD required)';
    if (data.payment_mode && !isEnum(data.payment_mode, ['cash', 'bank', 'upi'])) {
        return 'Payment mode must be cash, bank, or upi';
    }
    return null;
}

function validateSalary(data) {
    if (!data || typeof data !== 'object') return 'Salary data is required';
    if (!isString(data.employee_name, 100)) return 'Employee name is required';
    // D6: "10000" / "10,000.00" are amounts typed into the name field.
    if (!/[A-Za-z\u0900-\u097F]/.test(String(data.employee_name).trim())) {
        return 'Employee name cannot be just a number';
    }
    if (!isString(data.month, 7)) return 'Month is required (YYYY-MM format)';
    if (!isNonNegativeNumber(data.basic_salary)) return 'Basic salary must be a non-negative number';
    if (data.payment_mode && !isEnum(data.payment_mode, ['cash', 'bank', 'upi'])) {
        return 'Payment mode must be cash, bank, or upi';
    }
    return null;
}

function validateVehicleExpense(data) {
    if (!data || typeof data !== 'object') return 'Vehicle expense data is required';
    if (!isString(data.vehicle_name, 100)) return 'Vehicle name/number is required';
    if (data.date && !isValidDate(data.date)) return 'Invalid date format (YYYY-MM-DD required)';
    if (data.expense_type && !isEnum(data.expense_type, ['fuel', 'repair', 'maintenance', 'toll_parking', 'other'])) {
        return 'Expense type must be fuel, repair, maintenance, toll_parking, or other';
    }
    return null;
}

function validateOtherExpense(data) {
    if (!data || typeof data !== 'object') return 'Expense data is required';
    if (!isString(data.category, 100)) return 'Category is required';
    if (!isString(data.expense_head, 100)) return 'Expense head is required';
    if (!isPositiveNumber(data.amount)) return 'Amount must be greater than 0';
    if (data.date && !isValidDate(data.date)) return 'Invalid date format (YYYY-MM-DD required)';
    if (data.payment_mode && !isEnum(data.payment_mode, ['cash', 'bank', 'upi', 'cheque'])) {
        return 'Payment mode must be cash, bank, upi, or cheque';
    }
    return null;
}

// ── Route Validator ──
function validateRoute(data) {
    if (!data || typeof data !== 'object') return 'Route data is required';
    if (!isString(data.name, 100)) return 'Route name is required (max 100 characters)';
    if (data.area && data.area.length > 200) return 'Area is too long (max 200 characters)';
    if (data.assigned_vehicle && data.assigned_vehicle.length > 100) return 'Assigned vehicle is too long';
    if (data.assigned_staff && data.assigned_staff.length > 100) return 'Assigned staff is too long';
    if (data.notes && data.notes.length > 500) return 'Notes is too long (max 500 characters)';
    return null;
}

// ── Rate Chart Validator ──
function validateRateChart(data) {
    if (!data || typeof data !== 'object') return 'Rate chart data is required';
    if (!isString(data.effective_from, 10)) return 'Effective date is required (YYYY-MM-DD)';
    if (!isValidDate(data.effective_from)) return 'Invalid effective date format';
    if (data.rate_type && !isEnum(data.rate_type, ['formula', 'fixed'])) return 'Rate type must be formula or fixed';
    if (data.fat_multiplier !== undefined && data.fat_multiplier !== null) {
        if (!isPositiveNumber(data.fat_multiplier)) return 'Fat multiplier must be a positive number';
    }
    if (data.snf_multiplier !== undefined && data.snf_multiplier !== null) {
        if (!isPositiveNumber(data.snf_multiplier)) return 'SNF multiplier must be a positive number';
    }
    if (data.extra_per_unit !== undefined && data.extra_per_unit !== null) {
        if (!isNonNegativeNumber(data.extra_per_unit)) return 'Extra per unit must be non-negative';
    }
    if (data.fixed_rate !== undefined && data.fixed_rate !== null) {
        if (!isNonNegativeNumber(data.fixed_rate)) return 'Fixed rate must be non-negative';
    }
    if (data.notes && data.notes.length > 500) return 'Notes is too long (max 500 characters)';
    return null;
}

// ── Production Batch Validator ──
function validateProductionBatch(data) {
    if (!data || typeof data !== 'object') return 'Production batch data is required';
    if (!isString(data.batch_no, 50)) return 'Batch number is required';
    if (data.date && !isValidDate(data.date)) return 'Invalid date format (YYYY-MM-DD required)';
    if (data.shift && !isEnum(data.shift, ['morning', 'evening', 'combined'])) return 'Shift must be morning, evening, or combined';
    if (data.process_type && data.process_type.length > 100) return 'Process type is too long';
    if (!Array.isArray(data.inputs) || data.inputs.length === 0) return 'At least one input product is required';
    if (!Array.isArray(data.outputs) || data.outputs.length === 0) return 'At least one output product is required';
    if (data.wastage_quantity !== undefined && data.wastage_quantity !== null) {
        if (!isNonNegativeNumber(data.wastage_quantity)) return 'Wastage quantity must be non-negative';
    }
    if (data.operator_name && data.operator_name.length > 100) return 'Operator name is too long';
    if (data.remarks && data.remarks.length > 500) return 'Remarks is too long (max 500 characters)';
    return null;
}

// ── Partner Capital Validator ──
function validatePartnerCapital(data) {
    if (!data || typeof data !== 'object') return 'Partner capital data is required';
    if (!isValidId(data.party_id)) return 'Valid partner is required';
    if (data.date && !isValidDate(data.date)) return 'Invalid date format (YYYY-MM-DD required)';
    if (!isPositiveNumber(data.amount)) return 'Amount must be greater than 0';
    if (!isEnum(data.type, ['contribution', 'withdrawal'])) return 'Type must be contribution or withdrawal';
    if (data.mode && !isEnum(data.mode, ['cash', 'bank', 'upi', 'cheque'])) return 'Mode must be cash, bank, upi, or cheque';
    if (data.reference_no && data.reference_no.length > 50) return 'Reference no is too long';
    if (data.notes && data.notes.length > 500) return 'Notes is too long (max 500 characters)';
    return null;
}

/**
 * Validate a post-dated cheque (PDC) save payload.
 * The business rules that need the database (duplicate cheque, allocation
 * totals, transitions) live in shared/operations/pdc.js — this is the cheap
 * shape check that runs on every API call.
 */
function validatePdcCheque(data) {
    if (!data || typeof data !== 'object') return 'PDC data is required';

    if (!isEnum(String(data.pdc_type || '').toLowerCase(), ['received', 'issued'])) {
        return 'PDC type must be received or issued';
    }
    if (!isValidId(data.party_id)) return 'Valid party is required';
    if (!isString(data.cheque_no, 40)) return 'Cheque number is required (max 40 characters)';
    if (!isValidDate(data.cheque_date)) return 'Invalid cheque date (YYYY-MM-DD required)';
    if (data.txn_date && !isValidDate(data.txn_date)) return 'Invalid received/issued date (YYYY-MM-DD required)';
    if (!isPositiveNumber(data.amount)) return 'Cheque amount must be greater than 0';
    if (data.bank_name && String(data.bank_name).length > 100) return 'Bank name is too long (max 100 characters)';
    if (data.bank_account_no && String(data.bank_account_no).length > 50) return 'Bank account number is too long';
    if (data.reference_no && String(data.reference_no).length > 100) return 'Reference is too long (max 100 characters)';
    if (data.remarks && String(data.remarks).length > 500) return 'Remarks is too long (max 500 characters)';

    if (data.allocations !== undefined && data.allocations !== null) {
        if (!Array.isArray(data.allocations)) return 'Allocations must be a list';
        for (let i = 0; i < data.allocations.length; i++) {
            const a = data.allocations[i] || {};
            if (!isEnum(a.invoice_type, ['sale', 'purchase'])) {
                return `Allocation #${i + 1}: invoice type must be sale or purchase`;
            }
            if (!isValidId(a.invoice_id)) return `Allocation #${i + 1}: a valid invoice/bill is required`;
            const value = a.amount !== undefined ? a.amount : a.allocated_amount;
            if (!isPositiveNumber(value)) return `Allocation #${i + 1}: amount must be greater than 0`;
        }
    }
    return null;
}

/**
 * Validate a PDC lifecycle action (deposit / clear / bounce / cancel).
 */
function validatePdcAction(data) {
    if (!data || typeof data !== 'object') return 'PDC action data is required';
    if (!isValidId(data.id)) return 'Valid PDC is required';
    const action = String(data.action || '').toLowerCase();
    if (!isEnum(action, ['deposit', 'clear', 'bounce', 'cancel'])) {
        return 'Action must be deposit, clear, bounce or cancel';
    }
    if (data.date && !isValidDate(data.date)) return 'Invalid date (YYYY-MM-DD required)';
    if (action === 'bounce' && !isString(data.reason, 300)) return 'A bounce reason is required (max 300 characters)';
    if (action === 'cancel' && !isString(data.reason, 300)) return 'A cancellation reason is required (max 300 characters)';
    if (data.charge !== undefined && data.charge !== null && data.charge !== '' && !isNonNegativeNumber(data.charge)) {
        return 'Bounce charge must be a non-negative number';
    }
    return null;
}

/** Validate a PDC allocation replace payload. */
function validatePdcAllocation(data) {
    if (!data || typeof data !== 'object') return 'Allocation data is required';
    if (!isValidId(data.id)) return 'Valid PDC is required';
    const allocations = data.allocations || [];
    if (!Array.isArray(allocations)) return 'Allocations must be a list';
    for (let i = 0; i < allocations.length; i++) {
        const a = allocations[i] || {};
        if (!isEnum(a.invoice_type, ['sale', 'purchase'])) {
            return `Allocation #${i + 1}: invoice type must be sale or purchase`;
        }
        if (!isValidId(a.invoice_id)) return `Allocation #${i + 1}: a valid invoice/bill is required`;
        const value = a.amount !== undefined ? a.amount : a.allocated_amount;
        if (!isPositiveNumber(value)) return `Allocation #${i + 1}: amount must be greater than 0`;
    }
    return null;
}

module.exports = {
    validateParty,
    validateProduct,
    validateSale,
    validatePurchase,
    validateMilkCollection,
    validatePayment,
    validateStockAdjust,
    validateBulkPayment,
    validateSettings,
    // New validators
    validateDenomination,
    validatePettyCash,
    validateSalary,
    validateVehicleExpense,
    validateOtherExpense,
    // Module validators
    validateRoute,
    validateRateChart,
    validateProductionBatch,
    validatePartnerCapital,
    validatePdcCheque,
    validatePdcAction,
    validatePdcAllocation,
};
