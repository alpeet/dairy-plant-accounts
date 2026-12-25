/**
 * Billing & Voucher Control
 * Shows the controlled number sequence register, missing/duplicate alerts,
 * cancelled documents and today's billing summary.
 */
async function renderBillingControl() {
    const container = document.getElementById('page-billing-control');
    if (!container) return;
    container.innerHTML = '<div class="loading" style="text-align:center;padding:40px">Loading billing control...</div>';
    const top = document.getElementById('topActions');
    if (top) top.innerHTML = '<button class="btn btn-info" onclick="printSequenceRegister()">🖨 Print Register</button>';

    const result = await window.api.getBillingDashboard({ date: typeof today === 'function' ? today() : '' });
    if (!result.success) {
        container.innerHTML = `<div class="error">Failed to load billing control: ${escapeHtml(result.error || '')}</div>`;
        return;
    }
    const d = result.data;
    const reg = d.register || { rows: [], alerts: [] };
    window._lastSequenceRegister = reg;

    const alertsHtml = (d.alerts || []).length
        ? d.alerts.map(a => `<li style="margin:4px 0;color:${a.severity === 'critical' ? 'var(--danger)' : '#b45309'}">${escapeHtml(a.message)}</li>`).join('')
        : '<li style="color:var(--accent)">No missing or duplicate numbers detected.</li>';

    container.innerHTML = `
        <div class="card" style="margin-bottom:16px">
            <div class="card-header"><h2>Billing Control Dashboard</h2></div>
            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px;padding:16px">
                <div><div style="font-size:12px;color:var(--text-light)">Today's Sales Invoices</div><div style="font-size:22px;font-weight:700">${d.today_invoices}</div></div>
                <div><div style="font-size:12px;color:var(--text-light)">Today's Cash Receipts</div><div style="font-size:22px;font-weight:700">${d.today_receipts}</div></div>
                <div><div style="font-size:12px;color:var(--text-light)">Last Invoice No</div><div style="font-size:16px;font-weight:700">${escapeHtml(d.last_invoice_no || '-')}</div></div>
                <div><div style="font-size:12px;color:var(--text-light)">Last Receipt No</div><div style="font-size:16px;font-weight:700">${escapeHtml(d.last_receipt_no || '-')}</div></div>
                <div><div style="font-size:12px;color:var(--text-light)">Cancelled Invoices</div><div style="font-size:22px;font-weight:700">${d.cancelled_invoices}</div></div>
                <div><div style="font-size:12px;color:var(--text-light)">Cancelled Receipts</div><div style="font-size:22px;font-weight:700">${d.cancelled_receipts}</div></div>
            </div>
        </div>

        <div class="card" style="margin-bottom:16px">
            <div class="card-header"><h2>Sequence Alerts</h2></div>
            <ul style="margin:0;padding:14px 28px;font-size:13px">${alertsHtml}</ul>
        </div>

        <div class="card">
            <div class="card-header"><h2>Number Sequence Register</h2><span style="font-size:12px;color:var(--text-light)">Missing numbers are reported only — never filled in.</span></div>
            <div class="table-container">
                <table>
                    <thead>
                        <tr>
                            <th>Fiscal Year</th><th>Document Type</th><th>Outlet</th>
                            <th>First Number</th><th>Last Number</th><th class="text-right">Allocated</th>
                            <th class="text-right">Issued</th><th class="text-right">Cancelled</th>
                            <th class="text-right">Missing</th><th class="text-right">Duplicate</th>
                            <th class="text-right">Unnumbered</th><th>Next Available</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${reg.rows.length === 0
                            ? '<tr><td colspan="12" style="text-align:center;padding:24px;color:var(--text-light)">No documents yet</td></tr>'
                            : reg.rows.map(r => `
                                <tr>
                                    <td>${escapeHtml(r.fy_label || r.fy)}</td>
                                    <td>${escapeHtml(r.document)}</td>
                                    <td>${escapeHtml(r.outlet)}</td>
                                    <td>${escapeHtml(r.first_number || '-')}</td>
                                    <td>${escapeHtml(r.last_number || '-')}</td>
                                    <td class="text-right">${r.allocated}</td>
                                    <td class="text-right">${r.issued}</td>
                                    <td class="text-right">${r.cancelled}</td>
                                    <td class="text-right" style="color:${r.missing_count ? 'var(--danger)' : 'inherit'}">${r.missing_count}</td>
                                    <td class="text-right" style="color:${r.duplicate_count ? 'var(--danger)' : 'inherit'}">${r.duplicate_count}</td>
                                    <td class="text-right">${r.unnumbered_count}</td>
                                    <td>${escapeHtml(r.next_available || '-')}</td>
                                </tr>`).join('')}
                    </tbody>
                </table>
            </div>
        </div>
    `;
}

function printSequenceRegister() {
    const reg = window._lastSequenceRegister;
    if (!reg) return;
    const html = `
        <div class="header"><h1>Number Sequence Register</h1><p>Generated ${new Date().toLocaleString()}</p></div>
        <table>
            <thead><tr><th>FY</th><th>Document</th><th>First</th><th>Last</th><th>Issued</th><th>Cancelled</th><th>Missing</th><th>Duplicate</th><th>Next</th></tr></thead>
            <tbody>${reg.rows.map(r => `<tr><td>${escapeHtml(r.fy_label || r.fy)}</td><td>${escapeHtml(r.document)}</td><td>${escapeHtml(r.first_number || '-')}</td><td>${escapeHtml(r.last_number || '-')}</td><td>${r.issued}</td><td>${r.cancelled}</td><td>${r.missing_count}</td><td>${r.duplicate_count}</td><td>${escapeHtml(r.next_available || '-')}</td></tr>`).join('')}</tbody>
        </table>`;
    if (typeof printHTML === 'function') printHTML(html);
}

window.renderBillingControl = renderBillingControl;
window.printSequenceRegister = printSequenceRegister;
