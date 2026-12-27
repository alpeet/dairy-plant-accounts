/**
 * Milk Quality Control & Laboratory — screen
 * ==========================================
 * Every figure and every derived value on this page comes from
 * shared/operations/lab.js. The browser only collects the technician's
 * readings, sends them, and formats the answer — it never invents a result.
 *
 * Tabs: Overview · Milk Analyser · Lactometer & SNF · Gerber Centrifuge ·
 *       Freshness · Adulteration · Physical · Supplier Quality · Reports ·
 *       Laboratory Settings
 */

let _labState = {
    tab: 'overview',
    from: '',
    to: '',
    search: '',
    samples: [],
    selectedId: null,
    sample: null,
    dashboard: null,
    settings: null,
    equipment: [],
    collections: [],
    supplierQuality: null,
    report: null,
    reportKind: 'daily_quality'
};

const LAB_TABS = [
    ['overview', 'Overview'],
    ['analyser', 'Milk Analyser'],
    ['lactometer', 'Lactometer & SNF'],
    ['gerber', 'Gerber Centrifuge'],
    ['freshness', 'Freshness Tests'],
    ['adulteration', 'Adulteration Tests'],
    ['physical', 'Physical Inspection'],
    ['supplier', 'Supplier Quality'],
    ['reports', 'Reports'],
    ['settings', 'Laboratory Settings']
];

const LAB_STATUS_META = {
    accepted: { label: 'Accepted', colour: '#15803d', bg: '#dcfce7' },
    accepted_with_warning: { label: 'Accepted with Warning', colour: '#a16207', bg: '#fef9c3' },
    hold: { label: 'Hold for Testing', colour: '#c2410c', bg: '#ffedd5' },
    rejected: { label: 'Rejected', colour: '#b91c1c', bg: '#fee2e2' },
    pending: { label: 'Pending', colour: '#475569', bg: '#e2e8f0' }
};

const LAB_TEST_META = {
    alcohol: { label: 'Alcohol Test', result: ['not_tested', 'negative', 'positive'] },
    cob: { label: 'Clot-on-Boiling', result: ['not_tested', 'pass', 'fail'] },
    ph: { label: 'pH Test', result: ['not_tested', 'pass', 'fail'] },
    acidity: { label: 'Acidity Test', result: ['not_tested', 'pass', 'warning', 'fail'] }
};

const LAB_EQUIPMENT_FIELDS = [
    ['name', 'Machine name'], ['type', 'Machine type'], ['manufacturer', 'Manufacturer'],
    ['model', 'Model'], ['serial_no', 'Serial number'], ['capacity', 'Capacity (tests)'],
    ['max_rpm', 'Maximum RPM (verified)'], ['operating_rpm', 'Validated operating RPM'],
    ['rotor_radius_cm', 'Rotor effective radius (cm)'], ['rcf', 'RCF (auto if blank)'],
    ['timer_min_minutes', 'Timer minimum (min)'], ['timer_max_minutes', 'Timer maximum (min)'],
    ['validated_duration_min', 'Validated test duration (min)'],
    ['water_bath_temperature', 'Water bath temperature (°C)'],
    ['maintenance_date', 'Last maintenance (BS)'], ['calibration_date', 'Calibration / verification (BS)'],
    ['calibration_due', 'Next calibration due (BS)']
];

// ── small helpers ───────────────────────────────────────────────────────────

function labNum(value, decimals = 2) {
    if (value === null || value === undefined || value === '') return '—';
    const x = Number(value);
    if (!Number.isFinite(x)) return '—';
    return x.toFixed(decimals);
}

function labStatusBadge(status) {
    const meta = LAB_STATUS_META[status] || LAB_STATUS_META.pending;
    return `<span style="display:inline-block;padding:2px 8px;border-radius:10px;font-size:11px;font-weight:600;color:${meta.colour};background:${meta.bg}">${meta.label}</span>`;
}

function labEsc(value) {
    if (typeof escapeHtml === 'function') return escapeHtml(value === null || value === undefined ? '' : String(value));
    return String(value === null || value === undefined ? '' : value)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function labSelectedSample() {
    return _labState.sample && _labState.sample.sample ? _labState.sample : null;
}

function labSampleId() {
    const state = labSelectedSample();
    return state ? state.sample.id : null;
}

function labCollect(scope) {
    const out = {};
    if (!scope) return out;
    scope.querySelectorAll('[data-lab-field]').forEach(el => {
        const key = el.dataset.labField;
        out[key] = el.type === 'checkbox' ? el.checked : el.value;
    });
    return out;
}

function labSet(state) {
    Object.assign(_labState, state);
    labRender();
}

// ── page shell ──────────────────────────────────────────────────────────────

async function renderLabPage() {
    const container = document.getElementById('page-lab');
    if (!container) return;
    document.getElementById('topActions').innerHTML = '';
    container.innerHTML = `<div style="text-align:center;padding:24px;color:var(--text-light)">⏳ Loading laboratory…</div>`;
    if (!_labState.settings) {
        const s = await window.api.getLabSettings();
        if (s.success) _labState.settings = s.data;
    }
    await labRefreshSamples();
    await labLoadTabData();
    labRender();
}

async function labRefreshSamples() {
    const result = await window.api.getLabSamples({ limit: 200 });
    if (result.success) _labState.samples = result.data || [];
    if (_labState.selectedId && !_labState.samples.some(s => s.id === _labState.selectedId)) {
        _labState.selectedId = null;
        _labState.sample = null;
    }
}

async function labLoadTabData() {
    if (_labState.tab === 'overview') {
        const result = await window.api.getLabDashboard({});
        if (result.success) _labState.dashboard = result.data;
    } else if (_labState.tab === 'settings' || _labState.tab === 'gerber') {
        const [equipment, settings] = await Promise.all([
            window.api.getLabEquipment(),
            window.api.getLabSettings()
        ]);
        if (equipment.success) _labState.equipment = equipment.data || [];
        if (settings.success) _labState.settings = settings.data;
    } else if (_labState.tab === 'supplier') {
        const result = await window.api.getLabSupplierQuality({
            from_date: _labState.from, to_date: _labState.to, group_by: 'day'
        });
        if (result.success) _labState.supplierQuality = result.data;
    } else if (_labState.tab === 'reports') {
        await labLoadReport();
    }
}

function labRender() {
    const container = document.getElementById('page-lab');
    if (!container) return;
    const tabs = LAB_TABS.map(([key, label]) => `
        <button class="btn ${_labState.tab === key ? 'btn-primary' : 'btn-secondary'}"
                style="margin:0 4px 6px 0" onclick="labSetTab('${key}')">${label}</button>`).join('');
    container.innerHTML = `
        <div style="margin-bottom:10px;display:flex;flex-wrap:wrap;align-items:center;gap:6px">
            <div class="lab-tabs" style="flex:1 1 100%;display:flex;flex-wrap:wrap">${tabs}</div>
        </div>
        <div id="labTabBody">${labTabHtml()}</div>`;
}

function labTabHtml() {
    switch (_labState.tab) {
        case 'overview': return labOverviewHtml();
        case 'analyser': return labTestShell('analyser');
        case 'lactometer': return labTestShell('lactometer');
        case 'gerber': return labGerberHtml();
        case 'freshness': return labTestShell('freshness');
        case 'adulteration': return labAdulterationHtml();
        case 'physical': return labTestShell('physical');
        case 'supplier': return labSupplierHtml();
        case 'reports': return labReportsHtml();
        case 'settings': return labSettingsHtml();
        default: return labOverviewHtml();
    }
}

function labSetTab(tab) {
    _labState.tab = tab;
    labLoadTabData().then(labRender);
}

// ── sample bar & sample form ────────────────────────────────────────────────

function labSampleBar() {
    const options = _labState.samples.map(s =>
        `<option value="${s.id}" ${Number(_labState.selectedId) === Number(s.id) ? 'selected' : ''}>
            ${labEsc(s.sample_no)} · ${labEsc(s.collection_date)} · ${labEsc(s.party_name_display || s.party_name || '')}
            ${s.quality_status && s.quality_status !== 'pending' ? ' · ' + (LAB_STATUS_META[s.quality_status] || {}).label : ''}
        </option>`).join('');
    return `
        <div class="card" style="margin-bottom:12px;padding:10px 12px">
            <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:flex-end">
                <div style="flex:2 1 320px">
                    <label style="font-size:12px;color:var(--text-light)">Select sample</label>
                    <select id="labSampleSelect" class="form-control" onchange="labSelectSample(this.value)">
                        <option value="">— choose a sample —</option>
                        ${options}
                    </select>
                </div>
                <button class="btn btn-primary" onclick="labToggleSampleForm()">＋ New sample</button>
                ${_labState.selectedId ? `<button class="btn btn-secondary" onclick="labOpenSample()">Open full record</button>` : ''}
            </div>
            <div id="labSampleForm" style="display:none;margin-top:12px;border-top:1px solid var(--border);padding-top:10px"></div>
        </div>`;
}

async function labSelectSample(value) {
    const id = value ? Number(value) : null;
    _labState.selectedId = id;
    if (!id) { _labState.sample = null; labRender(); return; }
    const result = await window.api.getLabSample(id);
    if (!result.success) { showToast(result.error || 'Could not load the sample', 'error'); return; }
    _labState.sample = result.data;
    labRender();
}

async function labToggleSampleForm() {
    const box = document.getElementById('labSampleForm');
    if (!box) return;
    if (box.style.display === 'block') { box.style.display = 'none'; return; }
    const result = await window.api.getLabCollections({});
    if (result.success) _labState.collections = result.data || [];
    const options = _labState.collections.map(c =>
        `<option value="${c.id}">${labEsc(c.date)} · ${labEsc(c.collection_no)} · ${labEsc(c.farmer_name)} · ${labNum(c.quantity_liters, 2)} L (${labEsc(c.milk_type)})</option>`).join('');
    box.innerHTML = `
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:8px">
            <div style="grid-column:1/-1">
                <label>Link to milk collection (recommended)</label>
                <select id="labNewCollection" class="form-control">
                    <option value="">— no collection link —</option>
                    ${options}
                </select>
                <div style="font-size:11px;color:var(--text-light)">Linking takes the supplier, milk type, date and litres from the collection itself, so one farmer's sample cannot be attached to another's milk.</div>
            </div>
            <div><label>Supplier / farmer name (unlinked sample)</label><input id="labNewPartyName" class="form-control" data-lab-field="party_name"></div>
            <div><label>Collection date (BS)</label><input id="labNewDate" class="form-control" data-lab-field="collection_date" placeholder="2083-08-13"></div>
            <div><label>Collection time</label><input id="labNewTime" class="form-control" data-lab-field="collection_time" placeholder="06:30"></div>
            <div><label>Milk type</label>
                <select id="labNewType" class="form-control" data-lab-field="sample_type">
                    <option value="cow">Cow</option><option value="buffalo">Buffalo</option><option value="mixed">Mixed</option>
                </select></div>
            <div><label>Shift</label>
                <select id="labNewShift" class="form-control" data-lab-field="shift">
                    <option value="">Unspecified</option>
                    <option value="morning">Morning</option>
                    <option value="evening">Evening</option>
                </select></div>
            <div><label>Quantity (litres)</label><input id="labNewQty" class="form-control" type="number" step="0.01" data-lab-field="quantity_liters"></div>
            <div><label>Sample temperature (°C)</label><input id="labNewTemp" class="form-control" type="number" step="0.1" data-lab-field="sample_temperature"></div>
            <div><label>Testing date (BS)</label><input id="labNewTestDate" class="form-control" data-lab-field="testing_date"></div>
            <div><label>Laboratory technician</label><input id="labNewTech" class="form-control" data-lab-field="technician"></div>
            <div style="grid-column:1/-1"><label>Notes</label><input id="labNewNotes" class="form-control" data-lab-field="notes"></div>
        </div>
        <div style="margin-top:8px">
            <button class="btn btn-primary" onclick="labCreateSample()">Create sample</button>
            <button class="btn btn-secondary" onclick="labToggleSampleForm()">Cancel</button>
        </div>`;
    box.style.display = 'block';
    if (typeof initBSDateInput === 'function') {
        initBSDateInput(document.getElementById('labNewDate'));
        initBSDateInput(document.getElementById('labNewTestDate'));
    }
}

async function labCreateSample() {
    const box = document.getElementById('labSampleForm');
    const data = labCollect(box);
    const collectionId = document.getElementById('labNewCollection').value;
    if (collectionId) data.collection_id = Number(collectionId);
    if (!data.collection_date && !collectionId) {
        showToast('Enter the collection date', 'warning');
        return;
    }
    const result = await window.api.saveLabSample(data);
    if (!result.success) { showToast(result.error || 'Could not create the sample', 'error'); return; }
    showToast('Sample ' + result.data.sample.sample_no + ' created');
    _labState.selectedId = result.data.sample.id;
    _labState.sample = result.data;
    await labRefreshSamples();
    box.style.display = 'none';
    labRender();
}

async function labOpenSample() {
    const id = labSampleId();
    if (!id) return;
    const result = await window.api.getLabSample(id);
    if (!result.success) { showToast(result.error || 'Could not load the sample', 'error'); return; }
    _labState.sample = result.data;
    labSetTab('overview');
}

// ── Overview ────────────────────────────────────────────────────────────────

function labOverviewHtml() {
    const d = _labState.dashboard;
    if (!d) return `<div class="card">No laboratory data yet.</div>`;
    const c = d.counts;
    const sample = labSelectedSample();
    const sampleCard = sample ? labSampleSummaryHtml(sample) : `
        <div class="card" style="padding:14px">
            <h3 style="margin-top:0">Start a test</h3>
            <p style="color:var(--text-light);margin:4px 0 10px">Select a sample above, or create one, then open a test tab.</p>
            <div style="display:flex;flex-wrap:wrap;gap:6px">
                ${LAB_TABS.slice(1, 8).map(([key, label]) =>
                    `<button class="btn btn-secondary" onclick="labSetTab('${key}')">${label}</button>`).join('')}
            </div>
        </div>`;

    const recent = (d.recent || []).map(s => `
        <tr style="cursor:pointer" onclick="labSelectSample(${s.id});labSetTab('analyser')">
            <td>${labEsc(s.sample_no)}</td><td>${labEsc(s.collection_date)}</td>
            <td>${labEsc(s.party_name_display || s.party_name || '')}</td>
            <td>${labEsc(s.sample_type)}</td>
            <td class="text-right">${labNum(s.quantity_liters, 2)}</td>
            <td class="text-right">${labNum(s.analyser_fat, 2)}</td>
            <td class="text-right">${labNum(s.gerber_fat, 2)}</td>
            <td class="text-right">${labNum(s.corrected_lr, 2)}</td>
            <td class="text-right">${labNum(s.est_snf, 2)}</td>
            <td>${labStatusBadge(s.quality_status)}</td>
        </tr>`).join('');

    const alerts = (d.equipment_alerts || []).map(a =>
        `<li>${labEsc(a.equipment)} — ${labEsc(a.message)}</li>`).join('');

    return `
        ${labSampleBar()}
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin-bottom:12px">
            ${[
                ['Samples today', c.today, ''],
                ['Total samples', c.total, ''],
                ['Pending assessment', c.pending, ''],
                ['Accepted', c.accepted, 'accepted'],
                ['Held for testing', c.hold, 'hold'],
                ['Rejected', c.rejected, 'rejected']
            ].map(([label, value, status]) => `
                <div class="card" style="padding:12px;margin:0">
                    <div style="font-size:11px;color:var(--text-light);text-transform:uppercase">${label}</div>
                    <div style="font-size:24px;font-weight:700">${value}</div>
                    ${status ? labStatusBadge(status) : ''}
                </div>`).join('')}
            <div class="card" style="padding:12px;margin:0">
                <div style="font-size:11px;color:var(--text-light);text-transform:uppercase">Average fat today</div>
                <div style="font-size:24px;font-weight:700">${labNum(d.avg_fat_today, 2)}%</div>
            </div>
        </div>
        ${sampleCard}
        <div class="card" style="margin-top:12px;padding:12px">
            <h3 style="margin-top:0">Recent samples</h3>
            <div class="table-container">
                <table class="data-table">
                    <thead><tr>
                        <th>Sample ID</th><th>Date</th><th>Supplier</th><th>Type</th><th class="text-right">Litres</th>
                        <th class="text-right">Analyser Fat</th><th class="text-right">Gerber Fat</th>
                        <th class="text-right">Corr. LR</th><th class="text-right">Est. SNF</th><th>Quality</th>
                    </tr></thead>
                    <tbody>${recent || '<tr><td colspan="10" style="text-align:center;color:var(--text-light)">No samples yet.</td></tr>'}</tbody>
                </table>
            </div>
        </div>
        ${alerts ? `<div class="card" style="margin-top:12px;padding:12px;border-left:4px solid #c2410c">
            <h3 style="margin-top:0">Equipment attention</h3><ul style="margin:0;padding-left:18px">${alerts}</ul></div>` : ''}`;
}

/** One-line sample identity for test tabs; keeps the form above the fold. */
function labSampleStrip(state) {
    const s = state.sample;
    return `<div class="card" style="margin-top:8px;padding:10px 12px;display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between">
        <div style="font-size:13px">
            <strong>${labEsc(s.sample_no)}</strong> · ${labEsc(s.party_name_live || s.party_name || 'Unlinked supplier')}
            · ${labEsc(s.collection_date)} · ${labEsc(s.sample_type)} · ${labNum(s.quantity_liters, 2)} L
            ${s.collection_no ? ' · collection ' + labEsc(s.collection_no) : ''}
        </div>
        <div>${labStatusBadge(s.quality_status)}</div>
    </div>`;
}

function labSampleSummaryHtml(state) {
    const s = state.sample;
    const a = state.assessment;
    const reasons = a && a.reasons ? a.reasons.map(r => `<li>${labEsc(r.message)}</li>`).join('') : '';
    return `
        <div class="card" style="margin-top:12px;padding:12px">
            <div style="display:flex;flex-wrap:wrap;gap:10px;justify-content:space-between;align-items:center">
                <div>
                    <h3 style="margin:0">${labEsc(s.sample_no)} — ${labEsc(s.party_name_live || s.party_name || 'Unlinked supplier')}</h3>
                    <div style="font-size:12px;color:var(--text-light)">
                        ${labEsc(s.collection_date)} ${labEsc(s.collection_time)} · ${labEsc(s.sample_type)} · ${labNum(s.quantity_liters, 2)} L
                        ${s.collection_no ? ' · collection ' + labEsc(s.collection_no) : ''}
                        ${s.technician ? ' · technician ' + labEsc(s.technician) : ''}
                    </div>
                </div>
                <div>${labStatusBadge(s.quality_status)}</div>
            </div>
            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:8px;margin-top:10px">
                ${[
                    ['Analyser fat', state.analyser ? labNum(state.analyser.fat, 2) + '%' : '—'],
                    ['Analyser SNF (measured)', state.analyser && state.analyser.snf !== null ? labNum(state.analyser.snf, 2) + '%' : '—'],
                    ['Gerber fat', state.gerber ? labNum(state.gerber.average_fat, 2) + '%' : '—'],
                    ['Corrected LR', state.lactometer ? labNum(state.lactometer.corrected_lr, 2) : '—'],
                    ['Estimated SNF', state.lactometer ? labNum(state.lactometer.est_snf, 2) + '%' : '—'],
                    ['Total solids', state.lactometer ? labNum(state.lactometer.total_solids, 2) + '%' : '—'],
                    ['Specific gravity', state.lactometer ? labNum(state.lactometer.specific_gravity, 4) : '—']
                ].map(([label, value]) => `
                    <div style="border:1px solid var(--border);border-radius:6px;padding:6px 8px">
                        <div style="font-size:10px;color:var(--text-light);text-transform:uppercase">${label}</div>
                        <div style="font-size:16px;font-weight:600">${value}</div>
                    </div>`).join('')}
            </div>
            ${a ? `
                <div style="margin-top:10px;display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:6px">
                    ${[['Composition', a.composition_status], ['Physical', a.physical_status],
                        ['Freshness', a.freshness_status], ['Adulteration', a.adulteration_status],
                        ['Instrument', a.instrument_status], ['Microbiology', a.micro_status]]
                        .map(([label, value]) => `<div style="font-size:12px"><strong>${label}:</strong> ${labEsc(value)}</div>`).join('')}
                </div>
                ${reasons ? `<ul style="margin:8px 0 0;padding-left:18px;font-size:12px">${reasons}</ul>` : ''}
                <div style="margin-top:8px;font-size:12px">
                    Approved: <strong>${labEsc(a.approval_status || 'pending')}</strong>
                    ${a.reviewed_by ? ' · ' + labEsc(a.reviewed_by) : ''}
                    ${a.review_note ? ' · ' + labEsc(a.review_note) : ''}
                </div>
                <div style="margin-top:8px;display:flex;gap:6px;flex-wrap:wrap">
                    <button class="btn btn-primary" onclick="labReview('approved')">Review &amp; approve decision</button>
                    <button class="btn btn-secondary" onclick="labReview('hold')">Hold for further testing</button>
                    <button class="btn btn-secondary" style="color:#b91c1c" onclick="labReview('rejected_review')">Reject after review</button>
                </div>` : ''}
        </div>`;
}

async function labReview(decision) {
    const id = labSampleId();
    if (!id) return;
    let note = '';
    if (typeof prompt === 'function') note = prompt('Review note (optional):', '') || '';
    const result = await window.api.reviewLabAssessment({
        sample_id: id, decision, note, reviewed_by: (window._currentUser && window._currentUser.name) || 'Laboratory reviewer'
    });
    if (!result.success) { showToast(result.error || 'Could not save the review', 'error'); return; }
    _labState.sample = result.data;
    showToast('Review saved');
    labRender();
}

// ── Test tabs ───────────────────────────────────────────────────────────────

function labTestShell(kind) {
    const state = labSelectedSample();
    if (!state) return `${labSampleBar()}<div class="card" style="padding:16px">Select or create a sample to enter ${labEsc(kind)} results.</div>`;
    let form = '';
    if (kind === 'analyser') form = labAnalyserForm(state);
    else if (kind === 'lactometer') form = labLactometerForm(state);
    else if (kind === 'freshness') form = labFreshnessForm(state);
    else if (kind === 'physical') form = labPhysicalForm(state);
    return `${labSampleBar()}${labSampleStrip(state)}<div class="card" style="margin-top:12px;padding:14px">${form}</div>`;
}

function labInput(label, field, value, opts = {}) {
    const type = opts.type || 'text';
    const step = opts.step ? ` step="${opts.step}"` : '';
    const placeholder = opts.placeholder ? ` placeholder="${labEsc(opts.placeholder)}"` : '';
    const hint = opts.hint ? `<div style="font-size:11px;color:var(--text-light)">${opts.hint}</div>` : '';
    return `<div>
        <label>${label}</label>
        <input class="form-control" type="${type}"${step}${placeholder} data-lab-field="${field}" value="${value === null || value === undefined ? '' : labEsc(value)}"${opts.readonly ? ' readonly' : ''}>
        ${hint}
    </div>`;
}

function labAnalyserForm(state) {
    const t = state.analyser || {};
    return `
        <h3 style="margin-top:0">Milk analyser readings</h3>
        <p style="font-size:12px;color:var(--text-light)">Enter only the readings your analyser displays. A blank field stays blank — nothing is estimated here. SNF entered on this tab is <strong>measured by the analyser</strong> and is kept separate from the estimated SNF on the Lactometer tab.</p>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:8px">
            ${labInput('Analyser model', 'instrument_model', t.instrument_model)}
            ${labInput('Instrument ID', 'instrument_id', t.instrument_id)}
            ${labInput('Fat %', 'fat', t.fat, { type: 'number', step: '0.01' })}
            ${labInput('SNF % (analyser)', 'snf', t.snf, { type: 'number', step: '0.01' })}
            ${labInput('Protein %', 'protein', t.protein, { type: 'number', step: '0.01' })}
            ${labInput('Lactose %', 'lactose', t.lactose, { type: 'number', step: '0.01' })}
            ${labInput('Density / specific gravity', 'density', t.density, { type: 'number', step: '0.0001' })}
            ${labInput('Added water %', 'added_water', t.added_water, { type: 'number', step: '0.01' })}
            ${labInput('Freezing point', 'freezing_point', t.freezing_point, { type: 'number', step: '0.0001' })}
            ${labInput('Sample temperature °C', 'temperature', t.temperature, { type: 'number', step: '0.1' })}
            ${labInput('Tested at', 'tested_at', t.tested_at, { placeholder: 'YYYY-MM-DD HH:MM' })}
            ${labInput('Technician', 'technician', t.technician)}
        </div>
        <div style="margin-top:8px">${labInput('Notes', 'notes', t.notes)}</div>
        <div style="margin-top:10px"><button class="btn btn-primary" onclick="labSave('analyser')">Save analyser readings</button></div>`;
}

function labLactometerForm(state) {
    const s = _labState.settings || {};
    const l = s.lactometer || {};
    const snf = s.snf || {};
    const t = state.lactometer || {};
    const cal = t.calibration_temperature !== null && t.calibration_temperature !== undefined ? t.calibration_temperature : (l.calibration_temperature || 27);
    const method = t.correction_method || l.correction_method || 'linear';
    const factor = t.correction_factor !== null && t.correction_factor !== undefined ? t.correction_factor : (l.correction_factor !== undefined ? l.correction_factor : 0.2);
    const source = t.fat_source || 'manual';
    const clrMode = t.clr_mode || l.clr_mode || 'auto';
    const snfSource = t.snf_source || 'calculated';
    const decimals = snf.display_decimals !== undefined && snf.display_decimals !== null ? snf.display_decimals : 2;
    const tableText = (l.correction_table || []).map(p => `${p.temp}:${p.correction}`).join('\n');
    const storedFlags = (() => { try { return JSON.parse(t.flags || '[]'); } catch (e) { return []; } })();
    return `
        <h3 style="margin-top:0">Fat, CLR &amp; SNF calculator</h3>
        <div style="font-size:12px;color:var(--text-light);margin-bottom:8px">
            Formula: <strong>${labEsc(snf.formula_version || 'richmond-v1')}</strong> —
            SNF = (CLR / ${labEsc(snf.lr_divisor !== undefined ? snf.lr_divisor : 4)}) + (${labEsc(snf.fat_coefficient !== undefined ? snf.fat_coefficient : 0.21)} × Fat) + ${labEsc(snf.constant !== undefined ? snf.constant : 0.36)}
            · display rounding ${labEsc(decimals)} decimal place(s)
        </div>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:8px">
            <div>
                <label>CLR mode</label>
                <select class="form-control" data-lab-field="clr_mode" id="labClrMode" onchange="labClrModeChanged()">
                    <option value="auto" ${clrMode === 'auto' ? 'selected' : ''}>Automatic — correct observed LR for temperature</option>
                    <option value="manual" ${clrMode === 'manual' ? 'selected' : ''}>Manual — CLR already corrected</option>
                </select>
            </div>
            <div id="labObservedLrBox">
                <label>Observed lactometer reading (OLR)</label>
                <input class="form-control" type="number" step="0.01" data-lab-field="observed_lr" value="${t.observed_lr === null || t.observed_lr === undefined ? '' : labEsc(t.observed_lr)}">
            </div>
            <div id="labAutoTempBox">
                <label>Milk temperature °C</label>
                <input class="form-control" type="number" step="0.1" data-lab-field="actual_temperature" value="${t.actual_temperature === null || t.actual_temperature === undefined ? '' : labEsc(t.actual_temperature)}">
            </div>
            <div id="labManualClrBox" style="display:${clrMode === 'manual' ? 'block' : 'none'}">
                <label>Corrected lactometer reading (CLR)</label>
                <input class="form-control" type="number" step="0.01" data-lab-field="corrected_clr" value="${t.manual_clr === null || t.manual_clr === undefined ? (t.corrected_lr !== null && t.corrected_lr !== undefined ? labEsc(t.corrected_lr) : '') : labEsc(t.manual_clr)}">
                <div style="font-size:11px;color:var(--text-light)">Enter an already temperature-corrected CLR. No second correction is applied.</div>
            </div>
            ${labInput('Lactometer calibration °C', 'calibration_temperature', cal, { type: 'number', step: '0.1' })}
            <div id="labMethodBox" style="display:${clrMode === 'auto' ? 'block' : 'none'}">
                <label>Correction method</label>
                <select class="form-control" data-lab-field="correction_method" id="labCorrectionMethod" onchange="labLactoMethodChanged()">
                    <option value="linear" ${method === 'linear' ? 'selected' : ''}>Linear correction factor</option>
                    <option value="table" ${method === 'table' ? 'selected' : ''}>Manufacturer correction table</option>
                </select>
            </div>
            ${labInput('Correction factor', 'correction_factor', factor, { type: 'number', step: '0.0001' })}
            <div id="labCorrectionTableBox" style="display:${clrMode === 'auto' && method === 'table' ? 'block' : 'none'}">
                <label>Correction table (one “temperature:correction” per line)</label>
                <textarea class="form-control" rows="4" id="labCorrectionTable" placeholder="20:-1.4&#10;27:0&#10;35:1.6">${labEsc(tableText)}</textarea>
            </div>
            <div>
                <label>Fat source</label>
                <select class="form-control" data-lab-field="fat_source" id="labFatSource" onchange="labLactoSourceChanged()">
                    <option value="manual" ${source === 'manual' ? 'selected' : ''}>Manually entered fat</option>
                    <option value="analyser" ${source === 'analyser' ? 'selected' : ''}>Milk analyser fat</option>
                    <option value="gerber" ${source === 'gerber' ? 'selected' : ''}>Gerber measured fat</option>
                </select>
            </div>
            ${labInput('Fat % (used when fat source = manual)', 'fat_value', t.fat_value, { type: 'number', step: '0.01' })}
            <div>
                <label>SNF result source</label>
                <select class="form-control" data-lab-field="snf_source" id="labSnfSource" onchange="labSnfSourceChanged()">
                    <option value="calculated" ${snfSource === 'calculated' ? 'selected' : ''}>Calculated from formula</option>
                    <option value="manual" ${snfSource === 'manual' ? 'selected' : ''}>Manually entered SNF</option>
                </select>
            </div>
            <div id="labManualSnfBox" style="display:${snfSource === 'manual' ? 'block' : 'none'}">
                <label>Manual SNF %</label>
                <input class="form-control" type="number" step="0.01" data-lab-field="manual_snf" value="${t.manual_snf === null || t.manual_snf === undefined ? '' : labEsc(t.manual_snf)}">
            </div>
            <div id="labManualReasonBox" style="display:${snfSource === 'manual' ? 'block' : 'none'}">
                <label>Reason for manual SNF *</label>
                <input class="form-control" data-lab-field="manual_reason" value="${labEsc(t.manual_reason || '')}" placeholder="e.g., analyser reading verified">
            </div>
            ${labInput('Operator / Technician', 'technician', t.technician)}
        </div>
        <div style="margin-top:10px;display:flex;gap:6px;flex-wrap:wrap">
            <button class="btn btn-primary" onclick="labSave('lactometer')">Calculate &amp; save</button>
            <button class="btn btn-secondary" onclick="labPreviewLactometer()">Calculate only (no save)</button>
        </div>
        <div id="labLactoResult" style="margin-top:10px"></div>
        ${state.lactometer ? labLactoStoredHtml(state.lactometer, snf, storedFlags) : ''}`;
}

function labClrModeChanged() {
    const mode = document.getElementById('labClrMode').value;
    const manualBox = document.getElementById('labManualClrBox');
    const autoTempBox = document.getElementById('labAutoTempBox');
    const methodBox = document.getElementById('labMethodBox');
    const tableBox = document.getElementById('labCorrectionTableBox');
    const observedBox = document.getElementById('labObservedLrBox');
    if (manualBox) manualBox.style.display = mode === 'manual' ? 'block' : 'none';
    if (autoTempBox) autoTempBox.style.display = mode === 'auto' ? 'block' : 'none';
    if (methodBox) methodBox.style.display = mode === 'auto' ? 'block' : 'none';
    if (observedBox) observedBox.style.display = mode === 'auto' ? 'block' : 'none';
    if (tableBox) tableBox.style.display = mode === 'auto' && (document.getElementById('labCorrectionMethod') || {}).value === 'table' ? 'block' : 'none';
}

function labSnfSourceChanged() {
    const manual = document.getElementById('labSnfSource').value === 'manual';
    for (const id of ['labManualSnfBox', 'labManualReasonBox']) {
        const el = document.getElementById(id);
        if (el) el.style.display = manual ? 'block' : 'none';
    }
}

function labLactoMethodChanged() {
    const method = document.getElementById('labCorrectionMethod').value;
    const box = document.getElementById('labCorrectionTableBox');
    if (box) box.style.display = method === 'table' ? 'block' : 'none';
}

function labLactoSourceChanged() {
    const source = document.getElementById('labFatSource').value;
    if (source !== 'manual') showToast('The fat value will be taken from the saved ' + source + ' reading.', 'info');
}

function labReadCorrectionTable() {
    const el = document.getElementById('labCorrectionTable');
    if (!el) return [];
    return el.value.split('\n').map(line => line.trim()).filter(Boolean).map(line => {
        const [temp, correction] = line.split(':');
        return { temp: Number(temp), correction: Number(correction) };
    }).filter(p => Number.isFinite(p.temp) && Number.isFinite(p.correction));
}

async function labPreviewLactometer() {
    const card = document.getElementById('labLactoResult');
    if (!card) return;
    const values = labCollect(card.closest('.card'));
    if (values.correction_method === 'table') {
        try { values.correction_table = labReadCorrectionTable(); } catch (e) { /* ignore */ }
    }
    const out = labComputeLactometerPreview(values, _labState.settings);
    if (out.error) { card.innerHTML = `<div style="color:#b91c1c;font-size:13px">${labEsc(out.error)}</div>`; return; }
    card.innerHTML = labLactoResultHtml(out);
}

/** Mirrors shared/operations/lab.js computeLactometer + computeSnf exactly. */
function labComputeLactometerPreview(v, settings) {
    const num = (x) => (x === null || x === undefined || x === '' || !Number.isFinite(Number(x))) ? null : Number(x);
    const s = (settings && settings.lactometer) || {};
    const snfS = (settings && settings.snf) || {};
    const val = (settings && settings.validation) || {};
    const alerts = (settings && settings.alerts) || {};
    const mode = v.clr_mode === 'manual' ? 'manual' : 'auto';
    const observed = num(v.observed_lr), temp = num(v.actual_temperature);
    const cal = num(v.calibration_temperature) !== null ? num(v.calibration_temperature) : num(s.calibration_temperature);
    const method = v.correction_method || s.correction_method || 'linear';
    const factor = num(v.correction_factor) !== null ? num(v.correction_factor) : num(s.correction_factor);
    const min = num(s.valid_temp_min) !== null ? num(s.valid_temp_min) : 5;
    const max = num(s.valid_temp_max) !== null ? num(s.valid_temp_max) : 40;
    const decimalsRaw = num(snfS.display_decimals);
    const decimals = decimalsRaw === null ? 2 : Math.max(0, Math.min(4, Math.round(decimalsRaw)));
    const out = { clr_mode: mode, observed_lr: observed, actual_temperature: temp, calibration_temperature: cal, correction_method: method, correction_factor: factor, display_decimals: decimals };
    let corrected = null;
    if (mode === 'manual') {
        const manual = num(v.corrected_clr !== undefined && v.corrected_clr !== '' ? v.corrected_clr : v.manual_clr);
        if (manual === null) return { error: 'Corrected lactometer reading (CLR) is required in manual CLR mode.' };
        if (manual <= 0) return { error: 'Corrected lactometer reading must be greater than zero.' };
        if (temp !== null && temp < 0) return { error: 'Milk temperature cannot be negative.' };
        out.manual_clr = manual;
        out.correction_method = 'manual';
        out.correction_factor = null;
        out.temperature_correction = null;
        corrected = manual;
    } else {
        if (observed === null) return { error: 'Observed lactometer reading is required.' };
        if (observed <= 0) return { error: 'Observed lactometer reading must be greater than zero.' };
        if (temp === null) return { error: 'Actual milk temperature is required — no correction can be calculated without it.' };
        if (temp < 0) return { error: 'Milk temperature cannot be negative.' };
        if (cal === null) return { error: 'Lactometer calibration temperature is required.' };
        const diff = temp - cal;
        if (temp < min || temp > max) return { error: `Actual temperature ${temp}°C is outside the validated correction range (${min}–${max}°C).` };
        let correction = null;
        if (method === 'table') {
            const points = (v.correction_table || []).slice().sort((a, b) => a.temp - b.temp);
            if (points.length < 2) return { error: 'A correction table with at least two temperature points is required.' };
            if (temp < points[0].temp || temp > points[points.length - 1].temp) return { error: 'Actual temperature is outside the configured correction table.' };
            const exact = points.find(p => p.temp === temp);
            if (exact) correction = exact.correction;
            else for (let i = 0; i < points.length - 1; i++) {
                const a = points[i], b = points[i + 1];
                if (temp > a.temp && temp < b.temp) {
                    correction = a.correction + (temp - a.temp) / (b.temp - a.temp) * (b.correction - a.correction);
                    break;
                }
            }
        } else {
            if (factor === null) return { error: 'A correction factor is required for the linear method.' };
            correction = diff * factor;
        }
        out.temperature_difference = diff;
        out.temperature_correction = correction;
        corrected = observed + correction;
    }
    const fat = num(v.fat_value !== undefined && v.fat_value !== '' ? v.fat_value : v.fat);
    out.corrected_lr = corrected;
    out.fat_value = fat;
    if (fat === null) { out.snf_error = 'A fat value is required to estimate SNF.'; return out; }
    if (fat < 0) return { error: 'Fat % cannot be negative.' };
    const snfRaw = corrected / (num(snfS.lr_divisor) || 4) + (num(snfS.fat_coefficient) !== null ? num(snfS.fat_coefficient) : 0.21) * fat
        + (num(snfS.constant) !== null ? num(snfS.constant) : 0.36);
    const p = Math.pow(10, decimals);
    out.est_snf = snfRaw;
    out.est_snf_display = Math.round((snfRaw + Number.EPSILON) * p) / p;
    out.total_solids = fat + snfRaw;
    out.specific_gravity = 1 + corrected / 1000;
    out.formula_version = snfS.formula_version || 'richmond-v1';
    const flags = [];
    if (num(val.fat_min) !== null && fat < num(val.fat_min)) flags.push(`Fat ${fat}% is below the usual range.`);
    if (num(val.fat_max) !== null && fat > num(val.fat_max)) flags.push(`Fat ${fat}% is above the usual range.`);
    if (num(val.clr_min) !== null && corrected < num(val.clr_min)) flags.push(`Corrected CLR ${corrected} is below the usual range.`);
    if (num(val.clr_max) !== null && corrected > num(val.clr_max)) flags.push(`Corrected CLR ${corrected} is above the usual range.`);
    if (num(val.snf_min) !== null && out.est_snf_display < num(val.snf_min)) flags.push(`SNF ${out.est_snf_display}% is below the usual range.`);
    if (num(val.snf_max) !== null && out.est_snf_display > num(val.snf_max)) flags.push(`SNF ${out.est_snf_display}% is above the usual range.`);
    if (num(alerts.low_snf) !== null && out.est_snf_display < num(alerts.low_snf)) flags.push(`Low SNF: below the alert level ${alerts.low_snf}%.`);
    out.flags = flags;
    out.flag_status = flags.length ? 'unusual' : 'normal';
    return out;
}

function labLactoResultHtml(out) {
    return `
        <div class="card" style="padding:10px;background:#f8fafc">
            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:6px;font-size:13px">
                <div>CLR mode: <strong>${labEsc(out.clr_mode || 'auto')}</strong></div>
                <div>Observed LR: <strong>${labNum(out.observed_lr, 2)}</strong></div>
                <div>Actual temperature: <strong>${labNum(out.actual_temperature, 1)} °C</strong></div>
                <div>Calibration temperature: <strong>${labNum(out.calibration_temperature, 1)} °C</strong></div>
                ${out.temperature_difference !== undefined ? `<div>Temperature difference: <strong>${labNum(out.temperature_difference, 2)}</strong></div>` : ''}
                ${out.temperature_correction !== null && out.temperature_correction !== undefined ? `<div>Temperature correction: <strong>${labNum(out.temperature_correction, 2)}</strong></div>` : '<div>Temperature correction: <strong>none (manual CLR)</strong></div>'}
                <div>Corrected LR: <strong>${labNum(out.corrected_lr, 2)}</strong></div>
                <div>Correction method: <strong>${labEsc(out.correction_method)}</strong></div>
                ${out.correction_factor !== null && out.correction_factor !== undefined && out.correction_method !== 'table' ? `<div>Correction factor: <strong>${labNum(out.correction_factor, 4)}</strong></div>` : ''}
                ${out.est_snf_display !== undefined ? `<div>SNF: <strong>${labNum(out.est_snf_display, out.display_decimals)}%</strong></div>` : ''}
                ${out.est_snf !== undefined ? `<div>SNF (raw): <strong>${labNum(out.est_snf, 4)}%</strong></div>` : ''}
                ${out.total_solids !== undefined ? `<div>Total solids: <strong>${labNum(out.total_solids, 2)}%</strong></div>` : ''}
                ${out.specific_gravity !== undefined ? `<div>Specific gravity: <strong>${labNum(out.specific_gravity, 4)}</strong></div>` : ''}
            </div>
            ${out.est_snf !== undefined ? `<div style="font-size:11px;color:var(--text-light);margin-top:6px">SNF uses Richmond's formula (version ${labEsc(out.formula_version)}; display rounding ${labEsc(out.display_decimals)} dp) with fat ${labNum(out.fat_value, 2)}%. Calculated at ${labEsc(new Date().toLocaleString())}.</div>` : ''}
            ${(out.flags && out.flags.length) ? `<div style="margin-top:6px;color:#c2410c;font-size:12px">⚠️ ${out.flags.map(labEsc).join('<br>')}</div>` : ''}
            ${out.snf_error ? `<div style="color:#b91c1c;font-size:12px;margin-top:6px">${labEsc(out.snf_error)}</div>` : ''}
        </div>`;
}

function labLactoStoredHtml(t, snf, flags) {
    const list = flags || [];
    return `
        <div style="margin-top:14px;border-top:1px solid var(--border);padding-top:10px">
            <h4 style="margin:0 0 6px">Stored calculation</h4>
            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:6px;font-size:13px">
                <div>CLR mode: <strong>${labEsc(t.clr_mode || 'auto')}</strong></div>
                <div>Observed LR: <strong>${labNum(t.observed_lr, 2)}</strong></div>
                ${t.manual_clr !== null && t.manual_clr !== undefined ? `<div>Manual CLR: <strong>${labNum(t.manual_clr, 2)}</strong></div>` : ''}
                <div>Fat source: <strong>${labEsc(t.fat_source)}</strong></div>
                <div>Fat: <strong>${labNum(t.fat_value, 2)}%</strong></div>
                <div>Temp difference: <strong>${labNum(t.temperature_difference, 2)}</strong></div>
                <div>Correction: <strong>${t.clr_mode === 'manual' ? 'none' : labNum(t.temperature_correction, 2)}</strong></div>
                <div>Corrected LR: <strong>${labNum(t.corrected_lr, 2)}</strong></div>
                <div>SNF: <strong>${labNum(t.est_snf, t.display_decimals !== undefined && t.display_decimals !== null ? t.display_decimals : 2)}%</strong></div>
                <div>SNF source: <strong>${labEsc(t.snf_source || 'calculated')}</strong></div>
                ${t.manual_snf !== null && t.manual_snf !== undefined ? `<div>Manual SNF: <strong>${labNum(t.manual_snf, 2)}%</strong></div>` : ''}
                ${t.manual_reason ? `<div>Manual reason: <strong>${labEsc(t.manual_reason)}</strong></div>` : ''}
                <div>Total solids: <strong>${labNum(t.total_solids, 2)}%</strong></div>
                <div>Specific gravity: <strong>${labNum(t.specific_gravity, 4)}</strong></div>
                <div>Formula: <strong>${labEsc(t.formula_version)}</strong></div>
                <div>Calculated at: <strong>${labEsc(t.calculated_at || '—')}</strong></div>
                <div>Performed by: <strong>${labEsc(t.technician || '—')}</strong></div>
                <div>Approved by: <strong>${labEsc(t.approved_by || 'not approved')}</strong>${t.approved_at ? ' · ' + labEsc(t.approved_at) : ''}</div>
            </div>
            ${list.length ? `<div style="margin-top:6px;color:#c2410c;font-size:12px">⚠️ ${list.map(labEsc).join('<br>')}</div>` : ''}
            <div style="margin-top:8px">
                <button class="btn btn-secondary" onclick="labApproveResult()">Record approval</button>
            </div>
            <div style="font-size:11px;color:var(--text-light);margin-top:6px">Richmond SNF — formula version ${labEsc(snf.formula_version || t.formula_version)}. Original readings are kept in the sample's calculation history.</div>
        </div>`;
}

async function labApproveResult() {
    const id = labSampleId();
    if (!id) return;
    const user = window._currentUser || {};
    let approver = user.name || user.username || '';
    if (typeof prompt === 'function') {
        approver = prompt('Approved by:', approver) || '';
    }
    if (!approver.trim()) { showToast('Approver name is required', 'warning'); return; }
    const result = await window.api.approveLabResult({ sample_id: id, approved_by: approver.trim() });
    if (!result.success) { showToast(result.error || 'Could not record approval', 'error'); return; }
    _labState.sample = result.data;
    showToast('Approval recorded');
    labRender();
}

function labGerberHtml() {
    const state = labSelectedSample();
    if (!state) return `${labSampleBar()}<div class="card" style="padding:16px">Select or create a sample to record a Gerber test.</div>`;
    const g = state.gerber || {};
    const s = _labState.settings || {};
    const machines = _labState.equipment || [];
    const machineOptions = machines.map(m => `<option value="${m.id}" ${Number(g.machine_id) === Number(m.id) ? 'selected' : ''}>${labEsc(m.name)}${m.operating_rpm ? ' · ' + labNum(m.operating_rpm, 0) + ' RPM' : ''}</option>`).join('');
    const tol = g.duplicate_tolerance !== null && g.duplicate_tolerance !== undefined ? g.duplicate_tolerance : ((s.gerber || {}).duplicate_tolerance || 0.10);
    const sop = g.sop_version || (s.gerber || {}).sop_version || 'gerber-sop-1';

    const steps = [
        'Properly mix the milk sample.',
        'Identify the milk sample and the butyrometer.',
        'Prepare the butyrometer using the approved Gerber procedure.',
        'Add the prescribed quantities of sulphuric acid, milk and amyl alcohol with calibrated equipment.',
        'Mix according to the approved laboratory procedure.',
        'Check that the butyrometer is properly sealed and suitable for centrifugation.',
        'Load butyrometers in balanced, opposing positions.',
        'Confirm all positions are balanced and the lid is secured.',
        'Set the verified centrifugation speed and timer.',
        'Run the centrifuge.',
        'Allow the rotor to stop safely.',
        'Apply the prescribed temperature-controlled water-bath procedure.',
        'Read the separated fat column on the graduated butyrometer.',
        'Record the Gerber fat percentage.',
        'Save the test result.'
    ];

    return `${labSampleBar()}${labSampleStrip(state)}
        <div class="card" style="margin-top:12px;padding:14px">
            <h3 style="margin-top:0">Gerber fat test</h3>
            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:8px">
                <div><label>Machine</label>
                    <select class="form-control" data-lab-field="machine_id">
                        <option value="">— select —</option>${machineOptions}
                    </select></div>
                ${labInput('Butyrometer ID', 'butyrometer_id', g.butyrometer_id)}
                ${labInput('Butyrometers used', 'butyrometer_count', g.butyrometer_count, { type: 'number', step: '1' })}
                ${labInput('Butyrometer type / range', 'butyrometer_type', g.butyrometer_type)}
                ${labInput('Milk sample temperature °C', 'milk_temperature', g.milk_temperature, { type: 'number', step: '0.1' })}
                ${labInput('Milk volume used (ml)', 'milk_volume_ml', g.milk_volume_ml, { type: 'number', step: '0.1' })}
                ${labInput('Sulphuric acid (ml)', 'acid_ml', g.acid_ml, { type: 'number', step: '0.1' })}
                ${labInput('Amyl alcohol (ml)', 'amyl_alcohol_ml', g.amyl_alcohol_ml, { type: 'number', step: '0.1' })}
                ${labInput('Centrifuge RPM', 'rpm', g.rpm, { type: 'number', step: '1' })}
                ${labInput('Rotor effective radius (cm)', 'rotor_radius_cm', g.rotor_radius_cm, { type: 'number', step: '0.1' })}
                ${labInput('Calculated RCF', 'rcf', g.rcf, { type: 'number', step: '1', readonly: true, hint: 'RCF = 1.118 × 10⁻⁵ × radius (cm) × RPM²' })}
                ${labInput('Centrifugation duration (min)', 'duration_min', g.duration_min, { type: 'number', step: '0.5' })}
                ${labInput('Water bath temperature °C', 'water_bath_temperature', g.water_bath_temperature, { type: 'number', step: '0.1' })}
                ${labInput('Water bath duration (min)', 'water_bath_minutes', g.water_bath_minutes, { type: 'number', step: '0.5' })}
                ${labInput('Gerber reading 1 (%)', 'reading_1', g.reading_1, { type: 'number', step: '0.01' })}
                ${labInput('Gerber reading 2 (%) — optional duplicate', 'reading_2', g.reading_2, { type: 'number', step: '0.01' })}
                ${labInput('Duplicate tolerance (pp)', 'duplicate_tolerance', tol, { type: 'number', step: '0.01' })}
                ${labInput('SOP version', 'sop_version', sop)}
                ${labInput('Technician', 'technician', g.technician)}
                ${labInput('Tested at', 'tested_at', g.tested_at, { placeholder: 'YYYY-MM-DD HH:MM' })}
            </div>
            <div style="margin-top:8px">${labInput('Remarks', 'remarks', g.remarks)}</div>
            <div style="margin-top:10px"><button class="btn btn-primary" onclick="labSave('gerber')">Save Gerber test</button></div>
            ${g.id ? `
                <div style="margin-top:10px;display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:6px;font-size:13px">
                    <div>Average fat: <strong>${labNum(g.average_fat, 2)}%</strong></div>
                    <div>Duplicate difference: <strong>${labNum(g.difference, 2)} pp</strong></div>
                    <div>RCF: <strong>${labNum(g.rcf, 0)}</strong></div>
                </div>
                ${g.duplicate_flag ? `<div style="margin-top:8px;color:#c2410c;font-size:13px;font-weight:600">Repeat test recommended: duplicate readings exceed the approved tolerance (${labNum(g.duplicate_tolerance, 2)} pp).</div>` : ''}` : ''}
        </div>
        <div class="card" style="margin-top:12px;padding:14px">
            <h3 style="margin-top:0">Gerber workflow checklist</h3>
            <div style="font-size:13px">${steps.map((step, i) => `
                <label style="display:flex;gap:8px;align-items:flex-start;margin-bottom:4px">
                    <input type="checkbox" style="margin-top:3px">
                    <span><strong>${i + 1}.</strong> ${labEsc(step)}</span>
                </label>`).join('')}</div>
            <div style="margin-top:10px;border-left:4px solid #b91c1c;padding:8px 10px;background:#fef2f2;font-size:12px">
                <strong>Safety:</strong> never open the machine while the rotor is moving · never apply the manual brake before the permitted braking stage ·
                never operate with unbalanced tubes · wear PPE for concentrated sulphuric acid · only trained staff handle reagents ·
                never run damaged butyrometers. The software records settings; the operator physically operates the centrifuge.
            </div>
        </div>`;
}

function labFreshnessForm(state) {
    const existing = {};
    for (const row of state.freshness || []) existing[row.test_type] = row;
    const card = (type, body) => {
        const row = existing[type] || {};
        return `
            <div class="card" style="margin-bottom:10px;padding:12px">
                <h4 style="margin:0 0 8px">${LAB_TEST_META[type].label}</h4>
                <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px">${body(row)}</div>
                <div style="margin-top:8px">
                    <button class="btn btn-primary" onclick="labSaveFreshness('${type}', this)">Save ${LAB_TEST_META[type].label}</button>
                </div>
            </div>`;
    };
    const resultSelect = (type, row) => `<div><label>Result</label>
        <select class="form-control" data-lab-field="result">
            ${LAB_TEST_META[type].result.map(r => `<option value="${r}" ${row.result === r ? 'selected' : ''}>${r.replace('_', ' ')}</option>`).join('')}
        </select></div>`;

    return `
        ${card('alcohol', row => `
            ${resultSelect('alcohol', row)}
            ${labInput('Milk volume (ml)', 'sample_volume_ml', row.sample_volume_ml, { type: 'number', step: '0.1' })}
            ${labInput('Alcohol concentration (%)', 'alcohol_percent', row.alcohol_percent, { type: 'number', step: '0.1' })}
            ${labInput('Alcohol volume (ml)', 'alcohol_volume_ml', row.alcohol_volume_ml, { type: 'number', step: '0.1' })}
            ${labInput('Observation', 'observation', row.observation)}
            ${labInput('Technician', 'technician', row.technician)}
            ${labInput('Tested at', 'tested_at', row.tested_at)}
            ${labInput('Remarks', 'remarks', row.remarks)}`)}
        ${card('cob', row => `
            ${resultSelect('cob', row)}
            ${labInput('Observation', 'observation', row.observation)}
            ${labInput('Technician', 'technician', row.technician)}
            ${labInput('Tested at', 'tested_at', row.tested_at)}
            ${labInput('Remarks', 'remarks', row.remarks)}`)}
        ${card('ph', row => `
            ${resultSelect('ph', row)}
            ${labInput('Measured pH', 'measured_ph', row.measured_ph, { type: 'number', step: '0.01' })}
            ${labInput('Instrument ID', 'instrument_id', row.instrument_id)}
            ${labInput('Calibration status', 'calibration_status', row.calibration_status)}
            ${labInput('Technician', 'technician', row.technician)}
            ${labInput('Tested at', 'tested_at', row.tested_at)}
            ${labInput('Remarks', 'remarks', row.remarks)}`)}
        ${card('acidity', row => `
            ${resultSelect('acidity', row)}
            ${labInput('Titration result (ml)', 'titration_ml', row.titration_ml, { type: 'number', step: '0.01' })}
            ${labInput('Normality', 'normality', row.normality, { type: 'number', step: '0.001' })}
            ${labInput('Sample volume (ml)', 'sample_volume_ml', row.sample_volume_ml, { type: 'number', step: '0.1' })}
            ${labInput('Method', 'method', row.method)}
            ${labInput('Calculated acidity', 'acidity_value', row.acidity_value, { type: 'number', step: '0.001' })}
            ${labInput('Unit', 'acidity_unit', row.acidity_unit, { placeholder: '% lactic acid' })}
            ${labInput('Approved limit', 'limit_value', row.limit_value, { type: 'number', step: '0.001' })}
            ${labInput('Technician', 'technician', row.technician)}
            ${labInput('Tested at', 'tested_at', row.tested_at)}
            ${labInput('Remarks', 'remarks', row.remarks)}`)}
        <p style="font-size:11px;color:var(--text-light)">Limits come from Laboratory Settings and must follow the applicable milk standard and approved SOP.</p>`;
}

function labAdulterationHtml() {
    const state = labSelectedSample();
    if (!state) return `${labSampleBar()}<div class="card" style="padding:16px">Select or create a sample to screen for adulteration.</div>`;
    const existing = {};
    for (const row of state.adulteration || []) existing[row.test_type] = row;
    const settings = _labState.settings || {};
    const tests = ['water', 'starch', 'urea', 'detergent', 'neutralizer', 'formalin', 'preservative', 'other'];
    const labels = {
        water: 'Added water screening', starch: 'Starch', urea: 'Urea', detergent: 'Detergent',
        neutralizer: 'Neutralizers', formalin: 'Formalin', preservative: 'Preservatives', other: 'Other approved test'
    };
    const rows = tests.map(type => {
        const row = existing[type] || {};
        return `<tr>
            <td>${labEsc(labels[type])}</td>
            <td><input class="form-control" data-lab-field="method" value="${labEsc(row.method || '')}" placeholder="Method"></td>
            <td><input class="form-control" data-lab-field="reagent" value="${labEsc(row.reagent || '')}" placeholder="Reagent / kit"></td>
            <td><select class="form-control" data-lab-field="result">
                ${['not_tested', 'negative', 'positive', 'inconclusive'].map(r =>
                    `<option value="${r}" ${row.result === r ? 'selected' : ''}>${r.replace('_', ' ')}</option>`).join('')}
            </select></td>
            <td><input class="form-control" data-lab-field="technician" value="${labEsc(row.technician || '')}"></td>
            <td><button class="btn btn-secondary" onclick="labSaveAdulteration('${type}', this)">Save</button></td>
        </tr>`;
    }).join('');

    return `${labSampleBar()}${labSampleStrip(state)}
        <div class="card" style="margin-top:12px;padding:14px">
            <h3 style="margin-top:0">Adulteration screening</h3>
            <div class="table-container">
                <table class="data-table">
                    <thead><tr><th>Test</th><th>Method</th><th>Reagent / kit</th><th>Result</th><th>Technician</th><th></th></tr></thead>
                    <tbody>${rows}</tbody>
                </table>
            </div>
            <div style="margin-top:10px;font-size:12px;color:var(--text-light)">
                Lactometer readings alone cannot confirm added water — freezing-point testing is preferred.
                A negative screening test does not guarantee the complete absence of adulteration.
                A positive screening result holds the sample for confirmation by a validated method before any rejection.
                Configured action: <strong>${labEsc(((settings.adulteration || {}).positive_action) || 'hold')}</strong>.
            </div>
        </div>`;
}

function labPhysicalForm(state) {
    const p = state.physical || {};
    const options = ['not_tested', 'normal', 'warning', 'abnormal'];
    return `
        <h3 style="margin-top:0">Physical milk quality inspection</h3>
        <p style="font-size:12px;color:var(--text-light)">This is a visual inspection, not a microbiological examination.</p>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:8px">
            ${labInput('Colour', 'colour', p.colour)}
            ${labInput('Smell', 'smell', p.smell)}
            ${labInput('Appearance', 'appearance', p.appearance)}
            ${labInput('Visible foreign matter', 'foreign_matter', p.foreign_matter)}
            ${labInput('Abnormal particles', 'abnormal_particles', p.abnormal_particles)}
            ${labInput('Clots', 'clots', p.clots)}
            ${labInput('Flakes', 'flakes', p.flakes)}
            ${labInput('Sediment observation', 'sediment', p.sediment)}
            ${labInput('Other abnormal characteristics', 'other', p.other)}
            <div><label>Overall inspection status</label>
                <select class="form-control" data-lab-field="status">
                    ${options.map(o => `<option value="${o}" ${p.status === o ? 'selected' : ''}>${o.replace('_', ' ')}</option>`).join('')}
                </select></div>
            ${labInput('Inspected by', 'technician', p.technician)}
            ${labInput('Inspected at', 'inspected_at', p.inspected_at)}
        </div>
        <div style="margin-top:8px">${labInput('Remarks', 'remarks', p.remarks)}</div>
        <div style="margin-top:10px"><button class="btn btn-primary" onclick="labSave('physical')">Save inspection</button></div>`;
}

// ── saving ──────────────────────────────────────────────────────────────────

async function labSave(kind) {
    const id = labSampleId();
    if (!id) { showToast('Select a sample first', 'warning'); return; }
    const body = document.getElementById('labTabBody');
    const data = labCollect(body);
    data.sample_id = id;
    let call;
    if (kind === 'analyser') call = window.api.saveLabAnalyser;
    else if (kind === 'lactometer') {
        if (data.correction_method === 'table') data.correction_table = labReadCorrectionTable();
        call = window.api.saveLabLactometer;
    } else if (kind === 'gerber') call = window.api.saveLabGerber;
    else if (kind === 'physical') call = window.api.saveLabPhysical;
    else { showToast('Unknown test', 'error'); return; }
    const result = await call(data);
    if (!result.success) { showToast(result.error || 'Could not save the test', 'error'); return; }
    _labState.sample = result.data;
    showToast('Saved — assessment updated');
    await labRefreshSamples();
    labRender();
}

async function labSaveFreshness(type, button) {
    const id = labSampleId();
    if (!id) return;
    const card = button.closest('.card');
    const data = labCollect(card);
    data.sample_id = id;
    data.test_type = type;
    const result = await window.api.saveLabFreshness(data);
    if (!result.success) { showToast(result.error || 'Could not save the test', 'error'); return; }
    _labState.sample = result.data;
    showToast('Freshness test saved');
    labRender();
}

async function labSaveAdulteration(type, button) {
    const id = labSampleId();
    if (!id) return;
    const row = button.closest('tr');
    const data = labCollect(row);
    data.sample_id = id;
    data.test_type = type;
    const result = await window.api.saveLabAdulteration(data);
    if (!result.success) { showToast(result.error || 'Could not save the test', 'error'); return; }
    _labState.sample = result.data;
    showToast('Screening result saved');
    labRender();
}

// ── Supplier quality ────────────────────────────────────────────────────────

function labSupplierHtml() {
    const report = _labState.supplierQuality;
    const rows = report && report.suppliers ? report.suppliers : [];
    const body = rows.map(s => `
        <tr>
            <td>${labEsc(s.name)}</td><td>${labEsc(s.party_code)}</td>
            <td class="text-right">${s.samples_tested}</td>
            <td class="text-right">${labNum(s.avg_fat, 2)}</td>
            <td class="text-right">${labNum(s.avg_snf, 2)}</td>
            <td class="text-right">${labNum(s.avg_total_solids, 2)}</td>
            <td class="text-right">${labNum(s.avg_corrected_lr, 2)}</td>
            <td class="text-right">${labNum(s.avg_milk_temperature, 1)}</td>
            <td class="text-right">${labNum(s.avg_gerber_fat, 2)}</td>
            <td class="text-right">${labNum(s.avg_analyser_fat, 2)}</td>
            <td class="text-right">${labNum(s.avg_analyser_gerber_difference, 2)}</td>
            <td class="text-right">${s.alcohol_failures}</td>
            <td class="text-right">${s.cob_failures}</td>
            <td class="text-right">${s.adulteration_positives}</td>
            <td class="text-right">${labNum(s.accepted_qty, 2)}</td>
            <td class="text-right">${labNum(s.rejected_qty, 2)}</td>
        </tr>`).join('');

    const trend = rows.slice(0, 6).map(s => `
        <div style="margin-bottom:7px">
            <div style="font-size:12px;font-weight:600">${labEsc(s.name)}</div>
            <div style="font-size:11px;color:var(--text-light)">
                ${(s.trend || []).slice(-8).map(t =>
                    `${labEsc(t.period)}: ${labNum(t.avg_fat, 2)}% fat / ${labNum(t.avg_snf, 2)}% SNF`).join(' · ') || 'No trend data'}
            </div>
        </div>`).join('');

    return `
        <div class="card" style="padding:12px;margin-bottom:12px">
            <h3 style="margin-top:0">Supplier-wise quality history</h3>
            <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:flex-end">
                <div><label>From (BS)</label><input id="labSuppFrom" class="form-control" value="${labEsc(_labState.from)}"></div>
                <div><label>To (BS)</label><input id="labSuppTo" class="form-control" value="${labEsc(_labState.to)}"></div>
                <button class="btn btn-primary" onclick="labLoadSupplier()">Apply</button>
                <button class="btn btn-secondary" onclick="labSetTab('reports')">Open reports</button>
            </div>
        </div>
        <div class="card" style="padding:12px">
            <div class="table-container">
                <table class="data-table">
                    <thead><tr>
                        <th>Supplier</th><th>Code</th><th class="text-right">Samples</th>
                        <th class="text-right">Avg Fat</th><th class="text-right">Avg SNF</th>
                        <th class="text-right">Avg TS</th><th class="text-right">Avg Corr. LR</th>
                        <th class="text-right">Avg Temp</th><th class="text-right">Gerber</th>
                        <th class="text-right">Analyser</th><th class="text-right">Diff</th>
                        <th class="text-right">Alcohol ✗</th><th class="text-right">COB ✗</th>
                        <th class="text-right">Adulteration +</th>
                        <th class="text-right">Accepted L</th><th class="text-right">Rejected L</th>
                    </tr></thead>
                    <tbody>${body || '<tr><td colspan="16" style="text-align:center;color:var(--text-light)">No laboratory samples in this period.</td></tr>'}</tbody>
                </table>
            </div>
        </div>
        <div class="card" style="padding:12px;margin-top:12px">
            <h3 style="margin-top:0">Supplier quality comparison</h3>
            ${labSupplierComparisonHtml(rows)}
        </div>
        <div class="card" style="padding:12px;margin-top:12px">
            <h3 style="margin-top:0">Quality trend</h3>
            ${trend || '<div style="color:var(--text-light);font-size:12px">No trend data yet.</div>'}
        </div>`;
}

async function labLoadSupplier() {
    _labState.from = (document.getElementById('labSuppFrom') || {}).value || '';
    _labState.to = (document.getElementById('labSuppTo') || {}).value || '';
    const result = await window.api.getLabSupplierQuality({
        from_date: _labState.from, to_date: _labState.to, group_by: 'day'
    });
    if (!result.success) { showToast(result.error || 'Could not load supplier quality', 'error'); return; }
    _labState.supplierQuality = result.data;
    labRender();
}

// ── Comparison charts (supplier quality) ────────────────────────────────────

/**
 * The four supplier quality comparison charts, in one place so the Supplier
 * Quality tab and the printed report draw exactly the same charts. The same
 * readings also go to the Excel export (shared/export-lab.js) as native charts.
 */
function labSupplierComparisonHtml(rows) {
    const list = rows || [];
    return `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:14px">
        <div>
            ${labBarChart('Average fat % by supplier', list, 'avg_fat', '%', '#1d4ed8')}
            ${labBarChart('Average SNF % by supplier', list, 'avg_snf', '%', '#15803d')}
        </div>
        <div>
            ${labFatComparisonChart(list)}
            ${labBarChart('Average total solids % by supplier', list, 'avg_total_solids', '%', '#7c3aed')}
        </div>
    </div>`;
}

/**
 * Horizontal bar chart. Plain divs, so it stays readable in a narrow window
 * and prints without a canvas library. Colours are literal hex, not theme
 * variables, because the print view is a separate document with no theme.
 */
function labBarChart(title, rows, valueKey, unit, colour, note) {
    const usable = rows.filter(r => r[valueKey] !== null && r[valueKey] !== undefined && Number.isFinite(Number(r[valueKey])));
    const max = usable.reduce((m, r) => Math.max(m, Number(r[valueKey])), 0.0001);
    const bars = usable.map(r => {
        const v = Number(r[valueKey]);
        const width = Math.max(2, (Math.max(v, 0) / max) * 100);
        return `<div style="display:flex;align-items:center;gap:8px;margin-bottom:5px">
            <div style="flex:0 0 36%;min-width:0;font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${labEsc(r.name)}">${labEsc(r.name)}</div>
            <div style="flex:1;min-width:40px;background:#d9dee3;border-radius:4px;height:14px;overflow:hidden">
                <div style="width:${width}%;height:100%;background:${colour};border-radius:4px"></div>
            </div>
            <div style="flex:0 0 62px;text-align:right;font-size:12px;font-weight:600">${labNum(v, 2)}${unit}</div>
        </div>`;
    }).join('');
    return `<div style="margin-bottom:14px;page-break-inside:avoid">
        <div style="font-size:12px;font-weight:700;margin-bottom:6px">${labEsc(title)}</div>
        ${bars || '<div style="color:#666;font-size:12px">No supplier has this reading yet.</div>'}
        ${note ? `<div style="font-size:11px;color:#666;margin-top:2px">${labEsc(note)}</div>` : ''}
    </div>`;
}

/** Two bars per supplier: Gerber fat vs analyser fat, on one shared scale. */
function labFatComparisonChart(rows) {
    const usable = rows.filter(r => r.avg_gerber_fat !== null || r.avg_analyser_fat !== null);
    const max = usable.reduce((m, r) => Math.max(m, Number(r.avg_gerber_fat) || 0, Number(r.avg_analyser_fat) || 0), 0.0001);
    const bar = (value, colour) => {
        const v = Number(value);
        const has = value !== null && value !== undefined && Number.isFinite(v);
        return `<div style="display:flex;align-items:center;gap:6px;margin-bottom:2px">
            <div style="flex:1;background:#d9dee3;border-radius:3px;height:9px;overflow:hidden">
                <div style="width:${has ? Math.max(2, (Math.max(v, 0) / max) * 100) : 0}%;height:100%;background:${colour}"></div>
            </div>
            <div style="flex:0 0 48px;text-align:right;font-size:11px">${has ? labNum(v, 2) + '%' : '—'}</div>
        </div>`;
    };
    const list = usable.map(r => `<div style="margin-bottom:7px">
        <div style="font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${labEsc(r.name)}">${labEsc(r.name)}</div>
        ${bar(r.avg_gerber_fat, '#1d4ed8')}
        ${bar(r.avg_analyser_fat, '#d97706')}
    </div>`).join('');
    return `<div style="margin-bottom:14px;page-break-inside:avoid">
        <div style="font-size:12px;font-weight:700;margin-bottom:6px">Average fat — Gerber vs analyser</div>
        ${list || '<div style="color:#666;font-size:12px">No paired fat readings yet.</div>'}
        <div style="font-size:11px;color:#666;display:flex;gap:12px;flex-wrap:wrap;margin-top:2px">
            <span><span style="display:inline-block;width:9px;height:9px;background:#1d4ed8;border-radius:2px"></span> Gerber</span>
            <span><span style="display:inline-block;width:9px;height:9px;background:#d97706;border-radius:2px"></span> Analyser</span>
        </div>
    </div>`;
}

// ── Reports ─────────────────────────────────────────────────────────────────

const LAB_REPORT_OPTIONS = [
    ['daily_quality', 'Daily Milk Quality Report'],
    ['daily_fat_snf', 'Daily Fat and SNF Report'],
    ['supplier_quality', 'Supplier-wise Quality Report'],
    ['cow_vs_buffalo', 'Cow vs Buffalo Comparison'],
    ['shift_comparison', 'Morning vs Evening Comparison'],
    ['low_snf', 'Low-SNF Alert Report'],
    ['abnormal', 'Abnormal Test Report'],
    ['date_range', 'Date-range Laboratory Register'],
    ['gerber', 'Gerber Fat Testing Report'],
    ['comparison', 'Milk Analyser vs Gerber Comparison'],
    ['snf', 'SNF Calculation Report'],
    ['trend', 'Fat and SNF Trend Report'],
    ['freshness', 'Milk Freshness Report'],
    ['adulteration', 'Adulteration Screening Report'],
    ['rejected', 'Rejected Milk Report'],
    ['equipment', 'Laboratory Equipment Maintenance Report']
];

function labReportsHtml() {
    const report = _labState.report;
    const options = LAB_REPORT_OPTIONS.map(([key, label]) =>
        `<option value="${key}" ${_labState.reportKind === key ? 'selected' : ''}>${label}</option>`).join('');
    let table = '<div style="color:var(--text-light);padding:10px">Choose a report and press Load.</div>';
    if (report) {
        const head = report.columns.map(c => `<th>${labEsc(c.label)}</th>`).join('');
        const body = report.rows.slice(0, 500).map(row =>
            `<tr>${report.columns.map(c => `<td>${labEsc(row[c.key])}</td>`).join('')}</tr>`).join('');
        table = `
            <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:6px">
                <div>
                    <div style="font-weight:700">${labEsc(report.title)}</div>
                    <div style="font-size:12px;color:var(--text-light)">${labEsc(report.subtitle)} · ${report.rows.length} row(s)</div>
                </div>
                <div style="display:flex;gap:6px">
                    <button class="btn btn-secondary" onclick="labPrintReport()">Print / PDF</button>
                    <button class="btn btn-secondary" onclick="labExportReport()">Excel</button>
                </div>
            </div>
            <div class="table-container" style="max-height:520px;overflow:auto">
                <table class="data-table"><thead><tr>${head}</tr></thead>
                <tbody>${body || `<tr><td colspan="${report.columns.length}" style="text-align:center;color:var(--text-light)">No records.</td></tr>`}</tbody></table>
            </div>`;
    }
    return `
        <div class="card" style="padding:12px;margin-bottom:12px">
            <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:flex-end">
                <div style="flex:1 1 260px"><label>Report</label>
                    <select id="labReportKind" class="form-control">${options}</select></div>
                <div><label>From (BS)</label><input id="labRepFrom" class="form-control" value="${labEsc(_labState.from)}"></div>
                <div><label>To (BS)</label><input id="labRepTo" class="form-control" value="${labEsc(_labState.to)}"></div>
                <div><label>Sample ID search</label><input id="labRepSearch" class="form-control" value="${labEsc(_labState.search)}"></div>
                <button class="btn btn-primary" onclick="labLoadReport(true)">Load report</button>
                <button class="btn btn-secondary" onclick="labExportAll()">Full lab workbook (Excel)</button>
            </div>
        </div>
        <div class="card" style="padding:12px">${table}</div>`;
}

async function labLoadReport(fromUi) {
    if (fromUi) {
        _labState.reportKind = (document.getElementById('labReportKind') || {}).value || _labState.reportKind;
        _labState.from = (document.getElementById('labRepFrom') || {}).value || '';
        _labState.to = (document.getElementById('labRepTo') || {}).value || '';
        _labState.search = (document.getElementById('labRepSearch') || {}).value || '';
    }
    const result = await window.api.getLabReport({
        kind: _labState.reportKind,
        from_date: _labState.from,
        to_date: _labState.to,
        search: _labState.search
    });
    if (!result.success) { showToast(result.error || 'Could not load the report', 'error'); return; }
    _labState.report = result.data;
    labRender();
}

function labReportPrintHtml() {
    const report = _labState.report;
    if (!report) return '';
    const head = report.columns.map(c => `<th>${labEsc(c.label)}</th>`).join('');
    const body = report.rows.map(row => `<tr>${report.columns.map(c => `<td>${labEsc(row[c.key])}</td>`).join('')}</tr>`).join('');
    return `
        <div class="header">
            <h1>Prarambha Account &amp; Stock Management</h1>
            <h2>${labEsc(report.title)}</h2>
            <p>${labEsc(report.subtitle)}</p>
        </div>
        <table class="data-table"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>
        ${_labState.reportKind === 'supplier_quality' && report.rows.length ? `
            <div class="section-title" style="margin-top:18px">Supplier quality comparison</div>
            ${labSupplierComparisonHtml(report.rows)}` : ''}
        <div class="footer"><div>Printed: ${new Date().toLocaleDateString('en-IN')}</div><div class="signature">Laboratory Signature</div></div>`;
}

function labPrintReport() {
    if (!_labState.report) return;
    printHTML(labReportPrintHtml());
}

async function labExportReport() {
    const result = await window.api.exportLabReport({
        kind: _labState.reportKind,
        from_date: _labState.from,
        to_date: _labState.to,
        search: _labState.search
    });
    if (!result.success) { showToast(result.error || 'Excel export failed', 'error'); return; }
    const written = result.data || result;
    if (written.chartError) {
        showToast('Excel report written, but the comparison charts could not be added: ' + written.chartError, 'warning', 8000);
        return;
    }
    const charts = written.charts || 0;
    showToast((charts ? `Excel report with ${charts} comparison charts written: ` : 'Excel report written: ')
        + (written.filePath || ''));
}

async function labExportAll() {
    const result = await window.api.exportLab({
        from_date: _labState.from,
        to_date: _labState.to
    });
    if (!result.success) { showToast(result.error || 'Excel export failed', 'error'); return; }
    showToast('Laboratory workbook written: ' + (result.filePath || result.data?.filePath || ''));
}

// ── Settings ────────────────────────────────────────────────────────────────

function labSettingsHtml() {
    const s = _labState.settings || {};
    const l = s.lactometer || {}, snf = s.snf || {}, g = s.gerber || {},
        cmp = s.comparison || {}, fresh = s.freshness || {}, comp = s.composition || {};
    const val = s.validation || {}, alerts = s.alerts || {};

    const equipment = (_labState.equipment || []).map(e => `
        <div class="card" style="padding:10px;margin-bottom:8px">
            <div style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:6px">
                <div>
                    <strong>${labEsc(e.name)}</strong>
                    <span style="font-size:12px;color:var(--text-light)"> ${labEsc(e.manufacturer || '')} ${labEsc(e.model || '')} · capacity ${e.capacity || '—'} · ${e.timer_min_minutes || '—'}–${e.timer_max_minutes || '—'} min</span>
                </div>
                <div>${e.verified ? '<span style="color:#15803d;font-size:12px">Verified</span>' : '<span style="color:#c2410c;font-size:12px">Settings not verified</span>'}</div>
            </div>
            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:6px;margin-top:6px;font-size:12px">
                <div>Operating RPM: <strong>${labNum(e.operating_rpm, 0)}</strong></div>
                <div>Radius: <strong>${labNum(e.rotor_radius_cm, 2)} cm</strong></div>
                <div>RCF: <strong>${labNum(e.rcf, 0)}</strong></div>
                <div>Duration: <strong>${labNum(e.validated_duration_min, 1)} min</strong></div>
                <div>Calibration: <strong>${labEsc(e.calibration_date || '—')}</strong></div>
            </div>
            <div style="margin-top:6px;font-size:11px;color:var(--text-light)">${labEsc(e.notes || '')}</div>
            <div style="margin-top:6px"><button class="btn btn-secondary" onclick="labEditEquipment(${e.id})">Edit settings</button></div>
        </div>`).join('');

    return `
        <div class="card" style="padding:14px;margin-bottom:12px">
            <h3 style="margin-top:0">Laboratory settings</h3>
            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:8px">
                ${labInput('Lactometer calibration °C', 'lactometer.calibration_temperature', l.calibration_temperature, { type: 'number', step: '0.1' })}
                ${labInput('Default correction factor', 'lactometer.correction_factor', l.correction_factor, { type: 'number', step: '0.0001' })}
                ${labInput('Valid temperature min °C', 'lactometer.valid_temp_min', l.valid_temp_min, { type: 'number', step: '0.1' })}
                ${labInput('Valid temperature max °C', 'lactometer.valid_temp_max', l.valid_temp_max, { type: 'number', step: '0.1' })}
                ${labInput('SNF formula version', 'snf.formula_version', snf.formula_version)}
                ${labInput('Richmond LR divisor', 'snf.lr_divisor', snf.lr_divisor, { type: 'number', step: '0.01' })}
                ${labInput('Richmond fat coefficient', 'snf.fat_coefficient', snf.fat_coefficient, { type: 'number', step: '0.001' })}
                ${labInput('Richmond constant', 'snf.constant', snf.constant, { type: 'number', step: '0.001' })}
                ${labInput('SNF display decimals (0–4)', 'snf.display_decimals', snf.display_decimals, { type: 'number', step: '1' })}
                ${labInput('Default CLR mode (auto / manual)', 'lactometer.clr_mode', l.clr_mode || 'auto')}
                ${labInput('Low-SNF alert threshold %', 'alerts.low_snf', alerts.low_snf, { type: 'number', step: '0.1' })}
                ${labInput('Usual fat minimum %', 'validation.fat_min', val.fat_min, { type: 'number', step: '0.01' })}
                ${labInput('Usual fat maximum %', 'validation.fat_max', val.fat_max, { type: 'number', step: '0.01' })}
                ${labInput('Usual CLR minimum', 'validation.clr_min', val.clr_min, { type: 'number', step: '0.1' })}
                ${labInput('Usual CLR maximum', 'validation.clr_max', val.clr_max, { type: 'number', step: '0.1' })}
                ${labInput('Usual SNF minimum %', 'validation.snf_min', val.snf_min, { type: 'number', step: '0.01' })}
                ${labInput('Usual SNF maximum %', 'validation.snf_max', val.snf_max, { type: 'number', step: '0.01' })}
                ${labInput('Gerber duplicate tolerance (pp)', 'gerber.duplicate_tolerance', g.duplicate_tolerance, { type: 'number', step: '0.01' })}
                ${labInput('Gerber SOP version', 'gerber.sop_version', g.sop_version)}
                ${labInput('Analyser/Gerber tolerance (pp)', 'comparison.tolerance', cmp.tolerance, { type: 'number', step: '0.01' })}
                ${labInput('Verification multiplier', 'comparison.verification_multiplier', cmp.verification_multiplier, { type: 'number', step: '0.5' })}
                ${labInput('pH minimum', 'freshness.ph_min', fresh.ph_min, { type: 'number', step: '0.01' })}
                ${labInput('Acidity maximum', 'freshness.acidity_max', fresh.acidity_max, { type: 'number', step: '0.001' })}
                ${labInput('Acidity unit', 'freshness.acidity_unit', fresh.acidity_unit)}
                ${labInput('Adulteration positive action (hold / reject)', 'adulteration.positive_action', (s.adulteration || {}).positive_action)}
            </div>
            <h4 style="margin-bottom:4px">Composition minima</h4>
            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:8px">
                ${['cow', 'buffalo', 'mixed'].map(type => `
                    <div style="border:1px solid var(--border);border-radius:6px;padding:8px">
                        <strong style="text-transform:capitalize">${type}</strong>
                        ${labInput('Fat minimum %', `composition.${type}.fat_min`, (comp[type] || {}).fat_min, { type: 'number', step: '0.01' })}
                        ${labInput('SNF minimum %', `composition.${type}.snf_min`, (comp[type] || {}).snf_min, { type: 'number', step: '0.01' })}
                    </div>`).join('')}
            </div>
            <div style="margin-top:10px"><button class="btn btn-primary" onclick="labSaveSettings()">Save settings</button></div>
        </div>
        <div class="card" style="padding:14px">
            <h3 style="margin-top:0">Laboratory equipment</h3>
            ${equipment || '<div style="color:var(--text-light)">No equipment recorded.</div>'}
            <div id="labEquipmentForm" style="margin-top:10px"></div>
            <button class="btn btn-secondary" onclick="labEditEquipment(null)">＋ Add machine</button>
        </div>`;
}

function labEditEquipment(id) {
    const box = document.getElementById('labEquipmentForm');
    if (!box) return;
    const record = id ? (_labState.equipment || []).find(e => Number(e.id) === Number(id)) : {};
    const e = record || {};
    const inputs = LAB_EQUIPMENT_FIELDS.map(([field, label]) =>
        labInput(label, field, e[field], { type: /rpm|radius|rcf|capacity|duration|timer|temperature/.test(field) ? 'number' : 'text', step: '0.01' })).join('');
    box.innerHTML = `
        <div style="border:1px solid var(--border);border-radius:8px;padding:10px">
            <h4 style="margin-top:0">${id ? 'Edit machine settings' : 'New machine'}</h4>
            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:8px">
                ${inputs}
                <div><label>Water bath required</label>
                    <select class="form-control" data-lab-field="water_bath_required">
                        <option value="">Not verified</option>
                        <option value="1" ${e.water_bath_required === 1 ? 'selected' : ''}>Yes</option>
                        <option value="0" ${e.water_bath_required === 0 ? 'selected' : ''}>No</option>
                    </select></div>
                <div><label>Settings verified against documentation</label>
                    <select class="form-control" data-lab-field="verified">
                        <option value="">No</option>
                        <option value="1" ${e.verified ? 'selected' : ''}>Yes</option>
                    </select></div>
            </div>
            <div style="margin-top:8px">${labInput('Notes', 'notes', e.notes)}</div>
            <div style="margin-top:8px">
                <button class="btn btn-primary" onclick="labSaveEquipment(${id || 'null'})">Save machine</button>
                <button class="btn btn-secondary" onclick="document.getElementById('labEquipmentForm').innerHTML=''">Cancel</button>
                ${id ? `<button class="btn btn-secondary" style="color:#b91c1c" onclick="labDeleteEquipment(${id})">Delete</button>` : ''}
            </div>
        </div>`;
}

async function labSaveSettings() {
    const body = document.getElementById('labTabBody');
    const data = {};
    body.querySelectorAll('[data-lab-field]').forEach(el => {
        const path = el.dataset.labField;
        if (path.indexOf('.') === -1) return;
        const parts = path.split('.');
        let cursor = data;
        for (let i = 0; i < parts.length - 1; i++) {
            cursor[parts[i]] = cursor[parts[i]] || {};
            cursor = cursor[parts[i]];
        }
        cursor[parts[parts.length - 1]] = el.value === '' ? null : el.value;
    });
    const result = await window.api.saveLabSettings(data);
    if (!result.success) { showToast(result.error || 'Could not save settings', 'error'); return; }
    _labState.settings = result.data;
    showToast('Laboratory settings saved');
    labRender();
}

async function labSaveEquipment(id) {
    const box = document.getElementById('labEquipmentForm');
    const data = labCollect(box);
    if (id) data.id = id;
    const result = await window.api.saveLabEquipment(data);
    if (!result.success) { showToast(result.error || 'Could not save the machine', 'error'); return; }
    showToast('Machine settings saved');
    const equipment = await window.api.getLabEquipment();
    if (equipment.success) _labState.equipment = equipment.data || [];
    labRender();
}

async function labDeleteEquipment(id) {
    if (typeof confirm === 'function' && !confirm('Delete this machine record?')) return;
    const result = await window.api.deleteLabEquipment(id);
    if (!result.success) { showToast(result.error || 'Could not delete', 'error'); return; }
    const equipment = await window.api.getLabEquipment();
    if (equipment.success) _labState.equipment = equipment.data || [];
    showToast('Machine deleted');
    labRender();
}

// ── exports for inline handlers ─────────────────────────────────────────────

window.renderLabPage = renderLabPage;
window.labSetTab = labSetTab;
window.labSelectSample = labSelectSample;
window.labToggleSampleForm = labToggleSampleForm;
window.labCreateSample = labCreateSample;
window.labOpenSample = labOpenSample;
window.labSave = labSave;
window.labSaveFreshness = labSaveFreshness;
window.labSaveAdulteration = labSaveAdulteration;
window.labReview = labReview;
window.labPreviewLactometer = labPreviewLactometer;
window.labLactoMethodChanged = labLactoMethodChanged;
window.labLactoSourceChanged = labLactoSourceChanged;
window.labClrModeChanged = labClrModeChanged;
window.labSnfSourceChanged = labSnfSourceChanged;
window.labApproveResult = labApproveResult;
window.labLoadSupplier = labLoadSupplier;
window.labLoadReport = labLoadReport;
window.labPrintReport = labPrintReport;
window.labExportReport = labExportReport;
window.labExportAll = labExportAll;
window.labSaveSettings = labSaveSettings;
window.labEditEquipment = labEditEquipment;
window.labSaveEquipment = labSaveEquipment;
window.labDeleteEquipment = labDeleteEquipment;
