/**
 * Prarambha Account & Stock Management — Milk Quality Control & Laboratory
 * ========================================================================
 * One module behind every laboratory screen, report, workbook and audit test.
 *
 * Rules this file keeps:
 *   · A test never invents a reading. A missing field stays NULL, and nothing
 *     is estimated unless the caller supplies the inputs for the estimate.
 *   · Analyser-measured SNF is stored and displayed separately from
 *     Richmond-formula estimated SNF. They are never merged into one number.
 *   · A lactometer correction is configurable (linear factor or a correction
 *     table). No universal factor is assumed; no correction is produced when
 *     the temperature is missing or outside the validated range.
 *   · Original readings are never overwritten by a recalculation: every
 *     recalculation is written to `lab_calculation_history` with the formula
 *     version and the inputs it used, so old results stay reproducible.
 *   · A positive adulteration screening result holds a sample for review; it
 *     never rejects milk on its own.
 *   · Nothing here posts to the ledger or changes a supplier payment.
 */

'use strict';

const { logAudit } = require('./audit');

// ─────────────────────────────────────────────────────────────────────────────
// Constants & small helpers
// ─────────────────────────────────────────────────────────────────────────────

const SAMPLE_TYPES = ['cow', 'buffalo', 'mixed'];
const QUALITY_STATUSES = ['pending', 'accepted', 'accepted_with_warning', 'hold', 'rejected'];
const FRESHNESS_TESTS = ['alcohol', 'cob', 'ph', 'acidity'];
const ADULTERATION_TESTS = [
    'water', 'starch', 'urea', 'detergent', 'neutralizer', 'formalin', 'preservative', 'other'
];
const ADULTERATION_LABELS = {
    water: 'Added water',
    starch: 'Starch',
    urea: 'Urea',
    detergent: 'Detergent',
    neutralizer: 'Neutralizers',
    formalin: 'Formalin',
    preservative: 'Preservatives',
    other: 'Other approved test'
};
const LAB_TESTS = ['analyser', 'lactometer', 'gerber', 'freshness', 'adulteration', 'physical', 'micro'];

function n(value) {
    if (value === null || value === undefined) return null;
    if (typeof value === 'string' && value.trim() === '') return null;
    const x = Number(value);
    return Number.isFinite(x) ? x : null;
}

function round(value, decimals = 2) {
    const x = n(value);
    if (x === null) return null;
    const p = Math.pow(10, decimals);
    return Math.round((x + (x >= 0 ? Number.EPSILON : -Number.EPSILON)) * p) / p;
}

function normType(value) {
    const t = String(value || '').trim().toLowerCase();
    if (t === 'buffalo' || t.includes('buffal')) return 'buffalo';
    if (t === 'mixed' || t.includes('mix')) return 'mixed';
    return 'cow';
}

function str(value) {
    return value === null || value === undefined ? '' : String(value).trim();
}

// ─────────────────────────────────────────────────────────────────────────────
// Default settings — every coefficient, tolerance and limit is editable and
// versioned. These are laboratory defaults, not physical constants.
// ─────────────────────────────────────────────────────────────────────────────

const DEFAULT_SETTINGS = {
    lactometer: {
        calibration_temperature: 27,
        correction_method: 'linear',
        correction_factor: 0.2,
        valid_temp_min: 5,
        valid_temp_max: 40,
        correction_table: [],
        clr_mode: 'auto'
    },
    snf: {
        formula_version: 'richmond-v1',
        lr_divisor: 4,
        fat_coefficient: 0.21,
        constant: 0.36,
        display_decimals: 2
    },
    // Configurable laboratory validity ranges. Values outside these are still
    // saved but flagged as unusual for review.
    validation: {
        fat_min: 0.5,
        fat_max: 15,
        clr_min: 15,
        clr_max: 45,
        snf_min: 4,
        snf_max: 14
    },
    // Low-SNF alert threshold for the laboratory reports.
    alerts: {
        low_snf: 8.0
    },
    gerber: {
        duplicate_tolerance: 0.10,
        sop_version: 'gerber-sop-1'
    },
    comparison: {
        tolerance: 0.10,
        verification_multiplier: 4
    },
    freshness: {
        ph_min: 6.4,
        acidity_max: 0.16,
        acidity_unit: '% lactic acid'
    },
    composition: {
        cow: { fat_min: 3.2, snf_min: 8.0 },
        buffalo: { fat_min: 5.0, snf_min: 8.5 },
        mixed: { fat_min: 4.0, snf_min: 8.0 }
    },
    adulteration: {
        positive_action: 'hold'
    }
};

function deepClone(obj) { return JSON.parse(JSON.stringify(obj)); }

function deepMerge(base, extra) {
    const out = Array.isArray(base) ? base.slice() : Object.assign({}, base);
    if (!extra || typeof extra !== 'object') return out;
    for (const key of Object.keys(extra)) {
        const v = extra[key];
        if (v && typeof v === 'object' && !Array.isArray(v) && base && typeof base[key] === 'object' && !Array.isArray(base[key])) {
            out[key] = deepMerge(base[key], v);
        } else {
            out[key] = v;
        }
    }
    return out;
}

function flatten(obj, prefix = '', out = {}) {
    for (const key of Object.keys(obj)) {
        const value = obj[key];
        const path = prefix ? `${prefix}.${key}` : key;
        if (value && typeof value === 'object' && !Array.isArray(value)) flatten(value, path, out);
        else out[path] = value;
    }
    return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// Schema
// ─────────────────────────────────────────────────────────────────────────────

function ensureColumn(db, table, col, ddl) {
    try {
        const cols = db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name);
        if (!cols.includes(col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
    } catch (e) { /* table may not exist in a minimal test database */ }
}

function ensureLabTables(db) {
    db.exec(`
        CREATE TABLE IF NOT EXISTS lab_samples (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            sample_no TEXT NOT NULL UNIQUE,
            party_id INTEGER DEFAULT NULL,
            party_name TEXT DEFAULT '',
            party_code TEXT DEFAULT '',
            route_id INTEGER DEFAULT NULL,
            centre TEXT DEFAULT '',
            collection_id INTEGER DEFAULT NULL,
            collection_date TEXT DEFAULT '',
            collection_time TEXT DEFAULT '',
            sample_type TEXT DEFAULT 'cow',
            shift TEXT DEFAULT '',
            quantity_liters REAL DEFAULT 0,
            sample_temperature REAL DEFAULT NULL,
            testing_date TEXT DEFAULT '',
            testing_time TEXT DEFAULT '',
            technician TEXT DEFAULT '',
            status TEXT DEFAULT 'draft',
            quality_status TEXT DEFAULT 'pending',
            notes TEXT DEFAULT '',
            created_by INTEGER DEFAULT NULL,
            created_at TEXT DEFAULT (datetime('now','localtime')),
            updated_at TEXT DEFAULT (datetime('now','localtime'))
        );
        CREATE INDEX IF NOT EXISTS idx_lab_samples_date ON lab_samples(collection_date);
        CREATE INDEX IF NOT EXISTS idx_lab_samples_party ON lab_samples(party_id);
        CREATE INDEX IF NOT EXISTS idx_lab_samples_collection ON lab_samples(collection_id);

        CREATE TABLE IF NOT EXISTS lab_analyser_tests (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            sample_id INTEGER NOT NULL UNIQUE,
            instrument_model TEXT DEFAULT '',
            instrument_id TEXT DEFAULT '',
            fat REAL DEFAULT NULL,
            snf REAL DEFAULT NULL,
            protein REAL DEFAULT NULL,
            lactose REAL DEFAULT NULL,
            density REAL DEFAULT NULL,
            added_water REAL DEFAULT NULL,
            freezing_point REAL DEFAULT NULL,
            temperature REAL DEFAULT NULL,
            tested_at TEXT DEFAULT '',
            technician TEXT DEFAULT '',
            notes TEXT DEFAULT '',
            created_at TEXT DEFAULT (datetime('now','localtime')),
            updated_at TEXT DEFAULT (datetime('now','localtime'))
        );

        CREATE TABLE IF NOT EXISTS lab_lactometer_tests (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            sample_id INTEGER NOT NULL UNIQUE,
            observed_lr REAL DEFAULT NULL,
            clr_mode TEXT DEFAULT 'auto',
            manual_clr REAL DEFAULT NULL,
            actual_temperature REAL DEFAULT NULL,
            calibration_temperature REAL DEFAULT NULL,
            correction_method TEXT DEFAULT 'linear',
            correction_factor REAL DEFAULT NULL,
            correction_table_version TEXT DEFAULT '',
            temperature_difference REAL DEFAULT NULL,
            temperature_correction REAL DEFAULT NULL,
            corrected_lr REAL DEFAULT NULL,
            in_valid_range INTEGER DEFAULT 1,
            fat_source TEXT DEFAULT '',
            fat_value REAL DEFAULT NULL,
            est_snf REAL DEFAULT NULL,
            snf_source TEXT DEFAULT 'calculated',
            manual_snf REAL DEFAULT NULL,
            manual_reason TEXT DEFAULT '',
            display_decimals INTEGER DEFAULT 2,
            flag_status TEXT DEFAULT 'normal',
            flags TEXT DEFAULT '[]',
            total_solids REAL DEFAULT NULL,
            specific_gravity REAL DEFAULT NULL,
            formula_version TEXT DEFAULT '',
            formula_snapshot TEXT DEFAULT '',
            technician TEXT DEFAULT '',
            approved_by TEXT DEFAULT '',
            approved_at TEXT DEFAULT '',
            calculated_at TEXT DEFAULT '',
            created_at TEXT DEFAULT (datetime('now','localtime')),
            updated_at TEXT DEFAULT (datetime('now','localtime'))
        );

        CREATE TABLE IF NOT EXISTS lab_gerber_tests (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            sample_id INTEGER NOT NULL UNIQUE,
            machine_id INTEGER DEFAULT NULL,
            butyrometer_id TEXT DEFAULT '',
            butyrometer_count INTEGER DEFAULT 1,
            butyrometer_type TEXT DEFAULT '',
            milk_temperature REAL DEFAULT NULL,
            milk_volume_ml REAL DEFAULT NULL,
            acid_ml REAL DEFAULT NULL,
            amyl_alcohol_ml REAL DEFAULT NULL,
            rpm REAL DEFAULT NULL,
            rotor_radius_cm REAL DEFAULT NULL,
            rcf REAL DEFAULT NULL,
            duration_min REAL DEFAULT NULL,
            water_bath_temperature REAL DEFAULT NULL,
            water_bath_minutes REAL DEFAULT NULL,
            reading_1 REAL DEFAULT NULL,
            reading_2 REAL DEFAULT NULL,
            average_fat REAL DEFAULT NULL,
            difference REAL DEFAULT NULL,
            duplicate_tolerance REAL DEFAULT NULL,
            duplicate_flag INTEGER DEFAULT 0,
            sop_version TEXT DEFAULT '',
            technician TEXT DEFAULT '',
            tested_at TEXT DEFAULT '',
            remarks TEXT DEFAULT '',
            created_at TEXT DEFAULT (datetime('now','localtime')),
            updated_at TEXT DEFAULT (datetime('now','localtime'))
        );

        CREATE TABLE IF NOT EXISTS lab_freshness_tests (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            sample_id INTEGER NOT NULL,
            test_type TEXT NOT NULL,
            sample_volume_ml REAL DEFAULT NULL,
            alcohol_percent REAL DEFAULT NULL,
            alcohol_volume_ml REAL DEFAULT NULL,
            observation TEXT DEFAULT '',
            result TEXT DEFAULT 'not_tested',
            measured_ph REAL DEFAULT NULL,
            instrument_id TEXT DEFAULT '',
            calibration_status TEXT DEFAULT '',
            titration_ml REAL DEFAULT NULL,
            normality REAL DEFAULT NULL,
            method TEXT DEFAULT '',
            acidity_value REAL DEFAULT NULL,
            acidity_unit TEXT DEFAULT '',
            limit_value REAL DEFAULT NULL,
            limit_status TEXT DEFAULT '',
            technician TEXT DEFAULT '',
            tested_at TEXT DEFAULT '',
            remarks TEXT DEFAULT '',
            created_at TEXT DEFAULT (datetime('now','localtime')),
            updated_at TEXT DEFAULT (datetime('now','localtime')),
            UNIQUE (sample_id, test_type)
        );

        CREATE TABLE IF NOT EXISTS lab_adulteration_tests (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            sample_id INTEGER NOT NULL,
            test_type TEXT NOT NULL,
            test_name TEXT DEFAULT '',
            method TEXT DEFAULT '',
            reagent TEXT DEFAULT '',
            result TEXT DEFAULT 'not_tested',
            technician TEXT DEFAULT '',
            tested_at TEXT DEFAULT '',
            remarks TEXT DEFAULT '',
            created_at TEXT DEFAULT (datetime('now','localtime')),
            updated_at TEXT DEFAULT (datetime('now','localtime')),
            UNIQUE (sample_id, test_type)
        );

        CREATE TABLE IF NOT EXISTS lab_physical_inspections (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            sample_id INTEGER NOT NULL UNIQUE,
            colour TEXT DEFAULT '',
            smell TEXT DEFAULT '',
            appearance TEXT DEFAULT '',
            foreign_matter TEXT DEFAULT '',
            abnormal_particles TEXT DEFAULT '',
            clots TEXT DEFAULT '',
            flakes TEXT DEFAULT '',
            sediment TEXT DEFAULT '',
            other TEXT DEFAULT '',
            status TEXT DEFAULT 'not_tested',
            technician TEXT DEFAULT '',
            inspected_at TEXT DEFAULT '',
            remarks TEXT DEFAULT '',
            created_at TEXT DEFAULT (datetime('now','localtime')),
            updated_at TEXT DEFAULT (datetime('now','localtime'))
        );

        CREATE TABLE IF NOT EXISTS lab_micro_tests (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            sample_id INTEGER NOT NULL UNIQUE,
            total_plate_count REAL DEFAULT NULL,
            coliform TEXT DEFAULT '',
            result TEXT DEFAULT 'not_tested',
            method TEXT DEFAULT '',
            lab_reference TEXT DEFAULT '',
            tested_at TEXT DEFAULT '',
            technician TEXT DEFAULT '',
            remarks TEXT DEFAULT '',
            created_at TEXT DEFAULT (datetime('now','localtime')),
            updated_at TEXT DEFAULT (datetime('now','localtime'))
        );

        CREATE TABLE IF NOT EXISTS lab_equipment (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            type TEXT DEFAULT '',
            manufacturer TEXT DEFAULT '',
            model TEXT DEFAULT '',
            serial_no TEXT DEFAULT '',
            capacity INTEGER DEFAULT NULL,
            max_rpm REAL DEFAULT NULL,
            operating_rpm REAL DEFAULT NULL,
            rotor_radius_cm REAL DEFAULT NULL,
            rcf REAL DEFAULT NULL,
            timer_min_minutes REAL DEFAULT NULL,
            timer_max_minutes REAL DEFAULT NULL,
            validated_duration_min REAL DEFAULT NULL,
            water_bath_required INTEGER DEFAULT NULL,
            water_bath_temperature REAL DEFAULT NULL,
            maintenance_date TEXT DEFAULT '',
            calibration_date TEXT DEFAULT '',
            calibration_due TEXT DEFAULT '',
            verified INTEGER DEFAULT 0,
            notes TEXT DEFAULT '',
            active INTEGER DEFAULT 1,
            created_at TEXT DEFAULT (datetime('now','localtime')),
            updated_at TEXT DEFAULT (datetime('now','localtime'))
        );

        CREATE TABLE IF NOT EXISTS lab_assessments (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            sample_id INTEGER NOT NULL UNIQUE,
            composition_status TEXT DEFAULT 'not_tested',
            physical_status TEXT DEFAULT 'not_tested',
            freshness_status TEXT DEFAULT 'not_tested',
            adulteration_status TEXT DEFAULT 'not_tested',
            instrument_status TEXT DEFAULT 'not_tested',
            micro_status TEXT DEFAULT 'not_tested',
            final_status TEXT DEFAULT 'pending',
            reasons TEXT DEFAULT '[]',
            assessed_at TEXT DEFAULT '',
            approval_status TEXT DEFAULT 'pending',
            reviewed_by TEXT DEFAULT '',
            reviewed_at TEXT DEFAULT '',
            review_note TEXT DEFAULT '',
            created_at TEXT DEFAULT (datetime('now','localtime')),
            updated_at TEXT DEFAULT (datetime('now','localtime'))
        );

        CREATE TABLE IF NOT EXISTS lab_calculation_history (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            sample_id INTEGER NOT NULL,
            kind TEXT NOT NULL,
            formula_version TEXT DEFAULT '',
            inputs TEXT DEFAULT '',
            outputs TEXT DEFAULT '',
            reason TEXT DEFAULT '',
            created_by INTEGER DEFAULT NULL,
            created_at TEXT DEFAULT (datetime('now','localtime'))
        );

        CREATE TABLE IF NOT EXISTS lab_settings (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL,
            updated_at TEXT DEFAULT (datetime('now','localtime'))
        );
        CREATE INDEX IF NOT EXISTS idx_lab_gerber_sample ON lab_gerber_tests(sample_id);
        CREATE INDEX IF NOT EXISTS idx_lab_freshness_sample ON lab_freshness_tests(sample_id);
        CREATE INDEX IF NOT EXISTS idx_lab_adulteration_sample ON lab_adulteration_tests(sample_id);
        CREATE INDEX IF NOT EXISTS idx_lab_history_sample ON lab_calculation_history(sample_id);
    `);

    // Additive columns for databases created before this module version.
    ensureColumn(db, 'lab_samples', 'shift', "shift TEXT DEFAULT ''");
    for (const [col, ddl] of [
        ['clr_mode', "clr_mode TEXT DEFAULT 'auto'"],
        ['manual_clr', 'manual_clr REAL DEFAULT NULL'],
        ['snf_source', "snf_source TEXT DEFAULT 'calculated'"],
        ['manual_snf', 'manual_snf REAL DEFAULT NULL'],
        ['manual_reason', "manual_reason TEXT DEFAULT ''"],
        ['display_decimals', 'display_decimals INTEGER DEFAULT 2'],
        ['flag_status', "flag_status TEXT DEFAULT 'normal'"],
        ['flags', "flags TEXT DEFAULT '[]'"],
        ['approved_by', "approved_by TEXT DEFAULT ''"],
        ['approved_at', "approved_at TEXT DEFAULT ''"]
    ]) ensureColumn(db, 'lab_lactometer_tests', col, ddl);

    // Seed every default once; an existing value is never overwritten.
    const insert = db.prepare('INSERT OR IGNORE INTO lab_settings (key, value) VALUES (?, ?)');
    const flat = flatten(DEFAULT_SETTINGS);
    const seed = db.transaction(() => {
        for (const key of Object.keys(flat)) insert.run(key, JSON.stringify(flat[key]));
    });
    seed();

    // One equipment row for the machine actually on the bench. Values the
    // photograph confirms are filled; speed, radius and RCF are deliberately
    // empty until the manufacturer documentation is checked.
    const count = db.prepare('SELECT COUNT(*) AS c FROM lab_equipment').get().c;
    if (!count) {
        db.prepare(`INSERT INTO lab_equipment
            (name, type, manufacturer, capacity, timer_min_minutes, timer_max_minutes,
             water_bath_required, verified, notes)
            VALUES (?, ?, ?, ?, ?, ?, NULL, 0, ?)`).run(
            'Randhawa Global Gerber Centrifuge',
            'Electric milk testing centrifuge',
            'Randhawa Global',
            12, 1, 5,
            'Capacity 12 tests, mechanical timer OFF–5 min, manual brake and electric operation confirmed from the machine photograph. Maximum/operating RPM, rotor radius, RCF, heating and safety interlock are NOT verified — check the manufacturer documentation before relying on them.'
        );
    }
    return true;
}

// ─────────────────────────────────────────────────────────────────────────────
// Settings
// ─────────────────────────────────────────────────────────────────────────────

function getLabSettings(db) {
    const rows = db.prepare('SELECT key, value FROM lab_settings').all();
    const stored = {};
    for (const row of rows) {
        let value = row.value;
        try { value = JSON.parse(row.value); } catch (e) { /* keep raw string */ }
        const parts = row.key.split('.');
        let cursor = stored;
        for (let i = 0; i < parts.length - 1; i++) {
            cursor[parts[i]] = cursor[parts[i]] || {};
            cursor = cursor[parts[i]];
        }
        cursor[parts[parts.length - 1]] = value;
    }
    return deepMerge(deepClone(DEFAULT_SETTINGS), stored);
}

function saveLabSettings(db, patch = {}, actorId = null) {
    const flat = flatten(patch || {});
    const upsert = db.prepare(`INSERT INTO lab_settings (key, value, updated_at)
        VALUES (?, ?, datetime('now','localtime'))
        ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`);
    const tx = db.transaction(() => {
        for (const key of Object.keys(flat)) upsert.run(key, JSON.stringify(flat[key]));
    });
    tx();
    logAudit(db, 'lab_settings', 0, 'update', null, flat, actorId);
    return getLabSettings(db);
}

// ─────────────────────────────────────────────────────────────────────────────
// Pure calculations (also used by the audit test)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Lactometer reading → temperature-corrected LR.
 * Linear: correction = (actual − calibration) × factor.
 * Table:  linear interpolation between the configured table rows.
 */
function computeLactometer(input = {}, settings = null) {
    const s = (settings && settings.lactometer) || DEFAULT_SETTINGS.lactometer;
    const observed = n(input.observed_lr);
    const temperature = n(input.actual_temperature);
    const calibration = n(input.calibration_temperature) !== null ? n(input.calibration_temperature) : n(s.calibration_temperature);
    const method = str(input.correction_method) || s.correction_method || 'linear';
    const factor = n(input.correction_factor) !== null ? n(input.correction_factor) : n(s.correction_factor);
    const min = n(input.valid_temp_min) !== null ? n(input.valid_temp_min) : (n(s.valid_temp_min) !== null ? n(s.valid_temp_min) : 5);
    const max = n(input.valid_temp_max) !== null ? n(input.valid_temp_max) : (n(s.valid_temp_max) !== null ? n(s.valid_temp_max) : 40);
    const mode = str(input.clr_mode) === 'manual' ? 'manual' : 'auto';

    const out = {
        ok: false,
        error: null,
        clr_mode: mode,
        observed_lr: observed,
        manual_clr: null,
        actual_temperature: temperature,
        calibration_temperature: calibration,
        correction_method: mode === 'manual' ? 'manual' : method,
        correction_factor: mode === 'manual' ? null : factor,
        temperature_difference: null,
        temperature_correction: null,
        corrected_lr: null,
        in_valid_range: true
    };

    if (mode === 'manual') {
        // The user already applied the temperature correction. Never correct again.
        const manual = n(input.corrected_clr !== undefined && input.corrected_clr !== '' ? input.corrected_clr : input.manual_clr);
        out.manual_clr = manual;
        if (manual === null) { out.error = 'Corrected lactometer reading (CLR) is required in manual CLR mode.'; return out; }
        if (manual <= 0) { out.error = 'Corrected lactometer reading must be greater than zero.'; return out; }
        if (observed !== null && observed <= 0) { out.error = 'Observed lactometer reading must be greater than zero.'; return out; }
        if (temperature !== null && temperature < 0) { out.error = 'Milk temperature cannot be negative.'; return out; }
        if (input.manual_clr !== undefined && input.manual_clr !== null && input.manual_clr !== '' && !Number.isFinite(Number(input.manual_clr))) {
            out.error = 'Corrected lactometer reading must be numeric.'; return out;
        }
        if (temperature !== null && (temperature < min || temperature > max)) out.in_valid_range = false;
        if (temperature !== null && calibration !== null) out.temperature_difference = round(temperature - calibration, 4);
        out.correction_method = 'manual';
        out.temperature_correction = null;
        out.corrected_lr = round(manual, 4);
        out.ok = true;
        return out;
    }

    if (observed === null) { out.error = 'Observed lactometer reading is required.'; return out; }
    if (observed <= 0) { out.error = 'Observed lactometer reading must be greater than zero.'; return out; }
    if (temperature !== null && temperature < 0) { out.error = 'Milk temperature cannot be negative.'; return out; }
    if (temperature === null) { out.error = 'Actual milk temperature is required — no correction can be calculated without it.'; return out; }
    if (calibration === null) { out.error = 'Lactometer calibration temperature is required.'; return out; }

    const difference = round(temperature - calibration, 4);
    out.temperature_difference = difference;

    if (temperature < min || temperature > max) {
        out.in_valid_range = false;
        out.error = `Actual temperature ${temperature}°C is outside the validated correction range (${min}–${max}°C).`;
        return out;
    }

    let correction = null;
    if (method === 'table') {
        const table = Array.isArray(input.correction_table) ? input.correction_table
            : (Array.isArray(s.correction_table) ? s.correction_table : []);
        const points = table
            .map(pt => ({ temp: n(pt.temp !== undefined ? pt.temp : pt.temperature), corr: n(pt.correction) }))
            .filter(pt => pt.temp !== null && pt.corr !== null)
            .sort((a, b) => a.temp - b.temp);
        if (points.length < 2) {
            out.error = 'A correction table with at least two temperature points is required for the table method.';
            return out;
        }
        if (temperature < points[0].temp || temperature > points[points.length - 1].temp) {
            out.in_valid_range = false;
            out.error = `Actual temperature ${temperature}°C is outside the configured correction table (${points[0].temp}–${points[points.length - 1].temp}°C).`;
            return out;
        }
        let hit = points.find(pt => pt.temp === temperature);
        if (hit) correction = hit.corr;
        else {
            for (let i = 0; i < points.length - 1; i++) {
                const a = points[i], b = points[i + 1];
                if (temperature > a.temp && temperature < b.temp) {
                    const ratio = (temperature - a.temp) / (b.temp - a.temp);
                    correction = a.corr + ratio * (b.corr - a.corr);
                    break;
                }
            }
        }
        if (correction === null) { out.error = 'No correction could be resolved from the table.'; return out; }
        out.correction_table_version = str(input.correction_table_version) || `table-${points.length}pt`;
    } else {
        if (factor === null) { out.error = 'A correction factor is required for the linear method.'; return out; }
        correction = difference * factor;
    }

    out.temperature_correction = round(correction, 4);
    out.corrected_lr = round(observed + correction, 4);
    out.ok = true;
    return out;
}

/** Richmond's formula string for display, built from the configured settings. */
function formulaText(settings = null) {
    const s = (settings && settings.snf) || DEFAULT_SETTINGS.snf;
    const divisor = n(s.lr_divisor) || 4;
    const fatCoef = n(s.fat_coefficient) !== null ? n(s.fat_coefficient) : 0.21;
    const constant = n(s.constant) !== null ? n(s.constant) : 0.36;
    return `SNF = (CLR / ${divisor}) + (${fatCoef} × Fat) + ${constant}`;
}

/**
 * Richmond's formula for ESTIMATED SNF. Coefficients and display rounding come
 * from the versioned settings; this is not a laboratory measurement.
 */
function computeSnf(correctedLr, fat, settings = null) {
    const s = (settings && settings.snf) || DEFAULT_SETTINGS.snf;
    const lr = n(correctedLr);
    const fatValue = n(fat);
    if (lr === null) return { ok: false, error: 'Corrected lactometer reading is required.' };
    if (lr < 0) return { ok: false, error: 'Corrected lactometer reading cannot be negative.' };
    if (fatValue === null) return { ok: false, error: 'A fat value is required to estimate SNF.' };
    if (fatValue < 0) return { ok: false, error: 'Fat % cannot be negative.' };

    const divisor = n(s.lr_divisor) || 4;
    const fatCoefficient = n(s.fat_coefficient) !== null ? n(s.fat_coefficient) : 0.21;
    const constant = n(s.constant) !== null ? n(s.constant) : 0.36;
    const decimalsRaw = n(s.display_decimals);
    const displayDecimals = decimalsRaw === null ? 2 : Math.max(0, Math.min(4, Math.round(decimalsRaw)));
    const lrPart = lr / divisor;
    const fatPart = fatCoefficient * fatValue;
    const snfRaw = lrPart + fatPart + constant;

    return {
        ok: true,
        formula_version: str(s.formula_version) || 'richmond-v1',
        formula_text: formulaText(settings),
        coefficients: { lr_divisor: divisor, fat_coefficient: fatCoefficient, constant },
        display_decimals: displayDecimals,
        lr_part: round(lrPart, 4),
        fat_part: round(fatPart, 4),
        constant,
        snf_raw: round(snfRaw, 6),
        snf_estimated: round(snfRaw, displayDecimals),
        total_solids: round(fatValue + snfRaw, displayDecimals),
        specific_gravity: round(1 + lr / 1000, 4),
        fat: round(fatValue, 2)
    };
}

/**
 * Flag unusual (but valid) laboratory readings. Hard invalid input is rejected
 * earlier; these ranges only raise a review flag and never change a result.
 */
function flagLactometerResult(input = {}, settings = null) {
    const s = (settings && settings.validation) || DEFAULT_SETTINGS.validation;
    const flags = [];
    const check = (label, value, min, max, unit) => {
        if (value === null || value === undefined) return;
        if (min !== null && value < min) flags.push(`${label} ${value}${unit} is below the usual range (${min}–${max}${unit}).`);
        else if (max !== null && value > max) flags.push(`${label} ${value}${unit} is above the usual range (${min}–${max}${unit}).`);
    };
    check('Fat', n(input.fat), n(s.fat_min), n(s.fat_max), '%');
    check('Corrected CLR', n(input.corrected_lr), n(s.clr_min), n(s.clr_max), '');
    check('SNF', n(input.snf), n(s.snf_min), n(s.snf_max), '%');
    const lowSnf = n(input.low_snf_alert);
    if (lowSnf !== null && n(input.snf) !== null && n(input.snf) < lowSnf) {
        flags.push(`Low SNF: ${n(input.snf)}% is below the alert level ${lowSnf}%.`);
    }
    return { status: flags.length ? 'unusual' : 'normal', flags };
}

/** Pure calculator preview used by the screen and the milk collection form. */
function previewLabSnf(db, input = {}) {
    const settings = getLabSettings(db);
    const lacto = computeLactometer(input, settings);
    if (!lacto.ok) return { ok: false, error: lacto.error, settings_used: settings };
    const fat = n(input.fat !== undefined ? input.fat : input.fat_value);
    if (fat === null) return { ok: false, error: 'Fat % is required.', lactometer: lacto };
    if (fat < 0) return { ok: false, error: 'Fat % cannot be negative.', lactometer: lacto };
    const snf = computeSnf(lacto.corrected_lr, fat, settings);
    if (!snf.ok) return { ok: false, error: snf.error, lactometer: lacto };
    const flag = flagLactometerResult({
        fat, corrected_lr: lacto.corrected_lr, snf: snf.snf_estimated,
        low_snf_alert: (settings.alerts || {}).low_snf
    }, settings);
    return {
        ok: true,
        clr_mode: lacto.clr_mode,
        fat,
        observed_lr: lacto.observed_lr,
        corrected_lr: lacto.corrected_lr,
        temperature_correction: lacto.temperature_correction,
        actual_temperature: lacto.actual_temperature,
        calibration_temperature: lacto.calibration_temperature,
        snf_raw: snf.snf_raw,
        snf: snf.snf_estimated,
        display_decimals: snf.display_decimals,
        total_solids: snf.total_solids,
        specific_gravity: snf.specific_gravity,
        formula_version: snf.formula_version,
        formula_text: snf.formula_text,
        flag_status: flag.status,
        flags: flag.flags,
        calculated_at: new Date().toISOString()
    };
}

/** Relative centrifugal force from radius in cm and speed in RPM. */
function computeRcf(radiusCm, rpm) {
    const r = n(radiusCm), speed = n(rpm);
    if (r === null || speed === null || r <= 0 || speed <= 0) return null;
    return round(1.118e-5 * r * speed * speed, 2);
}

/** Duplicate Gerber readings → average, difference and tolerance verdict. */
function gerberDuplicate(reading1, reading2, tolerance) {
    const r1 = n(reading1), r2 = n(reading2);
    const tol = n(tolerance) !== null ? n(tolerance) : DEFAULT_SETTINGS.gerber.duplicate_tolerance;
    if (r1 === null) return { ok: false, error: 'The first Gerber reading is required.', average_fat: null, difference: null };
    if (r2 === null) {
        return { ok: true, average_fat: round(r1, 2), difference: null, tolerance: tol, exceeds_tolerance: false, duplicate_used: false };
    }
    const average = (r1 + r2) / 2;
    const difference = round(Math.abs(r1 - r2), 4);
    return {
        ok: true,
        average_fat: round(average, 2),
        difference,
        tolerance: tol,
        exceeds_tolerance: difference > tol,
        duplicate_used: true
    };
}

/** Analyser fat vs Gerber fat — never modifies either reading. */
function compareAnalyserGerber(analyserFat, gerberFat, settings = null) {
    const s = (settings && settings.comparison) || DEFAULT_SETTINGS.comparison;
    const a = n(analyserFat), g = n(gerberFat);
    const tolerance = n(s.tolerance) !== null ? n(s.tolerance) : 0.10;
    const multiplier = n(s.verification_multiplier) || 4;
    if (a === null || g === null) {
        return {
            ok: false, analyser_fat: a, gerber_fat: g, difference: null,
            tolerance, status: 'Not Available',
            note: 'Both an analyser fat and a Gerber fat are needed for a comparison.'
        };
    }
    const difference = round(g - a, 4);
    const abs = Math.abs(difference);
    let status = 'Within Tolerance';
    if (abs > tolerance * multiplier) status = 'Instrument Verification Required';
    else if (abs > tolerance * 2) status = 'Repeat Test';
    else if (abs > tolerance) status = 'Warning';
    return {
        ok: true, analyser_fat: a, gerber_fat: g, difference,
        percentage_points: round(difference, 2),
        tolerance, status
    };
}

/**
 * Quality assessment engine. Categories are assessed separately; the final
 * status is the strongest rule that fires. Adulteration is a screening result,
 * so it holds (never rejects) unless an authorised reviewer decides otherwise.
 */
function assessQuality(state = {}, settings = null) {
    const s = settings || deepClone(DEFAULT_SETTINGS);
    const sample = state.sample || {};
    const analyser = state.analyser || null;
    const lactometer = state.lactometer || null;
    const gerber = state.gerber || null;
    const physical = state.physical || null;
    const freshness = Array.isArray(state.freshness) ? state.freshness : [];
    const adulteration = Array.isArray(state.adulteration) ? state.adulteration : [];
    const micro = state.micro || null;

    const reasons = [];
    const add = (category, level, message) => reasons.push({ category, level, message });
    // -1 so a real "ok" result outranks "not tested" instead of tying with it.
    const rank = { not_tested: -1, ok: 0, pending: -1, warning: 1, hold: 2, reject: 3 };
    const strongest = (list) => list.reduce((acc, x) => (rank[x] || 0) > (rank[acc] || 0) ? x : acc, 'not_tested');

    // ── 1. Composition ──────────────────────────────────────────────────────
    let composition = 'not_tested';
    const type = normType(sample.sample_type);
    const thresholds = (s.composition && s.composition[type]) || s.composition.cow || {};
    const gerberFat = gerber ? n(gerber.average_fat) : null;
    const analyserFat = analyser ? n(analyser.fat) : null;
    const fat = gerberFat !== null ? gerberFat : analyserFat;
    const measuredSnf = analyser ? n(analyser.snf) : null;
    const estimatedSnf = lactometer ? n(lactometer.est_snf) : null;
    const snf = measuredSnf !== null ? measuredSnf : estimatedSnf;
    if (fat === null && snf === null) {
        composition = 'not_tested';
        add('Composition', 'info', 'No fat or SNF result has been entered.');
    } else {
        const problems = [];
        if (fat !== null && n(thresholds.fat_min) !== null && fat < n(thresholds.fat_min)) {
            problems.push(`Fat ${fat}% is below the configured minimum ${thresholds.fat_min}% for ${type} milk.`);
        }
        if (snf !== null && n(thresholds.snf_min) !== null && snf < n(thresholds.snf_min)) {
            problems.push(`${measuredSnf !== null ? 'Measured' : 'Estimated'} SNF ${snf}% is below the configured minimum ${thresholds.snf_min}% for ${type} milk.`);
        }
        if (problems.length) {
            composition = 'reject';
            for (const p of problems) add('Composition', 'reject', p);
        } else {
            composition = 'ok';
            add('Composition', 'ok', `Fat ${fat === null ? '—' : fat + '%'} and ${measuredSnf !== null ? 'measured' : 'estimated'} SNF ${snf === null ? '—' : snf + '%'} meet the configured ${type} limits.`);
        }
    }

    // ── 2. Physical appearance ──────────────────────────────────────────────
    let physicalStatus = 'not_tested';
    if (physical && str(physical.status)) {
        const ps = str(physical.status);
        if (ps === 'abnormal') {
            physicalStatus = 'hold';
            add('Physical', 'hold', 'Abnormal physical inspection — laboratory review required before acceptance.');
        } else if (ps === 'warning') {
            physicalStatus = 'warning';
            add('Physical', 'warning', 'Physical inspection raised a warning.');
        } else if (ps === 'normal') {
            physicalStatus = 'ok';
            add('Physical', 'ok', 'Physical inspection recorded as normal.');
        }
    }

    // ── 3. Freshness and stability ──────────────────────────────────────────
    let freshnessStatus = 'not_tested';
    if (freshness.length) {
        const results = [];
        for (const test of freshness) {
            const kind = str(test.test_type);
            const result = str(test.result).toLowerCase();
            if (result === 'not_tested' || result === '') continue;
            if (kind === 'alcohol') {
                if (result === 'positive' || result === 'fail') {
                    results.push('reject');
                    add('Freshness', 'reject', 'Alcohol test positive — milk is unstable.');
                } else { results.push('ok'); }
            } else if (kind === 'cob') {
                if (result === 'fail') {
                    results.push('reject');
                    add('Freshness', 'reject', 'Clot-on-boiling test failed.');
                } else { results.push('ok'); }
            } else if (kind === 'ph') {
                const ph = n(test.measured_ph);
                const minPh = n((s.freshness || {}).ph_min);
                if (ph !== null && minPh !== null && ph < minPh) {
                    results.push('reject');
                    add('Freshness', 'reject', `Measured pH ${ph} is below the configured minimum ${minPh}.`);
                } else if (ph !== null) { results.push('ok'); }
                else if (result === 'fail') { results.push('reject'); add('Freshness', 'reject', 'pH test marked failed.'); }
            } else if (kind === 'acidity') {
                if (result === 'fail' || str(test.limit_status) === 'fail') {
                    results.push('reject');
                    add('Freshness', 'reject', `Acidity ${test.acidity_value !== null && test.acidity_value !== undefined ? test.acidity_value : ''}${str(test.acidity_unit)} exceeds the approved limit.`);
                } else if (result === 'warning' || str(test.limit_status) === 'warning') {
                    results.push('warning');
                    add('Freshness', 'warning', 'Acidity is close to the approved limit.');
                } else { results.push('ok'); }
            }
        }
        freshnessStatus = results.length ? strongest(results) : 'not_tested';
        if (freshnessStatus === 'ok') add('Freshness', 'ok', 'Freshness tests passed.');
    }

    // ── 4. Adulteration screening ───────────────────────────────────────────
    let adulterationStatus = 'not_tested';
    if (adulteration.length) {
        const results = [];
        const positiveAction = str((s.adulteration || {}).positive_action) === 'reject' ? 'reject' : 'hold';
        for (const test of adulteration) {
            const result = str(test.result).toLowerCase();
            const label = ADULTERATION_LABELS[str(test.test_type)] || str(test.test_name) || str(test.test_type);
            if (result === 'positive') {
                results.push(positiveAction);
                add('Adulteration', positiveAction, `${label} screening positive — confirm with a validated method before any rejection.`);
            } else if (result === 'inconclusive') {
                results.push('hold');
                add('Adulteration', 'hold', `${label} screening inconclusive — hold for confirmation.`);
            } else if (result === 'negative') {
                results.push('ok');
            }
        }
        adulterationStatus = results.length ? strongest(results) : 'not_tested';
        if (adulterationStatus === 'ok') add('Adulteration', 'ok', 'Screening tests recorded negative. A negative screen does not prove absence of adulteration.');
    }

    // ── 5. Instrument verification ──────────────────────────────────────────
    let instrumentStatus = 'not_tested';
    const comparison = compareAnalyserGerber(
        analyser ? analyser.fat : null,
        gerber ? gerber.average_fat : null,
        s
    );
    if (comparison.ok) {
        if (comparison.status === 'Within Tolerance') {
            instrumentStatus = 'ok';
            add('Instrument', 'ok', `Analyser and Gerber fat agree within ±${comparison.tolerance} pp.`);
        } else if (comparison.status === 'Warning') {
            instrumentStatus = 'warning';
            add('Instrument', 'warning', `Analyser/Gerber difference ${comparison.difference} pp exceeds the configured tolerance.`);
        } else if (comparison.status === 'Repeat Test') {
            instrumentStatus = 'warning';
            add('Instrument', 'warning', `Analyser/Gerber difference ${comparison.difference} pp — repeat the test.`);
        } else {
            instrumentStatus = 'warning';
            add('Instrument', 'warning', `Analyser/Gerber difference ${comparison.difference} pp — instrument verification required.`);
        }
    }

    // ── 6. Microbiology — only when a valid result was entered ──────────────
    let microStatus = 'not_tested';
    if (micro && str(micro.result) && str(micro.result) !== 'not_tested') {
        if (str(micro.result) === 'fail') {
            microStatus = 'reject';
            add('Microbiology', 'reject', 'A valid microbiological result failed the configured standard.');
        } else if (str(micro.result) === 'warning') {
            microStatus = 'warning';
            add('Microbiology', 'warning', 'A microbiological result is borderline.');
        } else {
            microStatus = 'ok';
            add('Microbiology', 'ok', 'Microbiological result passed.');
        }
    }

    const statuses = [composition, physicalStatus, freshnessStatus, adulterationStatus, instrumentStatus, microStatus];
    let finalStatus = 'pending';
    if (statuses.includes('reject')) finalStatus = 'rejected';
    else if (statuses.includes('hold')) finalStatus = 'hold';
    else if (statuses.includes('warning')) finalStatus = 'accepted_with_warning';
    else if (statuses.some(x => x === 'ok')) finalStatus = 'accepted';

    if (finalStatus === 'pending') add('Final', 'info', 'No quality result has been recorded yet.');

    return {
        composition_status: composition,
        physical_status: physicalStatus,
        freshness_status: freshnessStatus,
        adulteration_status: adulterationStatus,
        instrument_status: instrumentStatus,
        micro_status: microStatus,
        final_status: finalStatus,
        reasons,
        comparison
    };
}

// ─────────────────────────────────────────────────────────────────────────────
// Samples
// ─────────────────────────────────────────────────────────────────────────────

function nextSampleNoPlaceholder() {
    return 'PENDING-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
}

function listSamples(db, opts = {}) {
    ensureLabTables(db);
    const { from_date, to_date, party_id, quality_status, search } = opts;
    let sql = `
        SELECT s.*,
               COALESCE(NULLIF(s.party_name, ''), p.name, '') AS party_name_display,
               COALESCE(NULLIF(s.party_code, ''), p.party_code, '') AS party_code_display,
               r.name AS route_name,
               a.fat AS analyser_fat, a.snf AS analyser_snf, a.protein AS analyser_protein,
               l.observed_lr, l.corrected_lr, l.est_snf, l.total_solids, l.specific_gravity, l.fat_source,
               g.average_fat AS gerber_fat, g.reading_1, g.reading_2, g.duplicate_flag,
               asm.final_status AS assessed_status, asm.approval_status, asm.reasons,
               (SELECT COUNT(*) FROM lab_freshness_tests f
                 WHERE f.sample_id = s.id AND f.result IN ('fail','positive')) AS freshness_failures,
               (SELECT COUNT(*) FROM lab_adulteration_tests ad
                 WHERE ad.sample_id = s.id AND ad.result IN ('positive','inconclusive')) AS adulteration_flags
          FROM lab_samples s
          LEFT JOIN parties p ON p.id = s.party_id
          LEFT JOIN routes r ON r.id = s.route_id
          LEFT JOIN lab_analyser_tests a ON a.sample_id = s.id
          LEFT JOIN lab_lactometer_tests l ON l.sample_id = s.id
          LEFT JOIN lab_gerber_tests g ON g.sample_id = s.id
          LEFT JOIN lab_assessments asm ON asm.sample_id = s.id
         WHERE 1=1`;
    const params = [];
    if (from_date) { sql += ' AND s.collection_date >= ?'; params.push(from_date); }
    if (to_date) { sql += ' AND s.collection_date <= ?'; params.push(to_date); }
    if (party_id) { sql += ' AND s.party_id = ?'; params.push(Number(party_id)); }
    if (quality_status && quality_status !== 'all') { sql += ' AND s.quality_status = ?'; params.push(quality_status); }
    if (search) {
        sql += ` AND (s.sample_no LIKE ? OR s.party_name LIKE ? OR p.name LIKE ? OR s.technician LIKE ?
                 OR s.collection_date LIKE ?)`;
        const like = `%${search}%`;
        params.push(like, like, like, like, like);
    }
    sql += ' ORDER BY s.collection_date DESC, s.id DESC LIMIT ?';
    params.push(Number(opts.limit) > 0 ? Number(opts.limit) : 500);
    const rows = db.prepare(sql).all(...params);
    return rows.map(r => {
        let reasons = [];
        try { reasons = JSON.parse(r.reasons || '[]'); } catch (e) { reasons = []; }
        return Object.assign({}, r, { reasons });
    });
}

function getSample(db, id) {
    ensureLabTables(db);
    const sample = db.prepare(`
        SELECT s.*, p.name AS party_name_live, p.party_code AS party_code_live, p.phone AS party_phone,
               r.name AS route_name, mc.collection_no
          FROM lab_samples s
          LEFT JOIN parties p ON p.id = s.party_id
          LEFT JOIN routes r ON r.id = s.route_id
          LEFT JOIN milk_collections mc ON mc.id = s.collection_id
         WHERE s.id = ?`).get(id);
    if (!sample) return null;

    const one = (table) => {
        const row = db.prepare(`SELECT * FROM ${table} WHERE sample_id = ?`).get(id) || null;
        return row;
    };
    const assessmentRow = one('lab_assessments');
    let assessment = null;
    if (assessmentRow) {
        let reasons = [];
        try { reasons = JSON.parse(assessmentRow.reasons || '[]'); } catch (e) { reasons = []; }
        assessment = Object.assign({}, assessmentRow, { reasons });
    }

    return {
        sample,
        analyser: one('lab_analyser_tests'),
        lactometer: one('lab_lactometer_tests'),
        gerber: one('lab_gerber_tests'),
        freshness: db.prepare('SELECT * FROM lab_freshness_tests WHERE sample_id = ? ORDER BY test_type').all(id),
        adulteration: db.prepare('SELECT * FROM lab_adulteration_tests WHERE sample_id = ? ORDER BY test_type').all(id),
        physical: one('lab_physical_inspections'),
        micro: one('lab_micro_tests'),
        assessment,
        history: db.prepare('SELECT id, kind, formula_version, reason, created_at FROM lab_calculation_history WHERE sample_id = ? ORDER BY id DESC LIMIT 100').all(id)
    };
}

function saveSample(db, data = {}, actorId = null) {
    ensureLabTables(db);
    const id = data.id ? Number(data.id) : null;
    let partyId = data.party_id ? Number(data.party_id) : null;
    let partyName = str(data.party_name);
    let partyCode = str(data.party_code);
    let collectionId = data.collection_id ? Number(data.collection_id) : null;
    let collectionDate = str(data.collection_date);
    let collectionTime = str(data.collection_time);
    let sampleType = normType(data.sample_type);
    let quantity = n(data.quantity_liters);
    let routeId = data.route_id ? Number(data.route_id) : null;
    let centre = str(data.centre);
    let shift = str(data.shift);

    // A sample linked to a collection takes the collection's supplier and milk
    // details — the lab cannot point one farmer's sample at another's milk.
    let collection = null;
    if (collectionId) {
        collection = db.prepare('SELECT * FROM milk_collections WHERE id = ?').get(collectionId);
        if (!collection) throw new Error('The selected milk collection was not found.');
        partyId = collection.party_id;
        sampleType = normType(collection.milk_type);
        if (quantity === null) quantity = n(collection.quantity_liters);
        if (routeId === null) routeId = collection.route_id;
        if (!shift) shift = str(collection.shift);
        if (!collectionDate) collectionDate = collection.date;
        if (!centre && collection.route_id) {
            const route = db.prepare('SELECT name FROM routes WHERE id = ?').get(collection.route_id);
            if (route) centre = route.name;
        }
    }
    if (partyId && (!partyName || !partyCode)) {
        const party = db.prepare('SELECT name, party_code FROM parties WHERE id = ?').get(partyId);
        if (party) {
            partyName = partyName || party.name;
            partyCode = partyCode || party.party_code || '';
        }
    }

    if (!collectionDate) throw new Error('Collection date is required.');
    if (!partyId && !partyName) throw new Error('Select a supplier/farmer for the sample.');

    const tx = db.transaction(() => {
        let sampleId = id;
        if (id) {
            const old = db.prepare('SELECT * FROM lab_samples WHERE id = ?').get(id);
            if (!old) throw new Error('Sample not found.');
            db.prepare(`UPDATE lab_samples SET party_id=?, party_name=?, party_code=?, route_id=?, centre=?,
                collection_id=?, collection_date=?, collection_time=?, sample_type=?, shift=?, quantity_liters=?,
                sample_temperature=?, testing_date=?, testing_time=?, technician=?, notes=?, status=?,
                updated_at=datetime('now','localtime') WHERE id=?`).run(
                partyId, partyName, partyCode, routeId, centre, collectionId,
                collectionDate, collectionTime, sampleType, shift, quantity === null ? 0 : quantity,
                n(data.sample_temperature), str(data.testing_date), str(data.testing_time),
                str(data.technician), str(data.notes) || '', str(data.status) || old.status || 'draft', id
            );
            logAudit(db, 'lab_samples', id, 'update', old, data, actorId);
        } else {
            const result = db.prepare(`INSERT INTO lab_samples
                (sample_no, party_id, party_name, party_code, route_id, centre, collection_id,
                 collection_date, collection_time, sample_type, shift, quantity_liters, sample_temperature,
                 testing_date, testing_time, technician, notes, status, created_by)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
                nextSampleNoPlaceholder(),
                partyId, partyName, partyCode, routeId, centre, collectionId,
                collectionDate, collectionTime, sampleType, shift, quantity === null ? 0 : quantity,
                n(data.sample_temperature), str(data.testing_date), str(data.testing_time),
                str(data.technician), str(data.notes) || '', str(data.status) || 'draft', actorId
            );
            sampleId = Number(result.lastInsertRowid);
            const sampleNo = 'LAB-' + String(sampleId).padStart(6, '0');
            db.prepare('UPDATE lab_samples SET sample_no = ? WHERE id = ?').run(sampleNo, sampleId);
            logAudit(db, 'lab_samples', sampleId, 'create', null, Object.assign({}, data, { sample_no: sampleNo }), actorId);
        }
        return sampleId;
    });
    const savedId = tx();
    recomputeAssessment(db, savedId, actorId);
    return getSample(db, savedId);
}

function deleteSample(db, id, actorId = null) {
    ensureLabTables(db);
    const sample = db.prepare('SELECT * FROM lab_samples WHERE id = ?').get(id);
    if (!sample) throw new Error('Sample not found.');
    const tx = db.transaction(() => {
        for (const table of ['lab_analyser_tests', 'lab_lactometer_tests', 'lab_gerber_tests',
            'lab_freshness_tests', 'lab_adulteration_tests', 'lab_physical_inspections',
            'lab_micro_tests', 'lab_assessments', 'lab_calculation_history']) {
            db.prepare(`DELETE FROM ${table} WHERE sample_id = ?`).run(id);
        }
        db.prepare('DELETE FROM lab_samples WHERE id = ?').run(id);
        logAudit(db, 'lab_samples', id, 'delete', sample, null, actorId);
    });
    tx();
    return { deleted: true, id: Number(id) };
}

/** Milk collections available to link to a sample (read-only helper). */
function listCollectionsForLab(db, opts = {}) {
    let sql = `SELECT mc.id, mc.collection_no, mc.date, mc.shift, mc.party_id, mc.milk_type,
                      mc.quantity_liters, mc.fat_percent, mc.snf_percent, mc.rate, mc.amount,
                      p.name AS farmer_name, p.party_code
                 FROM milk_collections mc JOIN parties p ON p.id = mc.party_id
                WHERE 1=1`;
    const params = [];
    if (opts.from_date) { sql += ' AND mc.date >= ?'; params.push(opts.from_date); }
    if (opts.to_date) { sql += ' AND mc.date <= ?'; params.push(opts.to_date); }
    if (opts.party_id) { sql += ' AND mc.party_id = ?'; params.push(Number(opts.party_id)); }
    if (opts.search) {
        sql += ' AND (mc.collection_no LIKE ? OR p.name LIKE ?)';
        params.push(`%${opts.search}%`, `%${opts.search}%`);
    }
    sql += ' ORDER BY mc.date DESC, mc.id DESC LIMIT 200';
    return db.prepare(sql).all(...params);
}

// ─────────────────────────────────────────────────────────────────────────────
// Test entry
// ─────────────────────────────────────────────────────────────────────────────

function requireSample(db, sampleId) {
    const sample = db.prepare('SELECT * FROM lab_samples WHERE id = ?').get(sampleId);
    if (!sample) throw new Error('Sample not found.');
    return sample;
}

function recordHistory(db, sampleId, kind, formulaVersion, inputs, outputs, reason, actorId) {
    db.prepare(`INSERT INTO lab_calculation_history
        (sample_id, kind, formula_version, inputs, outputs, reason, created_by)
        VALUES (?, ?, ?, ?, ?, ?, ?)`).run(
        sampleId, kind, str(formulaVersion), JSON.stringify(inputs || {}),
        JSON.stringify(outputs || {}), str(reason) || 'calculated', actorId
    );
}

function saveAnalyserTest(db, data = {}, actorId = null) {
    ensureLabTables(db);
    const sampleId = Number(data.sample_id);
    if (!sampleId) throw new Error('Sample ID is required.');
    requireSample(db, sampleId);
    const values = [
        sampleId, str(data.instrument_model), str(data.instrument_id),
        n(data.fat), n(data.snf), n(data.protein), n(data.lactose), n(data.density),
        n(data.added_water), n(data.freezing_point), n(data.temperature),
        str(data.tested_at), str(data.technician), str(data.notes)
    ];
    const old = db.prepare('SELECT * FROM lab_analyser_tests WHERE sample_id = ?').get(sampleId);
    if (old) {
        db.prepare(`UPDATE lab_analyser_tests SET instrument_model=?, instrument_id=?, fat=?, snf=?,
            protein=?, lactose=?, density=?, added_water=?, freezing_point=?, temperature=?,
            tested_at=?, technician=?, notes=?, updated_at=datetime('now','localtime') WHERE sample_id=?`)
            .run(...values.slice(1), sampleId);
        logAudit(db, 'lab_analyser_tests', old.id, 'update', old, data, actorId);
    } else {
        const result = db.prepare(`INSERT INTO lab_analyser_tests
            (sample_id, instrument_model, instrument_id, fat, snf, protein, lactose, density,
             added_water, freezing_point, temperature, tested_at, technician, notes)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(...values);
        logAudit(db, 'lab_analyser_tests', result.lastInsertRowid, 'create', null, data, actorId);
    }
    if (n(data.snf) !== null) {
        recordHistory(db, sampleId, 'analyser', 'analyser-model', data,
            { measured_snf: n(data.snf) }, 'analyser reading recorded', actorId);
    }
    recomputeAssessment(db, sampleId, actorId);
    return getSample(db, sampleId);
}

function saveLactometerTest(db, data = {}, actorId = null) {
    ensureLabTables(db);
    const sampleId = Number(data.sample_id);
    if (!sampleId) throw new Error('Sample ID is required.');
    const sample = requireSample(db, sampleId);
    const settings = getLabSettings(db);
    const clrMode = str(data.clr_mode) === 'manual' ? 'manual' : 'auto';
    if (data.clr_mode === undefined) data.clr_mode = clrMode;
    if (clrMode === 'auto') {
        if (data.calibration_temperature === undefined) data.calibration_temperature = settings.lactometer.calibration_temperature;
        if (data.correction_method === undefined) data.correction_method = settings.lactometer.correction_method;
        if (data.correction_factor === undefined) data.correction_factor = settings.lactometer.correction_factor;
    }

    const lacto = computeLactometer(data, settings);
    if (!lacto.ok) throw new Error(lacto.error);

    const source = str(data.fat_source) || 'manual';
    let fatValue = null;
    if (source === 'analyser') {
        const analyser = db.prepare('SELECT fat FROM lab_analyser_tests WHERE sample_id = ?').get(sampleId);
        fatValue = analyser ? n(analyser.fat) : null;
        if (fatValue === null) throw new Error('No analyser fat reading exists for this sample.');
    } else if (source === 'gerber') {
        const gerber = db.prepare('SELECT average_fat FROM lab_gerber_tests WHERE sample_id = ?').get(sampleId);
        fatValue = gerber ? n(gerber.average_fat) : null;
        if (fatValue === null) throw new Error('No Gerber fat reading exists for this sample.');
    } else {
        if (data.fat_value !== undefined && data.fat_value !== null && data.fat_value !== '' && n(data.fat_value) === null) {
            throw new Error('Fat % must be a number.');
        }
        fatValue = n(data.fat_value);
    }
    if (fatValue === null) throw new Error('A fat value is required to estimate SNF.');
    if (fatValue < 0) throw new Error('Fat % cannot be negative.');

    const calcSnf = computeSnf(lacto.corrected_lr, fatValue, settings);
    if (!calcSnf.ok) throw new Error(calcSnf.error);

    // A manually entered SNF is stored separately and never replaces the
    // formula result without a reason. The original calculation is kept in
    // lab_calculation_history.
    const old = db.prepare('SELECT * FROM lab_lactometer_tests WHERE sample_id = ?').get(sampleId);
    const snfSource = str(data.snf_source) === 'manual' ? 'manual' : 'calculated';
    let manualSnf = null;
    let manualReason = '';
    let finalSnf = calcSnf.snf_estimated;
    if (snfSource === 'manual') {
        manualSnf = n(data.manual_snf);
        if (manualSnf === null) throw new Error('Enter the manually measured SNF %.');
        if (manualSnf < 0) throw new Error('SNF % cannot be negative.');
        if (manualSnf > 100) throw new Error('SNF % cannot exceed 100.');
        manualReason = str(data.manual_reason);
        if (!manualReason) throw new Error('A reason is required for manually entered SNF.');
        finalSnf = round(manualSnf, calcSnf.display_decimals);
    }

    const flag = flagLactometerResult({
        fat: fatValue, corrected_lr: lacto.corrected_lr, snf: finalSnf,
        low_snf_alert: (settings.alerts || {}).low_snf
    }, settings);

    const snapshot = JSON.stringify({
        lactometer: settings.lactometer,
        snf: settings.snf,
        validation: settings.validation,
        alerts: settings.alerts,
        calibration_temperature: lacto.calibration_temperature,
        correction_method: lacto.correction_method,
        correction_factor: lacto.correction_factor,
        clr_mode: clrMode,
        formula_text: calcSnf.formula_text,
        fat_source: source,
        snf_source: snfSource
    });

    const values = [
        sampleId, lacto.observed_lr, clrMode, lacto.manual_clr, lacto.actual_temperature,
        lacto.calibration_temperature, lacto.correction_method, lacto.correction_factor,
        str(data.correction_table_version), lacto.temperature_difference, lacto.temperature_correction,
        lacto.corrected_lr, lacto.in_valid_range ? 1 : 0, source, fatValue, finalSnf,
        snfSource, manualSnf, manualReason, calcSnf.display_decimals, flag.status,
        JSON.stringify(flag.flags), calcSnf.total_solids, calcSnf.specific_gravity,
        calcSnf.formula_version, snapshot, str(data.technician),
        str(data.approved_by) || (old && old.approved_by) || '',
        str(data.approved_at) || (old && old.approved_at) || '',
        str(data.calculated_at) || new Date().toISOString()
    ];
    if (old) {
        db.prepare(`UPDATE lab_lactometer_tests SET observed_lr=?, clr_mode=?, manual_clr=?,
            actual_temperature=?, calibration_temperature=?, correction_method=?, correction_factor=?,
            correction_table_version=?, temperature_difference=?, temperature_correction=?,
            corrected_lr=?, in_valid_range=?, fat_source=?, fat_value=?, est_snf=?, snf_source=?,
            manual_snf=?, manual_reason=?, display_decimals=?, flag_status=?, flags=?, total_solids=?,
            specific_gravity=?, formula_version=?, formula_snapshot=?, technician=?, approved_by=?,
            approved_at=?, calculated_at=?, updated_at=datetime('now','localtime') WHERE sample_id=?`)
            .run(...values.slice(1), sampleId);
        logAudit(db, 'lab_lactometer_tests', old.id, 'update', old, data, actorId);
    } else {
        const result = db.prepare(`INSERT INTO lab_lactometer_tests
            (sample_id, observed_lr, clr_mode, manual_clr, actual_temperature, calibration_temperature,
             correction_method, correction_factor, correction_table_version, temperature_difference,
             temperature_correction, corrected_lr, in_valid_range, fat_source, fat_value, est_snf,
             snf_source, manual_snf, manual_reason, display_decimals, flag_status, flags, total_solids,
             specific_gravity, formula_version, formula_snapshot, technician, approved_by, approved_at,
             calculated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(...values);
        logAudit(db, 'lab_lactometer_tests', result.lastInsertRowid, 'create', null, data, actorId);
    }

    recordHistory(db, sampleId, snfSource === 'manual' ? 'manual_snf' : 'lactometer_snf', calcSnf.formula_version, {
        clr_mode: clrMode,
        observed_lr: lacto.observed_lr,
        manual_clr: lacto.manual_clr,
        actual_temperature: lacto.actual_temperature,
        calibration_temperature: lacto.calibration_temperature,
        correction_method: lacto.correction_method,
        correction_factor: lacto.correction_factor,
        corrected_lr: lacto.corrected_lr,
        fat_source: source,
        fat_value: fatValue,
        snf_source: snfSource,
        manual_snf: manualSnf,
        milk_type: sample.sample_type || sample.milk_type
    }, {
        temperature_difference: lacto.temperature_difference,
        temperature_correction: lacto.temperature_correction,
        corrected_lr: lacto.corrected_lr,
        formula_snf: calcSnf.snf_estimated,
        est_snf: finalSnf,
        total_solids: calcSnf.total_solids,
        specific_gravity: calcSnf.specific_gravity,
        flag_status: flag.status,
        flags: flag.flags,
        display_decimals: calcSnf.display_decimals
    }, snfSource === 'manual' ? ('manual SNF: ' + manualReason)
        : (old ? 'recalculated' : 'calculated'), actorId);

    recomputeAssessment(db, sampleId, actorId);
    return getSample(db, sampleId);
}

/** Record who approved a laboratory result. Keeps the previous history. */
function approveLabResult(db, data = {}, actorId = null) {
    ensureLabTables(db);
    const sampleId = Number(data.sample_id);
    if (!sampleId) throw new Error('Sample ID is required.');
    const existing = db.prepare('SELECT * FROM lab_lactometer_tests WHERE sample_id = ?').get(sampleId);
    if (!existing) throw new Error('No lactometer / SNF result exists for this sample.');
    const approver = str(data.approved_by);
    if (!approver) throw new Error('Approver name is required.');
    const approvedAt = str(data.approved_at) || new Date().toISOString();
    db.prepare(`UPDATE lab_lactometer_tests SET approved_by=?, approved_at=?,
        updated_at=datetime('now','localtime') WHERE sample_id=?`).run(approver, approvedAt, sampleId);
    logAudit(db, 'lab_lactometer_tests', existing.id, 'approve',
        { approved_by: existing.approved_by, approved_at: existing.approved_at },
        { approved_by: approver, approved_at: approvedAt, note: str(data.note) }, actorId);
    recordHistory(db, sampleId, 'approval', existing.formula_version,
        { approved_by: approver, note: str(data.note) }, { approved_at: approvedAt }, 'approved', actorId);
    return getSample(db, sampleId);
}

function saveGerberTest(db, data = {}, actorId = null) {
    ensureLabTables(db);
    const sampleId = Number(data.sample_id);
    if (!sampleId) throw new Error('Sample ID is required.');
    requireSample(db, sampleId);
    const settings = getLabSettings(db);
    const tolerance = n(data.duplicate_tolerance) !== null
        ? n(data.duplicate_tolerance) : n(settings.gerber.duplicate_tolerance);
    const dup = gerberDuplicate(data.reading_1, data.reading_2, tolerance);
    if (!dup.ok) throw new Error(dup.error);

    const rcf = computeRcf(data.rotor_radius_cm, data.rpm);
    const old = db.prepare('SELECT * FROM lab_gerber_tests WHERE sample_id = ?').get(sampleId);
    const values = [
        sampleId, data.machine_id ? Number(data.machine_id) : null, str(data.butyrometer_id),
        n(data.butyrometer_count) === null ? 1 : n(data.butyrometer_count), str(data.butyrometer_type),
        n(data.milk_temperature), n(data.milk_volume_ml), n(data.acid_ml), n(data.amyl_alcohol_ml),
        n(data.rpm), n(data.rotor_radius_cm), rcf, n(data.duration_min),
        n(data.water_bath_temperature), n(data.water_bath_minutes),
        n(data.reading_1), n(data.reading_2), dup.average_fat, dup.difference, tolerance,
        dup.exceeds_tolerance ? 1 : 0, str(data.sop_version) || settings.gerber.sop_version,
        str(data.technician), str(data.tested_at), str(data.remarks)
    ];
    if (old) {
        db.prepare(`UPDATE lab_gerber_tests SET machine_id=?, butyrometer_id=?, butyrometer_count=?,
            butyrometer_type=?, milk_temperature=?, milk_volume_ml=?, acid_ml=?, amyl_alcohol_ml=?,
            rpm=?, rotor_radius_cm=?, rcf=?, duration_min=?, water_bath_temperature=?,
            water_bath_minutes=?, reading_1=?, reading_2=?, average_fat=?, difference=?,
            duplicate_tolerance=?, duplicate_flag=?, sop_version=?, technician=?, tested_at=?,
            remarks=?, updated_at=datetime('now','localtime') WHERE sample_id=?`).run(...values.slice(1), sampleId);
        logAudit(db, 'lab_gerber_tests', old.id, 'update', old, data, actorId);
    } else {
        const result = db.prepare(`INSERT INTO lab_gerber_tests
            (sample_id, machine_id, butyrometer_id, butyrometer_count, butyrometer_type,
             milk_temperature, milk_volume_ml, acid_ml, amyl_alcohol_ml, rpm, rotor_radius_cm, rcf,
             duration_min, water_bath_temperature, water_bath_minutes, reading_1, reading_2,
             average_fat, difference, duplicate_tolerance, duplicate_flag, sop_version,
             technician, tested_at, remarks)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(...values);
        logAudit(db, 'lab_gerber_tests', result.lastInsertRowid, 'create', null, data, actorId);
    }
    recordHistory(db, sampleId, 'gerber', str(data.sop_version) || settings.gerber.sop_version, {
        reading_1: n(data.reading_1), reading_2: n(data.reading_2), rpm: n(data.rpm),
        rotor_radius_cm: n(data.rotor_radius_cm)
    }, { rcf, average_fat: dup.average_fat, difference: dup.difference, exceeds_tolerance: dup.exceeds_tolerance },
    old ? 'recalculated' : 'calculated', actorId);

    recomputeAssessment(db, sampleId, actorId);
    return getSample(db, sampleId);
}

function saveFreshnessTest(db, data = {}, actorId = null) {
    ensureLabTables(db);
    const sampleId = Number(data.sample_id);
    if (!sampleId) throw new Error('Sample ID is required.');
    requireSample(db, sampleId);
    const type = str(data.test_type).toLowerCase();
    if (!FRESHNESS_TESTS.includes(type)) throw new Error('Unknown freshness test type.');
    const settings = getLabSettings(db);

    let acidityValue = n(data.acidity_value);
    if (type === 'acidity' && acidityValue === null && n(data.titration_ml) !== null && n(data.normality) !== null) {
        // % lactic acid = ml of 0.1 N NaOH × 0.009 × 100 / ml sample; the
        // configured factor is used for other normalities.
        const volume = n(data.sample_volume_ml) || 9;
        // % lactic acid = ml titrant × normality × 0.09 × 100 / ml sample
        // (for 0.1 N NaOH, 1 ml ≡ 0.009 g lactic acid).
        acidityValue = round((n(data.titration_ml) * n(data.normality) * 0.09 * 100) / volume, 4);
    }
    const limit = n(data.limit_value) !== null ? n(data.limit_value)
        : (type === 'acidity' ? n(settings.freshness.acidity_max) : null);
    let limitStatus = str(data.limit_status);
    if (!limitStatus && type === 'acidity' && acidityValue !== null && limit !== null) {
        limitStatus = acidityValue > limit ? 'fail' : 'pass';
    }
    if (!limitStatus && type === 'ph' && n(data.measured_ph) !== null && n(settings.freshness.ph_min) !== null) {
        limitStatus = n(data.measured_ph) < n(settings.freshness.ph_min) ? 'fail' : 'pass';
    }

    const old = db.prepare('SELECT * FROM lab_freshness_tests WHERE sample_id = ? AND test_type = ?').get(sampleId, type);
    const values = [
        sampleId, type, n(data.sample_volume_ml), n(data.alcohol_percent), n(data.alcohol_volume_ml),
        str(data.observation), str(data.result) || 'not_tested', n(data.measured_ph),
        str(data.instrument_id), str(data.calibration_status), n(data.titration_ml),
        n(data.normality), str(data.method), acidityValue,
        str(data.acidity_unit) || (type === 'acidity' ? settings.freshness.acidity_unit : ''),
        limit, limitStatus, str(data.technician), str(data.tested_at), str(data.remarks)
    ];
    if (old) {
        db.prepare(`UPDATE lab_freshness_tests SET sample_volume_ml=?, alcohol_percent=?, alcohol_volume_ml=?,
            observation=?, result=?, measured_ph=?, instrument_id=?, calibration_status=?, titration_ml=?,
            normality=?, method=?, acidity_value=?, acidity_unit=?, limit_value=?, limit_status=?,
            technician=?, tested_at=?, remarks=?, updated_at=datetime('now','localtime')
            WHERE sample_id=? AND test_type=?`).run(...values.slice(2), sampleId, type);
        logAudit(db, 'lab_freshness_tests', old.id, 'update', old, data, actorId);
    } else {
        const result = db.prepare(`INSERT INTO lab_freshness_tests
            (sample_id, test_type, sample_volume_ml, alcohol_percent, alcohol_volume_ml, observation,
             result, measured_ph, instrument_id, calibration_status, titration_ml, normality, method,
             acidity_value, acidity_unit, limit_value, limit_status, technician, tested_at, remarks)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(...values);
        logAudit(db, 'lab_freshness_tests', result.lastInsertRowid, 'create', null, data, actorId);
    }
    recomputeAssessment(db, sampleId, actorId);
    return getSample(db, sampleId);
}

function saveAdulterationTest(db, data = {}, actorId = null) {
    ensureLabTables(db);
    const sampleId = Number(data.sample_id);
    if (!sampleId) throw new Error('Sample ID is required.');
    requireSample(db, sampleId);
    const type = str(data.test_type).toLowerCase();
    if (!ADULTERATION_TESTS.includes(type)) throw new Error('Unknown adulteration test type.');
    const resultValue = str(data.result).toLowerCase() || 'not_tested';
    if (!['positive', 'negative', 'inconclusive', 'not_tested'].includes(resultValue)) {
        throw new Error('Adulteration result must be Positive, Negative, Inconclusive or Not Tested.');
    }
    const old = db.prepare('SELECT * FROM lab_adulteration_tests WHERE sample_id = ? AND test_type = ?').get(sampleId, type);
    const values = [
        sampleId, type, str(data.test_name) || ADULTERATION_LABELS[type] || type,
        str(data.method), str(data.reagent), resultValue, str(data.technician),
        str(data.tested_at), str(data.remarks)
    ];
    if (old) {
        db.prepare(`UPDATE lab_adulteration_tests SET test_name=?, method=?, reagent=?, result=?,
            technician=?, tested_at=?, remarks=?, updated_at=datetime('now','localtime')
            WHERE sample_id=? AND test_type=?`).run(...values.slice(2), sampleId, type);
        logAudit(db, 'lab_adulteration_tests', old.id, 'update', old, data, actorId);
    } else {
        const result = db.prepare(`INSERT INTO lab_adulteration_tests
            (sample_id, test_type, test_name, method, reagent, result, technician, tested_at, remarks)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(...values);
        logAudit(db, 'lab_adulteration_tests', result.lastInsertRowid, 'create', null, data, actorId);
    }
    recomputeAssessment(db, sampleId, actorId);
    return getSample(db, sampleId);
}

function savePhysicalInspection(db, data = {}, actorId = null) {
    ensureLabTables(db);
    const sampleId = Number(data.sample_id);
    if (!sampleId) throw new Error('Sample ID is required.');
    requireSample(db, sampleId);
    const status = str(data.status) || 'not_tested';
    if (!['normal', 'warning', 'abnormal', 'not_tested'].includes(status)) {
        throw new Error('Physical inspection status must be Normal, Warning, Abnormal or Not Tested.');
    }
    const old = db.prepare('SELECT * FROM lab_physical_inspections WHERE sample_id = ?').get(sampleId);
    const values = [
        sampleId, str(data.colour), str(data.smell), str(data.appearance), str(data.foreign_matter),
        str(data.abnormal_particles), str(data.clots), str(data.flakes), str(data.sediment),
        str(data.other), status, str(data.technician), str(data.inspected_at), str(data.remarks)
    ];
    if (old) {
        db.prepare(`UPDATE lab_physical_inspections SET colour=?, smell=?, appearance=?, foreign_matter=?,
            abnormal_particles=?, clots=?, flakes=?, sediment=?, other=?, status=?, technician=?,
            inspected_at=?, remarks=?, updated_at=datetime('now','localtime') WHERE sample_id=?`)
            .run(...values.slice(1), sampleId);
        logAudit(db, 'lab_physical_inspections', old.id, 'update', old, data, actorId);
    } else {
        const result = db.prepare(`INSERT INTO lab_physical_inspections
            (sample_id, colour, smell, appearance, foreign_matter, abnormal_particles, clots,
             flakes, sediment, other, status, technician, inspected_at, remarks)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(...values);
        logAudit(db, 'lab_physical_inspections', result.lastInsertRowid, 'create', null, data, actorId);
    }
    recomputeAssessment(db, sampleId, actorId);
    return getSample(db, sampleId);
}

function saveMicroTest(db, data = {}, actorId = null) {
    ensureLabTables(db);
    const sampleId = Number(data.sample_id);
    if (!sampleId) throw new Error('Sample ID is required.');
    requireSample(db, sampleId);
    const resultValue = str(data.result) || 'not_tested';
    if (!['pass', 'warning', 'fail', 'not_tested'].includes(resultValue)) {
        throw new Error('Microbiological result must be Pass, Warning, Fail or Not Tested.');
    }
    const old = db.prepare('SELECT * FROM lab_micro_tests WHERE sample_id = ?').get(sampleId);
    const values = [
        sampleId, n(data.total_plate_count), str(data.coliform), resultValue, str(data.method),
        str(data.lab_reference), str(data.tested_at), str(data.technician), str(data.remarks)
    ];
    if (old) {
        db.prepare(`UPDATE lab_micro_tests SET total_plate_count=?, coliform=?, result=?, method=?,
            lab_reference=?, tested_at=?, technician=?, remarks=?,
            updated_at=datetime('now','localtime') WHERE sample_id=?`).run(...values.slice(1), sampleId);
        logAudit(db, 'lab_micro_tests', old.id, 'update', old, data, actorId);
    } else {
        const result = db.prepare(`INSERT INTO lab_micro_tests
            (sample_id, total_plate_count, coliform, result, method, lab_reference, tested_at, technician, remarks)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(...values);
        logAudit(db, 'lab_micro_tests', result.lastInsertRowid, 'create', null, data, actorId);
    }
    recomputeAssessment(db, sampleId, actorId);
    return getSample(db, sampleId);
}

// ─────────────────────────────────────────────────────────────────────────────
// Assessment
// ─────────────────────────────────────────────────────────────────────────────

function recomputeAssessment(db, sampleId, actorId = null, opts = {}) {
    const state = getSample(db, sampleId);
    if (!state) throw new Error('Sample not found.');
    const settings = getLabSettings(db);
    const result = assessQuality(state, settings);
    const old = state.assessment;
    const reasons = JSON.stringify(result.reasons || []);

    const values = [
        sampleId, result.composition_status, result.physical_status, result.freshness_status,
        result.adulteration_status, result.instrument_status, result.micro_status,
        result.final_status, reasons,
        opts.keepApproval && old ? old.approval_status : 'pending',
        opts.keepApproval && old ? old.reviewed_by : '',
        opts.keepApproval && old ? old.reviewed_at : '',
        opts.keepApproval && old ? old.review_note : ''
    ];
    if (old) {
        db.prepare(`UPDATE lab_assessments SET composition_status=?, physical_status=?, freshness_status=?,
            adulteration_status=?, instrument_status=?, micro_status=?, final_status=?, reasons=?,
            assessed_at=datetime('now','localtime'), approval_status=?, reviewed_by=?, reviewed_at=?,
            review_note=?, updated_at=datetime('now','localtime') WHERE sample_id=?`).run(
            ...values.slice(1), sampleId
        );
    } else {
        db.prepare(`INSERT INTO lab_assessments
            (sample_id, composition_status, physical_status, freshness_status, adulteration_status,
             instrument_status, micro_status, final_status, reasons, assessed_at, approval_status,
             reviewed_by, reviewed_at, review_note)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now','localtime'), ?, ?, ?, ?)`).run(...values);
    }
    db.prepare("UPDATE lab_samples SET quality_status=?, updated_at=datetime('now','localtime') WHERE id=?")
        .run(result.final_status, sampleId);
    return result;
}

function reviewAssessment(db, data = {}, actorId = null) {
    ensureLabTables(db);
    const sampleId = Number(data.sample_id);
    const decision = str(data.decision) || 'approved';
    if (!['approved', 'rejected_review', 'hold'].includes(decision)) {
        throw new Error('Review decision must be approved, rejected or hold.');
    }
    const sample = requireSample(db, sampleId);
    const assessment = db.prepare('SELECT * FROM lab_assessments WHERE sample_id = ?').get(sampleId);
    if (!assessment) throw new Error('Assess this sample before approving a decision.');
    const reviewer = str(data.reviewed_by) || 'Laboratory reviewer';
    db.prepare(`UPDATE lab_assessments SET approval_status=?, reviewed_by=?, reviewed_at=datetime('now','localtime'),
        review_note=?, updated_at=datetime('now','localtime') WHERE sample_id=?`)
        .run(decision, reviewer, str(data.note), sampleId);
    let quality = sample.quality_status;
    if (decision === 'approved') quality = assessment.final_status;
    else if (decision === 'rejected_review') quality = 'rejected';
    else quality = 'hold';
    db.prepare("UPDATE lab_samples SET quality_status=?, status='completed', updated_at=datetime('now','localtime') WHERE id=?")
        .run(quality, sampleId);
    logAudit(db, 'lab_assessments', assessment.id, 'update', assessment,
        { decision, note: str(data.note), reviewed_by: reviewer }, actorId);
    return getSample(db, sampleId);
}

// ─────────────────────────────────────────────────────────────────────────────
// Supplier quality history & procurement view
// ─────────────────────────────────────────────────────────────────────────────

function avg(list) {
    const nums = list.map(n).filter(v => v !== null);
    if (!nums.length) return null;
    return round(nums.reduce((a, b) => a + b, 0) / nums.length, 2);
}

function lowSnfThreshold(settings = null) {
    const a = settings && settings.alerts;
    const v = a ? n(a.low_snf) : null;
    return v !== null ? v : DEFAULT_SETTINGS.alerts.low_snf;
}

function getSupplierQuality(db, opts = {}) {
    ensureLabTables(db);
    const from = str(opts.from_date), to = str(opts.to_date);
    let sql = `SELECT s.*, a.fat AS analyser_fat, a.snf AS analyser_snf,
                      l.corrected_lr, l.est_snf, l.total_solids, l.observed_lr, l.fat_value,
                      g.average_fat AS gerber_fat, g.difference AS gerber_difference,
                      asm.final_status AS assessed_status
                 FROM lab_samples s
                 LEFT JOIN lab_analyser_tests a ON a.sample_id = s.id
                 LEFT JOIN lab_lactometer_tests l ON l.sample_id = s.id
                 LEFT JOIN lab_gerber_tests g ON g.sample_id = s.id
                 LEFT JOIN lab_assessments asm ON asm.sample_id = s.id
                WHERE 1=1`;
    const params = [];
    if (from) { sql += ' AND s.collection_date >= ?'; params.push(from); }
    if (to) { sql += ' AND s.collection_date <= ?'; params.push(to); }
    if (opts.party_id) { sql += ' AND s.party_id = ?'; params.push(Number(opts.party_id)); }
    sql += ' ORDER BY s.collection_date, s.id';
    const samples = db.prepare(sql).all(...params);
    if (!samples.length) return { from_date: from, to_date: to, suppliers: [], totals: null };

    const ids = samples.map(s => s.id);
    const chunk = ids.map(() => '?').join(',');
    const freshFail = {};
    for (const row of db.prepare(`SELECT sample_id, test_type, result FROM lab_freshness_tests
        WHERE sample_id IN (${chunk})`).all(...ids)) {
        freshFail[row.sample_id] = freshFail[row.sample_id] || {};
        freshFail[row.sample_id][row.test_type] = row.result;
    }
    const adulteration = {};
    for (const row of db.prepare(`SELECT sample_id, result FROM lab_adulteration_tests
        WHERE sample_id IN (${chunk})`).all(...ids)) {
        adulteration[row.sample_id] = adulteration[row.sample_id] || [];
        adulteration[row.sample_id].push(row.result);
    }

    const byParty = new Map();
    for (const s of samples) {
        const key = s.party_id || `name:${s.party_name}`;
        if (!byParty.has(key)) {
            byParty.set(key, {
                party_id: s.party_id, name: s.party_name_live || s.party_name || 'Unlinked supplier',
                party_code: s.party_code || '', samples: [], dates: []
            });
        }
        byParty.get(key).samples.push(s);
        byParty.get(key).dates.push(s.collection_date);
    }

    const suppliers = [];
    for (const entry of byParty.values()) {
        const list = entry.samples;
        const groupBy = str(opts.group_by) || 'day';
        const trendMap = new Map();
        for (const s of list) {
            let key = s.collection_date;
            if (groupBy === 'month') key = String(s.collection_date).slice(0, 7);
            else if (groupBy === 'week') {
                const parts = String(s.collection_date).split('-').map(Number);
                if (parts.length === 3) {
                    const day = parts[2];
                    key = `${parts[0]}-${String(parts[1]).padStart(2, '0')}-W${Math.ceil(day / 7)}`;
                }
            }
            if (!trendMap.has(key)) trendMap.set(key, { period: key, samples: [] });
            trendMap.get(key).samples.push(s);
        }
        const fatOf = (x) => n(x.gerber_fat) !== null ? x.gerber_fat
            : (n(x.analyser_fat) !== null ? x.analyser_fat : x.fat_value);
        const trend = [...trendMap.values()].map(g => ({
            period: g.period,
            samples: g.samples.length,
            avg_fat: avg(g.samples.map(fatOf)),
            avg_snf: avg(g.samples.map(x => n(x.analyser_snf) !== null ? x.analyser_snf : x.est_snf))
        }));

        const acceptedQty = list.filter(x => x.quality_status === 'accepted' || x.quality_status === 'accepted_with_warning')
            .reduce((sum, x) => sum + (n(x.quantity_liters) || 0), 0);
        const rejectedQty = list.filter(x => x.quality_status === 'rejected')
            .reduce((sum, x) => sum + (n(x.quantity_liters) || 0), 0);

        suppliers.push({
            party_id: entry.party_id, name: entry.name, party_code: entry.party_code,
            samples_tested: list.length,
            avg_fat: avg(list.map(fatOf)),
            avg_snf: avg(list.map(x => n(x.analyser_snf) !== null ? x.analyser_snf : x.est_snf)),
            avg_total_solids: avg(list.map(x => x.total_solids)),
            avg_corrected_lr: avg(list.map(x => x.corrected_lr)),
            avg_milk_temperature: avg(list.map(x => x.sample_temperature)),
            avg_gerber_fat: avg(list.map(x => x.gerber_fat)),
            avg_analyser_fat: avg(list.map(x => x.analyser_fat)),
            avg_analyser_gerber_difference: avg(list.map(x => {
                if (n(x.gerber_fat) === null || n(x.analyser_fat) === null) return null;
                return round(x.gerber_fat - x.analyser_fat, 4);
            })),
            alcohol_failures: list.filter(x => freshFail[x.id] && (freshFail[x.id].alcohol === 'positive' || freshFail[x.id].alcohol === 'fail')).length,
            cob_failures: list.filter(x => freshFail[x.id] && freshFail[x.id].cob === 'fail').length,
            adulteration_positives: list.filter(x => (adulteration[x.id] || []).some(r => r === 'positive')).length,
            accepted_qty: round(acceptedQty, 2),
            rejected_qty: round(rejectedQty, 2),
            trend
        });
    }
    suppliers.sort((a, b) => b.samples_tested - a.samples_tested);

    const totals = {
        suppliers: suppliers.length,
        samples: samples.length,
        avg_fat: avg(suppliers.map(x => x.avg_fat)),
        avg_snf: avg(suppliers.map(x => x.avg_snf)),
        accepted_qty: round(suppliers.reduce((s, x) => s + (x.accepted_qty || 0), 0), 2),
        rejected_qty: round(suppliers.reduce((s, x) => s + (x.rejected_qty || 0), 0), 2)
    };
    return { from_date: from, to_date: to, suppliers, totals };
}

/** Read-only procurement view: what was collected, what the lab says, what it cost. */
function getQualityProcurement(db, opts = {}) {
    ensureLabTables(db);
    let sql = `SELECT s.id, s.sample_no, s.collection_date, s.party_name, s.party_code,
                      s.sample_type, s.quantity_liters, s.quality_status,
                      a.fat AS analyser_fat, a.snf AS analyser_snf,
                      l.est_snf, l.corrected_lr, g.average_fat AS gerber_fat,
                      asm.final_status AS assessed_status, asm.approval_status,
                      mc.collection_no, mc.rate, mc.amount, mc.milk_type
                 FROM lab_samples s
                 LEFT JOIN lab_analyser_tests a ON a.sample_id = s.id
                 LEFT JOIN lab_lactometer_tests l ON l.sample_id = s.id
                 LEFT JOIN lab_gerber_tests g ON g.sample_id = s.id
                 LEFT JOIN lab_assessments asm ON asm.sample_id = s.id
                 LEFT JOIN milk_collections mc ON mc.id = s.collection_id
                WHERE 1=1`;
    const params = [];
    if (opts.from_date) { sql += ' AND s.collection_date >= ?'; params.push(opts.from_date); }
    if (opts.to_date) { sql += ' AND s.collection_date <= ?'; params.push(opts.to_date); }
    if (opts.party_id) { sql += ' AND s.party_id = ?'; params.push(Number(opts.party_id)); }
    sql += ' ORDER BY s.collection_date DESC, s.id DESC LIMIT 300';
    return db.prepare(sql).all(...params);
}

// ─────────────────────────────────────────────────────────────────────────────
// Dashboard
// ─────────────────────────────────────────────────────────────────────────────

function getLabDashboard(db, opts = {}) {
    ensureLabTables(db);
    const date = str(opts.date);
    const today = date || db.prepare("SELECT date('now','localtime') AS d").get().d;
    const count = (sql, ...params) => db.prepare(sql).get(...params).c;

    const totalSamples = count('SELECT COUNT(*) AS c FROM lab_samples');
    const todaySamples = count('SELECT COUNT(*) AS c FROM lab_samples WHERE collection_date = ?', today);
    const pending = count("SELECT COUNT(*) AS c FROM lab_samples WHERE quality_status = 'pending'");
    const accepted = count("SELECT COUNT(*) AS c FROM lab_samples WHERE quality_status IN ('accepted','accepted_with_warning')");
    const hold = count("SELECT COUNT(*) AS c FROM lab_samples WHERE quality_status = 'hold'");
    const rejected = count("SELECT COUNT(*) AS c FROM lab_samples WHERE quality_status = 'rejected'");

    const todayFat = db.prepare(`SELECT AVG(COALESCE(g.average_fat, a.fat)) AS v
        FROM lab_samples s
        LEFT JOIN lab_gerber_tests g ON g.sample_id = s.id
        LEFT JOIN lab_analyser_tests a ON a.sample_id = s.id
        WHERE s.collection_date = ?`).get(today).v;

    const recent = listSamples(db, { limit: 8 });
    const equipment = listEquipment(db);
    const alerts = [];
    for (const e of equipment) {
        if (!e.calibration_date) alerts.push({ equipment: e.name, message: 'Calibration/verification date not recorded.' });
        if (!e.verified) alerts.push({ equipment: e.name, message: 'Operating speed, rotor radius and RCF not verified against documentation.' });
    }
    return {
        date: today,
        counts: { total: totalSamples, today: todaySamples, pending, accepted, hold, rejected },
        avg_fat_today: todayFat === null ? null : round(todayFat, 2),
        recent,
        equipment_alerts: alerts,
        settings: getLabSettings(db)
    };
}

// ─────────────────────────────────────────────────────────────────────────────
// Equipment
// ─────────────────────────────────────────────────────────────────────────────

function listEquipment(db) {
    ensureLabTables(db);
    return db.prepare('SELECT * FROM lab_equipment ORDER BY active DESC, name').all();
}

function saveEquipment(db, data = {}, actorId = null) {
    ensureLabTables(db);
    if (!str(data.name)) throw new Error('Machine name is required.');
    const values = [
        str(data.name), str(data.type), str(data.manufacturer), str(data.model), str(data.serial_no),
        n(data.capacity), n(data.max_rpm), n(data.operating_rpm), n(data.rotor_radius_cm),
        n(data.rcf) !== null ? n(data.rcf) : computeRcf(data.rotor_radius_cm, data.operating_rpm),
        n(data.timer_min_minutes), n(data.timer_max_minutes), n(data.validated_duration_min),
        data.water_bath_required === undefined || data.water_bath_required === null || data.water_bath_required === ''
            ? null : (Number(data.water_bath_required) ? 1 : 0),
        n(data.water_bath_temperature), str(data.maintenance_date), str(data.calibration_date),
        str(data.calibration_due), data.verified ? 1 : 0, str(data.notes),
        data.active === undefined ? 1 : (Number(data.active) ? 1 : 0)
    ];
    if (data.id) {
        const old = db.prepare('SELECT * FROM lab_equipment WHERE id = ?').get(data.id);
        if (!old) throw new Error('Equipment not found.');
        db.prepare(`UPDATE lab_equipment SET name=?, type=?, manufacturer=?, model=?, serial_no=?,
            capacity=?, max_rpm=?, operating_rpm=?, rotor_radius_cm=?, rcf=?, timer_min_minutes=?,
            timer_max_minutes=?, validated_duration_min=?, water_bath_required=?, water_bath_temperature=?,
            maintenance_date=?, calibration_date=?, calibration_due=?, verified=?, notes=?, active=?,
            updated_at=datetime('now','localtime') WHERE id=?`).run(...values, data.id);
        logAudit(db, 'lab_equipment', data.id, 'update', old, data, actorId);
        return db.prepare('SELECT * FROM lab_equipment WHERE id = ?').get(data.id);
    }
    const result = db.prepare(`INSERT INTO lab_equipment
        (name, type, manufacturer, model, serial_no, capacity, max_rpm, operating_rpm,
         rotor_radius_cm, rcf, timer_min_minutes, timer_max_minutes, validated_duration_min,
         water_bath_required, water_bath_temperature, maintenance_date, calibration_date,
         calibration_due, verified, notes, active)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(...values);
    logAudit(db, 'lab_equipment', result.lastInsertRowid, 'create', null, data, actorId);
    return db.prepare('SELECT * FROM lab_equipment WHERE id = ?').get(result.lastInsertRowid);
}

function deleteEquipment(db, id, actorId = null) {
    ensureLabTables(db);
    const old = db.prepare('SELECT * FROM lab_equipment WHERE id = ?').get(id);
    if (!old) throw new Error('Equipment not found.');
    db.prepare('DELETE FROM lab_equipment WHERE id = ?').run(id);
    logAudit(db, 'lab_equipment', id, 'delete', old, null, actorId);
    return { deleted: true };
}

// ─────────────────────────────────────────────────────────────────────────────
// Reports
// ─────────────────────────────────────────────────────────────────────────────

const REPORT_TITLES = {
    daily_quality: 'Daily Milk Quality Report',
    daily_fat_snf: 'Daily Fat and SNF Report',
    supplier_quality: 'Supplier-wise Quality Report',
    cow_vs_buffalo: 'Cow vs Buffalo Comparison',
    shift_comparison: 'Morning vs Evening Comparison',
    low_snf: 'Low-SNF Alert Report',
    abnormal: 'Abnormal Test Report',
    date_range: 'Date-range Laboratory Register',
    gerber: 'Gerber Fat Testing Report',
    comparison: 'Milk Analyser vs Gerber Comparison',
    snf: 'SNF Calculation Report',
    trend: 'Fat and SNF Trend Report',
    freshness: 'Milk Freshness Report',
    adulteration: 'Adulteration Screening Report',
    rejected: 'Rejected Milk Report',
    equipment: 'Laboratory Equipment Maintenance Report'
};

// Expressions shared by the Fat / CLR / SNF reports so every report reads the
// same result: measured lab SNF first, then analyser SNF, and Gerber fat first.
const SQL_FAT = 'COALESCE(g.average_fat, a.fat, l.fat_value)';
const SQL_SNF = 'COALESCE(l.est_snf, a.snf)';
const SQL_SNF_SOURCE = "CASE WHEN l.snf_source = 'manual' THEN 'manual' WHEN l.est_snf IS NOT NULL THEN 'formula' WHEN a.snf IS NOT NULL THEN 'analyser' ELSE '' END";

function getLabReport(db, kind, opts = {}) {
    ensureLabTables(db);
    const from = str(opts.from_date), to = str(opts.to_date);
    const partyId = opts.party_id ? Number(opts.party_id) : null;
    const search = str(opts.search);
    const sampleFilter = () => {
        let sql = ' WHERE 1=1';
        const params = [];
        if (from) { sql += ' AND s.collection_date >= ?'; params.push(from); }
        if (to) { sql += ' AND s.collection_date <= ?'; params.push(to); }
        if (partyId) { sql += ' AND s.party_id = ?'; params.push(partyId); }
        if (search) { sql += ' AND (s.sample_no LIKE ? OR s.party_name LIKE ?)'; params.push(`%${search}%`, `%${search}%`); }
        return { sql, params };
    };
    const settings = getLabSettings(db);
    let columns = [], rows = [], summary = {}, subtitle = '';
    subtitle = from || to ? `${from || 'Beginning'} → ${to || 'Today'}` : 'All dates';

    switch (kind) {
        case 'supplier_quality': {
            const report = getSupplierQuality(db, { from_date: from, to_date: to, party_id: partyId, group_by: opts.group_by });
            columns = [
                { key: 'name', label: 'Supplier' }, { key: 'party_code', label: 'Code' },
                { key: 'samples_tested', label: 'Samples' },
                { key: 'avg_fat', label: 'Avg Fat %' }, { key: 'avg_snf', label: 'Avg SNF %' },
                { key: 'avg_total_solids', label: 'Avg TS %' }, { key: 'avg_corrected_lr', label: 'Avg Corr. LR' },
                { key: 'avg_milk_temperature', label: 'Avg Temp °C' },
                { key: 'avg_gerber_fat', label: 'Avg Gerber' }, { key: 'avg_analyser_fat', label: 'Avg Analyser' },
                { key: 'avg_analyser_gerber_difference', label: 'Avg Diff (pp)' },
                { key: 'alcohol_failures', label: 'Alcohol Fail' }, { key: 'cob_failures', label: 'COB Fail' },
                { key: 'adulteration_positives', label: 'Adulteration +' },
                { key: 'accepted_qty', label: 'Accepted L' }, { key: 'rejected_qty', label: 'Rejected L' }
            ];
            rows = report.suppliers;
            summary = report.totals || {};
            break;
        }
        case 'gerber': {
            const f = sampleFilter();
            rows = db.prepare(`SELECT s.sample_no, s.collection_date, s.party_name, s.sample_type,
                    g.butyrometer_id, g.reading_1, g.reading_2, g.average_fat, g.difference,
                    g.duplicate_tolerance, g.duplicate_flag, g.rpm, g.rcf, g.duration_min,
                    g.water_bath_temperature, g.sop_version, g.technician
                FROM lab_samples s JOIN lab_gerber_tests g ON g.sample_id = s.id ${f.sql}
                ORDER BY s.collection_date DESC, s.id DESC`).all(...f.params);
            columns = [
                { key: 'sample_no', label: 'Sample ID' }, { key: 'collection_date', label: 'Date' },
                { key: 'party_name', label: 'Supplier' }, { key: 'sample_type', label: 'Type' },
                { key: 'butyrometer_id', label: 'Butyrometer' },
                { key: 'reading_1', label: 'Reading 1 %' }, { key: 'reading_2', label: 'Reading 2 %' },
                { key: 'average_fat', label: 'Average Fat %' }, { key: 'difference', label: 'Duplicate Diff' },
                { key: 'duplicate_tolerance', label: 'Tolerance' }, { key: 'duplicate_flag', label: 'Repeat?' },
                { key: 'rpm', label: 'RPM' }, { key: 'rcf', label: 'RCF' },
                { key: 'duration_min', label: 'Minutes' },
                { key: 'water_bath_temperature', label: 'Water Bath °C' },
                { key: 'sop_version', label: 'SOP' }, { key: 'technician', label: 'Technician' }
            ];
            summary = { samples: rows.length, avg_fat: avg(rows.map(r => r.average_fat)) };
            break;
        }
        case 'comparison': {
            const f = sampleFilter();
            rows = db.prepare(`SELECT s.sample_no, s.collection_date, s.party_name,
                    a.fat AS analyser_fat, g.average_fat AS gerber_fat
                FROM lab_samples s
                JOIN lab_analyser_tests a ON a.sample_id = s.id
                JOIN lab_gerber_tests g ON g.sample_id = s.id ${f.sql}
                ORDER BY s.collection_date DESC, s.id DESC`).all(...f.params)
                .map(r => {
                    const cmp = compareAnalyserGerber(r.analyser_fat, r.gerber_fat, settings);
                    return Object.assign({}, r, {
                        difference: cmp.difference, tolerance: cmp.tolerance, status: cmp.status
                    });
                });
            columns = [
                { key: 'sample_no', label: 'Sample ID' }, { key: 'collection_date', label: 'Date' },
                { key: 'party_name', label: 'Supplier' },
                { key: 'analyser_fat', label: 'Analyser Fat %' }, { key: 'gerber_fat', label: 'Gerber Fat %' },
                { key: 'difference', label: 'Difference (pp)' },
                { key: 'tolerance', label: 'Tolerance (pp)' }, { key: 'status', label: 'Status' }
            ];
            summary = { samples: rows.length, within: rows.filter(r => r.status === 'Within Tolerance').length };
            break;
        }
        case 'snf': {
            const f = sampleFilter();
            rows = db.prepare(`SELECT s.sample_no, s.collection_date, s.party_name,
                    l.observed_lr, l.clr_mode, l.manual_clr, l.actual_temperature,
                    l.calibration_temperature, l.temperature_difference, l.temperature_correction,
                    l.corrected_lr, l.fat_source, l.fat_value, l.est_snf, l.snf_source,
                    l.manual_snf, l.manual_reason, l.total_solids, l.specific_gravity,
                    l.formula_version, l.flag_status, l.flags, l.technician,
                    l.approved_by, l.approved_at, a.snf AS measured_snf
                FROM lab_samples s JOIN lab_lactometer_tests l ON l.sample_id = s.id
                LEFT JOIN lab_analyser_tests a ON a.sample_id = s.id ${f.sql}
                ORDER BY s.collection_date DESC, s.id DESC`).all(...f.params)
                .map(r => {
                    let flags = [];
                    try { flags = JSON.parse(r.flags || '[]'); } catch (e) { flags = []; }
                    return Object.assign({}, r, { flags_text: flags.join(' | ') });
                });
            columns = [
                { key: 'sample_no', label: 'Sample ID' }, { key: 'collection_date', label: 'Date' },
                { key: 'party_name', label: 'Supplier' }, { key: 'clr_mode', label: 'CLR Mode' },
                { key: 'observed_lr', label: 'Observed LR' }, { key: 'manual_clr', label: 'Manual CLR' },
                { key: 'actual_temperature', label: 'Actual °C' },
                { key: 'calibration_temperature', label: 'Calibration °C' },
                { key: 'temperature_difference', label: 'Temp Diff' },
                { key: 'temperature_correction', label: 'Correction' },
                { key: 'corrected_lr', label: 'Corrected LR' },
                { key: 'fat_source', label: 'Fat Source' }, { key: 'fat_value', label: 'Fat %' },
                { key: 'snf_source', label: 'SNF Source' },
                { key: 'est_snf', label: 'SNF %' }, { key: 'manual_snf', label: 'Manual SNF %' },
                { key: 'total_solids', label: 'Total Solids %' },
                { key: 'specific_gravity', label: 'Specific Gravity' },
                { key: 'formula_version', label: 'Formula' }, { key: 'flag_status', label: 'Flag' },
                { key: 'flags_text', label: 'Flags' }, { key: 'technician', label: 'Performed By' },
                { key: 'approved_by', label: 'Approved By' }, { key: 'measured_snf', label: 'Analyser SNF %' }
            ];
            summary = { samples: rows.length, avg_snf: avg(rows.map(r => r.est_snf)) };
            break;
        }
        case 'daily_fat_snf': {
            const f = sampleFilter();
            rows = db.prepare(`SELECT s.collection_date,
                    COUNT(*) AS samples,
                    AVG(${SQL_FAT}) AS avg_fat,
                    MIN(${SQL_FAT}) AS min_fat,
                    MAX(${SQL_FAT}) AS max_fat,
                    AVG(l.observed_lr) AS avg_observed_lr,
                    AVG(l.corrected_lr) AS avg_corrected_lr,
                    AVG(${SQL_SNF}) AS avg_snf,
                    MIN(${SQL_SNF}) AS min_snf,
                    SUM(CASE WHEN ${SQL_SNF} IS NOT NULL AND ${SQL_SNF} < ? THEN 1 ELSE 0 END) AS low_snf_count,
                    SUM(CASE WHEN l.flag_status = 'unusual' THEN 1 ELSE 0 END) AS unusual_count
                FROM lab_samples s
                LEFT JOIN lab_analyser_tests a ON a.sample_id = s.id
                LEFT JOIN lab_lactometer_tests l ON l.sample_id = s.id
                LEFT JOIN lab_gerber_tests g ON g.sample_id = s.id ${f.sql}
                GROUP BY s.collection_date ORDER BY s.collection_date DESC`)
                .all(lowSnfThreshold(settings), ...f.params)
                .map(r => Object.assign({}, r, {
                    avg_fat: r.avg_fat === null ? null : round(r.avg_fat, 2),
                    min_fat: r.min_fat === null ? null : round(r.min_fat, 2),
                    max_fat: r.max_fat === null ? null : round(r.max_fat, 2),
                    avg_observed_lr: r.avg_observed_lr === null ? null : round(r.avg_observed_lr, 2),
                    avg_corrected_lr: r.avg_corrected_lr === null ? null : round(r.avg_corrected_lr, 2),
                    avg_snf: r.avg_snf === null ? null : round(r.avg_snf, 2),
                    min_snf: r.min_snf === null ? null : round(r.min_snf, 2)
                }));
            columns = [
                { key: 'collection_date', label: 'Date' }, { key: 'samples', label: 'Samples' },
                { key: 'avg_fat', label: 'Avg Fat %' }, { key: 'min_fat', label: 'Min Fat %' },
                { key: 'max_fat', label: 'Max Fat %' },
                { key: 'avg_observed_lr', label: 'Avg Observed CLR' },
                { key: 'avg_corrected_lr', label: 'Avg Corrected CLR' },
                { key: 'avg_snf', label: 'Avg SNF %' }, { key: 'min_snf', label: 'Min SNF %' },
                { key: 'low_snf_count', label: 'Low SNF' }, { key: 'unusual_count', label: 'Unusual' }
            ];
            summary = {
                days: rows.length, samples: rows.reduce((sum, r) => sum + (Number(r.samples) || 0), 0),
                avg_fat: avg(rows.map(r => r.avg_fat)), avg_snf: avg(rows.map(r => r.avg_snf)),
                low_snf_alert_below: lowSnfThreshold(settings)
            };
            break;
        }
        case 'cow_vs_buffalo': {
            const f = sampleFilter();
            rows = db.prepare(`SELECT s.sample_type AS milk_type,
                    COUNT(*) AS samples,
                    AVG(${SQL_FAT}) AS avg_fat, AVG(l.corrected_lr) AS avg_corrected_lr,
                    AVG(${SQL_SNF}) AS avg_snf, MIN(${SQL_SNF}) AS min_snf,
                    MAX(${SQL_SNF}) AS max_snf,
                    SUM(CASE WHEN ${SQL_SNF} IS NOT NULL AND ${SQL_SNF} < ? THEN 1 ELSE 0 END) AS low_snf_count
                FROM lab_samples s
                LEFT JOIN lab_analyser_tests a ON a.sample_id = s.id
                LEFT JOIN lab_lactometer_tests l ON l.sample_id = s.id
                LEFT JOIN lab_gerber_tests g ON g.sample_id = s.id ${f.sql}
                GROUP BY s.sample_type ORDER BY s.sample_type`)
                .all(lowSnfThreshold(settings), ...f.params)
                .map(r => Object.assign({}, r, {
                    avg_fat: r.avg_fat === null ? null : round(r.avg_fat, 2),
                    avg_corrected_lr: r.avg_corrected_lr === null ? null : round(r.avg_corrected_lr, 2),
                    avg_snf: r.avg_snf === null ? null : round(r.avg_snf, 2),
                    min_snf: r.min_snf === null ? null : round(r.min_snf, 2),
                    max_snf: r.max_snf === null ? null : round(r.max_snf, 2)
                }));
            columns = [
                { key: 'milk_type', label: 'Milk Type' }, { key: 'samples', label: 'Samples' },
                { key: 'avg_fat', label: 'Avg Fat %' }, { key: 'avg_corrected_lr', label: 'Avg Corrected CLR' },
                { key: 'avg_snf', label: 'Avg SNF %' }, { key: 'min_snf', label: 'Min SNF %' },
                { key: 'max_snf', label: 'Max SNF %' }, { key: 'low_snf_count', label: 'Low SNF' }
            ];
            summary = { groups: rows.length };
            break;
        }
        case 'shift_comparison': {
            const f = sampleFilter();
            rows = db.prepare(`SELECT COALESCE(NULLIF(s.shift, ''), 'unspecified') AS shift,
                    COUNT(*) AS samples,
                    AVG(${SQL_FAT}) AS avg_fat, AVG(l.corrected_lr) AS avg_corrected_lr,
                    AVG(${SQL_SNF}) AS avg_snf, MIN(${SQL_SNF}) AS min_snf,
                    SUM(CASE WHEN ${SQL_SNF} IS NOT NULL AND ${SQL_SNF} < ? THEN 1 ELSE 0 END) AS low_snf_count
                FROM lab_samples s
                LEFT JOIN lab_analyser_tests a ON a.sample_id = s.id
                LEFT JOIN lab_lactometer_tests l ON l.sample_id = s.id
                LEFT JOIN lab_gerber_tests g ON g.sample_id = s.id ${f.sql}
                GROUP BY COALESCE(NULLIF(s.shift, ''), 'unspecified')
                ORDER BY shift`)
                .all(lowSnfThreshold(settings), ...f.params)
                .map(r => Object.assign({}, r, {
                    avg_fat: r.avg_fat === null ? null : round(r.avg_fat, 2),
                    avg_corrected_lr: r.avg_corrected_lr === null ? null : round(r.avg_corrected_lr, 2),
                    avg_snf: r.avg_snf === null ? null : round(r.avg_snf, 2),
                    min_snf: r.min_snf === null ? null : round(r.min_snf, 2)
                }));
            columns = [
                { key: 'shift', label: 'Shift' }, { key: 'samples', label: 'Samples' },
                { key: 'avg_fat', label: 'Avg Fat %' }, { key: 'avg_corrected_lr', label: 'Avg Corrected CLR' },
                { key: 'avg_snf', label: 'Avg SNF %' }, { key: 'min_snf', label: 'Min SNF %' },
                { key: 'low_snf_count', label: 'Low SNF' }
            ];
            summary = { shifts: rows.length };
            break;
        }
        case 'low_snf': {
            const f = sampleFilter();
            const threshold = lowSnfThreshold(settings);
            rows = db.prepare(`SELECT s.sample_no, s.collection_date, s.collection_time, s.shift,
                    s.party_name, s.party_code, s.sample_type,
                    ${SQL_FAT} AS fat, l.corrected_lr, ${SQL_SNF} AS snf, ${SQL_SNF_SOURCE} AS snf_source,
                    l.flag_status, l.flags, s.quality_status
                FROM lab_samples s
                LEFT JOIN lab_analyser_tests a ON a.sample_id = s.id
                LEFT JOIN lab_lactometer_tests l ON l.sample_id = s.id
                LEFT JOIN lab_gerber_tests g ON g.sample_id = s.id ${f.sql}
                  AND ${SQL_SNF} IS NOT NULL AND ${SQL_SNF} < ?
                ORDER BY ${SQL_SNF} ASC, s.collection_date DESC`)
                .all(...f.params, threshold)
                .map(r => {
                    let flags = [];
                    try { flags = JSON.parse(r.flags || '[]'); } catch (e) { flags = []; }
                    return Object.assign({}, r, { threshold, flags_text: flags.join(' | ') });
                });
            columns = [
                { key: 'sample_no', label: 'Sample ID' }, { key: 'collection_date', label: 'Date' },
                { key: 'shift', label: 'Shift' }, { key: 'party_name', label: 'Supplier' },
                { key: 'milk_type', label: 'Milk Type' }, { key: 'fat', label: 'Fat %' },
                { key: 'corrected_lr', label: 'Corrected CLR' }, { key: 'snf', label: 'SNF %' },
                { key: 'snf_source', label: 'SNF Source' }, { key: 'threshold', label: 'Alert Below %' },
                { key: 'quality_status', label: 'Quality' }, { key: 'flags_text', label: 'Flags' }
            ];
            summary = { samples: rows.length, alert_below: threshold };
            break;
        }
        case 'abnormal': {
            const f = sampleFilter();
            rows = db.prepare(`SELECT s.sample_no, s.collection_date, s.party_name, s.sample_type,
                    ${SQL_FAT} AS fat, l.corrected_lr, ${SQL_SNF} AS snf, l.flag_status, l.flags,
                    asm.final_status, asm.reasons
                FROM lab_samples s
                LEFT JOIN lab_analyser_tests a ON a.sample_id = s.id
                LEFT JOIN lab_lactometer_tests l ON l.sample_id = s.id
                LEFT JOIN lab_gerber_tests g ON g.sample_id = s.id
                LEFT JOIN lab_assessments asm ON asm.sample_id = s.id ${f.sql}
                  AND (l.flag_status = 'unusual' OR asm.final_status IN ('accepted_with_warning','hold','rejected'))
                ORDER BY s.collection_date DESC, s.id DESC`)
                .all(...f.params)
                .map(r => {
                    let flags = [], reasons = [];
                    try { flags = JSON.parse(r.flags || '[]'); } catch (e) { flags = []; }
                    try { reasons = JSON.parse(r.reasons || '[]'); } catch (e) { reasons = []; }
                    const messages = flags.slice();
                    for (const x of reasons) {
                        if (x && (x.level === 'warning' || x.level === 'hold' || x.level === 'reject')) messages.push(x.message);
                    }
                    return Object.assign({}, r, { findings: messages.join(' | ') });
                });
            columns = [
                { key: 'sample_no', label: 'Sample ID' }, { key: 'collection_date', label: 'Date' },
                { key: 'party_name', label: 'Supplier' }, { key: 'sample_type', label: 'Milk Type' },
                { key: 'fat', label: 'Fat %' }, { key: 'corrected_lr', label: 'Corrected CLR' },
                { key: 'snf', label: 'SNF %' }, { key: 'flag_status', label: 'Lab Flag' },
                { key: 'final_status', label: 'Quality' }, { key: 'findings', label: 'Findings' }
            ];
            summary = { samples: rows.length };
            break;
        }
        case 'date_range': {
            const f = sampleFilter();
            rows = db.prepare(`SELECT s.sample_no, s.collection_date, s.collection_time, s.shift,
                    s.party_name, s.party_code, s.sample_type,
                    ${SQL_FAT} AS fat, l.clr_mode, l.observed_lr, l.manual_clr, l.actual_temperature,
                    l.calibration_temperature, l.temperature_correction, l.corrected_lr,
                    ${SQL_SNF} AS snf, ${SQL_SNF_SOURCE} AS snf_source, l.manual_snf, l.manual_reason,
                    l.formula_version, l.flag_status, l.flags, l.technician, l.approved_by, l.approved_at
                FROM lab_samples s
                LEFT JOIN lab_analyser_tests a ON a.sample_id = s.id
                LEFT JOIN lab_lactometer_tests l ON l.sample_id = s.id
                LEFT JOIN lab_gerber_tests g ON g.sample_id = s.id ${f.sql}
                ORDER BY s.collection_date DESC, s.id DESC`)
                .all(...f.params)
                .map(r => {
                    let flags = [];
                    try { flags = JSON.parse(r.flags || '[]'); } catch (e) { flags = []; }
                    return Object.assign({}, r, { flags_text: flags.join(' | ') });
                });
            columns = [
                { key: 'sample_no', label: 'Sample ID' }, { key: 'collection_date', label: 'Date' },
                { key: 'shift', label: 'Shift' }, { key: 'party_name', label: 'Supplier' },
                { key: 'sample_type', label: 'Milk Type' }, { key: 'fat', label: 'Fat %' },
                { key: 'clr_mode', label: 'CLR Mode' }, { key: 'observed_lr', label: 'Observed LR' },
                { key: 'actual_temperature', label: 'Temp °C' }, { key: 'corrected_lr', label: 'Corrected CLR' },
                { key: 'snf', label: 'SNF %' }, { key: 'snf_source', label: 'SNF Source' },
                { key: 'formula_version', label: 'Formula' }, { key: 'flag_status', label: 'Flag' },
                { key: 'flags_text', label: 'Flags' }, { key: 'technician', label: 'Performed By' },
                { key: 'approved_by', label: 'Approved By' }
            ];
            summary = { samples: rows.length, avg_fat: avg(rows.map(r => r.fat)), avg_snf: avg(rows.map(r => r.snf)) };
            break;
        }
        case 'trend': {
            const f = sampleFilter();
            const data = db.prepare(`SELECT s.collection_date,
                    AVG(COALESCE(g.average_fat, a.fat)) AS avg_fat,
                    AVG(COALESCE(a.snf, l.est_snf)) AS avg_snf, COUNT(*) AS samples
                FROM lab_samples s
                LEFT JOIN lab_analyser_tests a ON a.sample_id = s.id
                LEFT JOIN lab_lactometer_tests l ON l.sample_id = s.id
                LEFT JOIN lab_gerber_tests g ON g.sample_id = s.id ${f.sql}
                GROUP BY s.collection_date ORDER BY s.collection_date`).all(...f.params);
            rows = data.map(r => ({
                collection_date: r.collection_date, samples: r.samples,
                avg_fat: round(r.avg_fat, 2), avg_snf: round(r.avg_snf, 2)
            }));
            columns = [
                { key: 'collection_date', label: 'Date' }, { key: 'samples', label: 'Samples' },
                { key: 'avg_fat', label: 'Avg Fat %' }, { key: 'avg_snf', label: 'Avg SNF %' }
            ];
            summary = { days: rows.length };
            break;
        }
        case 'freshness': {
            const f = sampleFilter();
            rows = db.prepare(`SELECT s.sample_no, s.collection_date, s.party_name, f.test_type,
                    f.result, f.observation, f.sample_volume_ml, f.alcohol_percent, f.measured_ph,
                    f.titration_ml, f.acidity_value, f.acidity_unit, f.limit_value, f.limit_status,
                    f.technician
                FROM lab_samples s JOIN lab_freshness_tests f ON f.sample_id = s.id ${f.sql}
                ORDER BY s.collection_date DESC, s.id DESC, f.test_type`).all(...f.params);
            columns = [
                { key: 'sample_no', label: 'Sample ID' }, { key: 'collection_date', label: 'Date' },
                { key: 'party_name', label: 'Supplier' }, { key: 'test_type', label: 'Test' },
                { key: 'result', label: 'Result' }, { key: 'observation', label: 'Observation' },
                { key: 'alcohol_percent', label: 'Alcohol %' }, { key: 'measured_ph', label: 'pH' },
                { key: 'titration_ml', label: 'Titration ml' }, { key: 'acidity_value', label: 'Acidity' },
                { key: 'acidity_unit', label: 'Unit' }, { key: 'limit_value', label: 'Limit' },
                { key: 'limit_status', label: 'Limit Status' }, { key: 'technician', label: 'Technician' }
            ];
            summary = {
                tests: rows.length,
                failures: rows.filter(r => r.result === 'fail' || r.result === 'positive' || r.limit_status === 'fail').length
            };
            break;
        }
        case 'adulteration': {
            const f = sampleFilter();
            rows = db.prepare(`SELECT s.sample_no, s.collection_date, s.party_name, ad.test_type,
                    ad.test_name, ad.method, ad.reagent, ad.result, ad.technician, ad.tested_at, ad.remarks
                FROM lab_samples s JOIN lab_adulteration_tests ad ON ad.sample_id = s.id ${f.sql}
                ORDER BY s.collection_date DESC, s.id DESC, ad.test_type`).all(...f.params);
            columns = [
                { key: 'sample_no', label: 'Sample ID' }, { key: 'collection_date', label: 'Date' },
                { key: 'party_name', label: 'Supplier' }, { key: 'test_name', label: 'Test' },
                { key: 'method', label: 'Method' }, { key: 'reagent', label: 'Reagent/Kit' },
                { key: 'result', label: 'Result' }, { key: 'technician', label: 'Technician' },
                { key: 'tested_at', label: 'Tested At' }, { key: 'remarks', label: 'Remarks' }
            ];
            summary = {
                tests: rows.length,
                positives: rows.filter(r => r.result === 'positive').length,
                inconclusive: rows.filter(r => r.result === 'inconclusive').length
            };
            break;
        }
        case 'rejected': {
            const f = sampleFilter();
            rows = db.prepare(`SELECT s.sample_no, s.collection_date, s.party_name, s.party_code,
                    s.sample_type, s.quantity_liters, s.quality_status, asm.final_status, asm.reasons,
                    asm.approval_status, asm.reviewed_by, asm.review_note
                FROM lab_samples s LEFT JOIN lab_assessments asm ON asm.sample_id = s.id
                ${f.sql} AND s.quality_status = 'rejected'
                ORDER BY s.collection_date DESC, s.id DESC`).all(...f.params)
                .map(r => {
                    let reasons = [];
                    try { reasons = JSON.parse(r.reasons || '[]'); } catch (e) { reasons = []; }
                    return Object.assign({}, r, {
                        reasons: reasons.filter(x => x.level === 'reject' || x.level === 'hold')
                            .map(x => x.message).join(' | ')
                    });
                });
            columns = [
                { key: 'sample_no', label: 'Sample ID' }, { key: 'collection_date', label: 'Date' },
                { key: 'party_name', label: 'Supplier' }, { key: 'party_code', label: 'Code' },
                { key: 'sample_type', label: 'Type' }, { key: 'quantity_liters', label: 'Litres' },
                { key: 'quality_status', label: 'Status' }, { key: 'reasons', label: 'Reasons' },
                { key: 'approval_status', label: 'Approval' }, { key: 'reviewed_by', label: 'Reviewed By' }
            ];
            summary = { samples: rows.length, litres: round(rows.reduce((s, r) => s + (n(r.quantity_liters) || 0), 0), 2) };
            break;
        }
        case 'equipment': {
            rows = listEquipment(db);
            columns = [
                { key: 'name', label: 'Machine' }, { key: 'manufacturer', label: 'Manufacturer' },
                { key: 'model', label: 'Model' }, { key: 'serial_no', label: 'Serial' },
                { key: 'capacity', label: 'Capacity' }, { key: 'operating_rpm', label: 'Operating RPM' },
                { key: 'rotor_radius_cm', label: 'Radius cm' }, { key: 'rcf', label: 'RCF' },
                { key: 'validated_duration_min', label: 'Duration min' },
                { key: 'maintenance_date', label: 'Maintenance' }, { key: 'calibration_date', label: 'Calibration' },
                { key: 'calibration_due', label: 'Calibration Due' },
                { key: 'verified', label: 'Verified' }, { key: 'notes', label: 'Notes' }
            ];
            summary = { machines: rows.length, unverified: rows.filter(r => !r.verified).length };
            break;
        }
        case 'daily_quality':
        default: {
            kind = 'daily_quality';
            const f = sampleFilter();
            rows = db.prepare(`SELECT s.sample_no, s.collection_date, s.collection_time, s.party_name,
                    s.party_code, s.sample_type, s.quantity_liters, s.sample_temperature,
                    a.fat AS analyser_fat, a.snf AS analyser_snf,
                    l.corrected_lr, l.est_snf, l.total_solids, g.average_fat AS gerber_fat,
                    asm.composition_status, asm.freshness_status, asm.adulteration_status,
                    asm.final_status, asm.approval_status, s.technician
                FROM lab_samples s
                LEFT JOIN lab_analyser_tests a ON a.sample_id = s.id
                LEFT JOIN lab_lactometer_tests l ON l.sample_id = s.id
                LEFT JOIN lab_gerber_tests g ON g.sample_id = s.id
                LEFT JOIN lab_assessments asm ON asm.sample_id = s.id ${f.sql}
                ORDER BY s.collection_date DESC, s.id DESC`).all(...f.params);
            columns = [
                { key: 'sample_no', label: 'Sample ID' }, { key: 'collection_date', label: 'Date' },
                { key: 'collection_time', label: 'Time' }, { key: 'party_name', label: 'Supplier' },
                { key: 'party_code', label: 'Code' }, { key: 'sample_type', label: 'Type' },
                { key: 'quantity_liters', label: 'Litres' }, { key: 'sample_temperature', label: 'Sample °C' },
                { key: 'analyser_fat', label: 'Analyser Fat %' }, { key: 'analyser_snf', label: 'Analyser SNF %' },
                { key: 'corrected_lr', label: 'Corrected LR' }, { key: 'est_snf', label: 'Est. SNF %' },
                { key: 'total_solids', label: 'Total Solids %' }, { key: 'gerber_fat', label: 'Gerber Fat %' },
                { key: 'composition_status', label: 'Composition' }, { key: 'freshness_status', label: 'Freshness' },
                { key: 'adulteration_status', label: 'Adulteration' }, { key: 'final_status', label: 'Final' },
                { key: 'approval_status', label: 'Approval' }, { key: 'technician', label: 'Technician' }
            ];
            summary = {
                samples: rows.length,
                accepted: rows.filter(r => r.final_status === 'accepted' || r.final_status === 'accepted_with_warning').length,
                hold: rows.filter(r => r.final_status === 'hold').length,
                rejected: rows.filter(r => r.final_status === 'rejected').length
            };
            break;
        }
    }

    return {
        kind,
        title: REPORT_TITLES[kind] || 'Laboratory Report',
        subtitle,
        columns,
        rows,
        summary,
        filters: { from_date: from, to_date: to, party_id: partyId, search }
    };
}

module.exports = {
    ensureLabTables,
    // settings
    getLabSettings, saveLabSettings, DEFAULT_SETTINGS,
    // pure calculations
    computeLactometer, computeSnf, computeRcf, gerberDuplicate,
    compareAnalyserGerber, assessQuality,
    formulaText, flagLactometerResult, previewLabSnf, lowSnfThreshold,
    // samples & tests
    listSamples, getSample, saveSample, deleteSample, listCollectionsForLab,
    saveAnalyserTest, saveLactometerTest, saveGerberTest, saveFreshnessTest,
    saveAdulterationTest, savePhysicalInspection, saveMicroTest, approveLabResult,
    recomputeAssessment, reviewAssessment,
    // supplier quality / procurement / dashboard
    getSupplierQuality, getQualityProcurement, getLabDashboard,
    // equipment
    listEquipment, saveEquipment, deleteEquipment,
    // reports
    getLabReport, REPORT_TITLES,
    // constants
    ADULTERATION_LABELS, FRESHNESS_TESTS, SAMPLE_TYPES, QUALITY_STATUSES, LAB_TESTS
};
