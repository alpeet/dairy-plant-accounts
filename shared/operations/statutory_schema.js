/**
 * Prarambha Account & Stock Management — Statutory Schema (Migration 46)
 * ======================================================================
 * Additive, idempotent schema for the remaining compliance modules:
 * VAT tax-invoice columns, product tax category, credit/debit notes, TDS,
 * fixed assets, attachments and the CBMS submission queue.
 *
 * No existing row is rewritten or deleted.
 */

function _ensureColumn(db, table, col, ddl) {
    try {
        const cols = db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name);
        if (!cols.includes(col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
    } catch (e) {
        // Table may not exist in a minimal test database.
    }
}

function ensureStatutorySchema(db) {
    // Settings keys (VAT registration, seller PAN, CBMS endpoint, etc.)
    try { require('./tax_and_statutory_settings').ensureStatutorySettings(db); } catch (e) { /* settings missing */ }

    // Product tax category + VAT rate
    _ensureColumn(db, 'products', 'tax_category', "tax_category TEXT DEFAULT ''");
    _ensureColumn(db, 'products', 'vat_rate', 'vat_rate REAL DEFAULT 0');

    // Sales tax-invoice columns
    for (const [col, ddl] of [
        ['buyer_pan', "buyer_pan TEXT DEFAULT ''"],
        ['buyer_name', "buyer_name TEXT DEFAULT ''"],
        ['is_tax_invoice', 'is_tax_invoice INTEGER DEFAULT 0'],
        ['taxable_amount', 'taxable_amount REAL DEFAULT 0'],
        ['exempt_amount', 'exempt_amount REAL DEFAULT 0'],
        ['vat_rate', 'vat_rate REAL DEFAULT 0'],
        ['vat_amount', 'vat_amount REAL DEFAULT 0'],
        ['qr_payload', "qr_payload TEXT DEFAULT ''"]
    ]) _ensureColumn(db, 'sales', col, ddl);

    // Purchase VAT breakdown
    _ensureColumn(db, 'purchases', 'taxable_amount', 'taxable_amount REAL DEFAULT 0');
    _ensureColumn(db, 'purchases', 'vat_amount', 'vat_amount REAL DEFAULT 0');

    // Feature tables (each module owns its DDL; calling it here keeps a fresh
    // database and an existing database identical).
    try { require('./credit_notes').ensureCreditNoteTables(db); } catch (e) { /* ignore */ }
    try { require('./tds').ensureTdsTables(db); } catch (e) { /* ignore */ }
    try { require('./fixed_assets').ensureFixedAssetTables(db); } catch (e) { /* ignore */ }
    try { require('./attachments').ensureAttachmentTables(db); } catch (e) { /* ignore */ }
    try { require('./cbms').ensureCbmsTables(db); } catch (e) { /* ignore */ }
    try { require('./documents').ensureDocumentTables(db); } catch (e) { /* ignore */ }
}

module.exports = { ensureStatutorySchema };
