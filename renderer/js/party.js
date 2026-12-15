/**
 * Party / Ledger Module
 * Manage customers, suppliers, and financial ledger records
 */

let partyFilter = { search: '', type: '' };

async function renderParties() {
    const container = document.getElementById('page-parties');
    container.innerHTML = '<div class="loading" style="text-align:center;padding:40px">Loading parties...</div>';

    document.getElementById('topActions').innerHTML = `
        <button class="btn btn-primary" onclick="showPartyForm()">+ New Party</button>
        <button class="btn btn-info" onclick="printPartiesList()">🖨 Print</button>
        <button class="btn btn-primary" onclick="exportPartiesPDF()">📄 PDF</button>
    `;

    const result = await window.api.getParties(partyFilter);
    if (!result.success) {
        container.innerHTML = `<div class="error">Failed to load parties: ${escapeHtml(result.error)}</div>`;
        return;
    }

    const parties = result.data;

    // Calculate outstanding for each party
    // Ledger-driven accounting summary: one source of truth shared with the
    // Receivable/Payable page and the party statement (see party_account.js).
    const summaryResult = await window.api.getPartyAccountSummary(partyFilter);
    const summary = summaryResult.success ? summaryResult.data : [];
    const acctMap = {};
    summary.forEach(a => { acctMap[a.id] = a; });

    container.innerHTML = `
        <div class="card" style="margin-bottom:16px">
            <div class="filter-bar">
                <div class="form-group">
                    <label>Search</label>
                    <input type="text" class="form-control" id="partySearch" placeholder="Name or Phone..." value="${escapeHtml(partyFilter.search)}">
                </div>
                <div class="form-group">
                    <label>Type</label>
                    <select class="form-control" id="partyType">
                        <option value="">All Types</option>
                        <option value="customer" ${partyFilter.type === 'customer' ? 'selected' : ''}>Customer</option>
                        <option value="supplier" ${partyFilter.type === 'supplier' ? 'selected' : ''}>Supplier</option>
                        <option value="both" ${partyFilter.type === 'both' ? 'selected' : ''}>Both</option>
                        <option value="farmer" ${partyFilter.type === 'farmer' ? 'selected' : ''}>🧑‍🌾 Farmer</option>
                        <option value="partner" ${partyFilter.type === 'partner' ? 'selected' : ''}>🤝 Partner</option>
                    </select>
                </div>
                <div class="form-group">
                    <label>&nbsp;</label>
                    <button class="btn btn-primary" onclick="applyPartyFilter()">Filter</button>
                    <button class="btn btn-secondary" onclick="resetPartyFilter()">Reset</button>
                </div>
            </div>
        </div>

        <div class="card">
        <div class="card-header">
            <h2>Parties (${parties.length})</h2>
        </div>
            <div class="table-container">
                <table>
                    <thead>
                        <tr>
                            <th>Code</th>
                            <th>Name</th>
                            <th>Phone</th>
                            <th>Email</th>
                            <th>Type</th>
                            <th>Route/Details</th>
                            <th class="text-right">Opening</th>
                            <th class="text-right">Purchase</th>
                            <th class="text-right">Sales</th>
                            <th class="text-right">Paid</th>
                            <th class="text-right">Received</th>
                            <th class="text-right">Outstanding</th>
                            <th class="actions">Actions</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${parties.length === 0
                            ? '<tr><td colspan="9" style="text-align:center;padding:30px;color:var(--text-light)">No parties found</td></tr>'
                            : parties.map(p => {
                                let detailHtml = '-';
                                if (p.type === 'farmer') {
                                    detailHtml = escapeHtml(p.route_name || '') || '<span style="color:var(--text-light)">No route</span>';
                                } else if (p.type === 'partner') {
                                    const ptype = p.partner_type || 'active';
                                    const share = p.profit_share_percent ? p.profit_share_percent + '%' : '';
                                    detailHtml = `<span class="badge ${ptype === 'active' ? 'badge-success' : 'badge-info'}">${escapeHtml(ptype)}</span> ${share ? share : ''}`;
                                }
                                return `
                                    <tr>
                                        <td><code style="font-size:11px;color:var(--primary)">${escapeHtml(p.party_code || '-')}</code></td>
                                        <td><strong>${escapeHtml(p.name)}</strong></td>
                                        <td>${escapeHtml(p.phone || '-')}</td>
                                        <td style="font-size:12px">${p.email ? `<a href="mailto:${escapeHtml(p.email)}" style="color:var(--primary)">${escapeHtml(p.email)}</a>` : '-'}</td>
                                        <td><span class="badge ${p.type === 'customer' ? 'badge-info' : p.type === 'supplier' ? 'badge-warning' : p.type === 'farmer' ? 'badge-success' : p.type === 'partner' ? 'badge-primary' : 'badge-secondary'}">${escapeHtml(p.type)}</span></td>
                                        <td style="font-size:12px">${detailHtml}</td>
                                        ${(() => {
                                            const a = acctMap[p.id] || {};
                                            const purch = (a.purchase_total || 0) + (a.milk_total || 0);
                                            const sales = a.sales_total || 0;
                                            const paid = a.paid_total || 0;
                                            const recv = a.received_total || 0;
                                            const bal = a.balance || 0;
                                            const badge = a.balance_type === 'Receivable'
                                                ? `<span style="color:var(--accent)">${formatCurrency(bal)} (Dr)</span>`
                                                : a.balance_type === 'Payable'
                                                    ? `<span style="color:var(--danger)">${formatCurrency(-bal)} (Cr)</span>`
                                                    : '<span style="color:var(--text-light)">Settled</span>';
                                            return `
                                                <td class="text-right ${p.opening_balance > 0 ? 'positive' : p.opening_balance < 0 ? 'negative' : ''}">${formatCurrency(p.opening_balance)}</td>
                                                <td class="text-right">${formatCurrency(purch)}</td>
                                                <td class="text-right">${formatCurrency(sales)}</td>
                                                <td class="text-right">${formatCurrency(paid)}</td>
                                                <td class="text-right">${formatCurrency(recv)}</td>
                                                <td class="text-right">${badge}</td>
                                            `;
                                        })()}
                                        <td class="actions">
                                            <button class="btn btn-info btn-sm" onclick="viewLedger(${p.id})" title="Ledger">📒</button>
                                            <button class="btn btn-primary btn-sm" onclick="editParty(${p.id})" title="Edit">✏️</button>
                                            <button class="btn btn-danger btn-sm" onclick="deleteParty(${p.id})" title="Delete">🗑</button>
                                        </td>
                                    </tr>
                                `;
                            }).join('')
                        }
                    </tbody>
                </table>
            </div>
        </div>

        <style>
            .positive { color: var(--accent); }
            .negative { color: var(--danger); }
        </style>
    `;

    document.getElementById('partySearch')?.addEventListener('keyup', (e) => {
        if (e.key === 'Enter') applyPartyFilter();
    });
}

function applyPartyFilter() {
    partyFilter.search = document.getElementById('partySearch')?.value || '';
    partyFilter.type = document.getElementById('partyType')?.value || '';
    renderParties();
}

function resetPartyFilter() {
    partyFilter = { search: '', type: '' };
    renderParties();
}

// ============================================================
// Party Form (Extended: farmer/partner support)
// ============================================================
async function showPartyForm(partyId = null) {
    let party = null;
    if (partyId) {
        const result = await window.api.getParty(partyId);
        if (result.success) party = result.data;
    }

    const isEdit = !!party;

    // Load routes for farmer type
    const routesResult = await window.api.getRoutes({});
    const routes = routesResult.success ? routesResult.data : [];

    const nextPartyCode = isEdit ? party.party_code : 'Auto-assigned on save';

    showModal(`
        <div class="modal-header">
            <h2>${isEdit ? 'Edit Party' : 'New Party'}</h2>
            <button class="close-btn" onclick="closeModal()">&times;</button>
        </div>
        <div class="modal-body" style="max-height:70vh;overflow-y:auto">
            <form id="partyForm">
                <div class="form-row">
                    <div class="form-group" style="flex:0 0 160px">
                        <label>Party Code</label>
                        <input type="text" class="form-control" value="${nextPartyCode}" disabled style="background:#f5f5f5;font-weight:bold;color:var(--primary)">
                    </div>
                    <div class="form-group" style="flex:1">
                        <label>Party Name *</label>
                        <input type="text" class="form-control" name="name" value="${escapeHtml(party ? party.name : '')}" required autofocus>
                    </div>
                </div>
                <div class="form-row">
                    <div class="form-group">
                        <label>Phone</label>
                        <input type="text" class="form-control" name="phone" value="${escapeHtml(party ? party.phone : '')}">
                    </div>
                    <div class="form-group">
                        <label>Email</label>
                        <input type="email" class="form-control" name="email" value="${escapeHtml(party ? party.email : '')}" placeholder="party@example.com">
                    </div>
                </div>
                <!-- WhatsApp invoice delivery (official Meta Cloud API only).
                     A registered phone number is NOT assumed to have WhatsApp:
                     the number, consent and the on/off switch are separate. -->
                <div class="form-section-title">💬 WhatsApp Invoice Delivery</div>
                <div class="form-row">
                    <div class="form-group" style="flex:0 0 110px">
                        <label>Country Code</label>
                        <input type="text" class="form-control" name="whatsapp_country_code" value="${escapeHtml(party && party.whatsapp_country_code ? party.whatsapp_country_code : '+977')}">
                    </div>
                    <div class="form-group">
                        <label>WhatsApp Number</label>
                        <input type="text" class="form-control" name="whatsapp_number" value="${escapeHtml(party ? party.whatsapp_number : '')}" placeholder="98XXXXXXXX" onblur="checkWhatsAppNumberField()">
                        <small id="waNumberHint" style="color:var(--text-light)">Stored as +977… — used only for invoice delivery.</small>
                    </div>
                    <div class="form-group" style="flex:0 0 150px">
                        <label>Language</label>
                        <select class="form-control" name="preferred_language">
                            <option value="en" ${!party || party.preferred_language !== 'ne' ? 'selected' : ''}>English</option>
                            <option value="ne" ${party && party.preferred_language === 'ne' ? 'selected' : ''}>नेपाली</option>
                        </select>
                    </div>
                </div>
                <div class="form-row">
                    <div class="form-group">
                        <label>
                            <input type="checkbox" name="whatsapp_enabled" value="1" ${party && Number(party.whatsapp_enabled) === 1 ? 'checked' : ''}>
                            Send invoices to this party on WhatsApp
                        </label>
                    </div>
                    <div class="form-group">
                        <label>Consent to receive WhatsApp messages</label>
                        <select class="form-control" name="whatsapp_consent">
                            <option value="" ${!party || !party.whatsapp_consent ? 'selected' : ''}>Not recorded</option>
                            <option value="granted" ${party && party.whatsapp_consent === 'granted' ? 'selected' : ''}>Granted (opt-in)</option>
                            <option value="pending" ${party && party.whatsapp_consent === 'pending' ? 'selected' : ''}>Pending</option>
                            <option value="revoked" ${party && party.whatsapp_consent === 'revoked' ? 'selected' : ''}>Revoked (opt-out)</option>
                        </select>
                    </div>
                </div>
                <div class="form-row">
                    <div class="form-group" style="flex:0 0 160px">
                        <label>Consent Date</label>
                        <input type="text" class="form-control" name="whatsapp_consent_at" value="${escapeHtml(party ? party.whatsapp_consent_at : '')}" placeholder="2083-08-22">
                    </div>
                    <div class="form-group">
                        <label>Consent Source</label>
                        <input type="text" class="form-control" name="whatsapp_consent_source" value="${escapeHtml(party ? party.whatsapp_consent_source : '')}" placeholder="Signed form, phone call, WhatsApp reply…">
                    </div>
                </div>
                <div class="form-row">
                    <div class="form-group">
                        <label>PAN / VAT</label>
                        <input type="text" class="form-control" name="pan_vat" value="${escapeHtml(party ? party.pan_vat : '')}">
                    </div>
                </div>
                <div class="form-group">
                    <label>Address</label>
                    <textarea class="form-control" name="address">${escapeHtml(party ? party.address : '')}</textarea>
                </div>
                <div class="form-row">
                    <div class="form-group">
                        <label>Type</label>
                        <select class="form-control" name="type" id="partyTypeSelect" onchange="togglePartyExtraFields()">
                            <option value="customer" ${(!party || party.type === 'customer') ? 'selected' : ''}>Customer</option>
                            <option value="supplier" ${party && party.type === 'supplier' ? 'selected' : ''}>Supplier</option>
                            <option value="both" ${party && party.type === 'both' ? 'selected' : ''}>Both (Customer & Supplier)</option>
                            <option value="farmer" ${party && party.type === 'farmer' ? 'selected' : ''}>🧑‍🌾 Farmer / Milk Producer</option>
                            <option value="partner" ${party && party.type === 'partner' ? 'selected' : ''}>🤝 Partner / Investor</option>
                        </select>
                    </div>
                    <div class="form-group">
                        <label>Opening Balance</label>
                        <input type="number" class="form-control" name="opening_balance" value="${party ? party.opening_balance : 0}" step="0.01">
                        <small style="color:var(--text-light)">Positive = receivable (due from them)</small>
                    </div>
                </div>

                <!-- Farmer Fields -->
                <div id="partyFarmerFields" ${!party || party.type !== 'farmer' ? 'style="display:none"' : ''}>
                    <div class="form-section-title">🧑‍🌾 Farmer Details</div>
                    <div class="form-group">
                        <label>Route / Collection Center</label>
                        <select class="form-control" name="route_id">
                            <option value="">-- No Route --</option>
                            ${routes.map(r => `<option value="${r.id}" ${party && party.route_id === r.id ? 'selected' : ''}>${escapeHtml(r.name)} ${r.area ? '(' + escapeHtml(r.area) + ')' : ''}</option>`).join('')}
                        </select>
                    </div>
                </div>

                <!-- Partner Fields -->
                <div id="partyPartnerFields" ${!party || party.type !== 'partner' ? 'style="display:none"' : ''}>
                    <div class="form-section-title">🤝 Partner Details</div>
                    <div class="form-row">
                        <div class="form-group">
                            <label>Partner Type</label>
                            <select class="form-control" name="partner_type">
                                <option value="active" ${!party || party.partner_type === 'active' ? 'selected' : ''}>Active Partner</option>
                                <option value="silent" ${party && party.partner_type === 'silent' ? 'selected' : ''}>Silent Partner</option>
                            </select>
                        </div>
                        <div class="form-group">
                            <label>Profit Share %</label>
                            <input type="number" class="form-control" name="profit_share_percent" value="${party ? party.profit_share_percent || 0 : 0}" min="0" max="100" step="0.1">
                        </div>
                    </div>
                </div>

                <div class="form-group" style="margin-top:12px">
                    <label>Notes</label>
                    <textarea class="form-control" name="notes">${escapeHtml(party ? party.notes : '')}</textarea>
                </div>
            </form>
        </div>
        <div class="modal-footer">
            <button class="btn btn-secondary" onclick="closeModal()">Cancel</button>
            <button class="btn btn-primary" onclick="saveParty(${partyId || ''})">💾 ${isEdit ? 'Update Party' : 'Save Party'}</button>
        </div>
    `);
}

function togglePartyExtraFields() {
    const type = document.getElementById('partyTypeSelect')?.value || 'customer';
    const farmerFields = document.getElementById('partyFarmerFields');
    const partnerFields = document.getElementById('partyPartnerFields');
    if (farmerFields) farmerFields.style.display = type === 'farmer' ? 'block' : 'none';
    if (partnerFields) partnerFields.style.display = type === 'partner' ? 'block' : 'none';
}

async function saveParty(partyId) {
    const form = document.getElementById('partyForm');
    const formData = new FormData(form);

    if (!formData.get('name')) {
        showToast('Party name is required', 'error');
        return;
    }

    const type = formData.get('type') || 'customer';
    const data = {
        id: partyId || null,
        name: formData.get('name'),
        phone: formData.get('phone'),
        email: formData.get('email'),
        address: formData.get('address'),
        pan_vat: formData.get('pan_vat'),
        type: type,
        opening_balance: parseFloat(formData.get('opening_balance') || 0),
        notes: formData.get('notes'),
        route_id: type === 'farmer' ? (formData.get('route_id') ? parseInt(formData.get('route_id')) : null) : null,
        partner_type: type === 'partner' ? (formData.get('partner_type') || 'active') : '',
        profit_share_percent: type === 'partner' ? parseFloat(formData.get('profit_share_percent') || 0) : 0,
        whatsapp_number: (formData.get('whatsapp_number') || '').trim(),
        whatsapp_country_code: (formData.get('whatsapp_country_code') || '+977').trim() || '+977',
        whatsapp_enabled: formData.get('whatsapp_enabled') ? 1 : 0,
        whatsapp_consent: formData.get('whatsapp_consent') || '',
        whatsapp_consent_at: (formData.get('whatsapp_consent_at') || '').trim(),
        whatsapp_consent_source: (formData.get('whatsapp_consent_source') || '').trim(),
        preferred_language: formData.get('preferred_language') === 'ne' ? 'ne' : 'en'
    };

    const result = await window.api.saveParty(data);
    if (result.success) {
        const code = result.data?.party_code || '';
        showToast(partyId 
            ? `Party updated successfully!` 
            : `Party created successfully! Code: ${code}`);
        closeModal();
        renderParties();
        clearSettingsCache();
    } else {
        showToast(`Error: ${result.error}`, 'error');
    }
}

async function editParty(id) { showPartyForm(id); }

/** Live normalisation feedback for the WhatsApp number field. */
async function checkWhatsAppNumberField() {
    const form = document.getElementById('partyForm');
    const hint = document.getElementById('waNumberHint');
    if (!form || !hint || !window.api || typeof window.api.checkWhatsAppNumber !== 'function') return;
    const number = (form.querySelector('[name="whatsapp_number"]')?.value || '').trim();
    const country = (form.querySelector('[name="whatsapp_country_code"]')?.value || '+977').trim();
    if (!number) {
        hint.textContent = 'No WhatsApp number — invoices will not be sent to this party.';
        hint.style.color = 'var(--text-light)';
        return;
    }
    const res = await window.api.checkWhatsAppNumber({ number, country_code: country });
    const result = res && res.success ? res.data : null;
    if (result && result.ok) {
        hint.textContent = `Will be saved as ${result.e164}`;
        hint.style.color = 'var(--accent)';
    } else {
        hint.textContent = (result && result.reason) || 'This does not look like a valid WhatsApp number';
        hint.style.color = 'var(--danger)';
    }
}

async function deleteParty(id) {
    const result = await window.api.getParty(id);
    if (!result.success) return;

    const confirmed = await confirmAction(
        `Delete "${result.data.name}"?`,
        'This party will be permanently removed.'
    );

    if (!confirmed) return;

    const delResult = await window.api.deleteParty(id);
    if (delResult.success) {
        showToast('Party deleted');
        renderParties();
    } else {
        showToast(`Error: ${delResult.error}`, 'error');
    }
}

// ============================================================
// Ledger View
// ============================================================
async function viewLedger(partyId, fromDate = '', toDate = '') {
    const result = await window.api.getLedger({ party_id: partyId, from_date: fromDate, to_date: toDate });
    if (!result.success) {
        showToast('Failed to load ledger', 'error');
        return;
    }

    const { entries, party } = result.data;
    if (!party) return;

    const settings = await getSettingsCached();
    const businessName = settings.business_name || 'Prarambha Account & Stock Management';

    let totalDebit = 0, totalCredit = 0;
    entries.forEach(e => { totalDebit += e.debit; totalCredit += e.credit; });
    const balance = entries.length > 0 ? entries[entries.length - 1].balance : (party.opening_balance || 0);

    showModal(`
        <div class="modal-header">
            <h2>Ledger: ${escapeHtml(party.name)}</h2>
            <button class="close-btn" onclick="closeModal()">&times;</button>
        </div>
        <div class="modal-body">
            <div style="text-align:center;margin-bottom:16px">
                <h3 style="color:var(--primary)">${escapeHtml(businessName)}</h3>
                <p style="font-size:12px;color:var(--text-light)">${escapeHtml(party.address || '')}${party.phone ? ' | ' + escapeHtml(party.phone) : ''}${party.email ? ' | ' + escapeHtml(party.email) : ''}</p>
            </div>

            <div class="ledger-summary">
                <div class="ledger-stat">
                    <div class="stat-label">Total Debit</div>
                    <div class="stat-value positive">${formatCurrency(totalDebit)}</div>
                </div>
                <div class="ledger-stat">
                    <div class="stat-label">Total Credit</div>
                    <div class="stat-value negative">${formatCurrency(totalCredit)}</div>
                </div>
                <div class="ledger-stat">
                    <div class="stat-label">Running Balance</div>
                    <div class="stat-value ${balance >= 0 ? 'positive' : 'negative'}">${formatCurrency(Math.abs(balance))}</div>
                    <div style="font-size:11px;color:var(--text-light)">${balance >= 0 ? 'They owe you' : 'You owe them'}</div>
                </div>
            </div>

            <div class="filter-bar" style="margin-bottom:12px">
                <div class="form-group">
                    <label>From</label>
                    <input type="date" class="form-control" id="ledgerFrom" value="${fromDate}">
                </div>
                <div class="form-group">
                    <label>To</label>
                    <input type="date" class="form-control" id="ledgerTo" value="${toDate}">
                </div>
                <div class="form-group">
                    <label>&nbsp;</label>
                    <button class="btn btn-primary btn-sm" onclick="filterLedger(${partyId})">Filter</button>
                </div>
            </div>            <div class="table-container" style="max-height:400px;overflow-y:auto">
                <table>
                    <thead>
                        <tr>
                            <th>${rlt('date')}</th>
                            <th>${rlt('particulars')}</th>
                            <th class="text-right">${rlt('quantity')}</th>
                            <th class="text-right">${rlt('rate')}</th>
                            <th class="text-right">${rlt('debit')}</th>
                            <th class="text-right">${rlt('credit')}</th>
                            <th class="text-right">${rlt('balance')}</th>
                            <th>${rlt('status')}</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${entries.length === 0
                            ? '<tr><td colspan="8" style="text-align:center;padding:20px;color:var(--text-light)">No ledger entries found</td></tr>'
                            : entries.map(e => {
                                const c = (typeof statementItemCells === 'function') ? statementItemCells(e) : { qty: '', rate: '' };
                                const st = (typeof statementStatusCell === 'function') ? statementStatusCell(e) : '';
                                return `
                                <tr>
                                    <td>${formatDate(e.date)}</td>
                                    <td>
                                        ${escapeHtml(e.description)}
                                        <span style="font-size:11px;color:var(--text-light)">(${escapeHtml(e.reference_type)})</span>
                                    </td>
                                    <td class="text-right">${c.qty === '-' ? '' : c.qty}</td>
                                    <td class="text-right">${c.rate}</td>
                                    <td class="text-right">${e.debit > 0 ? formatCurrency(e.debit) : '-'}</td>
                                    <td class="text-right">${e.credit > 0 ? formatCurrency(e.credit) : '-'}</td>
                                    <td class="text-right"><strong>${formatCurrency(e.balance)}</strong></td>
                                    <td>${st}</td>
                                </tr>`;
                            }).join('')}
                    </tbody>
                </table>
            </div>
        </div>
        <div class="modal-footer">
            <button class="btn btn-secondary" onclick="closeModal()">Close</button>
            <button class="btn btn-info" onclick="printLedger(${partyId}, '${fromDate}', '${toDate}')">🖨 Print</button>
            <button class="btn btn-primary" onclick="exportLedgerPDF(${partyId}, '${fromDate}', '${toDate}')">📄 Export PDF</button>
        </div>
    `);
}

function filterLedger(partyId) {
    const from = document.getElementById('ledgerFrom')?.value || '';
    const to = document.getElementById('ledgerTo')?.value || '';
    viewLedger(partyId, from, to);
}

// ============================================================
// Print / PDF Ledger
// ============================================================
async function printLedger(partyId, fromDate, toDate) {
    const result = await window.api.getLedger({ party_id: partyId, from_date: fromDate, to_date: toDate });
    if (!result.success) return;
    const { entries, party } = result.data;
    if (!party) return;

    const settings = await getSettingsCached();
    let totalDebit = 0, totalCredit = 0;
    entries.forEach(e => { totalDebit += e.debit; totalCredit += e.credit; });
    const balance = entries.length > 0 ? entries[entries.length - 1].balance : 0;

    const html = `
        <div class="header">
            <h1>${escapeHtml(settings.business_name || 'Prarambha Account & Stock Management')}</h1>
            <h2 style="font-size:14px">Ledger Statement: ${escapeHtml(party.name)}</h2>
            <p>${escapeHtml(party.address || '')} | ${escapeHtml(party.phone || '')}</p>
            <p>Period: ${fromDate || 'From start'} to ${toDate || 'Today'}</p>
        </div>
        <div style="display:flex;gap:20px;margin:10px 0">
            <span><strong>Total Debit:</strong> ${formatCurrency(totalDebit)}</span>
            <span><strong>Total Credit:</strong> ${formatCurrency(totalCredit)}</span>
            <span><strong>Balance:</strong> ${formatCurrency(Math.abs(balance))} ${balance >= 0 ? '(Dr)' : '(Cr)'}</span>
        </div>
        <table>
            <thead><tr><th>${rlt('date')}</th><th>${rlt('particulars')}</th><th class="text-right">${rlt('quantity')}</th><th class="text-right">${rlt('rate')}</th><th class="text-right">${rlt('debit')}</th><th class="text-right">${rlt('credit')}</th><th class="text-right">${rlt('balance')}</th></tr></thead>
            <tbody>
                ${entries.map(e => { const c = (typeof statementItemCells === 'function') ? statementItemCells(e) : { qty: '', rate: '' }; return `<tr><td>${formatDate(e.date)}</td><td>${escapeHtml(e.description)}</td><td class="text-right">${c.qty === '-' ? '' : c.qty}</td><td class="text-right">${c.rate === '-' ? '' : c.rate}</td><td class="text-right">${e.debit > 0 ? formatCurrency(e.debit) : '-'}</td><td class="text-right">${e.credit > 0 ? formatCurrency(e.credit) : '-'}</td><td>${formatCurrency(e.balance)}</td></tr>`; }).join('')}
            </tbody>
        </table>
        <div class="footer">
            <div>Printed: ${new Date().toLocaleDateString('en-IN')} ${new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}</div>
            <div class="signature">Authorized Signature</div>
        </div>
    `;
    printHTML(html);
}

async function exportLedgerPDF(partyId, fromDate, toDate) {
    const result = await window.api.getLedger({ party_id: partyId, from_date: fromDate, to_date: toDate });
    if (!result.success) return;
    const { entries, party } = result.data;
    if (!party) return;

    const settings = await getSettingsCached();
    let totalDebit = 0, totalCredit = 0;
    entries.forEach(e => { totalDebit += e.debit; totalCredit += e.credit; });
    const balance = entries.length > 0 ? entries[entries.length - 1].balance : 0;

    const html = `
        <div class="header">
            <h1>${escapeHtml(settings.business_name || 'Prarambha Account & Stock Management')}</h1>
            <h2 style="font-size:14px">Ledger Statement: ${escapeHtml(party.name)}</h2>
            <p>Period: ${fromDate || 'Start'} to ${toDate || 'Today'}</p>
        </div>
        <div style="display:flex;gap:20px;margin:10px 0">
            <span><strong>Total Debit:</strong> ${formatCurrency(totalDebit)}</span>
            <span><strong>Total Credit:</strong> ${formatCurrency(totalCredit)}</span>
            <span><strong>Balance:</strong> ${formatCurrency(Math.abs(balance))}</span>
        </div>
        <table>
            <thead><tr><th>${rlt('date')}</th><th>${rlt('particulars')}</th><th class="text-right">${rlt('quantity')}</th><th class="text-right">${rlt('rate')}</th><th class="text-right">${rlt('debit')}</th><th class="text-right">${rlt('credit')}</th><th class="text-right">${rlt('balance')}</th></tr></thead>
            <tbody>
                ${entries.map(e => { const c = (typeof statementItemCells === 'function') ? statementItemCells(e) : { qty: '', rate: '' }; return `<tr><td>${formatDate(e.date)}</td><td>${escapeHtml(e.description)}</td><td class="text-right">${c.qty === '-' ? '' : c.qty}</td><td class="text-right">${c.rate === '-' ? '' : c.rate}</td><td class="text-right">${e.debit > 0 ? formatCurrency(e.debit) : '-'}</td><td class="text-right">${e.credit > 0 ? formatCurrency(e.credit) : '-'}</td><td>${formatCurrency(e.balance)}</td></tr>`; }).join('')}
            </tbody>
        </table>
        <div class="footer">
            <div>Generated: ${new Date().toLocaleDateString('en-IN')} ${new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}</div>
            <div class="signature">Authorized Signature</div>
        </div>
    `;

    const pdfResult = await window.api.printToPDF({ html });
    if (pdfResult.success) showToast(`PDF saved to: ${pdfResult.path}`);
}

// ============================================================
// Print / PDF Parties List
// ============================================================
async function printPartiesList() {
    const result = await window.api.getParties(partyFilter);
    if (!result.success) return;
    const parties = result.data;

    const [receivablesResult, payablesResult] = await Promise.all([
        window.api.getReceivables(),
        window.api.getPayables()
    ]);
    const receivables = receivablesResult.success ? receivablesResult.data : [];
    const payables = payablesResult.success ? payablesResult.data : [];

    const outstandingMap = {};
    receivables.forEach(r => { outstandingMap[r.id] = { receivable: r.outstanding, payable: 0 }; });
    payables.forEach(p => {
        if (!outstandingMap[p.id]) outstandingMap[p.id] = { receivable: 0, payable: 0 };
        outstandingMap[p.id].payable = (outstandingMap[p.id].payable || 0) + p.outstanding;
    });

    const settings = await getSettingsCached();

    const html = `
        <div class="header">
            <h1>${escapeHtml(settings.business_name || 'Prarambha Account & Stock Management')}</h1>
            <h2>Parties List</h2>
            <p>Total: ${parties.length} parties</p>
        </div>
        <table>
            <thead><tr><th>Code</th><th>Name</th><th>Phone</th><th>Email</th><th>Type</th><th class="text-right">Opening Balance</th><th class="text-right">Outstanding</th></tr></thead>
            <tbody>
                ${parties.map(p => {
                    const out = outstandingMap[p.id];
                    return `<tr>
                        <td><code>${escapeHtml(p.party_code || '-')}</code></td>
                        <td><strong>${escapeHtml(p.name)}</strong></td>
                        <td>${escapeHtml(p.phone || '-')}</td>
                        <td>${escapeHtml(p.email || '-')}</td>
                        <td>${escapeHtml(p.type)}</td>
                        <td class="text-right">${formatCurrency(p.opening_balance)}</td>
                        <td class="text-right">${out ? (out.receivable > 0 ? formatCurrency(out.receivable) + ' (Dr)' : out.payable > 0 ? formatCurrency(out.payable) + ' (Cr)' : '-') : '-'}</td>
                    </tr>`;
                }).join('')}
            </tbody>
        </table>
        <div class="footer">
            <div>Printed: ${new Date().toLocaleDateString('en-IN')} ${new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}</div>
            <div class="signature">Authorized Signature</div>
        </div>
    `;
    printHTML(html);
}

async function exportPartiesPDF() {
    const result = await window.api.getParties(partyFilter);
    if (!result.success) return;
    const parties = result.data;
    const settings = await getSettingsCached();

    const html = `
        <div class="header">
            <h1>${escapeHtml(settings.business_name || 'Prarambha Account & Stock Management')}</h1>
            <h2>Parties List</h2>
            <p>Total: ${parties.length} parties</p>
        </div>
        <table>
            <thead><tr><th>Code</th><th>Name</th><th>Phone</th><th>Type</th><th class="text-right">Opening Balance</th></tr></thead>
            <tbody>
                ${parties.map(p => `<tr><td><code>${escapeHtml(p.party_code || '-')}</code></td><td><strong>${escapeHtml(p.name)}</strong></td><td>${escapeHtml(p.phone || '-')}</td><td>${escapeHtml(p.type)}</td><td class="text-right">${formatCurrency(p.opening_balance)}</td></tr>`).join('')}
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
window.applyPartyFilter = applyPartyFilter;
window.resetPartyFilter = resetPartyFilter;
window.showPartyForm = showPartyForm;
window.togglePartyExtraFields = togglePartyExtraFields;
window.saveParty = saveParty;
window.editParty = editParty;
window.checkWhatsAppNumberField = checkWhatsAppNumberField;
window.deleteParty = deleteParty;
window.viewLedger = viewLedger;
window.filterLedger = filterLedger;
window.printLedger = printLedger;
window.exportLedgerPDF = exportLedgerPDF;
window.printPartiesList = printPartiesList;
window.exportPartiesPDF = exportPartiesPDF;
