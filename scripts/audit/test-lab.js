#!/usr/bin/env node
/**
 * test-lab.js — Milk Quality Control & Laboratory
 * ===============================================
 *   node scripts/audit/test-lab.js
 *
 * Runs on a throwaway database (never `data/`). Covers:
 *   · the mandatory SNF test case: LR 28.6, 10 °C, 27 °C calibration, 0.2
 *     factor, 6.5% fat → corrected LR 25.20, SNF 8.03%, TS 14.53%, SG 1.0252
 *   · no correction without a temperature / outside the validated range
 *   · a manufacturer correction table (interpolation and range rejection)
 *   · measured analyser SNF kept separate from estimated SNF
 *   · Gerber duplicate average, difference and tolerance verdict
 *   · analyser vs Gerber comparison statuses
 *   · RCF from radius and RPM
 *   · sample → collection linking (supplier taken from the collection)
 *   · freshness failures, adulteration screening holding (never auto-rejecting)
 *   · the quality assessment and its review
 *   · calculation history preserving the inputs and formula version
 *   · supplier quality aggregation and every laboratory report
 *   · the supplier quality comparison charts on the printed report and in the
 *     Excel export (four native Excel charts, same titles and figures)
 *   · the Excel workbook carrying the laboratory sheets
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const Database = require(path.join(ROOT, 'node_modules', 'better-sqlite3'));
const lab = require(path.join(ROOT, 'shared', 'operations', 'lab'));
const { buildLabWorkbook } = require(path.join(ROOT, 'shared', 'export-lab'));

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

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'prarambha-lab-'));
const db = new Database(path.join(TMP_DIR, 'lab-test.db'));
db.pragma('foreign_keys = ON');

db.exec(`
    CREATE TABLE parties (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        party_code TEXT DEFAULT '',
        name TEXT NOT NULL,
        phone TEXT DEFAULT '',
        type TEXT DEFAULT 'farmer',
        route_id INTEGER DEFAULT NULL,
        archived INTEGER DEFAULT 0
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
db.prepare(`INSERT INTO milk_collections
    (id, collection_no, date, party_id, route_id, milk_type, quantity_liters, fat_percent, snf_percent, rate, amount)
    VALUES (1, 'MC-0001', '2083-08-13', 1, 1, 'cow', 120.5, 4.2, 8.6, 55.5, 6687.75)`).run();

lab.ensureLabTables(db);
const settings = lab.getLabSettings(db);

console.log('\n── Mandatory lactometer / SNF test case ──');
const lacto = lab.computeLactometer({
    observed_lr: 28.6, actual_temperature: 10, calibration_temperature: 27,
    correction_method: 'linear', correction_factor: 0.2
}, settings);
ok(lacto.ok === true, 'calculation runs with a temperature and a factor', lacto.error);
ok(near(lacto.temperature_difference, -17), 'temperature difference = 10 − 27 = −17', lacto.temperature_difference);
ok(near(lacto.temperature_correction, -3.4), 'temperature correction = −17 × 0.2 = −3.4', lacto.temperature_correction);
ok(near(lacto.corrected_lr, 25.2), 'corrected LR = 25.20', lacto.corrected_lr);

const snf = lab.computeSnf(lacto.corrected_lr, 6.5, settings);
ok(snf.ok === true, 'Richmond SNF calculates');
ok(near(snf.snf_raw, 8.025, 0.0001), 'SNF raw = 6.3 + 1.365 + 0.36 = 8.025', snf.snf_raw);
ok(near(snf.snf_estimated, 8.03), 'estimated SNF rounds to 8.03%', snf.snf_estimated);
ok(near(snf.total_solids, 14.53), 'total solids = 14.53%', snf.total_solids);
ok(near(snf.specific_gravity, 1.0252, 0.00005), 'specific gravity = 1.0252', snf.specific_gravity);
ok(snf.formula_version === 'richmond-v1', 'formula version recorded', snf.formula_version);

console.log('\n── Invalid / missing inputs ──');
ok(lab.computeLactometer({ observed_lr: 28.6 }, settings).ok === false, 'no correction without a temperature');
ok(/temperature is required/i.test(lab.computeLactometer({ observed_lr: 28.6 }, settings).error || ''), 'missing temperature is explained');
const outOfRange = lab.computeLactometer({ observed_lr: 28.6, actual_temperature: 65, calibration_temperature: 27, correction_factor: 0.2 }, settings);
ok(outOfRange.ok === false && outOfRange.corrected_lr === null, 'temperature outside the validated range yields no corrected LR');
ok(lab.computeLactometer({ actual_temperature: 10, calibration_temperature: 27, correction_factor: 0.2 }, settings).ok === false, 'missing observed LR is rejected');
ok(lab.computeSnf(null, 6.5, settings).ok === false, 'SNF without a corrected LR is refused');
ok(lab.computeSnf(25.2, null, settings).ok === false, 'SNF without fat is refused');

console.log('\n── Manufacturer correction table ──');
const table = [{ temp: 20, correction: -1.4 }, { temp: 27, correction: 0 }, { temp: 35, correction: 1.6 }];
const tableCalc = lab.computeLactometer({
    observed_lr: 30, actual_temperature: 24, calibration_temperature: 27,
    correction_method: 'table', correction_table: table
}, settings);
ok(tableCalc.ok === true, 'table method runs inside the table range', tableCalc.error);
ok(near(tableCalc.temperature_correction, -0.6, 0.001), 'table interpolation: 24 °C → −0.6', tableCalc.temperature_correction);
const tableOutside = lab.computeLactometer({
    observed_lr: 30, actual_temperature: 45, calibration_temperature: 27,
    correction_method: 'table', correction_table: table
}, settings);
ok(tableOutside.ok === false && tableOutside.corrected_lr === null, 'temperature outside the table is refused');

console.log('\n── Other instrument calculations ──');
ok(near(lab.computeRcf(15, 3000), 1509.3, 0.5), 'RCF(15 cm, 3000 RPM) ≈ 1509', lab.computeRcf(15, 3000));
ok(lab.computeRcf(null, 3000) === null, 'RCF without a radius is not invented');
const dupOk = lab.gerberDuplicate(6.5, 6.45, 0.1);
ok(near(dupOk.average_fat, 6.48, 0.02), 'duplicate average = (6.50 + 6.45) / 2', dupOk.average_fat);
ok(dupOk.exceeds_tolerance === false, 'difference inside tolerance is not flagged');
const dupBad = lab.gerberDuplicate(6.5, 6.2, 0.1);
ok(dupBad.exceeds_tolerance === true, 'difference beyond tolerance recommends a repeat test');
ok(lab.compareAnalyserGerber(6.5, 6.4, settings).status === 'Within Tolerance', '0.10 pp difference is within tolerance');
ok(lab.compareAnalyserGerber(6.5, 6.7, settings).status === 'Warning', '0.20 pp difference is a warning');
ok(lab.compareAnalyserGerber(6.5, 6.8, settings).status === 'Repeat Test', '0.30 pp difference asks for a repeat test');
ok(lab.compareAnalyserGerber(6.5, 8.5, settings).status === 'Instrument Verification Required', '2.0 pp difference requires instrument verification');
ok(lab.compareAnalyserGerber(null, 6.4, settings).status === 'Not Available', 'no comparison without both fats');

console.log('\n── Sample creation and collection linking ──');
const created = lab.saveSample(db, {
    collection_id: 1, collection_time: '06:30', sample_temperature: 12,
    testing_date: '2083-08-13', technician: 'Sita'
}, 1);
ok(created.sample.sample_no === 'LAB-000001', 'sample number is generated automatically', created.sample.sample_no);
ok(created.sample.party_id === 1, 'sample takes the supplier from the collection');
ok(created.sample.party_name === 'Ram Bahadur', 'supplier name copied from the collection');
ok(created.sample.quantity_liters === 120.5, 'quantity copied from the collection');
ok(created.sample.sample_type === 'cow', 'milk type copied from the collection');
ok(created.sample.route_id === 1, 'collection centre copied from the collection');

let missingDate = null;
try { lab.saveSample(db, { party_name: 'X' }, 1); } catch (e) { missingDate = e.message; }
ok(/collection date is required/i.test(missingDate || ''), 'a sample without a collection date is refused');

console.log('\n── Analyser entry keeps measured and estimated SNF apart ──');
let state = lab.saveAnalyserTest(db, {
    sample_id: created.sample.id, instrument_model: 'Lactoscan', instrument_id: 'AN-01',
    fat: 6.5, snf: 8.9, temperature: 20
}, 1);
ok(state.analyser.fat === 6.5 && state.analyser.snf === 8.9, 'analyser fat and measured SNF stored');
ok(state.analyser.protein === null && state.analyser.lactose === null, 'readings the analyser did not display stay blank');

console.log('\n── Lactometer saved from the analyser fat ──');
state = lab.saveLactometerTest(db, {
    sample_id: created.sample.id, observed_lr: 28.6, actual_temperature: 10,
    calibration_temperature: 27, correction_method: 'linear', correction_factor: 0.2,
    fat_source: 'analyser', technician: 'Sita'
}, 1);
ok(near(state.lactometer.corrected_lr, 25.2), 'stored corrected LR = 25.20', state.lactometer.corrected_lr);
ok(near(state.lactometer.est_snf, 8.03), 'stored estimated SNF = 8.03%', state.lactometer.est_snf);
ok(near(state.lactometer.total_solids, 14.53), 'stored total solids = 14.53%', state.lactometer.total_solids);
ok(near(state.lactometer.specific_gravity, 1.0252, 0.00005), 'stored specific gravity = 1.0252', state.lactometer.specific_gravity);
ok(state.lactometer.fat_source === 'analyser' && state.lactometer.fat_value === 6.5, 'fat source and value recorded');
ok(state.lactometer.formula_version === 'richmond-v1', 'formula version stored with the result');
ok(state.analyser.snf === 8.9 && state.lactometer.est_snf === 8.03, 'measured SNF and estimated SNF remain separate');
let noTemp = null;
try {
    lab.saveLactometerTest(db, { sample_id: created.sample.id, observed_lr: 28.6, fat_source: 'manual', fat_value: 6.5 }, 1);
} catch (e) { noTemp = e.message; }
ok(/temperature is required/i.test(noTemp || ''), 'saving without a temperature is refused');

console.log('\n── Gerber test and duplicate check ──');
state = lab.saveGerberTest(db, {
    sample_id: created.sample.id, machine_id: 1, butyrometer_id: 'B-07',
    butyrometer_count: 2, butyrometer_type: '0–8%', milk_temperature: 20,
    milk_volume_ml: 11, acid_ml: 10, amyl_alcohol_ml: 1,
    rpm: 3000, rotor_radius_cm: 15, duration_min: 5,
    water_bath_temperature: 65, water_bath_minutes: 5,
    reading_1: 6.5, reading_2: 6.45, technician: 'Sita'
}, 1);
ok(near(state.gerber.average_fat, 6.48, 0.02), 'Gerber duplicate average stored', state.gerber.average_fat);
ok(near(state.gerber.difference, 0.05), 'duplicate difference stored', state.gerber.difference);
ok(state.gerber.duplicate_flag === 0, 'difference inside tolerance is not flagged');
ok(near(state.gerber.rcf, 1509.3, 0.5), 'RCF stored from radius and RPM', state.gerber.rcf);
state = lab.saveGerberTest(db, {
    sample_id: created.sample.id, reading_1: 6.5, reading_2: 6.1, duplicate_tolerance: 0.1
}, 1);
ok(state.gerber.duplicate_flag === 1, 'difference beyond tolerance flags a repeat test');

console.log('\n── Freshness, adulteration and assessment ──');
state = lab.saveFreshnessTest(db, {
    sample_id: created.sample.id, test_type: 'alcohol', result: 'negative',
    sample_volume_ml: 5, alcohol_percent: 68, alcohol_volume_ml: 5, technician: 'Sita'
}, 1);
ok(state.freshness.find(f => f.test_type === 'alcohol').result === 'negative', 'alcohol test saved');
state = lab.saveFreshnessTest(db, { sample_id: created.sample.id, test_type: 'cob', result: 'pass' }, 1);
state = lab.saveFreshnessTest(db, { sample_id: created.sample.id, test_type: 'ph', measured_ph: 6.7, result: 'pass' }, 1);
state = lab.saveFreshnessTest(db, {
    sample_id: created.sample.id, test_type: 'acidity', titration_ml: 1.6,
    normality: 0.1, sample_volume_ml: 9, result: 'pass'
}, 1);
const acidity = state.freshness.find(f => f.test_type === 'acidity');
ok(near(acidity.acidity_value, 0.16, 0.01), 'acidity calculated from the titration', acidity.acidity_value);
ok(state.assessment.adulteration_status === 'not_tested', 'adulteration not tested is reported honestly');

state = lab.saveAdulterationTest(db, {
    sample_id: created.sample.id, test_type: 'starch', method: 'Iodine',
    reagent: 'Iodine solution', result: 'positive'
}, 1);
ok(state.assessment.adulteration_status === 'hold', 'a positive screen holds the sample');
ok(state.assessment.final_status === 'hold', 'a positive screen never auto-rejects', state.assessment.final_status);
ok((state.assessment.reasons || []).some(r => /confirm with a validated method/i.test(r.message)), 'the reason explains confirmation is required');

state = lab.saveAdulterationTest(db, { sample_id: created.sample.id, test_type: 'starch', result: 'negative' }, 1);
ok(state.assessment.adulteration_status === 'ok', 'a negative screen clears the hold', { adult: state.assessment.adulteration_status, final: state.assessment.final_status, rows: state.adulteration });

state = lab.savePhysicalInspection(db, {
    sample_id: created.sample.id, colour: 'Normal white', smell: 'Normal',
    appearance: 'Normal', status: 'normal'
}, 1);
ok(state.assessment.physical_status === 'ok', 'normal physical inspection recorded');

state = lab.saveMicroTest(db, { sample_id: created.sample.id, result: 'not_tested' }, 1);
ok(state.assessment.micro_status === 'not_tested', 'microbiology ignored until a valid result exists');

state = lab.saveFreshnessTest(db, { sample_id: created.sample.id, test_type: 'alcohol', result: 'positive' }, 1);
ok(state.assessment.freshness_status === 'reject', 'a positive alcohol test rejects');
ok(state.assessment.final_status === 'rejected', 'final status is rejected', state.assessment.final_status);
state = lab.saveFreshnessTest(db, { sample_id: created.sample.id, test_type: 'alcohol', result: 'negative' }, 1);
ok(state.assessment.final_status !== 'rejected', 'clearing the failure clears the rejection', state.assessment.final_status);

console.log('\n── Composition limits ──');
state = lab.saveAnalyserTest(db, { sample_id: created.sample.id, fat: 2.0, snf: 7.0 }, 1);
ok(state.assessment.composition_status === 'reject', 'fat/SNF below the configured minimum rejects');
ok((state.assessment.reasons || []).some(r => /below the configured minimum/i.test(r.message)), 'the composition reason names the limit');
state = lab.saveAnalyserTest(db, { sample_id: created.sample.id, fat: 6.5, snf: 8.9 }, 1);
ok(state.assessment.composition_status === 'ok', 'composition passes after a valid reading');

console.log('\n── Review and audit trail ──');
state = lab.reviewAssessment(db, {
    sample_id: created.sample.id, decision: 'approved',
    reviewed_by: 'Lab In-charge', note: 'Confirmed by plate count'
}, 1);
ok(state.assessment.approval_status === 'approved', 'approval recorded');
ok(state.assessment.reviewed_by === 'Lab In-charge', 'reviewer recorded');
ok(['accepted', 'accepted_with_warning'].includes(state.sample.quality_status), 'approved sample carries the assessed status', { quality: state.sample.quality_status, assessment: state.assessment });
const history = db.prepare('SELECT * FROM lab_calculation_history WHERE sample_id = ? ORDER BY id').all(created.sample.id);
ok(history.length >= 2, 'every calculation leaves history rows', history.length);
const firstLacto = history.find(h => h.kind === 'lactometer_snf');
ok(!!firstLacto && /25\.2/.test(firstLacto.outputs), 'history preserves the computed corrected LR', firstLacto && firstLacto.outputs);
ok(!!firstLacto && /28\.6/.test(firstLacto.inputs), 'history preserves the original observed LR');
const audits = db.prepare("SELECT * FROM audit_log WHERE table_name LIKE 'lab_%'").all();
ok(audits.length > 0, 'laboratory changes are written to the audit log', audits.length);

console.log('\n── Reproducibility after a settings change ──');
const newSettings = lab.saveLabSettings(db, { snf: { formula_version: 'richmond-v2', constant: 0.40 } }, 1);
ok(newSettings.snf.formula_version === 'richmond-v2', 'formula version can be changed');
const recalculated = lab.saveLactometerTest(db, {
    sample_id: created.sample.id, observed_lr: 28.6, actual_temperature: 10,
    calibration_temperature: 27, correction_method: 'linear', correction_factor: 0.2,
    fat_source: 'manual', fat_value: 6.5
}, 1);
ok(near(recalculated.lactometer.est_snf, 8.07, 0.01), 'new coefficients are applied to a new calculation', recalculated.lactometer.est_snf);
const oldRows = db.prepare("SELECT * FROM lab_calculation_history WHERE sample_id = ? AND kind = 'lactometer_snf' ORDER BY id").all(created.sample.id);
ok(oldRows.some(r => /8\.03/.test(r.outputs)) && oldRows.some(r => /8\.07/.test(r.outputs)), 'the old result survives beside the new one');
ok(recalculated.lactometer.formula_version === 'richmond-v2', 'the new result carries the new formula version');

console.log('\n── Supplier quality and reports ──');
const quality = lab.getSupplierQuality(db, { from_date: '2083-08-01', to_date: '2083-08-31' });
ok(quality.suppliers.length === 1, 'one supplier in the period', quality.suppliers.length);
ok(quality.suppliers[0].samples_tested === 1, 'sample counted once');
ok(near(quality.suppliers[0].avg_gerber_fat, 6.3, 0.05), 'average Gerber fat aggregated', quality.suppliers[0].avg_gerber_fat);
ok(quality.suppliers[0].accepted_qty >= 0 && quality.suppliers[0].rejected_qty >= 0, 'accepted and rejected quantities reported');
const procurement = lab.getQualityProcurement(db, {});
ok(procurement.length === 1 && procurement[0].collection_no === 'MC-0001', 'procurement view links the collection', procurement.length);
ok(procurement[0].amount === 6687.75, 'procurement view reads the collection amount without changing it');

for (const kind of ['daily_quality', 'supplier_quality', 'gerber', 'comparison', 'snf', 'trend',
    'freshness', 'adulteration', 'rejected', 'equipment']) {
    const report = lab.getLabReport(db, kind, {});
    ok(!!report.title && Array.isArray(report.columns) && report.columns.length > 0,
        `report "${kind}" has a title and columns`);
}
const daily = lab.getLabReport(db, 'daily_quality', { from_date: '2083-08-13', to_date: '2083-08-13' });
ok(daily.rows.length === 1, 'daily report finds the sample', daily.rows.length);
ok(daily.rows[0].est_snf === 8.07, 'daily report carries the stored estimated SNF', daily.rows[0].est_snf);
ok(daily.rows[0].analyser_snf === 8.9, 'daily report keeps measured SNF separate', daily.rows[0].analyser_snf);
const empty = lab.getLabReport(db, 'daily_quality', { from_date: '2099-01-01', to_date: '2099-01-31' });
ok(empty.rows.length === 0, 'a date filter with no data returns no rows');

const equipment = lab.listEquipment(db);
ok(equipment.length === 1, 'seeded machine record exists');
ok(equipment[0].capacity === 12 && equipment[0].timer_min_minutes === 1 && equipment[0].timer_max_minutes === 5,
    'confirmed machine values seeded (12 tests, 1–5 min timer)');
ok(equipment[0].operating_rpm === null && equipment[0].rotor_radius_cm === null && equipment[0].rcf === null,
    'unverified RPM / radius / RCF are left empty, not invented');
ok(equipment[0].verified === 0, 'machine settings are flagged unverified');
const saved = lab.saveEquipment(db, {
    id: equipment[0].id, name: equipment[0].name, operating_rpm: 3000,
    rotor_radius_cm: 15, validated_duration_min: 5, verified: 1
}, 1);
ok(near(saved.rcf, 1509.3, 0.5), 'equipment RCF derived from verified settings', saved.rcf);

console.log('\n── Dashboard and workbook ──');
const dash = lab.getLabDashboard(db, {});
ok(dash.counts.total === 1, 'dashboard counts the sample', dash.counts.total);
ok(dash.counts.today >= 0, 'dashboard returns today\'s count');
const wb = buildLabWorkbook(db, {});
const sheetNames = wb.workbook.SheetNames;
for (const name of ['Samples', 'Analyser', 'Lactometer_SNF', 'Gerber', 'Freshness', 'Adulteration', 'Physical', 'Assessment']) {
    ok(sheetNames.includes(name), `workbook has the ${name} sheet`);
}
ok(wb.counts.samples === 1, 'workbook carries one sample row');

console.log('\n── Supplier quality comparison charts ──');
{
    const { exportLabReportExcel } = require(path.join(ROOT, 'shared', 'export-lab'));
    const { readZip } = require(path.join(ROOT, 'shared', 'xlsx-parts'));
    const XLSX = require(path.join(ROOT, 'node_modules', 'xlsx'));

    const out = path.join(TMP_DIR, 'supplier-quality.xlsx');
    const res = exportLabReportExcel(db, out, 'supplier_quality', { from_date: '2083-08-01', to_date: '2083-08-31' });
    ok(res.success && !res.chartError, 'supplier-quality export writes the workbook with its charts', res);
    ok(res.charts === 4, 'all four comparison charts are written', res.charts);

    const zip = readZip(fs.readFileSync(out));
    const chartParts = [...zip.entries.keys()].filter(n => /^xl\/charts\/chart\d+\.xml$/.test(n)).sort();
    ok(chartParts.length === 4, 'the package holds four chart parts', chartParts);
    const chartsXml = chartParts.map(n => zip.entries.get(n).data.toString('utf8'));
    const titles = ['Average fat % by supplier', 'Average SNF % by supplier',
        'Average fat — Gerber vs analyser', 'Average total solids % by supplier'];
    ok(titles.every((t, i) => chartsXml[i] && chartsXml[i].includes(t)),
        'the charts carry the screen titles in the screen order');
    ok(chartsXml.every(x => x.includes('<c:barDir val="bar"/>') && x.includes('<c:barChart>')),
        'every chart is a horizontal bar chart');
    ok(chartsXml.map(x => (x.match(/<c:ser>/g) || []).length).join(',') === '1,1,2,1',
        'Gerber vs analyser carries two series, the other charts one');
    ok(chartsXml[0].includes(`<c:v>${quality.suppliers[0].avg_fat}</c:v>`),
        'a bar is the aggregated figure the report shows, not a recount', quality.suppliers[0].avg_fat);

    const drawingParts = [...zip.entries.keys()].filter(n => /^xl\/drawings\/drawing\d+\.xml$/.test(n));
    ok(drawingParts.length === 1, 'one drawing anchors the charts', drawingParts);
    const drawingXml = zip.entries.get(drawingParts[0]).data.toString('utf8');
    ok((drawingXml.match(/<xdr:twoCellAnchor/g) || []).length === 4, 'four chart anchors on the sheet');
    const boxes = [...drawingXml.matchAll(/<xdr:from><xdr:col>(\d+)<\/xdr:col>[^]*?<xdr:row>(\d+)<\/xdr:row>[^]*?<xdr:to><xdr:col>(\d+)<\/xdr:col>[^]*?<xdr:row>(\d+)<\/xdr:row>/g)]
        .map(m => ({ c1: +m[1], r1: +m[2], c2: +m[3], r2: +m[4] }));
    ok(boxes.length === 4, 'every anchor has a from and a to cell', boxes.length);
    const overlaps = boxes.filter((a, i) => boxes.some((b, j) => i !== j
        && a.c1 <= b.c2 && b.c1 <= a.c2 && a.r1 <= b.r2 && b.r1 <= a.r2));
    ok(overlaps.length === 0, 'the four charts never overlap on the sheet', overlaps);
    ok(zip.entries.get('xl/workbook.xml').data.toString('utf8').includes('name="Charts"'),
        'the workbook has the Charts sheet');
    const typesXml = zip.entries.get('[Content_Types].xml').data.toString('utf8');
    ok(typesXml.includes('chart1.xml') && typesXml.includes('drawing1.xml'),
        'content types declare the new drawing and chart parts');

    const back = XLSX.readFile(out);
    ok(back.SheetNames.includes('Report') && back.SheetNames.includes('Charts'),
        'the workbook still reads back with both sheets', back.SheetNames);
    const chartRows = XLSX.utils.sheet_to_json(back.Sheets.Charts, { header: 1 });
    ok(chartRows.some(r => r[0] === 'Supplier') && chartRows.some(r => r[0] === quality.suppliers[0].name),
        'the Charts sheet still holds every supplier name');

    const plain = path.join(TMP_DIR, 'daily.xlsx');
    const daily = exportLabReportExcel(db, plain, 'daily_quality', {});
    ok(daily.success && daily.charts === 0, 'a report without comparison charts stays as it was', daily.charts);
    ok(![...readZip(fs.readFileSync(plain)).entries.keys()].some(n => /^xl\/charts\//.test(n)),
        'no chart parts are added to the other reports');
}

console.log('\n── Printed supplier quality report ──');
{
    const vm = require('vm');
    const sandbox = {
        console,
        window: {},
        document: {
            addEventListener: () => {},
            getElementById: () => ({
                value: '', innerHTML: '', style: {},
                classList: { add() {}, remove() {}, toggle() {} },
                querySelectorAll: () => []
            }),
            createElement: () => ({ style: {}, appendChild() {}, setAttribute() {}, remove() {} }),
            querySelectorAll: () => [],
            querySelector: () => null,
            body: { style: {} }
        },
        navigator: { language: 'en' },
        localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} }
    };
    vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'renderer/js/lab.js'), 'utf8'), sandbox, { filename: 'lab.js' });

    sandbox.__report = lab.getLabReport(db, 'supplier_quality', { from_date: '2083-08-01', to_date: '2083-08-31' });
    const html = vm.runInContext(
        '_labState.report = __report; _labState.reportKind = "supplier_quality"; labReportPrintHtml()', sandbox);
    ok(html.includes('Supplier quality comparison'), 'the printed report has the comparison section');
    for (const title of ['Average fat % by supplier', 'Average SNF % by supplier',
        'Average fat — Gerber vs analyser', 'Average total solids % by supplier']) {
        ok(html.includes(title), `the printed report draws "${title}"`);
    }
    ok(html.includes('data-table') && html.includes(quality.suppliers[0].name),
        'the printed table and the charts travel together');
    ok(!/var\(--/.test(html.slice(html.indexOf('Supplier quality comparison'))),
        'the printed charts use literal colours, not screen theme variables');

    const other = vm.runInContext('_labState.reportKind = "daily_quality"; labReportPrintHtml()', sandbox);
    ok(!other.includes('Supplier quality comparison'), 'other reports stay chart-free');
}

console.log('\n' + '='.repeat(60));
console.log(`Result: ${pass}/${pass + fail} passed${fail ? ` — ${fail} FAILED` : ''}`);
if (fail) console.log('Failed: ' + failures.join(' | '));
console.log('='.repeat(60) + '\n');

db.close();
try { fs.rmSync(TMP_DIR, { recursive: true, force: true }); } catch (e) { /* ignore */ }
process.exit(fail ? 1 : 0);
