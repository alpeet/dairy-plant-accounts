const { app, BrowserWindow, ipcMain, dialog, Menu, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const { fileURLToPath } = require('url');

const ops = require('./shared/operations');
const auth = require('./shared/auth');
const dataCSV = require('./shared/data-csv');
const excelImport = require('./shared/excel-import');
const excelSync = require('./shared/excel-sync');
const { initDatabase, safeRun } = require('./shared/db');

let mainWindow;
let db = null;

// Currently logged-in desktop user (null = locked). Sessions are kept in memory
// only — every app launch requires a fresh login.
let currentUser = null;

// ============================================================
// Database initialization
// ============================================================

/**
 * Database directory — where the database + backups live.
 *
 * Priority:
 *   1. DB_DIR environment variable (custom setups)
 *   2. PORTABLE_EXECUTABLE_DIR — set automatically by the portable .exe build.
 *      Data is stored in a `data` folder NEXT TO the exe, so copying the folder
 *      (e.g. onto a USB stick) carries the database and backups with it.
 *   3. app.getPath('userData')/data — standard Electron user data (NSIS installs)
 *   4. path.join(__dirname, 'data') — project root (development mode)
 */
function getStorageMode() {
    if (process.env.DB_DIR) return 'custom (DB_DIR)';
    if (process.env.PORTABLE_EXECUTABLE_DIR) return 'portable';
    if (app.isPackaged) return 'desktop (packaged)';
    return 'development';
}

function getDbDir() {
    if (process.env.DB_DIR) return process.env.DB_DIR;
    if (process.env.PORTABLE_EXECUTABLE_DIR) {
        return path.join(process.env.PORTABLE_EXECUTABLE_DIR, 'data');
    }
    if (app.isPackaged) {
        return path.join(app.getPath('userData'), 'data');
    }
    return path.join(__dirname, 'data');
}

/**
 * Which database file this process is using, and the other copies of the same
 * book that exist on this machine. A Fresh Start only ever clears the active
 * one, so the operator must be able to see if a second copy exists.
 */
function getStorageReport() {
    const storage = require('./shared/storage-location');
    return storage.report(storage.describe({ dir: getDbDir(), mode: getStorageMode() }));
}

/**
 * NOTE (§16 — installer purity): the installer intentionally does NOT bundle
 * Dairy_Accounts_Professional.xlsx or any business database. A new device
 * starts as a clean application: the admin creates/logs in, enters their own
 * company information (Settings → Business Settings) and imports their own
 * Excel workbook (Settings → Update Data from Excel). The previous business's
 * data lives only in the Fresh Start backup file (DairyAccounts_Backup_*.dab).
 */
function importBundledExcelData(dbDir) {
    // Intentionally a no-op: nothing business-related ships inside the app.
}

function initAppDatabase() {
    const dbDir = getDbDir();

    // Ensure dbDir exists
    if (!fs.existsSync(dbDir)) {
        fs.mkdirSync(dbDir, { recursive: true });
    }

    db = initDatabase(dbDir, 'dairy-plant.db');
    console.log('Desktop app - using database at:', path.join(dbDir, 'dairy-plant.db'));

    // Say it out loud when a second copy of the book exists: a Fresh Start in
    // this window does not clear the other file, and that is what made a reset
    // look like it had been undone after a restart.
    try {
        const storage = getStorageReport();
        if (storage.multiple_copies) {
            console.warn('  ⚠️  Another copy of the database exists on this machine:');
            for (const c of storage.other_copies) console.warn(`      · ${c.db_path}`);
            console.warn('      Settings → Data Location shows which file this window is using.');
        }
    } catch (e) { /* diagnostics must never stop the app starting */ }

    // Pre-load business data on first run
    importBundledExcelData(dbDir);

    return path.join(dbDir, 'dairy-plant.db');
}

// ============================================================
// Desktop authentication (in-memory session + login throttle)
// ============================================================

// Brute-force throttle (in-memory, per username) — mirrors the web server
const loginThrottle = new Map();
const MAX_LOGIN_ATTEMPTS = 5;
const LOGIN_THROTTLE_MS = 15 * 60 * 1000; // 15 minutes

function recordLoginAttempt(username, success) {
    const key = (username || '').toLowerCase();
    if (!key) return;
    if (success) { loginThrottle.delete(key); return; }
    const now = Date.now();
    const rec = loginThrottle.get(key) || { count: 0, first: now };
    rec.count += 1;
    loginThrottle.set(key, rec);
}

function isLoginThrottled(username) {
    const key = (username || '').toLowerCase();
    const rec = loginThrottle.get(key);
    if (!rec) return false;
    if (Date.now() - rec.first > LOGIN_THROTTLE_MS) { loginThrottle.delete(key); return false; }
    return rec.count >= MAX_LOGIN_ATTEMPTS;
}

function remainingAttempts(username) {
    const key = (username || '').toLowerCase();
    const rec = loginThrottle.get(key);
    return rec ? Math.max(0, MAX_LOGIN_ATTEMPTS - rec.count) : MAX_LOGIN_ATTEMPTS;
}

/**
 * Wrap a database IPC handler so it is only reachable after login.
 * This is the desktop equivalent of the web server's requireAuth() middleware.
 */
// Role hierarchy mirrors the web server. Reads are open to every signed-in
// role (including the read-only 'viewer'); writes and privileged calls are
// checked here in the main process, never only in the renderer UI.
const ROLE_LEVEL = { viewer: 0, agent: 1, staff: 2, operator: 3, accountant: 4, admin: 5 };
function userHasRole(user, minRole) {
    return !!user && (ROLE_LEVEL[user.role] || 0) >= (ROLE_LEVEL[minRole] || 0);
}

// Channels that need more than the default. Everything else that mutates data
// defaults to 'operator'; read verbs default to 'viewer'.
function requiredRoleForChannel(channel) {
    const explicit = {
        'db:settings:save': 'admin',
        'db:cleanup:security-code': 'admin',
        'db:cleanup:perform': 'admin',
        'db:fresh-start:backup-save-as': 'admin',
        'db:backup': 'admin',
        'db:backup:delete': 'admin',
        'db:backup:download': 'admin',
        'db:restore': 'admin',
        'db:restore:from-file': 'admin',
        'excel:import-file': 'admin',
        'excel:sync': 'admin',
        'data-csv:import': 'admin',
        'db:partners:capital-list': 'accountant',
        'db:partners:capital-get': 'accountant',
        'db:partners:capital-save': 'accountant',
        'db:partners:capital-delete': 'accountant',
        'db:partners:statement': 'accountant',
        'db:partners:with-balance': 'accountant',
        'db:audit:logs': 'accountant',
        'db:integrity:run': 'accountant',
        'db:pdc:clear': 'accountant',
        'db:pdc:bounce': 'accountant',
        'db:pdc:cancel': 'accountant',
        'db:pdc:delete': 'admin',
        'db:lab:settings-save': 'admin',
        'db:prod-settings:overheads-delete': 'admin',
        'db:prod-settings:yields-delete': 'admin',
        'db:costing:opening-lots': 'admin',
        'db:bank:statement-pick': 'operator',
        'db:bank:statement-preview': 'operator',
        'db:bank:statement-commit': 'operator',
        'db:period-locks:add': 'admin',
        'db:period-locks:lift': 'admin',
        'db:journal:accounts:list': 'staff',
        'db:journal:accounts:save': 'accountant',
        'db:journal:accounts:delete': 'admin',
        'db:journal:list': 'staff',
        'db:journal:register': 'staff',
        'db:journal:get': 'staff',
        'db:journal:account-ledger': 'staff',
        'db:journal:save': 'accountant',
        'db:journal:approve': 'accountant',
        'db:journal:return': 'accountant',
        'db:journal:post': 'accountant',
        'db:journal:cancel': 'accountant',
        'db:journal:reverse': 'accountant'
    };
    if (explicit[channel]) return explicit[channel];
    // Read-only channels: get/list/statement/report/etc. stay available to viewer.
    const writeVerb = /:(save|delete|add|update|adjust|save-bulk|commit|preview|run|confirm|close|reverse|match|class|post|reconcile|transfer|status|deactivate|assign|merge|record|write-off|lot-cutover|send|retry-refresh|refresh-status|import|export|print|backup|restore|cleanup|seed|allocate|deposit|clear|bounce|cancel|save-as|-save|-delete)$/;
    const parts = channel.split(':');
    // Handle names like db:bank:statement-commit / db:lab:sample-save / db:partners:capital-save
    if (/(save|delete|commit|confirm|close|reverse|record-wastage|write-off|lot-cutover|post-batch|draw|send-invoice|change-password|allocate|adjust|merge|assign|deactivate|seed)/.test(channel)) return 'operator';
    if (/^export:/.test(channel)) return 'operator';
    if (/^print:/.test(channel)) return 'viewer';
    if (channel === 'data-csv:export-all') return 'operator';
    if (writeVerb.test(channel)) return 'operator';
    if (parts[0] === 'db' && /:(preview|suggest|calculate|classify|resolve|effective|run|preview-batch)/.test(channel)) return 'viewer';
    return 'viewer';
}

function authHandle(channel, fn) {
    ipcMain.handle(channel, async (event, ...args) => {
        if (!currentUser || !db) {
            return { success: false, error: 'Not authenticated. Please login.' };
        }
        // Re-read the live user on every call: a deleted or disabled account
        // must lose access immediately, not keep an in-memory session forever.
        let live = null;
        try {
            live = db.prepare('SELECT id, username, role, is_active FROM users WHERE id = ?').get(currentUser.id);
        } catch (e) { live = null; }
        if (!live || live.is_active === 0) {
            currentUser = null;
            return { success: false, error: 'Session invalid. Please login again.' };
        }
        currentUser = { id: live.id, username: live.username, role: live.role };
        const minRole = requiredRoleForChannel(channel);
        if (!userHasRole(currentUser, minRole)) {
            return { success: false, error: `Access denied. Requires '${minRole}' role or higher.` };
        }
        return fn(event, ...args);
    });
}

function isAdmin() {
    return !!currentUser && currentUser.role === 'admin';
}

// ============================================================
// Auto-backup (hourly, local)
// ============================================================

let autoBackupTimer = null;
let lastBackupTime = 0;
const AUTO_BACKUP_INTERVAL_MS = 60 * 60 * 1000; // every 60 minutes
const MIN_BACKUP_GAP_MS = 30 * 60 * 1000;        // don't create two backups within 30 min

function createBackupNow(silent = false) {
    if (!db) return null;
    const dbPath = path.join(getDbDir(), 'dairy-plant.db');
    const now = Date.now();
    if (now - lastBackupTime < MIN_BACKUP_GAP_MS) return null;
    try {
        const result = ops.backupDatabase(dbPath, db); // WAL-safe (checkpoints first)
        lastBackupTime = now;
        if (!silent) {
            console.log(`  💾 Backup created: ${result.filename} (${ops.formatFileSize(result.size)})`);
        }
        return result;
    } catch (e) {
        console.error('  ❌ Backup failed:', e.message);
        return null;
    }
}

function startAutoBackup() {
    if (autoBackupTimer) return;
    autoBackupTimer = setInterval(() => {
        // Only auto-backup while someone is logged in (avoids backing up an idle screen)
        if (!currentUser || !db) return;
        const result = createBackupNow();
        if (result) {
            console.log(`  ⏰ Auto-backup: ${result.filename} (${ops.formatFileSize(result.size)})`);
        }
    }, AUTO_BACKUP_INTERVAL_MS);
    console.log('  ⏰ Auto-backup active (every 60 minutes, stored locally)');
}

// ============================================================
// Window state persistence
// ============================================================

const STATE_FILE = path.join(app.getPath('userData'), 'window-state.json');

function loadWindowState() {
    try {
        if (fs.existsSync(STATE_FILE)) {
            const data = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
            return data;
        }
    } catch (e) {
        // Ignore corrupted state
    }
    return {};
}

let saveWindowStateDebounceTimer = null;

function saveWindowState() {
    if (!mainWindow) return;
    if (saveWindowStateDebounceTimer) {
        clearTimeout(saveWindowStateDebounceTimer);
    }
    saveWindowStateDebounceTimer = setTimeout(() => {
        try {
            const bounds = mainWindow.getBounds();
            const maximized = mainWindow.isMaximized();
            fs.writeFileSync(STATE_FILE, JSON.stringify({ ...bounds, maximized }));
        } catch (e) {
            // Ignore
        }
        saveWindowStateDebounceTimer = null;
    }, 300);
}

// ============================================================
// Application menu
// ============================================================

/** Numeric-ish version compare: <0 a older, 0 equal, >0 a newer. */
function compareVersions(a, b) {
    const pa = String(a).split('.').map(n => parseInt(n, 10) || 0);
    const pb = String(b).split('.').map(n => parseInt(n, 10) || 0);
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
        const d = (pa[i] || 0) - (pb[i] || 0);
        if (d !== 0) return d;
    }
    return 0;
}

/**
 * Help → Check for Updates…
 * Compares the installed version with the latest GitHub release and offers to
 * open the release page. Notify-only — never downloads or installs silently.
 */
function checkForUpdates() {
    const https = require('https');
    const current = app.getVersion();
    const RELEASES_URL = 'https://api.github.com/repos/alpeet/dairy-plant-accounts/releases/latest';
    const RELEASES_PAGE = 'https://github.com/alpeet/dairy-plant-accounts/releases';
    const show = (opts) => (mainWindow ? dialog.showMessageBox(mainWindow, opts) : dialog.showMessageBox(opts));
    const failed = (reason) => show({
        type: 'warning',
        title: 'Update Check Failed',
        message: 'Could not check for updates.',
        detail: `${reason}\n\nCheck your internet connection and try again.\nInstalled version: ${current}`
    });

    const req = https.get(RELEASES_URL, {
        headers: { 'User-Agent': 'prarambha-accounting/' + current, Accept: 'application/vnd.github+json' },
        timeout: 8000
    }, (res) => {
        let body = '';
        res.on('data', (c) => { body += c; });
        res.on('end', () => {
            try {
                if (res.statusCode !== 200) throw new Error(`GitHub API returned HTTP ${res.statusCode}`);
                const json = JSON.parse(body);
                const latest = String(json.tag_name || '').replace(/^v/i, '');
                if (!latest) throw new Error('No release tag found');
                if (compareVersions(latest, current) > 0) {
                    show({
                        type: 'info',
                        title: 'Update Available',
                        message: `Version ${latest} is available`,
                        detail: `You are running version ${current}.\n\nOpen the release page to download the new installer.`,
                        buttons: ['Open Release Page', 'Later'],
                        defaultId: 0, cancelId: 1
                    }).then((r) => { if (r.response === 0) shell.openExternal(json.html_url || RELEASES_PAGE); });
                } else {
                    show({
                        type: 'info',
                        title: 'You are up to date',
                        message: 'No updates available.',
                        detail: `Installed version: ${current}\nLatest release: ${latest}`
                    });
                }
            } catch (e) { failed(e.message); }
        });
    });
    req.on('timeout', () => req.destroy(new Error('Request timed out')));
    req.on('error', (e) => failed(e.message));
}

function buildAppMenu() {
    const isMac = process.platform === 'darwin';

    const template = [
        // macOS app menu
        ...(isMac ? [{
            label: app.name,
            submenu: [
                { role: 'about' },
                { type: 'separator' },
                { role: 'services' },
                { type: 'separator' },
                { role: 'hide' },
                { role: 'hideOthers' },
                { role: 'unhide' },
                { type: 'separator' },
                { role: 'quit' }
            ]
        }] : []),

        // File
        {
            label: 'File',
            submenu: [
                {
                    label: 'Update Data from Excel…',
                    click: async () => {
                        if (!mainWindow) return;
                        if (!isAdmin()) {
                            await dialog.showMessageBox(mainWindow, {
                                type: 'info',
                                title: 'Update Data from Excel',
                                message: 'Administrator login required',
                                detail: 'Sign in as an administrator to update data from Excel.'
                            });
                            return;
                        }
                        try {
                            const started = await mainWindow.webContents.executeJavaScript(`(async () => {
                                if (typeof window.navigateTo !== 'function') return false;
                                window.navigateTo('settings');
                                for (let i = 0; i < 60; i++) {
                                    if (document.getElementById('excelImportResult') && typeof window.importExcelFromFile === 'function') break;
                                    await new Promise(r => setTimeout(r, 100));
                                }
                                if (!document.getElementById('excelImportResult')) return false;
                                if (typeof window.importExcelFromFile !== 'function') return false;
                                window.importExcelFromFile();
                                return true;
                            })()`);
                            if (!started) {
                                await dialog.showMessageBox(mainWindow, {
                                    type: 'info',
                                    title: 'Update Data from Excel',
                                    message: 'Settings page is not ready',
                                    detail: 'Open Settings, then select Update Data from Excel.'
                                });
                            }
                        } catch (err) {
                            await dialog.showMessageBox(mainWindow, {
                                type: 'error',
                                title: 'Update Data from Excel',
                                message: 'Could not open the Excel update screen',
                                detail: err && err.message ? err.message : String(err)
                            });
                        }
                    }
                },
                { type: 'separator' },
                {
                    label: 'Backup Database',
                    accelerator: 'CmdOrCtrl+Shift+B',
                    click: async () => {
                        if (mainWindow) {
                            mainWindow.webContents.executeJavaScript('window.api && window.api.backupDatabase ? window.api.backupDatabase() : null');
                        }
                    }
                },
                { type: 'separator' },
                {
                    label: 'Print…',
                    accelerator: 'CmdOrCtrl+P',
                    click: () => {
                        if (mainWindow) {
                            mainWindow.webContents.executeJavaScript('window.print ? window.print() : null');
                        }
                    }
                },
                { type: 'separator' },
                {
                    label: 'Lock / Logout',
                    accelerator: 'CmdOrCtrl+L',
                    click: () => {
                        if (mainWindow) {
                            mainWindow.webContents.executeJavaScript('window.logout && window.logout()');
                        }
                    }
                },
                { type: 'separator' },
                isMac ? { role: 'close' } : { role: 'quit' }
            ]
        },

        // Edit
        {
            label: 'Edit',
            submenu: [
                { role: 'undo' },
                { role: 'redo' },
                { type: 'separator' },
                { role: 'cut' },
                { role: 'copy' },
                { role: 'paste' },
                { role: 'selectAll' }
            ]
        },

        // View
        {
            label: 'View',
            submenu: [
                { role: 'reload' },
                ...(app.isPackaged ? [] : [{ role: 'toggleDevTools' }]),
                { type: 'separator' },
                { role: 'resetZoom' },
                { role: 'zoomIn' },
                { role: 'zoomOut' },
                { type: 'separator' },
                { role: 'togglefullscreen' }
            ]
        },

        // Window
        {
            label: 'Window',
            submenu: [
                { role: 'minimize' },
                { role: 'zoom' },
                ...(isMac ? [
                    { type: 'separator' },
                    { role: 'front' },
                    { type: 'separator' },
                    { role: 'window' }
                ] : [
                    { role: 'close' }
                ])
            ]
        },

        // Help
        {
            role: 'help',
            submenu: [
                {
                    label: 'User Manual',
                    click: () => {
                        if (mainWindow) {
                            mainWindow.webContents.executeJavaScript('window.navigateTo && window.navigateTo("user-manual")');
                        }
                    }
                },
                { type: 'separator' },
                {
                    label: 'Check for Updates…',
                    click: () => checkForUpdates()
                },
                {
                    label: 'About Prarambha Account & Stock Management',
                    click: () => {
                        dialog.showMessageBox(mainWindow, {
                            type: 'info',
                            title: 'About Prarambha Account & Stock Management',
                            message: 'Prarambha Account & Stock Management',
                            detail: `Version ${app.getVersion()}\n\nAccounts & Stock Management Software\nBuilt with Electron & SQLite\n\nDatabase location:\n${path.join(getDbDir(), 'dairy-plant.db')}`
                        });
                    }
                }
            ]
        }
    ];

    const menu = Menu.buildFromTemplate(template);
    Menu.setApplicationMenu(menu);
}

// ============================================================
// Create main window
// ============================================================
function createWindow() {
    const savedState = loadWindowState();

    mainWindow = new BrowserWindow({
        width: savedState.width || 1280,
        height: savedState.height || 800,
        x: savedState.x,
        y: savedState.y,
        minWidth: 1024,
        minHeight: 700,
        title: 'Prarambha Account & Stock Management',
        icon: path.join(__dirname, 'assets', 'icon.png'),
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true
        },
        show: false
    });

    // Always start at the login / first-run setup screen.
    // After a successful login the renderer navigates to index.html.
    mainWindow.loadFile(path.join(__dirname, 'renderer', 'login-electron.html'));

    // Restore maximized state
    if (savedState.maximized) {
        mainWindow.maximize();
    }

    mainWindow.once('ready-to-show', () => {
        mainWindow.show();
    });

    // Save window state on resize/move
    mainWindow.on('resize', saveWindowState);
    mainWindow.on('move', saveWindowState);
    mainWindow.on('maximize', saveWindowState);
    mainWindow.on('unmaximize', saveWindowState);

    // Open external links in the default browser, deny everything else.
    // Exception: the in-app print helper (renderer/js/utils.js printHTML) opens an
    // about:blank popup, writes the report HTML into it, and calls window.print().
    // Denying that popup broke printing in the desktop app ("Please allow pop-ups").
    mainWindow.webContents.setWindowOpenHandler(({ url }) => {
        if (!url || url === 'about:blank') {
            return {
                action: 'allow',
                overrideBrowserWindowOptions: {
                    webPreferences: {
                        contextIsolation: true,
                        nodeIntegration: false,
                        sandbox: false
                    }
                }
            };
        }
        if (url.startsWith('https://') || url.startsWith('http://')) {
            shell.openExternal(url);
        }
        return { action: 'deny' };
    });

    // Never allow the window to navigate away from our app pages. Only files
    // inside this application folder are allowed (not arbitrary file:// paths).
    const appRoot = path.resolve(__dirname);
    const appRootPrefix = appRoot + path.sep;
    mainWindow.webContents.on('will-navigate', (event, url) => {
        try {
            if (url.startsWith('file://')) {
                // Use fileURLToPath so Windows drive paths (file:///C:/...) resolve
                // correctly. A plain URL pathname keeps a leading slash and broke
                // the login → index.html redirect on Windows.
                const target = path.resolve(fileURLToPath(url));
                const inside = process.platform === 'win32'
                    ? target.toLowerCase().startsWith((appRootPrefix).toLowerCase()) || target.toLowerCase() === appRoot.toLowerCase()
                    : (target.startsWith(appRootPrefix) || target === appRoot);
                if (inside) return;
            }
        } catch (e) { /* fall through to deny */ }
        event.preventDefault();
    });

    if (process.env.NODE_ENV === 'development') {
        mainWindow.webContents.openDevTools();
    }
}

// ============================================================
// IPC Handlers — Authentication
// ============================================================

// auth:status — is a login required? is this the first run (setup needed)?
// --- App version (no auth required — shown on the login screen) ---
ipcMain.handle('app:version', () => app.getVersion());

ipcMain.handle('auth:status', async () => {
    const needsSetup = db ? auth.countUsers(db) === 0 : true;
    return {
        success: true,
        data: {
            authenticated: !!currentUser,
            needsSetup,
            user: currentUser
                ? { id: currentUser.id, username: currentUser.username, role: currentUser.role }
                : null
        }
    };
});

// auth:setup — first-run only: create the initial admin account (no defaults)
ipcMain.handle('auth:setup', async (event, { username, password } = {}) => {
    if (!db) return { success: false, error: 'Database not ready' };
    if (auth.countUsers(db) > 0) {
        return { success: false, error: 'Setup has already been completed.' };
    }
    if (!password || String(password).length < 8) {
        return { success: false, error: 'Password must be at least 8 characters.' };
    }
    const result = auth.createUser(db, { username, password, role: 'admin' });
    if (!result.success) return result;
    currentUser = { id: result.data.id, username: result.data.username, role: 'admin' };
    return {
        success: true,
        data: { username: currentUser.username, role: currentUser.role }
    };
});

// auth:login — verify credentials (with brute-force throttling)
ipcMain.handle('auth:login', async (event, { username, password } = {}) => {
    if (!db) return { success: false, error: 'Database not ready' };

    if (isLoginThrottled(username)) {
        const rec = loginThrottle.get((username || '').toLowerCase());
        const elapsed = rec ? Date.now() - rec.first : 0;
        const lockoutMinutes = Math.max(1, Math.ceil((LOGIN_THROTTLE_MS - elapsed) / 60000));
        return {
            success: false,
            error: 'Account temporarily locked due to too many failed attempts.',
            lockoutMinutes,
            remainingAttempts: 0
        };
    }

    const user = auth.getUserByUsername(db, username);
    if (user && user.is_active && auth.verifyPassword(password, user.password_hash)) {
        currentUser = { id: user.id, username: user.username, role: user.role };
        recordLoginAttempt(username, true);
        return {
            success: true,
            data: {
                username: user.username,
                role: user.role,
                mustChangePassword: auth.isDefaultPassword(user.password_hash)
            }
        };
    }

    recordLoginAttempt(username, false);
    const remaining = remainingAttempts(username);
    const errMsg = remaining <= 0
        ? 'Account locked. Too many failed attempts. Try again later.'
        : `Invalid username or password. ${remaining} attempt${remaining > 1 ? 's' : ''} remaining before temporary lockout.`;
    return { success: false, error: errMsg, remainingAttempts: remaining };
});

// auth:logout — clear the in-memory session
ipcMain.handle('auth:logout', async () => {
    currentUser = null;
    return { success: true, data: { message: 'Logged out' } };
});

// auth:me — current logged-in user
ipcMain.handle('auth:me', async () => {
    if (!currentUser) return { success: false, error: 'Not authenticated' };
    return {
        success: true,
        data: { id: currentUser.id, username: currentUser.username, role: currentUser.role }
    };
});

// auth:users:list — list all users (admin only)
ipcMain.handle('auth:users:list', async () => {
    if (!isAdmin()) return { success: false, error: 'Only admin can manage users' };
    return safeRun(() => auth.listUsers(db));
});

// auth:users:create — create a new user (admin only)
ipcMain.handle('auth:users:create', async (event, data) => {
    if (!isAdmin()) return { success: false, error: 'Only admin can create users' };
    return auth.createUser(db, data || {});
});

// auth:users:delete — delete a user (admin only; cannot delete self)
ipcMain.handle('auth:users:delete', async (event, id) => {
    if (!isAdmin()) return { success: false, error: 'Only admin can delete users' };
    return auth.deleteUser(db, id, currentUser.id);
});

// auth:users:change-password — change own password (any authenticated user)
ipcMain.handle('auth:users:change-password', async (event, { currentPassword, newPassword } = {}) => {
    if (!currentUser || !db) return { success: false, error: 'Not authenticated. Please login.' };
    return auth.changePassword(db, currentUser.id, currentPassword, newPassword);
});

// ============================================================
// IPC Handlers — Export to Daily Account Pro Excel
// ============================================================
const { exportToDailyAccountExcel } = require('./shared/export-daily-account');
const { exportStockStatementExcel } = require('./shared/export-stock-statement');
const { exportMonthlyReportExcel } = require('./shared/export-monthly-report');

authHandle('export:daily-account', async (event, { outputPath } = {}) => {
    if (!db) return { success: false, error: 'Database not ready' };
    const defaultPath = path.join(getDbDir(), 'Daily_Account_Professional_Export.xlsx');
    const savePath = outputPath || defaultPath;
    return exportToDailyAccountExcel(db, savePath);
});

// Excel-style stock statement (req 17) — same engine as the on-screen report.
// Purchase vs Sales report workbook — same filtered data as the screen/PDF.
authHandle('export:purchase-vs-sales', async (event, opts = {}) => {
    if (!db) return { success: false, error: 'Database not ready' };
    const { exportPurchaseVsSalesExcel } = require('./shared/export-purchase-vs-sales');
    const savePath = (opts && opts.outputPath) || path.join(getDbDir(), 'Purchase_vs_Sales_Export.xlsx');
    return exportPurchaseVsSalesExcel(db, savePath, opts || {});
});

authHandle('export:stock-statement', async (event, opts = {}) => {
    if (!db) return { success: false, error: 'Database not ready' };
    const savePath = (opts && opts.outputPath) || path.join(getDbDir(), 'Stock_Statement_Export.xlsx');
    return exportStockStatementExcel(db, savePath, opts || {});
});

// Ageing workbook — same engine as the on-screen ageing report.
authHandle('export:ageing', async (event, opts = {}) => {
    if (!db) return { success: false, error: 'Database not ready' };
    const { exportAgeingExcel } = require('./shared/export-ageing');
    const savePath = (opts && opts.outputPath) || path.join(getDbDir(), 'Ageing_Export.xlsx');
    return exportAgeingExcel(db, savePath, opts || {});
});

// Monthly Report workbook — the SAME engine the on-screen report uses, so the
// export and the app always agree.
authHandle('export:monthly-report', async (event, opts = {}) => {
    if (!db) return { success: false, error: 'Database not ready' };
    const savePath = (opts && opts.outputPath) || path.join(getDbDir(), 'Monthly_Report_Export.xlsx');
    return exportMonthlyReportExcel(db, savePath, opts || {});
});

// Laboratory workbook — the same laboratory engine the screen and printed
// reports use, so the workbook can never disagree with them.
authHandle('export:lab', async (event, opts = {}) => {
    if (!db) return { success: false, error: 'Database not ready' };
    const { exportLabExcel } = require('./shared/export-lab');
    const savePath = (opts && opts.outputPath) || path.join(getDbDir(), 'Laboratory_Export.xlsx');
    return exportLabExcel(db, savePath, opts || {});
});

authHandle('export:lab-report', async (event, opts = {}) => {
    if (!db) return { success: false, error: 'Database not ready' };
    const { exportLabReportExcel } = require('./shared/export-lab');
    const kind = (opts && opts.kind) || 'daily_quality';
    const savePath = (opts && opts.outputPath) || path.join(getDbDir(), `Lab_${kind}.xlsx`);
    return exportLabReportExcel(db, savePath, kind, opts || {});
});

// Bank statement workbook — one account or consolidated, same engine as screen.
authHandle('export:bank-statement', async (event, opts = {}) => {
    if (!db) return { success: false, error: 'Database not ready' };
    const { exportBankStatementExcel } = require('./shared/export-bank-statement');
    const savePath = (opts && opts.outputPath) || path.join(getDbDir(), 'Bank_Statement_Export.xlsx');
    return exportBankStatementExcel(db, savePath, opts || {});
});

// ============================================================
// IPC Handlers - Database Operations (auth-gated)
// ============================================================

// --- Dashboard ---
authHandle('db:dashboard', async () => {
    return safeRun(() => ops.getDashboard(db));
});

// --- Global search (read-only) ---
authHandle('db:search', async (event, opts = {}) => {
    return safeRun(() => ops.globalSearch(db, opts));
});

// --- Parties ---
authHandle('db:parties:list', async (event, params = {}) => {
    return safeRun(() => ops.listParties(db, params));
});

authHandle('db:parties:get', async (event, id) => {
    return safeRun(() => ops.getParty(db, id));
});

authHandle('db:parties:save', async (event, party) => {
    return safeRun(() => ops.saveParty(db, party));
});

authHandle('db:parties:delete', async (event, id) => {
    return safeRun(() => ops.deleteParty(db, id, currentUser && currentUser.id));
});

authHandle('db:parties:ledger', async (event, params) => {
    return safeRun(() => ops.getPartyLedger(db, params));
});

// --- Products ---
authHandle('db:products:list', async (event, params = {}) => {
    return safeRun(() => ops.listProducts(db, params));
});

authHandle('db:products:get', async (event, id) => {
    return safeRun(() => ops.getProduct(db, id));
});

authHandle('db:products:save', async (event, product) => {
    return safeRun(() => ops.saveProduct(db, { ...product, created_by: (currentUser && currentUser.id) || null }));
});

authHandle('db:products:delete', async (event, id) => {
    return safeRun(() => ops.deleteProduct(db, id, currentUser && currentUser.id));
});

authHandle('db:products:rate-history', async (event, params = {}) => {
    return safeRun(() => ops.getProductRateHistory(db, params || {}));
});

// --- Units of measure ---
authHandle('db:units:list', async (event, params = {}) => {
    return safeRun(() => ops.listUnits(db, params || {}));
});

authHandle('db:units:save', async (event, unit) => {
    return safeRun(() => ops.saveUnit(db, unit || {}));
});

authHandle('db:units:deactivate', async (event, code) => {
    return safeRun(() => ops.deactivateUnit(db, code));
});

authHandle('db:units:usage', async (event, code) => {
    return safeRun(() => ops.unitUsage(db, code));
});

authHandle('db:units:product-settings', async (event, params = {}) => {
    return safeRun(() => ops.productUnitSettings(db, params || {}));
});

// --- Stock ---
authHandle('db:stock:current', async (event, params = {}) => {
    return safeRun(() => ops.getCurrentStock(db, params));
});

authHandle('db:stock:movements', async (event, params = {}) => {
    return safeRun(() => ops.getStockMovements(db, params));
});

authHandle('db:stock:adjust', async (event, params) => {
    return safeRun(() => ops.adjustStock(db, params, currentUser && currentUser.id));
});

// --- Sales ---
authHandle('db:sales:list', async (event, params = {}) => {
    return safeRun(() => ops.listSales(db, params));
});

authHandle('db:sales:get', async (event, id) => {
    return safeRun(() => ops.getSale(db, id));
});

authHandle('db:sales:save', async (event, saleData) => {
    return safeRun(() => ops.saveSale(db, { ...(saleData || {}), created_by: currentUser && currentUser.id }));
});

authHandle('db:sales:delete', async (event, payload) => {
    const id = payload && typeof payload === 'object' ? payload.id : payload;
    const opts = payload && typeof payload === 'object' ? { ...payload } : {};
    delete opts.approved_by;
    return safeRun(() => ops.deleteSale(db, id, currentUser && currentUser.id, opts));
});

authHandle('db:sales:cancel', async (event, payload = {}) => {
    const b = { ...payload }; delete b.approved_by;
    return safeRun(() => ops.cancelSale(db, b.id, { ...b, changedBy: currentUser && currentUser.id }));
});

// --- Billing & Voucher Control (numbering, cancellation, print log) ---
authHandle('db:documents:sequence-register', async (event, params = {}) => {
    return safeRun(() => ops.getSequenceRegister(db, params));
});
authHandle('db:documents:billing-dashboard', async (event, params = {}) => {
    return safeRun(() => ops.getBillingControlDashboard(db, params));
});
authHandle('db:documents:peek-number', async (event, params = {}) => {
    return safeRun(() => ops.peekDocumentNo(db, params.doc_type, params.fy, params.outlet));
});
authHandle('db:documents:print-log', async (event, params = {}) => {
    return safeRun(() => ops.logDocumentPrint(db, { ...params, userId: currentUser && currentUser.id }));
});
authHandle('db:documents:print-history', async (event, params = {}) => {
    return safeRun(() => ops.getPrintHistory(db, params));
});
authHandle('db:documents:cancellations', async (event, params = {}) => {
    return safeRun(() => ops.listCancellations(db, params));
});

// --- Statutory compliance: VAT invoice, returns, ledger, TDS, assets, attachments, CBMS ---
authHandle('db:tax-invoice:get', async (event, params = {}) => {
    return safeRun(() => ops.getTaxInvoice(db, params.id));
});
authHandle('db:statutory:settings-get', async () => {
    return safeRun(() => ops.getStatutorySettings(db));
});
authHandle('db:statutory:settings-save', async (event, data = {}) => {
    return safeRun(() => ops.saveStatutorySettings(db, { ...(data || {}), changed_by: currentUser && currentUser.id }));
});

authHandle('db:credit-notes:list', async (event, params = {}) => {
    return safeRun(() => ops.listCreditNotes(db, params));
});
authHandle('db:credit-notes:get', async (event, id) => {
    return safeRun(() => ops.getCreditNote(db, id));
});
authHandle('db:credit-notes:save', async (event, data = {}) => {
    return safeRun(() => ops.saveCreditNote(db, { ...(data || {}), created_by: currentUser && currentUser.id }));
});
authHandle('db:credit-notes:cancel', async (event, payload = {}) => {
    return safeRun(() => ops.cancelCreditNote(db, payload.id, { ...payload, changedBy: currentUser && currentUser.id }));
});

authHandle('db:general-ledger:journal', async (event, params = {}) => {
    return safeRun(() => ops.getJournal(db, params));
});
authHandle('db:general-ledger:trial-balance', async (event, params = {}) => {
    return safeRun(() => ops.getTrialBalance(db, params));
});
authHandle('db:general-ledger:balance-sheet', async (event, params = {}) => {
    return safeRun(() => ops.getBalanceSheet(db, params));
});
authHandle('db:general-ledger:cash-flow', async (event, params = {}) => {
    return safeRun(() => ops.getCashFlowStatement(db, params));
});

authHandle('db:tds:list', async (event, params = {}) => {
    return safeRun(() => ops.listTds(db, params));
});
authHandle('db:tds:record', async (event, data = {}) => {
    return safeRun(() => ops.recordTds(db, { ...(data || {}), created_by: currentUser && currentUser.id }));
});
authHandle('db:tds:delete', async (event, id) => {
    return safeRun(() => ops.deleteTds(db, id, currentUser && currentUser.id));
});
authHandle('db:tds:report', async (event, params = {}) => {
    return safeRun(() => ops.getTdsReport(db, params));
});

authHandle('db:journal:accounts:list', async (event, params = {}) => {
    return safeRun(() => ops.journalVouchers.listAccounts(db, params));
});
authHandle('db:journal:accounts:save', async (event, data = {}) => {
    return safeRun(() => ops.journalVouchers.saveAccount(db, data, currentUser && currentUser.id));
});
authHandle('db:journal:accounts:delete', async (event, id) => {
    return safeRun(() => ops.journalVouchers.deleteAccount(db, id, currentUser && currentUser.id));
});
authHandle('db:journal:list', async (event, params = {}) => {
    return safeRun(() => ops.journalVouchers.listVouchers(db, params));
});
authHandle('db:journal:register', async (event, params = {}) => {
    return safeRun(() => ops.journalVouchers.getVoucherRegister(db, params));
});
authHandle('db:journal:get', async (event, id) => {
    return safeRun(() => ops.journalVouchers.getVoucher(db, id));
});
authHandle('db:journal:account-ledger', async (event, params = {}) => {
    return safeRun(() => ops.journalVouchers.getAccountLedger(db, params));
});
authHandle('db:journal:save', async (event, data = {}) => {
    return safeRun(() => ops.journalVouchers.saveVoucher(db, { ...(data || {}), changed_by: currentUser && currentUser.id }));
});
authHandle('db:journal:approve', async (event, id) => {
    return safeRun(() => ops.journalVouchers.approveVoucher(db, id, currentUser && currentUser.id));
});
authHandle('db:journal:return', async (event, payload = {}) => {
    return safeRun(() => ops.journalVouchers.returnVoucher(db, payload.id, currentUser && currentUser.id, payload.reason));
});
authHandle('db:journal:post', async (event, id) => {
    return safeRun(() => ops.journalVouchers.postVoucher(db, id, currentUser && currentUser.id));
});
authHandle('db:journal:cancel', async (event, payload = {}) => {
    return safeRun(() => ops.journalVouchers.cancelVoucher(db, payload.id, currentUser && currentUser.id, payload.reason));
});
authHandle('db:journal:reverse', async (event, payload = {}) => {
    return safeRun(() => ops.journalVouchers.reverseVoucher(db, payload.id, currentUser && currentUser.id, { date: payload.date, reason: payload.reason }));
});

authHandle('db:fixed-assets:list', async (event, params = {}) => {
    return safeRun(() => ops.listFixedAssets(db, params));
});
authHandle('db:fixed-assets:get', async (event, id) => {
    return safeRun(() => ops.getFixedAsset(db, id));
});
authHandle('db:fixed-assets:save', async (event, data = {}) => {
    return safeRun(() => ops.saveFixedAsset(db, { ...(data || {}), created_by: currentUser && currentUser.id, changed_by: currentUser && currentUser.id }));
});
authHandle('db:fixed-assets:dispose', async (event, payload = {}) => {
    return safeRun(() => ops.disposeFixedAsset(db, payload.id, { ...payload, changedBy: currentUser && currentUser.id }));
});
authHandle('db:fixed-assets:report', async (event, params = {}) => {
    return safeRun(() => ops.getFixedAssetReport(db, params));
});
authHandle('db:fixed-assets:schedule', async (event, id) => {
    return safeRun(() => ops.getDepreciationSchedule(db.prepare('SELECT * FROM fixed_assets WHERE id = ?').get(id) || {}));
});

authHandle('db:attachments:list', async (event, params = {}) => {
    return safeRun(() => ops.listAttachments(db, params));
});
authHandle('db:attachments:save', async (event, data = {}) => {
    return safeRun(() => ops.saveAttachment(db, { ...(data || {}), uploaded_by: currentUser && currentUser.id }));
});
authHandle('db:attachments:get', async (event, id) => {
    return safeRun(() => ops.readAttachment(db, id));
});
authHandle('db:attachments:delete', async (event, id) => {
    return safeRun(() => ops.deleteAttachment(db, id, currentUser && currentUser.id));
});

authHandle('db:cbms:payload', async (event, id) => {
    return safeRun(() => ops.buildCbmsPayload(db, id));
});
authHandle('db:cbms:queue', async (event, id) => {
    return safeRun(() => ops.queueCbmsInvoice(db, id, currentUser && currentUser.id));
});
authHandle('db:cbms:submit', async (event, id) => {
    return safeRun(async () => ops.submitCbmsInvoice(db, id, { userId: currentUser && currentUser.id }));
});
authHandle('db:cbms:list', async (event, params = {}) => {
    return safeRun(() => ops.listCbmsSubmissions(db, params));
});
authHandle('db:cbms:export', async (event, params = {}) => {
    return safeRun(() => ops.exportCbmsBatch(db, params));
});
authHandle('db:cbms:update-status', async (event, payload = {}) => {
    return safeRun(() => ops.updateCbmsStatus(db, payload.invoice_id, payload.status, payload.response || '', currentUser && currentUser.id));
});

authHandle('db:vat-returns:get', async (event, params = {}) => {
    return safeRun(() => ops.getVatReturn(db, params));
});
authHandle('db:vat-returns:annex13', async (event, params = {}) => {
    return safeRun(() => ops.getVatAnnex13(db, params));
});
authHandle('db:vat-returns:schedule8', async (event, params = {}) => {
    return safeRun(() => ops.getVatSchedule8(db, params));
});
authHandle('db:vat-returns:sales-book', async (event, params = {}) => {
    return safeRun(() => ops.getVatSalesBook(db, params));
});
authHandle('db:vat-returns:export', async (event, params = {}) => {
    return safeRun(() => ops.exportVatRegisterCsv(db, params));
});

authHandle('db:period-locks:list', async (event, params = {}) => {
    return safeRun(() => ops.listPeriodLocks(db, params));
});
authHandle('db:period-locks:add', async (event, data = {}) => {
    return safeRun(() => ops.addPeriodLock(db, { ...(data || {}), locked_by: currentUser && currentUser.id }));
});
authHandle('db:period-locks:lift', async (event, payload = {}) => {
    return safeRun(() => ops.liftPeriodLock(db, payload.id, { ...(payload || {}), lifted_by: currentUser && currentUser.id }));
});

// --- Purchases ---
authHandle('db:purchases:list', async (event, params = {}) => {
    return safeRun(() => ops.listPurchases(db, params));
});

authHandle('db:purchases:get', async (event, id) => {
    return safeRun(() => ops.getPurchase(db, id));
});

authHandle('db:purchases:save', async (event, purchaseData) => {
    return safeRun(() => ops.savePurchase(db, { ...(purchaseData || {}), created_by: currentUser && currentUser.id }));
});

authHandle('db:purchases:delete', async (event, payload) => {
    const id = payload && typeof payload === 'object' ? payload.id : payload;
    const opts = payload && typeof payload === 'object' ? { ...payload } : {};
    delete opts.approved_by;
    return safeRun(() => ops.deletePurchase(db, id, currentUser && currentUser.id, opts));
});

authHandle('db:purchases:cancel', async (event, payload = {}) => {
    const b = { ...payload }; delete b.approved_by;
    return safeRun(() => ops.cancelPurchase(db, b.id, { ...b, changedBy: currentUser && currentUser.id }));
});

// --- Milk Collections ---
authHandle('db:milk:list', async (event, params = {}) => {
    return safeRun(() => ops.listMilkCollections(db, params));
});

authHandle('db:milk:get', async (event, id) => {
    return safeRun(() => ops.getMilkCollection(db, id));
});

authHandle('db:milk:save', async (event, data) => {
    // A rate that departs from the supplier's calculated rate needs a reason.
    const overrideError = ops.rateOverrideError(db, data || {});
    if (overrideError) return { success: false, error: overrideError };
    return safeRun(() => ops.saveMilkCollection(db, { ...(data || {}), created_by: currentUser && currentUser.id }));
});

authHandle('db:milk:delete', async (event, id) => {
    return safeRun(() => ops.deleteMilkCollection(db, id, currentUser && currentUser.id));
});

authHandle('db:milk:summary', async (event, params = {}) => {
    return safeRun(() => ops.getMilkSummary(db, params));
});

// --- Reports ---
authHandle('db:reports:sales', async (event, params) => {
    return safeRun(() => ops.getSalesReport(db, params));
});

authHandle('db:reports:purchases', async (event, params) => {
    return safeRun(() => ops.getPurchasesReport(db, params));
});

authHandle('db:reports:daybook', async (event, params) => {
    return safeRun(() => ops.getDaybook(db, params));
});

authHandle('db:reports:receivables', async () => {
    return safeRun(() => ops.getReceivables(db));
});

authHandle('db:reports:payables', async () => {
    return safeRun(() => ops.getPayables(db));
});

// Receivables / Payables Ageing — 0–15 / 16–30 / 31–60 / 60+ days per party.
authHandle('db:reports:ageing', async (event, params) => {
    return safeRun(() => ops.getAgeingReport(db, params || {}));
});

authHandle('db:reports:ageing-party', async (event, params) => {
    return safeRun(() => ops.getAgeingPartyDetail(db, params || {}));
});

// Profit & Loss head drill-down — the documents behind one income/expense line.
authHandle('db:reports:profit-loss-head', async (event, params) => {
    return safeRun(() => ops.getProfitLossHeadDetail(db, params || {}));
});

// --- Milk Quality Control & Laboratory ---
authHandle('db:lab:dashboard', async (event, params = {}) => {
    return safeRun(() => ops.getLabDashboard(db, params || {}));
});

authHandle('db:lab:samples', async (event, params = {}) => {
    return safeRun(() => ops.listLabSamples(db, params || {}));
});

authHandle('db:lab:sample', async (event, id) => {
    return safeRun(() => ops.getLabSample(db, id));
});

authHandle('db:lab:sample-save', async (event, data) => {
    return safeRun(() => ops.saveLabSample(db, data || {}, currentUser && currentUser.id));
});

authHandle('db:lab:sample-delete', async (event, id) => {
    return safeRun(() => ops.deleteLabSample(db, id, currentUser && currentUser.id));
});

authHandle('db:lab:collections', async (event, params = {}) => {
    return safeRun(() => ops.listLabCollections(db, params || {}));
});

authHandle('db:lab:analyser', async (event, data) => {
    return safeRun(() => ops.saveLabAnalyserTest(db, data || {}, currentUser && currentUser.id));
});

authHandle('db:lab:lactometer', async (event, data) => {
    return safeRun(() => ops.saveLabLactometerTest(db, data || {}, currentUser && currentUser.id));
});

authHandle('db:lab:preview', async (event, data) => {
    return safeRun(() => ops.previewLabSnf(db, data || {}));
});

authHandle('db:lab:approve', async (event, data) => {
    return safeRun(() => ops.approveLabResult(db, data || {}, currentUser && currentUser.id));
});

authHandle('db:lab:gerber', async (event, data) => {
    return safeRun(() => ops.saveLabGerberTest(db, data || {}, currentUser && currentUser.id));
});

authHandle('db:lab:freshness', async (event, data) => {
    return safeRun(() => ops.saveLabFreshnessTest(db, data || {}, currentUser && currentUser.id));
});

authHandle('db:lab:adulteration', async (event, data) => {
    return safeRun(() => ops.saveLabAdulterationTest(db, data || {}, currentUser && currentUser.id));
});

authHandle('db:lab:physical', async (event, data) => {
    return safeRun(() => ops.saveLabPhysicalInspection(db, data || {}, currentUser && currentUser.id));
});

authHandle('db:lab:micro', async (event, data) => {
    return safeRun(() => ops.saveLabMicroTest(db, data || {}, currentUser && currentUser.id));
});

authHandle('db:lab:review', async (event, data) => {
    return safeRun(() => ops.reviewLabAssessment(db, data || {}, currentUser && currentUser.id));
});

authHandle('db:lab:supplier-quality', async (event, params = {}) => {
    return safeRun(() => ops.getLabSupplierQuality(db, params || {}));
});

authHandle('db:lab:procurement', async (event, params = {}) => {
    return safeRun(() => ops.getLabQualityProcurement(db, params || {}));
});

authHandle('db:lab:report', async (event, params = {}) => {
    return safeRun(() => ops.getLabReport(db, params && params.kind, params || {}));
});

authHandle('db:lab:settings-get', async () => {
    return safeRun(() => ops.getLabSettings(db));
});

authHandle('db:lab:settings-save', async (event, data) => {
    return safeRun(() => ops.saveLabSettings(db, data || {}, currentUser && currentUser.id));
});

authHandle('db:lab:equipment', async () => {
    return safeRun(() => ops.listLabEquipment(db));
});

authHandle('db:lab:equipment-save', async (event, data) => {
    return safeRun(() => ops.saveLabEquipment(db, data || {}, currentUser && currentUser.id));
});

authHandle('db:lab:equipment-delete', async (event, id) => {
    return safeRun(() => ops.deleteLabEquipment(db, id, currentUser && currentUser.id));
});

// --- Farmer Bulk Payment ---
authHandle('db:farmer:outstanding', async () => {
    return safeRun(() => ops.getFarmerOutstanding(db));
});

authHandle('db:farmer:bulk-pay', async (event, params) => {
    return safeRun(() => ops.bulkPayFarmers(db, params, currentUser && currentUser.id));
});

// --- Payments ---
authHandle('db:payments:save', async (event, payment) => {
    return safeRun(() => ops.savePayment(db, { ...payment, created_by: (currentUser && currentUser.id) || null }));
});

authHandle('db:payments:list', async (event, params = {}) => {
    return safeRun(() => ops.listPayments(db, params));
});

authHandle('db:payments:delete', async (event, payload) => {
    const id = payload && typeof payload === 'object' ? payload.id : payload;
    const opts = payload && typeof payload === 'object' ? { ...payload } : {};
    delete opts.approved_by;
    return safeRun(() => ops.deletePayment(db, id, { ...opts, changedBy: currentUser && currentUser.id }));
});

authHandle('db:payments:cancel', async (event, payload = {}) => {
    const b = { ...payload }; delete b.approved_by;
    return safeRun(() => ops.cancelPayment(db, b.id, { ...b, changedBy: currentUser && currentUser.id }));
});

authHandle('db:payments:update', async (event, data) => {
    return safeRun(() => ops.updatePayment(db, { ...(data || {}), changed_by: currentUser && currentUser.id }));
});

// Advance applied against a purchase bill: no cash moves, no second payment.
authHandle('db:advances:allocate', async (event, data) => {
    return safeRun(() => ops.applyAdvanceToPurchase(db, { ...data, created_by: (currentUser && currentUser.id) || null }));
});

authHandle('db:advances:allocations', async (event, params = {}) => {
    return safeRun(() => ops.listAdvanceAllocations(db, params));
});

authHandle('db:dates:review', async () => {
    return safeRun(() => ops.getDateReviewReport(db));
});

// --- Financial Reports (Profit/Loss, Stock Statement, Enhanced Daybook) ---
authHandle('db:reports:profit-loss', async (event, params = {}) => {
    return safeRun(() => ops.getProfitLoss(db, params));
});

authHandle('db:reports:profit-loss-by-month', async (event, params = {}) => {
    return safeRun(() => ops.getProfitLossByMonth(db, params));
});

// Monthly Report (req 2/3/9/10): one BS range or one BS month → period activity
// + per-month closing balances that carry forward + reconciliation checks.
authHandle('db:reports:monthly-report', async (event, params = {}) => {
    return safeRun(() => ops.getMonthlyReport(db, params));
});

// Monthly Report drill-down (req 1): the records behind ONE report line, using
// the same period and the same figures as the report itself.
authHandle('db:reports:monthly-report-line', async (event, params = {}) => {
    return safeRun(() => ops.getMonthlyReportLine(db, params));
});

// Prepaid expenses (advance rent) — an unused payment is an asset.
authHandle('db:prepaid-expenses:list', async (event, params = {}) => {
    return safeRun(() => ops.listPrepaidExpenses(db, params));
});

authHandle('db:prepaid-expenses:save', async (event, data = {}) => {
    return safeRun(() => ops.savePrepaidExpense(db, data, currentUser && currentUser.id));
});

authHandle('db:prepaid-expenses:summary', async (event, params = {}) => {
    return safeRun(() => ops.getPrepaidSummary(db, params));
});

authHandle('db:prepaid-expenses:seed-advance-rent', async () => {
    return safeRun(() => ops.seedAdvanceRent(db, currentUser && currentUser.id));
});

authHandle('db:reports:company-ledger', async (event, params = {}) => {
    return safeRun(() => ops.getCompanyLedger(db, params));
});

authHandle('db:reports:expense-analysis', async (event, params = {}) => {
    return safeRun(() => ops.getExpenseAnalysis(db, params));
});

authHandle('db:reports:board-report', async (event, params = {}) => {
    return safeRun(() => ops.getBoardReport(db, params));
});

authHandle('db:reports:management', async (event, params = {}) => {
    return safeRun(() => ops.getManagementReport(db, params));
});

// --- Purchase vs Sales (daily comparison of the original bills/invoices) ---
authHandle('db:reports:purchase-vs-sales', async (event, params = {}) => {
    return safeRun(() => ops.getPurchaseVsSales(db, params || {}));
});

// Print / PDF document — built by the SAME engine the screen uses.
authHandle('db:reports:purchase-vs-sales-html', async (event, params = {}) => {
    return safeRun(() => require('./shared/report-purchase-vs-sales').buildPurchaseVsSalesHTML(db, params || {}));
});

authHandle('db:reports:stock-statement', async (event, params = {}) => {
    return safeRun(() => ops.getStockStatement(db, params));
});

authHandle('db:reports:enhanced-daybook', async (event, params = {}) => {
    return safeRun(() => ops.getEnhancedDaybook(db, params));
});

// --- Accounting Core (single source of truth for the money questions) ---
// Cash/Bank position, sale settlements from actual receipts, and the
// cross-module reconciliation (Daybook · Ledger · Cash · Demon · Bank · Sales ·
// Receivable · Profit & Loss).
authHandle('db:accounting:cash-bank', async (event, params = {}) => {
    return safeRun(() => ops.getCashBankPosition(db, params));
});

authHandle('db:accounting:sale-settlements', async (event, params = {}) => {
    return safeRun(() => {
        const { by_id, totals } = ops.getSaleSettlements(db, params);
        return { sales: [...by_id.values()], totals };
    });
});

authHandle('db:accounting:reconciliation', async (event, params = {}) => {
    return safeRun(() => ops.getReconciliation(db, params));
});

authHandle('db:accounting:classify-bank-row', async (event, row = {}) => {
    return safeRun(() => ({ accounting_class: ops.classifyBankRow(row) }));
});

authHandle('db:reports:sales-register', async (event, params = {}) => {
    return safeRun(() => ops.getSalesRegister(db, params));
});

authHandle('db:reports:purchase-register', async (event, params = {}) => {
    return safeRun(() => ops.getPurchaseRegister(db, params));
});

authHandle('db:reports:today-summary', async () => {
    return safeRun(() => ops.getTodaySummary(db));
});

authHandle('db:reports:farmer-statement', async (event, params = {}) => {
    return safeRun(() => ops.getFarmerStatement(db, params));
});

// --- Statements ---
authHandle('db:statements:party', async (event, params = {}) => {
    return safeRun(() => ops.getPartyStatement(db, params));
});

authHandle('db:parties:account-summary', async (event, params = {}) => {
    return safeRun(() => ops.getPartyAccountSummary(db, params || {}));
});

authHandle('db:statements:parties-with-balance', async (event, params = {}) => {
    return safeRun(() => ops.listPartiesWithBalance(db, params));
});

// --- Daily Cash Collection ---
authHandle('db:cash:daily-collection', async (event, params = {}) => {
    return safeRun(() => ops.getDailyCashCollection(db, params));
});

authHandle('db:cash:collection-save', async (event, data = {}) => {
    return safeRun(() => ops.saveCashCollection(db, data, currentUser && currentUser.id));
});

authHandle('db:cash:collection-delete', async (event, id) => {
    return safeRun(() => ops.deleteCashCollection(db, id, currentUser && currentUser.id));
});

// --- Cash Deposits ---
authHandle('db:cash-deposits:list', async (event, params = {}) => {
    return safeRun(() => ops.listCashDeposits(db, params));
});

authHandle('db:cash-deposits:get', async (event, id) => {
    return safeRun(() => ops.getCashDeposit(db, id));
});

authHandle('db:cash-deposits:save', async (event, data) => {
    return safeRun(() => ops.saveCashDeposit(db, data, currentUser && currentUser.id));
});

authHandle('db:cash-deposits:delete', async (event, id) => {
    return safeRun(() => ops.deleteCashDeposit(db, id, currentUser && currentUser.id));
});

authHandle('db:cash-deposits:summary', async (event, params = {}) => {
    return safeRun(() => ops.getCashDepositSummary(db, params));
});

// --- Denominations ---
authHandle('db:denominations:list', async (event, params = {}) => {
    return safeRun(() => ops.listDenominations(db, params));
});

authHandle('db:denominations:get', async (event, id) => {
    return safeRun(() => ops.getDenomination(db, id));
});

authHandle('db:denominations:get-by-date', async (event, { date } = {}) => {
    return safeRun(() => ops.getDenominationByDate(db, date));
});

authHandle('db:denominations:save', async (event, data) => {
    return safeRun(() => ops.saveDenomination(db, data));
});

authHandle('db:denominations:delete', async (event, id) => {
    return safeRun(() => ops.deleteDenomination(db, id, currentUser && currentUser.id));
});

// --- Petty Cash ---
authHandle('db:petty-cash:list', async (event, params = {}) => {
    return safeRun(() => ops.listPettyCash(db, params));
});

authHandle('db:petty-cash:get', async (event, id) => {
    return safeRun(() => ops.getPettyCash(db, id));
});

authHandle('db:petty-cash:save', async (event, data) => {
    return safeRun(() => ops.savePettyCash(db, data));
});

authHandle('db:petty-cash:delete', async (event, id) => {
    return safeRun(() => ops.deletePettyCash(db, id, currentUser && currentUser.id));
});

authHandle('db:petty-cash:summary', async (event, params = {}) => {
    return safeRun(() => ops.getPettyCashSummary(db, params));
});

// Party assigned to an existing voucher by the operator (no guessing).
authHandle('db:petty-cash:assign-party', async (event, data = {}) => {
    return safeRun(() => ops.assignPettyCashParty(db, { ...data, changed_by: currentUser && currentUser.id }));
});

authHandle('db:petty-cash:party-review', async () => {
    return safeRun(() => ops.getPettyCashPartyReviewStats(db));
});

// --- Bank Transactions ---
authHandle('db:bank:list', async (event, params = {}) => {
    return safeRun(() => ops.listBankTransactions(db, params));
});

authHandle('db:bank:get', async (event, id) => {
    return safeRun(() => ops.getBankTransaction(db, id));
});

authHandle('db:bank:save', async (event, data) => {
    // A new bank transaction must name its bank account. (Editing an existing
    // row keeps the account it already has; the importer resolves names.)
    if (data && data.id == null && !data.account_id) {
        return { success: false, error: 'Select a bank account before saving this transaction' };
    }
    return safeRun(() => ops.saveBankTransaction(db, data, currentUser && currentUser.id));
});

authHandle('db:bank:delete', async (event, id) => {
    return safeRun(() => ops.deleteBankTransaction(db, id, currentUser && currentUser.id));
});

authHandle('db:bank:review-queue', async () => {
    return safeRun(() => ops.getBankReviewQueue(db));
});

authHandle('db:bank:statement', async (event, params = {}) => {
    return safeRun(() => ops.getBankStatement(db, params));
});

authHandle('db:bank:match', async (event, data) => {
    return safeRun(() => ops.setBankMatch(db, data.id, data, currentUser && currentUser.id));
});

authHandle('db:bank:class', async (event, data) => {
    return safeRun(() => ops.setBankAccountingClass(db, data.id, data.accounting_class, currentUser && currentUser.id));
});

// ── Multi-bank accounts ──
// The account is validated again here, so a transaction can never be stored
// from the app without one.
authHandle('db:bank:accounts', async (event, opts = {}) => ({
    success: true, data: ops.listBankAccounts(db, opts || {})
}));

authHandle('db:bank:account-get', async (event, id) => ({
    success: true, data: ops.getBankAccount(db, id)
}));

authHandle('db:bank:account-save', async (event, data = {}) => {
    const r = ops.saveBankAccount(db, data || {}, currentUser ? currentUser.id : null);
    return r.success === false ? r : { success: true, data: r.data };
});

authHandle('db:bank:account-status', async (event, data = {}) =>
    ops.setBankAccountStatus(db, (data || {}).id, (data || {}).status, currentUser ? currentUser.id : null));

authHandle('db:bank:account-delete', async (event, id) =>
    ops.deleteBankAccount(db, id, currentUser ? currentUser.id : null));

authHandle('db:bank:transfer', async (event, data = {}) =>
    ops.saveBankTransfer(db, data || {}, currentUser ? currentUser.id : null));

authHandle('db:bank:reconcile', async (event, data = {}) =>
    ops.reconcileBank(db, data || {}, currentUser ? currentUser.id : null));

authHandle('db:bank:post', async (event, id) => {
    return safeRun(() => ops.postBankToLedger(db, id));
});

// ── Bank Centre: categories, statement import, reconciliation, dashboard, reports ──
authHandle('db:bank:categories', async (event, opts = {}) => ({
    success: true, data: ops.listBankCategories(db, opts || {})
}));

authHandle('db:bank:category-save', async (event, data = {}) =>
    ops.saveBankCategory(db, data || {}, currentUser && currentUser.id));

authHandle('db:bank:accounts-masked', async (event, opts = {}) => ({
    success: true,
    data: ops.listBankAccountsMasked(db, opts || {}).map(a => ({
        id: a.id, bank_name: a.bank_name, status: a.status, opening_balance: a.opening_balance,
        current_balance: a.current_balance, txn_count: a.txn_count, unreconciled: a.unreconciled,
        account_number: (opts && opts.reveal) ? a.account_number_full : a.account_number
    }))
}));

authHandle('db:bank:dashboard', async (event, params = {}) =>
    safeRun(() => ops.getBankDashboard(db, params || {})));

authHandle('db:bank:report', async (event, params = {}) =>
    safeRun(() => ops.getBankReport(db, params || {})));

// Pick a statement file and return the parsed preview. Nothing is written.
authHandle('db:bank:statement-pick', async (event, params = {}) => {
    const result = await dialog.showOpenDialog(mainWindow, {
        title: 'Select the bank statement file',
        properties: ['openFile'],
        filters: [
            { name: 'Statement files', extensions: ['xlsx', 'xls', 'csv'] },
            { name: 'All files', extensions: ['*'] }
        ]
    });
    if (result.canceled || !result.filePaths || !result.filePaths[0]) return { success: false, canceled: true };
    const filePath = result.filePaths[0];
    const preview = safeRun(() => ops.previewBankStatement(db, { ...(params || {}), file_path: filePath }));
    return { ...preview, file_path: filePath };
});

authHandle('db:bank:statement-preview', async (event, params = {}) =>
    safeRun(() => ops.previewBankStatement(db, params || {})));

authHandle('db:bank:statement-commit', async (event, params = {}) => {
    let backup = null;
    try { backup = createBackupNow(true); } catch (e) { /* backup is best effort */ }
    const r = ops.commitBankStatement(db, params || {}, currentUser && currentUser.id);
    return { ...r, backup };
});

authHandle('db:bank:import-batches', async (event, params = {}) => ({
    success: true, data: ops.listBankImportBatches(db, params || {})
}));

authHandle('db:bank:statement-lines', async (event, params = {}) => ({
    success: true, data: ops.listBankStatementLines(db, params || {})
}));

authHandle('db:bank:recon-run', async (event, params = {}) =>
    safeRun(() => ops.runBankReconciliation(db, params || {}, currentUser && currentUser.id)));

authHandle('db:bank:recon-runs', async (event, params = {}) => ({
    success: true, data: ops.listBankReconRuns(db, params || {})
}));

authHandle('db:bank:recon-get', async (event, id) =>
    safeRun(() => ops.getBankReconRun(db, id)));

authHandle('db:bank:recon-confirm', async (event, data = {}) =>
    ops.confirmBankReconMatch(db, data || {}, currentUser && currentUser.id));

authHandle('db:bank:recon-close', async (event, data = {}) =>
    ops.closeBankReconRun(db, data || {}, currentUser && currentUser.id));

authHandle('db:bank:reverse', async (event, data = {}) =>
    ops.reverseBankTransaction(db, data || {}, currentUser && currentUser.id));

authHandle('export:bank-report', async (event, opts = {}) => {
    const { exportBankReportExcel } = require('./shared/export-bank-centre');
    const save = await dialog.showSaveDialog(mainWindow, {
        title: 'Save bank report',
        defaultPath: `Bank_Report_${(opts && opts.report) || 'bank_book'}.xlsx`,
        filters: [{ name: 'Excel', extensions: ['xlsx'] }]
    });
    if (save.canceled || !save.filePath) return { success: false, canceled: true };
    return exportBankReportExcel(db, save.filePath, opts || {});
});

// --- Post-Dated Cheques (PDC register) ---
// The live role is passed into every write, so the pdc.* permissions are
// enforced in the operations layer for the desktop app too (not just in the UI).
authHandle('db:pdc:list', async (event, params = {}) => {
    return safeRun(() => ops.listPdcCheques(db, params));
});

authHandle('db:pdc:get', async (event, id) => {
    return safeRun(() => ops.getPdcCheque(db, id));
});

authHandle('db:pdc:position', async () => {
    return safeRun(() => ops.getPdcPosition(db));
});

authHandle('db:pdc:open-documents', async (event, params = {}) => {
    return safeRun(() => ops.listPdcOpenDocuments(db, params));
});

authHandle('db:pdc:save', async (event, data) => {
    return safeRun(() => ops.savePdcCheque(db, data, currentUser && currentUser.id, currentUser && currentUser.role));
});

authHandle('db:pdc:allocate', async (event, data) => {
    return safeRun(() => ops.allocatePdc(db, data, currentUser && currentUser.id, currentUser && currentUser.role));
});

for (const action of ['deposit', 'clear', 'bounce', 'cancel']) {
    authHandle(`db:pdc:${action}`, async (event, data = {}) => {
        return safeRun(() => ops.setPdcStatus(db, { ...data, action }, currentUser && currentUser.id, currentUser && currentUser.role));
    });
}

authHandle('db:pdc:delete', async (event, id) => {
    return safeRun(() => ops.deletePdcCheque(db, id, currentUser && currentUser.id, currentUser && currentUser.role));
});

authHandle('db:pdc:register-report', async (event, params = {}) => {
    return safeRun(() => ops.getPdcRegisterReport(db, params));
});

authHandle('db:pdc:due-report', async (event, params = {}) => {
    return safeRun(() => ops.getPdcDueReport(db, params));
});

authHandle('db:pdc:bounced-report', async (event, params = {}) => {
    return safeRun(() => ops.getPdcBouncedReport(db, params));
});

// --- Salary ---
authHandle('db:salary:list', async (event, params = {}) => {
    return safeRun(() => ops.listSalaryRecords(db, params));
});

authHandle('db:salary:get', async (event, id) => {
    return safeRun(() => ops.getSalaryRecord(db, id));
});

authHandle('db:salary:save', async (event, data) => {
    return safeRun(() => ops.saveSalaryRecord(db, data));
});

authHandle('db:salary:employees', async (event, params = {}) => {
    return safeRun(() => ops.listEmployees(db, params || {}));
});
authHandle('db:salary:employees-save', async (event, data = {}) => {
    return safeRun(() => ops.saveEmployee(db, data));
});
authHandle('db:salary:employees-delete', async (event, id) => {
    return safeRun(() => ops.deleteEmployee(db, Number(id)));
});
authHandle('db:salary:employees-dupes', async (event) => {
    return safeRun(() => ops.findDuplicateEmployees(db));
});
authHandle('db:salary:employees-merge', async (event, params = {}) => {
    return safeRun(() => ops.mergeEmployees(db, { ...(params || {}), changed_by: currentUser && currentUser.id }));
});

authHandle('db:salary:delete', async (event, id) => {
    return safeRun(() => ops.deleteSalaryRecord(db, id, currentUser && currentUser.id));
});

authHandle('db:salary:summary', async (event, params = {}) => {
    return safeRun(() => ops.getSalarySummary(db, params));
});

// --- Vehicle Expenses ---
authHandle('db:vehicle-expenses:list', async (event, params = {}) => {
    return safeRun(() => ops.listVehicleExpenses(db, params));
});

authHandle('db:vehicle-expenses:get', async (event, id) => {
    return safeRun(() => ops.getVehicleExpense(db, id));
});

authHandle('db:vehicle-expenses:save', async (event, data) => {
    return safeRun(() => ops.saveVehicleExpense(db, data));
});

authHandle('db:vehicle-expenses:delete', async (event, id) => {
    return safeRun(() => ops.deleteVehicleExpense(db, id, currentUser && currentUser.id));
});

authHandle('db:vehicle-expenses:summary', async (event, params = {}) => {
    return safeRun(() => ops.getVehicleExpensesSummary(db, params));
});

// --- Other Expenses ---
authHandle('db:other-expenses:list', async (event, params = {}) => {
    return safeRun(() => ops.listOtherExpenses(db, params));
});

authHandle('db:other-expenses:get', async (event, id) => {
    return safeRun(() => ops.getOtherExpense(db, id));
});

authHandle('db:other-expenses:save', async (event, data) => {
    return safeRun(() => ops.saveOtherExpense(db, data));
});

authHandle('db:other-expenses:delete', async (event, id) => {
    return safeRun(() => ops.deleteOtherExpense(db, id, currentUser && currentUser.id));
});

authHandle('db:other-expenses:categories', async () => {
    return safeRun(() => ops.getExpenseCategories(db));
});

authHandle('db:other-expenses:summary', async (event, params = {}) => {
    return safeRun(() => ops.getExpensesSummary(db, params));
});

// --- Routes ---
authHandle('db:routes:list', async (event, params = {}) => {
    return safeRun(() => ops.listRoutes(db, params));
});

authHandle('db:routes:get', async (event, id) => {
    return safeRun(() => ops.getRoute(db, id));
});

authHandle('db:routes:save', async (event, data) => {
    return safeRun(() => ops.saveRoute(db, data));
});

authHandle('db:routes:delete', async (event, id) => {
    return safeRun(() => ops.deleteRoute(db, id, currentUser && currentUser.id));
});

authHandle('db:routes:summary', async (event, params = {}) => {
    return safeRun(() => ops.getRouteSummary(db, params));
});

// --- Milk Rate Charts ---
authHandle('db:rates:list', async () => {
    return safeRun(() => ops.listRateCharts(db));
});

authHandle('db:rates:get', async (event, id) => {
    return safeRun(() => ops.getRateChart(db, id));
});

authHandle('db:rates:save', async (event, data) => {
    return safeRun(() => ops.saveRateChart(db, data));
});

authHandle('db:rates:delete', async (event, id) => {
    return safeRun(() => ops.deleteRateChart(db, id, currentUser && currentUser.id));
});

authHandle('db:rates:effective', async (event, data = {}) => {
    return safeRun(() => ops.getEffectiveRate(db, data && data.date, { party_id: data && data.party_id, milk_type: data && data.milk_type }));
});

authHandle('db:rates:resolve', async (event, data = {}) => {
    return safeRun(() => ops.resolveMilkRate(db, data || {}));
});

authHandle('db:rates:calculate', async (event, data = {}) => {
    return safeRun(() => {
        const { fat, snf, rateChart } = data;
        const rate = ops.calculateMilkRate(fat, snf, rateChart);
        return { rate };
    });
});

// --- Production ---
authHandle('db:production:list', async (event, params = {}) => {
    return safeRun(() => ops.listProductionBatches(db, params));
});

authHandle('db:production:get', async (event, id) => {
    return safeRun(() => ops.getProductionBatch(db, id));
});

authHandle('db:production:save', async (event, data) => {
    return safeRun(() => ops.saveProductionBatch(db, data));
});

authHandle('db:production:delete', async (event, id) => {
    return safeRun(() => ops.deleteProductionBatch(db, id, currentUser && currentUser.id));
});

authHandle('db:production:process-types', async () => {
    return safeRun(() => ops.getProcessTypes(db));
});

// --- Production Costing (lots, FIFO COGS, NRV, wastage, reconciliation) ---
authHandle('db:costing:lot-cutover', async (event, args = {}) => {
    return safeRun(() => args && args.date ? ops.setLotCutover(db, args.date) : ops.getLotCutover(db));
});

authHandle('db:costing:milk-lots', async (event, params = {}) => {
    return safeRun(() => ops.getMilkLots(db, params));
});

authHandle('db:costing:stock-lots', async (event, params = {}) => {
    return safeRun(() => ops.getStockLots(db, params));
});

authHandle('db:costing:suggest-consumption', async (event, params = {}) => {
    return safeRun(() => ops.suggestMilkConsumption(db, params));
});

authHandle('db:costing:preview-batch', async (event, data = {}) => {
    return safeRun(() => ops.previewBatchCosting(db, data));
});

authHandle('db:costing:post-batch', async (event, data = {}) => {
    return safeRun(() => ops.postProductionBatch(db, data, currentUser && currentUser.id));
});

authHandle('db:costing:reverse-batch', async (event, { id, reason } = {}) => {
    return safeRun(() => ops.reverseProductionBatch(db, id, { reason, userId: currentUser && currentUser.id }));
});

authHandle('db:costing:expired-lots', async (event, params = {}) => {
    return safeRun(() => ops.getExpiredLots(db, params));
});

authHandle('db:costing:write-off-expired', async (event, params = {}) => {
    return safeRun(() => ops.writeOffExpiredStock(db, { ...params, userId: currentUser && currentUser.id }));
});

authHandle('db:costing:record-wastage', async (event, data = {}) => {
    return safeRun(() => ops.recordWastage(db, { ...data, userId: currentUser && currentUser.id }));
});

authHandle('db:costing:wastage-report', async (event, params = {}) => {
    return safeRun(() => ops.getWastageReport(db, params));
});

authHandle('db:costing:daily-reconciliation', async (event, params = {}) => {
    return safeRun(() => ops.getDailyReconciliation(db, params));
});

authHandle('db:costing:batch-margin', async (event, params = {}) => {
    return safeRun(() => ops.getBatchMargin(db, params));
});

authHandle('db:costing:opening-lots', async (event, data = {}) => {
    return safeRun(() => ops.createOpeningStockLots(db, data, currentUser && currentUser.id));
});

// --- Scientific Dairy Costing reports (read-only) ---
authHandle('db:dairy:daily-milk-cost', async (event, params = {}) => {
    return safeRun(() => ops.getDailyMilkCost(db, params));
});

authHandle('db:dairy:milk-flow', async (event, params = {}) => {
    return safeRun(() => ops.getMilkFlow(db, params));
});

authHandle('db:dairy:sales-realization', async (event, params = {}) => {
    return safeRun(() => ops.getDailySalesRealization(db, params));
});

authHandle('db:dairy:cost-vs-sales', async (event, params = {}) => {
    return safeRun(() => ops.getDailyMilkCostVsSales(db, params));
});

authHandle('db:dairy:product-cost', async (event, params = {}) => {
    return safeRun(() => ops.getProductCostReport(db, params));
});

authHandle('db:dairy:stock-ledger', async (event, params = {}) => {
    return safeRun(() => ops.getStockLedger(db, params));
});

authHandle('db:dairy:inventory-valuation', async (event, params = {}) => {
    return safeRun(() => ops.getInventoryValuation(db, params));
});

authHandle('db:dairy:dashboard', async (event, params = {}) => {
    return safeRun(() => ops.getManagementDashboard(db, params));
});

authHandle('db:dairy:daily-closing', async (event, params = {}) => {
    return safeRun(() => ops.getDailyClosing(db, params));
});

// Daily chained stock statement (one row per day: opening → closing).
authHandle('db:dairy:daily-stock-statement', async (event, params = {}) => {
    return safeRun(() => ops.getDailyStockStatement(db, params));
});

// Month-end milk reconciliation (one month: collected / produced / sold vs closing).
authHandle('db:dairy:milk-month-reconciliation', async (event, params = {}) => {
    return safeRun(() => ops.getMilkMonthReconciliation(db, params));
});

authHandle('db:dairy:sale-traceability', async (event, params = {}) => {
    return safeRun(() => ops.getSaleTraceability(db, params));
});

authHandle('db:dairy:batch-traceability', async (event, params = {}) => {
    return safeRun(() => ops.getBatchTraceability(db, params));
});

// --- Production Setup (processing overheads + yield standards) ---
authHandle('db:prod-settings:overheads', async (event, params = {}) => {
    return safeRun(() => ops.listProductionOverheads(db, params));
});

authHandle('db:prod-settings:overheads-save', async (event, data = {}) => {
    return safeRun(() => ops.saveProductionOverhead(db, data, currentUser && currentUser.id));
});

authHandle('db:prod-settings:overheads-delete', async (event, { id } = {}) => {
    return safeRun(() => ops.deleteProductionOverhead(db, id, currentUser && currentUser.id));
});

authHandle('db:prod-settings:yields', async (event, params = {}) => {
    return safeRun(() => ops.listYieldStandards(db, params));
});

authHandle('db:prod-settings:yields-save', async (event, data = {}) => {
    return safeRun(() => ops.saveYieldStandard(db, data, currentUser && currentUser.id));
});

authHandle('db:prod-settings:yields-delete', async (event, { id } = {}) => {
    return safeRun(() => ops.deleteYieldStandard(db, id, currentUser && currentUser.id));
});

// --- Bulk (date-wise) entry — reuses the single-entry save functions ---
authHandle('db:bulk:save-collections', async (event, data = {}) => {
    return safeRun(() => ops.saveBulkCollections(db, data, currentUser && currentUser.id));
});

authHandle('db:bulk:save-purchases', async (event, data = {}) => {
    return safeRun(() => ops.saveBulkPurchases(db, data, currentUser && currentUser.id));
});

authHandle('db:bulk:save-sales', async (event, data = {}) => {
    return safeRun(() => ops.saveBulkSales(db, data, currentUser && currentUser.id));
});

authHandle('db:bulk:load-collections', async (event, params = {}) => {
    return safeRun(() => ops.loadBulkCollections(db, params));
});

authHandle('db:bulk:load-purchases', async (event, params = {}) => {
    return safeRun(() => ops.loadBulkPurchases(db, params));
});

authHandle('db:bulk:load-sales', async (event, params = {}) => {
    return safeRun(() => ops.loadBulkSales(db, params));
});

// --- Payment accounting by transaction type ---
authHandle('db:payments:transaction-types', async () => {
    return safeRun(() => ops.TRANSACTION_TYPES);
});

authHandle('db:payments:advance-register', async (event, params = {}) => {
    return safeRun(() => ops.getAdvanceRecoveryRegister(db, params));
});

authHandle('db:payments:loan-advance-balances', async (event, params = {}) => {
    return safeRun(() => ops.getLoanAdvanceBalances(db, params));
});

// --- Partner Capital ---
authHandle('db:partners:capital-list', async (event, params = {}) => {
    return safeRun(() => ops.listPartnerCapital(db, params));
});

authHandle('db:partners:capital-get', async (event, id) => {
    return safeRun(() => ops.getPartnerCapital(db, id));
});

authHandle('db:partners:capital-save', async (event, data) => {
    return safeRun(() => ops.savePartnerCapital(db, data));
});

authHandle('db:partners:capital-delete', async (event, id) => {
    return safeRun(() => ops.deletePartnerCapital(db, id, currentUser && currentUser.id));
});

authHandle('db:partners:statement', async (event, params = {}) => {
    return safeRun(() => ops.getPartnerStatement(db, params));
});

authHandle('db:partners:with-balance', async () => {
    return safeRun(() => ops.listPartnersWithBalance(db));
});

// --- Audit Logs ---
authHandle('db:audit:logs', async (event, params = {}) => {
    return safeRun(() => ops.getAuditLogs(db, params));
});

// --- Settings ---
authHandle('db:settings:get', async () => {
    // Masked: the WhatsApp token/app secret stay in the main process.
    return safeRun(() => ops.getSettingsForUi(db));
});

authHandle('db:settings:save', async (event, settings) => {
    return safeRun(() => ops.saveSettings(db, settings, currentUser && currentUser.id));
});

// --- Data cleanup (Fresh Start / Handover Reset) — admin password + optional
//     security code gated. Backup-first: the admin chooses WHERE to save the
//     complete backup (Save Backup As… dialog) BEFORE the reset can run. ---
authHandle('db:cleanup:status', async () => {
    return safeRun(() => ops.getFreshStartStatus(db));
});

authHandle('db:cleanup:security-code', async (event, payload) => {
    return safeRun(() => ops.setSecurityCode(db, payload || {}, null));
});

/**
 * Step 1 of Fresh Start: show a Save Backup As… dialog, then snapshot the
 * COMPLETE live database to the chosen path via SQLite's Online Backup API
 * (consistent even while the app is running), and verify the result.
 * Nothing is deleted here.
 */
authHandle('db:fresh-start:backup-save-as', async () => {
    try {
        const now = new Date();
        const pad = n => String(n).padStart(2, '0');
        const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}_${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;
        const dbPath = path.join(getDbDir(), 'dairy-plant.db');

        const result = await dialog.showSaveDialog(mainWindow, {
            title: 'Save Backup As — Fresh Start / Handover Reset',
            message: 'Choose where to save the complete backup (required before reset)',
            defaultPath: path.join(app.getPath('documents'), 'Dairy Accounts Backups', `DairyAccounts_Backup_${stamp}.dab`),
            filters: [
                { name: 'Dairy Accounts Backup', extensions: ['dab'] },
                { name: 'SQLite Database', extensions: ['db'] },
                { name: 'All Files', extensions: ['*'] }
            ],
            properties: ['createDirectory', 'showOverwriteConfirmation']
        });
        if (result.canceled || !result.filePath) {
            return { success: false, canceled: true };
        }

        // COMPLETE snapshot via the Online Backup API (WAL-safe)
        const backup = await ops.backupDatabaseToPath(db, dbPath, result.filePath, {
            appVersion: app.getVersion()
        });

        // Verify BEFORE reporting success: exists, opens as SQLite, integrity_check ok
        const verify = ops.verifyBackupFile(backup.path);
        if (!verify.ok) {
            try { fs.unlinkSync(backup.path); } catch (e) { /* best effort */ }
            try { fs.unlinkSync(backup.metaPath); } catch (e) { /* best effort */ }
            return { success: false, error: `Backup verification failed (${verify.reason}). No data has been changed.` };
        }

        return { success: true, data: { ...backup, verified: true } };
    } catch (err) {
        console.error('Fresh Start backup failed:', err.message);
        return { success: false, error: `Backup failed. No data has been changed. (${err.message})` };
    }
});

authHandle('db:cleanup:perform', async (event, payload) => {
    const p = payload || {};
    return safeRun(() => ops.performCleanup(db, {
        adminPassword: p.adminPassword,
        securityCode: p.securityCode,
        confirmText: p.confirmText,
        envAdmin: null,
        userId: currentUser ? currentUser.id : null,
        backupPath: p.backupPath,
        verifyBackup: ops.verifyBackupFile
    }));
});

// --- Email ---
authHandle('email:send', async (event, opts = {}) => {
    return ops.sendEmail(db, opts);
});

// --- Database table info ---
authHandle('db:table-info', async () => {
    return safeRun(() => ops.getTableInfo(db));
});

// --- Data Integrity Doctor (read-only diagnostics) ---
authHandle('db:integrity:run', async (event, opts) => {
    return safeRun(() => ops.runIntegrityChecks(db, opts || {}));
});

// --- CSV data exchange (mirrors the web /api/data-csv/* routes) ---
authHandle('data-csv:tables', async () => {
    return { success: true, data: dataCSV.getAllTableDefs() };
});

authHandle('data-csv:sample', async (event, { table } = {}) => {
    if (!table) return { success: false, error: 'Table name is required' };
    try {
        return { success: true, data: dataCSV.generateSampleCSV(table) };
    } catch (err) {
        return { success: false, error: err.message };
    }
});

authHandle('data-csv:export', async (event, { table } = {}) => {
    if (!table) return { success: false, error: 'Table name is required' };
    return safeRun(() => dataCSV.exportToCSV(db, table));
});

authHandle('data-csv:import', async (event, { table, csv } = {}) => {
    if (!table) return { success: false, error: 'Table name is required' };
    if (!csv) return { success: false, error: 'CSV content is required' };
    try {
        return dataCSV.importFromCSV(db, table, csv, currentUser && currentUser.id);
    } catch (err) {
        return { success: false, error: err.message };
    }
});

authHandle('data-csv:export-all', async () => {
    return safeRun(() => {
        const tables = dataCSV.getAllTableDefs();
        const files = {};
        for (const t of tables) {
            files[t.table + '.csv'] = dataCSV.exportToCSV(db, t.table);
        }
        return files;
    });
});

// ============================================================
// IPC Handlers — Excel data update (in-app "Update Data from Excel")
// ============================================================

/**
 * Import a Dairy Account Pro Excel file into the database.
 * - No filePath → shows an open-file dialog first.
 * - mode 'fresh'  → clears transactional data and re-imports everything (backup first)
 * - mode 'upsert' → adds new / updates existing records only (no deletions)
 */
authHandle('excel:import-file', async (event, { filePath, mode } = {}) => {
    let excelPath = filePath;
    if (!excelPath) {
        const result = await dialog.showOpenDialog(mainWindow, {
            title: 'Select Dairy Account Pro Excel file (Dairy_Accounts_Professional.xlsx)',
            properties: ['openFile'],
            filters: [{ name: 'Excel Workbook', extensions: ['xlsx', 'xlsm', 'xls'] }]
        });
        if (result.canceled || !result.filePaths || !result.filePaths[0]) {
            return { success: false, canceled: true };
        }
        excelPath = result.filePaths[0];
    }

    if (!excelPath || !fs.existsSync(excelPath)) {
        return { success: false, error: 'Excel file not found: ' + excelPath };
    }

    const importMode = mode === 'fresh' ? 'fresh' : 'upsert';

    // Safety backup before any import
    let backup = null;
    try { backup = createBackupNow(true); } catch (e) { /* non-fatal */ }

    try {
        const results = excelImport.runExcelImport(db, excelPath, {
            mode: importMode,
            log: (msg) => console.log(msg)
        });
        return { success: true, data: { mode: importMode, results, backup } };
    } catch (err) {
        console.error('  ❌ Excel import failed:', err.message);
        return { success: false, error: err.message };
    }
});

/**
 * Write the app's records back into the operator's workbook — each module into
 * its OWN worksheet, never into Party_Ledger.
 * opts: { module?: string, apply?: boolean }
 */
authHandle('excel:sync', async (event, opts = {}) => {
    const optsSafe = opts || {};
    const moduleId = optsSafe.module && optsSafe.module !== 'all' ? optsSafe.module : null;
    const syncOpts = { apply: optsSafe.apply === true, backup: true };
    try {
        const result = moduleId
            ? excelSync.syncModule(db, moduleId, syncOpts)
            : excelSync.syncAll(db, syncOpts);
        return {
            success: result.success !== false,
            data: result,
            error: result.error || (result.failed && result.failed.length ? `Failed: ${result.failed.join(', ')}` : undefined)
        };
    } catch (err) {
        console.error('  ❌ Excel sync failed:', err.message);
        return { success: false, error: err.message };
    }
});

// --- Backup (manual) ---
authHandle('db:backup', async () => {
    const result = createBackupNow();
    return result
        ? { success: true, data: result }
        : { success: false, error: 'A backup was created very recently. Please wait a moment.' };
});

// --- Backup list ---
authHandle('db:backup:list', async () => {
    return safeRun(() => ops.listBackups(path.join(getDbDir(), 'dairy-plant.db')));
});

// --- Backup delete ---
authHandle('db:backup:delete', async (event, filename) => {
    return safeRun(() => ops.deleteBackup(path.join(getDbDir(), 'dairy-plant.db'), filename));
});

// --- Backup download (copy a backup to a user-chosen location) ---
authHandle('db:backup:download', async (event, filename) => {
    const backups = ops.listBackups(path.join(getDbDir(), 'dairy-plant.db'));
    const target = backups.find(b => b.filename === filename);
    if (!target) return { success: false, error: 'Backup not found' };
    const result = await dialog.showSaveDialog(mainWindow, {
        defaultPath: filename,
        filters: [{ name: 'Database Backup', extensions: ['db'] }]
    });
    if (result.canceled || !result.filePath) {
        return { success: false, canceled: true };
    }
    fs.copyFileSync(target.path, result.filePath);
    return { success: true, data: { path: result.filePath } };
});

// --- Restore (from Backup History filename) ---
authHandle('db:restore', async (event, filename) => {
    return safeRun(() => {
        const result = ops.restoreDatabase(
            path.join(getDbDir(), 'dairy-plant.db'),
            filename,
            () => {
                // Close the current database connection before restore
                try {
                    if (db && typeof db.close === 'function') {
                        db.close();
                        console.log('  → Database connection closed for restore');
                    }
                } catch (e) {
                    console.error('  ⚠️ Error closing database:', e.message);
                }
            }
        );
        // Re-initialize the database after restore
        try {
            db = initDatabase(getDbDir());
            console.log('  ✅ Database re-initialized after restore');
        } catch (err) {
            console.error('  ❌ Failed to re-initialize database after restore:', err.message);
            throw new Error('Backup restored but failed to re-initialize: ' + err.message);
        }
        return result;
    });
});

// --- ♻️ Restore Backup from ANY file the user picks (.dab / .db) ---
authHandle('db:restore:from-file', async () => {
    try {
        const result = await dialog.showOpenDialog(mainWindow, {
            title: 'Restore Backup — pick a DairyAccounts_Backup_*.dab (or .db) file',
            message: 'Choose the backup file to restore. A safety backup of the current data is created first.',
            defaultPath: path.join(app.getPath('documents'), 'Dairy Accounts Backups'),
            properties: ['openFile', 'createDirectory'],
            filters: [
                { name: 'Dairy Accounts Backup', extensions: ['dab', 'db', 'sqlite'] },
                { name: 'All Files', extensions: ['*'] }
            ]
        });
        if (result.canceled || !result.filePaths || !result.filePaths[0]) {
            return { success: false, canceled: true };
        }
        const sourcePath = result.filePaths[0];

        // Refuse to restore from garbage: the file must be a valid SQLite DB
        const verify = ops.verifyBackupFile(sourcePath);
        if (!verify.ok) {
            return { success: false, error: `This file cannot be restored (${verify.reason}).` };
        }

        const restore = ops.restoreDatabaseFromPath(
            path.join(getDbDir(), 'dairy-plant.db'),
            sourcePath,
            () => {
                try {
                    if (db && typeof db.close === 'function') {
                        db.close();
                        console.log('  → Database connection closed for restore');
                    }
                } catch (e) {
                    console.error('  ⚠️ Error closing database:', e.message);
                }
            }
        );

        try {
            db = initDatabase(getDbDir());
            console.log('  ✅ Database re-initialized after restore');
        } catch (err) {
            console.error('  ❌ Failed to re-initialize database after restore:', err.message);
            throw new Error('Backup restored but failed to re-initialize: ' + err.message);
        }
        return { success: true, data: restore };
    } catch (err) {
        console.error('Restore from file failed:', err.message);
        return { success: false, error: err.message };
    }
});

// --- Print handlers ---
authHandle('print:pdf', async (event, { html, landscape, pageSize, filename, pageNumbers, footerLeft } = {}) => {
    try {
        // Read paper size from settings (DB), fall back to passed param, then default
        let paperSize = pageSize || 'A4';
        if (!pageSize && db) {
            try {
                const setting = db.prepare("SELECT value FROM settings WHERE key = 'paper_size'").get();
                if (setting && setting.value) paperSize = setting.value;
            } catch(e) {}
        }

        // Move <tfoot> totals into <tbody> so the total prints only on the final page
        // (browsers otherwise repeat <tfoot> on every printed page).
        html = String(html || '').replace(
            /<tbody>([\s\S]*?)<\/tbody>\s*<tfoot>([\s\S]*?)<\/tfoot>/gi,
            (m, body, foot) => '<tbody>' + body + foot.replace(/<tr/gi, '<tr class="total-row"') + '</tbody>'
        );

        const printWindow = new BrowserWindow({
            width: 800,
            height: 600,
            show: false,
            webPreferences: {
                contextIsolation: true,
                nodeIntegration: false
            }
        });

        // Load print CSS from the shared stylesheet (single source of truth)
        const printCssPath = path.join(__dirname, 'renderer', 'css', 'print.css');
        const printCss = fs.existsSync(printCssPath)
            ? fs.readFileSync(printCssPath, 'utf8')
            : '';

        const fullHtml = `
            <!DOCTYPE html>
            <html>
            <head>
                <meta charset="utf-8">
                <title>Prarambha Account &amp; Stock Management - Export</title>
                <style>${printCss}</style>
                <style>@page { size: ${paperSize}; }</style>
            </head>
            <body>
                ${html}
            </body>
            </html>
        `;

        // A long report (thousands of detail rows) is far too large for a data:
        // URL, so the document is written to a temporary file and loaded from
        // disk. Small documents keep the existing data-URL path.
        let tempDir = null;
        if (fullHtml.length > 400000) {
            tempDir = fs.mkdtempSync(path.join(app.getPath('temp'), 'prarambha-pdf-'));
            const htmlPath = path.join(tempDir, 'report.html');
            fs.writeFileSync(htmlPath, fullHtml, 'utf8');
            await printWindow.loadFile(htmlPath);
        } else {
            await printWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(fullHtml)}`);
        }

        const pdfOptions = {
            printBackground: true,
            landscape: landscape || false,
            pageSize: paperSize,
            // NOTE: Electron printToPDF margins are in INCHES. Values like 10
            // previously produced a nearly-blank PDF (10" margins). The page
            // margins are now controlled by the @page rule in print.css.
            margins: { top: 0.4, bottom: 0.4, left: 0.4, right: 0.4 }
        };
        if (pageNumbers) {
            // Real "Page X of Y" footer (Chromium fills pageNumber/totalPages).
            const footerText = String(footerLeft || '')
                .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
            pdfOptions.displayHeaderFooter = true;
            pdfOptions.headerTemplate = '<span></span>';
            pdfOptions.footerTemplate = '<div style="width:100%;padding:0 10mm;font-size:7pt;color:#777;font-family:Arial,Helvetica,sans-serif;">'
                + '<span>' + footerText + '</span>'
                + '<span style="float:right;">Page <span class="pageNumber"></span> of <span class="totalPages"></span></span>'
                + '</div>';
        }
        const pdfData = await printWindow.webContents.printToPDF(pdfOptions);

        if (tempDir) {
            try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch (e) { /* temp cleanup */ }
            tempDir = null;
        }

        // Show save dialog (the report's own suggested filename when given)
        const suggested = filename
            ? String(filename).replace(/[\\/:*?"<>|]+/g, '_')
            : `dairy-report-${new Date().toISOString().split('T')[0]}.pdf`;
        const result = await dialog.showSaveDialog(mainWindow, {
            filters: [{ name: 'PDF', extensions: ['pdf'] }],
            defaultPath: /\.pdf$/i.test(suggested) ? suggested : suggested + '.pdf'
        });

        if (!result.canceled && result.filePath) {
            fs.writeFileSync(result.filePath, pdfData);
            printWindow.close();
            return { success: true, path: result.filePath };
        }
        printWindow.close();
        return { success: false, canceled: true };
    } catch (error) {
        console.error('PDF Error:', error);
        return { success: false, error: error.message };
    }
});

// --- Print to PDF bytes (no Save dialog) ---
//
// Used by WhatsApp invoice delivery: the Cloud API needs the PDF bytes, not a
// file the operator had to save first. Same stylesheet and page margins as
// print:pdf so the attachment looks exactly like the printed invoice.
async function renderHtmlToPdfBuffer(html, { landscape = false, pageSize = null } = {}) {
    let paperSize = pageSize || 'A4';
    if (!pageSize && db) {
        try {
            const setting = db.prepare("SELECT value FROM settings WHERE key = 'paper_size'").get();
            if (setting && setting.value) paperSize = setting.value;
        } catch (e) { /* default paper */ }
    }

    const printCssPath = path.join(__dirname, 'renderer', 'css', 'print.css');
    const printCss = fs.existsSync(printCssPath) ? fs.readFileSync(printCssPath, 'utf8') : '';
    const source = String(html || '').replace(
        /<tbody>([\s\S]*?)<\/tbody>\s*<tfoot>([\s\S]*?)<\/tfoot>/gi,
        (m, body, foot) => '<tbody>' + body + foot.replace(/<tr/gi, '<tr class="total-row"') + '</tbody>'
    );
    const fullHtml = `
        <!DOCTYPE html>
        <html>
        <head>
            <meta charset="utf-8">
            <title>Prarambha Account &amp; Stock Management - Invoice</title>
            <style>${printCss}</style>
            <style>@page { size: ${paperSize}; }</style>
        </head>
        <body>${source}</body>
        </html>
    `;

    const printWindow = new BrowserWindow({
        width: 800,
        height: 600,
        show: false,
        webPreferences: { contextIsolation: true, nodeIntegration: false }
    });
    let tempDir = null;
    try {
        if (fullHtml.length > 400000) {
            tempDir = fs.mkdtempSync(path.join(app.getPath('temp'), 'prarambha-wa-pdf-'));
            const htmlPath = path.join(tempDir, 'invoice.html');
            fs.writeFileSync(htmlPath, fullHtml, 'utf8');
            await printWindow.loadFile(htmlPath);
        } else {
            await printWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(fullHtml)}`);
        }
        return await printWindow.webContents.printToPDF({
            printBackground: true,
            landscape: !!landscape,
            pageSize: paperSize,
            margins: { top: 0.4, bottom: 0.4, left: 0.4, right: 0.4 }
        });
    } finally {
        try { printWindow.destroy(); } catch (e) { /* already closed */ }
        if (tempDir) { try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch (e) { /* temp */ } }
    }
}

authHandle('print:pdfBuffer', async (event, { html, landscape, pageSize } = {}) => {
    try {
        const buffer = await renderHtmlToPdfBuffer(html, { landscape, pageSize });
        return { success: true, data: { base64: buffer.toString('base64'), bytes: buffer.length } };
    } catch (error) {
        console.error('PDF buffer error:', error.message);
        return { success: false, error: error.message };
    }
});

// --- WhatsApp invoice delivery (official Meta Cloud API) ---
//
// The renderer supplies the invoice HTML it already prints; the main process
// turns it into PDF bytes because only Electron can render the print stylesheet
// faithfully. Status updates arrive through the webhook route in server.js and
// are applied by the same shared module, so desktop and web cannot disagree.
authHandle('wa:preview', async (event, { invoice_id, language } = {}) => {
    return safeRun(() => ops.previewWhatsAppInvoice(db, Number(invoice_id), language));
});

authHandle('wa:send-invoice', async (event, payload = {}) => {
    const { invoice_id, html, language, manual = true } = payload;
    if (!invoice_id) return { success: false, error: 'A valid invoice is required' };
    try {
        let pdfBuffer = payload.pdfBase64 ? Buffer.from(payload.pdfBase64, 'base64') : null;
        if (!pdfBuffer && html) pdfBuffer = await renderHtmlToPdfBuffer(html);
        return await ops.sendInvoiceWhatsApp(db, {
            invoice_id: Number(invoice_id),
            pdfBuffer,
            language,
            manual: !!manual,
            userId: currentUser && currentUser.id
        });
    } catch (error) {
        console.error('WhatsApp send error:', error.message);
        return { success: false, error: error.message };
    }
});

authHandle('wa:retry', async (event, payload = {}) => {
    const { invoice_id, delivery_id, html, language } = payload;
    try {
        let pdfBuffer = payload.pdfBase64 ? Buffer.from(payload.pdfBase64, 'base64') : null;
        if (!pdfBuffer && html) pdfBuffer = await renderHtmlToPdfBuffer(html);
        return await ops.retryWhatsAppDelivery(db, {
            invoice_id: invoice_id ? Number(invoice_id) : undefined,
            delivery_id: delivery_id ? Number(delivery_id) : undefined,
            pdfBuffer,
            language,
            userId: currentUser && currentUser.id
        });
    } catch (error) {
        console.error('WhatsApp retry error:', error.message);
        return { success: false, error: error.message };
    }
});

authHandle('wa:deliveries', async (event, filters = {}) => {
    return safeRun(() => filters.invoice_id
        ? ops.getWhatsAppDeliveriesForInvoice(db, Number(filters.invoice_id))
        : ops.listWhatsAppDeliveries(db, filters));
});

authHandle('wa:report', async (event, filters = {}) => {
    return safeRun(() => ({
        rows: ops.listWhatsAppDeliveries(db, filters),
        summary: ops.getWhatsAppDeliverySummary(db, filters)
    }));
});

authHandle('wa:refresh-status', async (event, { delivery_id } = {}) => {
    return ops.refreshWhatsAppStatus(db, { delivery_id });
});

authHandle('wa:number', async (event, { number, country_code } = {}) => {
    return { success: true, data: ops.normalizeWhatsAppNumber(number, country_code) };
});

// --- Save-As dialog ---
authHandle('dialog:save', async (event, options) => {
    return dialog.showSaveDialog(mainWindow, options);
});

// --- Get database path ---
authHandle('db:path', async () => {
    return path.join(getDbDir(), 'dairy-plant.db');
});

// --- Where the data actually lives (Settings → Data Location) ---
authHandle('db:storage-info', async () => {
    return safeRun(() => getStorageReport());
});

// ============================================================
// App lifecycle
// ============================================================
app.whenReady().then(() => {
    initAppDatabase();
    startAutoBackup();
    buildAppMenu();
    createWindow();

    app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) {
            if (!db) initAppDatabase();
            createWindow();
        }
    });
});

app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
});

app.on('will-quit', () => {
    // Save a final backup of the session's data before closing
    if (db) {
        if (currentUser) {
            createBackupNow(true);
        }
        try { db.close(); } catch (e) { /* ignore */ }
        db = null;
    }
});
