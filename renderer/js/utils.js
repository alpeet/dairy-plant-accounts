/**
 * Utility functions for Prarambha Account & Stock Management
 */

// ============================================================
// Toast Notifications
// ============================================================
function showToast(message, type = 'success', duration = 4000) {
    const container = document.getElementById('toastContainer');
    const toast = document.createElement('div');
    const icons = { success: '✅', error: '❌', warning: '⚠️', info: 'ℹ️' };
    toast.className = `toast toast-${type}`;
    toast.innerHTML = `
        <span class="toast-icon">${icons[type] || 'ℹ️'}</span>
        <span class="toast-msg"></span>
        <button class="toast-close" onclick="this.parentElement.remove()">&times;</button>
    `;
    // SECURITY: toast text is always plain text (server errors can echo names,
    // invoice numbers and other user-controlled fields).
    toast.querySelector('.toast-msg').textContent = String(message == null ? '' : message);
    container.appendChild(toast);
    setTimeout(() => {
        if (toast.parentElement) {
            toast.style.opacity = '0';
            toast.style.transform = 'translateX(100px)';
            toast.style.transition = 'all 0.3s ease';
            setTimeout(() => toast.remove(), 300);
        }
    }, duration);
}

// ============================================================
// Currency Formatting
// ============================================================
function formatCurrency(amount) {
    const num = parseFloat(amount) || 0;
    try {
        return 'रु ' + num.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    } catch (e) {
        return 'रु ' + num.toFixed(2);
    }
}

function formatNumber(num) {
    const n = parseFloat(num || 0);
    try {
        return n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    } catch (e) {
        return n.toFixed(2);
    }
}

// ============================================================
// Safe Date Parsing (cross-browser)
// Firefox treats YYYY-MM-DD as UTC, Chrome as local time.
// This function ensures consistent parsing across browsers.
// ============================================================
function parseDateSafe(dateStr) {
    if (!dateStr) return null;
    // If it's a YYYY-MM-DD format, parse parts manually to avoid timezone issues
    const parts = dateStr.split('-');
    if (parts.length === 3) {
        const year = parseInt(parts[0], 10);
        const month = parseInt(parts[1], 10) - 1; // 0-indexed
        const day = parseInt(parts[2], 10);
        if (!isNaN(year) && !isNaN(month) && !isNaN(day)) {
            return new Date(year, month, day);
        }
    }
    // Fallback for other formats
    const d = new Date(dateStr);
    return isNaN(d.getTime()) ? null : d;
}

// ============================================================
// Date Helpers
// ============================================================
function today() {
    // Use BS (Bikram Sambat) date — the app works in Nepali calendar
    if (typeof getTodayBS === 'function') {
        return getTodayBS();
    }
    // Fallback to AD if BS date system not loaded
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
}

function formatDate(dateStr) {
    if (!dateStr) return '';
    // Format as BS date using Nepali calendar (e.g., "2083 असार 16")
    if (typeof formatDateNP === 'function') {
        const np = formatDateNP(dateStr);
        if (np) return np;
    }
    // Fallback: normalize delimiter and interpret as BS date
    const normalized = String(dateStr).replace(/\//g, '-');
    const match = normalized.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    if (match) {
        const year = match[1];
        const month = parseInt(match[2], 10);
        const day = parseInt(match[3], 10);
        const bsMonths = ['Baisakh', 'Jestha', 'Ashadh', 'Shrawan', 'Bhadra', 'Ashwin', 'Kartik', 'Mangsir', 'Poush', 'Magh', 'Falgun', 'Chaitra'];
        const monthName = bsMonths[month - 1] || '';
        return `${year} ${monthName} ${day}`;
    }
    // Last resort: return as-is
    return dateStr;
}

function getMonthName(dateStr) {
    // dateStr is YYYY-MM from DB, append '-01' then parse
    const normalized = String(dateStr).replace(/\//g, '-');
    const fullDate = normalized + '-01';
    const match = fullDate.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    if (match) {
        const month = parseInt(match[2], 10);
        const bsMonths = ['Baisakh', 'Jestha', 'Ashadh', 'Shrawan', 'Bhadra', 'Ashwin', 'Kartik', 'Mangsir', 'Poush', 'Magh', 'Falgun', 'Chaitra'];
        const monthName = bsMonths[month - 1] || '';
        const year = match[1].slice(-2);
        return `${monthName} '${year}`;
    }
    return dateStr;
}

// ============================================================
// Modal Helpers
// ============================================================
function showModal(html) {
    document.getElementById('modalContent').innerHTML = html;
    document.getElementById('modalOverlay').classList.add('show');
    // Prevent body scrolling when modal is open
    document.body.style.overflow = 'hidden';
}

function closeModal() {
    document.getElementById('modalOverlay').classList.remove('show');
    document.body.style.overflow = '';
}

// Close modal on overlay click
document.addEventListener('DOMContentLoaded', () => {
    const overlay = document.getElementById('modalOverlay');
    if (overlay) {
        overlay.addEventListener('click', (e) => {
            if (e.target === overlay) closeModal();
        });
    }
});

// ============================================================
// Confirm Dialog
// ============================================================
function confirmAction(message, detail = '', okLabel = 'Yes, Delete', cancelLabel = 'Cancel') {
    return new Promise((resolve) => {
        showModal(`
            <div class="confirm-dialog">
                <div class="modal-header">
                    <h2>Confirm</h2>
                    <button class="close-btn" onclick="closeModal()">&times;</button>
                </div>
                <div class="modal-body">
                    <div class="confirm-msg">${escapeHtml(message)}</div>
                    ${detail ? `<div class="confirm-detail">${escapeHtml(detail)}</div>` : ''}
                </div>
                <div class="modal-footer">
                    <button class="btn btn-secondary" onclick="closeModal(); resolvePromise(false)">${escapeHtml(cancelLabel)}</button>
                    <button class="btn btn-danger" onclick="closeModal(); resolvePromise(true)">${escapeHtml(okLabel)}</button>
                </div>
            </div>
        `);
        window._confirmResolve = resolve;
    });
}

function resolvePromise(value) {
    if (window._confirmResolve) {
        window._confirmResolve(value);
        window._confirmResolve = null;
    }
}

// ============================================================
// Escape HTML for safe insertion into HTML attributes and content
// ============================================================
function escapeHtml(str) {
    if (!str) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

// ============================================================
// Form Helpers
// ============================================================
function getFormData(formId) {
    const form = document.getElementById(formId);
    if (!form) return {};
    const data = {};
    const elements = form.querySelectorAll('[name]');
    elements.forEach(el => {
        data[el.name] = el.value;
    });
    return data;
}

function setFormData(formId, data) {
    const form = document.getElementById(formId);
    if (!form) return;
    Object.keys(data).forEach(key => {
        const el = form.querySelector(`[name="${key}"]`);
        if (el) el.value = data[key] || '';
    });
}

// ============================================================
// Status Badge HTML
// ============================================================
function statusBadge(status) {
    const map = {
        'paid': '<span class="badge badge-paid">Paid</span>',
        'unpaid': '<span class="badge badge-unpaid">Unpaid</span>',
        'partial': '<span class="badge badge-partial">Partial</span>',
        'cash': '<span class="badge badge-info">Cash</span>',
        'credit': '<span class="badge badge-warning">Credit</span>',
        'bank': '<span class="badge badge-info">Bank</span>',
        'upi': '<span class="badge badge-info">UPI</span>'
    };
    return map[status] || escapeHtml(status);
}

// ============================================================
// Shared Print CSS - single source of truth for all print/PDF output
// ============================================================
const PRINT_CSS = `
    @page { margin: 15mm 12mm 20mm 12mm; size: A4; @bottom-right { content: "Page " counter(page); font-family: 'Noto Sans Devanagari', 'Segoe UI', 'Helvetica Neue', Arial, sans-serif; font-size: 7.5pt; color: #888; } }
    * { margin: 0; padding: 0; box-sizing: border-box; }
    /* Devanagari first so a Nepali report prints with real glyphs instead of
       whatever the system substitutes; Latin still resolves to Segoe/Helvetica. */
    body { font-family: 'Noto Sans Devanagari', 'Kalimati', 'Mukta', 'Nirmala UI', 'Mangal', 'Segoe UI', 'Helvetica Neue', Arial, sans-serif; font-size: 10pt; color: #222; line-height: 1.55; margin: 0; padding: 0; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .header { text-align: center; margin-bottom: 18px; border-bottom: 3px double #1a5276; padding-bottom: 12px; }
    .header h1 { font-size: 22pt; margin: 0; color: #1a5276; font-weight: 700; letter-spacing: 0.5px; }
    .header h2 { font-size: 13pt; margin: 6px 0 2px; color: #333; font-weight: 600; }
    .header p { font-size: 8.5pt; color: #666; margin: 2px 0; }
    .header .business-detail { font-size: 8pt; color: #888; margin-top: 4px; }
    .stats-bar { display: flex; gap: 16px; margin: 10px 0 14px; padding: 8px 12px; background: #f0f4f8; border: 1px solid #d0d8e0; border-radius: 4px; font-size: 9pt; }
    .stats-bar .stat-item { flex: 1; text-align: center; }
    .stats-bar .stat-item .stat-label { font-size: 7.5pt; text-transform: uppercase; color: #666; letter-spacing: 0.3px; }
    .stats-bar .stat-item .stat-value { font-size: 10pt; font-weight: 700; color: #1a5276; font-family: 'Consolas','Courier New',monospace; margin-top: 2px; }
    table { width: 100%; border-collapse: collapse; margin: 10px 0; page-break-inside: auto; font-size: 9pt; }
    thead { display: table-header-group; }
    tr { page-break-inside: avoid; page-break-after: auto; }
    th, td { padding: 5px 8px; text-align: left; border: 1px solid #bbb; vertical-align: middle; }
    th { background: #1a5276 !important; color: white !important; font-weight: 600; text-transform: uppercase; letter-spacing: 0.4px; font-size: 7.5pt; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    td { font-size: 8.5pt; }
    tbody tr:nth-child(even) { background: #f5f7fa; }
    tfoot td { background: #e8edf2 !important; font-weight: 600; border-top: 2px solid #bbb; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .text-right { text-align: right; font-family: 'Consolas','Courier New',monospace; }
    .text-center { text-align: center; }
    .summary { margin: 14px 0; padding: 10px 14px; background: #f5f5f5; border: 1px solid #ccc; border-radius: 3px; font-size: 9pt; }
    .summary-row { display: flex; justify-content: space-between; padding: 3px 0; font-size: 9pt; }
    .summary-row.total { font-weight: 700; font-size: 10pt; border-top: 2px solid #999; padding-top: 6px; margin-top: 4px; }
    .detail-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px 20px; margin: 10px 0; padding: 10px 12px; background: #fafafa; border: 1px solid #ddd; border-radius: 3px; }
    .detail-grid .detail-item { display: flex; gap: 6px; font-size: 9pt; }
    .detail-grid .detail-item .detail-label { color: #666; min-width: 90px; }
    .detail-grid .detail-item .detail-value { font-weight: 600; color: #333; }
    .value-cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 10px; margin: 10px 0; }
    .value-card { padding: 10px 12px; background: #f5f7fa; border: 1px solid #d0d8e0; border-radius: 3px; text-align: center; }
    .value-card .value-label { font-size: 7.5pt; text-transform: uppercase; color: #666; letter-spacing: 0.3px; }
    .value-card .value-number { font-size: 14pt; font-weight: 700; color: #1a5276; font-family: 'Consolas','Courier New',monospace; margin-top: 4px; }
    .value-card .value-sub { font-size: 7.5pt; color: #888; margin-top: 2px; }
    .status-paid { color: #155724; font-weight: 600; }
    .status-unpaid { color: #721c24; font-weight: 700; }
    .status-partial { color: #856404; font-weight: 600; }
    .footer { margin-top: 40px; padding-top: 10px; display: flex; justify-content: space-between; font-size: 7.5pt; color: #888; border-top: 1px solid #ccc; }
    .footer .signature { border-top: 1px solid #222; padding-top: 4px; min-width: 160px; text-align: center; font-size: 8.5pt; color: #333; }
    .notes-section { margin-top: 12px; padding: 8px 10px; border-left: 3px solid #1a5276; font-size: 8.5pt; color: #555; background: #fafafa; }
    .section-title { font-size: 11pt; font-weight: 700; color: #1a5276; margin: 18px 0 6px; padding-bottom: 4px; border-bottom: 1px solid #ccc; }
    .section-title:first-of-type { margin-top: 0; }
    .page-break { page-break-before: always; }
    .no-break { page-break-inside: avoid; }
    table.compact th, table.compact td { padding: 3px 6px; font-size: 7.5pt; }
`;

// Make it accessible via window for other modules (e.g. api.js printToPDF)
window.PRINT_CSS = PRINT_CSS;

/**
 * Move <tfoot> totals rows into the end of the preceding <tbody>.
 * Browsers repeat <tfoot> on EVERY printed page, which makes the total
 * look like a per-page running sum. Moving the row into <tbody> makes it
 * print exactly once — on the final page, after the last transaction.
 * Applied centrally to all print/PDF output (statements, reports, invoices).
 */
function moveTotalsIntoBody(html) {
    if (!html || typeof html !== 'string') return html;
    return html.replace(/<tbody>([\s\S]*?)<\/tbody>\s*<tfoot>([\s\S]*?)<\/tfoot>/gi,
        (m, body, foot) => '<tbody>' + body + foot.replace(/<tr/gi, '<tr class="total-row"') + '</tbody>');
}
window.moveTotalsIntoBody = moveTotalsIntoBody;

// ============================================================
// Print helper - opens print dialog for a given HTML template
// ============================================================
function getPaperSize() {
    try {
        if (typeof _settingsCache !== 'undefined' && _settingsCache && _settingsCache.paper_size) {
            return _settingsCache.paper_size;
        }
    } catch(e) {}
    return 'A4';
}

async function printHTML(html, opts = {}) {
    let paperSize = getPaperSize();
    // Try to get fresh settings if cache is empty
    if (paperSize === 'A4' && typeof getSettingsCached === 'function') {
        try {
            const settings = await getSettingsCached();
            if (settings && settings.paper_size) paperSize = settings.paper_size;
        } catch(e) {}
    }

    html = moveTotalsIntoBody(html);
    const printDoc = '<html><head><title>Print</title>'
        + '<style>' + PRINT_CSS + `@page { size: ${paperSize}${opts.orientation ? ' ' + opts.orientation : ''}; }` + '</style>'
        + '</head><body>' + html + '</body></html>';

    // Open a small popup window (allowed by the Electron shell). Printing a
    // hidden iframe can produce a blank page on Windows, so the popup is the
    // primary path and the iframe is only a fallback when the popup is blocked.
    let win = null;
    try { win = window.open('', '_blank', 'width=900,height=700'); } catch (e) { win = null; }
    if (win && win.document) {
        try {
            win.document.open();
            win.document.write(printDoc);
            win.document.close();
            win.onafterprint = () => { try { win.close(); } catch (e) { /* already closed */ } };
            setTimeout(() => {
                try {
                    win.focus();
                    win.print();
                } catch (e) {
                    showToast('Print failed. Please try again.', 'error');
                }
            }, 600);
            return;
        } catch (e) { /* fall through to iframe */ }
    }

    // Fallback: off-screen iframe (not visibility:hidden) so the print engine
    // still lays out the page.
    let iframe = document.getElementById('print-iframe');
    if (!iframe) {
        iframe = document.createElement('iframe');
        iframe.id = 'print-iframe';
        iframe.style.cssText = 'position:fixed;top:0;left:-10000px;width:800px;height:600px;border:none;';
        document.body.appendChild(iframe);
    }
    const doc = iframe.contentDocument || iframe.contentWindow.document;
    doc.open();
    doc.write(printDoc);
    doc.close();
    // Wait for content to render, then trigger print
    setTimeout(() => {
        try {
            iframe.contentWindow.focus();
            iframe.contentWindow.print();
        } catch(e) {
            showToast('Print failed. Please try again.', 'error');
        }
    }, 600);
}

// ============================================================
// Generate Bill Number
// ============================================================
// Invoice numbers are NOT generated here any more: the server allocates the
// next number of the fiscal year from invoice_sequences, so an invoice can
// never be duplicated or skipped by a browser refresh or a second tab.
function generateBillNo() {
    const prefix = 'BILL';
    const date = new Date();
    const y = date.getFullYear().toString().slice(-2);
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    const rand = String(Math.floor(Math.random() * 1000)).padStart(3, '0');
    return `${prefix}-${y}${m}${d}-${rand}`;
}

// ============================================================
// Local date string (YYYY-MM-DD) from a Date object, avoids toISOString UTC issues
// ============================================================
function toLocalDateString(date) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

// ============================================================
// BS Date helper: subtract N days from a BS date string
// ============================================================
function bsSubtractDays(dateStr, days) {
    if (!dateStr) return '';
    let match = dateStr.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    if (!match) {
        // Try with the normalized date string
        const norm = String(dateStr).replace(/\//g, '-');
        match = norm.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
        if (!match) return dateStr;
    }
    
    let y = parseInt(match[1], 10);
    let m = parseInt(match[2], 10);
    let d = parseInt(match[3], 10);
    
    for (let i = 0; i < days; i++) {
        d--;
        if (d < 1) {
            m--;
            if (m < 1) {
                m = 12;
                y--;
            }
            const maxDays = (typeof getBSDaysInMonth === 'function') ? getBSDaysInMonth(y, m) : 30;
            d = maxDays;
        }
    }
    
    return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

// ============================================================
// Date presets for reports (BS-aware)
// ============================================================
function getDatePreset(preset) {
    // Get today's BS date
    const todayStr = (typeof getTodayBS === 'function')
        ? getTodayBS()
        : toLocalDateString(new Date());
    
    const match = todayStr.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    const y = match ? parseInt(match[1], 10) : new Date().getFullYear();
    const m = match ? parseInt(match[2], 10) : (new Date().getMonth() + 1);
    const d = match ? parseInt(match[3], 10) : new Date().getDate();

    switch (preset) {
        case 'today':
            return { from: todayStr, to: todayStr };
        case 'yesterday': {
            const from = bsSubtractDays(todayStr, 1);
            return { from, to: from };
        }
        case 'last_7': {
            // Inclusive of today: today − 6 … today = 7 days.
            return { from: bsSubtractDays(todayStr, 6), to: todayStr };
        }
        case 'last_90': {
            // Inclusive of today: today − 89 … today = 90 days.
            return { from: bsSubtractDays(todayStr, 89), to: todayStr };
        }
        case 'all': {
            // Open range — every backend query treats an empty bound as "no filter".
            return { from: '', to: '' };
        }
        case 'this_week': {
            // Go back up to 6 days to find start of BS week (approximate)
            const from = bsSubtractDays(todayStr, 6);
            return { from, to: todayStr };
        }
        case 'this_month': {
            const from = `${y}-${String(m).padStart(2, '0')}-01`;
            return { from, to: todayStr };
        }
        case 'last_month': {
            let prevM = m - 1;
            let prevY = y;
            if (prevM < 1) { prevM = 12; prevY = y - 1; }
            const maxDays = (typeof getBSDaysInMonth === 'function') ? getBSDaysInMonth(prevY, prevM) : 30;
            const from = `${prevY}-${String(prevM).padStart(2, '0')}-01`;
            const to = `${prevY}-${String(prevM).padStart(2, '0')}-${String(maxDays).padStart(2, '0')}`;
            return { from, to };
        }
        case 'this_year': {
            // BS year starts from Baisakh (month 1)
            const from = `${y}-01-01`;
            return { from, to: todayStr };
        }
        case 'last_30': {
            const from = bsSubtractDays(todayStr, 30);
            return { from, to: todayStr };
        }
        default:
            return { from: '', to: todayStr };
    }
}

// ============================================================
// Shared date-preset button bar (single source, requirement: one date layer)
// ============================================================
const DATE_PRESET_LABELS = {
    today: 'Today',
    yesterday: 'Yesterday',
    last_7: 'Last 7',
    last_30: 'Last 30',
    last_90: 'Last 90',
    this_week: 'This Week',
    this_month: 'This Month',
    last_month: 'Prev Month',
    this_year: 'This Year',
    all: 'All'
};

/**
 * Render a preset button bar wired to two date inputs and a refresh handler.
 * Every screen uses this so the preset set stays identical everywhere.
 *
 * @param {string} fromId  id of the From input
 * @param {string} toId    id of the To input
 * @param {string} refreshFnName global function name to call after setting dates
 * @param {string[]} presets which presets to show (defaults to the full set)
 */
function datePresetBar(fromId, toId, refreshFnName, presets) {
    const list = presets || Object.keys(DATE_PRESET_LABELS);
    return list.map(p =>
        `<button type="button" class="btn btn-secondary btn-sm" data-preset="${p}" ` +
        `onclick="applyDatePreset('${p}', '${fromId}', '${toId}', '${refreshFnName}')">${DATE_PRESET_LABELS[p] || p}</button>`
    ).join('');
}

/**
 * Apply a preset to the named inputs and trigger the refresh handler.
 * Used by every screen's preset bar — no per-screen date logic.
 */
function applyDatePreset(preset, fromId, toId, refreshFnName) {
    const p = getDatePreset(preset);
    const f = document.getElementById(fromId);
    const t = document.getElementById(toId);
    if (f) f.value = p.from;
    if (t) t.value = p.to;
    if (refreshFnName && typeof window[refreshFnName] === 'function') window[refreshFnName]();
}

// ============================================================
// Page filter store (audit req 41 — THE central date-filter fix)
// ============================================================
// Screens used to call getDatePreset('this_month') on EVERY render, so a
// refresh that re-rendered the page silently threw away the user's From/To
// range and re-queried the current month (the "Ashoj 1 → Ashoj 19" bug).
// Every screen now keeps ONE stored filter per page id: renders read it,
// refresh handlers write it. No screen computes dates on its own.
const _pageFilters = {};

/**
 * Get (initialising on first use) the stored filter for a page.
 * The returned object is live — mutate via pageFilterSet.
 */
function pageFilterInit(pageId, defaults = {}) {
    if (!_pageFilters[pageId]) {
        const { preset, ...rest } = defaults;
        const p = getDatePreset(preset || 'this_month');
        _pageFilters[pageId] = { from: p.from, to: p.to, search: '', status: '', ...rest };
    }
    return _pageFilters[pageId];
}

/** Merge a patch into the stored filter and return it. */
function pageFilterSet(pageId, patch, defaults = {}) {
    const cur = pageFilterInit(pageId, defaults);
    Object.assign(cur, patch);
    return cur;
}

/** Reset a stored filter (back to the default preset) — used by Clear buttons. */
function pageFilterReset(pageId, defaults = {}) {
    delete _pageFilters[pageId];
    return pageFilterInit(pageId, defaults);
}

// Test hook (sandboxed unit tests) — never used by the app UI.
if (typeof window !== 'undefined') window._pageFilters = _pageFilters;

/**
 * Normalise a From/To pair coming from a filter bar before it is queried.
 *
 * Every stored date in this app is a Bikram Sambat string, but a filter input
 * can hand us three different things:
 *   - a BS date (2083-05-01)                → used as-is
 *   - an empty value                        → no bound ("all")
 *   - a Gregorian date (2026-08-17)         → converted to BS
 *
 * The last case is what made a Bhadra selection show the running month: a
 * native date widget yields an AD year, "2026-…" never matches a "2083-…" row,
 * and the screen fell back to whatever it had before. Silently querying that
 * impossible range is worse than saying so, so an unusable value is reported
 * instead of being dropped.
 *
 * Returns { from, to } (normalised, lower bound first) or { error }.
 */
function normalizeFilterRange(from, to) {
    const todayBS = (typeof getTodayBS === 'function') ? getTodayBS() : '';
    const todayYear = parseInt(String(todayBS).slice(0, 4), 10) || 0;

    // Both calendars write YYYY-MM-DD and their year ranges overlap, so a year
    // alone cannot say which one a value came from. A BS date on this book sits
    // within a year of today's BS year; an AD date handed over by a native
    // widget is ~57 years off and converts back to a date in that window.
    const asBS = (raw) => {
        const v = String(raw == null ? '' : raw).trim();
        if (!v) return '';
        const m = v.match(/^(\d{4})[\/-](\d{1,2})[\/-](\d{1,2})$/);
        if (!m) return null;
        const y = parseInt(m[1], 10);
        let mo = parseInt(m[2], 10);
        let d = parseInt(m[3], 10);
        if (mo < 1 || mo > 12 || d < 1) return null;

        const asGregorian = () => {
            if (typeof adToBS !== 'function') return null;
            const bs = adToBS(`${y}-${pad2(mo)}-${pad2(d)}`);
            if (!bs) return null;
            const bsYear = parseInt(String(bs).slice(0, 4), 10);
            return (todayYear && Math.abs(bsYear - todayYear) > 1) ? null : bs;
        };

        // Month end may be written as "-32" (the workbook's convention): clamp
        // to the real last day instead of rejecting an otherwise good range.
        const maxDay = (typeof getBSDaysInMonth === 'function') ? getBSDaysInMonth(y, mo) : 0;
        if (maxDay && d > maxDay) d = maxDay;

        const candidate = `${y}-${pad2(mo)}-${pad2(d)}`;
        const validBS = (typeof validateBSDate === 'function') ? validateBSDate(candidate).valid : true;
        if (!validBS) return asGregorian();
        if (!todayYear || Math.abs(y - todayYear) <= 1) return candidate;
        return asGregorian() || candidate;
    };

    const f = asBS(from);
    const t = asBS(to);
    if (f === null || t === null) {
        return { error: 'Enter a valid Bikram Sambat date (YYYY-MM-DD), or use the date picker' };
    }
    if (f && t && f > t) return { from: t, to: f };
    return { from: f, to: t };
}

// Test hook (sandboxed unit tests) — never used by the app UI.
if (typeof window !== 'undefined') window._normalizeFilterRange = normalizeFilterRange;

/**
 * Normalise ONE date-filter input in place.
 *
 * Every From/To/As-of input on every screen funnels through here, so a screen
 * never queries a half-understood value:
 *   - a Gregorian date (native widget) converts to the matching BS date
 *   - a "-32" month end clamps to that month's real last day
 *   - anything unparseable is reported and left alone rather than queried
 *
 * Writing back through setBSDateValue keeps the visible BS picker in step, so
 * what the user sees and what the next query uses cannot disagree.
 */
function normalizeFilterDateInput(input) {
    if (!input || !input.id) return;
    if (input.tagName !== 'INPUT') return;
    if (input.type !== 'date' && input.dataset.bsInitialized !== 'true' && input.dataset.noDefault !== '1') return;
    const raw = String(input.value || '').trim();
    if (!raw) return;                      // empty = every row
    const range = normalizeFilterRange(raw, '');
    if (range.error) {
        showToast(`Ignored "${raw}" — use the date picker or a Bikram Sambat date (YYYY-MM-DD)`, 'warning', 5000);
        return;
    }
    if (range.from && range.from !== raw) {
        if (input.dataset.bsInitialized === 'true' && typeof setBSDateValue === 'function') {
            setBSDateValue(input, range.from);
        } else {
            input.value = range.from;
        }
    }
}

// Catch values that do not come from the BS picker (programmatic defaults, a
// restored filter, an input rendered before its picker). Runs in the capture
// phase so a screen's own change handler always sees the normalised value.
if (typeof document !== 'undefined') {
    document.addEventListener('change', (e) => {
        const el = e.target;
        if (!el || el.tagName !== 'INPUT' || !el.id) return;
        if (!/(From|To|AsOf)$/.test(el.id)) return;
        normalizeFilterDateInput(el);
    }, true);
}

// Test hook (sandboxed unit tests) — never used by the app UI.
if (typeof window !== 'undefined') window._normalizeFilterDateInput = normalizeFilterDateInput;

// ============================================================
// Controlled Cancellation Reason dialog
// ============================================================
// Issued invoices and receipts are never deleted. The user must pick a reason
// and give remarks before the backend will cancel the document.
const CANCEL_REASON_OPTIONS = [
    ['customer_cancelled', 'Customer cancelled order before completion'],
    ['incorrect_customer', 'Incorrect customer details'],
    ['incorrect_quantity_rate', 'Incorrect quantity or rate'],
    ['duplicate_invoice', 'Duplicate invoice creation'],
    ['wrong_product', 'Wrong product entered'],
    ['printing_error', 'Printing or technical error'],
    ['payment_not_completed', 'Payment or transaction not completed'],
    ['other', 'Other documented reason']
];

function askCancellationReason(title, message) {
    return new Promise((resolve) => {
        window._cancelReasonResolve = resolve;
        showModal(`
            <div class="modal-header">
                <h2>${escapeHtml(title || 'Cancel document')}</h2>
                <button class="close-btn" onclick="closeCancelReasonDialog()">&times;</button>
            </div>
            <div class="modal-body">
                <p style="font-size:13px;color:var(--text-light)">${escapeHtml(message || 'The document and its number stay in the register as Cancelled.')}</p>
                <div class="form-group">
                    <label>Reason *</label>
                    <select class="form-control" id="genericCancelReasonCode">
                        ${CANCEL_REASON_OPTIONS.map(([code, label]) => `<option value="${code}">${escapeHtml(label)}</option>`).join('')}
                    </select>
                </div>
                <div class="form-group">
                    <label>Remarks *</label>
                    <textarea class="form-control" id="genericCancelReasonText" placeholder="Explain the cancellation"></textarea>
                </div>
                <div style="border-top:1px solid var(--border);margin-top:12px;padding-top:10px">
                    <div style="font-weight:600;font-size:12px;margin-bottom:6px">Second-user approval (maker-checker) *</div>
                    <div class="form-row">
                        <div class="form-group">
                            <label>Approver Username</label>
                            <input type="text" class="form-control" id="genericCancelApproverUser" placeholder="Another admin or accountant" autocomplete="off">
                        </div>
                        <div class="form-group">
                            <label>Approver Password</label>
                            <input type="password" class="form-control" id="genericCancelApproverPass" autocomplete="off">
                        </div>
                    </div>
                    <small style="color:var(--text-light);font-size:11px">The same user cannot approve their own cancellation.</small>
                </div>
            </div>
            <div class="modal-footer">
                <button class="btn btn-secondary" onclick="closeCancelReasonDialog()">Close</button>
                <button class="btn btn-danger" onclick="confirmCancelReasonDialog()">Cancel Document</button>
            </div>
        `);
    });
}

function closeCancelReasonDialog() {
    if (window._cancelReasonResolve) { window._cancelReasonResolve(null); window._cancelReasonResolve = null; }
    closeModal();
}

function confirmCancelReasonDialog() {
    const reason_code = document.getElementById('genericCancelReasonCode')?.value || '';
    const reason_text = document.getElementById('genericCancelReasonText')?.value || '';
    const approver_username = (document.getElementById('genericCancelApproverUser')?.value || '').trim();
    const approver_password = document.getElementById('genericCancelApproverPass')?.value || '';
    if (reason_code === 'other' && reason_text.trim().length < 3) {
        showToast('Explain the cancellation reason', 'error');
        return;
    }
    if (!approver_username || !approver_password) {
        showToast('Enter the second approver username and password', 'error');
        return;
    }
    const resolve = window._cancelReasonResolve;
    window._cancelReasonResolve = null;
    closeModal();
    if (resolve) resolve({ reason_code, reason_text, approver_username, approver_password });
}

if (typeof window !== 'undefined') {
    window.askCancellationReason = askCancellationReason;
    window.closeCancelReasonDialog = closeCancelReasonDialog;
    window.confirmCancelReasonDialog = confirmCancelReasonDialog;
}
