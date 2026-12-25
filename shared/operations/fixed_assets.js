/**
 * Prarambha Account & Stock Management — Fixed Asset Register
 * ===========================================================
 * Asset master + straight-line depreciation. Depreciation is derived from
 * the purchase date, cost, salvage value and useful life, so the register
 * and every report always agree.
 */

const bsCalendar = require('../bs-calendar');
const { round2 } = require('./accounting');
const { logAudit } = require('./audit');

const CATEGORIES = ['Land', 'Building', 'Plant & Machinery', 'Vehicle', 'Furniture', 'Computer & Equipment', 'Other'];

function ensureFixedAssetTables(db) {
    db.exec(`
        CREATE TABLE IF NOT EXISTS fixed_assets (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            asset_code TEXT DEFAULT '',
            name TEXT NOT NULL,
            category TEXT DEFAULT 'Other',
            purchase_date TEXT NOT NULL,
            cost REAL NOT NULL DEFAULT 0.0,
            salvage_value REAL NOT NULL DEFAULT 0.0,
            useful_life_years REAL NOT NULL DEFAULT 1,
            payment_mode TEXT DEFAULT 'cash',
            party_id INTEGER DEFAULT NULL,
            disposed_date TEXT DEFAULT '',
            disposal_amount REAL DEFAULT NULL,
            notes TEXT DEFAULT '',
            created_by INTEGER DEFAULT NULL,
            created_at TEXT DEFAULT (datetime('now', 'localtime')),
            updated_at TEXT DEFAULT (datetime('now', 'localtime'))
        );
        CREATE INDEX IF NOT EXISTS idx_fixed_assets_purchase ON fixed_assets(purchase_date);
    `);
}

function _parseBsDate(dateStr) {
    const m = String(dateStr || '').match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    if (!m) return null;
    return { y: parseInt(m[1], 10), m: parseInt(m[2], 10), d: parseInt(m[3], 10) };
}

function _monthIndex(parts) {
    return parts.y * 12 + (parts.m - 1);
}

/** Months of depreciation charged from the purchase month to `asOfDate` inclusive. */
function elapsedMonths(asset, asOfDate) {
    const purchased = _parseBsDate(asset.purchase_date);
    const asOf = _parseBsDate(asOfDate);
    if (!purchased || !asOf) return 0;
    const endParts = asset.disposed_date && String(asset.disposed_date) < String(asOfDate)
        ? _parseBsDate(asset.disposed_date) : asOf;
    if (!endParts) return 0;
    const diff = _monthIndex(endParts) - _monthIndex(purchased) + 1;
    return Math.max(0, diff);
}

function _monthlyDepreciation(asset) {
    const cost = Math.max(0, Number(asset.cost) || 0);
    const salvage = Math.max(0, Math.min(cost, Number(asset.salvage_value) || 0));
    const lifeMonths = Math.max(1, Math.round((Number(asset.useful_life_years) || 1) * 12));
    return { depreciable: round2(cost - salvage), lifeMonths, monthly: round2((cost - salvage) / lifeMonths) };
}

/** Accumulated depreciation of one asset up to a BS date. */
function accumulatedDepreciation(asset, asOfDate) {
    const { depreciable, lifeMonths, monthly } = _monthlyDepreciation(asset);
    if (!(depreciable > 0)) return 0;
    const months = Math.min(lifeMonths, elapsedMonths(asset, asOfDate));
    return round2(Math.min(depreciable, monthly * months));
}

function computeDepreciation(asset, asOfDate) {
    const { depreciable, lifeMonths, monthly } = _monthlyDepreciation(asset);
    const cost = round2(Number(asset.cost) || 0);
    const salvage = round2(Number(asset.salvage_value) || 0);
    const accumulated = accumulatedDepreciation(asset, asOfDate);
    const bookValue = round2(cost - accumulated);
    const monthsUsed = Math.min(lifeMonths, elapsedMonths(asset, asOfDate));
    return {
        cost, salvage_value: salvage, depreciable, life_months: lifeMonths,
        monthly_depreciation: monthly, months_used: monthsUsed,
        accumulated_depreciation: accumulated, book_value: bookValue,
        // A disposed asset is shown at its disposal value, not the derived NBV.
        disposed: !!asset.disposed_date,
        disposal_amount: asset.disposal_amount == null ? null : round2(asset.disposal_amount)
    };
}

function listFixedAssets(db, { as_of = '', include_disposed = true } = {}) {
    ensureFixedAssetTables(db);
    let q = 'SELECT * FROM fixed_assets';
    if (!include_disposed) q += " WHERE COALESCE(disposed_date, '') = ''";
    q += ' ORDER BY purchase_date DESC, id DESC';
    const rows = db.prepare(q).all();
    const asOf = as_of || new Date().toISOString().slice(0, 10);
    return rows.map(a => ({ ...a, ...computeDepreciation(a, asOf), as_of: asOf }));
}

function getFixedAsset(db, id) {
    ensureFixedAssetTables(db);
    const a = db.prepare('SELECT * FROM fixed_assets WHERE id = ?').get(id);
    if (!a) return null;
    return { ...a, ...computeDepreciation(a, new Date().toISOString().slice(0, 10)) };
}

function saveFixedAsset(db, data = {}) {
    ensureFixedAssetTables(db);
    const name = String(data.name || '').trim();
    if (!name) throw new Error('Asset name is required');
    const dateCheck = bsCalendar.validateBSDate(data.purchase_date);
    if (!dateCheck.valid) throw new Error('Purchase date: ' + dateCheck.reason);
    if (data.disposed_date) {
        const dc = bsCalendar.validateBSDate(data.disposed_date);
        if (!dc.valid) throw new Error('Disposal date: ' + dc.reason);
        if (String(data.disposed_date) < String(data.purchase_date)) throw new Error('Disposal date cannot be before the purchase date');
    }
    const cost = round2(Number(data.cost) || 0);
    if (!(cost > 0)) throw new Error('Asset cost must be greater than 0');
    const salvage = round2(Number(data.salvage_value) || 0);
    if (salvage < 0) throw new Error('Salvage value cannot be negative');
    if (salvage > cost + 0.005) throw new Error('Salvage value cannot exceed the cost');
    const life = Number(data.useful_life_years) || 0;
    if (!(life > 0)) throw new Error('Useful life must be greater than 0 years');

    if (data.id) {
        const old = db.prepare('SELECT * FROM fixed_assets WHERE id = ?').get(data.id);
        if (!old) throw new Error('Fixed asset not found');
        db.prepare(`
            UPDATE fixed_assets SET asset_code=?, name=?, category=?, purchase_date=?, cost=?, salvage_value=?,
                useful_life_years=?, payment_mode=?, party_id=?, disposed_date=?, disposal_amount=?, notes=?,
                updated_at=datetime('now','localtime') WHERE id=?
        `).run(data.asset_code || old.asset_code, name, data.category || old.category || 'Other', data.purchase_date,
            cost, salvage, life, data.payment_mode || old.payment_mode || 'cash', data.party_id || old.party_id || null,
            data.disposed_date || '', data.disposal_amount == null || data.disposal_amount === '' ? null : round2(Number(data.disposal_amount)),
            data.notes || '', data.id);
        logAudit(db, 'fixed_assets', data.id, 'update', old, { name, cost, purchase_date: data.purchase_date }, data.changed_by || null);
        return { id: data.id, ...computeDepreciation(db.prepare('SELECT * FROM fixed_assets WHERE id = ?').get(data.id), data.purchase_date) };
    }

    let code = String(data.asset_code || '').trim();
    if (!code) {
        const count = db.prepare('SELECT COUNT(*) n FROM fixed_assets').get().n;
        code = 'FA-' + String(count + 1).padStart(4, '0');
    }
    const res = db.prepare(`
        INSERT INTO fixed_assets (asset_code, name, category, purchase_date, cost, salvage_value, useful_life_years,
            payment_mode, party_id, notes, created_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(code, name, data.category || 'Other', data.purchase_date, cost, salvage, life,
        data.payment_mode || 'cash', data.party_id || null, data.notes || '', data.created_by || null);
    logAudit(db, 'fixed_assets', res.lastInsertRowid, 'create', null,
        { asset_code: code, name, cost, purchase_date: data.purchase_date }, data.created_by || null);
    return { id: res.lastInsertRowid, asset_code: code };
}

function disposeFixedAsset(db, id, { disposed_date, disposal_amount, notes, changedBy } = {}) {
    ensureFixedAssetTables(db);
    const asset = db.prepare('SELECT * FROM fixed_assets WHERE id = ?').get(id);
    if (!asset) throw new Error('Fixed asset not found');
    if (asset.disposed_date) throw new Error('Asset is already disposed');
    const dc = bsCalendar.validateBSDate(disposed_date);
    if (!dc.valid) throw new Error('Disposal date: ' + dc.reason);
    if (String(disposed_date) < String(asset.purchase_date)) throw new Error('Disposal date cannot be before the purchase date');
    const amount = disposal_amount == null || disposal_amount === '' ? null : round2(Number(disposal_amount));
    if (amount != null && amount < 0) throw new Error('Disposal amount cannot be negative');
    db.prepare(`UPDATE fixed_assets SET disposed_date=?, disposal_amount=?, notes=?, updated_at=datetime('now','localtime') WHERE id=?`)
        .run(disposed_date, amount, notes || asset.notes || '', id);
    logAudit(db, 'fixed_assets', id, 'update', asset, { disposed_date, disposal_amount: amount }, changedBy || null);
    return { disposed: true, id, disposed_date, disposal_amount: amount };
}

function getFixedAssetReport(db, { as_of = '' } = {}) {
    const assets = listFixedAssets(db, { as_of });
    const byCategory = new Map();
    let totalCost = 0, totalAccumulated = 0, totalBookValue = 0;
    for (const a of assets) {
        totalCost = round2(totalCost + a.cost);
        totalAccumulated = round2(totalAccumulated + a.accumulated_depreciation);
        totalBookValue = round2(totalBookValue + a.book_value);
        const key = a.category || 'Other';
        if (!byCategory.has(key)) byCategory.set(key, { category: key, cost: 0, accumulated: 0, book_value: 0, count: 0 });
        const c = byCategory.get(key);
        c.cost = round2(c.cost + a.cost);
        c.accumulated = round2(c.accumulated + a.accumulated_depreciation);
        c.book_value = round2(c.book_value + a.book_value);
        c.count++;
    }
    return {
        generated_at: new Date().toISOString(),
        as_of: as_of || '',
        assets,
        by_category: [...byCategory.values()].sort((a, b) => a.category.localeCompare(b.category)),
        total_cost: totalCost,
        total_accumulated_depreciation: totalAccumulated,
        total_book_value: totalBookValue
    };
}

/** Year-by-year straight-line schedule for one asset. */
function getDepreciationSchedule(asset) {
    const { depreciable, lifeMonths, monthly } = _monthlyDepreciation(asset);
    const purchased = _parseBsDate(asset.purchase_date);
    if (!purchased) return [];
    const rows = [];
    let accumulated = 0;
    let remaining = depreciable;
    let idx = 0;
    while (remaining > 0.005 && idx < lifeMonths * 4) {
        const y = purchased.y + Math.floor((purchased.m - 1 + idx) / 12);
        const m = ((purchased.m - 1 + idx) % 12) + 1;
        const charge = round2(Math.min(monthly, remaining));
        accumulated = round2(accumulated + charge);
        remaining = round2(remaining - charge);
        rows.push({ period: `${y}-${String(m).padStart(2, '0')}`, charge, accumulated, book_value: round2(Number(asset.cost) - accumulated) });
        idx++;
    }
    return rows;
}

module.exports = {
    CATEGORIES,
    ensureFixedAssetTables,
    elapsedMonths,
    accumulatedDepreciation,
    computeDepreciation,
    listFixedAssets,
    getFixedAsset,
    saveFixedAsset,
    disposeFixedAsset,
    getFixedAssetReport,
    getDepreciationSchedule
};
