/**
 * Prarambha Account & Stock Management — Statutory / Compliance Settings
 * =======================================================================
 * VAT registration details, seller PAN/VAT, CBMS endpoint settings and the
 * default VAT rate. Stored in the existing `settings` key/value table.
 */

const SETTING_KEYS = [
    'vat_registered',      // '1' when the business is VAT registered
    'vat_number',          // seller VAT registration number
    'seller_pan',          // seller PAN (falls back to business_pan)
    'default_vat_rate',    // e.g. '13'
    'vat_inclusive',       // '0' = rates exclude VAT, '1' = include VAT
    'invoice_footer',      // printed note/footer on the tax invoice
    'cbms_enabled',        // '1' when CBMS posting is configured
    'cbms_url',            // CBMS endpoint
    'cbms_api_key'         // CBMS credential (kept in settings, never logged)
];

const DEFAULTS = {
    vat_registered: '0',
    vat_number: '',
    seller_pan: '',
    default_vat_rate: '13',
    vat_inclusive: '0',
    invoice_footer: '',
    cbms_enabled: '0',
    cbms_url: '',
    cbms_api_key: ''
};

/** Ensure all statutory setting keys exist (idempotent). */
function ensureStatutorySettings(db) {
    for (const key of SETTING_KEYS) {
        db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)').run(key, DEFAULTS[key]);
    }
}

/** Read every statutory setting with defaults applied. */
function getStatutorySettings(db) {
    const out = { ...DEFAULTS };
    try {
        const rows = db.prepare('SELECT key, value FROM settings').all();
        const map = new Map(rows.map(r => [r.key, r.value]));
        for (const key of SETTING_KEYS) {
            if (map.has(key) && map.get(key) != null) out[key] = map.get(key);
        }
        if (!out.seller_pan && map.has('business_pan')) out.seller_pan = map.get('business_pan') || '';
        out.business_name = map.get('business_name') || '';
        out.business_address = map.get('business_address') || '';
        out.business_phone = map.get('business_phone') || '';
        out.business_email = map.get('business_email') || '';
        out.business_pan = map.get('business_pan') || '';
    } catch (e) { /* settings table may not exist yet */ }
    out.vat_enabled = out.vat_registered === '1' || out.vat_registered === 'true';
    out.default_vat_rate = Number(out.default_vat_rate) || 13;
    return out;
}

/** Save statutory settings (only known keys are written). */
function saveStatutorySettings(db, values = {}) {
    ensureStatutorySettings(db);
    const changed = [];
    for (const key of SETTING_KEYS) {
        if (Object.prototype.hasOwnProperty.call(values, key)) {
            const val = values[key] == null ? '' : String(values[key]);
            db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
                .run(key, val);
            changed.push(key);
        }
    }
    // Keep business_pan in sync when seller_pan is edited directly.
    if (Object.prototype.hasOwnProperty.call(values, 'seller_pan')) {
        const pan = values.seller_pan == null ? '' : String(values.seller_pan);
        db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
            .run('business_pan', pan);
    }
    const { logAudit } = require('./audit');
    logAudit(db, 'settings', null, 'update', null, { statutory_settings: changed }, values.changed_by || null);
    return getStatutorySettings(db);
}

/** Product-level tax category mapping. */
const TAX_CATEGORIES = [
    { code: '', label: 'Use rate' },
    { code: 'vat_13', label: 'VAT 13% (standard)', rate: 13 },
    { code: 'vat_5', label: 'VAT 5%', rate: 5 },
    { code: 'exempt', label: 'Exempt', rate: 0 },
    { code: 'zero', label: 'Zero-rated', rate: 0 }
];

/** Resolve the effective VAT rate of one product row. */
function productVatRate(product, fallbackRate = 0) {
    if (!product) return Number(fallbackRate) || 0;
    const cat = String(product.tax_category || '').trim();
    if (cat === 'exempt' || cat === 'zero') return 0;
    if (cat === 'vat_13') return 13;
    if (cat === 'vat_5') return 5;
    if (Number(product.vat_rate) > 0) return Number(product.vat_rate);
    if (Number(product.gst_rate) > 0) return Number(product.gst_rate);
    return Number(fallbackRate) || 0;
}

module.exports = {
    SETTING_KEYS,
    DEFAULTS,
    TAX_CATEGORIES,
    ensureStatutorySettings,
    getStatutorySettings,
    saveStatutorySettings,
    productVatRate
};
