/**
 * Prarambha Account & Stock Management — Laboratory workbook export
 * =================================================================
 * The workbook is built from `shared/operations/lab.js` only: the same rows the
 * screen and the printed reports show. Nothing is recalculated here.
 *
 * Usage:
 *   const { exportLabExcel, buildLabWorkbook } = require('./shared/export-lab');
 *   exportLabExcel(db, '/tmp/lab.xlsx', { from_date, to_date, party_id });
 */

'use strict';

const XLSX = require('xlsx');
const path = require('path');
const fs = require('fs');

const lab = require('./operations/lab');

const COLUMNS = {
    samples: [
        ['sample_no', 'Sample ID'], ['collection_date', 'Collection Date'], ['collection_time', 'Time'],
        ['party_name_display', 'Supplier'], ['party_code_display', 'Code'], ['sample_type', 'Type'],
        ['quantity_liters', 'Litres'], ['sample_temperature', 'Sample °C'], ['route_name', 'Collection Centre'],
        ['collection_id', 'Collection Ref'], ['testing_date', 'Testing Date'], ['testing_time', 'Testing Time'],
        ['technician', 'Technician'], ['analyser_fat', 'Analyser Fat %'], ['analyser_snf', 'Analyser SNF %'],
        ['gerber_fat', 'Gerber Fat %'], ['observed_lr', 'Observed LR'], ['corrected_lr', 'Corrected LR'],
        ['est_snf', 'Estimated SNF %'], ['total_solids', 'Total Solids %'], ['quality_status', 'Quality Status'],
        ['status', 'Testing Status'], ['notes', 'Notes']
    ],
    analyser: [
        ['sample_no', 'Sample ID'], ['collection_date', 'Date'], ['party_name', 'Supplier'],
        ['instrument_model', 'Analyser Model'], ['instrument_id', 'Instrument ID'], ['fat', 'Fat %'],
        ['snf', 'SNF % (measured)'], ['protein', 'Protein %'], ['lactose', 'Lactose %'],
        ['density', 'Density'], ['added_water', 'Added Water %'], ['freezing_point', 'Freezing Point'],
        ['temperature', 'Temperature °C'], ['tested_at', 'Tested At'], ['technician', 'Technician']
    ],
    lactometer: [
        ['sample_no', 'Sample ID'], ['collection_date', 'Date'], ['party_name', 'Supplier'],
        ['observed_lr', 'Observed LR'], ['actual_temperature', 'Actual °C'],
        ['calibration_temperature', 'Calibration °C'], ['temperature_difference', 'Temp Difference'],
        ['temperature_correction', 'Temperature Correction'], ['corrected_lr', 'Corrected LR'],
        ['correction_method', 'Correction Method'], ['correction_factor', 'Correction Factor'],
        ['fat_source', 'Fat Source'], ['fat_value', 'Fat %'], ['est_snf', 'Estimated SNF %'],
        ['total_solids', 'Total Solids %'], ['specific_gravity', 'Specific Gravity'],
        ['formula_version', 'Formula Version'], ['calculated_at', 'Calculated At']
    ],
    gerber: [
        ['sample_no', 'Sample ID'], ['collection_date', 'Date'], ['party_name', 'Supplier'],
        ['butyrometer_id', 'Butyrometer'], ['butyrometer_count', 'Butyrometers Used'],
        ['butyrometer_type', 'Butyrometer Type'], ['milk_temperature', 'Milk °C'],
        ['milk_volume_ml', 'Milk ml'], ['acid_ml', 'Acid ml'], ['amyl_alcohol_ml', 'Amyl Alcohol ml'],
        ['rpm', 'RPM'], ['rotor_radius_cm', 'Rotor Radius cm'], ['rcf', 'RCF'],
        ['duration_min', 'Duration min'], ['water_bath_temperature', 'Water Bath °C'],
        ['water_bath_minutes', 'Water Bath min'], ['reading_1', 'Reading 1 %'],
        ['reading_2', 'Reading 2 %'], ['average_fat', 'Average Fat %'], ['difference', 'Difference'],
        ['duplicate_tolerance', 'Tolerance'], ['duplicate_flag', 'Repeat Recommended'],
        ['sop_version', 'SOP Version'], ['technician', 'Technician'], ['tested_at', 'Tested At'],
        ['remarks', 'Remarks']
    ],
    freshness: [
        ['sample_no', 'Sample ID'], ['collection_date', 'Date'], ['party_name', 'Supplier'],
        ['test_type', 'Test'], ['result', 'Result'], ['observation', 'Observation'],
        ['sample_volume_ml', 'Sample ml'], ['alcohol_percent', 'Alcohol %'], ['alcohol_volume_ml', 'Alcohol ml'],
        ['measured_ph', 'Measured pH'], ['instrument_id', 'Instrument'], ['calibration_status', 'Calibration'],
        ['titration_ml', 'Titration ml'], ['normality', 'Normality'], ['method', 'Method'],
        ['acidity_value', 'Acidity'], ['acidity_unit', 'Unit'], ['limit_value', 'Limit'],
        ['limit_status', 'Limit Status'], ['technician', 'Technician'], ['remarks', 'Remarks']
    ],
    adulteration: [
        ['sample_no', 'Sample ID'], ['collection_date', 'Date'], ['party_name', 'Supplier'],
        ['test_type', 'Test'], ['test_name', 'Test Name'], ['method', 'Method'], ['reagent', 'Reagent / Kit'],
        ['result', 'Result'], ['technician', 'Technician'], ['tested_at', 'Tested At'], ['remarks', 'Remarks']
    ],
    physical: [
        ['sample_no', 'Sample ID'], ['collection_date', 'Date'], ['party_name', 'Supplier'],
        ['colour', 'Colour'], ['smell', 'Smell'], ['appearance', 'Appearance'],
        ['foreign_matter', 'Visible Foreign Matter'], ['abnormal_particles', 'Abnormal Particles'],
        ['clots', 'Clots'], ['flakes', 'Flakes'], ['sediment', 'Sediment'], ['other', 'Other'],
        ['status', 'Status'], ['technician', 'Inspected By'], ['remarks', 'Remarks']
    ],
    assessment: [
        ['sample_no', 'Sample ID'], ['collection_date', 'Date'], ['party_name', 'Supplier'],
        ['composition_status', 'Composition'], ['physical_status', 'Physical'],
        ['freshness_status', 'Freshness'], ['adulteration_status', 'Adulteration'],
        ['instrument_status', 'Instrument'], ['micro_status', 'Microbiology'],
        ['final_status', 'Final Status'], ['reasons_text', 'Reasons'],
        ['approval_status', 'Approval'], ['reviewed_by', 'Reviewed By'], ['review_note', 'Review Note']
    ]
};

function sheetFromRows(name, rows, columns) {
    const aoa = [[name]];
    aoa.push(columns.map(c => c[1]));
    for (const row of rows) {
        aoa.push(columns.map(c => {
            const value = row[c[0]];
            return value === null || value === undefined ? '' : value;
        }));
    }
    return XLSX.utils.aoa_to_sheet(aoa);
}

function buildLabWorkbook(db, opts = {}) {
    lab.ensureLabTables(db);
    const from = opts.from_date || '';
    const to = opts.to_date || '';
    const partyId = opts.party_id ? Number(opts.party_id) : null;

    const samples = lab.listSamples(db, { from_date: from, to_date: to, party_id: partyId, limit: 5000 });
    const sampleIds = samples.map(s => s.id);
    const idSet = new Set(sampleIds);
    const filterBySample = (rows) => rows.filter(r => idSet.has(r.sample_id));

    const analyser = sampleIds.length ? filterBySample(db.prepare(
        `SELECT t.*, s.sample_no, s.collection_date, COALESCE(NULLIF(s.party_name,''), p.name, '') AS party_name
           FROM lab_analyser_tests t JOIN lab_samples s ON s.id = t.sample_id
           LEFT JOIN parties p ON p.id = s.party_id`).all()) : [];
    const lactometer = sampleIds.length ? filterBySample(db.prepare(
        `SELECT t.*, s.sample_no, s.collection_date, COALESCE(NULLIF(s.party_name,''), p.name, '') AS party_name
           FROM lab_lactometer_tests t JOIN lab_samples s ON s.id = t.sample_id
           LEFT JOIN parties p ON p.id = s.party_id`).all()) : [];
    const gerber = sampleIds.length ? filterBySample(db.prepare(
        `SELECT t.*, s.sample_no, s.collection_date, COALESCE(NULLIF(s.party_name,''), p.name, '') AS party_name
           FROM lab_gerber_tests t JOIN lab_samples s ON s.id = t.sample_id
           LEFT JOIN parties p ON p.id = s.party_id`).all()) : [];
    const freshness = sampleIds.length ? filterBySample(db.prepare(
        `SELECT t.*, s.sample_no, s.collection_date, COALESCE(NULLIF(s.party_name,''), p.name, '') AS party_name
           FROM lab_freshness_tests t JOIN lab_samples s ON s.id = t.sample_id
           LEFT JOIN parties p ON p.id = s.party_id`).all()) : [];
    const adulteration = sampleIds.length ? filterBySample(db.prepare(
        `SELECT t.*, s.sample_no, s.collection_date, COALESCE(NULLIF(s.party_name,''), p.name, '') AS party_name
           FROM lab_adulteration_tests t JOIN lab_samples s ON s.id = t.sample_id
           LEFT JOIN parties p ON p.id = s.party_id`).all()) : [];
    const physical = sampleIds.length ? filterBySample(db.prepare(
        `SELECT t.*, s.sample_no, s.collection_date, COALESCE(NULLIF(s.party_name,''), p.name, '') AS party_name
           FROM lab_physical_inspections t JOIN lab_samples s ON s.id = t.sample_id
           LEFT JOIN parties p ON p.id = s.party_id`).all()) : [];
    const assessments = sampleIds.length ? filterBySample(db.prepare(
        `SELECT t.*, s.sample_no, s.collection_date, COALESCE(NULLIF(s.party_name,''), p.name, '') AS party_name
           FROM lab_assessments t JOIN lab_samples s ON s.id = t.sample_id
           LEFT JOIN parties p ON p.id = s.party_id`).all()).map(r => {
        let reasons = [];
        try { reasons = JSON.parse(r.reasons || '[]'); } catch (e) { reasons = []; }
        return Object.assign({}, r, { reasons_text: reasons.map(x => `[${x.level}] ${x.message}`).join(' | ') });
    }) : [];

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, sheetFromRows('Milk Samples', samples, COLUMNS.samples), 'Samples');
    XLSX.utils.book_append_sheet(wb, sheetFromRows('Milk Analyser', analyser, COLUMNS.analyser), 'Analyser');
    XLSX.utils.book_append_sheet(wb, sheetFromRows('Lactometer & SNF', lactometer, COLUMNS.lactometer), 'Lactometer_SNF');
    XLSX.utils.book_append_sheet(wb, sheetFromRows('Gerber Centrifuge', gerber, COLUMNS.gerber), 'Gerber');
    XLSX.utils.book_append_sheet(wb, sheetFromRows('Freshness Tests', freshness, COLUMNS.freshness), 'Freshness');
    XLSX.utils.book_append_sheet(wb, sheetFromRows('Adulteration Screening', adulteration, COLUMNS.adulteration), 'Adulteration');
    XLSX.utils.book_append_sheet(wb, sheetFromRows('Physical Inspection', physical, COLUMNS.physical), 'Physical');
    XLSX.utils.book_append_sheet(wb, sheetFromRows('Quality Assessment', assessments, COLUMNS.assessment), 'Assessment');

    return { workbook: wb, counts: { samples: samples.length, analyser: analyser.length, gerber: gerber.length } };
}

function exportLabExcel(db, outputPath, opts = {}) {
    try {
        const built = buildLabWorkbook(db, opts);
        const dir = path.dirname(outputPath);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        XLSX.writeFile(built.workbook, outputPath, { bookType: 'xlsx', type: 'file' });
        return { success: true, filePath: outputPath, counts: built.counts };
    } catch (err) {
        return { success: false, error: err.message };
    }
}

/** One report → one workbook, using the exact rows the screen shows. */
function exportLabReportExcel(db, outputPath, kind, opts = {}) {
    try {
        const report = lab.getLabReport(db, kind, opts);
        const aoa = [[report.title], [report.subtitle], []];
        aoa.push(report.columns.map(c => c.label));
        for (const row of report.rows) {
            aoa.push(report.columns.map(c => {
                const v = row[c.key];
                return v === null || v === undefined ? '' : v;
            }));
        }
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), 'Report');
        const dir = path.dirname(outputPath);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        XLSX.writeFile(wb, outputPath, { bookType: 'xlsx', type: 'file' });
        return { success: true, filePath: outputPath, rows: report.rows.length, title: report.title };
    } catch (err) {
        return { success: false, error: err.message };
    }
}

module.exports = { exportLabExcel, exportLabReportExcel, buildLabWorkbook };
