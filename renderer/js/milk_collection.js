/**
 * Milk Collection Module
 * Track daily milk intake from farmers with quality parameters
 * Enhanced: Rate type (FORMULA / FIXED), CLR, adulteration test, route/collection center,
 * rate chart integration with date-effective rate lookup.
 */

let milkFilter = { search: '', from_date: '', to_date: '' };

async function renderMilkCollection() {
    const container = document.getElementById('page-milk');
    container.innerHTML = '<div class="loading" style="text-align:center;padding:40px">Loading milk collection data...</div>';

    document.getElementById('topActions').innerHTML = `
        <button class="btn btn-primary" onclick="showMilkCollectionForm()">+ New Collection</button>
        <button class="btn btn-info" onclick="showMilkDashboard()">📊 Summary</button>
        <button class="btn btn-info" onclick="printMilkCollectionsList()">🖨 Print</button>
        <button class="btn btn-primary" onclick="exportMilkCollectionsListPDF()">📄 PDF</button>
    `;

    const [listResult, summaryResult] = await Promise.all([
        window.api.getMilkCollections(milkFilter),
        window.api.getMilkSummary({ date: today() })
    ]);

    const records = listResult.success ? listResult.data : [];
    const summary = summaryResult.success ? summaryResult.data : { todayTotal: { total_liters: 0, total_amount: 0, collection_count: 0 } };

    container.innerHTML = `
        <!-- Summary Cards -->
        <div class="summary-cards" style="grid-template-columns:repeat(4,1fr)">
            <div class="summary-card card-info">
                <span class="label">Today's Collection</span>
                <span class="value" style="font-size:20px">${formatNumber(summary.todayTotal.total_liters)} L</span>
                <span class="sub">${summary.todayTotal.collection_count} collections</span>
            </div>
            <div class="summary-card card-success">
                <span class="label">Today's Amount</span>
                <span class="value" style="font-size:20px">${formatCurrency(summary.todayTotal.total_amount)}</span>
                <span class="sub">Due to farmers</span>
            </div>
            <div class="summary-card card-warning">
                <span class="label">This Week</span>
                <span class="value" style="font-size:20px">${formatNumber(summary.weeklyTotal ? summary.weeklyTotal.liters : 0)} L</span>
                <span class="sub">Total milk collected</span>
            </div>
            <div class="summary-card card-danger">
                <span class="label">Pending Payment</span>
                <span class="value" style="font-size:20px">${formatCurrency(summary.pendingDue || 0)}</span>
                <span class="sub">Due to farmers</span>
            </div>
        </div>

        <!-- Filter -->
        <div class="card" style="margin-bottom:16px">
            <div class="filter-bar">
                <div class="form-group">
                    <label>Search</label>
                    <input type="text" class="form-control" id="milkSearch" placeholder="Collection No or Farmer..." value="${escapeHtml(milkFilter.search)}">
                </div>
                <div class="form-group">
                    <label>From</label>
                    <input type="date" class="form-control" id="milkFrom" value="${milkFilter.from_date}">
                </div>
                <div class="form-group">
                    <label>To</label>
                    <input type="date" class="form-control" id="milkTo" value="${milkFilter.to_date}">
                </div>
                <div class="form-group">
                    <label>&nbsp;</label>
                    <button class="btn btn-primary" onclick="applyMilkFilter()">Filter</button>
                    <button class="btn btn-secondary" onclick="resetMilkFilter()">Reset</button>
                </div>
            </div>
        </div>

        <!-- Milk Collection Table -->
        <div class="card">
            <div class="card-header">
                <h2>Milk Collection Records</h2>
                <span style="font-size:13px;color:var(--text-light)">${records.length} entries</span>
            </div>
            <div class="table-container">
                <table>
                    <thead>
                        <tr>
                            <th>Collection #</th>
                            <th>Date</th>
                            <th>Farmer</th>
                            <th>Route</th>
                            <th>Type</th>
                            <th>Shift</th>
                            <th class="text-right">Liters</th>
                            <th class="text-right">Fat %</th>
                            <th>Rate Type</th>
                            <th class="text-right">Rate</th>
                            <th class="text-right">Amount</th>
                            <th>Status</th>
                            <th class="actions">Actions</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${records.length === 0
                            ? '<tr><td colspan="13" style="text-align:center;padding:30px;color:var(--text-light)">No milk collections found. Record your first collection!</td></tr>'
                            : records.map(r => `
                                <tr>
                                    <td><strong>${escapeHtml(r.collection_no)}</strong></td>
                                    <td>${formatDate(r.date)}</td>
                                    <td>${escapeHtml(r.farmer_name)}</td>
                                    <td style="font-size:11px">${escapeHtml(r.route_name || '-')}</td>
                                    <td><span class="badge ${r.milk_type === 'cow' ? 'badge-info' : r.milk_type === 'buffalo' ? 'badge-warning' : 'badge-success'}">${escapeHtml(r.milk_type)}</span></td>
                                    <td>${escapeHtml(r.shift)}</td>
                                    <td class="text-right"><strong>${formatNumber(r.quantity_liters)}</strong></td>
                                    <td class="text-right">${r.fat_percent ? r.fat_percent.toFixed(1) : '-'}</td>
                                    <td><span class="badge ${r.rate_type === 'formula' ? 'badge-info' : 'badge-success'}">${r.rate_type || 'formula'}</span></td>
                                    <td class="text-right">${formatCurrency(r.rate)}</td>
                                    <td class="text-right">${formatCurrency(r.amount)}</td>
                                    <td>${statusBadge(r.status)}</td>
                                    <td class="actions">
                                        <button class="btn btn-info btn-sm" onclick="viewMilkCollection(${r.id})" title="View">👁</button>
                                        <button class="btn btn-primary btn-sm" onclick="editMilkCollection(${r.id})" title="Edit">✏️</button>
                                        <button class="btn btn-danger btn-sm" onclick="deleteMilkCollection(${r.id})" title="Delete">🗑</button>
                                    </td>
                                </tr>
                            `).join('')
                        }
                    </tbody>
                </table>
            </div>
            ${records.length > 0 ? `
                <div style="padding:12px;text-align:right;font-weight:600;font-size:14px">
                    Total Liters: ${formatNumber(records.reduce((s, r) => s + r.quantity_liters, 0))} |
                    Total Amount: ${formatCurrency(records.reduce((s, r) => s + r.amount, 0))}
                </div>
            ` : ''}
        </div>
    `;

    document.getElementById('milkSearch')?.addEventListener('keyup', (e) => {
        if (e.key === 'Enter') applyMilkFilter();
    });
}

function applyMilkFilter() {
    milkFilter.search = document.getElementById('milkSearch')?.value || '';
    milkFilter.from_date = document.getElementById('milkFrom')?.value || '';
    milkFilter.to_date = document.getElementById('milkTo')?.value || '';
    renderMilkCollection();
}

function resetMilkFilter() {
    milkFilter = { search: '', from_date: '', to_date: '' };
    renderMilkCollection();
}

function generateCollectionNo() {
    const date = new Date();
    const y = date.getFullYear().toString().slice(-2);
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    const rand = String(Math.floor(Math.random() * 9999)).padStart(4, '0');
    return `MILK-${y}${m}${d}-${rand}`;
}

// ============================================================
// Milk Collection Form (Enhanced)
// ============================================================
async function showMilkCollectionForm(recordId = null) {
    // Load farmers + suppliers (both can carry their own pricing rule) and routes
    const [farmersResult, suppliersResult, routesResult, rateChartsResult] = await Promise.all([
        window.api.getParties({ type: 'farmer' }),
        window.api.getParties({ type: 'supplier' }),
        window.api.getRoutes({}),
        window.api.getRateCharts()
    ]);

    const farmersRaw = farmersResult.success ? farmersResult.data : [];
    const suppliersRaw = suppliersResult.success ? suppliersResult.data : [];
    const seenParties = new Set();
    const farmers = [...farmersRaw, ...suppliersRaw].filter(p => {
        if (seenParties.has(p.id)) return false;
        seenParties.add(p.id);
        return true;
    });
    const routes = routesResult.success ? routesResult.data : [];
    const rateCharts = rateChartsResult.success ? rateChartsResult.data : [];

    let record = null;
    if (recordId) {
        const result = await window.api.getMilkCollection(recordId);
        if (result.success) record = result.data;
    }

    const isEdit = !!record;
    const todayStr = today();

    // Opening an existing override must keep the operator's final rate + reason.
    _mcFinalTouched = !!(record && record.calculated_rate != null
        && Math.abs(Number(record.rate) - Number(record.calculated_rate)) > 0.005);
    _mcLastCalc = record && record.calculated_rate != null ? Number(record.calculated_rate) : null;
    _resolveCache = null;

    showModal(`
        <div class="modal-header">
            <h2>${isEdit ? 'Edit Milk Collection' : 'New Milk Collection'}</h2>
            <button class="close-btn" onclick="closeModal()">&times;</button>
        </div>
        <div class="modal-body" style="max-height:75vh;overflow-y:auto">
            <form id="milkCollectionForm">
                <div class="form-row">
                    <div class="form-group">
                        <label>Collection No</label>
                        <input type="text" class="form-control" name="collection_no" value="${escapeHtml(record ? record.collection_no : generateCollectionNo())}" required>
                    </div>
                    <div class="form-group">
                        <label>Date</label>
                        <input type="date" class="form-control" name="date" id="mcDate" value="${record ? record.date : todayStr}" required onchange="refreshEffectiveRate()">
                    </div>
                </div>
                <div class="form-group">
                    <label>Farmer / Supplier *</label>
                    <select class="form-control" name="party_id" id="mcFarmer" required onchange="refreshEffectiveRate()">
                        <option value="">-- Select Farmer / Supplier --</option>
                        ${farmers.map(p => `<option value="${p.id}" ${record && record.party_id === p.id ? 'selected' : ''}>${escapeHtml(p.name)} ${p.phone ? '- ' + escapeHtml(p.phone) : ''}</option>`).join('')}
                    </select>
                    <small style="color:var(--text-light)">The supplier's own pricing rule (fixed or FAT/SNF) is applied automatically</small>
                </div>
                <div class="form-row-3">
                    <div class="form-group">
                        <label>Route / Collection Center</label>
                        <select class="form-control" name="route_id" id="mcRoute">
                            <option value="">-- No Route --</option>
                            ${routes.map(r => `<option value="${r.id}" ${record && record.route_id === r.id ? 'selected' : ''}>${escapeHtml(r.name)} ${r.area ? '(' + escapeHtml(r.area) + ')' : ''}</option>`).join('')}
                        </select>
                    </div>
                    <div class="form-group">
                        <label>Milk Type</label>
                        <select class="form-control" name="milk_type" id="mcMilkType" onchange="refreshEffectiveRate()">
                            <option value="cow" ${record && record.milk_type === 'cow' ? 'selected' : ''}>Cow Milk</option>
                            <option value="buffalo" ${record && record.milk_type === 'buffalo' ? 'selected' : ''}>Buffalo Milk</option>
                            <option value="mixed" ${record && record.milk_type === 'mixed' ? 'selected' : ''}>Mixed</option>
                        </select>
                    </div>
                    <div class="form-group">
                        <label>Shift</label>
                        <select class="form-control" name="shift">
                            <option value="morning" ${record && record.shift === 'morning' ? 'selected' : ''}>Morning</option>
                            <option value="evening" ${record && record.shift === 'evening' ? 'selected' : ''}>Evening</option>
                            <option value="combined" ${record && record.shift === 'combined' ? 'selected' : ''}>Combined</option>
                        </select>
                    </div>
                </div>

                <div class="form-section-title">Rate Calculation</div>
                <div class="form-row-3">
                    <div class="form-group">
                        <label>Rate Type</label>
                        <select class="form-control" name="rate_type" id="mcRateType" onchange="toggleMilkRateType()">
                            <option value="formula" ${(!record || record.rate_type === 'formula') ? 'selected' : ''}>Formula (FAT × Mult + SNF × Mult)</option>
                            <option value="fixed" ${record && record.rate_type === 'fixed' ? 'selected' : ''}>Fixed Rate Per Liter</option>
                        </select>
                    </div>
                    <div class="form-group" id="mcRateChartInfo" style="grid-column:span 2">
                        <div id="mcRateChartDisplay" style="padding:6px 10px;background:var(--bg);border-radius:4px;font-size:12px;color:var(--text-light)">
                            Loading effective rate for ${formatDate(record ? record.date : todayStr)}...
                        </div>
                    </div>
                </div>

                <div id="mcFormulaFields" ${record && record.rate_type === 'fixed' ? 'style="display:none"' : ''}>
                    <div class="form-section-title">Formula Parameters</div>
                    <div class="form-row-4">
                        <div class="form-group">
                            <label>FAT %</label>
                            <input type="number" class="form-control" name="fat_percent" id="mcFat" value="${record ? record.fat_percent : 3.5}" min="0" step="0.1" oninput="calcMilkAmount()">
                        </div>
                        <div class="form-group">
                            <label>SNF %</label>
                            <input type="number" class="form-control" name="snf_percent" id="mcSnf" value="${record ? record.snf_percent : 8.5}" min="0" step="0.1" oninput="calcMilkAmount()">
                        </div>
                        <div class="form-group">
                            <label>CLR (optional)</label>
                            <input type="number" class="form-control" name="clr_percent" id="mcClr" value="${record ? record.clr_percent || '' : ''}" min="0" step="0.1" placeholder="e.g., 28.5">
                        </div>
                        <div class="form-group">
                            <label>Chart Extra / Unit</label>
                            <input type="text" class="form-control" id="mcExtraDisplay" readonly value="${formatCurrency(0)}" style="background:var(--bg)" title="Comes from the applicable rate chart — edit it on the Rate Charts screen">
                        </div>
                    </div>
                    <div style="padding:8px 12px;background:#e8f4f8;border-radius:4px;font-size:13px;margin-bottom:12px">
                        <strong>Formula:</strong> Rate = (FAT × <span id="mcFatMultDisplay">7.15</span>) + (SNF × <span id="mcSnfMultDisplay">4.55</span>) + chart extra
                        = <strong id="mcCalcRateDisplay" style="color:var(--accent)">—</strong>/L
                    </div>
                </div>

                <div id="mcFixedFields" ${(!record || record.rate_type === 'formula') ? 'style="display:none"' : ''}>
                    <div class="form-section-title">Fixed Rate</div>
                    <div class="form-group">
                        <label>Fixed Rate Per Liter</label>
                        <input type="number" class="form-control" name="fixed_rate" id="mcFixedRate" value="${record ? record.fixed_rate || 0 : 0}" min="0" step="0.01" oninput="calcMilkAmount()">
                    </div>
                </div>

                <div class="form-section-title">Quantity & Total</div>
                <div class="form-row-4">
                    <div class="form-group">
                        <label>Quantity (Liters) *</label>
                        <input type="number" class="form-control" name="quantity_liters" id="mcLiters" value="${record ? record.quantity_liters : 0}" min="0" step="0.01" required oninput="calcMilkAmount()">
                    </div>
                    <div class="form-group">
                        <label>Calculated Rate / L</label>
                        <input type="text" class="form-control" id="mcCalcRate" readonly style="background:#f5f5f5;font-weight:700;font-size:15px;color:var(--accent)" title="What the applicable rate chart says this litre must cost">
                    </div>
                    <div class="form-group">
                        <label>Final Rate / L</label>
                        <input type="number" class="form-control" name="rate" id="mcFinalRate" value="${record ? record.rate : ''}" min="0" step="0.01" oninput="_mcFinalTouched = true; calcMilkAmount()" style="font-weight:700;font-size:15px" title="Leave equal to the calculated rate, or enter an override (a reason is required)">
                    </div>
                    <div class="form-group">
                        <label>Total Amount</label>
                        <input type="text" class="form-control" name="amount" id="mcAmount" readonly style="background:#f5f5f5;font-weight:700;font-size:18px;color:var(--primary)">
                    </div>
                </div>
                <div id="mcOverrideBox" style="display:none;padding:10px 12px;border:1px solid var(--warning);background:#fff8e6;border-radius:6px;margin-bottom:12px">
                    <div style="font-size:13px;font-weight:600;color:var(--warning);margin-bottom:6px">
                        ⚠️ Rate override — the final rate differs from the calculated rate. A reason is mandatory and is written to the audit log.
                    </div>
                    <div class="form-group" style="margin:0">
                        <label>Override Reason *</label>
                        <textarea class="form-control" id="mcOverrideReason" rows="2" placeholder="e.g., agreed with supplier, fat corrected by lab test…">${escapeHtml(record && record.rate_override_reason ? record.rate_override_reason : '')}</textarea>
                    </div>
                </div>

                <div class="form-section-title">Fat / CLR / SNF Lab Calculator</div>
                <div style="padding:10px 12px;border:1px solid var(--border);border-radius:6px;margin-bottom:12px">
                    <div id="mcLabFormulaNote" style="font-size:12px;color:var(--text-light);margin-bottom:8px">Loading laboratory settings…</div>
                    <div class="form-row-4">
                        <div class="form-group">
                            <label>Fat %</label>
                            <input type="number" class="form-control" id="mcLabFat" min="0" step="0.01" value="${record ? record.fat_percent : 3.5}" oninput="calcMilkLabSnf()">
                        </div>
                        <div class="form-group">
                            <label>CLR Mode</label>
                            <select class="form-control" id="mcLabClrMode" onchange="calcMilkLabSnf()">
                                <option value="auto">Automatic (OLR + temperature)</option>
                                <option value="manual">Manual (CLR already corrected)</option>
                            </select>
                        </div>
                        <div class="form-group" id="mcLabOlrGroup">
                            <label>Observed LR (OLR)</label>
                            <input type="number" class="form-control" id="mcLabOlr" min="0" step="0.01" value="${record && record.clr_percent ? record.clr_percent : ''}" oninput="calcMilkLabSnf()">
                        </div>
                        <div class="form-group" id="mcLabTempGroup">
                            <label>Milk Temperature °C</label>
                            <input type="number" class="form-control" id="mcLabTemp" step="0.1" value="" placeholder="e.g., 27" oninput="calcMilkLabSnf()">
                        </div>
                        <div class="form-group" id="mcLabManualClrGroup" style="display:none">
                            <label>Corrected CLR</label>
                            <input type="number" class="form-control" id="mcLabManualClr" min="0" step="0.01" value="" placeholder="Already corrected" oninput="calcMilkLabSnf()">
                        </div>
                        <div class="form-group">
                            <label>Operator / Lab Technician</label>
                            <input type="text" class="form-control" id="mcLabOperator" value="">
                        </div>
                    </div>
                    <div id="mcLabResult" style="font-size:13px;padding:8px 10px;background:var(--bg);border-radius:4px">Enter fat and CLR to calculate SNF.</div>
                    <div style="margin-top:8px;display:flex;gap:6px;flex-wrap:wrap">
                        <button type="button" class="btn btn-secondary" onclick="useMilkLabSnf()">Use SNF in this collection</button>
                        <button type="button" class="btn btn-secondary" onclick="saveMilkLabResult(${recordId || 'null'})">Save lab result</button>
                    </div>
                    <div style="font-size:11px;color:var(--text-light);margin-top:6px">
                        Calculated SNF never changes a historical payment. The rate updates only when you press “Use SNF in this collection”, using the active rate chart formula.
                    </div>
                </div>

                <div class="form-section-title">Quality Checks</div>
                <div class="form-row-2">
                    <div class="form-group">
                        <label>Adulteration Test</label>
                        <select class="form-control" name="adulteration_test">
                            <option value="not_tested" ${!record || record.adulteration_test === 'not_tested' ? 'selected' : ''}>Not Tested</option>
                            <option value="pass" ${record && record.adulteration_test === 'pass' ? 'selected' : ''}>✅ Pass</option>
                            <option value="fail" ${record && record.adulteration_test === 'fail' ? 'selected' : ''}>❌ Fail</option>
                        </select>
                    </div>
                    <div class="form-group">
                        <label>Status</label>
                        <select class="form-control" name="status">
                            <option value="pending" ${record && record.status === 'pending' ? 'selected' : ''}>Pending</option>
                            <option value="processed" ${record && record.status === 'processed' ? 'selected' : ''}>Processed</option>
                            <option value="paid" ${record && record.status === 'paid' ? 'selected' : ''}>Paid</option>
                        </select>
                    </div>
                </div>

                <div class="form-group">
                    <label>Notes</label>
                    <textarea class="form-control" name="notes" rows="2">${escapeHtml(record ? record.notes : '')}</textarea>
                </div>
            </form>
        </div>
        <div class="modal-footer">
            <button class="btn btn-secondary" onclick="closeModal()">Cancel</button>
            <button class="btn btn-primary" onclick="saveMilkCollection(${recordId || ''})">💾 ${isEdit ? 'Update' : 'Save Collection'}</button>
        </div>
    `);

    // Load effective rate and set up auto-calculation
    await refreshEffectiveRate();
    document.getElementById('mcDate')?.addEventListener('change', refreshEffectiveRate);
    calcMilkAmount();
    initMilkLabCalc(recordId);
}

// ============================================================
// Fat / CLR / SNF Laboratory Calculator
// Mirrors shared/operations/lab.js. Settings come from the server;
// saving writes a laboratory sample linked to this collection.
// ============================================================
let _mcLabSettings = null;
let _mcLabResult = null;

async function initMilkLabCalc(recordId) {
    try {
        if (!_mcLabSettings && window.api.getLabSettings) {
            const r = await window.api.getLabSettings();
            if (r && r.success) _mcLabSettings = r.data;
        }
    } catch (e) { /* keep built-in defaults */ }
    const S = _mcLabSettings || {};
    const snfS = S.snf || {};
    const note = document.getElementById('mcLabFormulaNote');
    if (note) {
        note.innerHTML = `Formula <strong>${escapeHtml(snfS.formula_version || 'richmond-v1')}</strong>: `
            + `SNF = (CLR / ${snfS.lr_divisor !== undefined ? snfS.lr_divisor : 4})`
            + ` + (${snfS.fat_coefficient !== undefined ? snfS.fat_coefficient : 0.21} × Fat)`
            + ` + ${snfS.constant !== undefined ? snfS.constant : 0.36}`
            + ` · Display rounding ${snfS.display_decimals !== undefined && snfS.display_decimals !== null ? snfS.display_decimals : 2} decimals`;
    }
    calcMilkLabSnf();
}

function mcLabReadInputs() {
    return {
        fat: document.getElementById('mcLabFat')?.value,
        clr_mode: document.getElementById('mcLabClrMode')?.value || 'auto',
        observed_lr: document.getElementById('mcLabOlr')?.value,
        actual_temperature: document.getElementById('mcLabTemp')?.value,
        corrected_clr: document.getElementById('mcLabManualClr')?.value
    };
}

function mcLabCompute(v, settings) {
    const num = (x) => (x === null || x === undefined || x === '' || !Number.isFinite(Number(x))) ? null : Number(x);
    const S = settings || {};
    const L = S.lactometer || {};
    const F = S.snf || {};
    const V = S.validation || {};
    const A = S.alerts || {};
    const mode = v.clr_mode === 'manual' ? 'manual' : 'auto';
    const fat = num(v.fat);
    const observed = num(v.observed_lr);
    const temp = num(v.actual_temperature);
    const decimalsRaw = num(F.display_decimals);
    const decimals = decimalsRaw === null ? 2 : Math.max(0, Math.min(4, Math.round(decimalsRaw)));
    const out = { clr_mode: mode, fat, observed_lr: observed, actual_temperature: temp, display_decimals: decimals };
    let corrected = null;
    if (mode === 'manual') {
        corrected = num(v.corrected_clr);
        if (corrected === null) return { error: 'Enter the corrected CLR.' };
        if (corrected <= 0) return { error: 'Corrected CLR must be greater than zero.' };
        out.correction_method = 'manual';
        out.temperature_correction = null;
    } else {
        if (observed === null) return { error: 'Enter the observed lactometer reading.' };
        if (observed <= 0) return { error: 'Observed lactometer reading must be greater than zero.' };
        if (temp === null) return { error: 'Enter the milk temperature. Without it, CLR cannot be corrected.' };
        const cal = num(L.calibration_temperature) !== null ? num(L.calibration_temperature) : 27;
        const method = L.correction_method || 'linear';
        const factor = num(L.correction_factor) !== null ? num(L.correction_factor) : 0.2;
        const min = num(L.valid_temp_min) !== null ? num(L.valid_temp_min) : 5;
        const max = num(L.valid_temp_max) !== null ? num(L.valid_temp_max) : 40;
        if (temp < min || temp > max) return { error: `Temperature ${temp}°C is outside the validated range (${min}–${max}°C).` };
        let correction;
        if (method === 'table' && Array.isArray(L.correction_table) && L.correction_table.length >= 2) {
            const pts = L.correction_table.slice().sort((a, b) => a.temp - b.temp);
            if (temp < pts[0].temp || temp > pts[pts.length - 1].temp) return { error: 'Temperature is outside the configured correction table.' };
            const hit = pts.find(p => Number(p.temp) === temp);
            if (hit) correction = Number(hit.correction);
            else for (let i = 0; i < pts.length - 1; i++) {
                const a = pts[i], b = pts[i + 1];
                if (temp > a.temp && temp < b.temp) {
                    correction = Number(a.correction) + (temp - a.temp) / (b.temp - a.temp) * (Number(b.correction) - Number(a.correction));
                    break;
                }
            }
        } else {
            correction = (temp - cal) * factor;
        }
        if (correction === undefined || correction === null) return { error: 'No correction could be resolved.' };
        out.calibration_temperature = cal;
        out.correction_method = method;
        out.correction_factor = factor;
        out.temperature_correction = correction;
        corrected = observed + correction;
    }
    out.corrected_lr = corrected;
    if (fat === null) return Object.assign(out, { error: 'Enter the fat %.' });
    if (fat < 0) return Object.assign(out, { error: 'Fat % cannot be negative.' });
    const raw = corrected / (num(F.lr_divisor) || 4)
        + (num(F.fat_coefficient) !== null ? num(F.fat_coefficient) : 0.21) * fat
        + (num(F.constant) !== null ? num(F.constant) : 0.36);
    const p = Math.pow(10, decimals);
    out.snf_raw = raw;
    out.snf = Math.round((raw + Number.EPSILON) * p) / p;
    out.formula_version = F.formula_version || 'richmond-v1';
    out.formula_text = `SNF = (CLR / ${num(F.lr_divisor) || 4}) + (${num(F.fat_coefficient) !== null ? num(F.fat_coefficient) : 0.21} × Fat) + ${num(F.constant) !== null ? num(F.constant) : 0.36}`;
    const flags = [];
    if (num(V.fat_min) !== null && fat < num(V.fat_min)) flags.push(`Fat ${fat}% is below the usual range.`);
    if (num(V.fat_max) !== null && fat > num(V.fat_max)) flags.push(`Fat ${fat}% is above the usual range.`);
    if (num(V.clr_min) !== null && corrected < num(V.clr_min)) flags.push(`Corrected CLR ${corrected} is below the usual range.`);
    if (num(V.clr_max) !== null && corrected > num(V.clr_max)) flags.push(`Corrected CLR ${corrected} is above the usual range.`);
    if (num(V.snf_min) !== null && out.snf < num(V.snf_min)) flags.push(`SNF ${out.snf}% is below the usual range.`);
    if (num(V.snf_max) !== null && out.snf > num(V.snf_max)) flags.push(`SNF ${out.snf}% is above the usual range.`);
    if (num(A.low_snf) !== null && out.snf < num(A.low_snf)) flags.push(`Low SNF: below the alert level ${A.low_snf}%.`);
    out.flags = flags;
    out.flag_status = flags.length ? 'unusual' : 'normal';
    out.calculated_at = new Date().toISOString();
    return out;
}

function calcMilkLabSnf() {
    const mode = document.getElementById('mcLabClrMode')?.value || 'auto';
    const autoOnly = ['mcLabOlrGroup', 'mcLabTempGroup'];
    const manualOnly = ['mcLabManualClrGroup'];
    autoOnly.forEach(id => { const el = document.getElementById(id); if (el) el.style.display = mode === 'manual' ? 'none' : 'block'; });
    manualOnly.forEach(id => { const el = document.getElementById(id); if (el) el.style.display = mode === 'manual' ? 'block' : 'none'; });
    const box = document.getElementById('mcLabResult');
    if (!box) return;
    const out = mcLabCompute(mcLabReadInputs(), _mcLabSettings);
    _mcLabResult = out;
    if (out.error) {
        box.innerHTML = `<span style="color:#b91c1c">${escapeHtml(out.error)}</span>`
            + (out.corrected_lr ? ` <span style="color:var(--text-light)">(Corrected CLR ${Number(out.corrected_lr).toFixed(2)})</span>` : '');
        return;
    }
    const d = out.display_decimals;
    box.innerHTML = `
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:6px">
            <div>Fat: <strong>${Number(out.fat).toFixed(2)}%</strong></div>
            <div>Observed LR: <strong>${out.observed_lr === null ? '—' : Number(out.observed_lr).toFixed(2)}</strong></div>
            ${out.temperature_correction !== null ? `<div>Temperature correction: <strong>${Number(out.temperature_correction).toFixed(2)}</strong></div>` : '<div>Temperature correction: <strong>none</strong></div>'}
            <div>Corrected CLR: <strong>${Number(out.corrected_lr).toFixed(2)}</strong></div>
            <div>SNF: <strong style="font-size:15px;color:var(--primary)">${Number(out.snf).toFixed(d)}%</strong></div>
            <div>Formula: <strong>${escapeHtml(out.formula_version)}</strong></div>
            <div>Time: <strong>${escapeHtml(new Date(out.calculated_at).toLocaleTimeString())}</strong></div>
        </div>
        <div style="font-size:11px;color:var(--text-light);margin-top:4px">${escapeHtml(out.formula_text)}</div>
        ${out.flags.length ? `<div style="margin-top:4px;color:#c2410c;font-size:12px">⚠️ ${out.flags.map(escapeHtml).join('<br>')}</div>` : ''}`;
}

function useMilkLabSnf() {
    const out = _mcLabResult;
    if (!out || out.error) { showToast('Enter valid fat and CLR first', 'warning'); return; }
    const fatEl = document.getElementById('mcFat');
    const snfEl = document.getElementById('mcSnf');
    const clrEl = document.getElementById('mcClr');
    if (fatEl) fatEl.value = Number(out.fat).toFixed(2);
    if (snfEl) snfEl.value = Number(out.snf).toFixed(out.display_decimals);
    if (clrEl) clrEl.value = Number(out.corrected_lr).toFixed(2);
    if (typeof refreshEffectiveRate === 'function') refreshEffectiveRate();
    if (typeof calcMilkAmount === 'function') calcMilkAmount();
    showToast('SNF copied to the collection fields. The active rate chart recalculates the rate.');
}

async function saveMilkLabResult(recordId) {
    const out = _mcLabResult;
    if (!out || out.error) { showToast('Enter valid fat and CLR first', 'warning'); return; }
    if (!recordId) {
        showToast('Save the collection first, then open it again to attach a linked lab result.', 'warning');
        return;
    }
    try {
        let sample = null;
        const list = await window.api.getLabSamples({ limit: 500 });
        if (list && list.success) {
            sample = (list.data || []).find(s => Number(s.collection_id) === Number(recordId)) || null;
        }
        if (!sample) {
            const created = await window.api.saveLabSample({ collection_id: Number(recordId) });
            if (!created || !created.success) { showToast(created?.error || 'Could not create the laboratory sample', 'error'); return; }
            sample = created.data.sample;
        }
        const val = document.getElementById('mcLabTemp')?.value;
        const payload = {
            sample_id: sample.id,
            clr_mode: out.clr_mode,
            observed_lr: out.observed_lr,
            actual_temperature: val === '' || val === undefined ? null : Number(val),
            corrected_clr: out.clr_mode === 'manual' ? out.corrected_lr : undefined,
            fat_source: 'manual',
            fat_value: out.fat,
            snf_source: 'calculated',
            technician: document.getElementById('mcLabOperator')?.value || ''
        };
        const saved = await window.api.saveLabLactometer(payload);
        if (!saved || !saved.success) { showToast(saved?.error || 'Could not save the lab result', 'error'); return; }
        showToast(`Lab result saved to sample ${saved.data.sample.sample_no}`);
    } catch (e) {
        showToast('Error: ' + e.message, 'error');
    }
}

function toggleMilkRateType() {
    const type = document.getElementById('mcRateType')?.value || 'formula';
    document.getElementById('mcFormulaFields').style.display = type === 'formula' ? 'block' : 'none';
    document.getElementById('mcFixedFields').style.display = type === 'fixed' ? 'block' : 'none';
    calcMilkAmount(); // Recalculate immediately when rate type changes
}

let _effectiveRateCache = null;   // the winning rate-chart row
let _resolveCache = null;         // full resolveMilkRate answer (source, calculated rate…)
let _mcFinalTouched = false;      // operator deliberately departed from the calculated rate
let _mcLastCalc = null;           // last calculated rate shown

async function refreshEffectiveRate() {
    const dateEl = document.getElementById('mcDate');
    if (!dateEl) return;
    const date = dateEl.value || today();
    const partyId = document.getElementById('mcFarmer')?.value;
    const milkType = document.getElementById('mcMilkType')?.value || 'cow';

    try {
        // ONE engine: the same resolveMilkRate the server enforces on save.
        let resolved = null;
        if (window.api.resolveMilkRate) {
            const rr = await window.api.resolveMilkRate({
                date,
                party_id: partyId ? parseInt(partyId) : null,
                milk_type: milkType,
                fat: parseFloat(document.getElementById('mcFat')?.value || 0),
                snf: parseFloat(document.getElementById('mcSnf')?.value || 0)
            });
            if (rr && rr.success) resolved = rr.data;
        }
        if (!resolved) {
            const result = await window.api.getEffectiveRate(date, { party_id: partyId ? parseInt(partyId) : null, milk_type: milkType });
            if (result && result.success) {
                resolved = { chart: result.data, source: result.data && result.data.id ? 'plant' : 'default', calculated_rate: null };
            }
        }
        if (!resolved) return;

        _resolveCache = resolved;
        const r = resolved.chart || {};
        _effectiveRateCache = r;
        const partyName = partyId
            ? String(document.getElementById('mcFarmer')?.selectedOptions?.[0]?.text || '').split(' - ')[0]
            : '';

        const displayEl = document.getElementById('mcRateChartDisplay');
        if (displayEl) {
            const detail = r.rate_type === 'formula'
                ? `FAT Mult: ${r.fat_multiplier}, SNF Mult: ${r.snf_multiplier}, Extra: ${formatCurrency(r.extra_per_unit || 0)}`
                : `Fixed Rate: ${formatCurrency(r.fixed_rate)}/L`;
            if (resolved.source === 'supplier') {
                displayEl.innerHTML = `🌾 Supplier rule for <strong>${escapeHtml(partyName)}</strong> — chart <strong>#${r.id}</strong> (effective ${formatDate(r.effective_from)}) · ${detail}`;
            } else if (r.id) {
                displayEl.innerHTML = `📋 Plant-wide chart <strong>#${r.id}</strong> (effective ${formatDate(r.effective_from)}) · ${detail}`;
            } else {
                displayEl.innerHTML = `⚠️ ${escapeHtml(r.notes || 'No rate chart entry for this date — using defaults from settings')}`;
            }
        }

        // The chart decides the pricing METHOD — keep the form in step with it.
        if (r.id) {
            const typeSel = document.getElementById('mcRateType');
            if (typeSel && r.rate_type && typeSel.value !== r.rate_type) {
                typeSel.value = r.rate_type;
                toggleMilkRateType();
            }
            const fatDisp = document.getElementById('mcFatMultDisplay');
            const snfDisp = document.getElementById('mcSnfMultDisplay');
            if (fatDisp) fatDisp.textContent = r.fat_multiplier;
            if (snfDisp) snfDisp.textContent = r.snf_multiplier;
            const extraDisp = document.getElementById('mcExtraDisplay');
            if (extraDisp) extraDisp.value = formatCurrency(r.extra_per_unit || 0);
            if (r.rate_type === 'fixed') {
                const frEl = document.getElementById('mcFixedRate');
                if (frEl) frEl.value = r.fixed_rate || 0;
            }
        }

        calcMilkAmount();
    } catch (e) {
        console.error('Rate lookup failed:', e);
    }
}

function calcMilkAmount() {
    const liters = parseFloat(document.getElementById('mcLiters')?.value || 0);
    const rateType = document.getElementById('mcRateType')?.value || 'formula';
    // Server-resolved chart first (supplier-specific), legacy cache as fallback.
    const chart = (_resolveCache && _resolveCache.chart) || _effectiveRateCache || {};

    let calculatedRate = 0;
    if (rateType === 'formula') {
        const fat = parseFloat(document.getElementById('mcFat')?.value || 0);
        const snf = parseFloat(document.getElementById('mcSnf')?.value || 0);
        const fatMult = parseFloat(chart.fat_multiplier) || 7.15;
        const snfMult = parseFloat(chart.snf_multiplier) || 4.55;
        const extra = parseFloat(chart.extra_per_unit) || 0;
        calculatedRate = (fat * fatMult) + (snf * snfMult) + extra;
    } else {
        // A fixed chart is authoritative for a fixed-rate supplier.
        calculatedRate = (chart.rate_type === 'fixed' && parseFloat(chart.fixed_rate) > 0)
            ? parseFloat(chart.fixed_rate)
            : parseFloat(document.getElementById('mcFixedRate')?.value || 0);
    }
    calculatedRate = Math.round((calculatedRate + Number.EPSILON) * 100) / 100;

    // The Final Rate follows the calculated rate until the operator departs from it.
    const finalEl = document.getElementById('mcFinalRate');
    if (finalEl) {
        const finalNow = parseFloat(finalEl.value);
        const follows = !_mcFinalTouched || !(finalNow > 0) || Math.abs(finalNow - (_mcLastCalc || 0)) < 0.005;
        if (follows) {
            finalEl.value = calculatedRate.toFixed(2);
            _mcFinalTouched = false;
        }
    }
    const finalRate = finalEl && parseFloat(finalEl.value) > 0 ? parseFloat(finalEl.value) : calculatedRate;
    const overridden = Math.abs(finalRate - calculatedRate) > 0.005;

    const amount = liters * finalRate;

    document.getElementById('mcCalcRate').value = formatCurrency(calculatedRate);
    document.getElementById('mcAmount').value = formatCurrency(amount);
    const calcDisplay = document.getElementById('mcCalcRateDisplay');
    if (calcDisplay) calcDisplay.textContent = formatCurrency(calculatedRate);

    const overrideBox = document.getElementById('mcOverrideBox');
    if (overrideBox) overrideBox.style.display = overridden ? 'block' : 'none';
    if (finalEl) {
        finalEl.style.borderColor = overridden ? 'var(--warning)' : '';
        finalEl.title = overridden
            ? `Override: ${formatCurrency(calculatedRate)} → ${formatCurrency(finalRate)}/L — a reason is required`
            : 'Matches the calculated rate';
    }
    _mcLastCalc = calculatedRate;
}

// ============================================================
// Save Milk Collection (Enhanced)
// ============================================================
async function saveMilkCollection(recordId) {
    const form = document.getElementById('milkCollectionForm');
    const formData = new FormData(form);

    const liters = parseFloat(formData.get('quantity_liters') || 0);
    if (liters <= 0) { showToast('Quantity must be greater than 0', 'error'); return; }

    const fat = parseFloat(formData.get('fat_percent') || 0);
    const snf = parseFloat(formData.get('snf_percent') || 0);
    const rateType = formData.get('rate_type') || 'formula';
    const rateChart = (_resolveCache && _resolveCache.chart) || _effectiveRateCache || {};
    const extraPerUnit = parseFloat(rateChart.extra_per_unit) || 0;
    const fixedRate = parseFloat(formData.get('fixed_rate') || 0);

    // ── One authoritative price ───────────────────────────────────────
    // calculated = what the applicable chart says; final = what the operator
    // confirms (equal to calculated unless an explained override was entered).
    let calculatedRate = 0;
    if (rateType === 'formula') {
        const fatMult = parseFloat(rateChart.fat_multiplier) || 7.15;
        const snfMult = parseFloat(rateChart.snf_multiplier) || 4.55;
        calculatedRate = (fat * fatMult) + (snf * snfMult) + extraPerUnit;
    } else {
        calculatedRate = (rateChart.rate_type === 'fixed' && parseFloat(rateChart.fixed_rate) > 0)
            ? parseFloat(rateChart.fixed_rate) : fixedRate;
    }
    calculatedRate = Math.round((calculatedRate + Number.EPSILON) * 100) / 100;

    const finalRate = parseFloat(formData.get('rate')) || calculatedRate;
    const overrideReason = String(formData.get('rate_override_reason') || document.getElementById('mcOverrideReason')?.value || '').trim();
    const overridden = Math.abs(finalRate - calculatedRate) > 0.005;
    if (overridden && !overrideReason) {
        showToast(`Rate override: calculated ${formatCurrency(calculatedRate)}/L vs final ${formatCurrency(finalRate)}/L — a reason is required.`, 'error');
        document.getElementById('mcOverrideReason')?.focus();
        return;
    }

    const amount = Math.round(finalRate * liters * 100) / 100;

    const data = {
        id: recordId || null,
        collection_no: formData.get('collection_no'),
        date: formData.get('date') || today(),
        party_id: parseInt(formData.get('party_id')),
        route_id: formData.get('route_id') ? parseInt(formData.get('route_id')) : null,
        milk_type: formData.get('milk_type'),
        quantity_liters: liters,
        fat_percent: fat,
        snf_percent: snf,
        clr_percent: formData.get('clr_percent') ? parseFloat(formData.get('clr_percent')) : null,
        adulteration_test: formData.get('adulteration_test') || 'not_tested',
        rate_type: rateType,
        extra_per_unit: rateType === 'formula' ? extraPerUnit : 0,
        fixed_rate: rateType === 'fixed' ? fixedRate : 0,
        fat_multiplier: rateType === 'formula' ? (parseFloat(rateChart.fat_multiplier) || 7.15) : 0,
        snf_multiplier: rateType === 'formula' ? (parseFloat(rateChart.snf_multiplier) || 4.55) : 0,
        calculated_rate: calculatedRate,
        rate: finalRate,
        rate_override_reason: overrideReason,
        amount: amount,
        shift: formData.get('shift'),
        status: formData.get('status'),
        notes: formData.get('notes')
    };

    if (!data.party_id) { showToast('Please select a farmer', 'error'); return; }
    if (liters <= 0) { showToast('Quantity must be greater than 0', 'error'); return; }

    const result = await window.api.saveMilkCollection(data);
    if (result.success) {
        showToast(`Collection ${recordId ? 'updated' : 'saved'} successfully!`);
        closeModal();
        renderMilkCollection();
    } else {
        showToast(`Error: ${result.error}`, 'error');
    }
}

// ============================================================
// View Collection Detail
// ============================================================
async function viewMilkCollection(id) {
    const result = await window.api.getMilkCollection(id);
    if (!result.success || !result.data) {
        showToast('Record not found', 'error');
        return;
    }

    const r = result.data;
    const settings = await getSettingsCached();
    const businessName = settings.business_name || 'Prarambha Account & Stock Management';

    const rateType = r.rate_type || 'formula';
    let rateDetail = '';
    if (rateType === 'formula') {
        rateDetail = `Formula: (${r.fat_percent || 0} × ${r.fat_multiplier || 7.15}) + (${r.snf_percent || 0} × ${r.snf_multiplier || 4.55}) + ${r.extra_per_unit || 0} = ${formatCurrency(r.calculated_rate || r.rate)}/L`;
    } else {
        rateDetail = `Fixed Rate: ${formatCurrency(r.fixed_rate || r.rate)}/L`;
    }

    showModal(`
        <div class="modal-header">
            <h2>Milk Collection #${escapeHtml(r.collection_no)}</h2>
            <button class="close-btn" onclick="closeModal()">&times;</button>
        </div>
        <div class="modal-body">
            <div style="text-align:center;margin-bottom:20px;border-bottom:2px solid var(--primary);padding-bottom:12px">
                <h2 style="color:var(--primary)">${escapeHtml(businessName)}</h2>
                <p style="color:var(--text-light);font-size:12px">Milk Collection Record — ${rateType.toUpperCase()} Rate</p>
            </div>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">
                <div>
                    <p><strong>Collection No:</strong> ${escapeHtml(r.collection_no)}</p>
                    <p><strong>Date:</strong> ${formatDate(r.date)}</p>
                    <p><strong>Shift:</strong> ${escapeHtml(r.shift)}</p>
                    <p><strong>Route:</strong> ${escapeHtml(r.route_name || '-')}</p>
                </div>
                <div>
                    <p><strong>Farmer:</strong> ${escapeHtml(r.farmer_name)}</p>
                    <p style="font-size:12px;color:var(--text-light)">${escapeHtml(r.farmer_phone || '')}</p>
                    <p><strong>Status:</strong> ${statusBadge(r.status)}</p>
                    ${r.adulteration_test && r.adulteration_test !== 'not_tested' ? `<p><strong>Adulteration:</strong> ${r.adulteration_test === 'pass' ? '✅ Pass' : '❌ Fail'}</p>` : ''}
                </div>
            </div>
            <div style="margin-top:16px;display:grid;grid-template-columns:repeat(5,1fr);gap:8px">
                <div style="background:var(--bg);padding:10px;border-radius:6px;text-align:center">
                    <div style="font-size:10px;color:var(--text-light)">Type</div>
                    <div style="font-size:15px;font-weight:700;margin-top:4px;text-transform:capitalize">${escapeHtml(r.milk_type)}</div>
                </div>
                <div style="background:var(--bg);padding:10px;border-radius:6px;text-align:center">
                    <div style="font-size:10px;color:var(--text-light)">Quantity</div>
                    <div style="font-size:15px;font-weight:700;margin-top:4px">${formatNumber(r.quantity_liters)} L</div>
                </div>
                <div style="background:var(--bg);padding:10px;border-radius:6px;text-align:center">
                    <div style="font-size:10px;color:var(--text-light)">Fat</div>
                    <div style="font-size:15px;font-weight:700;margin-top:4px">${r.fat_percent ? r.fat_percent.toFixed(1) : '-'}%</div>
                </div>
                <div style="background:var(--bg);padding:10px;border-radius:6px;text-align:center">
                    <div style="font-size:10px;color:var(--text-light)">SNF</div>
                    <div style="font-size:15px;font-weight:700;margin-top:4px">${r.snf_percent ? r.snf_percent.toFixed(1) : '-'}%</div>
                </div>
                <div style="background:var(--bg);padding:10px;border-radius:6px;text-align:center">
                    <div style="font-size:10px;color:var(--text-light)">Amount</div>
                    <div style="font-size:15px;font-weight:700;margin-top:4px;color:var(--accent)">${formatCurrency(r.amount)}</div>
                </div>
            </div>
            <div style="margin-top:12px;padding:10px 14px;background:#e8f4f8;border-radius:6px;font-size:13px">
                <strong>Rate Calculation:</strong><br>${escapeHtml(rateDetail)}
            </div>
            ${r.clr_percent ? `<div style="margin-top:8px;padding:6px 10px;background:var(--bg);border-radius:4px;font-size:13px"><strong>CLR:</strong> ${r.clr_percent}%</div>` : ''}
            ${r.notes ? `<p style="margin-top:12px"><strong>Notes:</strong> ${escapeHtml(r.notes)}</p>` : ''}
        </div>
        <div class="modal-footer">
            <button class="btn btn-secondary" onclick="closeModal()">Close</button>
            <button class="btn btn-info" onclick="printMilkRecord(${r.id})">🖨 Print</button>
            <button class="btn btn-primary" onclick="exportMilkPDF(${r.id})">📄 Export PDF</button>
        </div>
    `);
}

// ============================================================
// Edit / Delete
// ============================================================
async function editMilkCollection(id) { showMilkCollectionForm(id); }

async function deleteMilkCollection(id) {
    const result = await window.api.getMilkCollection(id);
    if (!result.success || !result.data) return;

    const confirmed = await confirmAction(
        `Delete collection ${result.data.collection_no}?`,
        'This will permanently remove this milk collection record.',
        'Yes, Delete'
    );

    if (!confirmed) return;

    const delResult = await window.api.deleteMilkCollection(id);
    if (delResult.success) {
        showToast('Collection deleted');
        renderMilkCollection();
    } else {
        showToast(`Error: ${delResult.error}`, 'error');
    }
}

// ============================================================
// Print / PDF
// ============================================================
async function printMilkRecord(id) {
    const result = await window.api.getMilkCollection(id);
    if (!result.success || !result.data) return;
    const r = result.data;
    const settings = await getSettingsCached();

    const rateType = r.rate_type || 'formula';
    let rateDetail = '';
    if (rateType === 'formula') {
        rateDetail = `Formula: (${r.fat_percent || 0} × ${r.fat_multiplier || 7.15}) + (${r.snf_percent || 0} × ${r.snf_multiplier || 4.55}) + ${r.extra_per_unit || 0} = ${formatCurrency(r.calculated_rate || r.rate)}/L`;
    } else {
        rateDetail = `Fixed Rate: ${formatCurrency(r.fixed_rate || r.rate)}/L`;
    }

    const html = `
        <div class="header">
            <h1>${escapeHtml(settings.business_name || 'Prarambha Account & Stock Management')}</h1>
            <p>${escapeHtml(settings.business_address || '')} | ${escapeHtml(settings.business_phone || '')}</p>
            <h2 style="margin-top:10px;font-size:16px">MILK COLLECTION RECEIPT</h2>
        </div>
        <div style="display:flex;justify-content:space-between;margin:10px 0">
            <div>
                <p><strong>Collection No:</strong> ${escapeHtml(r.collection_no)}</p>
                <p><strong>Date:</strong> ${formatDate(r.date)}</p>
                <p><strong>Shift:</strong> ${escapeHtml(r.shift)}</p>
                <p><strong>Route:</strong> ${escapeHtml(r.route_name || '-')}</p>
            </div>
            <div>
                <p><strong>Farmer:</strong> ${escapeHtml(r.farmer_name)}</p>
                <p>${escapeHtml(r.farmer_phone || '')}</p>
                <p>${escapeHtml(r.farmer_address || '')}</p>
            </div>
        </div>
        <table>
            <thead><tr><th>Parameter</th><th class="text-right">Value</th></tr></thead>
            <tbody>
                <tr><td>Milk Type</td><td class="text-right" style="text-transform:capitalize">${escapeHtml(r.milk_type)}</td></tr>
                <tr><td>Quantity</td><td class="text-right">${formatNumber(r.quantity_liters)} Liters</td></tr>
                <tr><td>Fat %</td><td class="text-right">${r.fat_percent ? r.fat_percent.toFixed(1) : '-'}%</td></tr>
                <tr><td>SNF %</td><td class="text-right">${r.snf_percent ? r.snf_percent.toFixed(1) : '-'}%</td></tr>
                <tr><td>${r.clr_percent ? 'CLR: ' + r.clr_percent + '%' : ''}</td><td></td></tr>
                <tr><td>Rate Type</td><td class="text-right">${rateType.toUpperCase()}</td></tr>
                <tr><td>Rate Detail</td><td class="text-right" style="font-size:11px">${escapeHtml(rateDetail)}</td></tr>
                <tr><td><strong>Total Amount</strong></td><td class="text-right"><strong>${formatCurrency(r.amount)}</strong></td></tr>
                <tr><td>Status</td><td class="text-right" style="text-transform:uppercase">${escapeHtml(r.status)}</td></tr>
                ${r.adulteration_test && r.adulteration_test !== 'not_tested' ? `<tr><td>Adulteration Test</td><td class="text-right">${r.adulteration_test === 'pass' ? 'Passed' : 'Failed'}</td></tr>` : ''}
            </tbody>
        </table>
        ${r.notes ? `<p style="margin-top:10px"><strong>Notes:</strong> ${escapeHtml(r.notes)}</p>` : ''}
        <div class="footer">
            <div>Printed: ${new Date().toLocaleDateString('en-IN')} ${new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}</div>
            <div class="signature">Authorized Signature</div>
        </div>
    `;
    printHTML(html);
}

async function exportMilkPDF(id) {
    const result = await window.api.getMilkCollection(id);
    if (!result.success || !result.data) return;
    const r = result.data;
    const settings = await getSettingsCached();

    const html = `
        <div class="header">
            <h1>${escapeHtml(settings.business_name || 'Prarambha Account & Stock Management')}</h1>
            <p>MILK COLLECTION RECEIPT</p>
        </div>
        <div style="display:flex;justify-content:space-between;margin:10px 0">
            <div>
                <p><strong>Collection No:</strong> ${escapeHtml(r.collection_no)}</p>
                <p><strong>Date:</strong> ${formatDate(r.date)}</p>
                <p><strong>Route:</strong> ${escapeHtml(r.route_name || '-')}</p>
            </div>
            <div>
                <p><strong>Farmer:</strong> ${escapeHtml(r.farmer_name)}</p>
            </div>
        </div>
        <table>
            <thead><tr><th>Parameter</th><th class="text-right">Value</th></tr></thead>
            <tbody>
                <tr><td>Type</td><td class="text-right" style="text-transform:capitalize">${escapeHtml(r.milk_type)}</td></tr>
                <tr><td>Quantity</td><td class="text-right">${formatNumber(r.quantity_liters)} L</td></tr>
                <tr><td>Fat</td><td class="text-right">${r.fat_percent ? r.fat_percent.toFixed(1) : '-'}%</td></tr>
                <tr><td>SNF</td><td class="text-right">${r.snf_percent ? r.snf_percent.toFixed(1) : '-'}%</td></tr>
                <tr><td><strong>Amount</strong></td><td class="text-right"><strong>${formatCurrency(r.amount)}</strong></td></tr>
            </tbody>
        </table>
        <div class="footer">
            <div>Generated: ${new Date().toLocaleDateString('en-IN')} ${new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}</div>
            <div class="signature">Authorized Signature</div>
        </div>
    `;

    const pdfResult = await window.api.printToPDF({ html });
    if (pdfResult.success) showToast(`PDF saved: ${pdfResult.path}`);
}

// ============================================================
// Milk Collection Dashboard / Summary View
// ============================================================
async function showMilkDashboard() {
    const date = today();
    const result = await window.api.getMilkSummary({ date });
    if (!result.success) {
        showToast('Failed to load summary', 'error');
        return;
    }

    const s = result.data;

    showModal(`
        <div class="modal-header">
            <h2>Milk Collection Summary</h2>
            <button class="close-btn" onclick="closeModal()">&times;</button>
        </div>
        <div class="modal-body">
            <div class="summary-cards" style="grid-template-columns:repeat(3,1fr);margin-bottom:16px">
                <div class="summary-card card-info" style="margin:0;padding:12px">
                    <span class="label">Today</span>
                    <span class="value" style="font-size:20px">${formatNumber(s.todayTotal.total_liters)} L</span>
                    <span class="sub">${formatCurrency(s.todayTotal.total_amount)}</span>
                </div>
                <div class="summary-card card-success" style="margin:0;padding:12px">
                    <span class="label">This Week</span>
                    <span class="value" style="font-size:20px">${formatNumber(s.weeklyTotal ? s.weeklyTotal.liters : 0)} L</span>
                    <span class="sub">${formatCurrency(s.weeklyTotal ? s.weeklyTotal.amount : 0)}</span>
                </div>
                <div class="summary-card card-warning" style="margin:0;padding:12px">
                    <span class="label">This Month</span>
                    <span class="value" style="font-size:20px">${formatNumber(s.monthlyTotal ? s.monthlyTotal.liters : 0)} L</span>
                    <span class="sub">${formatCurrency(s.monthlyTotal ? s.monthlyTotal.amount : 0)}</span>
                </div>
            </div>

            <div style="display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-bottom:16px">
                <div>
                    <h3 style="font-size:14px;margin-bottom:8px">By Milk Type (Today)</h3>
                    <table>
                        <thead><tr><th>Type</th><th class="text-right">Liters</th><th class="text-right">Amount</th></tr></thead>
                        <tbody>
                            ${s.typeBreakdown && s.typeBreakdown.length > 0
                                ? s.typeBreakdown.map(t => `
                                    <tr>
                                        <td style="text-transform:capitalize">${escapeHtml(t.milk_type)}</td>
                                        <td class="text-right">${formatNumber(t.liters)} L</td>
                                        <td class="text-right">${formatCurrency(t.amount)}</td>
                                    </tr>
                                `).join('')
                                : '<tr><td colspan="3" style="text-align:center;color:var(--text-light)">No data</td></tr>'
                            }
                        </tbody>
                    </table>
                </div>
                <div>
                    <h3 style="font-size:14px;margin-bottom:8px">By Shift (Today)</h3>
                    <table>
                        <thead><tr><th>Shift</th><th class="text-right">Liters</th><th class="text-right">Amount</th></tr></thead>
                        <tbody>
                            ${s.shiftBreakdown && s.shiftBreakdown.length > 0
                                ? s.shiftBreakdown.map(t => `
                                    <tr>
                                        <td style="text-transform:capitalize">${escapeHtml(t.shift)}</td>
                                        <td class="text-right">${formatNumber(t.liters)} L</td>
                                        <td class="text-right">${formatCurrency(t.amount)}</td>
                                    </tr>
                                `).join('')
                                : '<tr><td colspan="3" style="text-align:center;color:var(--text-light)">No data</td></tr>'
                            }
                        </tbody>
                    </table>
                </div>
            </div>

            <div>
                <h3 style="font-size:14px;margin-bottom:8px">Top Farmers (This Month)</h3>
                <table>
                    <thead><tr><th>Farmer</th><th class="text-right">Liters</th><th class="text-right">Amount</th></tr></thead>
                    <tbody>
                        ${s.topFarmers && s.topFarmers.length > 0
                            ? s.topFarmers.map(f => `
                                <tr>
                                    <td>${escapeHtml(f.name)}</td>
                                    <td class="text-right">${formatNumber(f.liters)} L</td>
                                    <td class="text-right">${formatCurrency(f.amount)}</td>
                                </tr>
                            `).join('')
                            : '<tr><td colspan="3" style="text-align:center;color:var(--text-light)">No data</td></tr>'
                        }
                    </tbody>
                </table>
            </div>
        </div>
        <div class="modal-footer">
            <button class="btn btn-secondary" onclick="closeModal()">Close</button>
            <button class="btn btn-info" onclick="printMilkSummary()">🖨 Print</button>
        </div>
    `);
}

async function printMilkSummary() {
    const date = today();
    const result = await window.api.getMilkSummary({ date });
    if (!result.success) return;
    const s = result.data;
    const settings = await getSettingsCached();

    let typeRows = '';
    if (s.typeBreakdown) {
        typeRows = s.typeBreakdown.map(t =>
            `<tr><td style="text-transform:capitalize">${escapeHtml(t.milk_type)}</td><td class="text-right">${formatNumber(t.liters)} L</td><td class="text-right">${formatCurrency(t.amount)}</td></tr>`
        ).join('');
    }

    let farmerRows = '';
    if (s.topFarmers) {
        farmerRows = s.topFarmers.map(f =>
            `<tr><td>${escapeHtml(f.name)}</td><td class="text-right">${formatNumber(f.liters)} L</td><td class="text-right">${formatCurrency(f.amount)}</td></tr>`
        ).join('');
    }

    const html = `
        <div class="header">
            <h1>${escapeHtml(settings.business_name || 'Prarambha Account & Stock Management')}</h1>
            <h2>Milk Collection Summary</h2>
            <p>Date: ${formatDate(date)}</p>
        </div>
        <div style="display:flex;gap:20px;margin:10px 0">
            <span><strong>Today:</strong> ${formatNumber(s.todayTotal.total_liters)} L</span>
            <span><strong>Week:</strong> ${formatNumber(s.weeklyTotal ? s.weeklyTotal.liters : 0)} L</span>
            <span><strong>Month:</strong> ${formatNumber(s.monthlyTotal ? s.monthlyTotal.liters : 0)} L</span>
        </div>
        <h3 style="font-size:13px;margin:10px 0 5px">By Milk Type</h3>
        <table><thead><tr><th>Type</th><th class="text-right">Liters</th><th class="text-right">Amount</th></tr></thead><tbody>${typeRows || '<tr><td colspan="3" style="text-align:center">No data</td></tr>'}</tbody></table>
        <h3 style="font-size:13px;margin:10px 0 5px">Top Farmers (This Month)</h3>
        <table><thead><tr><th>Farmer</th><th class="text-right">Liters</th><th class="text-right">Amount</th></tr></thead><tbody>${farmerRows || '<tr><td colspan="3" style="text-align:center">No data</td></tr>'}</tbody></table>
        <div class="footer">
            <div>Printed: ${new Date().toLocaleDateString('en-IN')} ${new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}</div>
            <div class="signature">Authorized Signature</div>
        </div>
    `;
    printHTML(html);
}

// ============================================================
// Print / PDF Milk Collections List
// ============================================================
async function printMilkCollectionsList() {
    const listResult = await window.api.getMilkCollections(milkFilter);
    if (!listResult.success) return;
    const records = listResult.data || [];
    const settings = await getSettingsCached();
    const totalLiters = records.reduce((s, r) => s + r.quantity_liters, 0);
    const totalAmount = records.reduce((s, r) => s + r.amount, 0);

    const html = `
        <div class="header">
            <h1>${escapeHtml(settings.business_name || 'Prarambha Account & Stock Management')}</h1>
            <h2>Milk Collection Records</h2>
            <p>${records.length} collections | Total: ${formatNumber(totalLiters)} L | Amount: ${formatCurrency(totalAmount)}</p>
        </div>
        <table>
            <thead><tr><th>Collection #</th><th>Date</th><th>Farmer</th><th>Type</th><th>Shift</th><th class="text-right">Liters</th><th class="text-right">Fat %</th><th class="text-right">Amount</th><th>Status</th></tr></thead>
            <tbody>
                ${records.map(r => `<tr>
                    <td><strong>${escapeHtml(r.collection_no)}</strong></td>
                    <td>${formatDate(r.date)}</td>
                    <td>${escapeHtml(r.farmer_name)}</td>
                    <td>${escapeHtml(r.milk_type)}</td>
                    <td>${escapeHtml(r.shift)}</td>
                    <td class="text-right">${formatNumber(r.quantity_liters)}</td>
                    <td class="text-right">${r.fat_percent ? r.fat_percent.toFixed(1) : '-'}</td>
                    <td class="text-right">${formatCurrency(r.amount)}</td>
                    <td>${r.status.toUpperCase()}</td>
                </tr>`).join('')}
                ${records.length === 0 ? '<tr><td colspan="9" style="text-align:center">No collections found</td></tr>' : ''}
            </tbody>
        </table>
        <div class="footer">
            <div>Printed: ${new Date().toLocaleDateString('en-IN')} ${new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}</div>
            <div class="signature">Authorized Signature</div>
        </div>
    `;
    printHTML(html);
}

async function exportMilkCollectionsListPDF() {
    const listResult = await window.api.getMilkCollections(milkFilter);
    if (!listResult.success) return;
    const records = listResult.data || [];
    const settings = await getSettingsCached();

    const html = `
        <div class="header">
            <h1>${escapeHtml(settings.business_name || 'Prarambha Account & Stock Management')}</h1>
            <h2>Milk Collection Records</h2>
            <p>${records.length} collections | Total: ${formatNumber(records.reduce((s, r) => s + r.quantity_liters, 0))} L</p>
        </div>
        <table>
            <thead><tr><th>Date</th><th>Farmer</th><th>Type</th><th class="text-right">Liters</th><th class="text-right">Amount</th></tr></thead>
            <tbody>
                ${records.map(r => `<tr><td>${formatDate(r.date)}</td><td>${escapeHtml(r.farmer_name)}</td><td>${escapeHtml(r.milk_type)}</td><td class="text-right">${formatNumber(r.quantity_liters)}</td><td class="text-right">${formatCurrency(r.amount)}</td></tr>`).join('')}
            </tbody>
        </table>
        <div class="footer">
            <div>Generated: ${new Date().toLocaleDateString('en-IN')} ${new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}</div>
            <div class="signature">Authorized Signature</div>
        </div>
    `;
    const pdfResult = await window.api.printToPDF({ html });
    if (pdfResult.success) showToast(`PDF saved: ${pdfResult.path}`);
}

// Globals
window.renderMilkCollection = renderMilkCollection;
window.applyMilkFilter = applyMilkFilter;
window.resetMilkFilter = resetMilkFilter;
window.showMilkCollectionForm = showMilkCollectionForm;
window.saveMilkCollection = saveMilkCollection;
window.viewMilkCollection = viewMilkCollection;
window.editMilkCollection = editMilkCollection;
window.deleteMilkCollection = deleteMilkCollection;
window.printMilkRecord = printMilkRecord;
window.exportMilkPDF = exportMilkPDF;
window.showMilkDashboard = showMilkDashboard;
window.calcMilkAmount = calcMilkAmount;
window.toggleMilkRateType = toggleMilkRateType;
window.refreshEffectiveRate = refreshEffectiveRate;
window.printMilkCollectionsList = printMilkCollectionsList;
window.exportMilkCollectionsListPDF = exportMilkCollectionsListPDF;
