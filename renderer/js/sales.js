/**
 * Sales Module
 * Create, edit, delete, print, export PDF for sales invoices
 */

let salesFilter = { search: '', from_date: '', to_date: '' };

async function renderSales() {
    const container = document.getElementById('page-sales');
    container.innerHTML = '<div class="loading" style="text-align:center;padding:40px">Loading sales...</div>';

    // Set top actions
    document.getElementById('topActions').innerHTML = `
        <button class="btn btn-primary" onclick="showSaleForm()">+ New Sale</button>
        <button class="btn btn-info" onclick="printSalesList()">🖨 Print</button>
        <button class="btn btn-primary" onclick="exportSalesListPDF()">📄 PDF</button>
        <button class="btn btn-success" onclick="showWhatsAppReport()">💬 WhatsApp Report</button>
    `;

    const result = await window.api.getSales(salesFilter);
    if (!result.success) {
        container.innerHTML = `<div class="error">Failed to load sales: ${escapeHtml(result.error)}</div>`;
        return;
    }

    const sales = result.data;

    container.innerHTML = `
        <!-- Filters -->
        <div class="card" style="margin-bottom:16px">
            <div class="filter-bar">
                <div class="form-group">
                    <label>Search</label>
                    <input type="text" class="form-control" id="saleSearch" placeholder="Invoice or Party..." value="${escapeHtml(salesFilter.search)}">
                </div>
                <div class="form-group">
                    <label>From</label>
                    <input type="date" class="form-control" id="saleFrom" value="${salesFilter.from_date}">
                </div>
                <div class="form-group">
                    <label>To</label>
                    <input type="date" class="form-control" id="saleTo" value="${salesFilter.to_date}">
                </div>
                <div class="form-group">
                    <label>&nbsp;</label>
                    <button class="btn btn-primary" onclick="applySaleFilter()">Filter</button>
                    <button class="btn btn-secondary" onclick="resetSaleFilter()">Reset</button>
                </div>
            </div>
        </div>

        <!-- Sales Table -->
        <div class="card">
            <div class="card-header">
                <h2>Sales Invoices</h2>
                <span style="font-size:13px;color:var(--text-light)">${sales.length} entries</span>
            </div>
            <div class="table-container">
                <table>
                    <thead>
                        <tr>
                            <th>Invoice #</th>
                            <th>Date</th>
                            <th>Party</th>
                            <th>Items</th>
                            <th class="text-right">Total</th>
                            <th class="text-right">Received</th>
                            <th class="text-right">Outstanding</th>
                            <th>Status</th>
                            <th>Payment</th>
                            <th>WhatsApp</th>
                            <th class="actions">Actions</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${sales.length === 0
                            ? '<tr><td colspan="11" style="text-align:center;padding:30px;color:var(--text-light)">No sales found. Create your first sale!</td></tr>'
                            : sales.map(s => `
                                <tr>
                                    <td><strong>${escapeHtml(s.invoice_no)}</strong></td>
                                    <td>${formatDate(s.date)}</td>
                                    <td>${escapeHtml(s.party_name)}</td>
                                    <td class="text-center">${s.item_count || 0}</td>
                                    <td class="text-right">${formatCurrency(s.grand_total)}</td>
                                    <td class="text-right" title="Money actually received against this invoice (from receipt transactions)">${formatCurrency(s.received_amount != null ? s.received_amount : s.paid_amount)}</td>
                                    <td class="text-right" style="color:${(s.outstanding_amount || 0) > 0 ? 'var(--danger)' : 'var(--accent)'}">${formatCurrency(s.outstanding_amount != null ? s.outstanding_amount : (s.grand_total - s.paid_amount))}</td>
                                    <td>${s.doc_status === 'cancelled' ? '<span class="badge badge-danger">Cancelled</span>' : statusBadge(s.status)}</td>
                                    <td>${statusBadge(s.payment_mode)}</td>
                                    <td>${typeof waStatusBadge === 'function' ? waStatusBadge(s.whatsapp_status) : '-'}</td>
                                    <td class="actions">
                                        <button class="btn btn-info btn-sm" onclick="viewSaleDetail(${s.id})" title="View">👁</button>
                                        ${s.doc_status === 'cancelled' ? '' : `
                                        <button class="btn btn-primary btn-sm" onclick="editSale(${s.id})" title="Correct (admin/accountant)">✏️</button>
                                        <button class="btn btn-danger btn-sm" onclick="cancelSaleUI(${s.id})" title="Cancel invoice with reason">🚫</button>`}
                                    </td>
                                </tr>
                            `).join('')
                        }
                    </tbody>
                </table>
            </div>
            ${sales.length > 0 ? `
                <div style="padding:12px;text-align:right;font-weight:600;font-size:14px">
                    Total: ${formatCurrency(sales.reduce((s, x) => s + x.grand_total, 0))}
                </div>
            ` : ''}
        </div>
    `;

    // Add event listeners
    document.getElementById('saleSearch')?.addEventListener('keyup', (e) => {
        if (e.key === 'Enter') applySaleFilter();
    });
}

function applySaleFilter() {
    salesFilter.search = document.getElementById('saleSearch')?.value || '';
    salesFilter.from_date = document.getElementById('saleFrom')?.value || '';
    salesFilter.to_date = document.getElementById('saleTo')?.value || '';
    renderSales();
}

function resetSaleFilter() {
    salesFilter = { search: '', from_date: '', to_date: '' };
    renderSales();
}

// ============================================================
// Sale Form (Create / Edit)
// ============================================================
async function showSaleForm(saleId = null) {
    const [productsResult, partiesResult, settings, units] = await Promise.all([
        window.api.getProducts({ active_only: true }),
        window.api.getParties({ type: 'customer' }),
        getSettingsCached(),
        window.getUnitsForEntry()
    ]);
    saleUnits = units || [];

    const products = productsResult.success ? productsResult.data : [];
    const parties = partiesResult.success ? partiesResult.data : [];

    let sale = null;
    let items = [];

    if (saleId) {
        const result = await window.api.getSale(saleId);
        if (result.success && result.data) {
            sale = result.data;
            items = sale.items || [];
        }
    }

    const isEdit = !!sale;

    const businessName = settings.business_name || 'Prarambha Account & Stock Management';

    showModal(`
        <div class="modal-header">
            <h2>${isEdit ? 'Edit Sale' : 'New Sale Invoice'}</h2>
            <button class="close-btn" onclick="closeModal()">&times;</button>
        </div>
        <div class="modal-body">
            <form id="saleForm">
                <div class="form-row">
                    <div class="form-group">
                        <label>Invoice No</label>
                        <input type="text" class="form-control" name="invoice_no" value="${escapeHtml(sale ? sale.invoice_no : '')}" placeholder="Assigned automatically on save" title="The server assigns the next sequential invoice number of this fiscal year" readonly style="background:#f5f5f5">
                    </div>
                    <div class="form-group">
                        <label>Date</label>
                        <input type="date" class="form-control" name="date" value="${sale ? sale.date : today()}" required>
                    </div>
                </div>
                <div class="form-group">
                    <label>Customer / Party</label>
                    <select class="form-control" name="party_id" required>
                        <option value="">-- Select Party --</option>
                        ${parties.map(p => `<option value="${p.id}" ${sale && sale.party_id === p.id ? 'selected' : ''}>${escapeHtml(p.name)}</option>`).join('')}
                    </select>
                </div>

                <!-- Items Table -->
                <div class="items-table-section">
                    <div class="form-section-title">Invoice Items</div>
                    <table id="saleItemsTable">
                        <thead>
                            <tr>
                                <th style="width:30%">Product</th>
                                <th style="width:12%">Qty</th>
                                <th style="width:12%">Unit</th>
                                <th style="width:15%">Rate</th>
                                <th style="width:15%">Amount</th>
                                <th style="width:6%"></th>
                            </tr>
                        </thead>
                        <tbody id="saleItemsBody">
                            ${items.length === 0
                                ? `<tr>
                                    <td>
                                        <select class="form-control sale-product-select" style="font-size:13px">
                                            <option value="">-- Select Product --</option>
                                            ${products.map(p => `<option value="${p.id}" data-name="${escapeHtml(p.name)}" data-unit="${escapeHtml(p.stock_unit || p.unit)}" data-stock-unit="${escapeHtml(p.stock_unit || p.unit)}" data-purchase-unit="${escapeHtml(p.purchase_unit || p.unit)}" data-purchase-factor="${p.purchase_factor != null ? p.purchase_factor : 1}" data-sales-unit="${escapeHtml(p.sales_unit || p.unit)}" data-sales-factor="${p.sales_factor != null ? p.sales_factor : 1}" data-rate="${p.rate}">${escapeHtml(p.name)}</option>`).join('')}
                                            <option value="manual">✍️ Manual item — type any name</option>
                                        </select>
                                        <input type="text" class="form-control sale-product-name" placeholder="Type item name..." style="font-size:13px;margin-top:4px;display:none" maxlength="100">
                                    </td>
                                    <td><input type="number" class="form-control sale-qty" value="1" min="0" step="0.01" style="font-size:13px"></td>
                                    <td>
                                        <select class="form-control sale-unit" style="font-size:13px">${saleUnitSelectHtml(saleUnits, 'kg')}</select>
                                        <div class="sale-conv" style="font-size:11px;color:var(--text-light);white-space:nowrap"></div>
                                    </td>
                                    <td><input type="number" class="form-control sale-rate" value="0" min="0" step="0.01" style="font-size:13px"></td>
                                    <td><input type="number" class="form-control sale-amount" value="0" readonly style="font-size:13px;background:#f5f5f5"></td>
                                    <td></td>
                                </tr>`
                                : items.map((item, idx) => renderSaleItemRow(item, idx, products)).join('')
                            }
                        </tbody>
                    </table>
                    <button type="button" class="btn btn-secondary btn-sm" onclick="addSaleItemRow()" style="margin-top:8px">+ Add Item</button>
                </div>

                <!-- Totals -->
                <div style="margin-top:20px;display:grid;grid-template-columns:1fr 1fr;gap:12px">
                    <div></div>
                    <div>
                        <div class="form-group">
                            <label>Subtotal</label>
                            <input type="number" class="form-control" name="subtotal" id="saleSubtotal" value="${sale ? sale.subtotal : 0}" readonly style="background:#f5f5f5;font-weight:600">
                        </div>
                        <div class="form-row">
                            <div class="form-group">
                                <label>Discount (%)</label>
                                <input type="number" class="form-control" name="discount_percent" id="saleDiscountPct" value="${sale ? sale.discount_percent : 0}" min="0" max="100" step="0.01">
                            </div>
                            <div class="form-group">
                                <label>Discount Amount</label>
                                <input type="number" class="form-control" name="discount" id="saleDiscount" value="${sale ? sale.discount : 0}" min="0" step="0.01">
                            </div>
                        </div>
                        <div class="form-group">
                            <label>Grand Total</label>
                            <input type="number" class="form-control" name="grand_total" id="saleGrandTotal" value="${sale ? sale.grand_total : 0}" readonly style="background:#f5f5f5;font-weight:700;font-size:16px">
                        </div>
                        <div class="form-row">
                            <div class="form-group">
                                <label>Paid Amount</label>
                                <input type="number" class="form-control" name="paid_amount" id="salePaid" value="${sale ? sale.paid_amount : 0}" min="0" step="0.01">
                            </div>
                            <div class="form-group">
                                <label>Payment Mode</label>
                                <select class="form-control" name="payment_mode">
                                    <option value="cash" ${sale && sale.payment_mode === 'cash' ? 'selected' : ''}>Cash</option>
                                    <option value="credit" ${sale && sale.payment_mode === 'credit' ? 'selected' : ''}>Credit</option>
                                    <option value="bank" ${sale && sale.payment_mode === 'bank' ? 'selected' : ''}>Bank</option>
                                    <option value="upi" ${sale && sale.payment_mode === 'upi' ? 'selected' : ''}>UPI</option>
                                </select>
                            </div>
                        </div>
                        <div class="form-group">
                            <label>Status (calculated)</label>
                            <input type="text" class="form-control" value="${sale ? String(sale.status || '').toUpperCase() : 'AUTO'}" readonly style="background:#f5f5f5">
                            <small style="color:var(--text-light);font-size:11px">
                                Paid / Partial / Unpaid is worked out from the money actually received against this invoice —
                                entering a Paid Amount records a receipt, so a Rs 1,000 receipt against a Rs 10,000 invoice stays Partial.
                            </small>
                        </div>
                        <div class="form-group">
                            <label>Notes</label>
                            <textarea class="form-control" name="notes">${escapeHtml(sale ? sale.notes : '')}</textarea>
                        </div>
                        ${isEdit ? `<div class="form-group">
                            <label>Correction Reason (required for an issued invoice)</label>
                            <input type="text" class="form-control" name="correction_reason" placeholder="Why is this issued invoice being corrected?" required>
                            <small style="color:var(--text-light);font-size:11px">Only an administrator or accountant can correct an issued invoice. The invoice number cannot change.</small>
                        </div>` : ''}
                    </div>
                </div>
            </form>
        </div>
        <div class="modal-footer">
            <button class="btn btn-secondary" onclick="closeModal()">Cancel</button>
            ${isEdit ? `<button class="btn btn-info" onclick="printSale(${saleId})">🖨 Print</button>` : ''}
            <button class="btn btn-primary" onclick="saveSale(${saleId || ''})">💾 ${isEdit ? 'Update Sale' : 'Save Sale'}</button>
        </div>
    `);

    // Add auto-calculate listeners
    setupSaleAutoCalc();
}

// Unit pickers + live stock-conversion hint (mirrors the purchase screen).
let saleUnits = [];
const SALE_UNIT_METRIC = { l: ['volume', 1], ml: ['volume', 0.001], kg: ['mass', 1], g: ['mass', 0.001] };
function saleUnitSelectHtml(units, selected) {
    const list = (units && units.length) ? units.map(u => u.code) : ['L', 'ml', 'kg', 'g', 'pcs', 'packet', 'box'];
    const all = list.includes(selected) || !selected ? list : [...list, selected];
    return all.map(code => `<option value="${escapeHtml(code)}" ${code === selected ? 'selected' : ''}>${escapeHtml(code)}</option>`).join('');
}
function saleStockConversion(select, unit) {
    const option = select && select.options[select.selectedIndex];
    if (!option || !option.value || option.value === 'manual') return null;
    const stockUnit = option.dataset.stockUnit || option.dataset.unit || '';
    const factor = parseFloat(option.dataset.salesFactor || '1') || 1;
    const from = String(unit || '').trim();
    if (!from || !stockUnit) return null;
    if (from.toLowerCase() === stockUnit.toLowerCase()) return { factor: 1, stockUnit };
    const mf = SALE_UNIT_METRIC[from.toLowerCase()];
    const mt = SALE_UNIT_METRIC[stockUnit.toLowerCase()];
    if (mf && mt && mf[0] === mt[0]) return { factor: mf[1] / mt[1], stockUnit };
    if (from.toLowerCase() === String(option.dataset.salesUnit || '').toLowerCase()) return { factor, stockUnit };
    return { factor: null, stockUnit };
}
function updateSaleConversion(row) {
    const select = row.querySelector('.sale-product-select');
    const unit = row.querySelector('.sale-unit')?.value;
    const qty = parseFloat(row.querySelector('.sale-qty')?.value || 0);
    const hint = row.querySelector('.sale-conv');
    if (!hint) return;
    const conv = saleStockConversion(select, unit);
    if (!conv) { hint.textContent = ''; return; }
    if (conv.factor == null) {
        hint.style.color = 'var(--danger)';
        hint.textContent = `no conversion to ${conv.stockUnit}`;
        return;
    }
    hint.style.color = 'var(--text-light)';
    hint.textContent = `= ${formatNumber(qty * conv.factor)} ${conv.stockUnit} stock`;
}

function renderSaleItemRow(item, idx, products) {
    const isManual = !item.product_id;
    return `
        <tr>
            <td>
                <select class="form-control sale-product-select" style="font-size:13px" data-index="${idx}">
                    <option value="">-- Select Product --</option>
                    ${products.map(p => `<option value="${p.id}" data-name="${escapeHtml(p.name)}" data-unit="${escapeHtml(p.stock_unit || p.unit)}" data-stock-unit="${escapeHtml(p.stock_unit || p.unit)}" data-purchase-unit="${escapeHtml(p.purchase_unit || p.unit)}" data-purchase-factor="${p.purchase_factor != null ? p.purchase_factor : 1}" data-sales-unit="${escapeHtml(p.sales_unit || p.unit)}" data-sales-factor="${p.sales_factor != null ? p.sales_factor : 1}" data-rate="${p.rate}" ${item.product_id === p.id ? 'selected' : ''}>${escapeHtml(p.name)}</option>`).join('')}
                    <option value="manual" ${isManual ? 'selected' : ''}>✍️ Manual item — type any name</option>
                </select>
                <input type="text" class="form-control sale-product-name" placeholder="Type item name..." value="${isManual ? escapeHtml(item.product_name || '') : ''}" style="font-size:13px;margin-top:4px;${isManual ? '' : 'display:none'}" maxlength="100">
            </td>
            <td><input type="number" class="form-control sale-qty" value="${item.quantity}" min="0" step="0.01" style="font-size:13px"></td>
            <td>
                <select class="form-control sale-unit" style="font-size:13px">${saleUnitSelectHtml(saleUnits, item.unit_recorded || item.unit || 'kg')}</select>
                <div class="sale-conv" style="font-size:11px;color:var(--text-light);white-space:nowrap"></div>
            </td>
            <td><input type="number" class="form-control sale-rate" value="${item.rate}" min="0" step="0.01" style="font-size:13px"></td>
            <td><input type="number" class="form-control sale-amount" value="${item.amount}" readonly style="font-size:13px;background:#f5f5f5"></td>
            <td><button type="button" class="item-remove-btn" onclick="this.closest('tr').remove(); calcSaleTotals();">×</button></td>
        </tr>
    `;
}

function addSaleItemRow() {
    const tbody = document.getElementById('saleItemsBody');
    const products = document.querySelector('.sale-product-select')?.closest('table')?.querySelectorAll('select')?.[0];
    // Get products from the first select's options
    const firstSelect = document.querySelector('.sale-product-select');
    const productsHtml = firstSelect ? firstSelect.innerHTML : '';

    const row = document.createElement('tr');
    row.innerHTML = `
        <td>
            <select class="form-control sale-product-select" style="font-size:13px">
                ${firstSelect ? firstSelect.innerHTML : '<option value="">-- Select Product --</option>'}
                <option value="manual">✍️ Manual item — type any name</option>
            </select>
            <input type="text" class="form-control sale-product-name" placeholder="Type item name..." style="font-size:13px;margin-top:4px;display:none" maxlength="100">
        </td>
        <td><input type="number" class="form-control sale-qty" value="1" min="0" step="0.01" style="font-size:13px"></td>
        <td>
            <select class="form-control sale-unit" style="font-size:13px">${saleUnitSelectHtml(saleUnits, 'kg')}</select>
            <div class="sale-conv" style="font-size:11px;color:var(--text-light);white-space:nowrap"></div>
        </td>
        <td><input type="number" class="form-control sale-rate" value="0" min="0" step="0.01" style="font-size:13px"></td>
        <td><input type="number" class="form-control sale-amount" value="0" readonly style="font-size:13px;background:#f5f5f5"></td>
        <td><button type="button" class="item-remove-btn" onclick="this.closest('tr').remove(); calcSaleTotals();">×</button></td>
    `;
    tbody.appendChild(row);
    setupItemListeners(row);
}

function setupSaleAutoCalc() {
    document.querySelectorAll('#saleItemsBody tr').forEach(row => setupItemListeners(row));
    document.getElementById('saleDiscountPct')?.addEventListener('input', calcSaleTotals);
    document.getElementById('saleDiscount')?.addEventListener('input', calcSaleTotals);
    document.getElementById('salePaid')?.addEventListener('input', calcSaleTotals);
    // One change handler per row only (setupItemListeners). A second listener
    // here used to overwrite the auto-loaded unit with the stock unit.
    calcSaleTotals();
}

function setupItemListeners(row) {
    const qty = row.querySelector('.sale-qty');
    const rate = row.querySelector('.sale-rate');
    const select = row.querySelector('.sale-product-select');
    const nameInput = row.querySelector('.sale-product-name');

    const calc = () => {
        const amt = row.querySelector('.sale-amount');
        amt.value = (parseFloat(qty?.value || 0) * parseFloat(rate?.value || 0)).toFixed(2);
        updateSaleConversion(row);
        calcSaleTotals();
    };

    qty?.addEventListener('input', calc);
    rate?.addEventListener('input', calc);
    if (nameInput) nameInput.addEventListener('input', calc);
    row.querySelector('.sale-unit')?.addEventListener('change', calc);
    if (select) {
        select.addEventListener('change', function() {
            const option = this.options[this.selectedIndex];
            if (option.dataset.rate) rate.value = option.dataset.rate;
            // Configured sales unit loads automatically; another unit may be
            // chosen and the hint shows the stock conversion (or its absence).
            const unitSel = row.querySelector('.sale-unit');
            if (unitSel && option.dataset.salesUnit) {
                const wanted = option.dataset.salesUnit;
                if (!unitSel.querySelector(`option[value="${wanted}"]`)) {
                    unitSel.insertAdjacentHTML('beforeend', `<option value="${escapeHtml(wanted)}">${escapeHtml(wanted)}</option>`);
                }
                unitSel.value = wanted;
            } else if (option.dataset.unit && unitSel) {
                unitSel.value = option.dataset.unit;
            }
            // Show the name field only when "Manual item" is chosen
            if (nameInput) nameInput.style.display = this.value === 'manual' ? '' : 'none';
            if (nameInput && this.value === 'manual') nameInput.focus();
            calc();
        });
    }
    calc();
}

function calcSaleTotals() {
    let subtotal = 0;
    document.querySelectorAll('#saleItemsBody .sale-amount').forEach(inp => {
        subtotal += parseFloat(inp.value || 0);
    });

    const discountPct = parseFloat(document.getElementById('saleDiscountPct')?.value || 0);
    let discountAmt = parseFloat(document.getElementById('saleDiscount')?.value || 0);

    // If discount percent is set, calculate from that
    if (discountPct > 0) {
        discountAmt = (subtotal * discountPct) / 100;
        document.getElementById('saleDiscount').value = discountAmt.toFixed(2);
    }

    const grandTotal = subtotal - discountAmt;
    document.getElementById('saleSubtotal').value = subtotal.toFixed(2);
    document.getElementById('saleGrandTotal').value = grandTotal.toFixed(2);
}

// ============================================================
// Save Sale
// ============================================================
async function saveSale(saleId) {
    const form = document.getElementById('saleForm');
    const formData = new FormData(form);

    const items = [];
    const rows = document.querySelectorAll('#saleItemsBody tr');
    rows.forEach(row => {
        const select = row.querySelector('.sale-product-select');
        const nameInput = row.querySelector('.sale-product-name');
        const productId = select?.value === 'manual' ? null : parseInt(select?.value);
        // Manual rows keep the typed name; product rows keep the selected product
        const typedName = (nameInput?.value || '').trim();
        const productName = productId ? (select?.options[select.selectedIndex]?.text || '') : typedName;
        if (!productId && !typedName) return;
        items.push({
            product_id: productId,
            product_name: productName,
            name: productName,
            quantity: parseFloat(row.querySelector('.sale-qty')?.value || 0),
            unit: row.querySelector('.sale-unit')?.value || 'kg',
            rate: parseFloat(row.querySelector('.sale-rate')?.value || 0),
            amount: parseFloat(row.querySelector('.sale-amount')?.value || 0),
            is_manual_item: !productId
        });
    });

    if (items.length === 0) {
        showToast('Please add at least one item — select a product or type a manual item name', 'error');
        return;
    }

    const subtotal = parseFloat(document.getElementById('saleSubtotal').value || 0);
    const grandTotal = parseFloat(document.getElementById('saleGrandTotal').value || 0);

    const saleData = {
        id: saleId || null,
        invoice_no: formData.get('invoice_no') || '',
        date: formData.get('date'),
        party_id: parseInt(formData.get('party_id')),
        items,
        subtotal,
        discount: parseFloat(formData.get('discount') || 0),
        discount_percent: parseFloat(formData.get('discount_percent') || 0),
        tax: 0,
        grand_total: grandTotal,
        paid_amount: parseFloat(formData.get('paid_amount') || 0),
        payment_mode: formData.get('payment_mode'),
        status: formData.get('status'),
        notes: formData.get('notes'),
        correction_reason: formData.get('correction_reason') || ''
    };
    if (saleId && !String(saleData.correction_reason || '').trim()) {
        showToast('Enter a correction reason to change an issued invoice', 'error');
        return;
    }

    const result = await window.api.saveSale(saleData);
    if (result.success) {
        showToast(`Sale ${saleId ? 'updated' : 'created'} successfully!`);
        const savedId = result.data && result.data.id ? result.data.id : saleId;
        closeModal();
        renderSales();
        clearSettingsCache();
        // Automatic WhatsApp delivery runs AFTER the sale transaction committed.
        // A send failure can never roll back or alter the invoice.
        if (typeof waAutoSendAfterSave === 'function') waAutoSendAfterSave(savedId);
    } else {
        showToast(`Error: ${result.error}`, 'error');
    }
}

// ============================================================
// View Sale Detail
// ============================================================
async function viewSaleDetail(id) {
    const result = await window.api.getSale(id);
    if (!result.success || !result.data) {
        showToast('Sale not found', 'error');
        return;
    }

    const s = result.data;
    const settings = await getSettingsCached();
    const businessName = settings.business_name || 'Prarambha Account & Stock Management';

    showModal(`
        <div class="modal-header">
            <h2>Sale Invoice #${escapeHtml(s.invoice_no)}</h2>
            <button class="close-btn" onclick="closeModal()">&times;</button>
        </div>
        <div class="modal-body">
            <div style="text-align:center;margin-bottom:20px;border-bottom:2px solid var(--primary);padding-bottom:12px">
                <h2 style="color:var(--primary)">${escapeHtml(businessName)}</h2>
                <p style="color:var(--text-light);font-size:12px">${escapeHtml(settings.business_address || '')}</p>
            </div>
            <div class="form-row">
                <div>
                    <p><strong>Invoice:</strong> ${escapeHtml(s.invoice_no)}</p>
                    <p><strong>Date:</strong> ${formatDate(s.date)}</p>
                    <p><strong>Status:</strong> ${statusBadge(s.status)}</p>
                </div>
                <div>
                    <p><strong>Party:</strong> ${escapeHtml(s.party_name)}</p>
                    <p style="font-size:12px;color:var(--text-light)">${escapeHtml(s.party_address || '')}</p>
                    <p style="font-size:12px;color:var(--text-light)">${escapeHtml(s.party_phone || '')}</p>
                </div>
            </div>
            <table style="margin-top:16px">
                <thead>
                    <tr>
                        <th>#</th>
                        <th>Product</th>
                        <th class="text-right">Qty</th>
                        <th>Unit</th>
                        <th class="text-right">Rate</th>
                        <th class="text-right">Amount</th>
                    </tr>
                </thead>
                <tbody>
                    ${s.items.map((item, i) => `
                        <tr>
                            <td>${i + 1}</td>
                            <td>${escapeHtml(item.product_name)}</td>
                            <td class="text-right">${formatNumber(item.quantity)}</td>
                            <td>${escapeHtml(item.unit)}</td>
                            <td class="text-right">${formatCurrency(item.rate)}</td>
                            <td class="text-right">${formatCurrency(item.amount)}</td>
                        </tr>
                    `).join('')}
                </tbody>
                <tfoot>
                    <tr><td colspan="5" class="text-right"><strong>Subtotal</strong></td><td class="text-right">${formatCurrency(s.subtotal)}</td></tr>
                    ${s.discount > 0 ? `<tr><td colspan="5" class="text-right"><strong>Discount</strong></td><td class="text-right">-${formatCurrency(s.discount)}</td></tr>` : ''}
                    <tr><td colspan="5" class="text-right"><strong>Grand Total</strong></td><td class="text-right"><strong>${formatCurrency(s.grand_total)}</strong></td></tr>
                    <tr><td colspan="5" class="text-right"><strong>Paid</strong></td><td class="text-right">${formatCurrency(s.paid_amount)}</td></tr>
                    <tr><td colspan="5" class="text-right"><strong>Mode</strong></td><td class="text-right">${statusBadge(s.payment_mode)}</td></tr>
                    ${s.notes ? `<tr><td colspan="6"><strong>Notes:</strong> ${escapeHtml(s.notes)}</td></tr>` : ''}
                </tfoot>
            </table>

            <!-- WhatsApp delivery: number, consent, language, honest status -->
            <div style="margin-top:16px;border-top:1px dashed var(--border);padding-top:12px">
                <h3 style="font-size:13px;margin:0 0 8px;color:var(--primary)">💬 WhatsApp Invoice Delivery</h3>
                <div id="waPanelBody">
                    <p style="font-size:12px;color:var(--text-light)">Loading WhatsApp status…</p>
                </div>
            </div>
        </div>
        <div class="modal-footer">
            <button class="btn btn-secondary" onclick="closeModal()">Close</button>
            <button class="btn btn-info" onclick="printSale(${s.id})">🖨 Print</button>
            <button class="btn btn-primary" onclick="exportSalePDF(${s.id})">📄 Export PDF</button>
        </div>
    `);

    if (typeof waRenderPanel === 'function') waRenderPanel(s.id);
}

// ============================================================
// Edit Sale
// ============================================================
async function editSale(id) {
    const r = await window.api.getSale(id);
    if (r.success && r.data && r.data.doc_status === 'cancelled') {
        showToast('Cancelled invoices are read-only', 'error');
        return;
    }
    showSaleForm(id);
}

// ============================================================
// Cancel Sale (issued invoices are never deleted)
// ============================================================
const SALE_CANCEL_REASONS = [
    ['customer_cancelled', 'Customer cancelled order before completion'],
    ['incorrect_customer', 'Incorrect customer details'],
    ['incorrect_quantity_rate', 'Incorrect quantity or rate'],
    ['duplicate_invoice', 'Duplicate invoice creation'],
    ['wrong_product', 'Wrong product entered'],
    ['printing_error', 'Printing or technical error'],
    ['payment_not_completed', 'Payment or transaction not completed'],
    ['other', 'Other documented reason']
];

async function cancelSaleUI(id) {
    const result = await window.api.getSale(id);
    if (!result.success || !result.data) return;
    const s = result.data;
    showModal(`
        <div class="modal-header">
            <h2>Cancel Invoice ${escapeHtml(s.invoice_no)}</h2>
            <button class="close-btn" onclick="closeModal()">&times;</button>
        </div>
        <div class="modal-body">
            <p style="font-size:13px;color:var(--text-light)">The invoice and its number stay in the register as Cancelled. Stock and ledger effects are reversed. This cannot be undone.</p>
            <div class="form-group">
                <label>Reason *</label>
                <select class="form-control" id="saleCancelReasonCode">
                    ${SALE_CANCEL_REASONS.map(([code, label]) => `<option value="${code}">${escapeHtml(label)}</option>`).join('')}
                </select>
            </div>
            <div class="form-group">
                <label>Remarks *</label>
                <textarea class="form-control" id="saleCancelReasonText" placeholder="Explain the cancellation"></textarea>
            </div>
        </div>
        <div class="modal-footer">
            <button class="btn btn-secondary" onclick="closeModal()">Close</button>
            <button class="btn btn-danger" onclick="submitCancelSale(${s.id})">Cancel Invoice</button>
        </div>
    `);
}

async function submitCancelSale(id) {
    const reason_code = document.getElementById('saleCancelReasonCode')?.value || '';
    const reason_text = document.getElementById('saleCancelReasonText')?.value || '';
    if (reason_code === 'other' && reason_text.trim().length < 3) {
        showToast('Explain the cancellation reason', 'error');
        return;
    }
    const res = await window.api.cancelSale({ id, reason_code, reason_text });
    if (res.success) {
        showToast('Invoice cancelled. The number remains in the register.');
        closeModal();
        renderSales();
    } else {
        showToast('Error: ' + (res.error || 'Could not cancel'), 'error');
    }
}

// Old name kept for any caller: opens the controlled cancellation dialog.
async function deleteSale(id) { return cancelSaleUI(id); }

// ============================================================
// Print Sale
// ============================================================
function buildTaxInvoiceHtml(ti) {
    if (!ti) return '';
    const rows = (ti.vat_breakdown || []).map(b => `<tr><td>${b.rate > 0 ? b.rate + '%' : 'Exempt / Zero-rated'}</td><td class="text-right">${formatCurrency(b.taxable)}</td><td class="text-right">${formatCurrency(b.vat)}</td></tr>`).join('');
    return `
        <div style="margin-top:12px">
            <table>
                <thead><tr><th>VAT Rate</th><th class="text-right">Taxable Amount</th><th class="text-right">VAT Amount</th></tr></thead>
                <tbody>${rows || '<tr><td colspan="3" style="text-align:center">No taxable supply</td></tr>'}</tbody>
            </table>
            <div class="summary">
                <div class="summary-row"><span>Taxable Amount:</span><span>${formatCurrency(ti.taxable_amount)}</span></div>
                <div class="summary-row"><span>Exempt / Zero-rated:</span><span>${formatCurrency(ti.exempt_amount)}</span></div>
                <div class="summary-row"><span>VAT Amount:</span><span>${formatCurrency(ti.vat_amount)}</span></div>
                <div class="summary-row" style="font-weight:700"><span>Amount in Words:</span><span>${escapeHtml(ti.amount_in_words)}</span></div>
            </div>
            <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;margin-top:10px">
                <div style="font-size:11px">${ti.is_tax_invoice ? 'VAT Tax Invoice' : 'Invoice'} — QR: internal invoice verification payload</div>
                <div style="width:110px;flex:0 0 110px">${String(ti.qr_svg || '').replace('<svg ', '<svg style="display:block;width:100%;height:auto" ')}</div>
            </div>
            ${ti.footer ? `<p style="font-size:11px">${escapeHtml(ti.footer)}</p>` : ''}
        </div>`;
}

async function printSale(id) {
    const result = await window.api.getSale(id);
    if (!result.success || !result.data) return;

    const s = result.data;
    const settings = await getSettingsCached();
    const businessName = settings.business_name || 'Prarambha Account & Stock Management';
    const businessAddress = settings.business_address || '';
    const businessPhone = settings.business_phone || '';
    let printInfo = { print_label: 'ORIGINAL', print_seq: 1 };
    try {
        if (window.api.logDocumentPrint) {
            const pr = await window.api.logDocumentPrint({ doc_type: 'sales_invoice', doc_id: s.id, doc_no: s.invoice_no, output_kind: 'print' });
            if (pr && pr.success && pr.data) printInfo = pr.data;
        }
    } catch (e) { /* print log never blocks printing */ }

    let taxInv = null;
    try {
        if (window.api.getTaxInvoice) {
            const ti = await window.api.getTaxInvoice({ id: s.id });
            if (ti && ti.success && ti.data) taxInv = ti.data;
        }
    } catch (e) { taxInv = null; }

    const html = `
        <div class="header">
            <h1>${escapeHtml(businessName)}</h1>
            <p>${escapeHtml(businessAddress)}</p>
            <p>${escapeHtml(businessPhone)}</p>
            <h2 style="margin-top:10px;font-size:16px">${taxInv && taxInv.is_tax_invoice ? 'TAX INVOICE' : 'SALE INVOICE'}</h2>
            ${taxInv ? `<p style="font-size:11px">Seller PAN: ${escapeHtml(taxInv.seller.pan || '-')} | VAT No: ${escapeHtml(taxInv.seller.vat_no || '-')}</p>` : ''}
            <p style="font-size:11px;font-weight:700">${escapeHtml(printInfo.print_label || 'ORIGINAL')} — Print ${printInfo.print_seq || 1}</p>
        </div>
        <div style="display:flex;justify-content:space-between;margin:10px 0">
            <div>
                <p><strong>Invoice No:</strong> ${escapeHtml(s.invoice_no)}</p>
                <p><strong>Date:</strong> ${formatDate(s.date)}</p>
            </div>
            <div>
                <p><strong>Party:</strong> ${escapeHtml(s.party_name)}</p>
                <p>${escapeHtml(s.party_address || '')}</p>
                <p>${escapeHtml(s.party_phone || '')}</p>
                ${taxInv && taxInv.buyer.pan ? `<p><strong>Buyer PAN:</strong> ${escapeHtml(taxInv.buyer.pan)}</p>` : ''}
            </div>
        </div>
        <table>
            <thead>
                <tr>
                    <th>#</th>
                    <th>Product</th>
                    <th class="text-right">Qty</th>
                    <th>Unit</th>
                    <th class="text-right">Rate</th>
                    <th class="text-right">Amount</th>
                </tr>
            </thead>
            <tbody>
                ${s.items.map((item, i) => `
                    <tr>
                        <td>${i + 1}</td>
                        <td>${escapeHtml(item.product_name)}</td>
                        <td class="text-right">${formatNumber(item.quantity)}</td>
                        <td>${escapeHtml(item.unit)}</td>
                        <td class="text-right">${formatCurrency(item.rate)}</td>
                        <td class="text-right">${formatCurrency(item.amount)}</td>
                    </tr>
                `).join('')}
            </tbody>
        </table>
        <div class="summary">
            <div class="summary-row"><span>Subtotal:</span><span>${formatCurrency(s.subtotal)}</span></div>
            ${s.discount > 0 ? `<div class="summary-row"><span>Discount:</span><span>-${formatCurrency(s.discount)}</span></div>` : ''}
            <div class="summary-row" style="font-weight:700;font-size:14px"><span>Grand Total:</span><span>${formatCurrency(s.grand_total)}</span></div>
            <div class="summary-row"><span>Paid:</span><span>${formatCurrency(s.paid_amount)}</span></div>
            <div class="summary-row"><span>Status:</span><span>${s.status.toUpperCase()}</span></div>
        </div>
        ${s.notes ? `<p><strong>Notes:</strong> ${escapeHtml(s.notes)}</p>` : ''}
        ${buildTaxInvoiceHtml(taxInv)}
        <div class="footer">
            <div>Printed: ${new Date().toLocaleDateString('en-IN')} ${new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}</div>
            <div class="signature">Authorized Signature</div>
        </div>
    `;

    printHTML(html);
}

// ============================================================
// Export Sale PDF
// ============================================================
async function exportSalePDF(id) {
    const result = await window.api.getSale(id);
    if (!result.success || !result.data) return;

    const s = result.data;
    const settings = await getSettingsCached();
    const businessName = settings.business_name || 'Prarambha Account & Stock Management';
    const businessAddress = settings.business_address || '';
    const businessPhone = settings.business_phone || '';
    let printInfo = { print_label: 'ORIGINAL', print_seq: 1 };
    try {
        if (window.api.logDocumentPrint) {
            const pr = await window.api.logDocumentPrint({ doc_type: 'sales_invoice', doc_id: s.id, doc_no: s.invoice_no, output_kind: 'pdf' });
            if (pr && pr.success && pr.data) printInfo = pr.data;
        }
    } catch (e) { /* print log never blocks PDF */ }

    let taxInv = null;
    try {
        if (window.api.getTaxInvoice) {
            const ti = await window.api.getTaxInvoice({ id: s.id });
            if (ti && ti.success && ti.data) taxInv = ti.data;
        }
    } catch (e) { taxInv = null; }

    const html = `
        <div class="header">
            <h1>${escapeHtml(businessName)}</h1>
            <p>${escapeHtml(businessAddress)} | ${escapeHtml(businessPhone)}</p>
            <h2 style="margin-top:10px;font-size:16px">${taxInv && taxInv.is_tax_invoice ? 'TAX INVOICE' : 'SALE INVOICE'}</h2>
            ${taxInv ? `<p style="font-size:11px">Seller PAN: ${escapeHtml(taxInv.seller.pan || '-')} | VAT No: ${escapeHtml(taxInv.seller.vat_no || '-')}</p>` : ''}
            <p style="font-size:11px;font-weight:700">${escapeHtml(printInfo.print_label || 'ORIGINAL')} — Print ${printInfo.print_seq || 1}</p>
        </div>
        <div style="display:flex;justify-content:space-between;margin:10px 0">
            <div>
                <p><strong>Invoice No:</strong> ${escapeHtml(s.invoice_no)}</p>
                <p><strong>Date:</strong> ${formatDate(s.date)}</p>
                <p><strong>Status:</strong> ${(s.doc_status === 'cancelled' ? 'CANCELLED' : s.status).toUpperCase()}</p>
            </div>
            <div>
                <p><strong>Party:</strong> ${escapeHtml(s.party_name)}</p>
                <p>${escapeHtml(s.party_address || '')}</p>
                <p>${escapeHtml(s.party_phone || '')}</p>
                ${taxInv && taxInv.buyer.pan ? `<p><strong>Buyer PAN:</strong> ${escapeHtml(taxInv.buyer.pan)}</p>` : ''}
            </div>
        </div>
        <table>
            <thead>
                <tr>
                    <th>#</th>
                    <th>Product</th>
                    <th class="text-right">Qty</th>
                    <th>Unit</th>
                    <th class="text-right">Rate</th>
                    <th class="text-right">Amount</th>
                </tr>
            </thead>
            <tbody>
                ${s.items.map((item, i) => `
                    <tr>
                        <td>${i + 1}</td>
                        <td>${escapeHtml(item.product_name)}</td>
                        <td class="text-right">${formatNumber(item.quantity)}</td>
                        <td>${escapeHtml(item.unit)}</td>
                        <td class="text-right">${formatCurrency(item.rate)}</td>
                        <td class="text-right">${formatCurrency(item.amount)}</td>
                    </tr>
                `).join('')}
            </tbody>
        </table>
        <div class="summary">
            <div class="summary-row"><span>Subtotal:</span><span>${formatCurrency(s.subtotal)}</span></div>
            ${s.discount > 0 ? `<div class="summary-row"><span>Discount:</span><span>-${formatCurrency(s.discount)}</span></div>` : ''}
            <div class="summary-row" style="font-weight:700;font-size:14px"><span>Grand Total:</span><span>${formatCurrency(s.grand_total)}</span></div>
            <div class="summary-row"><span>Paid:</span><span>${formatCurrency(s.paid_amount)}</span></div>
        </div>
        ${buildTaxInvoiceHtml(taxInv)}
        <div class="footer">
            <div>Generated: ${new Date().toLocaleDateString('en-IN')} ${new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}</div>
            <div class="signature">Authorized Signature</div>
        </div>
    `;

    const pdfResult = await window.api.printToPDF({ html, landscape: false });
    if (pdfResult.success) {
        showToast(`PDF saved to: ${pdfResult.path}`);
    }
}

// ============================================================
// Print / PDF Sales List
// ============================================================
async function printSalesList() {
    const result = await window.api.getSales(salesFilter);
    if (!result.success) return;
    const sales = result.data;
    const settings = await getSettingsCached();
    const total = sales.reduce((s, x) => s + x.grand_total, 0);

    const html = `
        <div class="header">
            <h1>${escapeHtml(settings.business_name || 'Prarambha Account & Stock Management')}</h1>
            <h2>Sales Invoice List</h2>
            <p>${sales.length} invoices | Total: ${formatCurrency(total)}</p>
        </div>
        <table>
            <thead><tr><th>Invoice #</th><th>Date</th><th>Party</th><th class="text-right">Total</th><th class="text-right">Paid</th><th>Status</th></tr></thead>
            <tbody>
                ${sales.map(s => `<tr>
                    <td><strong>${escapeHtml(s.invoice_no)}</strong></td>
                    <td>${formatDate(s.date)}</td>
                    <td>${escapeHtml(s.party_name)}</td>
                    <td class="text-right">${formatCurrency(s.grand_total)}</td>
                    <td class="text-right">${formatCurrency(s.paid_amount)}</td>
                    <td>${s.status.toUpperCase()}</td>
                </tr>`).join('')}
                ${sales.length === 0 ? '<tr><td colspan="6" style="text-align:center">No sales found</td></tr>' : ''}
            </tbody>
        </table>
        <div class="footer">
            <div>Printed: ${new Date().toLocaleDateString('en-IN')} ${new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}</div>
            <div class="signature">Authorized Signature</div>
        </div>
    `;
    printHTML(html);
}

async function exportSalesListPDF() {
    const result = await window.api.getSales(salesFilter);
    if (!result.success) return;
    const sales = result.data;
    const settings = await getSettingsCached();
    const total = sales.reduce((s, x) => s + x.grand_total, 0);

    const html = `
        <div class="header">
            <h1>${escapeHtml(settings.business_name || 'Prarambha Account & Stock Management')}</h1>
            <h2>Sales Invoice List</h2>
            <p>Total: ${formatCurrency(total)} (${sales.length} invoices)</p>
        </div>
        <table>
            <thead><tr><th>Invoice</th><th>Date</th><th>Party</th><th class="text-right">Total</th></tr></thead>
            <tbody>
                ${sales.map(s => `<tr><td>${escapeHtml(s.invoice_no)}</td><td>${formatDate(s.date)}</td><td>${escapeHtml(s.party_name)}</td><td class="text-right">${formatCurrency(s.grand_total)}</td></tr>`).join('')}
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

// Make functions globally accessible
window.showSaleForm = showSaleForm;
window.applySaleFilter = applySaleFilter;
window.resetSaleFilter = resetSaleFilter;
window.viewSaleDetail = viewSaleDetail;
window.editSale = editSale;
window.deleteSale = deleteSale;
window.cancelSaleUI = cancelSaleUI;
window.submitCancelSale = submitCancelSale;
window.printSale = printSale;
window.exportSalePDF = exportSalePDF;
window.saveSale = saveSale;
window.addSaleItemRow = addSaleItemRow;
window.calcSaleTotals = calcSaleTotals;
window.printSalesList = printSalesList;
window.exportSalesListPDF = exportSalesListPDF;
