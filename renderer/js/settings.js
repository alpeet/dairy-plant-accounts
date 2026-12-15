/**
 * Settings Module
 * Business settings, user management, database backup/export
 */

async function renderSettings() {
    const container = document.getElementById('page-settings');
    
    document.getElementById('topActions').innerHTML = '';

    const result = await window.api.getSettings();
    if (!result.success) {
        container.innerHTML = '<div class="error">Failed to load settings</div>';
        return;
    }

    const settings = result.data;

    const securityCodeCard = buildSecurityCodeCard(settings);
    const unitsCard = buildUnitsCard();
    const dataCleanupCard = buildDataCleanupCard();
    const dataLocationCard = buildDataLocationCard();

    const userManagementCard = hasUserManagement() ? `
        <div class="card" style="max-width:600px;margin-top:20px">
            <div class="card-header">
                <h2>User Management</h2>
            </div>
            <div class="settings-section">
                <div style="margin-bottom:12px;display:flex;gap:8px;flex-wrap:wrap">
                    <button class="btn btn-primary btn-sm" onclick="showCreateUserModal()">➕ New User</button>
                    <button class="btn btn-secondary btn-sm" onclick="showChangePasswordModal()">🔑 Change Password</button>
                    <button class="btn btn-secondary btn-sm" onclick="loadUsersList()">🔄 Refresh</button>
                </div>
                <div id="usersListContainer">
                    <p style="color:var(--text-light);font-size:13px">Loading users...</p>
                </div>
            </div>
        </div>
    ` : '';

    container.innerHTML = `
        <div class="card" style="max-width:600px">
            <div class="card-header">
                <h2>Business Settings</h2>
            </div>
            <div class="settings-section">
                <form id="settingsForm">
                    <div class="form-group">
                        <label>Business Name</label>
                        <input type="text" class="form-control" name="business_name" value="${escapeHtml(settings.business_name || 'Prarambha Account & Stock Management')}">
                    </div>
                    <div class="form-group">
                        <label>Address</label>
                        <textarea class="form-control" name="business_address">${escapeHtml(settings.business_address || '')}</textarea>
                    </div>
                    <div class="form-row">
                        <div class="form-group">
                            <label>Phone</label>
                            <input type="text" class="form-control" name="business_phone" value="${escapeHtml(settings.business_phone || '')}">
                        </div>
                        <div class="form-group">
                            <label>Email</label>
                            <input type="text" class="form-control" name="business_email" value="${escapeHtml(settings.business_email || '')}">
                        </div>
                    </div>
                    <div class="form-row">
                        <div class="form-group">
                            <label>PAN / VAT</label>
                            <input type="text" class="form-control" name="business_pan" value="${escapeHtml(settings.business_pan || '')}">
                        </div>
                        <div class="form-group">
                            <label>Currency Symbol</label>
                            <input type="text" class="form-control" name="currency_symbol" value="${escapeHtml(settings.currency_symbol || 'रु')}">
                        </div>
                    </div>
                    <div class="form-group">
                        <label>
                            <input type="checkbox" name="allow_negative_stock" value="1" ${settings.allow_negative_stock === '1' ? 'checked' : ''}> 
                            Allow Negative Stock (Not recommended)
                        </label>
                    </div>
                    <div class="form-group">
                        <label>Paper Size (for Print / PDF)</label>
                        <select class="form-control" name="paper_size">
                            <option value="A4" ${(settings.paper_size || 'A4') === 'A4' ? 'selected' : ''}>A4 (210 × 297 mm)</option>
                            <option value="Legal" ${settings.paper_size === 'Legal' ? 'selected' : ''}>Legal (216 × 356 mm)</option>
                            <option value="Letter" ${settings.paper_size === 'Letter' ? 'selected' : ''}>Letter (216 × 279 mm)</option>
                        </select>
                    </div>

                    <div style="border-top:1px solid var(--border);margin:18px 0 12px;padding-top:14px">
                        <h3 style="font-size:14px;margin:0 0 4px">📧 Email (SMTP) — for sending party statements</h3>
                        <p style="font-size:12px;color:var(--text-light);margin:0 0 12px">
                            Add your Gmail/Outlook/SMTP details here. Then use the ✉️ Email button on the Statements page to send statements to parties.
                            Gmail example: host <code>smtp.gmail.com</code>, port <code>587</code>, and an App Password (not your normal password).
                        </p>
                    </div>
                    <div class="form-row">
                        <div class="form-group" style="flex:2">
                            <label>SMTP Host</label>
                            <input type="text" class="form-control" name="smtp_host" value="${escapeHtml(settings.smtp_host || '')}" placeholder="smtp.gmail.com">
                        </div>
                        <div class="form-group" style="flex:1">
                            <label>Port</label>
                            <input type="number" class="form-control" name="smtp_port" value="${escapeHtml(settings.smtp_port || '587')}">
                        </div>
                    </div>
                    <div class="form-group">
                        <label>
                            <input type="checkbox" name="smtp_secure" value="1" ${settings.smtp_secure === '1' ? 'checked' : ''}>
                            Use Secure Connection (SSL/TLS — usually for port 465)
                        </label>
                    </div>
                    <div class="form-row">
                        <div class="form-group">
                            <label>SMTP Username</label>
                            <input type="text" class="form-control" name="smtp_user" value="${escapeHtml(settings.smtp_user || '')}" placeholder="you@gmail.com" autocomplete="off">
                        </div>
                        <div class="form-group">
                            <label>SMTP Password / App Password</label>
                            <input type="password" class="form-control" name="smtp_pass" value="" placeholder="${settings.smtp_pass ? '•••••• saved — leave blank to keep' : '••••••••'}" autocomplete="new-password">
                        </div>
                    </div>
                    <div class="form-row">
                        <div class="form-group">
                            <label>From Email (sender address)</label>
                            <input type="email" class="form-control" name="smtp_from" value="${escapeHtml(settings.smtp_from || '')}" placeholder="${escapeHtml(settings.business_email || 'you@gmail.com')}">
                        </div>
                        <div class="form-group">
                            <label>From Name</label>
                            <input type="text" class="form-control" name="smtp_from_name" value="${escapeHtml(settings.smtp_from_name || settings.business_name || '')}" placeholder="${escapeHtml(settings.business_name || 'Your Business')}">
                        </div>
                    </div>
                    <div style="margin:4px 0 8px">
                        <button type="button" class="btn btn-info btn-sm" onclick="showTestEmailDialog()">📮 Send Test Email</button>
                        <span style="font-size:12px;color:var(--text-light)"> — saves the settings above, then sends a test message to confirm the credentials work</span>
                    </div>

                    <div style="border-top:1px solid var(--border);margin:18px 0 12px;padding-top:14px">
                        <h3 style="font-size:14px;margin:0 0 4px">💬 WhatsApp Business (Meta Cloud API) — invoice delivery</h3>
                        <p style="font-size:12px;color:var(--text-light);margin:0 0 12px">
                            Official Meta WhatsApp Business Platform only. You need a Meta Business Portfolio, a WhatsApp Business Account (WABA),
                            an approved <code>utility</code> template with a <strong>PDF document header</strong>, and a permanent System User access token.
                            The token and app secret are encrypted at rest and never sent to the browser.
                        </p>
                    </div>
                    <div class="form-row">
                        <div class="form-group">
                            <label>
                                <input type="checkbox" name="wa_enabled" value="1" ${settings.wa_enabled === '1' ? 'checked' : ''}>
                                Enable WhatsApp sending
                            </label>
                        </div>
                        <div class="form-group">
                            <label>
                                <input type="checkbox" name="wa_auto_send" value="1" ${settings.wa_auto_send === '1' ? 'checked' : ''}>
                                Send automatically after saving a finalized invoice
                            </label>
                        </div>
                    </div>
                    <div class="form-row">
                        <div class="form-group">
                            <label>WhatsApp Phone Number ID</label>
                            <input type="text" class="form-control" name="wa_phone_number_id" value="${escapeHtml(settings.wa_phone_number_id || '')}" placeholder="123456789012345">
                        </div>
                        <div class="form-group">
                            <label>WhatsApp Business Account ID (WABA)</label>
                            <input type="text" class="form-control" name="wa_business_account_id" value="${escapeHtml(settings.wa_business_account_id || '')}" placeholder="optional — used for template checks">
                        </div>
                    </div>
                    <div class="form-row">
                        <div class="form-group">
                            <label>Permanent Access Token</label>
                            <input type="password" class="form-control" name="wa_access_token" value="" placeholder="${settings.wa_access_token ? '•••••• saved — leave blank to keep' : 'EAAG…'}" autocomplete="new-password">
                        </div>
                        <div class="form-group">
                            <label>App Secret (webhook signature)</label>
                            <input type="password" class="form-control" name="wa_app_secret" value="" placeholder="${settings.wa_app_secret ? '•••••• saved — leave blank to keep' : 'Meta App → Settings → Basic'}" autocomplete="new-password">
                        </div>
                    </div>
                    <div class="form-row">
                        <div class="form-group">
                            <label>Webhook Verify Token</label>
                            <input type="text" class="form-control" name="wa_verify_token" value="${escapeHtml(settings.wa_verify_token || '')}" placeholder="any long random string">
                        </div>
                        <div class="form-group">
                            <label>Template Name</label>
                            <input type="text" class="form-control" name="wa_template_name" value="${escapeHtml(settings.wa_template_name || 'invoice_delivery')}" placeholder="invoice_delivery">
                        </div>
                    </div>
                    <div class="form-row">
                        <div class="form-group">
                            <label>English Template Language Code</label>
                            <input type="text" class="form-control" name="wa_template_lang_en" value="${escapeHtml(settings.wa_template_lang_en || 'en_US')}" placeholder="en_US">
                        </div>
                        <div class="form-group">
                            <label>Nepali Template Language Code</label>
                            <input type="text" class="form-control" name="wa_template_lang_ne" value="${escapeHtml(settings.wa_template_lang_ne || 'ne')}" placeholder="ne">
                        </div>
                    </div>
                    <div class="form-row">
                        <div class="form-group">
                            <label>Graph API Version</label>
                            <input type="text" class="form-control" name="wa_api_version" value="${escapeHtml(settings.wa_api_version || 'v21.0')}" placeholder="v21.0">
                        </div>
                        <div class="form-group">
                            <label>Webhook Callback URL (set this in Meta)</label>
                            <input type="text" class="form-control" value="${location.protocol === 'http:' || location.protocol === 'https:' ? escapeHtml(location.origin) + '/api/whatsapp/webhook' : 'https://your-server/api/whatsapp/webhook'}" readonly onclick="this.select()">
                        </div>
                    </div>
                    <p style="font-size:11px;color:var(--text-light);margin:0 0 12px">
                        Template body parameter order is fixed: {{1}} party name, {{2}} invoice number, {{3}} invoice date, {{4}} amount, {{5}} business name.
                        The approved template needs a DOCUMENT header; the invoice PDF is attached automatically.
                    </p>

                    <div style="border-top:1px solid var(--border);margin:18px 0 12px;padding-top:14px">
                        <h3 style="font-size:14px;margin:0 0 4px">✍️ Authorized Signature — printed on tax invoices</h3>
                        <p style="font-size:12px;color:var(--text-light);margin:0 0 12px">
                            Upload a signature image (PNG/JPG, scanned signature works best). It is automatically resized and appears above the "Authorized Signature" line on invoices. Leave the image empty to print the line only.
                        </p>
                        <div id="sigPreviewWrap" style="margin-bottom:10px">
                            ${settings.signature_image ? `
                                <img id="sigPreview" src="${settings.signature_image}" alt="Signature" style="max-height:70px;max-width:240px;border:1px dashed var(--border);border-radius:4px;padding:4px;background:#fff">
                            ` : `
                                <div id="sigPreview" style="height:46px;width:240px;border:1px dashed var(--border);border-radius:4px;display:flex;align-items:center;justify-content:center;color:var(--text-light);font-size:12px;background:#fff">No signature image uploaded</div>
                            `}
                        </div>
                        <div class="form-row">
                            <div class="form-group" style="flex:1">
                                <label>Signature Image (PNG / JPG)</label>
                                <input type="file" class="form-control" id="signatureFile" accept="image/png,image/jpeg" onchange="handleSignatureFileSelect(this)">
                                <div style="margin-top:4px">
                                    <label style="font-weight:400;font-size:12px">
                                        <input type="checkbox" id="sigRemove" onchange="toggleSignatureRemove(this)">
                                        Remove saved signature image
                                    </label>
                                </div>
                            </div>
                            <div class="form-group" style="flex:1">
                                <label>Signatory Name (printed below the signature)</label>
                                <input type="text" class="form-control" name="signature_name" value="${escapeHtml(settings.signature_name || '')}" placeholder="e.g. Ram Bahadur Shrestha">
                                <label style="margin-top:8px">Signatory Title (optional)</label>
                                <input type="text" class="form-control" name="signature_title" value="${escapeHtml(settings.signature_title || '')}" placeholder="e.g. Proprietor / Manager">
                            </div>
                        </div>
                    </div>
                </form>
                <div class="btn-group" style="margin-top:16px">
                    <button class="btn btn-primary" onclick="saveSettings()">💾 Save Settings</button>
                </div>
            </div>
        </div>

        ${unitsCard}

        ${userManagementCard}

        ${securityCodeCard}

        ${dataCleanupCard}
        ${dataLocationCard}

        <div class="card" style="max-width:600px;margin-top:20px">
            <div class="card-header">
                <h2>Data Management</h2>
            </div>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">
                <div style="padding:16px;background:var(--bg);border-radius:var(--radius-sm);text-align:center">
                    <div style="font-size:32px;margin-bottom:8px">💾</div>
                    <h3 style="font-size:14px;margin-bottom:8px">Manual Backup</h3>
                    <p style="font-size:12px;color:var(--text-light);margin-bottom:12px">Create a backup right now</p>
                    <button class="btn btn-primary btn-sm" onclick="backupDatabase()">Create Backup Now</button>
                </div>
                <div style="padding:16px;background:var(--bg);border-radius:var(--radius-sm);text-align:center">
                    <div style="font-size:32px;margin-bottom:8px">📁</div>
                    <h3 style="font-size:14px;margin-bottom:8px">Database Location</h3>
                    <p style="font-size:12px;color:var(--text-light);margin-bottom:12px" id="dbPath">Loading...</p>
                    <button class="btn btn-secondary btn-sm" onclick="showDbPath()">Show Path</button>
                </div>
            </div>

            <!-- Auto-backup status -->
            <div id="autoBackupStatus" style="margin-top:16px;padding:12px 16px;background:var(--bg);border-radius:var(--radius-sm);font-size:13px">
                <div style="display:flex;align-items:center;gap:8px">
                    <span id="autoBackupIcon" style="font-size:18px">⏰</span>
                    <span>Auto-backup is active (every 60 minutes)</span>
                </div>
                <p style="color:var(--text-light);font-size:12px;margin-top:4px" id="autoBackupHint">
                    A backup is created automatically every hour. Backups are kept on the persistent disk and survive restarts.
                </p>
            </div>

            <!-- Backup history -->
            <div id="backupHistory" style="margin-top:16px">
                <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px">
                    <h3 style="font-size:14px;margin:0">Backup History</h3>
                    <button class="btn btn-secondary btn-sm" onclick="loadBackupHistory()" style="font-size:11px">🔄 Refresh</button>
                </div>
                <div id="backupList" style="min-height:60px">
                    <p style="color:var(--text-light);font-size:13px">Loading backups...</p>
                </div>
            </div>
        </div>

        <div class="card" style="max-width:700px;margin-top:20px">
            <div class="card-header">
                <h2>📥 Update Data from Excel (Dairy Account Pro)</h2>
            </div>
            <div style="padding:16px">
                <p style="font-size:12px;color:var(--text-light);margin:0 0 12px">
                    Upload the latest <strong>Dairy_Accounts_Professional.xlsx</strong> to bring fresh data into this app —
                    new invoices, bills and collections are added, existing records are updated, and <strong>no duplicates are created</strong>.
                    The file stays on your computer (desktop app) or is uploaded to this server (web app).
                </p>
                <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">
                    <div style="padding:16px;background:var(--bg);border-radius:var(--radius-sm);text-align:center">
                        <div style="font-size:32px;margin-bottom:8px">➕</div>
                        <h3 style="font-size:14px;margin:0 0 8px">Add / Update New Records</h3>
                        <p style="font-size:12px;color:var(--text-light);margin:0 0 12px">Adds new invoices/bills/payments and updates existing ones. Nothing is deleted.</p>
                        <button class="btn btn-primary btn-sm" onclick="importExcelFromFile()">📥 Select Excel &amp; Update</button>
                    </div>
                    <div style="padding:16px;background:var(--bg);border-radius:var(--radius-sm);text-align:center">
                        <div style="font-size:32px;margin-bottom:8px">♻️</div>
                        <h3 style="font-size:14px;margin:0 0 8px">Replace ALL Data (Fresh)</h3>
                        <p style="font-size:12px;color:var(--text-light);margin:0 0 12px">Clears &amp; re-imports everything from the Excel. A safety backup is created first.</p>
                        <button class="btn btn-danger btn-sm" onclick="importExcelFromFile('fresh')">♻️ Select Excel &amp; Replace All</button>
                    </div>
                </div>
                <div id="excelImportResult" style="margin-top:14px;font-size:12px"></div>
            </div>
        </div>

        <div class="card" style="max-width:700px;margin-top:20px">
            <div class="card-header">
                <h2>📤 Write Back to Excel (one worksheet per module)</h2>
            </div>
            <div style="padding:16px">
                <p style="font-size:12px;color:var(--text-light);margin:0 0 12px">
                    Writes this app's records into the workbook that owns each one — Sales to
                    <strong>Sales_Entry</strong>, Milk and Purchases to <strong>Purchase_Entry</strong>, receipts to
                    <strong>Collection</strong>, supplier payments to <strong>Payment</strong>, petty cash to
                    <strong>PETTY CASH</strong>, expenses to <strong>Expenses</strong>, bank to <strong>BANK RECON</strong>, salary to
                    <strong>Salary</strong>. <strong>Party_Ledger is never written</strong> (the workbook builds it with formulas).
                    A <code>.bak-excel-sync-*</code> copy is made before every write; close the workbook in Excel first.
                </p>
                <div style="display:flex;gap:12px;flex-wrap:wrap">
                    <button class="btn btn-secondary btn-sm" onclick="syncExcelToWorkbook(false)">🔍 Preview (nothing written)</button>
                    <button class="btn btn-primary btn-sm" onclick="syncExcelToWorkbook(true)">📤 Write to Excel</button>
                </div>
                <div id="excelSyncResult" style="margin-top:14px;font-size:12px"></div>
            </div>
        </div>

        <div class="card" style="max-width:700px;margin-top:20px">
            <div class="card-header">
                <h2>📂 CSV Import / Export</h2>
                <button class="btn btn-secondary btn-sm" onclick="renderCSVSection()">🔄 Refresh</button>
            </div>
            <div id="csvSection">
                <p style="color:var(--text-light);font-size:13px;padding:12px">Loading CSV tools...</p>
            </div>
        </div>

        <div class="card" style="max-width:700px;margin-top:20px">
            <div class="card-header">
                <h2>🗃️ Database Tables</h2>
                <button class="btn btn-secondary btn-sm" onclick="loadTableInfo()">🔄 Refresh</button>
            </div>
            <div id="tableInfoContainer">
                <p style="color:var(--text-light);font-size:13px;padding:12px">Loading table information...</p>
            </div>
        </div>

        <div class="card" style="max-width:600px;margin-top:20px">
            <div class="card-header">
                <h2>About</h2>
            </div>
            <div style="font-size:13px;color:var(--text-light);line-height:1.8">
                <p><strong>Prarambha Account &amp; Stock Management</strong> v<span data-app-version></span></p>
                <p>A professional accounting and stock management application (Desktop + Web).</p>
                <p>Built with Electron + SQLite.</p>
                <p style="margin-top:12px;font-size:12px">
                    <strong>Stack:</strong> Electron 33, better-sqlite3, vanilla JS<br>
                    <strong>Database:</strong> SQLite (local, offline) — 27 tables in 8 functional groups<br>
                    <strong>PDF:</strong> Electron built-in printToPDF
                </p>
            </div>
        </div>
    `;

    // Show database path
    showDbPath();
    // Which file this window actually uses (+ any other copy on this machine)
    loadDataLocation();
    // Load users list
    loadUsersList();
    // Load database table info
    loadTableInfo();
    // Units & per-product purchase / sales / stock units
    loadUnitsPanel();
    // Load CSV Import/Export tools
    renderCSVSection();
}

// ============================================================
// User Management Functions
// ============================================================

// Check if user management features are available (web-only, not in Electron)
// ── Security code + Data cleanup (factory reset) ──

function buildSecurityCodeCard(settings) {
    const hasCode = !!(settings && settings.security_code_hash);
    return `
        <div class="card" style="max-width:600px;margin-top:20px">
            <div class="card-header">
                <h2>🔐 Security Code</h2>
            </div>
            <div class="settings-section">
                <p style="font-size:13px;color:var(--text-light);margin:0 0 12px">
                    A second secret, separate from your login password. It is required together with the admin
                    password before <strong>Data Cleanup</strong> (below) can run.
                    ${hasCode ? 'A security code is currently set.' : '<strong style="color:#b91c1c">No security code is set yet — set one to enable Data Cleanup.</strong>'}
                </p>
                <form id="securityCodeForm" onsubmit="return false">
                    ${hasCode ? `
                    <div class="form-group">
                        <label>Current security code</label>
                        <input type="password" class="form-control" id="secCodeCurrent" autocomplete="off">
                    </div>` : ''}
                    <div class="form-group">
                        <label>${hasCode ? 'New security code' : 'Security code'} (min 4 characters)</label>
                        <input type="password" class="form-control" id="secCodeNew" autocomplete="off">
                    </div>
                    <div class="form-group">
                        <label>Repeat ${hasCode ? 'new ' : ''}security code</label>
                        <input type="password" class="form-control" id="secCodeNew2" autocomplete="off">
                    </div>
                    <div class="form-group">
                        <label>Your admin password (authorises this change)</label>
                        <input type="password" class="form-control" id="secCodeAdminPw" autocomplete="off">
                    </div>
                    <button class="btn btn-primary btn-sm" onclick="submitSecurityCode(${hasCode ? 'true' : 'false'})">
                        ${hasCode ? '🔑 Change Security Code' : '🔐 Set Security Code'}
                    </button>
                </form>
            </div>
        </div>`;
}

async function submitSecurityCode(hasCode) {
    const val = id => { const el = document.getElementById(id); return el ? el.value : ''; };
    const currentCode = hasCode ? val('secCodeCurrent') : undefined;
    const newCode = val('secCodeNew');
    const newCode2 = val('secCodeNew2');
    const adminPassword = val('secCodeAdminPw');
    if (newCode.length < 4) { showToast('The security code must be at least 4 characters long.', 'error'); return; }
    if (newCode !== newCode2) { showToast('The two new security codes do not match.', 'error'); return; }
    if (!adminPassword) { showToast('Enter your admin password to authorise this change.', 'error'); return; }
    const result = await window.api.setSecurityCode({ currentCode, newCode, adminPassword });
    if (result && result.success) {
        showToast((result.data && result.data.message) || 'Security code saved.', 'success');
        renderSettings();
    } else {
        showToast((result && result.error) || 'Could not save the security code.', 'error');
    }
}

/**
 * Where the data lives — the answer to "I reset it and the old data came back".
 * Shows the file this window is using and any other copy of the same book on
 * this machine (a desktop install, a portable copy, the project folder).
 */
function buildDataLocationCard() {
    return `
        <div class="card" style="max-width:600px;margin-top:20px">
            <div class="card-header">
                <h2>🗄️ Data Location</h2>
            </div>
            <div class="settings-section" id="dataLocationBody">
                <p style="font-size:13px;color:var(--text-light);margin:0">Checking which database this window uses…</p>
            </div>
        </div>`;
}

async function loadDataLocation() {
    const host = document.getElementById('dataLocationBody');
    if (!host) return;
    let info = null;
    try {
        info = await window.api.getStorageInfo();
    } catch (e) { info = { success: false, error: e.message }; }
    if (!info || !info.success) {
        host.innerHTML = `<p style="font-size:13px;color:var(--danger)">Could not read the data location: ${
            escapeHtml((info && info.error) || 'unknown error')}</p>`;
        return;
    }
    const d = info.data || info;
    const others = d.other_copies || [];
    host.innerHTML = `
        <p style="font-size:12px;color:var(--text-light);margin:0 0 8px">
            Every save, report and Fresh Start in this window uses the file below. Backups are written next to it.
        </p>
        <div style="padding:10px 12px;background:#f8fafc;border:1px solid var(--border);border-radius:8px;font-size:12px">
            <div><strong>Active database</strong> (${escapeHtml(d.mode || 'unknown')} mode)</div>
            <div style="font-family:var(--font-mono);word-break:break-all;margin-top:4px">${escapeHtml(d.db_path || '')}</div>
            <div style="color:var(--text-light);margin-top:4px">
                ${d.exists ? `${formatFileSize(d.size)} · last written ${escapeHtml(String(d.modified || '').replace('T', ' ').slice(0, 19))}` : 'file does not exist yet'}
            </div>
        </div>
        ${others.length ? `
        <div style="margin-top:12px;padding:10px 12px;background:#fffbeb;border:1px solid #fde68a;border-radius:8px;font-size:12px">
            <strong>⚠️ ${others.length} other copy(ies) of this book exist on this machine.</strong><br>
            A Fresh Start only clears the <em>active</em> database above. If the app is opened a different way
            (installed app vs portable vs this development window), it opens one of these instead — which is
            why cleared data can appear to come back.
            <ul style="margin:8px 0 0 16px;padding:0">
                ${others.map(c => `<li style="margin-bottom:4px">
                    <span style="font-family:var(--font-mono);word-break:break-all">${escapeHtml(c.db_path)}</span><br>
                    <span style="color:var(--text-light)">${formatFileSize(c.size)} · ${escapeHtml(String(c.modified || '').replace('T', ' ').slice(0, 19))}</span>
                </li>`).join('')}
            </ul>
        </div>` : `<p style="font-size:12px;color:var(--success);margin:10px 0 0">✅ No other copy of the database was found — this window is the only book on this machine.</p>`}
        <div style="margin-top:10px">
            <button class="btn btn-secondary btn-sm" onclick="loadDataLocation()">🔄 Refresh</button>
        </div>`;
}

function buildDataCleanupCard() {
    return `
        <div class="card" style="max-width:600px;margin-top:20px;border:2px solid #fecaca">
            <div class="card-header">
                <h2>🧹 Fresh Start / Handover Reset</h2>
            </div>
            <div class="settings-section">
                <p style="font-size:13px;color:var(--text-light);margin:0 0 12px">
                    <strong>Prepare this application for a new business/client.</strong>
                    Create a complete backup of the current application first, then clear business data so this
                    application can be used for a new business/client.
                    <strong style="color:#b91c1c">This cannot be undone inside the app</strong> — restore the
                    backup file with ♻️ Restore Backup if you change your mind.
                </p>
                <p style="font-size:12px;color:var(--text-light);margin:0 0 12px">
                    <strong>Step 1 — Create Complete Backup</strong> (you choose where to save it; verified before
                    anything else happens). <strong>Step 2 — Confirm.</strong> <strong>Step 3 — Reset.</strong><br>
                    Always kept: user logins &amp; admin access, system settings, audit log, database schema.
                    Cleared: all business data — transactions, parties, products, employees, company profile.
                </p>
                <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:4px">
                    <button class="btn btn-danger" onclick="startFreshStartFlow()">🧹 Fresh Start / Handover Reset</button>
                    <button class="btn btn-secondary" onclick="restoreBackupFromFile()">♻️ Restore Backup</button>
                </div>
            </div>
        </div>`;
}

/**
 * Fresh Start — STEP 1: Create the complete backup FIRST (Save Backup As…).
 * Nothing is deleted in this step. On success the confirmation screen opens.
 */
async function startFreshStartFlow() {
    const isElectron = typeof navigator !== 'undefined' && /Electron/i.test(navigator.userAgent);
    showModal(`
        <div class="modal-header"><h2>🧹 Fresh Start — Step 1: Create Complete Backup</h2></div>
        <div class="modal-body">
            <div style="padding:12px;background:#fffbeb;border:1px solid #fde68a;border-radius:8px;margin-bottom:14px;font-size:13px">
                A <strong>complete backup</strong> of the current application data (database, transactions, parties,
                stock, balances and settings) is created first. Nothing is deleted until you confirm later.
            </div>
            <div id="fsBackupStatus" style="font-size:13px;color:var(--text-light);margin-bottom:10px">
                ${isElectron
                    ? 'A <strong>Save Backup As…</strong> dialog will open — choose where to keep the backup file (recommended: Documents / Dairy Accounts Backups).'
                    : 'The server will create a verified snapshot in its backups folder; you can download it afterwards from Settings → Data Management → Backup History.'}
            </div>
            <p style="font-size:12px;color:var(--text-light);margin:0 0 12px">If the backup cannot be created or verified, <strong>the reset will not run and nothing will be changed</strong>.</p>
        </div>
        <div class="modal-footer">
            <button class="btn btn-secondary" onclick="closeModal()">Cancel</button>
            <button class="btn btn-primary" id="fsBackupBtn" onclick="createFreshStartBackup()">💾 Create Backup…</button>
        </div>`);
}

async function createFreshStartBackup() {
    const btn = document.getElementById('fsBackupBtn');
    const status = document.getElementById('fsBackupStatus');
    if (btn) { btn.disabled = true; btn.textContent = '⏳ Creating complete backup…'; }
    if (status) status.innerHTML = '⏳ Creating a complete, verified snapshot of the database…';

    let result = null;
    try {
        result = await window.api.freshStartBackupSaveAs();
    } catch (e) {
        result = { success: false, error: e.message };
    }

    if (!result || result.canceled) {
        if (btn) { btn.disabled = false; btn.textContent = '💾 Create Backup…'; }
        if (status) status.innerHTML = 'Backup canceled — choose a location to continue, or Cancel to stop.';
        return;
    }
    if (!result || !result.success) {
        if (btn) { btn.disabled = false; btn.textContent = '💾 Try Again'; }
        if (status) status.innerHTML = `<span style="color:#b91c1c;font-weight:600">⛔ Backup failed. No data has been changed.</span><br><span style="font-size:12px">${escapeHtml((result && result.error) || 'Unknown error')}</span>`;
        return;
    }

    // ── Backup created AND verified → simple confirmation screen (Step 2) ──
    const b = result.data || {};
    showModal(`
        <div class="modal-header"><h2>⚠️ Fresh Start Confirmation</h2></div>
        <div class="modal-body">
            <div style="padding:12px;background:#f0fdf4;border:1px solid #bbf7d0;border-radius:8px;margin-bottom:14px;font-size:13px">
                ✅ <strong>Backup created successfully.</strong><br>
                The current application state has been safely backed up${b.filename ? `: <strong>${escapeHtml(b.filename)}</strong> (${formatFileSize(b.size)})` : ''}.<br>
                <span style="font-size:12px;color:var(--text-light)">${b.path ? 'Saved to: ' + escapeHtml(b.path) : 'Stored in the server backups folder (downloadable from Backup History).'}</span>
            </div>
            <p style="font-size:13px;margin:0 0 10px">
                The next step will clear the existing business data and prepare this application for fresh use.
            </p>
            <p style="font-size:12px;color:var(--text-light);margin:0 0 12px">
                This cannot be undone unless you restore the backup (♻️ Restore Backup). User logins, admin access,
                system settings and the audit log are kept.
            </p>
            <div class="form-group">
                <label>Admin password</label>
                <input type="password" class="form-control" id="cleanupAdminPw" autocomplete="off">
            </div>
            <div class="form-group" id="cleanupSecCodeGroup" style="display:none">
                <label>Security code <span style="font-weight:400;font-size:12px;color:var(--text-light)">(extra protection — configured in 🔐 Security above)</span></label>
                <input type="password" class="form-control" id="cleanupSecCode" autocomplete="off">
            </div>
            <div class="form-group">
                <label>Type <strong>RESET</strong> to continue</label>
                <input type="text" class="form-control" id="cleanupConfirmText" placeholder="RESET" autocomplete="off">
            </div>
            <p id="fsResetError" style="font-size:12px;color:#b91c1c;margin:0;display:none"></p>
        </div>
        <div class="modal-footer">
            <button class="btn btn-secondary" onclick="closeModal()">Cancel</button>
            <button class="btn btn-danger" id="cleanupGoBtn" onclick="confirmFreshStartReset()" disabled>🧹 Continue Fresh Start</button>
        </div>`);

    // Backup file reference kept in a module variable (paths can contain quotes)
    window._fsBackupRef = b.path || b.filename || '';
    // Security-code field appears only when a code is actually configured
    window.api.getCleanupStatus().then(r => {
        const grp = document.getElementById('cleanupSecCodeGroup');
        if (grp && r && r.success && r.data.has_security_code) grp.style.display = '';
    }).catch(() => {});

    // Enable the destructive button only when RESET is typed exactly
    const input = document.getElementById('cleanupConfirmText');
    const go = document.getElementById('cleanupGoBtn');
    if (input && go) {
        input.addEventListener('input', () => {
            go.disabled = input.value.trim().toUpperCase() !== 'RESET';
        });
    }
}

/**
 * Fresh Start — STEP 3: the actual reset (backup was already created & verified).
 */
async function confirmFreshStartReset() {
    const backupRef = (typeof window !== 'undefined' && window._fsBackupRef) || undefined;
    const val = id => { const el = document.getElementById(id); return el ? el.value : ''; };
    const adminPassword = val('cleanupAdminPw');
    const securityCode = val('cleanupSecCode');
    const confirmText = val('cleanupConfirmText');
    const errEl = document.getElementById('fsResetError');
    const showErr = msg => { if (errEl) { errEl.textContent = msg; errEl.style.display = ''; } else { showToast(msg, 'error'); } };
    if (!adminPassword) { showErr('Enter your admin password.'); return; }
    if (confirmText.trim().toUpperCase() !== 'RESET') { showErr('Type RESET (in capitals) to confirm.'); return; }
    const btn = document.getElementById('cleanupGoBtn');
    if (btn) { btn.disabled = true; btn.textContent = '⏳ Resetting business data…'; }
    const result = await window.api.performDataCleanup({ adminPassword, securityCode, confirmText, backupPath: backupRef || undefined });
    if (result && result.success) {
        const b = result.data && result.data.backup;
        const d = (result && result.data) || {};
        const others = d.other_database_copies || [];
        showModal(`
            <div class="modal-header"><h2>✅ Fresh Start Completed — verified empty</h2></div>
            <div class="modal-body">
                <p style="font-size:13px;margin:0 0 10px">All business data has been cleared <strong>and the database was re-read to confirm it is empty</strong>. The application is ready for a new business/client.</p>
                <div style="padding:10px 12px;background:#f8fafc;border:1px solid var(--border);border-radius:8px;font-size:12px;margin-bottom:12px">
                    <div><strong>Database cleared:</strong></div>
                    <div style="font-family:var(--font-mono);word-break:break-all">${escapeHtml(d.database || '')}</div>
                    <div style="color:var(--text-light);margin-top:4px">
                        ${d.cleared_tables || 0} business table(s) emptied · ${d.wal_checkpointed ? 'written to disk' : 'checkpoint skipped'} · ${d.verified_empty ? 'verified: 0 rows left' : 'NOT verified'}
                    </div>
                </div>
                ${b ? `<p style="font-size:12px;margin:0 0 6px">💾 Backup used for this reset: <strong>${escapeHtml(b.filename || '')}</strong>${b.size ? ` (${formatFileSize(b.size)})` : ''}</p>` : ''}
                ${d.log_path ? `<p style="font-size:12px;margin:0 0 6px;color:var(--text-light)">Reset log: <span style="font-family:var(--font-mono);word-break:break-all">${escapeHtml(d.log_path)}</span></p>` : ''}
                ${others.length ? `<div style="padding:10px 12px;background:#fffbeb;border:1px solid #fde68a;border-radius:8px;font-size:12px;margin:10px 0">
                    <strong>⚠️ ${others.length} other copy(ies) of this book still exist:</strong>
                    <ul style="margin:6px 0 0 16px;padding:0">${others.map(c => `<li style="font-family:var(--font-mono);word-break:break-all">${escapeHtml(c.db_path)}</li>`).join('')}</ul>
                    Only the database above was cleared. If you open the app a different way (installed vs portable) it will show that other copy's data.
                </div>` : ''}
                <p style="font-size:12px;margin:0 0 10px">To undo, use ♻️ Restore Backup and pick that file.</p>
                <p style="font-size:12px;margin:0 0 8px"><strong>Next steps:</strong> enter the new company information (Settings → Business Settings), then either
                    (a) enter records manually, or (b) import the approved Excel workbook in “Update Data from Excel”.</p>
                <p style="font-size:12px;margin:0"><strong>Restart proof:</strong> close the app completely, reopen it, and confirm the lists are empty — the reset now verifies the database itself, so a restart can no longer bring the old book back.</p>
            </div>
            <div class="modal-footer"><button class="btn btn-primary" onclick="closeModal(); setTimeout(() => window.location.reload(), 150)">Done — Reload Fresh App</button></div>`);
    } else {
        if (btn) { btn.disabled = false; btn.textContent = '🧹 Continue Fresh Start'; }
        showErr((result && result.error) || 'The reset did not run.');
    }
}

/**
 * ♻️ Restore Backup — restore from a backup FILE (any location).
 * Desktop: native Open dialog. Web: downloads list from Backup History or a
 * server-side path. A safety backup of the current state is created first.
 */
async function restoreBackupFromFile() {
    const isElectron = typeof navigator !== 'undefined' && /Electron/i.test(navigator.userAgent);
    if (isElectron) {
        const confirmed = await confirmAction(
            '♻️ Restore Backup?',
            'A backup file (.dab / .db) replaces ALL current application data.\n\nA safety backup of the current state is created automatically first.\n\nThe app reloads after the restore.',
            'Choose Backup File…',
            'Cancel'
        );
        if (!confirmed) return;
        showToast('⏳ Restoring backup… This may take a moment.', 'info');
        const result = await window.api.restoreBackupFromFile();
        if (result && result.success) {
            showToast('✅ Backup restored. Reloading app…', 'success');
            setTimeout(() => window.location.reload(), 1500);
        } else if (result && result.canceled) {
            // user cancelled the file picker — nothing to do
        } else {
            showToast(`Restore failed: ${(result && result.error) || 'unknown error'}`, 'error');
        }
        return;
    }
    // Web: restore from a filename in the server backups folder
    showModal(`
        <div class="modal-header"><h2>♻️ Restore Backup (Web)</h2></div>
        <div class="modal-body">
            <p style="font-size:13px;margin:0 0 10px">Restore from a backup file in the server's backups folder (e.g. a Fresh Start snapshot). A safety backup of the current data is created first.</p>
            <div class="form-group">
                <label>Backup filename</label>
                <input type="text" class="form-control" id="fsRestoreFilename" placeholder="DairyAccounts_Backup_2026-09-27_10-45-30.dab" autocomplete="off">
            </div>
            <p id="fsRestoreError" style="font-size:12px;color:#b91c1c;margin:0;display:none"></p>
        </div>
        <div class="modal-footer">
            <button class="btn btn-secondary" onclick="closeModal()">Cancel</button>
            <button class="btn btn-primary" id="fsRestoreBtn" onclick="doWebRestoreFromFile()">♻️ Restore</button>
        </div>`);
}

async function doWebRestoreFromFile() {
    const name = (document.getElementById('fsRestoreFilename') || {}).value || '';
    const errEl = document.getElementById('fsRestoreError');
    if (!name.trim()) {
        if (errEl) { errEl.textContent = 'Enter the backup filename (see Backup History).'; errEl.style.display = ''; }
        return;
    }
    const btn = document.getElementById('fsRestoreBtn');
    if (btn) { btn.disabled = true; btn.textContent = '⏳ Restoring…'; }
    const result = await window.api.restoreBackupFromFile(name.trim());
    if (result && result.success) {
        showToast('✅ Backup restored. Reloading app…', 'success');
        setTimeout(() => window.location.reload(), 1500);
    } else {
        if (btn) { btn.disabled = false; btn.textContent = '♻️ Restore'; }
        if (errEl) { errEl.textContent = (result && result.error) || 'Restore failed.'; errEl.style.display = ''; }
    }
}

function hasUserManagement() {
    return typeof window.api !== 'undefined' && typeof window.api.listUsers === 'function';
}

async function loadUsersList() {
    const container = document.getElementById('usersListContainer');
    if (!container) return;

    // In Electron mode, user management is not available (web-only feature)
    if (!hasUserManagement()) {
        container.innerHTML = `<p style="color:var(--text-light);font-size:13px">User management is available in the web version only.</p>`;
        return;
    }

    const result = await window.api.listUsers();
    if (!result.success) {
        container.innerHTML = `<p style="color:var(--danger);font-size:13px">Error: ${escapeHtml(result.error)}</p>`;
        return;
    }

    const users = result.data || [];
    if (users.length === 0) {
        container.innerHTML = '<p style="color:var(--text-light);font-size:13px">No users found.</p>';
        return;
    }

    container.innerHTML = `
        <table class="data-table" style="width:100%;font-size:13px">
            <thead>
                <tr>
                    <th>Username</th>
                    <th>Role</th>
                    <th>Status</th>
                    <th>Created</th>
                    <th style="width:80px">Action</th>
                </tr>
            </thead>
            <tbody>
                ${users.map(u => `
                    <tr>
                        <td><strong>${escapeHtml(u.username)}</strong></td>
                        <td><span class="badge ${u.role === 'admin' ? 'badge-danger' : 'badge-info'}">${escapeHtml(u.role)}</span></td>
                        <td>${u.is_active ? '<span style="color:var(--accent)">● Active</span>' : '<span style="color:var(--danger)">● Inactive</span>'}</td>
                        <td style="color:var(--text-light);font-size:12px">${u.created_at ? formatDate(u.created_at) : '-'}</td>
                        <td>
                            ${u.username !== 'admin' ? `<button class="btn btn-danger btn-sm" onclick="deleteUser(${u.id}, '${escapeHtml(u.username)}')" style="font-size:11px;padding:2px 8px">Delete</button>` : '<span style="color:var(--text-light);font-size:11px">—</span>'}
                        </td>
                    </tr>
                `).join('')}
            </tbody>
        </table>
    `;
}

function showCreateUserModal() {
    if (!hasUserManagement()) {
        showToast('User management is only available in the web version', 'error');
        return;
    }
    showModal(`
        <div class="modal-header">
            <h2>Create New User</h2>
            <button class="close-btn" onclick="closeModal()">&times;</button>
        </div>
        <div class="modal-body" style="min-width:380px">
            <form id="createUserForm" onsubmit="createUser(event)">
                <div class="form-group">
                    <label>Username</label>
                    <input type="text" class="form-control" name="username" placeholder="Choose a username" required minlength="3" autocomplete="off">
                </div>
                <div class="form-group">
                    <label>Password</label>
                    <input type="password" class="form-control" name="password" placeholder="Choose a password" required minlength="4" autocomplete="new-password">
                </div>
                <div class="form-group">
                    <label>Role</label>
                    <select class="form-control" name="role">
                        <option value="operator">Operator</option>
                        <option value="admin">Admin</option>
                        <option value="accountant">Accountant</option>
                        <option value="staff">Staff</option>
                        <option value="agent">Agent</option>
                        <option value="viewer">Viewer (read-only — mobile / statements only)</option>
                    </select>
                    <div style="margin-top:6px;font-size:12px;color:var(--text-light)">
                        Viewer can read reports, statements and balances but cannot add, edit or delete anything.
                    </div>
                </div>
                <div style="margin-top:16px;display:flex;gap:8px;justify-content:flex-end">
                    <button type="button" class="btn btn-secondary" onclick="closeModal()">Cancel</button>
                    <button type="submit" class="btn btn-primary">Create User</button>
                </div>
            </form>
            <div id="createUserError" style="display:none;margin-top:12px;padding:8px 12px;background:#fef2f2;border:1px solid #fecaca;border-radius:8px;color:#dc2626;font-size:13px"></div>
        </div>
    `);
}

async function createUser(event) {
    event.preventDefault();
    const form = document.getElementById('createUserForm');
    const formData = new FormData(form);
    const data = {
        username: formData.get('username').trim(),
        password: formData.get('password'),
        role: formData.get('role')
    };

    const errorEl = document.getElementById('createUserError');
    const btn = form.querySelector('button[type="submit"]');

    btn.disabled = true;
    btn.textContent = 'Creating...';
    errorEl.style.display = 'none';

    const result = await window.api.createUser(data);
    btn.disabled = false;
    btn.textContent = 'Create User';

    if (result.success) {
        showToast(`User '${escapeHtml(data.username)}' created successfully!`);
        closeModal();
        loadUsersList();
    } else {
        errorEl.textContent = result.error || 'Failed to create user';
        errorEl.style.display = 'block';
    }
}

async function deleteUser(id, username) {
    if (!hasUserManagement()) {
        showToast('User management is only available in the web version', 'error');
        return;
    }
    const confirmed = await confirmAction(
        `Delete user "${username}"?`,
        'This action cannot be undone. The user will no longer be able to log in.',
        'Yes, Delete',
        'Cancel'
    );
    if (!confirmed) return;

    const result = await window.api.deleteUser(id);
    if (result.success) {
        showToast(`User '${username}' deleted`);
        loadUsersList();
    } else {
        showToast(`Error: ${result.error}`, 'error');
    }
}

function showChangePasswordModal() {
    if (!hasUserManagement()) {
        showToast('User management is only available in the web version', 'error');
        return;
    }
    showModal(`
        <div class="modal-header">
            <h2>Change Password</h2>
            <button class="close-btn" onclick="closeModal()">&times;</button>
        </div>
        <div class="modal-body" style="min-width:380px">
            <form id="changePasswordForm" onsubmit="changePassword(event)">
                <div class="form-group">
                    <label>Current Password</label>
                    <input type="password" class="form-control" name="currentPassword" placeholder="Enter current password" required autocomplete="current-password">
                </div>
                <div class="form-group">
                    <label>New Password</label>
                    <input type="password" class="form-control" name="newPassword" placeholder="Enter new password" required minlength="4" autocomplete="new-password">
                </div>
                <div style="margin-top:16px;display:flex;gap:8px;justify-content:flex-end">
                    <button type="button" class="btn btn-secondary" onclick="closeModal()">Cancel</button>
                    <button type="submit" class="btn btn-primary">Change Password</button>
                </div>
            </form>
            <div id="changePasswordError" style="display:none;margin-top:12px;padding:8px 12px;background:#fef2f2;border:1px solid #fecaca;border-radius:8px;color:#dc2626;font-size:13px"></div>
        </div>
    `);
}

async function changePassword(event) {
    event.preventDefault();
    const form = document.getElementById('changePasswordForm');
    const formData = new FormData(form);
    const data = {
        currentPassword: formData.get('currentPassword'),
        newPassword: formData.get('newPassword')
    };

    const errorEl = document.getElementById('changePasswordError');
    const btn = form.querySelector('button[type="submit"]');

    btn.disabled = true;
    btn.textContent = 'Changing...';
    errorEl.style.display = 'none';

    const result = await window.api.changePassword(data);
    btn.disabled = false;
    btn.textContent = 'Change Password';

    if (result.success) {
        showToast('Password changed successfully!');
        closeModal();
    } else {
        errorEl.textContent = result.error || 'Failed to change password';
        errorEl.style.display = 'block';
    }
}

// ============================================================
// Business Settings Functions
// ============================================================

// ============================================================
// Authorized Signature (Settings → printed on invoices)
// ============================================================

// Called from the file input: resize the chosen image to a small data URL
// (max ~300×110 px, JPEG/PNG) so it fits comfortably in the settings store.
function handleSignatureFileSelect(input) {
    const file = input.files && input.files[0];
    if (!file) return;
    if (!/^image\/(png|jpeg)$/.test(file.type)) {
        showToast('Please choose a PNG or JPG image', 'error');
        input.value = '';
        return;
    }
    if (file.size > 5 * 1024 * 1024) {
        showToast('Image too large (max 5 MB)', 'error');
        input.value = '';
        return;
    }
    const reader = new FileReader();
    reader.onload = function (e) {
        const img = new Image();
        img.onload = function () {
            const MAX_W = 300, MAX_H = 110;
            let w = img.width, h = img.height;
            if (w > MAX_W || h > MAX_H) {
                const scale = Math.min(MAX_W / w, MAX_H / h);
                w = Math.round(w * scale);
                h = Math.round(h * scale);
            }
            const canvas = document.createElement('canvas');
            canvas.width = w; canvas.height = h;
            const ctx = canvas.getContext('2d');
            // Prefer JPEG on white (smaller); keep PNG transparency if the source has any
            const hasAlpha = file.type === 'image/png';
            if (!hasAlpha) { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h); }
            ctx.drawImage(img, 0, 0, w, h);
            const dataUrl = hasAlpha
                ? canvas.toDataURL('image/png')
                : canvas.toDataURL('image/jpeg', 0.85);
            window._pendingSignature = dataUrl;
            document.getElementById('sigRemove').checked = false;
            const preview = document.getElementById('sigPreview');
            preview.outerHTML = `<img id="sigPreview" src="${dataUrl}" alt="Signature" style="max-height:70px;max-width:240px;border:1px dashed var(--border);border-radius:4px;padding:4px;background:#fff">`;
            showToast('Signature image ready — click Save Settings to apply');
        };
        img.onerror = function () {
            showToast('Could not read that image file', 'error');
            input.value = '';
        };
        img.src = e.target.result;
    };
    reader.readAsDataURL(file);
}

function toggleSignatureRemove(checkbox) {
    if (!checkbox.checked) return;
    const preview = document.getElementById('sigPreview');
    if (preview) {
        preview.outerHTML = `<div id="sigPreview" style="height:46px;width:240px;border:1px dashed var(--border);border-radius:4px;display:flex;align-items:center;justify-content:center;color:var(--text-light);font-size:12px;background:#fff">Signature will be removed on save</div>`;
    }
    window._pendingSignature = null;
}

// ============================================================
// SMTP Test Email (Settings → Email (SMTP))
// ============================================================

function showTestEmailDialog() {
    const form = document.getElementById('settingsForm');
    if (!form) return;
    const fd = new FormData(form);
    const host = (fd.get('smtp_host') || '').trim();
    if (!host) {
        showToast('Enter your SMTP Host (and credentials) first, then send a test email', 'warning');
        return;
    }
    const suggested = (fd.get('smtp_from') || fd.get('smtp_user') || '').trim();

    showModal(`
        <div class="modal-header">
            <h2>📮 Send Test Email</h2>
            <button class="close-btn" onclick="closeModal()">&times;</button>
        </div>
        <div class="modal-body">
            <form id="emailTestForm">
                <div class="form-group">
                    <label>Send the test email to</label>
                    <input type="email" class="form-control" name="to" value="${escapeHtml(suggested)}" placeholder="you@gmail.com">
                </div>
                <p style="font-size:12px;color:var(--text-light)">Your current SMTP settings are saved first, then a test message is sent. If it arrives, statements and invoice emails will work too.</p>
            </form>
        </div>
        <div class="modal-footer">
            <button class="btn btn-secondary" onclick="closeModal()">Cancel</button>
            <button class="btn btn-primary" onclick="sendTestEmail()">📤 Send Test</button>
        </div>
    `);
}

async function sendTestEmail() {
    const form = document.getElementById('emailTestForm');
    if (!form) return;
    const to = (new FormData(form).get('to') || '').trim();
    if (!to) { showToast('Enter the recipient email address', 'error'); return; }

    // Save the on-screen settings first so the send uses exactly what's configured
    const saveResult = await saveSettings();
    if (!saveResult || !saveResult.success) {
        showToast('Fix the settings save error above before sending a test email', 'error');
        return;
    }
    const settings = await getSettingsCached();
    const business = settings.business_name || 'Prarambha Account & Stock Management';
    const fd = new FormData(document.getElementById('settingsForm'));
    const host = (fd.get('smtp_host') || '').trim();
    const port = (fd.get('smtp_port') || '587').trim();

    const html = `
        <div style="font-family:'Segoe UI',Arial,sans-serif;max-width:520px;margin:0 auto;border:1px solid #ccc;border-radius:8px;padding:20px;color:#111">
            <h2 style="margin:0 0 6px">✅ SMTP Test Email</h2>
            <p>This is a test email from <strong>${escapeHtml(business)}</strong>.</p>
            <p>If you received this, your SMTP settings (host <code>${escapeHtml(host)}</code>, port <code>${escapeHtml(port)}</code>) are working — party statements and invoice emails will be sent successfully.</p>
            <p style="color:#666;font-size:12px">Sent ${new Date().toLocaleString()}</p>
        </div>
    `;

    const sendBtn = document.querySelector('#modalContent button.btn-primary');
    if (sendBtn) { sendBtn.disabled = true; sendBtn.textContent = '⏳ Sending...'; }

    const result = await window.api.sendEmail({ to, subject: `SMTP Test — ${business}`, html });
    if (result && result.success) {
        showToast(`✅ Test email sent to ${to} — check the inbox (and spam folder)`, 'success');
        closeModal();
    } else {
        showToast(`Test failed: ${result?.error || 'Unknown error'} — check host, port, user and App Password`, 'error');
        if (sendBtn) { sendBtn.disabled = false; sendBtn.textContent = '📤 Send Test'; }
    }
}

async function saveSettings() {
    const form = document.getElementById('settingsForm');
    if (!form) return;

    const formData = new FormData(form);
    const settings = {};
    for (const [key, value] of formData.entries()) {
        settings[key] = value;
    }
    if (!settings.allow_negative_stock) settings.allow_negative_stock = '0';
    if (!settings.smtp_secure) settings.smtp_secure = '0';
    if (!settings.wa_enabled) settings.wa_enabled = '0';
    if (!settings.wa_auto_send) settings.wa_auto_send = '0';
    // A blank secret field means "keep the saved one" — never wipe a token just
    // because the operator changed an unrelated setting.
    if (!settings.wa_access_token) delete settings.wa_access_token;
    if (!settings.wa_app_secret) delete settings.wa_app_secret;
    if (!settings.smtp_pass || settings.smtp_pass === '__SAVED__') delete settings.smtp_pass;

    // Signature image: picked file wins; otherwise honour the remove checkbox
    if (window._pendingSignature) {
        settings.signature_image = window._pendingSignature;
    } else if (document.getElementById('sigRemove')?.checked) {
        settings.signature_image = '';
    }
    window._pendingSignature = null;

    const result = await window.api.saveSettings(settings);
    if (result.success) {
        showToast('Settings saved successfully!');
        clearSettingsCache();
    } else {
        showToast(`Error saving settings: ${result.error}`, 'error');
    }
    return result;
}

// ============================================================
// Data Management Functions
// ============================================================

async function backupDatabase() {
    const confirmed = await confirmAction(
        'Create a database backup?',
        'A copy of your entire database will be saved to the backup folder.',
        'Yes, Backup',
        'Cancel'
    );

    if (!confirmed) return;

    const result = await window.api.backupDatabase();
    if (result.success) {
        showToast(`Backup created at: ${result.data.path}`);
    } else {
        showToast(`Backup failed: ${result.error}`, 'error');
    }
}

async function showDbPath() {
    const el = document.getElementById('dbPath');
    if (!el) return;
    const result = await window.api.getDatabasePath();
    if (result && result.success && result.data) {
        el.textContent = result.data;
    } else if (result && result.data) {
        el.textContent = result.data;
    } else if (typeof result === 'string') {
        el.textContent = result;
    } else {
        el.textContent = 'Path unavailable';
    }
}

// ============================================================
// Backup History Functions
// ============================================================

function formatFileSize(bytes) {
    if (!bytes) return 'Unknown';
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
}

function formatBackupDate(isoStr) {
    if (!isoStr) return 'Unknown';
    try {
        const d = new Date(isoStr);
        return d.toLocaleString('en-IN', {
            day: '2-digit', month: 'short', year: 'numeric',
            hour: '2-digit', minute: '2-digit'
        });
    } catch (e) {
        return isoStr;
    }
}

async function loadBackupHistory() {
    const container = document.getElementById('backupList');
    if (!container) return;

    container.innerHTML = '<p style="color:var(--text-light);font-size:13px">Loading backups...</p>';

    const result = await window.api.listBackups();
    if (!result.success) {
        container.innerHTML = `<p style="color:var(--danger);font-size:13px">Error: ${escapeHtml(result.error)}</p>`;
        return;
    }

    const backups = result.data || [];

    if (backups.length === 0) {
        container.innerHTML = `
            <div style="padding:24px;text-align:center;background:var(--bg);border-radius:var(--radius-sm)">
                <div style="font-size:36px;margin-bottom:8px">📂</div>
                <p style="color:var(--text-light);font-size:13px">No backups yet.</p>
                <p style="color:var(--text-light);font-size:12px">Click "Create Backup Now" above to create your first backup.</p>
            </div>
        `;
        return;
    }

    // Determine the latest backup date for display
    const latestBackup = backups[0];
    const autoBackupHint = document.getElementById('autoBackupHint');
    if (autoBackupHint) {
        autoBackupHint.textContent = `Latest backup: ${formatBackupDate(latestBackup.createdAt)} (${formatFileSize(latestBackup.size)}). Backups are stored on the persistent disk.`;
    }

    container.innerHTML = `
        <div style="background:var(--bg);border-radius:var(--radius-sm);overflow:hidden">
            <table class="data-table" style="width:100%;font-size:12px">
                <thead>
                    <tr>
                        <th style="padding:8px 10px">#</th>
                        <th style="padding:8px 10px">Date & Time</th>
                        <th style="padding:8px 10px">Size</th>
                        <th style="padding:8px 10px;text-align:right">Actions</th>
                    </tr>
                </thead>
                <tbody>
                    ${backups.map((b, i) => `
                        <tr>
                            <td style="padding:8px 10px;color:var(--text-light)">${i + 1}</td>
                            <td style="padding:8px 10px">
                                <strong>${formatBackupDate(b.createdAt)}</strong>
                            </td>
                            <td style="padding:8px 10px;color:var(--text-light)">${formatFileSize(b.size)}</td>
                            <td style="padding:8px 10px;text-align:right">
                                <button class="btn btn-primary btn-sm" onclick="downloadBackup('${escapeHtml(b.filename)}')" style="font-size:11px;padding:3px 10px">⬇ Download</button>
                                <button class="btn btn-success btn-sm" onclick="restoreBackupFile('${escapeHtml(b.filename)}')" style="font-size:11px;padding:3px 10px">🔄 Restore</button>
                                <button class="btn btn-danger btn-sm" onclick="deleteBackupFile('${escapeHtml(b.filename)}')" style="font-size:11px;padding:3px 10px">🗑 Delete</button>
                            </td>
                        </tr>
                    `).join('')}
                </tbody>
            </table>
            <div style="padding:8px 10px;font-size:11px;color:var(--text-light);border-top:1px solid var(--border)">
                Showing ${backups.length} backup${backups.length > 1 ? 's' : ''} — oldest backups are automatically cleaned up
            </div>
        </div>
    `;
}

async function downloadBackup(filename) {
    try {
        // Desktop (Electron): copy the backup to a user-chosen location
        if (window.api && typeof window.api.downloadBackupFile === 'function') {
            const result = await window.api.downloadBackupFile(filename);
            if (result && result.success) {
                showToast(`✅ Backup saved to: ${result.data.path}`, 'success');
            } else if (result && result.canceled) {
                // user cancelled — no message needed
            } else {
                showToast(`Download failed: ${result && result.error}`, 'error');
            }
            return;
        }
        // Web: download via the server
        const resp = await fetch('/api/backup/download', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ filename })
        });
        if (!resp.ok) {
            const err = await resp.json().catch(() => ({ error: resp.statusText }));
            showToast(`Download failed: ${err.error || resp.statusText}`, 'error');
            return;
        }
        // Check if the response is JSON (error) or a file blob
        const contentType = resp.headers.get('content-type') || '';
        if (contentType.includes('application/json')) {
            const err = await resp.json();
            if (!err.success) {
                showToast(`Download failed: ${err.error}`, 'error');
                return;
            }
        }
        const blob = await resp.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        showToast(`⬇ Downloading: ${filename}`, 'info');
    } catch (err) {
        showToast(`Download failed: ${err.message}`, 'error');
    }
}

async function deleteBackupFile(filename) {
    const confirmed = await confirmAction(
        `Delete backup "${filename}"?`,
        'This will permanently delete this backup file.',
        'Yes, Delete',
        'Cancel'
    );
    if (!confirmed) return;

    const result = await window.api.deleteBackup(filename);
    if (result.success) {
        showToast(`Backup deleted: ${filename}`);
        loadBackupHistory();
    } else {
        showToast(`Error: ${result.error}`, 'error');
    }
}

async function restoreBackupFile(filename) {
    const confirmed = await confirmAction(
        `⚠️ Restore database from backup?`,
        `This will REPLACE your current database with the backup: "${filename}".\n\nA safety backup of your current data will be created automatically before the restore.\n\nThe app will need to reload after restore.`,
        'Yes, Restore',
        'Cancel'
    );
    if (!confirmed) return;

    showToast('⏳ Restoring backup... This may take a moment.', 'info');

    const result = await window.api.restoreBackup(filename);
    if (result.success) {
        showToast(`✅ Database restored from: ${filename}. Reloading app...`, 'success');
        // Reload the app to reconnect with the restored database
        setTimeout(() => {
            window.location.reload();
        }, 2000);
    } else {
        showToast(`Restore failed: ${result.error}`, 'error');
    }
}

async function backupDatabase() {
    const confirmed = await confirmAction(
        'Create a database backup?',
        'A copy of your entire database will be saved to the backup folder.',
        'Yes, Backup',
        'Cancel'
    );

    if (!confirmed) return;

    const result = await window.api.backupDatabase();
    if (result.success) {
        const data = result.data || {};
        showToast(`✅ Backup created: ${data.filename || 'success'}`);
        // Refresh the backup history list
        loadBackupHistory();
    } else {
        showToast(`Backup failed: ${result.error}`, 'error');
    }
}

// ============================================================
// Database Table Info
// ============================================================

// Store table data for filtering
let _tableInfoData = null;

async function loadTableInfo() {
    const container = document.getElementById('tableInfoContainer');
    if (!container) return;

    container.innerHTML = '<p style="color:var(--text-light);font-size:13px;padding:12px">Loading...</p>';

    const result = await window.api.getTableInfo();
    if (!result.success) {
        container.innerHTML = `<p style="color:var(--danger);font-size:13px">Error: ${escapeHtml(result.error)}</p>`;
        return;
    }

    const data = result.data;
    if (!data || !data.groups) {
        container.innerHTML = '<p style="color:var(--text-light);font-size:13px">No table information available.</p>';
        return;
    }

    _tableInfoData = data;

    // Summary bar
    const dbSizeStr = data.summary.db_size > 0
        ? (data.summary.db_size < 1024 * 1024
            ? (data.summary.db_size / 1024).toFixed(1) + ' KB'
            : (data.summary.db_size / (1024 * 1024)).toFixed(2) + ' MB')
        : 'Unknown';

    // Search bar + summary bar
    let html = `
        <div style="margin-bottom:12px">
            <div style="position:relative">
                <span style="position:absolute;left:12px;top:50%;transform:translateY(-50%);font-size:14px;opacity:0.5">🔍</span>
                <input type="text" id="tableSearchInput" class="form-control" 
                    placeholder="Search tables by name, category, or description..." 
                    style="padding-left:36px;font-size:13px"
                    onkeyup="filterTableInfo()"
                    autocomplete="off">
                <span id="tableSearchClear" style="position:absolute;right:10px;top:50%;transform:translateY(-50%);font-size:16px;cursor:pointer;display:none;opacity:0.5" onclick="clearTableSearch()">✕</span>
            </div>
        </div>
        <div style="display:flex;gap:12px;margin-bottom:16px;flex-wrap:wrap">
            <div style="flex:1;min-width:100px;padding:10px 14px;background:var(--bg);border-radius:var(--radius-sm);text-align:center">
                <div style="font-size:24px;font-weight:700;color:var(--primary)">${data.summary.total_tables}</div>
                <div style="font-size:11px;color:var(--text-light)">Total Tables</div>
            </div>
            <div style="flex:1;min-width:100px;padding:10px 14px;background:var(--bg);border-radius:var(--radius-sm);text-align:center">
                <div style="font-size:24px;font-weight:700;color:var(--accent)">${data.summary.total_rows.toLocaleString('en-IN')}</div>
                <div style="font-size:11px;color:var(--text-light)">Total Records</div>
            </div>
            <div style="flex:1;min-width:100px;padding:10px 14px;background:var(--bg);border-radius:var(--radius-sm);text-align:center">
                <div style="font-size:24px;font-weight:700;color:var(--info)">${data.groups.length}</div>
                <div style="font-size:11px;color:var(--text-light)">Functional Groups</div>
            </div>
            <div style="flex:1;min-width:100px;padding:10px 14px;background:var(--bg);border-radius:var(--radius-sm);text-align:center">
                <div style="font-size:24px;font-weight:700;color:var(--warning)">${dbSizeStr}</div>
                <div style="font-size:11px;color:var(--text-light)">Database Size</div>
            </div>
        </div>
        <div id="tableGroupsContainer">
    `;

    // Grouped tables
    data.groups.forEach(group => {
        html += renderTableGroup(group, '');
    });

    html += `</div><div id="tableNoResults" style="display:none;text-align:center;padding:40px;color:var(--text-light)">
        <div style="font-size:36px;margin-bottom:8px">🔍</div>
        <p style="font-size:14px">No tables match your search.</p>
        <button class="btn btn-secondary btn-sm" onclick="clearTableSearch()">Clear Search</button>
    </div>`;

    container.innerHTML = html;
}

function renderTableGroup(group, searchTerm) {
    const q = searchTerm.toLowerCase().trim();
    const categoryMatch = !q || group.category.toLowerCase().includes(q) || group.description.toLowerCase().includes(q);
    
    // Filter tables within the group
    const matchingTables = q ? group.tables.filter(t => t.name.toLowerCase().includes(q)) : group.tables;
    const groupHasMatch = categoryMatch || matchingTables.length > 0;
    
    if (q && !groupHasMatch) {
        return ''; // Hide entire group
    }

    const displayTables = q ? matchingTables : group.tables;
    const displayCount = displayTables.length;
    const displayRows = displayTables.reduce((s, t) => s + t.row_count, 0);

    return `
        <div class="table-group" style="margin-bottom:12px;border:1px solid var(--border);border-radius:var(--radius-sm);overflow:hidden">
            <div style="padding:10px 14px;background:var(--bg);display:flex;align-items:center;justify-content:space-between;cursor:pointer" onclick="toggleTableGroup(this)">
                <div>
                    <strong style="font-size:14px">${group.category}</strong>
                    <span style="font-size:11px;color:var(--text-light);margin-left:8px">${group.description}</span>
                    ${!categoryMatch && q ? `<span style="font-size:11px;color:var(--warning);margin-left:6px">(${displayCount} table match)</span>` : ''}
                </div>
                <div style="display:flex;align-items:center;gap:12px">
                    <span style="font-size:11px;color:var(--text-light)">${displayCount} of ${group.table_count} tables · ${displayRows.toLocaleString('en-IN')} records</span>
                    <span style="font-size:12px;transition:transform 0.2s" class="group-toggle-icon">▼</span>
                </div>
            </div>
            <div class="table-group-body" style="border-top:1px solid var(--border)">
                <table style="width:100%;font-size:12px;border-collapse:collapse">
                    <thead>
                        <tr style="background:var(--bg)">
                            <th style="padding:6px 14px;text-align:left;font-weight:600">Table Name</th>
                            <th style="padding:6px 14px;text-align:right;font-weight:600">Records</th>
                            <th style="padding:6px 14px;text-align:center;font-weight:600">Status</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${displayTables.map(t => `
                            <tr style="border-top:1px solid var(--border)">
                                <td style="padding:6px 14px;font-family:monospace;font-size:12px">
                                    ${highlightMatch(t.name, q)}
                                </td>
                                <td style="padding:6px 14px;text-align:right;font-weight:${t.row_count > 0 ? '600' : '400'};color:${t.row_count > 0 ? 'var(--accent)' : 'var(--text-light)'}">
                                    ${t.row_count.toLocaleString('en-IN')}
                                </td>
                                <td style="padding:6px 14px;text-align:center">
                                    ${t.exists
                                        ? '<span style="color:var(--accent);font-size:11px">● Active</span>'
                                        : '<span style="color:var(--danger);font-size:11px">● Missing</span>'
                                    }
                                </td>
                            </tr>
                        `).join('')}
                    </tbody>
                </table>
            </div>
        </div>
    `;
}

function highlightMatch(text, query) {
    if (!query) return text;
    const idx = text.toLowerCase().indexOf(query);
    if (idx === -1) return text;
    const before = text.substring(0, idx);
    const match = text.substring(idx, idx + query.length);
    const after = text.substring(idx + query.length);
    return `${escapeHtml(before)}<span style="background:#ffd700;color:#333;padding:1px 2px;border-radius:2px;font-weight:700">${escapeHtml(match)}</span>${escapeHtml(after)}`;
}

function filterTableInfo() {
    const input = document.getElementById('tableSearchInput');
    const container = document.getElementById('tableGroupsContainer');
    const noResults = document.getElementById('tableNoResults');
    const clearBtn = document.getElementById('tableSearchClear');
    if (!input || !container || !_tableInfoData) return;

    const query = input.value;
    
    // Show/hide clear button
    if (clearBtn) {
        clearBtn.style.display = query ? 'block' : 'none';
    }

    // Render filtered groups
    let visibleCount = 0;
    let html = '';
    _tableInfoData.groups.forEach(group => {
        const rendered = renderTableGroup(group, query);
        if (rendered) {
            html += rendered;
            visibleCount++;
        }
    });

    container.innerHTML = html;
    
    if (noResults) {
        noResults.style.display = visibleCount === 0 && query ? 'block' : 'none';
    }
}

function clearTableSearch() {
    const input = document.getElementById('tableSearchInput');
    if (input) {
        input.value = '';
        filterTableInfo();
        input.focus();
    }
}

function toggleTableGroup(headerEl) {
    const body = headerEl.nextElementSibling;
    const icon = headerEl.querySelector('.group-toggle-icon');
    if (body && icon) {
        const isHidden = body.style.display === 'none';
        body.style.display = isHidden ? '' : 'none';
        icon.style.transform = isHidden ? 'rotate(0deg)' : 'rotate(-90deg)';
    }
}

// ============================================================
// Dedicated DB Tables Page (sidebar-accessible)
// ============================================================

async function renderDBTables() {
    const container = document.getElementById('page-db-tables');
    document.getElementById('topActions').innerHTML = '';

    // Show loading state
    container.innerHTML = `<div style="max-width:800px">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px">
            <h2 style="margin:0">🗃️ Database Tables</h2>
            <div class="btn-group">
                <button class="btn btn-secondary btn-sm" onclick="renderDBTables()">🔄 Refresh</button>
            </div>
        </div>
        <div style="text-align:center;padding:40px;color:var(--text-light)">
            <span style="font-size:32px">🗃️</span>
            <p>Loading database tables...</p>
        </div>
    </div>`;

    // Fetch data
    const result = await window.api.getTableInfo();
    if (!result.success) {
        container.innerHTML = `<p style="color:var(--danger);font-size:13px;padding:20px">Error: ${escapeHtml(result.error)}</p>`;
        return;
    }

    const data = result.data;
    if (!data || !data.groups) {
        container.innerHTML = '<p style="color:var(--text-light);font-size:13px;padding:20px">No table information available.</p>';
        return;
    }

    _tableInfoData = data;

    // Build summary bar
    const dbSizeStr = data.summary.db_size > 0
        ? (data.summary.db_size < 1024 * 1024
            ? (data.summary.db_size / 1024).toFixed(1) + ' KB'
            : (data.summary.db_size / (1024 * 1024)).toFixed(2) + ' MB')
        : 'Unknown';

    // Build all groups HTML
    let groupsHtml = '';
    data.groups.forEach(group => {
        groupsHtml += renderTableGroup(group, '');
    });

    // Full render (uses same renderTableGroup/toggleTableGroup as Settings, 
    // but unique IDs for search/filter elements to avoid DOM conflicts)
    container.innerHTML = `
        <div style="max-width:800px">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px">
                <h2 style="margin:0">🗃️ Database Tables</h2>
                <div class="btn-group">
                    <button class="btn btn-secondary btn-sm" onclick="renderDBTables()">🔄 Refresh</button>
                </div>
            </div>
            <div style="margin-bottom:12px">
                <div style="position:relative">
                    <span style="position:absolute;left:12px;top:50%;transform:translateY(-50%);font-size:14px;opacity:0.5">🔍</span>
                    <input type="text" id="dbtSearchInput" class="form-control" 
                        placeholder="Search tables by name, category, or description..." 
                        style="padding-left:36px;font-size:13px"
                        onkeyup="filterDBTables()"
                        autocomplete="off">
                    <span id="dbtClearBtn" style="position:absolute;right:10px;top:50%;transform:translateY(-50%);font-size:16px;cursor:pointer;display:none;opacity:0.5" onclick="clearDBTables()">✕</span>
                </div>
            </div>
            <div style="display:flex;gap:12px;margin-bottom:16px;flex-wrap:wrap">
                <div style="flex:1;min-width:100px;padding:10px 14px;background:var(--bg);border-radius:var(--radius-sm);text-align:center">
                    <div style="font-size:24px;font-weight:700;color:var(--primary)">${data.summary.total_tables}</div>
                    <div style="font-size:11px;color:var(--text-light)">Total Tables</div>
                </div>
                <div style="flex:1;min-width:100px;padding:10px 14px;background:var(--bg);border-radius:var(--radius-sm);text-align:center">
                    <div style="font-size:24px;font-weight:700;color:var(--accent)">${data.summary.total_rows.toLocaleString('en-IN')}</div>
                    <div style="font-size:11px;color:var(--text-light)">Total Records</div>
                </div>
                <div style="flex:1;min-width:100px;padding:10px 14px;background:var(--bg);border-radius:var(--radius-sm);text-align:center">
                    <div style="font-size:24px;font-weight:700;color:var(--info)">${data.groups.length}</div>
                    <div style="font-size:11px;color:var(--text-light)">Functional Groups</div>
                </div>
                <div style="flex:1;min-width:100px;padding:10px 14px;background:var(--bg);border-radius:var(--radius-sm);text-align:center">
                    <div style="font-size:24px;font-weight:700;color:var(--warning)">${dbSizeStr}</div>
                    <div style="font-size:11px;color:var(--text-light)">Database Size</div>
                </div>
            </div>
            <div id="dbtGroupsContainer">${groupsHtml}</div>
            <div id="dbtNoResults" style="display:none;text-align:center;padding:40px;color:var(--text-light)">
                <div style="font-size:36px;margin-bottom:8px">🔍</div>
                <p style="font-size:14px">No tables match your search.</p>
                <button class="btn btn-secondary btn-sm" onclick="clearDBTables()">Clear Search</button>
            </div>
        </div>
    `;
}

function filterDBTables() {
    const input = document.getElementById('dbtSearchInput');
    const container = document.getElementById('dbtGroupsContainer');
    const noResults = document.getElementById('dbtNoResults');
    const clearBtn = document.getElementById('dbtClearBtn');
    if (!input || !container || !_tableInfoData) return;

    const query = input.value;
    if (clearBtn) clearBtn.style.display = query ? 'block' : 'none';

    let visibleCount = 0;
    let html = '';
    _tableInfoData.groups.forEach(group => {
        const rendered = renderTableGroup(group, query);
        if (rendered) { html += rendered; visibleCount++; }
    });

    container.innerHTML = html;
    if (noResults) noResults.style.display = visibleCount === 0 && query ? 'block' : 'none';
}

function clearDBTables() {
    const input = document.getElementById('dbtSearchInput');
    if (input) { input.value = ''; filterDBTables(); input.focus(); }
}

// ============================================================
// Excel Data Update (Dairy Account Pro) — desktop + web
// ============================================================

/**
 * Import data from a Dairy_Accounts_Professional.xlsx file.
 * @param {'upsert'|'fresh'} [mode] — 'fresh' clears & re-imports everything
 */
async function importExcelFromFile(mode) {
    if (mode === 'fresh') {
        const confirmed = await confirmAction(
            '⚠️ Replace ALL data from Excel?',
            'All transactional data (sales, purchases, payments, ledger, stock) will be cleared and re-imported from the selected Excel file. A safety backup is created first.\n\nContinue?',
            'Yes, Replace All',
            'Cancel'
        );
        if (!confirmed) return;
    }

    const resultEl = document.getElementById('excelImportResult');
    if (resultEl) {
        resultEl.innerHTML = '<p style="color:var(--text-light)">⏳ Please wait — importing data from Excel...</p>';
    }

    // Desktop (Electron): the main process shows the file picker and imports
    if (window.api && typeof window.api.importExcelFromFile === 'function') {
        const result = await window.api.importExcelFromFile({ mode });
        if (result && result.canceled) {
            if (resultEl) resultEl.innerHTML = '';
            return;
        }
        if (result && result.success) {
            showImportSummary(result.data, resultEl);
        } else {
            if (resultEl) resultEl.innerHTML = `<p style="color:var(--danger)">Import failed: ${escapeHtml((result && result.error) || 'unknown error')}</p>`;
        }
        return;
    }

    // Web: pick a file and upload it as base64
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.xlsx,.xlsm,.xls';
    input.onchange = () => {
        const file = input.files && input.files[0];
        if (!file) {
            if (resultEl) resultEl.innerHTML = '';
            return;
        }
        const reader = new FileReader();
        reader.onload = async () => {
            const bytes = new Uint8Array(reader.result);
            let binary = '';
            for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
            const fileBase64 = btoa(binary);
            try {
                const resp = await fetch('/api/excel/import', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ fileName: file.name, fileBase64, mode })
                });
                const json = await resp.json();
                if (json && json.success) {
                    showImportSummary(json.data, resultEl);
                } else {
                    if (resultEl) resultEl.innerHTML = `<p style="color:var(--danger)">Import failed: ${escapeHtml((json && json.error) || 'unknown error')}</p>`;
                }
            } catch (err) {
                if (resultEl) resultEl.innerHTML = `<p style="color:var(--danger)">Import failed: ${escapeHtml(err.message)}</p>`;
            }
        };
        reader.readAsArrayBuffer(file);
    };
    input.click();
}

function showImportSummary(data, el) {
    if (!el) return;
    const r = (data && data.results) || {};
    const mode = (data && data.mode) || 'upsert';
    const sales = r.sales || {};
    const purchases = r.purchases || {};
    const collections = r.collections || {};
    const ledger = r.ledger || {};
    const parties = r.parties || {};
    const products = r.products || {};
    const counts = r.tableCounts || {};

    const fmt = (n) => (n || 0).toLocaleString('en-IN');
    const row = (label, value) => `<tr><td style="padding:4px 8px;color:var(--text-light)">${label}</td><td style="padding:4px 8px;text-align:right;font-weight:600">${value}</td></tr>`;

    const ledgerInfo = mode === 'fresh'
        ? row('Ledger entries imported', fmt(ledger.inserted))
        : (ledger && ledger.inserted ? row('New ledger entries added', fmt(ledger.inserted)) : '');

    el.innerHTML = `
        <div style="padding:14px;background:#f0fdf4;border:1px solid #bbf7d0;border-radius:8px;color:#166534">
            <p style="font-weight:600;margin:0 0 8px">✅ Import completed — ${mode === 'fresh' ? 'Replace All (fresh import)' : 'Add / Update new records'}</p>
            <table style="width:100%;font-size:12px;border-collapse:collapse">
                ${row('Sales invoices added', fmt(sales.inserted))}
                ${row('Sales invoices updated', fmt(sales.updated))}
                ${row('Purchase bills added', fmt(purchases.inserted))}
                ${row('Purchase bills updated', fmt(purchases.updated))}
                ${row('Payments / collections added', fmt(collections.inserted))}
                ${ledgerInfo}
                ${row('Parties added / updated', `${fmt(parties.inserted)} / ${fmt(parties.updated)}`)}
                ${row('Products added / updated', `${fmt(products.inserted)} / ${fmt(products.updated)}`)}
                ${counts && counts.sales ? row('Total sales in database now', fmt(counts.sales)) : ''}
            </table>
            ${mode === 'fresh' ? '<p style="margin:8px 0 0;font-size:11px">💾 A safety backup was created before the import.</p>' : ''}
        </div>
    `;
}

// Globals
window.saveSettings = saveSettings;
window.handleSignatureFileSelect = handleSignatureFileSelect;
window.toggleSignatureRemove = toggleSignatureRemove;
window.showTestEmailDialog = showTestEmailDialog;
window.sendTestEmail = sendTestEmail;
window.backupDatabase = backupDatabase;
window.showDbPath = showDbPath;
window.loadUsersList = loadUsersList;
window.showCreateUserModal = showCreateUserModal;
window.createUser = createUser;
window.deleteUser = deleteUser;
window.showChangePasswordModal = showChangePasswordModal;
window.changePassword = changePassword;
window.loadBackupHistory = loadBackupHistory;
window.downloadBackup = downloadBackup;
window.deleteBackupFile = deleteBackupFile;
window.restoreBackupFile = restoreBackupFile;
window.restoreBackupFromFile = restoreBackupFromFile;
window.doWebRestoreFromFile = doWebRestoreFromFile;
window.loadTableInfo = loadTableInfo;
window.startFreshStartFlow = startFreshStartFlow;
window.createFreshStartBackup = createFreshStartBackup;
window.confirmFreshStartReset = confirmFreshStartReset;
window.submitSecurityCode = submitSecurityCode;
window.toggleTableGroup = toggleTableGroup;
window.renderDBTables = renderDBTables;
window.filterDBTables = filterDBTables;
window.clearDBTables = clearDBTables;
/**
 * Write app records back into the workbook, one worksheet per module.
 * @param {boolean} apply - false = preview only, true = write (backup first)
 */
async function syncExcelToWorkbook(apply) {
    const el = document.getElementById('excelSyncResult');
    if (el) el.innerHTML = `<p style="color:var(--text-light)">${apply ? '⏳ Writing to Excel…' : '⏳ Checking what would be written…'}</p>`;

    let result;
    if (window.api && typeof window.api.syncExcel === 'function') {
        result = await window.api.syncExcel({ apply: !!apply });
    } else {
        try {
            const resp = await fetch('/api/excel/sync', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify({ apply: !!apply })
            });
            result = await resp.json();
        } catch (err) {
            result = { success: false, error: err.message };
        }
    }

    if (!el) return;
    if (!result || !result.success) {
        el.innerHTML = `<p style="color:var(--danger)">Excel sync failed: ${escapeHtml((result && result.error) || 'unknown error')}</p>`;
        return;
    }

    const modules = (result.data && result.data.modules) || {};
    const rows = Object.entries(modules).map(([id, r]) => {
        if (!r.success) return `<tr><td>${escapeHtml(id)}</td><td colspan="3" style="color:var(--danger)">${escapeHtml(r.error || 'failed')}</td></tr>`;
        return `<tr><td>${escapeHtml(r.label || id)}</td><td>${escapeHtml(r.sheet || '')}</td>`
            + `<td class="text-right">${r.matched || 0}</td><td class="text-right">${r.appended || 0}</td></tr>`;
    }).join('');

    el.innerHTML = `
        <p style="color:var(--success);margin:0 0 8px">
            ${apply ? '✅ Written' : '🔍 Preview only — nothing was written'}.
            Party_Ledger was not touched.
        </p>
        <table class="data-table" style="font-size:12px">
            <thead><tr><th>Module</th><th>Worksheet</th><th class="text-right">Rows updated</th><th class="text-right">Rows appended</th></tr></thead>
            <tbody>${rows}</tbody>
        </table>`;
}

window.importExcelFromFile = importExcelFromFile;
window.syncExcelToWorkbook = syncExcelToWorkbook;

// ============================================================
// CSV Import / Export UI
// ============================================================

let _csvTables = [];
let _csvImportResults = null;

/**
 * Route CSV data-exchange requests to the right backend:
 *   - Desktop (Electron): window.api IPC handlers
 *   - Web: fetch() to the server
 */
async function csvRequest(path, body) {
    if (window.api && typeof window.api.getCSVTables === 'function') {
        switch (path) {
            case '/api/data-csv/tables': return window.api.getCSVTables();
            case '/api/data-csv/sample': return window.api.getCSVSample(body && body.table);
            case '/api/data-csv/export': return window.api.exportCSV(body && body.table);
            case '/api/data-csv/import': return window.api.importCSV(body && body.table, body && body.csv);
            case '/api/data-csv/export-all': return window.api.exportAllCSV();
            default: return { success: false, error: 'Unknown CSV endpoint' };
        }
    }
    const resp = await fetch(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body || {})
    });
    return resp.json();
}

async function renderCSVSection() {
    const container = document.getElementById('csvSection');
    if (!container) return;

    container.innerHTML = '<p style="color:var(--text-light);font-size:13px;padding:12px">Loading CSV tools...</p>';

    // Fetch all tables
    const tablesResult = await csvRequest('/api/data-csv/tables', {});

    if (!tablesResult.success) {
        container.innerHTML = `<p style="color:var(--danger);font-size:13px">Error: ${escapeHtml(tablesResult.error)}</p>`;
        return;
    }

    _csvTables = tablesResult.data || [];

    if (_csvTables.length === 0) {
        container.innerHTML = '<p style="color:var(--text-light);font-size:13px">No tables available for CSV export/import.</p>';
        return;
    }

    // Import results (if any from previous import)
    let importResultsHtml = '';
    if (_csvImportResults) {
        importResultsHtml = renderImportResults(_csvImportResults);
        _csvImportResults = null;
    }

    // Build table selector grid
    let tablesHtml = '';
    for (const t of _csvTables) {
        tablesHtml += `
            <div class="csv-table-card" style="border:1px solid var(--border);border-radius:var(--radius-sm);padding:12px;background:var(--bg)">
                <div style="font-size:13px;font-weight:600;margin-bottom:4px">${escapeHtml(t.displayName)}</div>
                <div style="font-size:11px;color:var(--text-light);margin-bottom:10px">${escapeHtml(t.description || '')}</div>
                <div style="font-size:11px;color:var(--text-light);margin-bottom:8px">
                    <code style="background:var(--bg-dark);padding:1px 6px;border-radius:3px;font-size:11px">${t.table}</code>
                    · ${t.columns.length} columns
                </div>
                <div style="display:flex;gap:6px;flex-wrap:wrap">
                    <button class="btn btn-secondary btn-sm" onclick="downloadSampleCSV('${t.table}')" style="font-size:11px;padding:4px 10px">⬇ Sample</button>
                    <button class="btn btn-primary btn-sm" onclick="exportTableCSV('${t.table}')" style="font-size:11px;padding:4px 10px">📤 Export</button>
                    <button class="btn btn-success btn-sm" onclick="document.getElementById('csvUpload_${t.table}').click()" style="font-size:11px;padding:4px 10px">📥 Import</button>
                    <input type="file" id="csvUpload_${t.table}" accept=".csv" style="display:none" onchange="importCSVFile('${t.table}', this)">
                </div>
            </div>
        `;
    }

    container.innerHTML = `
        <div style="margin-bottom:12px;display:flex;gap:8px;align-items:center;flex-wrap:wrap">
            <button class="btn btn-primary" onclick="exportAllTablesCSV()" style="font-size:12px">📤 Export All Tables</button>
            <span style="font-size:12px;color:var(--text-light)">
                ${_csvTables.length} tables available
            </span>
        </div>
        <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:10px">
            ${tablesHtml}
        </div>
        ${importResultsHtml}
        <div style="margin-top:12px;padding:12px;background:var(--bg);border-radius:var(--radius-sm);font-size:12px;color:var(--text-light);line-height:1.6">
            <strong>📖 How to use:</strong><br>
            1. Click <strong>Sample</strong> to download a template CSV with column headers and example data<br>
            2. Fill in your data in the CSV file (use a spreadsheet app like Excel or Google Sheets)<br>
            3. Click <strong>Import</strong> to upload and import your completed CSV file<br>
            4. Use <strong>Export</strong> to download all existing data from a table as CSV<br>
            <br>
            ⚠️ <strong>Important:</strong> Fields marked with * in the header are required.<br>
            &nbsp;&nbsp;&nbsp;Leave ID as empty for new records (auto-assigned). Include ID to update existing records.<br>
            &nbsp;&nbsp;&nbsp;Date format: YYYY-MM-DD (e.g., 2024-01-15).
        </div>
    `;
}

function renderImportResults(results) {
    if (!results) return '';
    const { success, count, errors, displayName } = results;
    const errorCount = errors ? errors.length : 0;

    let errorHtml = '';
    if (errors && errors.length > 0) {
        errorHtml = `
            <div style="margin-top:8px;padding:8px 12px;background:#fef2f2;border:1px solid #fecaca;border-radius:6px">
                <div style="font-size:12px;font-weight:600;color:#dc2626;margin-bottom:4px">⚠️ ${errors.length} issue(s):</div>
                <ul style="margin:0;padding-left:16px;font-size:11px;color:#dc2626">
                    ${errors.map(e => `<li>${escapeHtml(e)}</li>`).join('')}
                </ul>
            </div>
        `;
    }

    return `
        <div style="margin-top:12px;padding:12px 16px;background:${success ? '#f0fdf4' : '#fef2f2'};border:1px solid ${success ? '#bbf7d0' : '#fecaca'};border-radius:var(--radius-sm)">
            <div style="font-size:13px;font-weight:600;color:${success ? '#16a34a' : '#dc2626'}">
                ${success ? '✅' : '❌'} Import Result — ${escapeHtml(displayName || '')}
            </div>
            <div style="font-size:12px;color:${success ? '#15803d' : '#dc2626'};margin-top:4px">
                ${success 
                    ? `Successfully imported <strong>${count}</strong> record(s).` 
                    : `<strong>${count}</strong> record(s) imported with errors.`
                }
                ${errorCount > 0 ? ` (${errorCount} error(s))` : ''}
            </div>
            ${errorHtml}
        </div>
    `;
}

async function downloadSampleCSV(tableName) {
    try {
        const result = await csvRequest('/api/data-csv/sample', { table: tableName });

        if (!result.success) {
            showToast(`Error: ${result.error}`, 'error');
            return;
        }

        const csv = result.data;
        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${tableName}_sample.csv`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        showToast(`✅ Sample CSV for '${tableName}' downloaded`, 'success');
    } catch (err) {
        showToast(`Download failed: ${err.message}`, 'error');
    }
}

async function exportTableCSV(tableName) {
    try {
        const result = await csvRequest('/api/data-csv/export', { table: tableName });

        if (!result.success) {
            showToast(`Error: ${result.error}`, 'error');
            return;
        }

        const csv = result.data;
        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${tableName}_export.csv`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        showToast(`✅ Data exported from '${tableName}'`, 'success');
    } catch (err) {
        showToast(`Export failed: ${err.message}`, 'error');
    }
}

async function importCSVFile(tableName, fileInput) {
    const file = fileInput.files[0];
    if (!file) return;

    // Reset file input so the same file can be re-imported
    fileInput.value = '';

    const reader = new FileReader();
    reader.onload = async function(e) {
        const csvContent = e.target.result;
        
        showToast(`⏳ Importing ${file.name}...`, 'info');
        
        try {
            const result = await csvRequest('/api/data-csv/import', { table: tableName, csv: csvContent });

            // Store results for display
            _csvImportResults = result;
            
            // Re-render CSV section to show results
            renderCSVSection();
            
            if (result.success) {
                showToast(`✅ ${result.count} record(s) imported into '${tableName}'`, 'success');
            } else if (result.count > 0) {
                showToast(`⚠️ ${result.count} record(s) imported with ${result.errors ? result.errors.length : 0} error(s)`, 'warning');
            } else {
                showToast(`❌ Import failed: ${result.error}`, 'error');
            }
        } catch (err) {
            showToast(`Import failed: ${err.message}`, 'error');
        }
    };
    reader.readAsText(file);
}

// Cache for export-all data so downloadSingleCSV can use it without re-fetching
let _exportAllCache = null;

async function exportAllTablesCSV() {
    showToast('⏳ Exporting all tables...', 'info');
    
    try {
        const result = await csvRequest('/api/data-csv/export-all', {});

        if (!result.success || !result.data) {
            showToast(`Export failed: ${result.error || 'No data returned'}`, 'error');
            return;
        }

        const files = result.data;
        _exportAllCache = files; // Cache for downloadSingleCSV
        const fileCount = Object.keys(files).length;

        // Show a summary modal instead of triggering 21 downloads
        const fileList = Object.keys(files).map((f, i) => 
            `<tr><td style="padding:4px 8px;font-size:12px">${i + 1}.</td><td style="padding:4px 8px;font-family:monospace;font-size:12px">${escapeHtml(f)}</td><td style="padding:4px 8px;font-size:12px;text-align:right">${(files[f].length / 1024).toFixed(1)} KB</td><td style="padding:4px 8px"><button class="btn btn-primary btn-sm" onclick="downloadSingleCSV('${escapeHtml(f)}', this)" style="font-size:11px;padding:2px 8px">⬇</button></td></tr>`
        ).join('');
        
        showModal(`
            <div class="modal-header">
                <h2>📤 Export All Tables</h2>
                <button class="close-btn" onclick="closeModal(); _exportAllCache=null;">&times;</button>
            </div>
            <div class="modal-body" style="min-width:500px;max-height:60vh;overflow-y:auto">
                <p style="font-size:13px;color:var(--text-light);margin-bottom:12px">
                    <strong>${fileCount}</strong> CSV files generated. Click each download button to save individually.
                </p>
                <table style="width:100%;border-collapse:collapse">
                    <thead>
                        <tr style="border-bottom:2px solid var(--border)">
                            <th style="padding:4px 8px;text-align:left;font-size:11px;color:var(--text-light)">#</th>
                            <th style="padding:4px 8px;text-align:left;font-size:11px;color:var(--text-light)">Filename</th>
                            <th style="padding:4px 8px;text-align:right;font-size:11px;color:var(--text-light)">Size</th>
                            <th style="padding:4px 8px;font-size:11px;color:var(--text-light)">Download</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${fileList}
                    </tbody>
                </table>
                <p style="font-size:11px;color:var(--text-light);margin-top:12px">
                    💡 Tip: You can also download individual table CSVs from the cards above.
                </p>
            </div>
        `);
    } catch (err) {
        showToast(`Export failed: ${err.message}`, 'error');
    }
}

async function downloadSingleCSV(filename, btnEl) {
    if (btnEl) {
        btnEl.disabled = true;
        btnEl.textContent = '⏳';
    }
    try {
        // Use cached data if available from export-all
        let csvData = _exportAllCache ? _exportAllCache[filename] : null;
        
        if (!csvData) {
            // Fallback: fetch from server
            const tableName = filename.replace(/\.csv$/, '');
            const result = await csvRequest('/api/data-csv/export', { table: tableName });

            if (!result.success || !result.data) {
                showToast(`Download failed: ${result.error || 'No data'}`, 'error');
                return;
            }
            csvData = result.data;
        }

        const blob = new Blob([csvData], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        showToast(`⬇ Downloaded: ${filename}`, 'success');
    } catch (err) {
        showToast(`Download failed: ${err.message}`, 'error');
    } finally {
        if (btnEl) {
            btnEl.disabled = false;
            btnEl.textContent = '⬇';
        }
    }
}

// Make CSV functions globally accessible
window.renderCSVSection = renderCSVSection;
window.downloadSampleCSV = downloadSampleCSV;
window.exportTableCSV = exportTableCSV;
window.importCSVFile = importCSVFile;
window.exportAllTablesCSV = exportAllTablesCSV;
window.downloadSingleCSV = downloadSingleCSV;

// ============================================================
// Units & Conversions (Settings → Units)
// ============================================================
// One vocabulary (`units`) and, per product, the three units it is bought,
// sold and stocked in. A conversion factor is only needed where a unit
// differs from the product's stock unit and is not a metric sibling
// (L↔ml, kg↔g). Historical lines keep the unit they were entered in.

function buildUnitsCard() {
    return `
        <div class="card" style="max-width:1100px;margin-top:20px">
            <div class="card-header">
                <h2>⚖️ Units &amp; Conversions</h2>
            </div>
            <div class="settings-section">
                <p style="font-size:13px;color:var(--text-light);margin:0 0 12px">
                    Every product stores stock in one <strong>stock unit</strong>. Purchases and sales may use a
                    different unit; where they do, the factor says how many stock units one such unit contains
                    (e.g. 1 box = 12 pcs). Litres and kilograms are never assumed to be equal. Changing a unit
                    affects <strong>future</strong> entries only — past transactions keep the unit and quantity they were saved with.
                </p>
                <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px">
                    <button class="btn btn-primary btn-sm" onclick="showUnitForm()">➕ Add Unit</button>
                    <button class="btn btn-secondary btn-sm" onclick="loadUnitsPanel()">🔄 Refresh</button>
                </div>
                <div id="unitFormWrap" style="display:none;background:var(--bg);border-radius:8px;padding:12px;margin-bottom:14px">
                    <div class="form-row">
                        <div class="form-group">
                            <label>Code (stored on every transaction)</label>
                            <input type="text" class="form-control" id="unitFormCode" maxlength="12" placeholder="e.g. tin">
                        </div>
                        <div class="form-group">
                            <label>Name</label>
                            <input type="text" class="form-control" id="unitFormName" placeholder="e.g. Tin">
                        </div>
                        <div class="form-group">
                            <label>Kind</label>
                            <select class="form-control" id="unitFormKind">
                                <option value="other">Other</option>
                                <option value="volume">Volume (L, ml)</option>
                                <option value="mass">Mass (kg, g)</option>
                                <option value="count">Count (pcs, packet, box)</option>
                            </select>
                        </div>
                    </div>
                    <div style="display:flex;gap:8px">
                        <button class="btn btn-primary btn-sm" onclick="saveUnitForm()">💾 Save Unit</button>
                        <button class="btn btn-secondary btn-sm" onclick="hideUnitForm()">Cancel</button>
                    </div>
                </div>

                <h3 style="font-size:14px;margin:0 0 6px">Units</h3>
                <div style="overflow-x:auto">
                    <table class="data-table" style="width:100%;font-size:13px">
                        <thead><tr><th>Code</th><th>Name</th><th>Kind</th><th>Used by</th><th>Status</th><th></th></tr></thead>
                        <tbody id="unitsTableBody"><tr><td colspan="6" style="color:var(--text-light)">Loading units...</td></tr></tbody>
                    </table>
                </div>

                <h3 style="font-size:14px;margin:20px 0 6px">Product units</h3>
                <p style="font-size:12px;color:var(--text-light);margin:0 0 8px">
                    “1 unit = … stock units” is only used when the purchase or sales unit differs from the stock unit.
                </p>
                <div style="overflow-x:auto">
                    <table class="data-table" style="width:100%;font-size:13px">
                        <thead>
                            <tr>
                                <th>Product</th>
                                <th>Purchase unit</th><th>1 unit = … stock units</th>
                                <th>Sales unit</th><th>1 unit = … stock units</th>
                                <th>Stock unit</th><th>Decimals</th><th></th>
                            </tr>
                        </thead>
                        <tbody id="productUnitsBody"><tr><td colspan="8" style="color:var(--text-light)">Loading products...</td></tr></tbody>
                    </table>
                </div>
            </div>
        </div>
    `;
}

let _unitsCache = null;
async function loadUnitsPanel() {
    const unitsBody = document.getElementById('unitsTableBody');
    const productsBody = document.getElementById('productUnitsBody');
    if (!unitsBody || !productsBody) return;
    try {
        const [unitsRes, productsRes] = await Promise.all([
            window.api.getUnits({}),
            window.api.getProductUnitSettings({})
        ]);
        const units = unitsRes.success ? unitsRes.data : [];
        const products = productsRes.success ? productsRes.data : [];
        _unitsCache = units;
        window.__UNITS = units;

        unitsBody.innerHTML = units.length ? units.map(u => `
            <tr>
                <td><strong>${escapeHtml(u.code)}</strong></td>
                <td>${escapeHtml(u.name)}</td>
                <td>${escapeHtml(u.kind)}</td>
                <td style="color:var(--text-light)">${u.products_used != null ? u.products_used : ''}</td>
                <td>${u.active ? '<span style="color:var(--success)">Active</span>' : '<span style="color:var(--text-light)">Inactive</span>'}</td>
                <td style="white-space:nowrap">
                    <button class="btn btn-secondary btn-sm" onclick="renameUnit('${escapeHtml(u.code)}')">✏️ Rename</button>
                    ${u.is_system ? '<span style="font-size:11px;color:var(--text-light)">standard</span>'
                        : (u.active ? `<button class="btn btn-secondary btn-sm" onclick="deactivateUnitRow('${escapeHtml(u.code)}')">Deactivate</button>` : '')}
                </td>
            </tr>`).join('') : '<tr><td colspan="6" style="color:var(--text-light)">No units</td></tr>';

        const unitOptions = (selected) => units.filter(u => u.active || u.code === selected)
            .map(u => `<option value="${escapeHtml(u.code)}" ${u.code === selected ? 'selected' : ''}>${escapeHtml(u.code)} — ${escapeHtml(u.name)}</option>`).join('');

        productsBody.innerHTML = products.length ? products.map(p => `
            <tr data-product-row="${p.id}">
                <td><strong>${escapeHtml(p.name)}</strong>${p.active ? '' : ' <span style="color:var(--text-light)">(archived)</span>'}</td>
                <td><select class="form-control pu" style="font-size:12px;min-width:110px">${unitOptions(p.purchase_unit)}</select></td>
                <td><input type="number" class="form-control pfac" value="${p.purchase_factor}" min="0" step="0.001" style="font-size:12px;width:90px"></td>
                <td><select class="form-control su" style="font-size:12px;min-width:110px">${unitOptions(p.sales_unit)}</select></td>
                <td><input type="number" class="form-control sfac" value="${p.sales_factor}" min="0" step="0.001" style="font-size:12px;width:90px"></td>
                <td><select class="form-control stu" style="font-size:12px;min-width:110px">${unitOptions(p.stock_unit)}</select></td>
                <td><input type="number" class="form-control dp" value="${p.decimal_precision}" min="0" max="4" step="1" style="font-size:12px;width:64px"></td>
                <td><button class="btn btn-primary btn-sm" onclick="saveProductUnitsRow(${p.id})">💾</button></td>
            </tr>`).join('') : '<tr><td colspan="8" style="color:var(--text-light)">No products</td></tr>';
    } catch (e) {
        unitsBody.innerHTML = `<tr><td colspan="6" style="color:var(--danger)">${escapeHtml(e.message)}</td></tr>`;
    }
}

function showUnitForm() {
    const wrap = document.getElementById('unitFormWrap');
    if (!wrap) return;
    wrap.style.display = 'block';
    document.getElementById('unitFormCode').value = '';
    document.getElementById('unitFormName').value = '';
    document.getElementById('unitFormCode').focus();
}
function hideUnitForm() {
    const wrap = document.getElementById('unitFormWrap');
    if (wrap) wrap.style.display = 'none';
}

async function saveUnitForm() {
    const code = (document.getElementById('unitFormCode').value || '').trim();
    const name = (document.getElementById('unitFormName').value || '').trim();
    const kind = document.getElementById('unitFormKind').value;
    if (!code) { showToast('Unit code is required', 'error'); return; }
    const res = await window.api.saveUnit({ code, name, kind });
    if (res.success) {
        showToast(`Unit ${code} saved`);
        hideUnitForm();
        loadUnitsPanel();
    } else {
        showToast(`Error: ${res.error}`, 'error');
    }
}

async function renameUnit(code) {
    const unit = (_unitsCache || []).find(u => u.code === code);
    const name = prompt(`Display name for ${code}:`, unit ? unit.name : code);
    if (name == null) return;
    const res = await window.api.saveUnit({ code, name });
    if (res.success) { showToast('Unit renamed'); loadUnitsPanel(); }
    else showToast(`Error: ${res.error}`, 'error');
}

async function deactivateUnitRow(code) {
    if (!confirm(`Deactivate unit “${code}”? Existing transactions keep it; it just stops appearing in pickers.`)) return;
    const res = await window.api.deactivateUnit(code);
    if (res.success) { showToast('Unit deactivated'); loadUnitsPanel(); }
    else showToast(res.error || 'Could not deactivate', 'error');
}

/**
 * Save one product's unit settings. Changing a unit that existing lines use
 * asks for confirmation first; history is never rewritten.
 */
async function saveProductUnitsRow(productId) {
    const row = document.querySelector(`[data-product-row="${productId}"]`);
    if (!row) return;
    const got = await window.api.getProduct(productId);
    if (!got.success || !got.data) { showToast('Product not found', 'error'); return; }
    const p = got.data;
    const num = (sel, dflt) => {
        const v = parseFloat(row.querySelector(sel).value);
        return isFinite(v) ? v : dflt;
    };
    const payload = {
        ...p,
        purchase_unit: row.querySelector('.pu').value,
        purchase_factor: num('.pfac', 1),
        sales_unit: row.querySelector('.su').value,
        sales_factor: num('.sfac', 1),
        stock_unit: row.querySelector('.stu').value,
        decimal_precision: Math.round(num('.dp', 2))
    };
    let res = await window.api.saveProduct(payload);
    if (!res.success && /UNIT_CHANGE_CONFIRM_REQUIRED/.test(String(res.error || ''))) {
        const n = (String(res.error).match(/:(\d+)/) || [])[1] || '';
        const ok = confirm(
            `This product is used by ${n} existing transaction line(s).\n\n` +
            `The new unit settings apply to FUTURE entries only — every past line keeps the unit, quantity and rate it was saved with, and stock is not re-converted.\n\nContinue?`
        );
        if (!ok) return;
        res = await window.api.saveProduct({ ...payload, confirm_unit_change: true });
    }
    if (res.success) {
        showToast('Unit settings saved');
        loadUnitsPanel();
        if (typeof clearSettingsCache === 'function') clearSettingsCache();
    } else {
        showToast(`Error: ${res.error}`, 'error');
    }
}

/** Active units for entry screens (cached per page load). */
async function getUnitsForEntry() {
    if (window.__ACTIVE_UNITS) return window.__ACTIVE_UNITS;
    try {
        const res = await window.api.getUnits({ active_only: true });
        window.__ACTIVE_UNITS = res.success ? res.data : [];
    } catch (e) { window.__ACTIVE_UNITS = []; }
    return window.__ACTIVE_UNITS || [];
}

window.buildUnitsCard = buildUnitsCard;
window.loadUnitsPanel = loadUnitsPanel;
window.showUnitForm = showUnitForm;
window.hideUnitForm = hideUnitForm;
window.saveUnitForm = saveUnitForm;
window.renameUnit = renameUnit;
window.deactivateUnitRow = deactivateUnitRow;
window.saveProductUnitsRow = saveProductUnitsRow;
window.getUnitsForEntry = getUnitsForEntry;
