/**
 * Prarambha Account & Stock Management — native Excel charts
 * =========================================================
 * SheetJS Community (the only .xlsx writer this project ships) cannot author a
 * chart. This module writes the real OOXML parts Excel expects — xl/charts/…
 * and a drawing that anchors them on a worksheet — into the package AFTER
 * SheetJS has written it, copying every other part byte for byte (the zip work
 * itself lives in shared/xlsx-parts.js).
 *
 * Usage:
 *   const { addChartsToWorkbook } = require('./shared/xlsx-charts');
 *   addChartsToWorkbook('/tmp/report.xlsx', 'Charts', [{
 *       title: 'Average fat % by supplier',
 *       from: { col: 3, row: 3 }, to: { col: 11, row: 18 },
 *       series: [{ name: 'Avg Fat %', colour: '1D4ED8', cats: ['A', 'B'],
 *                  vals: [6.3, 5.1], nameRef, catRef, valRef }]
 *   }]);
 */

'use strict';

const fs = require('fs');

const { readZip, writeZip, locateSheetPart } = require('./xlsx-parts');

const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const DRAWING_REL = `${REL}/drawing`;
const CHART_REL = `${REL}/chart`;
const DRAWING_CT = 'application/vnd.openxmlformats-officedocument.drawing+xml';
const CHART_CT = 'application/vnd.openxmlformats-officedocument.drawingml.chart+xml';
const C = 'http://schemas.openxmlformats.org/drawingml/2006/chart';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const XDR = 'http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing';

function esc(value) {
    return String(value == null ? '' : value)
        .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function hexColour(value) {
    const raw = String(value || '').replace(/^#/, '').replace(/^0x/i, '').toUpperCase();
    return /^[0-9A-F]{6}$/.test(raw) ? raw : '1D4ED8';
}

function strCache(list) {
    return `<c:strCache><c:ptCount val="${list.length}"/>`
        + list.map((v, i) => `<c:pt idx="${i}"><c:v>${esc(v)}</c:v></c:pt>`).join('')
        + '</c:strCache>';
}

function numCache(list) {
    // A missing reading is an OMITTED point (a gap in the bar chart), not a zero.
    const points = [];
    list.forEach((value, i) => {
        if (value === null || value === undefined || value === '' || !Number.isFinite(Number(value))) return;
        points.push(`<c:pt idx="${i}"><c:v>${Number(value)}</c:v></c:pt>`);
    });
    return '<c:numCache><c:formatCode>0.00</c:formatCode>'
        + `<c:ptCount val="${list.length}"/>`
        + points.join('')
        + '</c:numCache>';
}

/** One <c:ser>. Category labels are the supplier names; values the readings. */
function seriesXml(series, index) {
    return '<c:ser>'
        + `<c:idx val="${index}"/><c:order val="${index}"/>`
        + `<c:tx><c:strRef><c:f>${esc(series.nameRef)}</c:f>`
        + `<c:strCache><c:ptCount val="1"/><c:pt idx="0"><c:v>${esc(series.name)}</c:v></c:pt></c:strCache>`
        + '</c:strRef></c:tx>'
        + `<c:spPr><a:solidFill><a:srgbClr val="${hexColour(series.colour)}"/></a:solidFill>`
        + '<a:ln><a:noFill/></a:ln></c:spPr>'
        + '<c:invertIfNegative val="0"/>'
        + `<c:cat><c:strRef><c:f>${esc(series.catRef)}</c:f>${strCache(series.cats)}</c:strRef></c:cat>`
        + `<c:val><c:numRef><c:f>${esc(series.valRef)}</c:f>${numCache(series.vals)}</c:numRef></c:val>`
        + '</c:ser>';
}

/** A horizontal bar chart — the same shape the screen draws. */
function chartXml(chart, seed) {
    const catAxId = 700000000 + seed * 2;
    const valAxId = catAxId + 1;
    const manySeries = chart.series.length > 1;

    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        + `<c:chartSpace xmlns:c="${C}" xmlns:a="${A}" xmlns:r="${REL}">`
        + '<c:chart>'
        + '<c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p>'
        + '<a:pPr><a:defRPr sz="1000" b="1"/></a:pPr>'
        + `<a:r><a:rPr lang="en-US" sz="1000" b="1"/><a:t>${esc(chart.title)}</a:t></a:r>`
        + '<a:endParaRPr lang="en-US"/></a:p></c:rich></c:tx><c:overlay val="0"/></c:title>'
        + '<c:autoTitleDeleted val="0"/>'
        + '<c:plotArea><c:layout/>'
        + '<c:barChart>'
        + '<c:barDir val="bar"/><c:grouping val="clustered"/><c:varyColors val="0"/>'
        + chart.series.map(seriesXml).join('')
        + '<c:dLbls>'
        + '<c:numFmt formatCode="0.00" sourceLinked="0"/>'
        + '<c:spPr><a:noFill/><a:ln><a:noFill/></a:ln></c:spPr>'
        + '<c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="800"/></a:pPr>'
        + '<a:endParaRPr lang="en-US"/></a:p></c:txPr>'
        + '<c:showLegendKey val="0"/><c:showVal val="1"/><c:showCatName val="0"/>'
        + '<c:showSerName val="0"/><c:showPercent val="0"/><c:showBubbleSize val="0"/>'
        + '</c:dLbls>'
        + '<c:gapWidth val="60"/>'
        + `<c:axId val="${catAxId}"/><c:axId val="${valAxId}"/>`
        + '</c:barChart>'
        + `<c:catAx><c:axId val="${catAxId}"/>`
        + '<c:scaling><c:orientation val="maxMin"/></c:scaling>'
        + '<c:delete val="0"/><c:axPos val="l"/>'
        + '<c:majorTickMark val="none"/><c:minorTickMark val="none"/>'
        + '<c:tickLblPos val="nextTo"/>'
        + `<c:crossAx val="${valAxId}"/><c:crosses val="autoZero"/>`
        + '<c:auto val="1"/><c:lblAlgn val="ctr"/><c:lblOffset val="100"/>'
        + '<c:noMultiLvlLbl val="0"/></c:catAx>'
        + `<c:valAx><c:axId val="${valAxId}"/>`
        + '<c:scaling><c:orientation val="minMax"/></c:scaling>'
        + '<c:delete val="0"/><c:axPos val="b"/><c:majorGridlines/>'
        + '<c:numFmt formatCode="0.00" sourceLinked="0"/>'
        + '<c:majorTickMark val="none"/><c:minorTickMark val="none"/>'
        + '<c:tickLblPos val="nextTo"/>'
        + `<c:crossAx val="${catAxId}"/><c:crosses val="autoZero"/>`
        + '<c:crossBetween val="between"/></c:valAx>'
        + '</c:plotArea>'
        + (manySeries ? '<c:legend><c:legendPos val="b"/><c:overlay val="0"/></c:legend>' : '')
        + '<c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/>'
        + '</c:chart></c:chartSpace>';
}

function anchorXml(chart, index, drawingRelId) {
    const from = chart.from || { col: 0, row: 0 };
    const to = chart.to || { col: from.col + 8, row: from.row + 16 };
    return '<xdr:twoCellAnchor editAs="oneCell">'
        + `<xdr:from><xdr:col>${from.col}</xdr:col><xdr:colOff>0</xdr:colOff>`
        + `<xdr:row>${from.row}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>`
        + `<xdr:to><xdr:col>${to.col}</xdr:col><xdr:colOff>0</xdr:colOff>`
        + `<xdr:row>${to.row}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to>`
        + '<xdr:graphicFrame macro="">'
        + `<xdr:nvGraphicFramePr><xdr:cNvPr id="${index + 2}" name="Chart ${index + 1}"/>`
        + '<xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr>'
        + '<xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm>'
        + `<a:graphic><a:graphicData uri="${C}">`
        + `<c:chart xmlns:c="${C}" xmlns:r="${REL}" r:id="${drawingRelId}"/>`
        + '</a:graphicData></a:graphic>'
        + '</xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor>';
}

function nextIndex(entries, pattern) {
    let max = 0;
    for (const name of entries.keys()) {
        const m = name.match(pattern);
        if (m) max = Math.max(max, parseInt(m[1], 10) || 0);
    }
    return max + 1;
}

/**
 * Attach native bar charts to a worksheet of an existing .xlsx.
 *
 * @param {string} workbookPath  the file SheetJS just wrote (modified in place)
 * @param {string} sheetName     worksheet that should carry the charts
 * @param {Array}  charts        [{ title, from:{col,row}, to:{col,row}, series:[…] }]
 * @returns {{ sheetName:string, charts:number, parts:string[] }}
 */
function addChartsToWorkbook(workbookPath, sheetName, charts = []) {
    if (!charts.length) return { sheetName, charts: 0, parts: [] };

    const zip = readZip(fs.readFileSync(workbookPath));
    const get = (name) => {
        const entry = zip.entries.get(name);
        return entry ? entry.data.toString('utf8') : null;
    };
    const set = (name, text) => {
        if (!zip.entries.has(name)) zip.order.push(name);
        zip.entries.set(name, { data: Buffer.from(text, 'utf8'), method: 0 });
    };

    const sheetPart = locateSheetPart(zip, sheetName);
    if (!sheetPart) throw new Error(`Worksheet "${sheetName}" not found in the workbook`);
    const sheetXml = get(sheetPart);
    if (!sheetXml) throw new Error(`Worksheet part ${sheetPart} is empty`);
    if (/<drawing\b/.test(sheetXml)) {
        throw new Error(`Worksheet "${sheetName}" already carries a drawing — refusing to add a second one`);
    }

    const firstChart = nextIndex(zip.entries, /^xl\/charts\/chart(\d+)\.xml$/);
    const drawingPart = `xl/drawings/drawing${nextIndex(zip.entries, /^xl\/drawings\/drawing(\d+)\.xml$/)}.xml`;

    const chartParts = [];
    const drawingRels = [];

    charts.forEach((chart, i) => {
        const chartPart = `xl/charts/chart${firstChart + i}.xml`;
        const drawingRelId = `rId${i + 1}`;
        set(chartPart, chartXml(chart, firstChart + i));
        chartParts.push(chartPart);
        drawingRels.push(`<Relationship Id="${drawingRelId}" Type="${CHART_REL}" Target="../charts/chart${firstChart + i}.xml"/>`);
    });

    set(drawingPart,
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        + `<xdr:wsDr xmlns:xdr="${XDR}" xmlns:a="${A}">`
        + charts.map((chart, i) => anchorXml(chart, i, `rId${i + 1}`)).join('')
        + '</xdr:wsDr>');

    set(`${drawingPart.replace(/^xl\/drawings\//, 'xl/drawings/_rels/')}.rels`,
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
        + drawingRels.join('')
        + '</Relationships>');

    // The worksheet must point at the drawing part.
    const relsPath = `xl/${pathAfterWorksheets(sheetPart)}.rels`;
    const existingRels = get(relsPath);
    const nextRelId = existingRels
        ? Math.max(0, ...[...existingRels.matchAll(/Id="rId(\d+)"/g)].map(m => parseInt(m[1], 10))) + 1
        : 1;
    const drawingRel = `<Relationship Id="rId${nextRelId}" Type="${DRAWING_REL}" Target="../drawings/${drawingPart.split('/').pop()}"/>`;
    const relsXml = existingRels
        ? existingRels.replace('</Relationships>', `${drawingRel}</Relationships>`)
        : '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${drawingRel}</Relationships>`;
    set(relsPath, relsXml);

    // <drawing> belongs after page setup, before anything legacy.
    const withDrawing = sheetXml.replace('</worksheet>', `<drawing r:id="rId${nextRelId}"/></worksheet>`);
    if (withDrawing === sheetXml) throw new Error('Could not attach the drawing to the worksheet');
    set(sheetPart, withDrawing);

    // Content types for the new parts.
    const typesName = '[Content_Types].xml';
    let types = get(typesName) || '';
    const addType = (part, contentType) => {
        if (types.includes(`/${part}`)) return;
        types = types.replace('</Types>', `<Override PartName="/${part}" ContentType="${contentType}"/></Types>`);
    };
    addType(drawingPart, DRAWING_CT);
    for (const part of chartParts) addType(part, CHART_CT);
    set(typesName, types);

    const tmpPath = `${workbookPath}.tmp-charts`;
    fs.writeFileSync(tmpPath, writeZip(zip.order, zip.entries));
    fs.renameSync(tmpPath, workbookPath);

    return { sheetName, charts: charts.length, parts: [drawingPart, ...chartParts] };
}

/** xl/worksheets/sheet7.xml → worksheets/_rels/sheet7.xml */
function pathAfterWorksheets(sheetPart) {
    return sheetPart.replace(/^xl\//, '').replace(/^worksheets\//, 'worksheets/_rels/');
}

module.exports = { addChartsToWorkbook, chartXml, anchorXml, hexColour };
