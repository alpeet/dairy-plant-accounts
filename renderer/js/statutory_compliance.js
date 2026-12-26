/**
 * Statutory Compliance Center
 * One page for the remaining compliance modules: VAT settings and tax
 * invoice view, credit/debit notes, general ledger reports (journal, trial
 * balance, balance sheet, cash flow), TDS, fixed assets, attachments and the
 * CBMS export queue.
 */
(function () {
    const S = { settings: null, tab: 'invoice', parties: [], products: [], vatKind: null, vatFrom: '', vatTo: '', vatPrev: 0, vatHtml: '', locks: null };

    function h(v) { return (typeof escapeHtml === 'function') ? escapeHtml(String(v == null ? '' : v)) : String(v == null ? '' : v); }
    function money(v) { return (typeof formatCurrency === 'function') ? formatCurrency(Number(v) || 0) : (Number(v) || 0).toFixed(2); }
    function unpack(res) { return res && res.success ? res.data : (res && res.data !== undefined ? res.data : null); }
    // The QR SVG has a fixed pixel size; fit it inside its box so it never
    // covers the text beside it.
    function qrBox(svg, width) {
        const s = String(svg || '');
        if (!s) return '';
        const fitted = s.replace('<svg ', '<svg style="display:block;width:100%;height:auto" ');
        return `<div style="width:${width}px;flex:0 0 ${width}px">${fitted}</div>`;
    }

    async function loadRefData() {
        try {
            if (!S.parties.length && window.api.getParties) {
                const r = await window.api.getParties({});
                S.parties = (r && r.success ? r.data : r) || [];
            }
            if (!S.products.length && window.api.getProducts) {
                const r = await window.api.getProducts({});
                S.products = (r && r.success ? r.data : r) || [];
            }
        } catch (e) { /* reference data is optional */ }
    }

    function partyOptions() {
        return S.parties.map(p => `<option value="${p.id}">${h(p.name)}</option>`).join('');
    }
    function productOptions() {
        return S.products.map(p => `<option value="${p.id}">${h(p.name)}</option>`).join('');
    }

    async function renderStatutoryCompliance() {
        const container = document.getElementById('page-statutory-compliance');
        if (!container) return;
        container.innerHTML = '<div class="loading" style="text-align:center;padding:40px">Loading compliance center...</div>';
        await loadRefData();
        const res = await window.api.getStatutorySettings();
        S.settings = unpack(res) || {};
        drawPage(container);
    }

    function drawPage(container) {
        const s = S.settings || {};
        const tabs = [
            ['invoice', 'VAT Tax Invoice'],
            ['notes', 'Credit / Debit Notes'],
            ['vat', 'VAT Returns (Annex 13 / Schedule 8)'],
            ['locks', 'Period Locks'],
            ['ledger', 'Journal / Trial Balance / Balance Sheet'],
            ['tds', 'TDS'],
            ['assets', 'Fixed Assets'],
            ['attachments', 'Attachments'],
            ['cbms', 'CBMS Export']
        ];
        container.innerHTML = `
            <div class="card" style="margin-bottom:16px">
                <div class="card-header"><h2>Statutory Settings</h2><span style="font-size:12px;color:var(--text-light)">VAT registration, seller PAN/VAT and CBMS endpoint</span></div>
                <div style="padding:16px;display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px">
                    <div class="form-group"><label>VAT Registered</label>
                        <select class="form-control" id="stVatRegistered">
                            <option value="0" ${s.vat_registered === '1' ? '' : 'selected'}>No</option>
                            <option value="1" ${s.vat_registered === '1' ? 'selected' : ''}>Yes</option>
                        </select>
                    </div>
                    <div class="form-group"><label>Seller VAT Number</label><input class="form-control" id="stVatNumber" value="${h(s.vat_number || '')}"></div>
                    <div class="form-group"><label>Seller PAN</label><input class="form-control" id="stSellerPan" value="${h(s.seller_pan || '')}"></div>
                    <div class="form-group"><label>Default VAT Rate (%)</label><input class="form-control" id="stDefaultRate" type="number" step="0.01" value="${h(s.default_vat_rate || '13')}"></div>
                    <div class="form-group"><label>Invoice Footer</label><input class="form-control" id="stFooter" value="${h(s.invoice_footer || '')}"></div>
                    <div class="form-group"><label>CBMS Enabled</label>
                        <select class="form-control" id="stCbmsEnabled">
                            <option value="0" ${s.cbms_enabled === '1' ? '' : 'selected'}>No (offline export)</option>
                            <option value="1" ${s.cbms_enabled === '1' ? 'selected' : ''}>Yes</option>
                        </select>
                    </div>
                    <div class="form-group"><label>CBMS URL</label><input class="form-control" id="stCbmsUrl" value="${h(s.cbms_url || '')}"></div>
                    <div class="form-group"><label>CBMS API Key</label><input class="form-control" id="stCbmsKey" type="password" value="${h(s.cbms_api_key || '')}"></div>
                </div>
                <div style="padding:0 16px 16px"><button class="btn btn-primary" onclick="saveStatutorySettingsUI()">Save Settings</button></div>
            </div>

            <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:14px">
                ${tabs.map(([k, label]) => `<button class="btn ${S.tab === k ? 'btn-primary' : 'btn-secondary'}" onclick="statutoryTab('${k}')">${label}</button>`).join('')}
            </div>
            <div id="statutoryTabBody"></div>
        `;
        drawTab();
    }

    function statutoryTab(tab) {
        S.tab = tab;
        const container = document.getElementById('page-statutory-compliance');
        if (container) drawPage(container);
    }

    function drawTab() {
        const body = document.getElementById('statutoryTabBody');
        if (!body) return;
        if (S.tab === 'invoice') return drawInvoiceTab(body);
        if (S.tab === 'notes') return drawNotesTab(body);
        if (S.tab === 'vat') return drawVatTab(body);
        if (S.tab === 'locks') return drawLocksTab(body);
        if (S.tab === 'ledger') return drawLedgerTab(body);
        if (S.tab === 'tds') return drawTdsTab(body);
        if (S.tab === 'assets') return drawAssetsTab(body);
        if (S.tab === 'attachments') return drawAttachmentsTab(body);
        if (S.tab === 'cbms') return drawCbmsTab(body);
    }

    // ── VAT Tax Invoice ──
    function drawInvoiceTab(body) {
        body.innerHTML = `
            <div class="card" style="margin-bottom:16px">
                <div class="card-header"><h2>Product Tax Category</h2><span style="font-size:12px;color:var(--text-light)">Controls the VAT rate used on new sale lines</span></div>
                <div style="padding:16px;display:flex;gap:10px;align-items:flex-end;flex-wrap:wrap">
                    <div class="form-group" style="margin:0"><label>Product</label><select class="form-control" id="ptcProduct">${productOptions()}</select></div>
                    <div class="form-group" style="margin:0"><label>Tax Category</label><select class="form-control" id="ptcCategory"><option value="">Use rate</option><option value="vat_13">VAT 13% (standard)</option><option value="vat_5">VAT 5%</option><option value="exempt">Exempt</option><option value="zero">Zero-rated</option></select></div>
                    <div class="form-group" style="margin:0"><label>VAT Rate (%)</label><input class="form-control" id="ptcRate" type="number" step="0.01" value="0" style="width:120px"></div>
                    <button class="btn btn-primary" onclick="saveProductTaxUI()">Save Tax Category</button>
                </div>
            </div>
            <div class="card">
                <div class="card-header"><h2>VAT Tax Invoice View</h2><span style="font-size:12px;color:var(--text-light)">Enter the sale id to see seller/buyer details, VAT breakdown, words and QR</span></div>
                <div style="padding:16px;display:flex;gap:10px;align-items:flex-end;flex-wrap:wrap">
                    <div class="form-group" style="margin:0"><label>Sale ID</label><input class="form-control" id="stInvoiceId" type="number" min="1" style="width:160px"></div>
                    <button class="btn btn-primary" onclick="loadTaxInvoiceUI()">Load Invoice</button>
                </div>
                <div id="stInvoiceResult" style="padding:16px"></div>
            </div>`;
    }

    window.saveProductTaxUI = async function () {
        const id = Number(document.getElementById('ptcProduct')?.value || 0);
        if (!id) return;
        const res = await window.api.getProduct(id);
        if (!res || !res.success) { if (typeof showToast === 'function') showToast('Product not found', 'error'); return; }
        const product = res.data;
        product.tax_category = document.getElementById('ptcCategory')?.value || '';
        product.vat_rate = Number(document.getElementById('ptcRate')?.value || 0);
        const saved = await window.api.saveProduct(product);
        if (saved && saved.success) {
            S.products = S.products.map(p => p.id === id ? { ...p, tax_category: product.tax_category, vat_rate: product.vat_rate } : p);
            if (typeof showToast === 'function') showToast('Product tax category saved');
        } else if (typeof showToast === 'function') showToast('Error: ' + (saved && saved.error || 'Could not save'), 'error');
    };

    window.loadTaxInvoiceUI = async function () {
        const id = Number(document.getElementById('stInvoiceId')?.value || 0);
        const out = document.getElementById('stInvoiceResult');
        if (!out) return;
        if (!id) { out.innerHTML = '<div class="error">Enter a valid sale id.</div>'; return; }
        const res = await window.api.getTaxInvoice({ id });
        if (!res || !res.success) { out.innerHTML = `<div class="error">${h(res && res.error || 'Invoice not found')}</div>`; return; }
        const ti = res.data;
        out.innerHTML = `
            <div class="card">
                <div style="padding:16px">
                    <h3>${ti.is_tax_invoice ? 'TAX INVOICE' : 'SALE INVOICE'} ${h(ti.invoice_no)}</h3>
                    <p style="font-size:12px;color:var(--text-light)">${h(ti.seller.name)} — PAN: ${h(ti.seller.pan || '-')} | VAT No: ${h(ti.seller.vat_no || '-')}</p>
                    <p><strong>Buyer:</strong> ${h(ti.buyer.name)} — PAN: ${h(ti.buyer.pan || '-')}</p>
                    <div class="table-container"><table style="min-width:560px">
                        <thead><tr><th>#</th><th>Product</th><th class="text-right">Qty</th><th class="text-right">Rate</th><th class="text-right">Amount</th><th class="text-right">VAT %</th><th class="text-right">VAT</th></tr></thead>
                        <tbody>${(ti.lines || []).map((l, i) => `<tr><td>${i + 1}</td><td>${h(l.product_name)}</td><td class="text-right">${h(l.quantity)}</td><td class="text-right">${money(l.rate)}</td><td class="text-right">${money(l.amount)}</td><td class="text-right">${h(l.vat_rate || 0)}</td><td class="text-right">${money(l.vat_amount)}</td></tr>`).join('')}</tbody>
                    </table></div>
                    <div style="max-width:420px;margin:12px 0">
                        ${[['Subtotal:', ti.subtotal], ['Discount:', ti.discount], ['Taxable Amount:', ti.taxable_amount], ['Exempt / Zero-rated:', ti.exempt_amount], ['VAT Amount:', ti.vat_amount]].map(([label, val]) => `<div style="display:flex;justify-content:space-between;padding:3px 0"><span>${label}</span><span>${money(val)}</span></div>`).join('')}
                        <div style="display:flex;justify-content:space-between;padding:3px 0;font-weight:700"><span>Grand Total:</span><span>${money(ti.grand_total)}</span></div>
                    </div>
                    <p><strong>Amount in words:</strong> ${h(ti.amount_in_words)}</p>
                    <div style="display:flex;gap:16px;align-items:flex-start;flex-wrap:wrap">
                        ${qrBox(ti.qr_svg, 140)}
                        <div style="font-size:11px;color:var(--text-light);max-width:420px">QR payload: internal invoice verification payload. It is not an IRD-approved QR until CBMS credentials and the official endpoint are configured.</div>
                    </div>
                </div>
            </div>`;
    };

    // ── Credit / Debit Notes ──
    function drawNotesTab(body) {
        body.innerHTML = `
            <div class="card" style="margin-bottom:16px">
                <div class="card-header"><h2>New Credit / Debit Note</h2></div>
                <div style="padding:16px;display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px">
                    <div class="form-group"><label>Type</label><select class="form-control" id="cnType"><option value="credit">Credit Note (Sales Return)</option><option value="debit">Debit Note (Purchase Return)</option></select></div>
                    <div class="form-group"><label>Date (BS)</label><input class="form-control" id="cnDate" value="${typeof today === 'function' ? today() : ''}"></div>
                    <div class="form-group"><label>Party</label><select class="form-control" id="cnParty">${partyOptions()}</select></div>
                    <div class="form-group"><label>Product</label><select class="form-control" id="cnProduct">${productOptions()}</select></div>
                    <div class="form-group"><label>Quantity</label><input class="form-control" id="cnQty" type="number" step="0.01" value="1"></div>
                    <div class="form-group"><label>Rate</label><input class="form-control" id="cnRate" type="number" step="0.01" value="0"></div>
                    <div class="form-group"><label>Reason *</label><input class="form-control" id="cnReason" placeholder="Reason for return"></div>
                </div>
                <div style="padding:0 16px 16px"><button class="btn btn-primary" onclick="saveCreditNoteUI()">Save Note</button></div>
            </div>
            <div class="card"><div class="card-header"><h2>Notes</h2></div><div id="cnList" style="padding:16px">Loading...</div></div>`;
        refreshNotesUI();
    }

    async function refreshNotesUI() {
        const box = document.getElementById('cnList');
        if (!box) return;
        const res = await window.api.getCreditNotes({});
        const rows = unpack(res) || [];
        box.innerHTML = rows.length ? `<div class="table-container"><table><thead><tr><th>Note No</th><th>Type</th><th>Date</th><th>Party</th><th class="text-right">Total</th><th>Status</th><th></th></tr></thead><tbody>${rows.map(n => `<tr><td>${h(n.note_no)}</td><td>${n.note_type === 'credit' ? 'Credit' : 'Debit'}</td><td>${h(n.date)}</td><td>${h(n.party_name)}</td><td class="text-right">${money(n.total)}</td><td>${h(n.doc_status)}</td><td>${n.doc_status === 'issued' ? `<button class="btn btn-danger btn-sm" onclick="cancelCreditNoteUI(${n.id})">Cancel</button>` : ''}</td></tr>`).join('')}</tbody></table></div>` : '<div style="color:var(--text-light)">No notes yet.</div>';
    }

    window.saveCreditNoteUI = async function () {
        const productId = Number(document.getElementById('cnProduct')?.value || 0);
        const product = S.products.find(p => p.id === productId);
        const data = {
            note_type: document.getElementById('cnType')?.value,
            date: document.getElementById('cnDate')?.value,
            party_id: Number(document.getElementById('cnParty')?.value || 0),
            reason: document.getElementById('cnReason')?.value,
            items: [{ product_id: productId, product_name: product ? product.name : '', quantity: Number(document.getElementById('cnQty')?.value || 0), unit: product ? product.unit : 'kg', rate: Number(document.getElementById('cnRate')?.value || 0) }]
        };
        const res = await window.api.saveCreditNote(data);
        if (res && res.success) {
            if (typeof showToast === 'function') showToast(`Saved ${res.data.note_no}`);
            document.getElementById('cnReason').value = '';
            refreshNotesUI();
        } else if (typeof showToast === 'function') showToast('Error: ' + (res && res.error || 'Could not save'), 'error');
    };

    window.cancelCreditNoteUI = async function (id) {
        const reason = window.prompt('Cancellation reason (min 3 characters):');
        if (!reason) return;
        const res = await window.api.cancelCreditNote({ id, reason_code: 'other', reason_text: reason });
        if (res && res.success) refreshNotesUI();
        else if (typeof showToast === 'function') showToast('Error: ' + (res && res.error || 'Could not cancel'), 'error');
    };

    // ── VAT return registers (Annex 13 and Schedule 8) ──
    function drawVatTab(body) {
        const initial = S.vatHtml || '<div style="color:var(--text-light)">Choose a BS period and open a register. All figures come from saved sales, purchases and credit/debit notes. Nothing is changed.</div>';
        body.innerHTML = `
            <div class="card" style="margin-bottom:16px">
                <div class="card-header"><h2>VAT Return Registers</h2><span style="font-size:12px;color:var(--text-light)">Read-only. Export CSV gives a working register for your accountant; it is not an IRD upload file.</span></div>
                <div style="padding:16px;display:flex;gap:10px;flex-wrap:wrap;align-items:flex-end">
                    <div class="form-group" style="margin:0"><label>From (BS)</label><input class="form-control" id="vatFrom" placeholder="2083-04-01" value="${h(S.vatFrom || '')}"></div>
                    <div class="form-group" style="margin:0"><label>To (BS)</label><input class="form-control" id="vatTo" placeholder="2083-04-32" value="${h(S.vatTo || (typeof today === 'function' ? today() : ''))}"></div>
                    <div class="form-group" style="margin:0"><label>Previous credit (Rs)</label><input class="form-control" id="vatPrev" type="number" step="0.01" value="${h(S.vatPrev != null ? S.vatPrev : '0')}" style="width:150px"></div>
                </div>
                <div style="padding:0 16px 16px;display:flex;gap:8px;flex-wrap:wrap">
                    <button class="btn btn-primary" onclick="runVatUI('vat_return')">VAT Return (Annex 13)</button>
                    <button class="btn btn-secondary" onclick="runVatUI('annex13')">Annex 13 Party Schedule</button>
                    <button class="btn btn-secondary" onclick="runVatUI('schedule8')">Schedule 8 Purchase Book</button>
                    <button class="btn btn-secondary" onclick="runVatUI('sales_book')">Sales Book</button>
                    <button class="btn btn-secondary" id="vatExportBtn" onclick="exportVatUI()" ${S.vatKind ? '' : 'disabled'}>Export CSV</button>
                </div>
            </div>
            <div class="card"><div id="vatResult" style="padding:16px">${initial}</div></div>`;
    }

    function vatNotesHtml(d) {
        const list = [...(d.return_notes || []), ...(d.notes || [])];
        if (!list.length) return '';
        return `<div style="margin-top:12px;font-size:12px;color:var(--text-light)">${list.map(n => `<div>• ${h(n)}</div>`).join('')}</div>`;
    }

    function buildVatHtml(kind, d) {
        const head = `<div style="margin-bottom:10px;font-size:13px"><strong>${h(d.title)}</strong> — Period: ${h(d.period.from_date || 'start')} to ${h(d.period.to_date || 'end')}${d.seller && d.seller.name ? ' — ' + h(d.seller.name) : ''}${d.seller && d.seller.pan ? ' (PAN ' + h(d.seller.pan) + ')' : ''}</div>`;
        if (kind === 'vat_return') {
            const t = d.totals;
            const rows = d.boxes.map(b => `<tr${b.code === '4' ? ' style="font-weight:700"' : ''}><td>${h(b.code)}</td><td>${h(b.label)}</td><td class="text-right">${money(b.value)}</td><td class="text-right">${money(b.credit)}</td><td class="text-right">${money(b.debit)}</td></tr>`).join('');
            const netLine = (label, val) => `<div style="display:flex;justify-content:space-between;padding:3px 0"><span>${label}</span><span>${money(val)}</span></div>`;
            return `${head}
                <div class="table-container"><table>
                    <thead><tr><th>Box</th><th>Particulars</th><th class="text-right">Transaction value</th><th class="text-right">Purchase tax credit</th><th class="text-right">Sales tax debit</th></tr></thead>
                    <tbody>${rows}</tbody>
                </table></div>
                <div style="max-width:520px;margin:12px 0">
                    ${netLine('5. Debit-Credit (net)', t.debit_credit)}
                    ${netLine('6. Previous credit', t.previous_credit)}
                    <div style="display:flex;justify-content:space-between;padding:3px 0;font-weight:700"><span>7. Net tax payable</span><span>${money(t.net_payable)}</span></div>
                    ${t.carried_forward > 0 ? netLine('Credit carried forward', t.carried_forward) : ''}
                </div>
                <div style="font-size:13px">Sales invoices: <strong>${d.counts.sales_invoices}</strong> | Credit notes: <strong>${d.counts.credit_notes}</strong> | Purchase bills: <strong>${d.counts.purchase_bills}</strong> | Debit notes: <strong>${d.counts.debit_notes}</strong></div>
                ${vatNotesHtml(d)}`;
        }
        if (kind === 'annex13') {
            const t = d.totals;
            if (!d.rows.length) return `${head}<div style="color:var(--text-light)">No sales or purchases in this period.</div>${vatNotesHtml(d)}`;
            const body = d.rows.map(r => `<tr><td>${h(r.name)}</td><td>${h(r.pan || '-')}</td><td>${h(r.party_type || '')}</td><td class="text-right">${money(r.opening_balance)}</td><td class="text-right">${money(r.closing_balance)}</td><td class="text-right">${money(r.sales_taxable)}</td><td class="text-right">${money(r.sales_exempt)}</td><td class="text-right">${money(r.sales_vat)}</td><td class="text-right">${money(r.sales_total)}</td><td class="text-right">${money(r.purchases_taxable)}</td><td class="text-right">${money(r.purchases_exempt)}</td><td class="text-right">${money(r.purchases_vat)}</td><td class="text-right">${money(r.purchases_total)}</td></tr>`).join('');
            return `${head}
                <div class="table-container"><table>
                    <thead><tr><th rowspan="2">Party</th><th rowspan="2">PAN/VAT</th><th rowspan="2">Type</th><th rowspan="2" class="text-right">Opening balance</th><th rowspan="2" class="text-right">Closing balance</th><th colspan="4" style="text-align:center">Sales</th><th colspan="4" style="text-align:center">Purchases</th></tr>
                    <tr><th class="text-right">Taxable</th><th class="text-right">Exempt</th><th class="text-right">VAT</th><th class="text-right">Total</th><th class="text-right">Taxable</th><th class="text-right">Exempt</th><th class="text-right">VAT</th><th class="text-right">Total</th></tr></thead>
                    <tbody>${body}</tbody>
                    <tfoot><tr><th colspan="3">Total (${t.parties} parties)</th><th class="text-right">${money(t.opening_balance)}</th><th class="text-right">${money(t.closing_balance)}</th><th class="text-right">${money(t.sales_taxable)}</th><th class="text-right">${money(t.sales_exempt)}</th><th class="text-right">${money(t.sales_vat)}</th><th class="text-right">${money(t.sales_total)}</th><th class="text-right">${money(t.purchases_taxable)}</th><th class="text-right">${money(t.purchases_exempt)}</th><th class="text-right">${money(t.purchases_vat)}</th><th class="text-right">${money(t.purchases_total)}</th></tr></tfoot>
                </table></div>
                ${vatNotesHtml(d)}`;
        }
        if (kind === 'schedule8') {
            const t = d.totals;
            if (!d.rows.length) return `${head}<div style="color:var(--text-light)">No purchase bills or debit notes in this period.</div>${vatNotesHtml(d)}`;
            const body = d.rows.map(r => `<tr><td>${h(r.date)}</td><td>${h(r.type)}</td><td>${h(r.doc_no)}</td><td>${h(r.party_name)}</td><td>${h(r.party_pan || '-')}</td><td class="text-right">${money(r.total_amount)}</td><td class="text-right">${money(r.taxable_amount)}</td><td class="text-right">${money(r.tax_amount)}</td><td class="text-right">${money(r.exempt_amount)}</td><td class="text-right">${money(r.capital_amount)}</td><td class="text-right">${money(r.capital_tax)}</td></tr>`).join('');
            return `${head}
                <div class="table-container"><table>
                    <thead><tr><th>Date (BS)</th><th>Type</th><th>Bill / Note No</th><th>Supplier</th><th>Supplier PAN/VAT</th><th class="text-right">Total purchase amount</th><th class="text-right">Taxable purchase</th><th class="text-right">Taxable purchase tax</th><th class="text-right">Tax exempted purchase</th><th class="text-right">Capitalized taxable</th><th class="text-right">Capital tax</th></tr></thead>
                    <tbody>${body}</tbody>
                    <tfoot><tr><th colspan="5">Total</th><th class="text-right">${money(t.total_amount)}</th><th class="text-right">${money(t.taxable_amount)}</th><th class="text-right">${money(t.tax_amount)}</th><th class="text-right">${money(t.exempt_amount)}</th><th class="text-right">${money(t.capital_amount)}</th><th class="text-right">${money(t.capital_tax)}</th></tr></tfoot>
                </table></div>
                ${vatNotesHtml(d)}`;
        }
        const t = d.totals;
        if (!d.rows.length) return `${head}<div style="color:var(--text-light)">No sales invoices or credit notes in this period.</div>${vatNotesHtml(d)}`;
        const body = d.rows.map(r => `<tr><td>${h(r.date)}</td><td>${h(r.type)}</td><td>${h(r.doc_no)}</td><td>${h(r.party_name)}</td><td>${h(r.party_pan || '-')}</td><td class="text-right">${money(r.total)}</td><td class="text-right">${money(r.exempt)}</td><td class="text-right">${money(r.taxable)}</td><td class="text-right">${money(r.vat)}</td></tr>`).join('');
        return `${head}
            <div class="table-container"><table>
                <thead><tr><th>Date (BS)</th><th>Type</th><th>Invoice / Note No</th><th>Buyer</th><th>Buyer PAN/VAT</th><th class="text-right">Total sales</th><th class="text-right">Exempt / zero-rated</th><th class="text-right">Taxable sales</th><th class="text-right">VAT</th></tr></thead>
                <tbody>${body}</tbody>
                <tfoot><tr><th colspan="5">Total</th><th class="text-right">${money(t.total)}</th><th class="text-right">${money(t.exempt)}</th><th class="text-right">${money(t.taxable)}</th><th class="text-right">${money(t.vat)}</th></tr></tfoot>
            </table></div>
            ${vatNotesHtml(d)}`;
    }

    window.runVatUI = async function (kind) {
        S.vatFrom = document.getElementById('vatFrom')?.value || '';
        S.vatTo = document.getElementById('vatTo')?.value || '';
        S.vatPrev = Number(document.getElementById('vatPrev')?.value || 0);
        S.vatKind = kind;
        const out = document.getElementById('vatResult');
        if (out) out.innerHTML = 'Loading...';
        const params = { from_date: S.vatFrom, to_date: S.vatTo, previous_credit: S.vatPrev };
        try {
            let res;
            if (kind === 'vat_return') res = await window.api.getVatReturn(params);
            else if (kind === 'annex13') res = await window.api.getVatAnnex13(params);
            else if (kind === 'schedule8') res = await window.api.getVatSchedule8(params);
            else res = await window.api.getVatSalesBook(params);
            if (!res || !res.success) {
                S.vatHtml = `<div class="error">${h(res && res.error || 'Could not build the register')}</div>`;
            } else {
                S.vatHtml = buildVatHtml(kind, res.data);
            }
        } catch (e) {
            S.vatHtml = `<div class="error">${h((e && e.message) || 'Could not build the register')}</div>`;
        }
        if (out) out.innerHTML = S.vatHtml;
        const btn = document.getElementById('vatExportBtn');
        if (btn) btn.disabled = !S.vatKind || /class="error"/.test(S.vatHtml || '');
    };

    window.exportVatUI = async function () {
        if (!S.vatKind) { if (typeof showToast === 'function') showToast('Open a register first', 'error'); return; }
        try {
            const res = await window.api.exportVatRegisterCsv({ register: S.vatKind, from_date: S.vatFrom || '', to_date: S.vatTo || '', previous_credit: S.vatPrev || 0 });
            if (!res || !res.success) { if (typeof showToast === 'function') showToast('Error: ' + (res && res.error || 'Export failed'), 'error'); return; }
            const d = res.data || {};
            const blob = new Blob(['\ufeff' + (d.csv || '')], { type: 'text/csv;charset=utf-8;' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = d.filename || 'VAT_Register.csv';
            a.click();
            setTimeout(() => URL.revokeObjectURL(url), 2000);
            if (typeof showToast === 'function') showToast('Exported ' + (d.filename || 'VAT_Register.csv'));
        } catch (e) {
            if (typeof showToast === 'function') showToast('Error: ' + ((e && e.message) || 'Export failed'), 'error');
        }
    };

    // ── Period Locks ──
    function drawLocksTab(body) {
        const t = (typeof today === 'function') ? today() : '';
        body.innerHTML = `
            <div class="card" style="margin-bottom:16px">
                <div class="card-header"><h2>Lock Period</h2><span style="font-size:12px;color:var(--text-light)">Admin only. Locked dates block new, changed and cancelled entries.</span></div>
                <div style="padding:16px;display:flex;gap:10px;flex-wrap:wrap;align-items:flex-end">
                    <div class="form-group" style="margin:0"><label>From (BS)</label><input class="form-control" id="lockFrom" placeholder="2083-04-01" value="${h(t)}" style="width:160px"></div>
                    <div class="form-group" style="margin:0"><label>To (BS)</label><input class="form-control" id="lockTo" placeholder="2083-04-32" value="${h(t)}" style="width:160px"></div>
                    <div class="form-group" style="margin:0;flex:1;min-width:220px"><label>Reason *</label><input class="form-control" id="lockReason" placeholder="e.g. VAT return filed / month closed"></div>
                    <button class="btn btn-primary" onclick="savePeriodLockUI()">Lock Period</button>
                </div>
            </div>
            <div class="card">
                <div class="card-header"><h2>Period Locks</h2><span style="font-size:12px;color:var(--text-light)">Lifting keeps the lock in history for the audit trail</span></div>
                <div id="lockList" style="padding:16px">Loading...</div>
            </div>`;
        refreshLocksUI();
    }

    async function refreshLocksUI() {
        const box = document.getElementById('lockList');
        if (!box) return;
        const res = await window.api.getPeriodLocks({});
        const d = unpack(res) || { active: [], history: [] };
        S.locks = d;
        const active = d.active || [];
        const history = d.history || [];
        const activeHtml = active.length
            ? `<div class="table-container"><table><thead><tr><th>From (BS)</th><th>To (BS)</th><th>Reason</th><th>Locked by</th><th>Locked at</th><th></th></tr></thead><tbody>${active.map(l => `<tr><td>${h(l.from_date)}</td><td>${h(l.to_date)}</td><td>${h(l.reason)}</td><td>${h(l.locked_by_name || '-')}</td><td>${h(l.locked_at || '')}</td><td><button class="btn btn-danger btn-sm" onclick="liftPeriodLockUI(${l.id})">Lift</button></td></tr>`).join('')}</tbody></table></div>`
            : '<div style="color:var(--text-light)">No active period locks.</div>';
        const historyHtml = history.length
            ? `<h4 style="margin:16px 0 8px">Lifted locks</h4><div class="table-container"><table><thead><tr><th>From (BS)</th><th>To (BS)</th><th>Reason</th><th>Lifted by</th><th>Lifted at</th><th>Lift reason</th></tr></thead><tbody>${history.map(l => `<tr><td>${h(l.from_date)}</td><td>${h(l.to_date)}</td><td>${h(l.reason)}</td><td>${h(l.lifted_by_name || '-')}</td><td>${h(l.lifted_at || '')}</td><td>${h(l.lift_reason || '')}</td></tr>`).join('')}</tbody></table></div>`
            : '';
        box.innerHTML = activeHtml + historyHtml;
    }

    window.savePeriodLockUI = async function () {
        const data = {
            from_date: document.getElementById('lockFrom')?.value || '',
            to_date: document.getElementById('lockTo')?.value || '',
            reason: document.getElementById('lockReason')?.value || ''
        };
        const res = await window.api.addPeriodLock(data);
        if (res && res.success) {
            if (typeof showToast === 'function') showToast(`Locked ${res.data.from_date} to ${res.data.to_date}`);
            refreshLocksUI();
        } else if (typeof showToast === 'function') {
            showToast('Error: ' + (res && res.error || 'Could not lock period'), 'error');
        }
    };

    window.liftPeriodLockUI = async function (id) {
        const reason = window.prompt('Reason for lifting this period lock (min 3 characters):');
        if (!reason) return;
        const res = await window.api.liftPeriodLock({ id, reason });
        if (res && res.success) {
            if (typeof showToast === 'function') showToast('Period lock lifted');
            refreshLocksUI();
        } else if (typeof showToast === 'function') {
            showToast('Error: ' + (res && res.error || 'Could not lift lock'), 'error');
        }
    };

    // ── General ledger reports ──
    function drawLedgerTab(body) {
        body.innerHTML = `
            <div class="card">
                <div class="card-header"><h2>General Ledger Reports</h2><span style="font-size:12px;color:var(--text-light)">Derived double-entry journal. Nothing is posted to stored documents.</span></div>
                <div style="padding:16px;display:flex;gap:10px;flex-wrap:wrap;align-items:flex-end">
                    <div class="form-group" style="margin:0"><label>From (BS)</label><input class="form-control" id="glFrom" placeholder="2083-04-01"></div>
                    <div class="form-group" style="margin:0"><label>To / As of (BS)</label><input class="form-control" id="glTo" placeholder="2083-12-32"></div>
                    <button class="btn btn-primary" onclick="runLedgerUI('trial')">Trial Balance</button>
                    <button class="btn btn-primary" onclick="runLedgerUI('bs')">Balance Sheet</button>
                    <button class="btn btn-primary" onclick="runLedgerUI('cf')">Cash Flow</button>
                    <button class="btn btn-secondary" onclick="runLedgerUI('journal')">Journal</button>
                </div>
                <div id="glResult" style="padding:16px"></div>
            </div>`;
    }

    window.runLedgerUI = async function (kind) {
        const from_date = document.getElementById('glFrom')?.value || '';
        const to_date = document.getElementById('glTo')?.value || '';
        const out = document.getElementById('glResult');
        if (!out) return;
        out.innerHTML = 'Loading...';
        if (kind === 'trial') {
            const res = await window.api.getTrialBalance({ from_date, to_date });
            if (!res.success) { out.innerHTML = `<div class="error">${h(res.error)}</div>`; return; }
            const d = res.data;
            out.innerHTML = `<h3>Trial Balance ${d.balanced ? '(Balanced)' : '(NOT BALANCED)'}</h3><div class="table-container"><table><thead><tr><th>Code</th><th>Account</th><th>Type</th><th class="text-right">Debit</th><th class="text-right">Credit</th></tr></thead><tbody>${d.rows.map(r => `<tr><td>${h(r.code)}</td><td>${h(r.name)}</td><td>${h(r.type)}</td><td class="text-right">${money(r.debit)}</td><td class="text-right">${money(r.credit)}</td></tr>`).join('')}</tbody><tfoot><tr><th colspan="3">Total</th><th class="text-right">${money(d.total_debit)}</th><th class="text-right">${money(d.total_credit)}</th></tr></tfoot></table></div>`;
        } else if (kind === 'bs') {
            const res = await window.api.getBalanceSheet({ as_of: to_date });
            if (!res.success) { out.innerHTML = `<div class="error">${h(res.error)}</div>`; return; }
            const d = res.data;
            const sec = (title, items, total) => `<h4>${title}</h4><table><tbody>${items.map(i => `<tr><td>${h(i.code)} ${h(i.name)}</td><td class="text-right">${money(i.amount)}</td></tr>`).join('')}<tr><th>Total ${title}</th><th class="text-right">${money(total)}</th></tr></tbody></table>`;
            out.innerHTML = `<h3>Balance Sheet as of ${h(d.as_of || '-')} ${d.balanced ? '(Balanced)' : '(Difference ' + money(d.difference) + ')'}</h3>${sec('Assets', d.assets.items, d.assets.total)}${sec('Liabilities', d.liabilities.items, d.liabilities.total)}<h4>Equity</h4><table><tbody>${d.equity.items.map(i => `<tr><td>${h(i.code)} ${h(i.name)}</td><td class="text-right">${money(i.amount)}</td></tr>`).join('')}<tr><td>Profit / (Loss) for period</td><td class="text-right">${money(d.net_profit)}</td></tr><tr><th>Total Equity</th><th class="text-right">${money(d.equity.total)}</th></tr></tbody></table>`;
        } else if (kind === 'cf') {
            const res = await window.api.getCashFlow({ from_date, to_date });
            if (!res.success) { out.innerHTML = `<div class="error">${h(res.error)}</div>`; return; }
            const d = res.data;
            const sec = (title, s) => `<tr><td>${title}</td><td class="text-right">${money(s.inflow)}</td><td class="text-right">${money(s.outflow)}</td><td class="text-right">${money(s.net)}</td></tr>`;
            out.innerHTML = `<h3>Cash Flow Statement</h3><table><thead><tr><th>Section</th><th class="text-right">Inflow</th><th class="text-right">Outflow</th><th class="text-right">Net</th></tr></thead><tbody>${sec('Operating', d.operating)}${sec('Investing', d.investing)}${sec('Financing', d.financing)}</tbody></table><p>Opening cash: <strong>${money(d.opening_cash)}</strong> | Net change: <strong>${money(d.net_change)}</strong> | Closing cash: <strong>${money(d.closing_cash)}</strong></p>`;
        } else {
            const res = await window.api.getJournal({ from_date, to_date });
            if (!res.success) { out.innerHTML = `<div class="error">${h(res.error)}</div>`; return; }
            const entries = res.data.entries || [];
            out.innerHTML = `<h3>Journal (${entries.length} entries)</h3>${entries.slice(0, 300).map(e => `<div style="margin-bottom:8px;font-size:12px"><strong>${h(e.date)} — ${h(e.description)}</strong><table><tbody>${e.lines.map(l => `<tr><td>${h(l.account_name)}</td><td class="text-right">${l.debit ? money(l.debit) + ' Dr' : ''}</td><td class="text-right">${l.credit ? money(l.credit) + ' Cr' : ''}</td></tr>`).join('')}</tbody></table></div>`).join('')}`;
        }
    };

    // ── TDS ──
    function drawTdsTab(body) {
        const sections = [['rent', 'Rent (10%)', 10], ['service', 'Service / Contract (1.5%)', 1.5], ['salary', 'Salary (slab)', 0], ['interest', 'Interest (15%)', 15], ['dividend', 'Dividend (5%)', 5], ['other', 'Other', 0]];
        body.innerHTML = `
            <div class="card" style="margin-bottom:16px">
                <div class="card-header"><h2>Record TDS</h2></div>
                <div style="padding:16px;display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px">
                    <div class="form-group"><label>Party</label><select class="form-control" id="tdsParty">${partyOptions()}</select></div>
                    <div class="form-group"><label>Date (BS)</label><input class="form-control" id="tdsDate" value="${typeof today === 'function' ? today() : ''}"></div>
                    <div class="form-group"><label>Section</label><select class="form-control" id="tdsSection">${sections.map(([c, l]) => `<option value="${c}">${l}</option>`).join('')}</select></div>
                    <div class="form-group"><label>Base Amount</label><input class="form-control" id="tdsBase" type="number" step="0.01" value="0"></div>
                    <div class="form-group"><label>Rate (%)</label><input class="form-control" id="tdsRate" type="number" step="0.01" value="10"></div>
                </div>
                <div style="padding:0 16px 16px"><button class="btn btn-primary" onclick="saveTdsUI()">Record TDS</button></div>
            </div>
            <div class="card"><div class="card-header"><h2>TDS Report</h2></div><div id="tdsList" style="padding:16px">Loading...</div></div>`;
        refreshTdsUI();
    }

    async function refreshTdsUI() {
        const box = document.getElementById('tdsList');
        if (!box) return;
        const res = await window.api.getTdsReport({});
        const d = unpack(res) || { entries: [], total_tds: 0, total_base: 0 };
        box.innerHTML = `<p>Total base: <strong>${money(d.total_base)}</strong> | Total TDS: <strong>${money(d.total_tds)}</strong></p>` + (d.entries.length ? `<div class="table-container"><table><thead><tr><th>Date</th><th>Party</th><th>Section</th><th class="text-right">Base</th><th class="text-right">Rate %</th><th class="text-right">TDS</th><th></th></tr></thead><tbody>${d.entries.map(t => `<tr><td>${h(t.date)}</td><td>${h(t.party_name)}</td><td>${h(t.section)}</td><td class="text-right">${money(t.base_amount)}</td><td class="text-right">${h(t.rate)}</td><td class="text-right">${money(t.tds_amount)}</td><td><button class="btn btn-danger btn-sm" onclick="deleteTdsUI(${t.id})">Delete</button></td></tr>`).join('')}</tbody></table></div>` : '<div style="color:var(--text-light)">No TDS entries yet.</div>');
    }

    window.saveTdsUI = async function () {
        const res = await window.api.recordTds({
            party_id: Number(document.getElementById('tdsParty')?.value || 0),
            date: document.getElementById('tdsDate')?.value,
            section: document.getElementById('tdsSection')?.value,
            base_amount: Number(document.getElementById('tdsBase')?.value || 0),
            rate: Number(document.getElementById('tdsRate')?.value || 0)
        });
        if (res && res.success) refreshTdsUI();
        else if (typeof showToast === 'function') showToast('Error: ' + (res && res.error || 'Could not record TDS'), 'error');
    };
    window.deleteTdsUI = async function (id) {
        const res = await window.api.deleteTds(id);
        if (res && res.success) refreshTdsUI();
    };

    // ── Fixed assets ──
    function drawAssetsTab(body) {
        body.innerHTML = `
            <div class="card" style="margin-bottom:16px">
                <div class="card-header"><h2>Add Fixed Asset</h2></div>
                <div style="padding:16px;display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px">
                    <div class="form-group"><label>Name</label><input class="form-control" id="faName"></div>
                    <div class="form-group"><label>Category</label><select class="form-control" id="faCategory">${['Land', 'Building', 'Plant & Machinery', 'Vehicle', 'Furniture', 'Computer & Equipment', 'Other'].map(c => `<option>${c}</option>`).join('')}</select></div>
                    <div class="form-group"><label>Purchase Date (BS)</label><input class="form-control" id="faDate" value="${typeof today === 'function' ? today() : ''}"></div>
                    <div class="form-group"><label>Cost</label><input class="form-control" id="faCost" type="number" step="0.01" value="0"></div>
                    <div class="form-group"><label>Salvage Value</label><input class="form-control" id="faSalvage" type="number" step="0.01" value="0"></div>
                    <div class="form-group"><label>Useful Life (years)</label><input class="form-control" id="faLife" type="number" step="0.5" value="5"></div>
                </div>
                <div style="padding:0 16px 16px"><button class="btn btn-primary" onclick="saveFixedAssetUI()">Save Asset</button></div>
            </div>
            <div class="card"><div class="card-header"><h2>Fixed Asset Register</h2><span id="faAsOf" style="font-size:12px;color:var(--text-light)"></span></div><div id="faList" style="padding:16px">Loading...</div></div>`;
        refreshAssetsUI();
    }

    async function refreshAssetsUI() {
        const box = document.getElementById('faList');
        if (!box) return;
        const res = await window.api.getFixedAssetReport({});
        const d = unpack(res) || { assets: [], total_cost: 0, total_accumulated_depreciation: 0, total_book_value: 0 };
        box.innerHTML = `<p>Cost: <strong>${money(d.total_cost)}</strong> | Accumulated depreciation: <strong>${money(d.total_accumulated_depreciation)}</strong> | Book value: <strong>${money(d.total_book_value)}</strong></p>` + (d.assets.length ? `<div class="table-container"><table><thead><tr><th>Code</th><th>Name</th><th>Category</th><th>Purchase</th><th class="text-right">Cost</th><th class="text-right">Accum. Dep.</th><th class="text-right">Book Value</th></tr></thead><tbody>${d.assets.map(a => `<tr><td>${h(a.asset_code)}</td><td>${h(a.name)}</td><td>${h(a.category)}</td><td>${h(a.purchase_date)}</td><td class="text-right">${money(a.cost)}</td><td class="text-right">${money(a.accumulated_depreciation)}</td><td class="text-right">${money(a.book_value)}</td></tr>`).join('')}</tbody></table></div>` : '<div style="color:var(--text-light)">No fixed assets yet.</div>');
    }

    window.saveFixedAssetUI = async function () {
        const res = await window.api.saveFixedAsset({
            name: document.getElementById('faName')?.value,
            category: document.getElementById('faCategory')?.value,
            purchase_date: document.getElementById('faDate')?.value,
            cost: Number(document.getElementById('faCost')?.value || 0),
            salvage_value: Number(document.getElementById('faSalvage')?.value || 0),
            useful_life_years: Number(document.getElementById('faLife')?.value || 5)
        });
        if (res && res.success) { document.getElementById('faName').value = ''; refreshAssetsUI(); }
        else if (typeof showToast === 'function') showToast('Error: ' + (res && res.error || 'Could not save asset'), 'error');
    };

    // ── Attachments ──
    function drawAttachmentsTab(body) {
        body.innerHTML = `
            <div class="card" style="margin-bottom:16px">
                <div class="card-header"><h2>Upload Attachment</h2></div>
                <div style="padding:16px;display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px">
                    <div class="form-group"><label>Entity Type</label><select class="form-control" id="attType"><option value="sales_invoice">Sales Invoice</option><option value="purchase">Purchase</option><option value="payment">Payment</option><option value="credit_note">Credit Note</option><option value="fixed_asset">Fixed Asset</option><option value="party">Party</option><option value="other">Other</option></select></div>
                    <div class="form-group"><label>Entity ID</label><input class="form-control" id="attEntityId" type="number" min="1"></div>
                    <div class="form-group"><label>File (max 10 MB)</label><input class="form-control" id="attFile" type="file"></div>
                    <div class="form-group"><label>Notes</label><input class="form-control" id="attNotes"></div>
                </div>
                <div style="padding:0 16px 16px"><button class="btn btn-primary" onclick="uploadAttachmentUI()">Upload</button></div>
            </div>
            <div class="card"><div class="card-header"><h2>Attachments</h2></div><div id="attList" style="padding:16px">Loading...</div></div>`;
        refreshAttachmentsUI();
    }

    async function refreshAttachmentsUI() {
        const box = document.getElementById('attList');
        if (!box) return;
        const res = await window.api.getAttachments({});
        const rows = unpack(res) || [];
        box.innerHTML = rows.length ? `<div class="table-container"><table><thead><tr><th>File</th><th>Type</th><th>Entity</th><th>Size</th><th>Uploaded</th><th></th></tr></thead><tbody>${rows.map(a => `<tr><td>${h(a.file_name)}</td><td>${h(a.entity_type)}</td><td>${h(a.entity_id)}</td><td>${h(a.size_bytes)} B</td><td>${h(a.created_at)}</td><td><button class="btn btn-secondary btn-sm" onclick="openAttachmentUI(${a.id})">Open</button> <button class="btn btn-danger btn-sm" onclick="deleteAttachmentUI(${a.id})">Delete</button></td></tr>`).join('')}</tbody></table></div>` : '<div style="color:var(--text-light)">No attachments yet.</div>';
    }

    window.uploadAttachmentUI = function () {
        const input = document.getElementById('attFile');
        const file = input && input.files && input.files[0];
        if (!file) { if (typeof showToast === 'function') showToast('Choose a file first', 'error'); return; }
        const reader = new FileReader();
        reader.onload = async () => {
            const res = await window.api.saveAttachment({
                entity_type: document.getElementById('attType')?.value,
                entity_id: Number(document.getElementById('attEntityId')?.value || 0) || null,
                file_name: file.name,
                mime_type: file.type || 'application/octet-stream',
                data_base64: String(reader.result || ''),
                notes: document.getElementById('attNotes')?.value || ''
            });
            if (res && res.success) { input.value = ''; refreshAttachmentsUI(); }
            else if (typeof showToast === 'function') showToast('Error: ' + (res && res.error || 'Upload failed'), 'error');
        };
        reader.readAsDataURL(file);
    };
    window.openAttachmentUI = async function (id) {
        const res = await window.api.readAttachment(id);
        if (!res || !res.success) { if (typeof showToast === 'function') showToast('File not available', 'error'); return; }
        const meta = res.data;
        const bytes = Uint8Array.from(atob(meta.data_base64 || ''), c => c.charCodeAt(0));
        const blob = new Blob([bytes], { type: meta.mime_type || 'application/octet-stream' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url; a.download = meta.file_name || 'attachment'; a.click();
        setTimeout(() => URL.revokeObjectURL(url), 2000);
    };
    window.deleteAttachmentUI = async function (id) {
        if (!window.confirm('Delete this attachment?')) return;
        const res = await window.api.deleteAttachment(id);
        if (res && res.success) refreshAttachmentsUI();
    };

    // ── CBMS ──
    function drawCbmsTab(body) {
        body.innerHTML = `
            <div class="card" style="margin-bottom:16px">
                <div class="card-header"><h2>CBMS Export / Queue</h2><span style="font-size:12px;color:var(--text-light)">Offline export works without credentials. Submission only happens after the endpoint is configured.</span></div>
                <div style="padding:16px;display:flex;gap:10px;flex-wrap:wrap;align-items:flex-end">
                    <div class="form-group" style="margin:0"><label>Sale ID to Queue</label><input class="form-control" id="cbmsSaleId" type="number" min="1" style="width:160px"></div>
                    <button class="btn btn-primary" onclick="queueCbmsUI()">Queue Invoice</button>
                    <div class="form-group" style="margin:0"><label>From (BS)</label><input class="form-control" id="cbmsFrom" placeholder="2083-04-01"></div>
                    <div class="form-group" style="margin:0"><label>To (BS)</label><input class="form-control" id="cbmsTo" placeholder="2083-12-32"></div>
                    <button class="btn btn-secondary" onclick="exportCbmsUI()">Export Batch</button>
                </div>
                <div id="cbmsResult" style="padding:16px"></div>
            </div>
            <div class="card"><div class="card-header"><h2>Submission Queue</h2></div><div id="cbmsList" style="padding:16px">Loading...</div></div>`;
        refreshCbmsUI();
    }

    async function refreshCbmsUI() {
        const box = document.getElementById('cbmsList');
        if (!box) return;
        const res = await window.api.getCbmsSubmissions({});
        const rows = unpack(res) || [];
        box.innerHTML = rows.length ? `<div class="table-container"><table><thead><tr><th>Invoice</th><th>FY</th><th>Status</th><th>Updated</th><th></th></tr></thead><tbody>${rows.map(r => `<tr><td>${h(r.invoice_no)}</td><td>${h(r.fy)}</td><td>${h(r.status)}</td><td>${h(r.updated_at)}</td><td><button class="btn btn-secondary btn-sm" onclick="submitCbmsUI(${r.invoice_id})">Submit</button></td></tr>`).join('')}</tbody></table></div>` : '<div style="color:var(--text-light)">No queued invoices yet.</div>';
    }

    window.queueCbmsUI = async function () {
        const id = Number(document.getElementById('cbmsSaleId')?.value || 0);
        const res = await window.api.queueCbmsInvoice(id);
        if (res && res.success) { refreshCbmsUI(); }
        else if (typeof showToast === 'function') showToast('Error: ' + (res && res.error || 'Could not queue'), 'error');
    };
    window.submitCbmsUI = async function (id) {
        try {
            const res = await window.api.submitCbmsInvoice(id);
            if (res && res.success) {
                const d = res.data || {};
                if (typeof showToast === 'function') showToast(d.message || d.status || 'CBMS request finished');
                refreshCbmsUI();
            } else if (typeof showToast === 'function') {
                showToast('Error: ' + (res && res.error || 'Submission failed'), 'error');
            }
        } catch (e) {
            if (typeof showToast === 'function') showToast('Error: ' + ((e && e.message) || 'Submission failed'), 'error');
        }
    };
    window.exportCbmsUI = async function () {
        const out = document.getElementById('cbmsResult');
        if (!out) return;
        const res = await window.api.exportCbmsBatch({ from_date: document.getElementById('cbmsFrom')?.value || '', to_date: document.getElementById('cbmsTo')?.value || '' });
        if (!res || !res.success) { out.innerHTML = `<div class="error">${h(res && res.error || 'Export failed')}</div>`; return; }
        const batch = res.data || [];
        out.innerHTML = `<p><strong>${batch.length}</strong> invoice(s) in the export batch.</p>` + (batch.length ? `<textarea class="form-control" rows="10" readonly>${h(JSON.stringify(batch, null, 2))}</textarea>` : '');
    };

    window.saveStatutorySettingsUI = async function () {
        const res = await window.api.saveStatutorySettings({
            vat_registered: document.getElementById('stVatRegistered')?.value,
            vat_number: document.getElementById('stVatNumber')?.value,
            seller_pan: document.getElementById('stSellerPan')?.value,
            default_vat_rate: document.getElementById('stDefaultRate')?.value,
            invoice_footer: document.getElementById('stFooter')?.value,
            cbms_enabled: document.getElementById('stCbmsEnabled')?.value,
            cbms_url: document.getElementById('stCbmsUrl')?.value,
            cbms_api_key: document.getElementById('stCbmsKey')?.value
        });
        if (res && res.success) {
            S.settings = res.data;
            if (typeof showToast === 'function') showToast('Statutory settings saved');
        } else if (typeof showToast === 'function') showToast('Error: ' + (res && res.error || 'Could not save'), 'error');
    };

    window.renderStatutoryCompliance = renderStatutoryCompliance;
    window.statutoryTab = statutoryTab;
})();
