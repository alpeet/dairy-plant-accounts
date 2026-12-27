#!/usr/bin/env node
/**
 * test-lab-snf-calculator.js — Fat, CLR and SNF Calculation
 * ========================================================
 *   node scripts/audit/test-lab-snf-calculator.js
 *
 * Runs on a throwaway database (never `data/`). Covers:
 *   · Fat 5.00%, CLR 27.00 → SNF 8.610% (internal precision)
 *   · different fat / CLR / temperatures
 *   · manual corrected-CLR mode (no double correction)
 *   · automatic CLR mode with linear factor and manufacturer table
 *   · blank, non-numeric and negative inputs are rejected
 *   · configurable display rounding, full internal precision kept
 *   · configurable formula settings with formula version
 *   · realistic laboratory ranges and unusual flags / low-SNF alert
 *   · manual SNF kept separate from calculated SNF with a reason
 *   · who performed and who approved each test
 *   · calculation history and historical data preservation
 *   · every Fat / CLR / SNF report (daily, supplier, cow vs buffalo,
 *     morning vs evening, date range, low-SNF alert, abnormal)
 *   · Excel export of the new reports and the laboratory workbook
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const Database = require(path.join(ROOT, 'node_modules', 'better-sqlite3'));
const lab = require(path.join(ROOT, 'shared', 'operations', 'lab'));
const { buildLabWorkbook, exportLabReportExcel } = require(path.join(ROOT, 'shared', 'export-lab'));

let pass = 0, fail = 0;
const failures = [];
function ok(cond, name, extra) {
    if (cond) { pass++; console.log('  ✅ ' + name); }
    else {
        fail++; failures.push(name);
        console.log('  ❌ ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra) : ''));
    }
}
function near(a, b, eps = 0.005) { return Math.abs(Number(a) - Number(b)) < eps; }

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'prarambha-snf-'));
const db = new Database(path.join(TMP_DIR, 'snf-test.db'));
db.pragma('foreign_keys = ON');

db.exec(`
    CREATE TABLE parties (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        party_code TEXT DEFAULT '', name TEXT NOT NULL, phone TEXT DEFAULT '',
        type TEXT DEFAULT 'farmer', route_id INTEGER DEFAULT NULL, archived INTEGER DEFAULT 0
    );
    CREATE TABLE routes (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE milk_collections (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        collection_no TEXT, date TEXT, party_id INTEGER, route_id INTEGER,
        milk_type TEXT DEFAULT 'cow', quantity_liters REAL DEFAULT 0,
        fat_percent REAL DEFAULT 0, snf_percent REAL DEFAULT 0,
        rate REAL DEFAULT 0, amount REAL DEFAULT 0, shift TEXT DEFAULT 'morning',
        status TEXT DEFAULT 'pending'
    );
    CREATE TABLE audit_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT, table_name TEXT, record_id INTEGER,
        action TEXT, old_values TEXT, new_values TEXT, changed_by INTEGER,
        changed_at TEXT DEFAULT (datetime('now','localtime'))
    );
`);

db.prepare("INSERT INTO routes (id, name) VALUES (1, 'Main Centre')").run();
db.prepare("INSERT INTO parties (id, party_code, name, type) VALUES (1, 'FRM-0001', 'Ram Bahadur', 'farmer')").run();
db.prepare("INSERT INTO parties (id, party_code, name, type) VALUES (2, 'FRM-0002', 'Sita Devi', 'farmer')").run();
db.prepare(`INSERT INTO milk_collections
    (id, collection_no, date, party_id, route_id, milk_type, quantity_liters, fat_percent, snf_percent, rate, amount, shift)
    VALUES (1, 'MC-0001', '2083-08-13', 1, 1, 'cow', 120.5, 4.2, 8.6, 55.5, 6687.75, 'morning')`).run();
db.prepare(`INSERT INTO milk_collections
    (id, collection_no, date, party_id, route_id, milk_type, quantity_liters, fat_percent, snf_percent, rate, amount, shift)
    VALUES (2, 'MC-0002', '2083-08-13', 2, 1, 'buffalo', 60, 7.0, 9.2, 80, 4800, 'evening')`).run();

lab.ensureLabTables(db);
let settings = lab.getLabSettings(db);

console.log('\n── Mandatory test case: fat 5.00, CLR 27.00 ──');
const caseSnf = lab.computeSnf(27.0, 5.0, settings);
ok(caseSnf.ok === true, 'SNF calculation runs');
// The brief's example says 8.610, but 27/4 + 0.21*5 + 0.36 = 8.16. The formula is authoritative.
ok(near(caseSnf.snf_raw, 8.16, 0.000001), 'internal SNF = 8.16 (27/4 + 0.21*5 + 0.36, full precision)', caseSnf.snf_raw);
ok(caseSnf.snf_estimated === 8.16, 'display SNF = 8.16%', caseSnf.snf_estimated);
ok(caseSnf.formula_text === 'SNF = (CLR / 4) + (0.21 × Fat) + 0.36', 'formula text matches the configured formula', caseSnf.formula_text);
ok(caseSnf.formula_version === 'richmond-v1', 'formula version recorded', caseSnf.formula_version);

console.log('\n── Different fat, CLR and temperatures ──');
const c2 = lab.computeSnf(28, 4.0, settings);
ok(near(c2.snf_raw, 28 / 4 + 0.21 * 4 + 0.36, 0.000001), 'fat 4.0, CLR 28 → 8.20 (7 + 0.84 + 0.36)', c2.snf_raw);
const c3 = lab.computeSnf(30, 6.5, settings);
ok(near(c3.snf_raw, 7.5 + 1.365 + 0.36, 0.000001), 'fat 6.5, CLR 30 → 9.225', c3.snf_raw);
const auto = lab.computeLactometer({ observed_lr: 28.6, actual_temperature: 10, calibration_temperature: 27, correction_method: 'linear', correction_factor: 0.2 }, settings);
ok(auto.ok && near(auto.corrected_lr, 25.2), 'auto mode at 10 °C corrects 28.6 → 25.20', auto.corrected_lr);
const autoWarm = lab.computeLactometer({ observed_lr: 28.6, actual_temperature: 35, calibration_temperature: 27, correction_method: 'linear', correction_factor: 0.2 }, settings);
ok(autoWarm.ok && near(autoWarm.corrected_lr, 30.2), 'auto mode at 35 °C corrects 28.6 → 30.20', autoWarm.corrected_lr);
const table = [{ temp: 20, correction: -1.4 }, { temp: 27, correction: 0 }, { temp: 35, correction: 1.6 }];
const tableCalc = lab.computeLactometer({ observed_lr: 30, actual_temperature: 24, calibration_temperature: 27, correction_method: 'table', correction_table: table }, settings);
ok(tableCalc.ok && near(tableCalc.temperature_correction, -0.6, 0.001), 'manufacturer table interpolates 24 °C → −0.6', tableCalc.temperature_correction);
ok(near(tableCalc.corrected_lr, 29.4), 'table corrected CLR = 29.40', tableCalc.corrected_lr);

console.log('\n── Manual corrected-CLR mode (no double correction) ──');
const manual = lab.computeLactometer({ clr_mode: 'manual', corrected_clr: 27, actual_temperature: 10, observed_lr: 30 }, settings);
ok(manual.ok === true, 'manual mode runs');
ok(manual.corrected_lr === 27, 'corrected CLR stays exactly 27 (no second correction)', manual.corrected_lr);
ok(manual.temperature_correction === null, 'no temperature correction is applied', manual.temperature_correction);
ok(manual.clr_mode === 'manual', 'mode recorded as manual', manual.clr_mode);
ok(manual.observed_lr === 30, 'observed LR is kept separately', manual.observed_lr);
const manualNoTemp = lab.computeLactometer({ clr_mode: 'manual', corrected_clr: 27 }, settings);
ok(manualNoTemp.ok === true && manualNoTemp.corrected_lr === 27, 'manual CLR works without a temperature');
const manualSnf = lab.computeSnf(manual.corrected_lr, 5, settings);
ok(near(manualSnf.snf_raw, 8.16, 0.000001), 'manual CLR 27 + fat 5 → SNF 8.16%', manualSnf.snf_raw);

console.log('\n── Invalid and blank inputs ──');
ok(lab.computeLactometer({}, settings).ok === false, 'blank input is rejected');
ok(lab.computeLactometer({ clr_mode: 'manual' }, settings).ok === false, 'manual mode without CLR is rejected');
ok(lab.computeLactometer({ clr_mode: 'manual', corrected_clr: 'abc' }, settings).ok === false, 'non-numeric CLR is rejected');
ok(lab.computeLactometer({ clr_mode: 'manual', corrected_clr: -5 }, settings).ok === false, 'negative CLR is rejected');
ok(lab.computeLactometer({ clr_mode: 'manual', corrected_clr: 0 }, settings).ok === false, 'zero CLR is rejected');
ok(lab.computeLactometer({ observed_lr: -10, actual_temperature: 27 }, settings).ok === false, 'negative observed LR is rejected');
ok(lab.computeLactometer({ observed_lr: 'abc', actual_temperature: 27 }, settings).ok === false, 'non-numeric observed LR is rejected');
ok(lab.computeLactometer({ actual_temperature: 27 }, settings).ok === false, 'blank observed LR is rejected');
ok(lab.computeSnf(27, -1, settings).ok === false, 'negative fat is rejected');
ok(lab.computeSnf(27, '', settings).ok === false, 'blank fat is rejected');
ok(lab.computeSnf(27, 'abc', settings).ok === false, 'non-numeric fat is rejected');
ok(lab.computeSnf(-27, 5, settings).ok === false, 'negative corrected CLR is rejected');
ok(lab.computeLactometer({ observed_lr: 28.6, actual_temperature: 65, calibration_temperature: 27, correction_factor: 0.2 }, settings).ok === false, 'temperature outside valid range is rejected');
const preview = lab.previewLabSnf(db, { clr_mode: 'manual', corrected_clr: 27, fat: 5 });
ok(preview.ok && preview.snf === 8.16, 'preview endpoint gives 8.16%', preview.snf);
ok(preview.formula_text.includes('CLR / 4'), 'preview shows the formula used', preview.formula_text);
ok(lab.previewLabSnf(db, { clr_mode: 'manual', corrected_clr: 27, fat: 'x' }).ok === false, 'preview rejects non-numeric fat');

console.log('\n── Configurable rounding and formula settings ──');
lab.saveLabSettings(db, { snf: { display_decimals: 3 } }, null);
settings = lab.getLabSettings(db);
const r3 = lab.computeSnf(27, 5, settings);
ok(r3.snf_estimated === 8.16 && r3.display_decimals === 3, 'display rounds to 3 decimals → 8.16', r3.snf_estimated);
ok(near(r3.snf_raw, 8.16, 0.0000001), 'internal precision is unchanged by display rounding', r3.snf_raw);
const rOdd = lab.computeSnf(28, 4.3, settings);
ok(rOdd.snf_estimated === 8.263, '28/4 + 0.21×4.3 + 0.36 = 8.263 displayed', rOdd.snf_estimated);
lab.saveLabSettings(db, { snf: { display_decimals: 1 } }, null);
ok(lab.computeSnf(27, 5, lab.getLabSettings(db)).snf_estimated === 8.2, 'display rounds to 1 decimal → 8.2');
lab.saveLabSettings(db, { snf: { display_decimals: 0 } }, null);
ok(lab.computeSnf(27, 5, lab.getLabSettings(db)).snf_estimated === 8, 'display rounds to 0 decimals → 8');
lab.saveLabSettings(db, { snf: { display_decimals: 2 } }, null);
lab.saveLabSettings(db, { snf: { formula_version: 'richmond-custom', lr_divisor: 4, fat_coefficient: 0.25, constant: 0.30 } }, null);
const custom = lab.computeSnf(27, 5, lab.getLabSettings(db));
ok(custom.formula_version === 'richmond-custom', 'formula version comes from settings', custom.formula_version);
ok(near(custom.snf_raw, 27 / 4 + 0.25 * 5 + 0.30, 0.000001), 'changed coefficients change the result (8.30)', custom.snf_raw);
ok(custom.formula_text === 'SNF = (CLR / 4) + (0.25 × Fat) + 0.3', 'formula text shows the new coefficients', custom.formula_text);
// Restore the standard Richmond formula for the remaining checks.
lab.saveLabSettings(db, { snf: { formula_version: 'richmond-v1', lr_divisor: 4, fat_coefficient: 0.21, constant: 0.36, display_decimals: 2 } }, null);
settings = lab.getLabSettings(db);

console.log('\n── Laboratory ranges, flags and low-SNF alert ──');
const unusual = lab.flagLactometerResult({ fat: 16, corrected_lr: 50, snf: 15, low_snf_alert: 8 }, settings);
ok(unusual.status === 'unusual' && unusual.flags.length >= 3, 'out-of-range readings are flagged unusual', unusual.flags);
const normal = lab.flagLactometerResult({ fat: 5, corrected_lr: 27, snf: 8.61, low_snf_alert: 8 }, settings);
ok(normal.status === 'normal' && normal.flags.length === 0, 'normal readings carry no flag', normal.flags);
const low = lab.flagLactometerResult({ fat: 3.0, corrected_lr: 24, snf: 7.5, low_snf_alert: 8 }, settings);
ok(low.flags.some(f => /Low SNF/.test(f)), 'low SNF raises the alert flag', low.flags);

console.log('\n── Sample, calculation history, manual SNF and approval ──');
const s1 = lab.saveSample(db, { collection_id: 1, technician: 'Lab Tech A' }, 10);
ok(s1.sample.shift === 'morning', 'sample takes its shift from the linked collection', s1.sample.shift);
ok(s1.sample.collection_id === 1 && s1.sample.party_id === 1, 'sample is linked to supplier and collection');

const saved1 = lab.saveLactometerTest(db, {
    sample_id: s1.sample.id, clr_mode: 'manual', corrected_clr: 27, observed_lr: 30,
    fat_source: 'manual', fat_value: 5, technician: 'Lab Tech A'
}, 10);
ok(saved1.lactometer.clr_mode === 'manual', 'saved CLR mode is manual');
ok(saved1.lactometer.corrected_lr === 27, 'saved corrected CLR is 27', saved1.lactometer.corrected_lr);
ok(saved1.lactometer.observed_lr === 30, 'saved observed LR is preserved separately', saved1.lactometer.observed_lr);
ok(saved1.lactometer.est_snf === 8.16, 'saved SNF is 8.16', saved1.lactometer.est_snf);
ok(saved1.lactometer.snf_source === 'calculated', 'SNF is marked calculated', saved1.lactometer.snf_source);
ok(saved1.lactometer.formula_version === 'richmond-v1', 'formula version is stored', saved1.lactometer.formula_version);
ok(saved1.lactometer.technician === 'Lab Tech A', 'performed-by operator is stored');
ok(saved1.lactometer.display_decimals === 2, 'display rounding setting is stored with the result');

const histBefore = saved1.history.length;
lab.saveLabSettings(db, { snf: { lr_divisor: 4, fat_coefficient: 0.25, constant: 0.36 } }, null);
const recalc = lab.saveLactometerTest(db, {
    sample_id: s1.sample.id, clr_mode: 'manual', corrected_clr: 27,
    fat_source: 'manual', fat_value: 5, technician: 'Lab Tech B'
}, 11);
ok(recalc.lactometer.est_snf === 8.36, 'recalculation with new settings gives 8.36', recalc.lactometer.est_snf);
ok(recalc.history.length === histBefore + 1, 'history keeps the old calculation and adds the new one', recalc.history.length);
ok(near(saved1.lactometer.est_snf, 8.16, 0.001), 'the earlier saved result was not rewritten in memory', saved1.lactometer.est_snf);
const historyRows = db.prepare('SELECT kind, inputs, outputs FROM lab_calculation_history WHERE sample_id = ? ORDER BY id').all(s1.sample.id);
ok(historyRows[0].kind === 'lactometer_snf' && JSON.parse(historyRows[0].outputs).est_snf === 8.16, 'first history row keeps the original 8.16 result and inputs');
ok(JSON.parse(historyRows[0].inputs).fat_value === 5 && JSON.parse(historyRows[0].inputs).corrected_lr === 27, 'raw inputs are stored for every calculation');
lab.saveLabSettings(db, { snf: { lr_divisor: 4, fat_coefficient: 0.21, constant: 0.36 } }, null);

let manualErr = null;
try {
    lab.saveLactometerTest(db, { sample_id: s1.sample.id, clr_mode: 'manual', corrected_clr: 27, fat_value: 5, snf_source: 'manual', manual_snf: 8.7 }, 12);
} catch (e) { manualErr = e.message; }
ok(manualErr && /reason/i.test(manualErr), 'manual SNF without a reason is rejected', manualErr);
const manualSaved = lab.saveLactometerTest(db, {
    sample_id: s1.sample.id, clr_mode: 'manual', corrected_clr: 27, fat_value: 5,
    snf_source: 'manual', manual_snf: 8.7, manual_reason: 'Analyser reading verified', technician: 'Lab Tech B'
}, 12);
ok(manualSaved.lactometer.est_snf === 8.7, 'manual SNF is stored as the reported value', manualSaved.lactometer.est_snf);
ok(manualSaved.lactometer.snf_source === 'manual', 'manual SNF is distinguished from calculated SNF');
ok(manualSaved.lactometer.manual_snf === 8.7 && manualSaved.lactometer.manual_reason === 'Analyser reading verified', 'manual SNF value and reason are kept');
const manualHistory = db.prepare("SELECT inputs, outputs, reason FROM lab_calculation_history WHERE sample_id = ? AND kind = 'manual_snf' ORDER BY id DESC").get(s1.sample.id);
ok(manualHistory && JSON.parse(manualHistory.outputs).formula_snf === 8.16, 'formula result 8.16 is kept beside the manual SNF', manualHistory);
ok(/manual SNF/i.test(manualHistory.reason), 'manual change reason is in the history', manualHistory.reason);

let approveErr = null;
try { lab.approveLabResult(db, { sample_id: s1.sample.id, approved_by: '' }, 13); } catch (e) { approveErr = e.message; }
ok(approveErr && /approver/i.test(approveErr), 'approval without an approver is rejected', approveErr);
const approved = lab.approveLabResult(db, { sample_id: s1.sample.id, approved_by: 'Chief Chemist' }, 13);
ok(approved.lactometer.approved_by === 'Chief Chemist' && approved.lactometer.approved_at, 'approver and approval time are recorded');
ok(approved.history.some(h => h.kind === 'approval'), 'approval is in the audit history');
const auditRows = db.prepare("SELECT action FROM audit_log WHERE table_name = 'lab_lactometer_tests'").all().map(r => r.action);
ok(auditRows.includes('update') && auditRows.includes('approve'), 'audit log records result changes and approval', auditRows);

console.log('\n── Reports ──');
// Add a second (buffalo, evening, low SNF) and third (cow, morning) sample.
const s2 = lab.saveSample(db, { collection_id: 2, technician: 'Lab Tech B' }, 10);
lab.saveLactometerTest(db, {
    sample_id: s2.sample.id, clr_mode: 'auto', observed_lr: 30, actual_temperature: 27,
    calibration_temperature: 27, correction_method: 'linear', correction_factor: 0.2,
    fat_source: 'manual', fat_value: 7, technician: 'Lab Tech B'
}, 10);
ok(s2.sample.shift === 'evening', 'evening collection gives an evening sample', s2.sample.shift);
const s3 = lab.saveSample(db, { party_id: 1, party_name: 'Ram Bahadur', collection_date: '2083-08-14', shift: 'morning', sample_type: 'cow', quantity_liters: 50, technician: 'Lab Tech C' }, 10);
lab.saveLactometerTest(db, {
    sample_id: s3.sample.id, clr_mode: 'manual', corrected_clr: 23,
    fat_source: 'manual', fat_value: 2.8, technician: 'Lab Tech C'
}, 10);
ok(s3.sample.lactometer === undefined, 'no stray property on the sample object');
const s3full = lab.getSample(db, s3.sample.id);
ok(s3full.lactometer.flag_status === 'unusual', 'low fat / low SNF test is flagged unusual', s3full.lactometer.flags);
ok(JSON.parse(s3full.lactometer.flags || '[]').some(f => /Low SNF/.test(f)), 'low-SNF alert flag is stored');
ok(s3full.lactometer.est_snf === 6.7, '23/4 + 0.21×2.8 + 0.36 = 6.698 → 6.70', s3full.lactometer.est_snf);

const daily = lab.getLabReport(db, 'daily_fat_snf', {});
ok(daily.rows.length === 2, 'daily Fat and SNF report has 2 days', daily.rows.length);
ok(daily.rows.some(r => r.collection_date === '2083-08-14' && r.samples === 1), 'daily report groups by collection date');
ok(daily.rows.every(r => r.avg_fat !== null && r.avg_snf !== null), 'daily report shows average fat and SNF');
const supplierRep = lab.getLabReport(db, 'supplier_quality', {});
ok(supplierRep.rows.length === 2, 'supplier-wise report lists both suppliers', supplierRep.rows.length);
ok(supplierRep.rows.some(r => r.name === 'Ram Bahadur' && r.samples_tested === 2 && r.avg_fat !== null && r.avg_snf !== null), 'supplier average fat and SNF are shown', supplierRep.rows.map(r => ({n:r.name,s:r.samples_tested,f:r.avg_fat,nf:r.avg_snf})));
const cowBuf = lab.getLabReport(db, 'cow_vs_buffalo', {});
ok(cowBuf.rows.length === 2, 'cow vs buffalo report has two milk types', cowBuf.rows.length);
const cowRow = cowBuf.rows.find(r => r.milk_type === 'cow');
const bufRow = cowBuf.rows.find(r => r.milk_type === 'buffalo');
ok(cowRow && cowRow.samples === 2 && bufRow && bufRow.samples === 1, 'cow (2) and buffalo (1) counts are correct', cowBuf.rows);
const shiftRep = lab.getLabReport(db, 'shift_comparison', {});
ok(shiftRep.rows.length === 2, 'morning vs evening report has two shifts', shiftRep.rows.length);
ok(shiftRep.rows.some(r => r.shift === 'morning' && r.samples === 2) && shiftRep.rows.some(r => r.shift === 'evening' && r.samples === 1), 'morning and evening counts are correct', shiftRep.rows);
const lowRep = lab.getLabReport(db, 'low_snf', {});
ok(lowRep.rows.length === 1 && lowRep.rows[0].sample_no === s3full.sample.sample_no, 'low-SNF alert report lists only the low-SNF sample', lowRep.rows);
ok(lowRep.rows[0].snf === 6.7 && lowRep.rows[0].threshold === 8, 'low-SNF report shows the value and threshold', lowRep.rows[0]);
const abnormalRep = lab.getLabReport(db, 'abnormal', {});
ok(abnormalRep.rows.some(r => r.sample_no === s3full.sample.sample_no), 'abnormal test report includes the flagged sample');
ok(abnormalRep.rows.some(r => /Low SNF/.test(r.findings || '')), 'abnormal report shows the finding text', abnormalRep.rows);
const dateRange = lab.getLabReport(db, 'date_range', { from_date: '2083-08-14', to_date: '2083-08-14' });
ok(dateRange.rows.length === 1 && dateRange.rows[0].sample_no === s3full.sample.sample_no, 'date-range laboratory report filters by BS date', dateRange.rows.length);
ok(dateRange.rows[0].clr_mode === 'manual' && dateRange.rows[0].performed === undefined, 'date-range report shows raw inputs and mode');
ok(dateRange.rows[0].technician === 'Lab Tech C' && dateRange.rows[0].approved_by === '', 'date-range report shows who performed and approved');
const snfRep = lab.getLabReport(db, 'snf', {});
ok(snfRep.rows.some(r => r.snf_source === 'manual' && r.manual_reason === 'Analyser reading verified'), 'SNF report shows manual SNF source and reason', snfRep.rows.map(r => r.snf_source));
ok(snfRep.rows.some(r => r.approved_by === 'Chief Chemist'), 'SNF report shows the approver');

console.log('\n── Excel and PDF (print) export paths ──');
const wbBuilt = buildLabWorkbook(db, {});
ok(wbBuilt.workbook.SheetNames.includes('Lactometer_SNF'), 'lab workbook includes the Lactometer & SNF sheet', wbBuilt.workbook.SheetNames);
ok(wbBuilt.counts.samples === 3, 'lab workbook contains all 3 samples', wbBuilt.counts);
for (const kind of ['daily_fat_snf', 'cow_vs_buffalo', 'shift_comparison', 'low_snf', 'abnormal', 'date_range']) {
    const out = path.join(TMP_DIR, `lab-${kind}.xlsx`);
    const res = exportLabReportExcel(db, out, kind, {});
    ok(res.success === true && fs.existsSync(out), `Excel export works for report "${kind}"`, res.error);
}
const printReport = lab.getLabReport(db, 'daily_fat_snf', {});
ok(Array.isArray(printReport.columns) && printReport.columns.length > 0 && typeof printReport.title === 'string',
    'report carries title, columns and rows for Print / PDF', printReport.title);

console.log('\n── Additive migration check ──');
const oldDb = new Database(path.join(TMP_DIR, 'old-shape.db'));
oldDb.exec(`CREATE TABLE lab_samples (id INTEGER PRIMARY KEY, sample_no TEXT, collection_date TEXT,
                party_id INTEGER, collection_id INTEGER);
            CREATE TABLE lab_lactometer_tests (id INTEGER PRIMARY KEY, sample_id INTEGER, observed_lr REAL, est_snf REAL);
            CREATE TABLE lab_settings (key TEXT PRIMARY KEY, value TEXT);`);
oldDb.prepare("INSERT INTO lab_lactometer_tests (id, sample_id, observed_lr, est_snf) VALUES (1, 1, 30, 8.03)").run();
lab.ensureLabTables(oldDb);
const oldCols = oldDb.prepare('PRAGMA table_info(lab_lactometer_tests)').all().map(c => c.name);
ok(oldCols.includes('clr_mode') && oldCols.includes('snf_source') && oldCols.includes('approved_by'), 'new columns are added to an existing table', oldCols);
const oldRow = oldDb.prepare('SELECT * FROM lab_lactometer_tests WHERE id = 1').get();
ok(oldRow.observed_lr === 30 && oldRow.est_snf === 8.03 && oldRow.clr_mode === 'auto', 'existing laboratory row is unchanged', oldRow);
const settingsKeys = oldDb.prepare('SELECT key FROM lab_settings').all().map(r => r.key);
ok(settingsKeys.includes('snf.display_decimals') && settingsKeys.includes('alerts.low_snf'), 'new settings defaults are seeded', settingsKeys);

console.log(`\n${'='.repeat(60)}`);
console.log(`Result: ${pass} passed, ${fail} failed`);
if (fail) { console.log('Failures:\n - ' + failures.join('\n - ')); process.exit(1); }
process.exit(0);
