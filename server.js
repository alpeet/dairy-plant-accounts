/**
 * Prarambha Account & Stock Management — Web Server
 * =================================
 * Serves the application as a web application with:
 *   - Authentication (login/logout)
 *   - User registration & management
 *   - All business API endpoints
 *   - Print/PDF export support
 *   - Database initialization
 *
 * The desktop Electron app (main.js) is NOT affected by this file.
 *
 * Start:
 *   npm start          # starts on http://localhost:3000
 *   PORT=8080 npm start  # custom port
 *
 * Default login: admin / admin123
 */

const express = require('express');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');

// ── Load environment variables from .env if present ──
try { require('dotenv').config(); } catch (e) { /* dotenv is optional */ }

// ── Shared database module ──
const { initDatabase, safeRun } = require('./shared/db');

// ── Shared modules ──
const ops = require('./shared/operations');
const { logAudit } = require('./shared/operations/audit');

// ── Shared BS-aware Excel import engine ──
const excelImport = require('./shared/excel-import');
const excelSync = require('./shared/excel-sync');

// ── Shared authentication module (hashing + user management) ──
const auth = require('./shared/auth');

// ── CSV Data Exchange module ──
const dataCSV = require('./shared/data-csv');

const {
    validateParty, validateProduct, validateSale, validatePurchase,
    validateMilkCollection, validatePayment, validateStockAdjust,
    validateBulkPayment, validateSettings,
    validateDenomination, validatePettyCash, validateSalary,
    validateVehicleExpense, validateOtherExpense,
    validateRoute, validateRateChart, validateProductionBatch, validatePartnerCapital,
    validatePdcCheque, validatePdcAction, validatePdcAllocation
} = require('./shared/validate');

const app = express();
const PORT = parseInt(process.env.PORT, 10) || 3000;
const HOST = process.env.HOST || '0.0.0.0';

// Behind Render's (or any) reverse proxy: trust exactly one hop so req.secure /
// req.protocol reflect the real HTTPS request. Without this a secure cookie is
// never set on the live HTTPS site.
app.set('trust proxy', 1);

// Security response headers. CSP allows the app's existing inline event
// handlers/styles (the UI is not bundled), while blocking plugin/object and
// framing abuse. XSS is mitigated primarily by output encoding in the UI.
app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'");
    next();
});

/** Run an operation and return its { success, ... } result without hiding errors. */
function respondOp(res, fn) {
    try {
        res.json(fn());
    } catch (err) {
        res.json({ success: false, error: err.message });
    }
}

/** Keep a user-supplied value safe for use inside an export filename. */
function safeFilePart(value, fallback = 'export') {
    const s = String(value == null ? '' : value).replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 80);
    return s || fallback;
}

/** True when this request arrived over HTTPS (directly or via one proxy hop). */
function isHttpsRequest(req) {
    if (req.secure) return true;
    const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
    return proto === 'https';
}

/**
 * Cookie options for a login token.
 *   httpOnly            — JavaScript can never read it
 *   secure (on HTTPS)   — never sent over plain HTTP
 *   SameSite=Strict     — mobile app (its own origin, no cross-site links)
 *   SameSite=Lax        — desktop web app (keeps normal navigation working)
 */
function sessionCookieOptions(req, ttlMs, mobile) {
    return {
        httpOnly: true,
        sameSite: mobile ? 'strict' : 'lax',
        secure: isHttpsRequest(req),
        maxAge: ttlMs,
        path: '/'
    };
}

// ──────────────────────────────────────────────────────────────
// Authentication Configuration
// ──────────────────────────────────────────────────────────────
const AUTH_USERNAME = process.env.AUTH_USERNAME || 'admin';
// SECURITY: there is NO built-in default password. When AUTH_PASSWORD is not
// configured the server simply has no env-credential; the first account is
// created through the normal registration flow (open only while the database
// has no non-admin users). Legacy installs that still carry an 'admin123'
// hash are detected by shared/auth.js and forced to change it at login.
const AUTH_PASSWORD = process.env.AUTH_PASSWORD || null;

// Session token store. The Map API is kept unchanged, but once the database is
// open it is backed by the additive `sessions` table so a restart (deploy, host
// sleep/wake) does not log the phone or the office out.
let sessionStoreImpl = new Map();
const tokenStore = {
    has: (token) => sessionStoreImpl.has(token),
    get: (token) => sessionStoreImpl.get(token),
    set: (token, data) => { sessionStoreImpl.set(token, data); return tokenStore; },
    delete: (token) => { sessionStoreImpl.delete(token); return tokenStore; },
    get size() { return sessionStoreImpl.size; }
};
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;      // 24 hours — "session" mode (browser session)
const REMEMBER_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days — "remember me" mode

// ── #4 Login brute-force throttle (in-memory, per username) ──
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

// ── Admin token helper (works for both env-default and DB users) ──
function isAdminToken(token) {
    const td = tokenStore.get(token);
    if (!td) return false;
    if (td.role === 'admin') return true;
    if (td.username === AUTH_USERNAME) return true; // env-default admin
    return false;
}

// ── Cookie parsing middleware ──
// Parse cookies manually (no external dependency needed)
app.use((req, res, next) => {
    const cookieHeader = req.headers.cookie || '';
    req.cookies = {};
    cookieHeader.split(';').forEach(pair => {
        const i = pair.indexOf('=');
        if (i > 0) {
            const key = pair.substring(0, i).trim();
            const val = pair.substring(i + 1).trim();
            req.cookies[key] = decodeURIComponent(val);
        }
    });
    next();
});

// ── Middleware ──
app.use(express.json({
    limit: '10mb',
    // The Meta webhook signature is computed over the RAW body, so keep a copy
    // before express parses it.
    verify: (req, res, buf) => { req.rawBody = Buffer.from(buf); }
}));
app.use(express.urlencoded({ extended: true }));

// ── Date normalization: normalize / to - in all date fields ──
const DATE_FIELDS = ['date', 'from_date', 'to_date', 'payment_date', 'effective_from'];
app.use((req, res, next) => {
    if (req.body && typeof req.body === 'object' && !Array.isArray(req.body)) {
        for (const field of DATE_FIELDS) {
            if (typeof req.body[field] === 'string') {
                req.body[field] = req.body[field].replace(/\//g, '-');
            }
        }
    }
    next();
});

// ── Disable caching ──
app.use((req, res, next) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    res.setHeader('Surrogate-Control', 'no-store');
    next();
});

// ──────────────────────────────────────────────────────────────
// Database Initialization
// ──────────────────────────────────────────────────────────────
const dbDir = process.env.DB_DIR || path.join(__dirname, 'data');
const dbPath = path.join(dbDir, 'dairy-plant.db');

// ⚠️  Check if running on Render without persistent disk
const isRender = process.env.RENDER === 'true';
if (isRender && !process.env.DB_DIR) {
    console.warn('  ⚠️  WARNING: Running on Render without persistent disk configured!');
    console.warn('     Data will be LOST on every restart.');
    console.warn('     Set DB_DIR env var to the persistent disk mount path.');
}

// Check if the database already exists (data persistence indicator)
const dbExists = fs.existsSync(dbPath);

let db;
try {
    db = initDatabase(dbDir);
    console.log('  📁 Database:');
    console.log(`     Directory: ${dbDir}`);
    console.log(`     File:      ${dbPath}`);
    console.log(`     Status:    ${dbExists ? '🟢 Existing (data will persist)' : '🆕 New (created fresh)'}`);
    // A desktop install keeps its own database under the OS user-data folder.
    // If that copy exists too, say so — a Fresh Start here does not clear it.
    try {
        const storage = require('./shared/storage-location');
        const info = storage.report(storage.describe({ dir: dbDir, mode: 'web' }));
        if (info.multiple_copies) {
            console.log('     ⚠️  Other copies of the same book exist:');
            for (const c of info.other_copies) console.log(`        · ${c.db_path}`);
        }
    } catch (e) { /* diagnostics only */ }
    if (dbExists) {
        // Count registered users to confirm persistence
        try {
            const userCount = db.prepare("SELECT COUNT(*) as count FROM users").get();
            console.log(`     Users:     ${userCount.count} registered`);
        } catch (e) { /* ignore */ }
    }
} catch (err) {
    console.error('FATAL: Could not initialize database:', err.message);
    process.exit(1);
}

// ── Persistent sessions (additive `sessions` table) ──
// Restores any unexpired tokens written by a previous run and prunes stale ones.
try {
    const { createSessionStore } = require('./shared/operations/sessions');
    const persisted = createSessionStore(db);
    persisted.prune();
    let restored = 0;
    try {
        const rows = db.prepare('SELECT token FROM sessions').all();
        for (const r of rows) if (persisted.get(r.token)) restored++;
    } catch (e) { /* ignore */ }
    sessionStoreImpl = persisted;
    if (restored) console.log(`  🔑 ${restored} session(s) restored from the database`);
} catch (e) {
    console.warn('  ⚠️ Persistent sessions unavailable, using in-memory only:', e.message);
}

// ──────────────────────────────────────────────────────────────
// Password Hashing (shared module — Node built-in crypto, no external deps)
// ──────────────────────────────────────────────────────────────

/**
 * Ensure the default admin user exists in the database on startup.
 * (Desktop app does NOT use this — it has a first-run setup screen.)
 */
function ensureAdminUser() {
    // Auto-create the env-configured admin ONLY when AUTH_PASSWORD is actually
    // set. Without it there is no default credential to install — a fresh
    // database stays empty and its first account is created at first login.
    if (!AUTH_PASSWORD) {
        try {
            const any = db.prepare("SELECT COUNT(*) AS c FROM users").get().c;
            if (any === 0) {
                console.log('  → No AUTH_PASSWORD configured; create the first account at first login (open registration while the database is empty).');
            }
        } catch (e) { /* users table may not exist yet on a brand-new DB */ }
        return;
    }
    const existing = db.prepare("SELECT id FROM users WHERE username = ?").get(AUTH_USERNAME);
    if (!existing) {
        const hashed = auth.hashPassword(AUTH_PASSWORD);
        db.prepare("INSERT INTO users (username, password_hash, role) VALUES (?, ?, 'admin')").run(AUTH_USERNAME, hashed);
        console.log(`  → Created user '${AUTH_USERNAME}' from AUTH_PASSWORD env var`);
    }
}

ensureAdminUser();

/**
 * Guarded admin password recovery hatch.
 * ─────────────────────────────────────────────
 * If the ADMIN_RESET_PASSWORD env var is set (e.g. from the Render Dashboard →
 * Environment), the NEXT server boot resets the admin user's password hash to
 * that value — a recovery path when the password set at first login is lost.
 *
 * Guards:
 *   • Minimum length 6 (won't act on a placeholder or empty value).
 *   • Never applies to the local desktop app's setup flow — web server only.
 *   • The value is consumed once: the app keeps no copy of it anywhere after
 *     the reset, and the hash stored is scrypt (never plaintext).
 *   • Afterwards the login behaves like a normal password change: the default
 *     admin123/env fallback stays disabled and the new password is authoritative.
 *
 * To use: set ADMIN_RESET_PASSWORD in the dashboard, restart the service, log
 * in with it, then DELETE the env var and restart again so the hatch is closed.
 */
(function applyAdminPasswordResetHatch() {
    const resetPassword = process.env.ADMIN_RESET_PASSWORD;
    if (!resetPassword) return;
    if (resetPassword.length < 6) {
        console.warn('  ⚠️ ADMIN_RESET_PASSWORD is set but shorter than 6 chars — ignored.');
        return;
    }
    try {
        const admin = db.prepare("SELECT id FROM users WHERE username = ?").get(AUTH_USERNAME);
        if (!admin) {
            console.warn('  ⚠️ ADMIN_RESET_PASSWORD set but no admin user exists — nothing to reset.');
            return;
        }
        const hashed = auth.hashPassword(resetPassword);
        db.prepare("UPDATE users SET password_hash = ?, updated_at = datetime('now', 'localtime') WHERE id = ?").run(hashed, admin.id);
        console.log(`  🔑 ADMIN_RESET_PASSWORD applied: password for '${AUTH_USERNAME}' has been reset. Log in with the new password now, then remove the env var and restart to close the hatch.`);
    } catch (err) {
        console.error('  ⚠️ ADMIN_RESET_PASSWORD reset failed:', err.message);
    }
})();

// ──────────────────────────────────────────────────────────────
// First-run data: NONE. (§16 — do not mix installer/app with business data.)
// The database starts empty; an empty database must STAY empty across
// restarts (a Fresh Start / Handover Reset must not be silently undone by
// re-importing an old workbook). Business data is only brought in explicitly
// via Settings → Update Data from Excel.
// ──────────────────────────────────────────────────────────────

// ──────────────────────────────────────────────────────────────
// Authentication Routes (no auth required)
// ──────────────────────────────────────────────────────────────

// POST /api/auth/login
app.post('/api/auth/login', (req, res) => {
    const { username, password, remember_me } = req.body || {};
    const tokenTtl = remember_me ? REMEMBER_TTL_MS : SESSION_TTL_MS;
    // The mobile app logs in through this same endpoint with mobile_client:true.
    // It then holds the httpOnly cookie ONLY — the token is never returned to
    // it, so no token can end up in localStorage on the phone.
    const mobileClient = !!(req.body && req.body.mobile_client);

    // #4 Brute-force protection: block the username after repeated failures
    if (isLoginThrottled(username)) {
        const rec = loginThrottle.get((username || '').toLowerCase());
        const elapsed = rec ? Date.now() - rec.first : 0;
        const lockoutMinutes = Math.max(1, Math.ceil((LOGIN_THROTTLE_MS - elapsed) / 60000));
        return res.status(429).json({
            success: false,
            error: '🔒 Account temporarily locked due to too many failed attempts.',
            lockoutMinutes: lockoutMinutes,
            remainingAttempts: 0
        });
    }

    // 1. Check env var fallback (backward compatibility)
    //    The env credential is only accepted when AUTH_PASSWORD is actually
    //    configured AND the database password has not been customized (still the
    //    default, or still matching the env password). Once the user sets their
    //    own password, the env fallback is disabled and the stored password
    //    becomes authoritative — the default can't be reused.
    if (AUTH_PASSWORD && username === AUTH_USERNAME && password === AUTH_PASSWORD) {
        const envUser = db.prepare("SELECT id, password_hash FROM users WHERE username = ?").get(username);
        const hashMatchesEnv = envUser ? auth.verifyPassword(AUTH_PASSWORD, envUser.password_hash) : false;
        const hashIsDefault = envUser ? auth.isDefaultPassword(envUser.password_hash) : true;
        if (hashMatchesEnv || hashIsDefault) {
            const token = crypto.randomBytes(32).toString('hex');
            tokenStore.set(token, { createdAt: Date.now(), ttlMs: tokenTtl, role: 'admin', username: AUTH_USERNAME, rememberMe: !!remember_me });
            res.cookie('auth_token', token, sessionCookieOptions(req, tokenTtl, mobileClient));
            // Update password hash in DB if it doesn't match (env var changed)
            if (!envUser || !auth.verifyPassword(password, envUser.password_hash)) {
                const hashed = auth.hashPassword(password);
                if (envUser) {
                    db.prepare("UPDATE users SET password_hash = ?, updated_at = datetime('now', 'localtime') WHERE id = ?").run(hashed, envUser.id);
                } else {
                    db.prepare("INSERT OR IGNORE INTO users (username, password_hash, role) VALUES (?, ?, 'admin')").run(username, hashed);
                }
            }
            const finalHash = db.prepare("SELECT password_hash FROM users WHERE username = ?").get(username);
            const mustChangePassword = finalHash ? auth.isDefaultPassword(finalHash.password_hash) : false;
            recordLoginAttempt(username, true);
            return res.json({
                success: true,
                data: Object.assign(
                    { message: 'Login successful', mustChangePassword, rememberMe: !!remember_me },
                    mobileClient ? {} : { token }
                )
            });
        }
        // Fall through to the database user check — the env password is no
        // longer valid once the user has set their own password.
    }

    // 2. Check database users
    const user = db.prepare("SELECT id, password_hash, role, is_active FROM users WHERE username = ?").get(username);
    if (user && user.is_active && auth.verifyPassword(password, user.password_hash)) {
        const token = crypto.randomBytes(32).toString('hex');
        tokenStore.set(token, { createdAt: Date.now(), ttlMs: tokenTtl, userId: user.id, role: user.role, rememberMe: !!remember_me });
        res.cookie('auth_token', token, sessionCookieOptions(req, tokenTtl, mobileClient));
        const mustChangePassword = auth.isDefaultPassword(user.password_hash);
        recordLoginAttempt(username, true);
        return res.json({
            success: true,
            data: Object.assign(
                { message: 'Login successful', mustChangePassword },
                mobileClient ? {} : { token }
            )
        });
    }

    recordLoginAttempt(username, false);
    // Calculate remaining attempts before lockout
    const key = (username || '').toLowerCase();
    const rec = loginThrottle.get(key);
    const remaining = rec ? Math.max(0, MAX_LOGIN_ATTEMPTS - rec.count) : MAX_LOGIN_ATTEMPTS - 1;
    const errMsg = remaining <= 0
        ? '🔒 Account locked. Too many failed attempts.'
        : `Invalid username or password. ${remaining} attempt${remaining > 1 ? 's' : ''} remaining before temporary lockout.`;
    return res.json({ success: false, error: errMsg, remainingAttempts: remaining });
});

// POST /api/auth/logout
app.post('/api/auth/logout', (req, res) => {
    const token = extractToken(req);
    if (token) tokenStore.delete(token);
    res.clearCookie('auth_token', { path: '/' });
    res.json({ success: true, data: { message: 'Logged out' } });
});

// POST /api/auth/verify
app.post('/api/auth/verify', (req, res) => {
    const token = extractToken(req);
    const valid = isValidToken(token);
    res.json({ success: valid, data: valid ? { valid: true } : null, error: valid ? undefined : 'Invalid or expired token' });
});

// POST /api/auth/db-status — Check if database is fresh/empty (data may have been lost)
app.post('/api/auth/db-status', (req, res) => {
    try {
        // Count total users
        const totalUsers = db.prepare("SELECT COUNT(*) as count FROM users").get();
        // Count non-admin users (operator, accountant, staff, agent roles)
        const nonAdminUsers = db.prepare("SELECT COUNT(*) as count FROM users WHERE role != 'admin'").get();
        // Count admin users
        const adminUsers = db.prepare("SELECT COUNT(*) as count FROM users WHERE role = 'admin'").get();
        // Count business records (parties, products, sales, purchases, milk_collections)
        const parties = db.prepare("SELECT COUNT(*) as count FROM parties").get();
        const products = db.prepare("SELECT COUNT(*) as count FROM products").get();
        const sales = db.prepare("SELECT COUNT(*) as count FROM sales").get();
        const purchases = db.prepare("SELECT COUNT(*) as count FROM purchases").get();
        const milkCollections = db.prepare("SELECT COUNT(*) as count FROM milk_collections").get();

        const totalBusinessRecords = parties.count + products.count + sales.count + purchases.count + milkCollections.count;

        // Determine DB state
        let state = 'established';
        let message = '';
        let severity = 'info';

        if (totalUsers.count === 0) {
            state = 'empty';
            message = 'The database appears to be empty. No users or data found. This is a fresh installation.';
            severity = 'warning';
        } else if (nonAdminUsers.count === 0 && totalBusinessRecords === 0) {
            state = 'fresh';
            message = '⚠️ This appears to be a fresh database. Only the default admin user exists with no business data. If you expected to see your existing data, it may have been lost due to a server restart without persistent storage.';
            severity = 'danger';
        } else if (nonAdminUsers.count === 0 && totalBusinessRecords > 0) {
            state = 'minimal';
            message = 'This database has business records but only the default admin user. You may want to create additional user accounts.';
            severity = 'info';
        } else {
            message = 'Database is established with ' + totalUsers.count + ' user(s) and ' + totalBusinessRecords + ' business record(s).';
        }

        // Count available backups
        let backupCount = 0;
        try {
            const backups = ops.listBackups(path.join(dbDir, 'dairy-plant.db'));
            backupCount = backups.length;
        } catch (e) { /* ignore */ }

        res.json({
            success: true,
            data: {
                state: state,
                message: message,
                severity: severity,
                stats: {
                    totalUsers: totalUsers.count,
                    adminUsers: adminUsers.count,
                    nonAdminUsers: nonAdminUsers.count,
                    parties: parties.count,
                    products: products.count,
                    sales: sales.count,
                    purchases: purchases.count,
                    milkCollections: milkCollections.count,
                    totalBusinessRecords: totalBusinessRecords
                },
                backupsAvailable: backupCount
            }
        });
    } catch (err) {
        res.json({ success: false, error: err.message });
    }
});

// POST /api/auth/me — Get current user info (id, username, role)
app.post('/api/auth/me', (req, res) => {
    const token = extractToken(req);
    const tokenData = tokenStore.get(token);
    if (!tokenData) {
        return res.json({ success: false, error: 'Not authenticated' });
    }
    // Get full user info from DB
    const userId = tokenData.userId;
    if (userId) {
        const user = db.prepare("SELECT id, username, role, password_hash FROM users WHERE id = ?").get(userId);
        if (user) {
            return res.json({ success: true, data: { id: user.id, username: user.username, role: user.role, mustChangePassword: auth.isDefaultPassword(user.password_hash) } });
        }
    }
    // Fallback for env-var based auth (no userId in token)
    const adminUser = db.prepare("SELECT id, username, role, password_hash FROM users WHERE username = ?").get(AUTH_USERNAME);
    const mustChangePassword = adminUser ? auth.isDefaultPassword(adminUser.password_hash) : false;
    return res.json({ success: true, data: { id: null, username: tokenData.username || 'admin', role: 'admin', mustChangePassword } });
});

// ──────────────────────────────────────────────────────────────
// User Management Routes (auth required, admin-only for writes)
// ──────────────────────────────────────────────────────────────

// POST /api/auth/users/list — List all users (admin only)
app.post('/api/auth/users/list', requireRole('admin'), (req, res) => {
    try {
        const users = db.prepare("SELECT id, username, role, is_active, created_at FROM users ORDER BY id").all();
        return res.json({ success: true, data: users });
    } catch (err) {
        return res.json({ success: false, error: err.message });
    }
});

// POST /api/auth/users/create — Create a new user (admin only)
app.post('/api/auth/users/create', requireRole('admin'), (req, res) => {
    const token = extractToken(req);
    const tokenData = tokenStore.get(token);
    const isAdmin = tokenData && tokenData.role === 'admin';

    // Allow if env var admin or DB admin
    if (!isAdmin) {
        return res.json({ success: false, error: 'Only admin can create users' });
    }

    const { username, password, role } = req.body || {};
    if (!username || !password) {
        return res.json({ success: false, error: 'Username and password are required' });
    }
    if (username.length < 3) {
        return res.json({ success: false, error: 'Username must be at least 3 characters' });
    }
    if (password.length < auth.MIN_PASSWORD_LENGTH) {
        return res.json({ success: false, error: `Password must be at least ${auth.MIN_PASSWORD_LENGTH} characters` });
    }

    // One user-creation path for web and desktop: shared/auth validates the
    // role against VALID_ROLES (admin, operator, accountant, staff, agent,
    // viewer) so a read-only 'viewer' account can actually be created here
    // instead of being silently downgraded to 'operator'.
    const result = auth.createUser(db, { username, password, role });
    if (!result.success) {
        return res.json({ success: false, error: result.error });
    }
    return res.json({ success: true, data: { message: `User '${username}' created successfully`, user: result.data } });
});

// POST /api/auth/users/delete — Delete a user (admin only)
app.post('/api/auth/users/delete', requireRole('admin'), (req, res) => {
    const token = extractToken(req);
    const tokenData = tokenStore.get(token);
    const isAdmin = tokenData && tokenData.role === 'admin';

    if (!isAdmin) {
        return res.json({ success: false, error: 'Only admin can delete users' });
    }

    const { id } = req.body || {};
    if (!id) {
        return res.json({ success: false, error: 'User ID is required' });
    }

    try {
        // Don't allow deleting yourself
        const currentUser = db.prepare("SELECT id FROM users WHERE username = ?").get(AUTH_USERNAME);
        if (id == (currentUser ? currentUser.id : 1)) {
            return res.json({ success: false, error: 'Cannot delete the primary admin user' });
        }
        const target = db.prepare("SELECT id, username FROM users WHERE id = ?").get(id);
        db.prepare("DELETE FROM users WHERE id = ?").run(id);
        // Invalidate every live session belonging to the deleted user — the
        // token alone must never keep working after the row is gone.
        let sessionsKilled = 0;
        for (const [tok, td] of tokenStore.entries()) {
            if (td.userId && String(td.userId) === String(id)) { tokenStore.delete(tok); sessionsKilled++; }
        }
        logAudit(db, 'users', id, 'delete', target || null, { sessions_invalidated: sessionsKilled }, req.user?.id || null);
        return res.json({ success: true, data: { message: 'User deleted', sessions_invalidated: sessionsKilled } });
    } catch (err) {
        return res.json({ success: false, error: err.message });
    }
});

// POST /api/auth/users/change-password — Change own password
// Change-own-password is self-service: ANY authenticated user may change their
// own password (requireRole('operator') here wrongly locked out staff/agent).
app.post('/api/auth/users/change-password', (req, res) => {
    const token = extractToken(req);
    const tokenData = tokenStore.get(token);
    if (!tokenData) {
        return res.json({ success: false, error: 'Authentication required' });
    }

    const { currentPassword, newPassword } = req.body || {};
    if (!currentPassword || !newPassword) {
        return res.json({ success: false, error: 'Current and new password are required' });
    }
    if (newPassword.length < auth.MIN_PASSWORD_LENGTH) {
        return res.json({ success: false, error: `New password must be at least ${auth.MIN_PASSWORD_LENGTH} characters` });
    }

    // Change the password of the *currently logged-in* user.
    let userId = tokenData.userId;
    if (!userId) {
        // env-var admin token (no userId) → fall back to the env admin row
        const envAdmin = db.prepare("SELECT id FROM users WHERE username = ?").get(AUTH_USERNAME);
        userId = envAdmin ? envAdmin.id : 1;
    }

    // Verify current password
    const user = db.prepare("SELECT id, password_hash FROM users WHERE id = ?").get(userId);
    if (!user) {
        return res.json({ success: false, error: 'User not found' });
    }
    if (!auth.verifyPassword(currentPassword, user.password_hash)) {
        return res.json({ success: false, error: 'Current password is incorrect' });
    }

    try {
        const hashed = auth.hashPassword(newPassword);
        db.prepare("UPDATE users SET password_hash = ?, updated_at = datetime('now', 'localtime') WHERE id = ?").run(hashed, userId);
        return res.json({ success: true, data: { message: 'Password changed successfully' } });
    } catch (err) {
        return res.json({ success: false, error: err.message });
    }
});

// ──────────────────────────────────────────────────────────────
// Public Registration & Password Reset (no auth required)
// ──────────────────────────────────────────────────────────────

// POST /api/auth/register — Create a new user account
// Open registration is allowed while the database is still in its initial
// state (no non-admin users yet). Once the owner has set up their team,
// creating accounts requires an admin login. This makes the login page's
// "Create New Account" button work on a fresh Render deployment without
// leaving permanent open registration on an established database.
app.post('/api/auth/register', (req, res) => {
    // A hosted mirror closes public account creation outright: its accounts are
    // managed from the desktop app, never from a public URL.
    if (process.env.DISABLE_REGISTRATION === '1' || process.env.DISABLE_REGISTRATION === 'true') {
        return res.status(403).json({ success: false, error: 'Account creation is disabled on this server. Please contact your administrator.' });
    }
    // Public registration is allowed ONLY while the database has zero users.
    // Once any account exists (even when it is the only admin), creating a new
    // account requires an authenticated admin. The first account is the admin.
    const totalUsers = (() => {
        try { return db.prepare('SELECT COUNT(*) AS count FROM users').get().count; } catch (e) { return 0; }
    })();
    const adminAuthed = isAdminToken(extractToken(req));
    if (!adminAuthed && totalUsers > 0) {
        return res.status(403).json({ success: false, error: 'Account creation is restricted. Ask your administrator to create your account.' });
    }
    const { username, password } = req.body || {};

    if (!username || !password) {
        return res.json({ success: false, error: 'Username and password are required' });
    }
    if (String(username).length < 3) {
        return res.json({ success: false, error: 'Username must be at least 3 characters' });
    }
    if (String(password).length < auth.MIN_PASSWORD_LENGTH) {
        return res.json({ success: false, error: `Password must be at least ${auth.MIN_PASSWORD_LENGTH} characters` });
    }

    try {
        const role = (totalUsers === 0 || !adminAuthed) ? 'admin' : 'operator';
        // On a fresh database the first account is admin; an admin may create
        // an operator through this route. All other attempts were blocked above.
        const finalRole = totalUsers === 0 ? 'admin' : (adminAuthed ? role : 'operator');
        const result = auth.createUser(db, { username, password, role: finalRole });
        if (!result.success) return res.json(result);

        // Auto-login the new account (session mode — no remember me).
        const token = crypto.randomBytes(32).toString('hex');
        tokenStore.set(token, { createdAt: Date.now(), ttlMs: SESSION_TTL_MS, userId: result.data.id, role: result.data.role, username: result.data.username, rememberMe: false });
        res.cookie('auth_token', token, sessionCookieOptions(req, SESSION_TTL_MS, false));
        return res.json({ success: true, data: { message: `Account '${username}' created successfully!` } });
    } catch (err) {
        return res.json({ success: false, error: err.message });
    }
});

// POST /api/auth/reset-password — reset a user's password (ADMIN ONLY).
// The old public "default password" path let anyone take over a legacy
// admin123 account; password reset now always requires a logged-in admin.
app.post('/api/auth/reset-password', (req, res) => {
    const { username, newPassword } = req.body || {};
    const adminAuthed = isAdminToken(extractToken(req));
    if (!adminAuthed) {
        return res.status(403).json({ success: false, error: 'Only an administrator can reset a password. Log in as admin first.' });
    }

    if (!username || !newPassword) {
        return res.json({ success: false, error: 'Username and new password are required' });
    }
    if (newPassword.length < auth.MIN_PASSWORD_LENGTH) {
        return res.json({ success: false, error: `New password must be at least ${auth.MIN_PASSWORD_LENGTH} characters` });
    }

    try {
        const user = db.prepare("SELECT id, username FROM users WHERE username = ?").get(username);
        if (!user) {
            return res.json({ success: false, error: 'Username not found. Please check and try again.' });
        }

        const hashed = auth.hashPassword(newPassword);
        db.prepare("UPDATE users SET password_hash = ?, updated_at = datetime('now', 'localtime') WHERE id = ?").run(hashed, user.id);

        return res.json({ success: true, data: { message: `Password for '${username}' has been reset successfully! You can now login with your new password.` } });
    } catch (err) {
        return res.json({ success: false, error: err.message });
    }
});

// ──────────────────────────────────────────────────────────────
// Auth Middleware
// ──────────────────────────────────────────────────────────────

function extractToken(req) {
    const auth = req.headers['authorization'] || '';
    const match = auth.match(/^Bearer\s+(.+)$/i);
    if (match) return match[1];
    if (req.cookies && req.cookies.auth_token) {
        return req.cookies.auth_token;
    }
    return null;
}

function isValidToken(token) {
    if (!token || !tokenStore.has(token)) return false;
    const entry = tokenStore.get(token);
    const ttl = entry.ttlMs || SESSION_TTL_MS; // Default to session TTL if not set
    if (Date.now() - entry.createdAt > ttl) {
        tokenStore.delete(token);
        return false;
    }
    // Only update lastActivity for session-mode tokens, not remember-me tokens
    // This prevents remember-me tokens from extending indefinitely
    if (entry.ttlMs !== REMEMBER_TTL_MS) {
        entry.createdAt = Date.now(); // Slide for session tokens
    }
    return true;
}

/**
 * True when the authenticated user's stored credential is still the default
 * password (admin123) — the app must force a password change before use.
 */
function isForcedPasswordChange(tokenData) {
    if (!tokenData) return false;
    if (tokenData.userId) {
        const user = db.prepare("SELECT password_hash FROM users WHERE id = ?").get(tokenData.userId);
        return user ? auth.isDefaultPassword(user.password_hash) : false;
    }
    // env-var admin token (no userId)
    const adminUser = db.prepare("SELECT password_hash FROM users WHERE username = ?").get(AUTH_USERNAME);
    if (adminUser) return auth.isDefaultPassword(adminUser.password_hash);
    return false; // no default credential exists any more
}

function requireAuth(req, res, next) {
    if (!req.path.startsWith('/api/')) {
        return next();
    }
    // Only skip auth for public authentication endpoints
    // Routes like /api/auth/users/* need req.user set for requireRole() to work
    const PUBLIC_AUTH_PATHS = ['/api/auth/login', '/api/auth/logout', '/api/auth/register',
                               '/api/auth/reset-password', '/api/auth/verify', '/api/auth/db-status'];
    if (PUBLIC_AUTH_PATHS.includes(req.path)) {
        return next();
    }
    if (req.path === '/api/health') {
        return next();
    }    const token = extractToken(req);
    if (!isValidToken(token)) {
        return res.status(401).json({ success: false, error: 'Authentication required' });
    }
    // Set req.user with user info from token for audit logging.
    // SECURITY: the token's user row is re-read from the database on EVERY
    // request. A deleted or disabled user is rejected immediately — their
    // in-memory token alone never grants access, and there is NO fallback that
    // turns an unknown user into an admin.
    const tokenData = tokenStore.get(token);
    if (tokenData && tokenData.userId) {
        const user = db.prepare("SELECT id, username, role, is_active FROM users WHERE id = ?").get(tokenData.userId);
        if (!user) {
            // User was deleted after this token was issued — kill the session.
            tokenStore.delete(token);
            return res.status(401).json({ success: false, error: 'Session invalid — this user no longer exists. Please log in again.' });
        }
        if (user.is_active === 0) {
            tokenStore.delete(token);
            return res.status(401).json({ success: false, error: 'This account is disabled. Please contact your administrator.' });
        }
        // Role is read from the CURRENT database row, never from the old token.
        req.user = user;
    }
    // Fallback: env-var admin token (no userId). Resolve the real user row so
    // the role is still authoritative. No row means no identity — never invent
    // an admin from token claims.
    if (!req.user) {
        const envUser = db.prepare("SELECT id, username, role, is_active FROM users WHERE username = ?").get(tokenData?.username || AUTH_USERNAME);
        if (!envUser || envUser.is_active === 0) {
            tokenStore.delete(token);
            return res.status(401).json({ success: false, error: 'Session invalid. Please log in again.' });
        }
        req.user = envUser;
    }

    // ── Force password change: block the app while the default credential is in use ──
    // Only the change-password endpoint is allowed until the password is updated.
    if (isForcedPasswordChange(tokenData) && req.path !== '/api/auth/users/change-password') {
        return res.status(403).json({
            success: false,
            code: 'PASSWORD_CHANGE_REQUIRED',
            error: 'You must change the default password before using the app.'
        });
    }
    next();
}

/**
 * Role-based authorization middleware.
 * Returns 403 if the authenticated user's role is below the minimum required level.
 * Role hierarchy: agent (1) < staff (2) < operator (3) < accountant (4) < admin (5)
 *
 * First checks req.user (set by requireAuth middleware).
 * Falls back to extracting role directly from the auth token (for routes where
 * requireAuth may not have set req.user, like /api/auth/users/* routes).
 */
function requireRole(minRole) {
    // 'viewer' (0) is the read-only mobile role: below every write level.
    const hierarchy = { viewer: 0, agent: 1, staff: 2, operator: 3, accountant: 4, admin: 5 };
    return (req, res, next) => {
        // req.user is set by requireAuth and always reflects the CURRENT
        // database row (deleted users never get this far). The token fallback
        // below only exists for routes reached without requireAuth.
        let role = req.user?.role;

        if (!role) {
            const token = extractToken(req);
            const tokenData = token ? tokenStore.get(token) : null;
            if (tokenData) {
                if (tokenData.userId) {
                    // Re-read the live role — a demoted user must not ride an old token
                    const user = db.prepare("SELECT id, username, role, is_active FROM users WHERE id = ?").get(tokenData.userId);
                    if (!user) {
                        tokenStore.delete(token);
                        return res.status(401).json({ success: false, error: 'Session invalid — this user no longer exists. Please log in again.' });
                    }
                    req.user = user;
                    role = user.role;
                } else {
                    // No user row -> no role. Resolve the env admin row from DB.
                    const envUser = db.prepare("SELECT id, username, role, is_active FROM users WHERE username = ?").get(tokenData.username || AUTH_USERNAME);
                    if (!envUser || envUser.is_active === 0) {
                        tokenStore.delete(token);
                        return res.status(401).json({ success: false, error: 'Session invalid. Please log in again.' });
                    }
                    req.user = envUser;
                    role = envUser.role;
                }
            }
        }

        const userLevel = hierarchy[role] || 0;
        const requiredLevel = hierarchy[minRole];
        if (!requiredLevel || userLevel < requiredLevel) {
            return res.status(403).json({ 
                success: false, 
                error: `Access denied. Requires '${minRole}' role or higher. Your role: '${role || 'none'}'` 
            });
        }
        next();
    };
}

function webAuthRedirect(req, res, next) {
    // /m is the mobile app: it authenticates itself and shows its own login
    // screen, so the desktop redirect must not take it to /login.
    if (req.path === '/m' || req.path.startsWith('/m/')) {
        return next();
    }
    if (req.path === '/login' || req.path.startsWith('/api/') || req.path.startsWith('/assets/')) {
        return next();
    }
    if (req.path.endsWith('.css') || req.path.endsWith('.js') || req.path.endsWith('.png') || req.path.endsWith('.ico')) {
        return next();
    }
    if (!isValidToken(extractToken(req))) {
        return res.redirect('/login');
    }
    next();
}

// ──────────────────────────────────────────────────────────────
// App version (public — read by login screen and Settings > About)
// ──────────────────────────────────────────────────────────────
let APP_VERSION = 'unknown';
try {
    APP_VERSION = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8')).version || APP_VERSION;
} catch (e) { /* fall back to 'unknown' */ }
app.get('/api/version', (req, res) => {
    res.json({ success: true, data: { version: APP_VERSION } });
});

// ──────────────────────────────────────────────────────────────
// Desktop → cloud snapshot ingest (read-only mirror)
// ──────────────────────────────────────────────────────────────
// Registered BEFORE requireAuth (a publish job has no interactive login).
// Protected by a shared secret (MOBILE_SYNC_TOKEN). The whole database is
// replaced atomically — no row is merged, so a duplicate transaction is
// impossible. If the upload fails any check, the previous snapshot keeps
// serving and nothing changes.
app.post('/api/sync/ingest', async (req, res) => {
    const expected = process.env.MOBILE_SYNC_TOKEN || '';
    if (!expected) {
        return res.status(503).json({ success: false, error: 'Snapshot ingest is not configured on this server (MOBILE_SYNC_TOKEN is not set).' });
    }
    const provided = String(req.headers['x-sync-token'] || '');
    const a = Buffer.from(provided);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        return res.status(401).json({ success: false, error: 'Invalid sync token' });
    }

    const { fileBase64, checksum, dataAsOfBs, source } = req.body || {};
    if (!fileBase64) {
        return res.status(400).json({ success: false, error: 'fileBase64 is required' });
    }

    let tmpPath = null;
    let src = null;
    try {
        const Database = require('better-sqlite3');
        const buf = Buffer.from(fileBase64, 'base64');
        if (buf.length === 0) {
            return res.status(400).json({ success: false, error: 'Uploaded snapshot is empty' });
        }
        const actual = crypto.createHash('sha256').update(buf).digest('hex');
        if (checksum && String(checksum).toLowerCase() !== actual) {
            return res.status(400).json({ success: false, error: 'Checksum mismatch — the upload is incomplete or was altered. Previous snapshot is still serving.' });
        }

        tmpPath = path.join(dbDir, `snapshot-ingest-${Date.now()}.tmp`);
        fs.writeFileSync(tmpPath, buf);

        // Verify the upload BEFORE it can reach the live file.
        const probe = new Database(tmpPath, { readonly: true, fileMustExist: true });
        let integrity;
        try {
            integrity = probe.pragma('integrity_check', { simple: true });
            // The snapshot must at least be this application's database.
            probe.prepare('SELECT COUNT(*) AS c FROM parties').get();
            probe.prepare('SELECT COUNT(*) AS c FROM ledger_entries').get();
        } finally {
            probe.close();
        }
        if (String(integrity || '').toLowerCase() !== 'ok') {
            fs.unlinkSync(tmpPath); tmpPath = null;
            return res.status(400).json({ success: false, error: `Snapshot failed SQLite integrity_check (${integrity}). Previous snapshot is still serving.` });
        }

        // Keep the mirror's own logins across a snapshot replacement — a publish
        // must not sign the phone (or the owner) out.
        let keepSessions = [];
        try { keepSessions = db.prepare('SELECT * FROM sessions').all(); } catch (e) { keepSessions = []; }

        // Copy the verified snapshot into the live database through SQLite's own
        // backup API (a consistent page copy), never by renaming a file that an
        // open connection is reading.
        src = new Database(tmpPath, { readonly: true, fileMustExist: true });
        await src.backup(dbPath);
        src.close(); src = null;
        fs.unlinkSync(tmpPath); tmpPath = null;

        try {
            db.prepare('DELETE FROM sessions').run();
            const ins = db.prepare('INSERT OR REPLACE INTO sessions (token, created_at, ttl_ms, user_id, role, username, remember_me) VALUES (?,?,?,?,?,?,?)');
            for (const s of keepSessions) ins.run(s.token, s.created_at, s.ttl_ms, s.user_id, s.role, s.username, s.remember_me);
        } catch (e) { /* sessions are rebuilt on next login anyway */ }

        const revision = (() => {
            try {
                const row = db.prepare('SELECT revision FROM sync_state WHERE id = 1').get();
                return row ? (Number(row.revision) || 0) + 1 : 1;
            } catch (e) { return 1; }
        })();
        const publishedAt = new Date().toISOString();
        try {
            db.prepare(`INSERT INTO sync_state (id, published_at, data_as_of_bs, revision, source, checksum)
                        VALUES (1, ?, ?, ?, ?, ?)
                        ON CONFLICT(id) DO UPDATE SET
                            published_at = excluded.published_at,
                            data_as_of_bs = excluded.data_as_of_bs,
                            revision = excluded.revision,
                            source = excluded.source,
                            checksum = excluded.checksum`)
                .run(publishedAt, String(dataAsOfBs || ''), revision, String(source || ''), actual);
        } catch (e) { console.warn('  ⚠️ sync_state not recorded:', e.message); }

        console.log(`  📱 Snapshot ingested: revision ${revision}, data as of ${dataAsOfBs || 'unknown'}`);
        return res.json({ success: true, data: { revision, published_at: publishedAt, data_as_of_bs: dataAsOfBs || '', checksum: actual } });
    } catch (err) {
        if (src) { try { src.close(); } catch (e) { /* ignore */ } }
        if (tmpPath) { try { fs.unlinkSync(tmpPath); } catch (e) { /* ignore */ } }
        console.error('Snapshot ingest failed:', err.message);
        return res.status(500).json({ success: false, error: 'Snapshot ingest failed. Previous snapshot is still serving. (' + err.message + ')' });
    }
});

// ──────────────────────────────────────────────────────────────
// WhatsApp Business Cloud API webhook (registered BEFORE requireAuth — Meta
// cannot log in; authenticity comes from the X-Hub-Signature-256 HMAC).
// GET  = Meta's subscription handshake (verify token from Settings).
// POST = message status events ("sent"/"delivered"/"read"/"failed").
// Delivery status is only ever taken from these signed events; an accepted API
// request alone never becomes "delivered".
// ──────────────────────────────────────────────────────────────
app.get('/api/whatsapp/webhook', (req, res) => {
    let expected = '';
    try { expected = String(ops.getSettings(db).wa_verify_token || ''); } catch (e) { expected = ''; }
    const mode = req.query['hub.mode'];
    const token = String(req.query['hub.verify_token'] || '');
    const challenge = req.query['hub.challenge'];
    if (mode === 'subscribe' && expected && token === expected) {
        return res.status(200).send(String(challenge || ''));
    }
    return res.sendStatus(403);
});

app.post('/api/whatsapp/webhook', (req, res) => {
    let settings;
    try { settings = ops.getSettings(db); } catch (e) { settings = {}; }
    const secret = String(settings.wa_app_secret || '');
    if (!secret) {
        console.warn('WhatsApp webhook: no App Secret configured — event refused');
        return res.status(503).json({ success: false, error: 'WhatsApp App Secret is not configured' });
    }
    if (!ops.verifyWhatsAppSignature(req.rawBody, req.get('x-hub-signature-256'), secret)) {
        console.warn('WhatsApp webhook: invalid signature — event refused');
        return res.sendStatus(403);
    }
    let applied = 0;
    try {
        const events = ops.parseWhatsAppWebhook(req.body || {});
        for (const event of events) {
            const result = ops.applyWhatsAppWebhookEvent(db, event, { rawPayload: req.body });
            if (result && result.applied) applied++;
        }
    } catch (err) {
        console.error('WhatsApp webhook processing failed:', err.message);
        // Acknowledge so Meta does not hammer the endpoint; the event is lost
        // only for an unexpected local error, never for a bad signature.
        return res.sendStatus(200);
    }
    console.log(`WhatsApp webhook: ${applied} status event(s) applied`);
    return res.sendStatus(200);
});

app.use(requireAuth);
app.use(webAuthRedirect);

// ──────────────────────────────────────────────────────────────
// Excel data update (upload a Dairy Account Pro Excel file)
// ──────────────────────────────────────────────────────────────
app.post('/api/excel/import', requireRole('admin'), (req, res) => {
    const { fileName, fileBase64, mode } = req.body || {};
    if (!fileBase64) {
        return res.status(400).json({ success: false, error: 'fileBase64 is required — upload the Dairy Account Pro Excel file.' });
    }

    let tmpPath = null;
    try {
        const buf = Buffer.from(fileBase64, 'base64');
        if (buf.length === 0) {
            return res.status(400).json({ success: false, error: 'Uploaded file is empty.' });
        }
        tmpPath = path.join(os.tmpdir(), `prarambha-excel-${Date.now()}.xlsx`);
        fs.writeFileSync(tmpPath, buf);

        const importMode = mode === 'fresh' ? 'fresh' : 'upsert';
        console.log(`  📂 Web: importing ${fileName || 'Excel file'} (${importMode})`);
        const results = excelImport.runExcelImport(db, tmpPath, {
            mode: importMode,
            log: (msg) => console.log(msg)
        });
        res.json({ success: true, data: { mode: importMode, fileName, results } });
    } catch (err) {
        console.error('  ❌ Web Excel import failed:', err.message);
        res.status(500).json({ success: false, error: err.message });
    } finally {
        if (tmpPath) { try { fs.unlinkSync(tmpPath); } catch (e) { /* ignore */ } }
    }
});

// ──────────────────────────────────────────────────────────────
// Health check
// ──────────────────────────────────────────────────────────────
app.get('/api/health', (req, res) => {
    res.json({ success: true, data: { status: 'ok', time: new Date().toISOString() } });
});

// ──────────────────────────────────────────────────────────────
// Dashboard
// ──────────────────────────────────────────────────────────────
app.post('/api/dashboard', (req, res) => {
    res.json(safeRun(() => ops.getDashboard(db)));
});

// Global search across all modules (read-only)
app.post('/api/search', (req, res) => {
    res.json(safeRun(() => ops.globalSearch(db, req.body || {})));
});

// ──────────────────────────────────────────────────────────────
// Mobile (iPhone / Home-Screen PWA) — READ-ONLY views
// ──────────────────────────────────────────────────────────────
// Every endpoint below is a GET-equivalent read served from the SAME
// operations as the desktop screens. There is deliberately no mobile write
// endpoint: the phone cannot alter a single accounting row.
const mobileOps = require('./shared/operations/mobile');

app.post('/api/mobile/summary', (req, res) => {
    res.json(safeRun(() => mobileOps.mobileSummary(db)));
});

app.post('/api/mobile/parties', (req, res) => {
    const body = req.body || {};
    res.json(safeRun(() => mobileOps.mobileSearchParties(db, {
        query: body.query, type: body.type, limit: body.limit
    })));
});

app.post('/api/mobile/party', (req, res) => {
    const body = req.body || {};
    if (!body.party_id) {
        return res.status(400).json({ success: false, error: 'party_id is required' });
    }
    res.json(safeRun(() => mobileOps.mobilePartyView(db, {
        party_id: body.party_id,
        from_date: body.from_date,
        to_date: body.to_date,
        transaction_type: body.transaction_type,
        source: body.source,
        reference: body.reference,
        milk_type: body.milk_type,
        shift: body.shift
    })));
});

app.post('/api/mobile/receivables', (req, res) => {
    const body = req.body || {};
    res.json(safeRun(() => mobileOps.mobileReceivables(db, { as_of_date: body.as_of_date })));
});

app.post('/api/mobile/payables', (req, res) => {
    const body = req.body || {};
    res.json(safeRun(() => mobileOps.mobilePayables(db, { as_of_date: body.as_of_date })));
});

app.post('/api/mobile/bank', (req, res) => {
    res.json(safeRun(() => mobileOps.mobileBank(db, req.body || {})));
});
app.post('/api/mobile/sync-state', (req, res) => {
    res.json(safeRun(() => mobileOps.mobileSyncState(db)));
});

// ──────────────────────────────────────────────────────────────
// Parties
// ──────────────────────────────────────────────────────────────
app.post('/api/parties/list', (req, res) => {
    res.json(safeRun(() => ops.listParties(db, req.body || {})));
});

app.post('/api/parties/get', (req, res) => {
    res.json(safeRun(() => ops.getParty(db, req.body.id)));
});

app.post('/api/parties/save', requireRole('operator'), (req, res) => {
    const validationError = validateParty(req.body);
    if (validationError) return res.json({ success: false, error: validationError });
    res.json(safeRun(() => ops.saveParty(db, req.body)));
});

app.post('/api/parties/delete', requireRole('operator'), (req, res) => {
    res.json(safeRun(() => ops.deleteParty(db, req.body.id, req.user?.id)));
});

app.post('/api/parties/ledger', (req, res) => {
    res.json(safeRun(() => ops.getPartyLedger(db, req.body || {})));
});

// ──────────────────────────────────────────────────────────────
// Products
// ──────────────────────────────────────────────────────────────
app.post('/api/products/list', (req, res) => {
    res.json(safeRun(() => ops.listProducts(db, req.body || {})));
});

app.post('/api/products/get', (req, res) => {
    res.json(safeRun(() => ops.getProduct(db, req.body.id)));
});

app.post('/api/products/save', requireRole('operator'), (req, res) => {
    const validationError = validateProduct(req.body);
    if (validationError) return res.json({ success: false, error: validationError });
    res.json(safeRun(() => ops.saveProduct(db, { ...req.body, created_by: req.user?.id || null })));
});

app.post('/api/products/delete', requireRole('operator'), (req, res) => {
    res.json(safeRun(() => ops.deleteProduct(db, req.body.id, req.user?.id)));
});

app.post('/api/products/rate-history', (req, res) => {
    res.json(safeRun(() => ops.getProductRateHistory(db, req.body || {})));
});

// ──────────────────────────────────────────────────────────────
// Units of measure (product purchase / sales / stock units)
// ──────────────────────────────────────────────────────────────
app.post('/api/units/list', (req, res) => {
    res.json(safeRun(() => ops.listUnits(db, req.body || {})));
});

app.post('/api/units/save', requireRole('operator'), (req, res) => {
    res.json(safeRun(() => ops.saveUnit(db, req.body || {})));
});

app.post('/api/units/deactivate', requireRole('operator'), (req, res) => {
    res.json(safeRun(() => ops.deactivateUnit(db, req.body.code)));
});

app.post('/api/units/usage', (req, res) => {
    res.json(safeRun(() => ops.unitUsage(db, req.body.code)));
});

app.post('/api/units/product-settings', (req, res) => {
    res.json(safeRun(() => ops.productUnitSettings(db, req.body || {})));
});

// ──────────────────────────────────────────────────────────────
// Stock
// ──────────────────────────────────────────────────────────────
app.post('/api/stock/current', (req, res) => {
    res.json(safeRun(() => ops.getCurrentStock(db, req.body || {})));
});

app.post('/api/stock/movements', (req, res) => {
    res.json(safeRun(() => ops.getStockMovements(db, req.body || {})));
});

app.post('/api/stock/adjust', requireRole('operator'), (req, res) => {
    const validationError = validateStockAdjust(req.body);
    if (validationError) return res.json({ success: false, error: validationError });
    res.json(safeRun(() => ops.adjustStock(db, req.body, req.user?.id || null)));
});

// ──────────────────────────────────────────────────────────────
// Sales
// ──────────────────────────────────────────────────────────────
app.post('/api/sales/list', (req, res) => {
    res.json(safeRun(() => ops.listSales(db, req.body || {})));
});

app.post('/api/sales/get', (req, res) => {
    res.json(safeRun(() => ops.getSale(db, req.body.id)));
});

app.post('/api/sales/save', requireRole('operator'), (req, res) => {
    const validationError = validateSale(req.body);
    if (validationError) return res.json({ success: false, error: validationError });
    res.json(safeRun(() => ops.saveSale(db, { ...req.body, created_by: req.user?.id || null })));
});

app.post('/api/sales/delete', requireRole('accountant'), (req, res) => {
    const b = { ...(req.body || {}) }; delete b.approved_by;
    res.json(safeRun(() => ops.deleteSale(db, b.id, req.user?.id, b)));
});

app.post('/api/sales/cancel', requireRole('accountant'), (req, res) => {
    // Maker-checker: the approver is verified from username + password, never
    // from a user id supplied by the client.
    const b = { ...(req.body || {}) }; delete b.approved_by;
    res.json(safeRun(() => ops.cancelSale(db, b.id, { ...b, changedBy: req.user?.id || null })));
});

// ──────────────────────────────────────────────────────────────
// Billing & Voucher Control (numbering, cancellation, print log)
// ──────────────────────────────────────────────────────────────
app.post('/api/documents/sequence-register', requireRole('staff'), (req, res) => {
    res.json(safeRun(() => ops.getSequenceRegister(db, req.body || {})));
});

app.post('/api/documents/billing-dashboard', requireRole('staff'), (req, res) => {
    res.json(safeRun(() => ops.getBillingControlDashboard(db, req.body || {})));
});

app.post('/api/documents/peek-number', requireRole('staff'), (req, res) => {
    res.json(safeRun(() => ops.peekDocumentNo(db, req.body.doc_type, req.body.fy, req.body.outlet)));
});

app.post('/api/documents/print-log', requireRole('staff'), (req, res) => {
    res.json(safeRun(() => ops.logDocumentPrint(db, { ...(req.body || {}), userId: req.user?.id || null })));
});

app.post('/api/documents/print-history', requireRole('staff'), (req, res) => {
    res.json(safeRun(() => ops.getPrintHistory(db, req.body || {})));
});

app.post('/api/documents/cancellations', requireRole('staff'), (req, res) => {
    res.json(safeRun(() => ops.listCancellations(db, req.body || {})));
});

// ──────────────────────────────────────────────────────────────
// Statutory compliance: VAT tax invoice, returns, general ledger,
// TDS, fixed assets, attachments, CBMS
// ──────────────────────────────────────────────────────────────
app.post('/api/tax-invoice/get', requireRole('staff'), (req, res) => {
    res.json(safeRun(() => ops.getTaxInvoice(db, req.body && req.body.id)));
});
app.post('/api/statutory/settings-get', requireRole('staff'), (req, res) => {
    res.json(safeRun(() => ops.getStatutorySettings(db)));
});
app.post('/api/statutory/settings-save', requireRole('accountant'), (req, res) => {
    res.json(safeRun(() => ops.saveStatutorySettings(db, { ...(req.body || {}), changed_by: req.user?.id || null })));
});

app.post('/api/credit-notes/list', requireRole('staff'), (req, res) => {
    res.json(safeRun(() => ops.listCreditNotes(db, req.body || {})));
});
app.post('/api/credit-notes/get', requireRole('staff'), (req, res) => {
    res.json(safeRun(() => ops.getCreditNote(db, req.body.id)));
});
app.post('/api/credit-notes/save', requireRole('operator'), (req, res) => {
    res.json(safeRun(() => ops.saveCreditNote(db, { ...(req.body || {}), created_by: req.user?.id || null })));
});
app.post('/api/credit-notes/cancel', requireRole('accountant'), (req, res) => {
    res.json(safeRun(() => ops.cancelCreditNote(db, req.body.id, { ...(req.body || {}), changedBy: req.user?.id || null })));
});

app.post('/api/general-ledger/journal', requireRole('staff'), (req, res) => {
    res.json(safeRun(() => ops.getJournal(db, req.body || {})));
});
app.post('/api/general-ledger/trial-balance', requireRole('staff'), (req, res) => {
    res.json(safeRun(() => ops.getTrialBalance(db, req.body || {})));
});
app.post('/api/general-ledger/balance-sheet', requireRole('staff'), (req, res) => {
    res.json(safeRun(() => ops.getBalanceSheet(db, req.body || {})));
});
app.post('/api/general-ledger/cash-flow', requireRole('staff'), (req, res) => {
    res.json(safeRun(() => ops.getCashFlowStatement(db, req.body || {})));
});

// ── Journal Vouchers & Chart of Accounts (Sprint 1) ──
app.post('/api/journal/accounts/list', requireRole('staff'), (req, res) => {
    res.json(safeRun(() => ops.journalVouchers.listAccounts(db, req.body || {})));
});
app.post('/api/journal/accounts/save', requireRole('accountant'), (req, res) => {
    res.json(safeRun(() => ops.journalVouchers.saveAccount(db, req.body || {}, req.user?.id || null)));
});
app.post('/api/journal/accounts/delete', requireRole('admin'), (req, res) => {
    res.json(safeRun(() => ops.journalVouchers.deleteAccount(db, req.body.id, req.user?.id || null)));
});
app.post('/api/journal/list', requireRole('staff'), (req, res) => {
    res.json(safeRun(() => ops.journalVouchers.listVouchers(db, req.body || {})));
});
app.post('/api/journal/register', requireRole('staff'), (req, res) => {
    res.json(safeRun(() => ops.journalVouchers.getVoucherRegister(db, req.body || {})));
});
app.post('/api/journal/get', requireRole('staff'), (req, res) => {
    res.json(safeRun(() => ops.journalVouchers.getVoucher(db, req.body.id)));
});
app.post('/api/journal/account-ledger', requireRole('staff'), (req, res) => {
    res.json(safeRun(() => ops.journalVouchers.getAccountLedger(db, req.body || {})));
});
app.post('/api/journal/save', requireRole('accountant'), (req, res) => {
    res.json(safeRun(() => ops.journalVouchers.saveVoucher(db, { ...(req.body || {}), changed_by: req.user?.id || null })));
});
app.post('/api/journal/approve', requireRole('accountant'), (req, res) => {
    res.json(safeRun(() => ops.journalVouchers.approveVoucher(db, req.body.id, req.user?.id || null)));
});
app.post('/api/journal/return', requireRole('accountant'), (req, res) => {
    res.json(safeRun(() => ops.journalVouchers.returnVoucher(db, req.body.id, req.user?.id || null, req.body.reason)));
});
app.post('/api/journal/post', requireRole('accountant'), (req, res) => {
    res.json(safeRun(() => ops.journalVouchers.postVoucher(db, req.body.id, req.user?.id || null)));
});
app.post('/api/journal/cancel', requireRole('accountant'), (req, res) => {
    res.json(safeRun(() => ops.journalVouchers.cancelVoucher(db, req.body.id, req.user?.id || null, req.body.reason)));
});
app.post('/api/journal/reverse', requireRole('accountant'), (req, res) => {
    res.json(safeRun(() => ops.journalVouchers.reverseVoucher(db, req.body.id, req.user?.id || null, { date: req.body.date, reason: req.body.reason })));
});

app.post('/api/tds/list', requireRole('staff'), (req, res) => {
    res.json(safeRun(() => ops.listTds(db, req.body || {})));
});
app.post('/api/tds/record', requireRole('accountant'), (req, res) => {
    res.json(safeRun(() => ops.recordTds(db, { ...(req.body || {}), created_by: req.user?.id || null })));
});
app.post('/api/tds/delete', requireRole('accountant'), (req, res) => {
    res.json(safeRun(() => ops.deleteTds(db, req.body.id, req.user?.id || null)));
});
app.post('/api/tds/report', requireRole('staff'), (req, res) => {
    res.json(safeRun(() => ops.getTdsReport(db, req.body || {})));
});

app.post('/api/fixed-assets/list', requireRole('staff'), (req, res) => {
    res.json(safeRun(() => ops.listFixedAssets(db, req.body || {})));
});
app.post('/api/fixed-assets/get', requireRole('staff'), (req, res) => {
    res.json(safeRun(() => ops.getFixedAsset(db, req.body.id)));
});
app.post('/api/fixed-assets/save', requireRole('accountant'), (req, res) => {
    res.json(safeRun(() => ops.saveFixedAsset(db, { ...(req.body || {}), created_by: req.user?.id || null, changed_by: req.user?.id || null })));
});
app.post('/api/fixed-assets/dispose', requireRole('accountant'), (req, res) => {
    res.json(safeRun(() => ops.disposeFixedAsset(db, req.body.id, { ...(req.body || {}), changedBy: req.user?.id || null })));
});
app.post('/api/fixed-assets/report', requireRole('staff'), (req, res) => {
    res.json(safeRun(() => ops.getFixedAssetReport(db, req.body || {})));
});
app.post('/api/fixed-assets/schedule', requireRole('staff'), (req, res) => {
    const id = req.body && req.body.id;
    res.json(safeRun(() => ops.getDepreciationSchedule(db.prepare('SELECT * FROM fixed_assets WHERE id = ?').get(id) || {})));
});

app.post('/api/attachments/list', requireRole('staff'), (req, res) => {
    res.json(safeRun(() => ops.listAttachments(db, req.body || {})));
});
app.post('/api/attachments/save', requireRole('operator'), (req, res) => {
    res.json(safeRun(() => ops.saveAttachment(db, { ...(req.body || {}), uploaded_by: req.user?.id || null })));
});
app.post('/api/attachments/get', requireRole('staff'), (req, res) => {
    res.json(safeRun(() => ops.readAttachment(db, req.body.id)));
});
app.post('/api/attachments/delete', requireRole('accountant'), (req, res) => {
    res.json(safeRun(() => ops.deleteAttachment(db, req.body.id, req.user?.id || null)));
});

app.post('/api/cbms/payload', requireRole('staff'), (req, res) => {
    res.json(safeRun(() => ops.buildCbmsPayload(db, req.body.id)));
});
app.post('/api/cbms/queue', requireRole('operator'), (req, res) => {
    res.json(safeRun(() => ops.queueCbmsInvoice(db, req.body.id, req.user?.id || null)));
});
app.post('/api/cbms/submit', requireRole('accountant'), async (req, res) => {
    try {
        const data = await ops.submitCbmsInvoice(db, req.body.id, { userId: req.user?.id || null });
        res.json({ success: true, data });
    } catch (e) {
        res.json({ success: false, error: e.message });
    }
});
app.post('/api/cbms/list', requireRole('staff'), (req, res) => {
    res.json(safeRun(() => ops.listCbmsSubmissions(db, req.body || {})));
});
app.post('/api/cbms/export', requireRole('staff'), (req, res) => {
    res.json(safeRun(() => ops.exportCbmsBatch(db, req.body || {})));
});
app.post('/api/cbms/update-status', requireRole('accountant'), (req, res) => {
    res.json(safeRun(() => ops.updateCbmsStatus(db, req.body.invoice_id, req.body.status, req.body.response || '', req.user?.id || null)));
});

// VAT return registers — Annex 13 and Schedule 8 (read-only, CSV export)
app.post('/api/vat-returns/get', requireRole('staff'), (req, res) => {
    res.json(safeRun(() => ops.getVatReturn(db, req.body || {})));
});
app.post('/api/vat-returns/annex13', requireRole('staff'), (req, res) => {
    res.json(safeRun(() => ops.getVatAnnex13(db, req.body || {})));
});
app.post('/api/vat-returns/schedule8', requireRole('staff'), (req, res) => {
    res.json(safeRun(() => ops.getVatSchedule8(db, req.body || {})));
});
app.post('/api/vat-returns/sales-book', requireRole('staff'), (req, res) => {
    res.json(safeRun(() => ops.getVatSalesBook(db, req.body || {})));
});
app.post('/api/vat-returns/export', requireRole('staff'), (req, res) => {
    res.json(safeRun(() => ops.exportVatRegisterCsv(db, req.body || {})));
});

// Period locks — admin locks a BS date range; locked periods reject new,
// changed or cancelled entries in the shared operations layer.
app.post('/api/period-locks/list', requireRole('staff'), (req, res) => {
    res.json(safeRun(() => ops.listPeriodLocks(db, req.body || {})));
});
app.post('/api/period-locks/add', requireRole('admin'), (req, res) => {
    res.json(safeRun(() => ops.addPeriodLock(db, { ...(req.body || {}), locked_by: req.user?.id || null })));
});
app.post('/api/period-locks/lift', requireRole('admin'), (req, res) => {
    res.json(safeRun(() => ops.liftPeriodLock(db, req.body && req.body.id, { ...(req.body || {}), lifted_by: req.user?.id || null })));
});

// ──────────────────────────────────────────────────────────────
// Purchases
// ──────────────────────────────────────────────────────────────
app.post('/api/purchases/list', (req, res) => {
    res.json(safeRun(() => ops.listPurchases(db, req.body || {})));
});

app.post('/api/purchases/get', (req, res) => {
    res.json(safeRun(() => ops.getPurchase(db, req.body.id)));
});

app.post('/api/purchases/save', requireRole('operator'), (req, res) => {
    const validationError = validatePurchase(req.body);
    if (validationError) return res.json({ success: false, error: validationError });
    res.json(safeRun(() => ops.savePurchase(db, { ...req.body, created_by: req.user?.id || null })));
});

app.post('/api/purchases/delete', requireRole('accountant'), (req, res) => {
    const b = { ...(req.body || {}) }; delete b.approved_by;
    res.json(safeRun(() => ops.deletePurchase(db, b.id, req.user?.id, b)));
});

app.post('/api/purchases/cancel', requireRole('accountant'), (req, res) => {
    const b = { ...(req.body || {}) }; delete b.approved_by;
    res.json(safeRun(() => ops.cancelPurchase(db, b.id, { ...b, changedBy: req.user?.id || null })));
});

// ──────────────────────────────────────────────────────────────
// Milk Collections
// ──────────────────────────────────────────────────────────────
app.post('/api/milk/list', (req, res) => {
    res.json(safeRun(() => ops.listMilkCollections(db, req.body || {})));
});

app.post('/api/milk/get', (req, res) => {
    res.json(safeRun(() => ops.getMilkCollection(db, req.body.id)));
});

app.post('/api/milk/save', requireRole('operator'), (req, res) => {
    const validationError = validateMilkCollection(req.body);
    if (validationError) return res.json({ success: false, error: validationError });
    // A rate that departs from the supplier's calculated rate needs a reason.
    const overrideError = ops.rateOverrideError(db, req.body || {});
    if (overrideError) return res.json({ success: false, error: overrideError });
    res.json(safeRun(() => ops.saveMilkCollection(db, { ...req.body, created_by: req.user?.id || null })));
});

app.post('/api/milk/delete', requireRole('operator'), (req, res) => {
    res.json(safeRun(() => ops.deleteMilkCollection(db, req.body.id, req.user?.id)));
});

app.post('/api/milk/summary', (req, res) => {
    res.json(safeRun(() => ops.getMilkSummary(db, req.body || {})));
});

// ──────────────────────────────────────────────────────────────
// Milk Quality Control & Laboratory
// ──────────────────────────────────────────────────────────────
app.post('/api/lab/dashboard', (req, res) => {
    res.json(safeRun(() => ops.getLabDashboard(db, req.body || {})));
});
app.post('/api/lab/samples', (req, res) => {
    res.json(safeRun(() => ops.listLabSamples(db, req.body || {})));
});
app.post('/api/lab/sample', (req, res) => {
    res.json(safeRun(() => ops.getLabSample(db, req.body && req.body.id)));
});
app.post('/api/lab/sample-save', requireRole('operator'), (req, res) => {
    res.json(safeRun(() => ops.saveLabSample(db, req.body || {}, req.user?.id)));
});
app.post('/api/lab/sample-delete', requireRole('operator'), (req, res) => {
    res.json(safeRun(() => ops.deleteLabSample(db, req.body && req.body.id, req.user?.id)));
});
app.post('/api/lab/collections', (req, res) => {
    res.json(safeRun(() => ops.listLabCollections(db, req.body || {})));
});
app.post('/api/lab/analyser', requireRole('operator'), (req, res) => {
    res.json(safeRun(() => ops.saveLabAnalyserTest(db, req.body || {}, req.user?.id)));
});
app.post('/api/lab/lactometer', requireRole('operator'), (req, res) => {
    res.json(safeRun(() => ops.saveLabLactometerTest(db, req.body || {}, req.user?.id)));
});
app.post('/api/lab/preview', requireAuth, (req, res) => {
    res.json(safeRun(() => ops.previewLabSnf(db, req.body || {})));
});
app.post('/api/lab/approve', requireRole('operator'), (req, res) => {
    res.json(safeRun(() => ops.approveLabResult(db, req.body || {}, req.user?.id)));
});
app.post('/api/lab/gerber', requireRole('operator'), (req, res) => {
    res.json(safeRun(() => ops.saveLabGerberTest(db, req.body || {}, req.user?.id)));
});
app.post('/api/lab/freshness', requireRole('operator'), (req, res) => {
    res.json(safeRun(() => ops.saveLabFreshnessTest(db, req.body || {}, req.user?.id)));
});
app.post('/api/lab/adulteration', requireRole('operator'), (req, res) => {
    res.json(safeRun(() => ops.saveLabAdulterationTest(db, req.body || {}, req.user?.id)));
});
app.post('/api/lab/physical', requireRole('operator'), (req, res) => {
    res.json(safeRun(() => ops.saveLabPhysicalInspection(db, req.body || {}, req.user?.id)));
});
app.post('/api/lab/micro', requireRole('operator'), (req, res) => {
    res.json(safeRun(() => ops.saveLabMicroTest(db, req.body || {}, req.user?.id)));
});
app.post('/api/lab/review', requireRole('operator'), (req, res) => {
    res.json(safeRun(() => ops.reviewLabAssessment(db, req.body || {}, req.user?.id)));
});
app.post('/api/lab/supplier-quality', (req, res) => {
    res.json(safeRun(() => ops.getLabSupplierQuality(db, req.body || {})));
});
app.post('/api/lab/procurement', (req, res) => {
    res.json(safeRun(() => ops.getLabQualityProcurement(db, req.body || {})));
});
app.post('/api/lab/report', (req, res) => {
    res.json(safeRun(() => ops.getLabReport(db, req.body && req.body.kind, req.body || {})));
});
app.post('/api/lab/settings', (req, res) => {
    res.json(safeRun(() => ops.getLabSettings(db)));
});
app.post('/api/lab/settings-save', requireRole('admin'), (req, res) => {
    res.json(safeRun(() => ops.saveLabSettings(db, req.body || {}, req.user?.id)));
});
app.post('/api/lab/equipment', (req, res) => {
    res.json(safeRun(() => ops.listLabEquipment(db)));
});
app.post('/api/lab/equipment-save', requireRole('operator'), (req, res) => {
    res.json(safeRun(() => ops.saveLabEquipment(db, req.body || {}, req.user?.id)));
});
app.post('/api/lab/equipment-delete', requireRole('operator'), (req, res) => {
    res.json(safeRun(() => ops.deleteLabEquipment(db, req.body && req.body.id, req.user?.id)));
});

// ──────────────────────────────────────────────────────────────
// Farmer Bulk Payment
// ──────────────────────────────────────────────────────────────
app.post('/api/farmer/outstanding', (req, res) => {
    res.json(safeRun(() => ops.getFarmerOutstanding(db)));
});

app.post('/api/farmer/bulk-pay', requireRole('operator'), (req, res) => {
    const validationError = validateBulkPayment(req.body);
    if (validationError) return res.json({ success: false, error: validationError });
    res.json(safeRun(() => ops.bulkPayFarmers(db, req.body, req.user?.id)));
});

// ──────────────────────────────────────────────────────────────
// Reports
// ──────────────────────────────────────────────────────────────
app.post('/api/reports/sales', (req, res) => {
    res.json(safeRun(() => ops.getSalesReport(db, req.body || {})));
});

app.post('/api/reports/purchases', (req, res) => {
    res.json(safeRun(() => ops.getPurchasesReport(db, req.body || {})));
});

app.post('/api/reports/daybook', (req, res) => {
    res.json(safeRun(() => ops.getDaybook(db, req.body || {})));
});

app.post('/api/reports/receivables', (req, res) => {
    res.json(safeRun(() => ops.getReceivables(db)));
});

app.post('/api/reports/payables', (req, res) => {
    res.json(safeRun(() => ops.getPayables(db)));
});

// Ageing — 0–15 / 16–30 / 31–60 / 60+ days per party, and one party's documents.
app.post('/api/reports/ageing', (req, res) => {
    res.json(safeRun(() => ops.getAgeingReport(db, req.body || {})));
});

app.post('/api/reports/ageing/party', (req, res) => {
    res.json(safeRun(() => ops.getAgeingPartyDetail(db, req.body || {})));
});

// Profit & Loss head drill-down — the documents behind one income/expense line.
app.post('/api/reports/profit-loss-head', (req, res) => {
    res.json(safeRun(() => ops.getProfitLossHeadDetail(db, req.body || {})));
});

// ──────────────────────────────────────────────────────────────
// Financial Reports — Profit/Loss, Stock Statement
// ──────────────────────────────────────────────────────────────
app.post('/api/reports/profit-loss', (req, res) => {
    res.json(safeRun(() => ops.getProfitLoss(db, req.body || {})));
});

app.post('/api/reports/profit-loss-by-month', (req, res) => {
    res.json(safeRun(() => ops.getProfitLossByMonth(db, req.body || {})));
});

// Monthly Report — BS range or month, with month-by-month closing balances.
app.post('/api/reports/monthly-report', (req, res) => {
    res.json(safeRun(() => ops.getMonthlyReport(db, req.body || {})));
});

// Monthly Report drill-down — the source records behind one report line.
app.post('/api/reports/monthly-report-line', (req, res) => {
    res.json(safeRun(() => ops.getMonthlyReportLine(db, req.body || {})));
});

// Where the data actually lives (Settings → Data Location).
app.post('/api/storage-info', requireAuth, (req, res) => {
    const storage = require('./shared/storage-location');
    res.json(safeRun(() => storage.report(storage.describe({ dir: dbDir, mode: 'web' }))));
});

// Prepaid expenses (advance rent).
app.post('/api/prepaid-expenses/list', (req, res) => {
    res.json(safeRun(() => ops.listPrepaidExpenses(db, req.body || {})));
});

app.post('/api/prepaid-expenses/save', requireRole('operator'), (req, res) => {
    res.json(safeRun(() => ops.savePrepaidExpense(db, req.body || {}, (req.user && req.user.id) || null)));
});

app.post('/api/prepaid-expenses/summary', (req, res) => {
    res.json(safeRun(() => ops.getPrepaidSummary(db, req.body || {})));
});

app.post('/api/prepaid-expenses/seed-advance-rent', requireRole('operator'), (req, res) => {
    res.json(safeRun(() => ops.seedAdvanceRent(db, (req.user && req.user.id) || null)));
});

// Company Ledger — every major financial movement, grouped daily/weekly/
// monthly/custom, with run-time checks that it agrees with the P&L.
app.post('/api/reports/company-ledger', (req, res) => {
    res.json(safeRun(() => ops.getCompanyLedger(db, req.body || {})));
});

// Management reports — Expense Analysis, Board Report, weekly/monthly report
app.post('/api/reports/expense-analysis', (req, res) => {
    res.json(safeRun(() => ops.getExpenseAnalysis(db, req.body || {})));
});
app.post('/api/reports/board-report', (req, res) => {
    res.json(safeRun(() => ops.getBoardReport(db, req.body || {})));
});
app.post('/api/reports/management', (req, res) => {
    res.json(safeRun(() => ops.getManagementReport(db, req.body || {})));
});

// Purchase vs Sales — original purchase bills vs sales invoices, day by day.
app.post('/api/reports/purchase-vs-sales', (req, res) => {
    res.json(safeRun(() => ops.getPurchaseVsSales(db, req.body || {})));
});

app.post('/api/reports/purchase-vs-sales/html', (req, res) => {
    res.json(safeRun(() => require('./shared/report-purchase-vs-sales').buildPurchaseVsSalesHTML(db, req.body || {})));
});

app.post('/api/reports/stock-statement', (req, res) => {
    res.json(safeRun(() => ops.getStockStatement(db, req.body || {})));
});

app.post('/api/reports/enhanced-daybook', (req, res) => {
    res.json(safeRun(() => ops.getEnhancedDaybook(db, req.body || {})));
});

// ──────────────────────────────────────────────────────────────
// Accounting Core — cash/bank position, sale settlements, reconciliation
// ──────────────────────────────────────────────────────────────
app.post('/api/accounting/cash-bank', (req, res) => {
    res.json(safeRun(() => ops.getCashBankPosition(db, req.body || {})));
});

app.post('/api/accounting/sale-settlements', (req, res) => {
    res.json(safeRun(() => {
        const { by_id, totals } = ops.getSaleSettlements(db, req.body || {});
        return { sales: [...by_id.values()], totals };
    }));
});

app.post('/api/accounting/reconciliation', (req, res) => {
    res.json(safeRun(() => ops.getReconciliation(db, req.body || {})));
});

app.post('/api/accounting/classify-bank-row', (req, res) => {
    res.json(safeRun(() => ({ accounting_class: ops.classifyBankRow(req.body || {}) })));
});

// ──────────────────────────────────────────────────────────────
// Payments
// ──────────────────────────────────────────────────────────────
app.post('/api/payments/save', requireRole('operator'), (req, res) => {
    const validationError = validatePayment(req.body);
    if (validationError) return res.json({ success: false, error: validationError });
    res.json(safeRun(() => ops.savePayment(db, { ...req.body, created_by: req.user?.id || null })));
});

app.post('/api/payments/list', (req, res) => {
    res.json(safeRun(() => ops.listPayments(db, req.body || {})));
});

app.post('/api/payments/delete', requireRole('accountant'), (req, res) => {
    const b = { ...(req.body || {}) }; delete b.approved_by;
    res.json(safeRun(() => ops.deletePayment(db, b.id, { ...b, changedBy: req.user?.id || null })));
});

app.post('/api/payments/cancel', requireRole('accountant'), (req, res) => {
    const b = { ...(req.body || {}) }; delete b.approved_by;
    res.json(safeRun(() => ops.cancelPayment(db, b.id, { ...b, changedBy: req.user?.id || null })));
});

app.post('/api/payments/update', requireRole('operator'), (req, res) => {
    res.json(safeRun(() => ops.updatePayment(db, { ...(req.body || {}), changed_by: req.user?.id || null })));
});

// Advance applied against a purchase bill: no cash moves, no second payment.
app.post('/api/advances/allocate', requireRole('operator'), (req, res) => {
    res.json(safeRun(() => ops.applyAdvanceToPurchase(db, { ...req.body, created_by: req.user?.id || null })));
});

app.post('/api/advances/allocations', (req, res) => {
    res.json(safeRun(() => ops.listAdvanceAllocations(db, req.body || {})));
});

app.post('/api/dates/review', (req, res) => {
    res.json(safeRun(() => ops.getDateReviewReport(db)));
});

// ──────────────────────────────────────────────────────────────
// Settings (admin only — business configuration)
// ──────────────────────────────────────────────────────────────
app.post('/api/settings/get', requireRole('admin'), (req, res) => {
    // Masked: WhatsApp credentials stay on the server.
    res.json(safeRun(() => ops.getSettingsForUi(db)));
});

// ──────────────────────────────────────────────────────────────
// Data Cleanup (factory reset) — admin password + security code
// ──────────────────────────────────────────────────────────────
// Env-var fallback credential for cleanup endpoints. When AUTH_PASSWORD is not
// configured there is NO default — the DB admin row (real scrypt hash) is the
// only way to authorize these operations.
const ENV_ADMIN = { password: process.env.AUTH_PASSWORD || null };

app.post('/api/cleanup/status', requireRole('admin'), (req, res) => {
    res.json(ops.getFreshStartStatus(db));
});

app.post('/api/cleanup/security-code', requireRole('admin'), (req, res) => {
    res.json(ops.setSecurityCode(db, req.body || {}, ENV_ADMIN));
});

// POST /api/fresh-start/backup — COMPLETE snapshot via the SQLite Online Backup
// API to a server-side file (browser has no native Save dialog; the file can
// then be downloaded via Backup History). Verified before success is reported.
app.post('/api/fresh-start/backup', requireRole('admin'), async (req, res) => {
    try {
        const now = new Date();
        const pad = n => String(n).padStart(2, '0');
        const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}_${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;
        const backupDir = ops.getBackupDir(path.join(dbDir, 'dairy-plant.db'));
        const destPath = path.join(backupDir, `DairyAccounts_Backup_${stamp}.dab`);
        const backup = await ops.backupDatabaseToPath(db, path.join(dbDir, 'dairy-plant.db'), destPath, {
            appVersion: APP_VERSION || null
        });
        const verify = ops.verifyBackupFile(backup.path);
        if (!verify.ok) {
            try { fs.unlinkSync(backup.path); } catch (e) { /* best effort */ }
            return res.json({ success: false, error: `Backup verification failed (${verify.reason}). No data has been changed.` });
        }
        res.json({ success: true, data: { ...backup, verified: true } });
    } catch (err) {
        console.error('Fresh Start backup failed:', err.message);
        res.json({ success: false, error: `Backup failed. No data has been changed. (${err.message})` });
    }
});

app.post('/api/cleanup/perform', requireRole('admin'), (req, res) => {
    const body = req.body || {};
    res.json(ops.performCleanup(db, {
        adminPassword: body.adminPassword,
        securityCode: body.securityCode,
        confirmText: body.confirmText,
        envAdmin: ENV_ADMIN,
        userId: (tokenStore.get(extractToken(req)) || {}).userId || null,
        backupPath: body.backupPath,
        verifyBackup: ops.verifyBackupFile
    }));
});

// ──────────────────────────────────────────────────────────────
// Customer / Supplier Statements
// ──────────────────────────────────────────────────────────────
app.post('/api/statements/party', (req, res) => {
    res.json(safeRun(() => ops.getPartyStatement(db, req.body || {})));
});
app.post('/api/parties/account-summary', requireAuth, (req, res) => {
    res.json(safeRun(() => ops.getPartyAccountSummary(db, req.body || {})));
});

app.post('/api/statements/parties-with-balance', (req, res) => {
    res.json(safeRun(() => ops.listPartiesWithBalance(db, req.body || {})));
});

// ──────────────────────────────────────────────────────────────
// Daily Cash Collection
// ──────────────────────────────────────────────────────────────
app.post('/api/cash/daily-collection', (req, res) => {
    res.json(safeRun(() => ops.getDailyCashCollection(db, req.body || {})));
});

app.post('/api/cash/collection-save', requireRole('operator'), (req, res) => {
    res.json(safeRun(() => ops.saveCashCollection(db, req.body || {}, req.user?.id)));
});

app.post('/api/cash/collection-delete', requireRole('operator'), (req, res) => {
    res.json(safeRun(() => ops.deleteCashCollection(db, req.body.id, req.user?.id)));
});

// ──────────────────────────────────────────────────────────────
// Cash Deposits
// ──────────────────────────────────────────────────────────────
app.post('/api/cash-deposits/list', (req, res) => {
    res.json(safeRun(() => ops.listCashDeposits(db, req.body || {})));
});

app.post('/api/cash-deposits/get', (req, res) => {
    res.json(safeRun(() => ops.getCashDeposit(db, req.body.id)));
});

app.post('/api/cash-deposits/save', requireRole('operator'), (req, res) => {
    res.json(safeRun(() => ops.saveCashDeposit(db, req.body, req.user?.id)));
});

app.post('/api/cash-deposits/delete', requireRole('operator'), (req, res) => {
    res.json(safeRun(() => ops.deleteCashDeposit(db, req.body.id, req.user?.id)));
});

app.post('/api/cash-deposits/summary', (req, res) => {
    res.json(safeRun(() => ops.getCashDepositSummary(db, req.body || {})));
});

// ──────────────────────────────────────────────────────────────
// Denomination Count
// ──────────────────────────────────────────────────────────────
app.post('/api/denominations/list', (req, res) => {
    res.json(safeRun(() => ops.listDenominations(db, req.body || {})));
});

app.post('/api/denominations/get', (req, res) => {
    res.json(safeRun(() => ops.getDenomination(db, req.body.id)));
});

app.post('/api/denominations/get-by-date', (req, res) => {
    res.json(safeRun(() => ops.getDenominationByDate(db, req.body.date)));
});

app.post('/api/denominations/save', requireRole('operator'), (req, res) => {
    const validationError = validateDenomination(req.body);
    if (validationError) return res.json({ success: false, error: validationError });
    res.json(safeRun(() => ops.saveDenomination(db, req.body)));
});

app.post('/api/denominations/delete', requireRole('operator'), (req, res) => {
    res.json(safeRun(() => ops.deleteDenomination(db, req.body.id, req.user?.id)));
});

// ──────────────────────────────────────────────────────────────
// Petty Cash
// ──────────────────────────────────────────────────────────────
app.post('/api/petty-cash/list', (req, res) => {
    res.json(safeRun(() => ops.listPettyCash(db, req.body || {})));
});

app.post('/api/petty-cash/get', (req, res) => {
    res.json(safeRun(() => ops.getPettyCash(db, req.body.id)));
});

app.post('/api/petty-cash/save', requireRole('operator'), (req, res) => {
    const validationError = validatePettyCash(req.body);
    if (validationError) return res.json({ success: false, error: validationError });
    res.json(safeRun(() => ops.savePettyCash(db, req.body)));
});

app.post('/api/petty-cash/delete', requireRole('operator'), (req, res) => {
    res.json(safeRun(() => ops.deletePettyCash(db, req.body.id, req.user?.id)));
});

app.post('/api/petty-cash/summary', (req, res) => {
    res.json(safeRun(() => ops.getPettyCashSummary(db, req.body || {})));
});

// Party assigned to an existing voucher by the operator (no guessing).
app.post('/api/petty-cash/assign-party', requireRole('operator'), (req, res) => {
    res.json(safeRun(() => ops.assignPettyCashParty(db, { ...(req.body || {}), changed_by: req.user?.id || null })));
});

app.post('/api/petty-cash/party-review', (req, res) => {
    res.json(safeRun(() => ops.getPettyCashPartyReviewStats(db)));
});

// ──────────────────────────────────────────────────────────────
// Bank Transactions
// ──────────────────────────────────────────────────────────────
app.post('/api/bank/list', (req, res) => {
    res.json(safeRun(() => ops.listBankTransactions(db, req.body || {})));
});

app.post('/api/bank/get', (req, res) => {
    res.json(safeRun(() => ops.getBankTransaction(db, req.body.id)));
});

app.post('/api/bank/save', requireRole('operator'), (req, res) => {
    // A new bank transaction must name its bank account.
    if (req.body && req.body.id == null && !req.body.account_id) {
        return res.json({ success: false, error: 'Select a bank account before saving this transaction' });
    }
    respondOp(res, () => ops.saveBankTransaction(db, req.body, req.user?.id));
});

app.post('/api/bank/delete', requireRole('operator'), (req, res) => {
    respondOp(res, () => ops.deleteBankTransaction(db, req.body.id, req.user?.id));
});

app.post('/api/bank/review-queue', (req, res) => {
    res.json(safeRun(() => ops.getBankReviewQueue(db)));
});

app.post('/api/bank/statement', (req, res) => {
    res.json(safeRun(() => ops.getBankStatement(db, req.body || {})));
});

app.post('/api/bank/match', requireRole('operator'), (req, res) => {
    respondOp(res, () => ops.setBankMatch(db, req.body.id, req.body, req.user?.id));
});

app.post('/api/bank/classify', requireRole('operator'), (req, res) => {
    respondOp(res, () => ops.setBankAccountingClass(db, req.body.id, req.body.accounting_class, req.user?.id));
});

app.post('/api/bank/post', requireRole('operator'), (req, res) => {
    respondOp(res, () => ops.postBankToLedger(db, req.body.id));
});

// ── Multi-bank accounts ──
app.post('/api/bank/accounts', (req, res) => {
    res.json(safeRun(() => ops.listBankAccounts(db, req.body || {})));
});
app.post('/api/bank/account/get', (req, res) => {
    res.json(safeRun(() => ops.getBankAccount(db, req.body.id)));
});
app.post('/api/bank/account/save', requireRole('operator'), (req, res) => {
    const r = ops.saveBankAccount(db, req.body || {}, req.user?.id);
    res.json(r.success === false ? r : { success: true, data: r.data });
});
app.post('/api/bank/account/status', requireRole('operator'), (req, res) => {
    respondOp(res, () => ops.setBankAccountStatus(db, req.body.id, req.body.status, req.user?.id));
});
app.post('/api/bank/account/delete', requireRole('operator'), (req, res) => {
    respondOp(res, () => ops.deleteBankAccount(db, req.body.id, req.user?.id));
});
app.post('/api/bank/transfer', requireRole('operator'), (req, res) => {
    respondOp(res, () => ops.saveBankTransfer(db, req.body || {}, req.user?.id));
});
app.post('/api/bank/reconcile', requireRole('operator'), (req, res) => {
    respondOp(res, () => ops.reconcileBank(db, req.body || {}, req.user?.id));
});
app.post('/api/bank/export', requireAuth, (req, res) => {
    try {
        const { exportBankStatementExcel } = require('./shared/export-bank-statement');
        const out = path.join(dbDir, 'Bank_Statement_Export.xlsx');
        const r = exportBankStatementExcel(db, out, req.body || {});
        if (!r.success) return res.json(r);
        res.download(r.filePath, r.filename || 'Bank_Statement_Export.xlsx', (err) => {
            if (err && !res.headersSent) res.json({ success: false, error: 'Download failed: ' + err.message });
        });
    } catch (err) {
        res.json({ success: false, error: err.message });
    }
});

// ── Bank Centre (browser / mobile web) ──
app.post('/api/bank/categories', (req, res) => {
    res.json({ success: true, data: ops.listBankCategories(db, req.body || {}) });
});
app.post('/api/bank/category/save', requireRole('operator'), (req, res) => {
    res.json(safeRun(() => ops.saveBankCategory(db, req.body || {}, req.user?.id)));
});
app.post('/api/bank/accounts-masked', (req, res) => {
    res.json({ success: true, data: ops.listBankAccountsMasked(db, req.body || {}) });
});
app.post('/api/bank/dashboard', (req, res) => {
    res.json(safeRun(() => ops.getBankDashboard(db, req.body || {})));
});
app.post('/api/bank/report', (req, res) => {
    res.json(safeRun(() => ops.getBankReport(db, req.body || {})));
});
// The browser has no file dialog: it posts the CSV text it read. Nothing is written.
app.post('/api/bank/statement/preview', requireRole('operator'), (req, res) => {
    res.json(safeRun(() => ops.previewBankStatement(db, req.body || {})));
});
app.post('/api/bank/statement/commit', requireRole('operator'), (req, res) => {
    // Backup first: the statement import only adds rows, but a backup costs
    // nothing and lets the operator go back one step.
    let backup = null;
    try { backup = ops.backupDatabase ? ops.backupDatabase(db) : null; } catch (e) { /* best effort */ }
    res.json({ ...safeRun(() => ops.commitBankStatement(db, req.body || {}, req.user?.id)), backup });
});
app.post('/api/bank/import-batches', (req, res) => {
    res.json({ success: true, data: ops.listBankImportBatches(db, req.body || {}) });
});
app.post('/api/bank/statement-lines', (req, res) => {
    res.json({ success: true, data: ops.listBankStatementLines(db, req.body || {}) });
});
app.post('/api/bank/recon/run', requireRole('operator'), (req, res) => {
    res.json(safeRun(() => ops.runBankReconciliation(db, req.body || {}, req.user?.id)));
});
app.post('/api/bank/recon/runs', (req, res) => {
    res.json({ success: true, data: ops.listBankReconRuns(db, req.body || {}) });
});
app.post('/api/bank/recon/get', (req, res) => {
    res.json(safeRun(() => ops.getBankReconRun(db, req.body.id)));
});
app.post('/api/bank/recon/confirm', requireRole('operator'), (req, res) => {
    res.json(safeRun(() => ops.confirmBankReconMatch(db, req.body || {}, req.user?.id)));
});
app.post('/api/bank/recon/close', requireRole('operator'), (req, res) => {
    res.json(safeRun(() => ops.closeBankReconRun(db, req.body || {}, req.user?.id)));
});
app.post('/api/bank/reverse', requireRole('operator'), (req, res) => {
    res.json(safeRun(() => ops.reverseBankTransaction(db, req.body || {}, req.user?.id)));
});
app.post('/api/bank/report/export', requireAuth, (req, res) => {
    try {
        const { exportBankReportExcel } = require('./shared/export-bank-centre');
        const reportKey = safeFilePart((req.body && req.body.report) || 'bank_book', 'bank_book');
        const out = path.join(dbDir, `Bank_Report_${reportKey}.xlsx`);
        const r = exportBankReportExcel(db, out, req.body || {});
        if (!r.success) return res.json(r);
        res.download(r.filePath, path.basename(out), (err) => {
            if (err && !res.headersSent) res.json({ success: false, error: 'Download failed: ' + err.message });
        });
    } catch (err) {
        res.json({ success: false, error: err.message });
    }
});

// ──────────────────────────────────────────────────────────────
// Post-Dated Cheques (PDC register)
// ──────────────────────────────────────────────────────────────
// A PDC is an instrument, not money: nothing is posted while it is Held or
// Deposited; clearing writes a normal receipt/payment exactly once, and
// bouncing a cleared cheque reverses that row. The named pdc.* permissions are
// enforced HERE (route role) and again inside shared/operations/pdc.js with the
// live role, so neither the UI nor a stale token can widen access.
app.post('/api/pdc/list', requireRole('staff'), (req, res) => {
    res.json(safeRun(() => ops.listPdcCheques(db, req.body || {})));
});

app.post('/api/pdc/get', requireRole('staff'), (req, res) => {
    res.json(safeRun(() => ops.getPdcCheque(db, req.body.id)));
});

app.post('/api/pdc/position', requireRole('staff'), (req, res) => {
    res.json(safeRun(() => ops.getPdcPosition(db)));
});

app.post('/api/pdc/open-documents', requireRole('staff'), (req, res) => {
    res.json(safeRun(() => ops.listPdcOpenDocuments(db, req.body || {})));
});

app.post('/api/pdc/save', requireRole('operator'), (req, res) => {
    const validationError = validatePdcCheque(req.body);
    if (validationError) return res.json({ success: false, error: validationError });
    res.json(safeRun(() => ops.savePdcCheque(db, req.body, req.user?.id, req.user?.role)));
});

app.post('/api/pdc/allocate', requireRole('operator'), (req, res) => {
    const validationError = validatePdcAllocation(req.body);
    if (validationError) return res.json({ success: false, error: validationError });
    res.json(safeRun(() => ops.allocatePdc(db, req.body, req.user?.id, req.user?.role)));
});

app.post('/api/pdc/deposit', requireRole('operator'), (req, res) => {
    const validationError = validatePdcAction({ ...(req.body || {}), action: 'deposit' });
    if (validationError) return res.json({ success: false, error: validationError });
    res.json(safeRun(() => ops.setPdcStatus(db, { ...(req.body || {}), action: 'deposit' }, req.user?.id, req.user?.role)));
});

app.post('/api/pdc/clear', requireRole('accountant'), (req, res) => {
    const validationError = validatePdcAction({ ...(req.body || {}), action: 'clear' });
    if (validationError) return res.json({ success: false, error: validationError });
    res.json(safeRun(() => ops.setPdcStatus(db, { ...(req.body || {}), action: 'clear' }, req.user?.id, req.user?.role)));
});

app.post('/api/pdc/bounce', requireRole('accountant'), (req, res) => {
    const validationError = validatePdcAction({ ...(req.body || {}), action: 'bounce' });
    if (validationError) return res.json({ success: false, error: validationError });
    res.json(safeRun(() => ops.setPdcStatus(db, { ...(req.body || {}), action: 'bounce' }, req.user?.id, req.user?.role)));
});

app.post('/api/pdc/cancel', requireRole('accountant'), (req, res) => {
    const validationError = validatePdcAction({ ...(req.body || {}), action: 'cancel' });
    if (validationError) return res.json({ success: false, error: validationError });
    res.json(safeRun(() => ops.setPdcStatus(db, { ...(req.body || {}), action: 'cancel' }, req.user?.id, req.user?.role)));
});

app.post('/api/pdc/delete', requireRole('admin'), (req, res) => {
    res.json(safeRun(() => ops.deletePdcCheque(db, req.body.id, req.user?.id, req.user?.role)));
});

app.post('/api/pdc/register-report', requireRole('staff'), (req, res) => {
    res.json(safeRun(() => ops.getPdcRegisterReport(db, req.body || {})));
});

app.post('/api/pdc/due-report', requireRole('staff'), (req, res) => {
    res.json(safeRun(() => ops.getPdcDueReport(db, req.body || {})));
});

app.post('/api/pdc/bounced-report', requireRole('staff'), (req, res) => {
    res.json(safeRun(() => ops.getPdcBouncedReport(db, req.body || {})));
});

// ──────────────────────────────────────────────────────────────
// Salary Records
// ──────────────────────────────────────────────────────────────
app.post('/api/salary/list', (req, res) => {
    res.json(safeRun(() => ops.listSalaryRecords(db, req.body || {})));
});

app.post('/api/salary/get', (req, res) => {
    res.json(safeRun(() => ops.getSalaryRecord(db, req.body.id)));
});

app.post('/api/salary/save', requireRole('operator'), (req, res) => {
    const validationError = validateSalary(req.body);
    if (validationError) return res.json({ success: false, error: validationError });
    res.json(safeRun(() => ops.saveSalaryRecord(db, req.body)));
});

app.post('/api/salary/delete', requireRole('operator'), (req, res) => {
    res.json(safeRun(() => ops.deleteSalaryRecord(db, req.body.id, req.user?.id)));
});

app.post('/api/salary/summary', (req, res) => {
    res.json(safeRun(() => ops.getSalarySummary(db, req.body || {})));
});
app.post('/api/salary/employees', requireAuth, (req, res) => {
    res.json(safeRun(() => ops.listEmployees(db, req.body || {})));
});
app.post('/api/salary/employees/save', requireRole('operator'), (req, res) => {
    res.json(safeRun(() => ops.saveEmployee(db, req.body || {})));
});
app.post('/api/salary/employees/delete', requireRole('operator'), (req, res) => {
    res.json(safeRun(() => ops.deleteEmployee(db, Number(req.body && req.body.id))));
});
app.post('/api/salary/employees/dupes', requireAuth, (req, res) => {
    res.json(safeRun(() => ops.findDuplicateEmployees(db)));
});
app.post('/api/salary/employees/merge', requireRole('operator'), (req, res) => {
    res.json(safeRun(() => ops.mergeEmployees(db, { ...(req.body || {}), changed_by: req.user && req.user.id })));
});

// ──────────────────────────────────────────────────────────────
// Vehicle Expenses
// ──────────────────────────────────────────────────────────────
app.post('/api/vehicle-expenses/list', (req, res) => {
    res.json(safeRun(() => ops.listVehicleExpenses(db, req.body || {})));
});

app.post('/api/vehicle-expenses/get', (req, res) => {
    res.json(safeRun(() => ops.getVehicleExpense(db, req.body.id)));
});

app.post('/api/vehicle-expenses/save', requireRole('operator'), (req, res) => {
    const validationError = validateVehicleExpense(req.body);
    if (validationError) return res.json({ success: false, error: validationError });
    res.json(safeRun(() => ops.saveVehicleExpense(db, req.body)));
});

app.post('/api/vehicle-expenses/delete', requireRole('operator'), (req, res) => {
    res.json(safeRun(() => ops.deleteVehicleExpense(db, req.body.id, req.user?.id)));
});

app.post('/api/vehicle-expenses/summary', (req, res) => {
    res.json(safeRun(() => ops.getVehicleExpensesSummary(db, req.body || {})));
});

// ──────────────────────────────────────────────────────────────
// Other Expenses
// ──────────────────────────────────────────────────────────────
app.post('/api/other-expenses/list', (req, res) => {
    res.json(safeRun(() => ops.listOtherExpenses(db, req.body || {})));
});

app.post('/api/other-expenses/get', (req, res) => {
    res.json(safeRun(() => ops.getOtherExpense(db, req.body.id)));
});

app.post('/api/other-expenses/save', requireRole('operator'), (req, res) => {
    const validationError = validateOtherExpense(req.body);
    if (validationError) return res.json({ success: false, error: validationError });
    res.json(safeRun(() => ops.saveOtherExpense(db, req.body)));
});

app.post('/api/other-expenses/delete', requireRole('operator'), (req, res) => {
    res.json(safeRun(() => ops.deleteOtherExpense(db, req.body.id, req.user?.id)));
});

app.post('/api/other-expenses/categories', (req, res) => {
    res.json(safeRun(() => ops.getExpenseCategories(db)));
});

app.post('/api/other-expenses/summary', (req, res) => {
    res.json(safeRun(() => ops.getExpensesSummary(db, req.body || {})));
});

// ──────────────────────────────────────────────────────────────
// Routes / Collection Centers
// ──────────────────────────────────────────────────────────────
app.post('/api/routes/list', (req, res) => {
    res.json(safeRun(() => ops.listRoutes(db, req.body || {})));
});

app.post('/api/routes/get', (req, res) => {
    res.json(safeRun(() => ops.getRoute(db, req.body.id)));
});

app.post('/api/routes/save', requireRole('operator'), (req, res) => {
    const validationError = validateRoute(req.body);
    if (validationError) return res.json({ success: false, error: validationError });
    res.json(safeRun(() => ops.saveRoute(db, req.body)));
});

app.post('/api/routes/delete', requireRole('operator'), (req, res) => {
    res.json(safeRun(() => ops.deleteRoute(db, req.body.id, req.user?.id)));
});

app.post('/api/routes/summary', (req, res) => {
    res.json(safeRun(() => ops.getRouteSummary(db, req.body || {})));
});

// ──────────────────────────────────────────────────────────────
// Milk Rate Charts
// ──────────────────────────────────────────────────────────────
app.post('/api/rates/list', (req, res) => {
    res.json(safeRun(() => ops.listRateCharts(db)));
});

app.post('/api/rates/get', (req, res) => {
    res.json(safeRun(() => ops.getRateChart(db, req.body.id)));
});

app.post('/api/rates/save', requireRole('operator'), (req, res) => {
    const validationError = validateRateChart(req.body);
    if (validationError) return res.json({ success: false, error: validationError });
    res.json(safeRun(() => ops.saveRateChart(db, req.body)));
});

app.post('/api/rates/delete', requireRole('operator'), (req, res) => {
    res.json(safeRun(() => ops.deleteRateChart(db, req.body.id, req.user?.id)));
});

app.post('/api/rates/effective', (req, res) => {
    const b = req.body || {};
    res.json(safeRun(() => ops.getEffectiveRate(db, b.date, { party_id: b.party_id, milk_type: b.milk_type })));
});

// What THIS litre must cost: supplier-specific chart (falls back to the plant
// chart) — the same engine every entry path uses.
app.post('/api/rates/resolve', (req, res) => {
    res.json(safeRun(() => ops.resolveMilkRate(db, req.body || {})));
});

app.post('/api/rates/calculate', (req, res) => {
    res.json(safeRun(() => {
        const { fat, snf, rateChart } = req.body || {};
        const rate = ops.calculateMilkRate(fat, snf, rateChart);
        return { rate };
    }));
});

// ──────────────────────────────────────────────────────────────
// Production / Batch Processing
// ──────────────────────────────────────────────────────────────
app.post('/api/production/list', (req, res) => {
    res.json(safeRun(() => ops.listProductionBatches(db, req.body || {})));
});

app.post('/api/production/get', (req, res) => {
    res.json(safeRun(() => ops.getProductionBatch(db, req.body.id)));
});

app.post('/api/production/save', requireRole('operator'), (req, res) => {
    const validationError = validateProductionBatch(req.body);
    if (validationError) return res.json({ success: false, error: validationError });
    res.json(safeRun(() => ops.saveProductionBatch(db, req.body)));
});

app.post('/api/production/delete', requireRole('operator'), (req, res) => {
    res.json(safeRun(() => ops.deleteProductionBatch(db, req.body.id, req.user?.id)));
});

app.post('/api/production/process-types', (req, res) => {
    res.json(safeRun(() => ops.getProcessTypes(db)));
});

// ──────────────────────────────────────────────────────────────
// Production Costing — lots, FIFO COGS, NRV allocation, wastage,
// reconciliation, batch margin. Reads are open to any signed-in
// role; mutations need operator+. All guarded by lotTracked.
// ──────────────────────────────────────────────────────────────
app.post('/api/costing/lot-cutover', (req, res) => {
    if (req.body && req.body.date) {
        return requireRole('operator')(req, res, () => {
            res.json(safeRun(() => ops.setLotCutover(db, req.body.date)));
        });
    }
    res.json(safeRun(() => ops.getLotCutover(db)));
});

app.post('/api/costing/milk-lots', (req, res) => {
    res.json(safeRun(() => ops.getMilkLots(db, req.body || {})));
});

app.post('/api/costing/stock-lots', (req, res) => {
    res.json(safeRun(() => ops.getStockLots(db, req.body || {})));
});

app.post('/api/costing/suggest-consumption', (req, res) => {
    res.json(safeRun(() => ops.suggestMilkConsumption(db, req.body || {})));
});

app.post('/api/costing/preview-batch', (req, res) => {
    res.json(safeRun(() => ops.previewBatchCosting(db, req.body || {})));
});

app.post('/api/costing/post-batch', requireRole('operator'), (req, res) => {
    res.json(safeRun(() => ops.postProductionBatch(db, req.body || {}, req.user?.id)));
});

app.post('/api/costing/reverse-batch', requireRole('operator'), (req, res) => {
    res.json(safeRun(() => ops.reverseProductionBatch(db, req.body.id, { reason: req.body.reason, userId: req.user?.id })));
});

app.post('/api/costing/expired-lots', (req, res) => {
    res.json(safeRun(() => ops.getExpiredLots(db, req.body || {})));
});

app.post('/api/costing/write-off-expired', requireRole('operator'), (req, res) => {
    res.json(safeRun(() => ops.writeOffExpiredStock(db, { asOf: req.body?.asOf, reason: req.body?.reason, userId: req.user?.id })));
});

app.post('/api/costing/record-wastage', requireRole('operator'), (req, res) => {
    res.json(safeRun(() => ops.recordWastage(db, { ...req.body, userId: req.user?.id })));
});

app.post('/api/costing/wastage-report', (req, res) => {
    res.json(safeRun(() => ops.getWastageReport(db, req.body || {})));
});

app.post('/api/costing/daily-reconciliation', (req, res) => {
    res.json(safeRun(() => ops.getDailyReconciliation(db, req.body || {})));
});

app.post('/api/costing/batch-margin', (req, res) => {
    res.json(safeRun(() => ops.getBatchMargin(db, req.body || {})));
});

app.post('/api/costing/opening-lots', requireRole('admin'), (req, res) => {
    res.json(safeRun(() => ops.createOpeningStockLots(db, req.body || {}, req.user?.id)));
});

// ──────────────────────────────────────────────────────────────
// Scientific Dairy Costing reports — weighted-avg milk cost, milk flow,
// sales realization/L, cost-vs-sales, product cost, stock ledger, dashboard,
// daily closing & traceability. Read-only; any signed-in role.
// ──────────────────────────────────────────────────────────────
app.post('/api/dairy/daily-milk-cost', (req, res) => {
    res.json(safeRun(() => ops.getDailyMilkCost(db, req.body || {})));
});

app.post('/api/dairy/milk-flow', (req, res) => {
    res.json(safeRun(() => ops.getMilkFlow(db, req.body || {})));
});

app.post('/api/dairy/sales-realization', (req, res) => {
    res.json(safeRun(() => ops.getDailySalesRealization(db, req.body || {})));
});

app.post('/api/dairy/cost-vs-sales', (req, res) => {
    res.json(safeRun(() => ops.getDailyMilkCostVsSales(db, req.body || {})));
});

app.post('/api/dairy/product-cost', (req, res) => {
    res.json(safeRun(() => ops.getProductCostReport(db, req.body || {})));
});

app.post('/api/dairy/stock-ledger', (req, res) => {
    res.json(safeRun(() => ops.getStockLedger(db, req.body || {})));
});

app.post('/api/dairy/inventory-valuation', (req, res) => {
    res.json(safeRun(() => ops.getInventoryValuation(db, req.body || {})));
});

app.post('/api/dairy/dashboard', (req, res) => {
    res.json(safeRun(() => ops.getManagementDashboard(db, req.body || {})));
});

app.post('/api/dairy/daily-closing', (req, res) => {
    res.json(safeRun(() => ops.getDailyClosing(db, req.body || {})));
});

// Daily chained stock statement (one row per day: opening → closing).
app.post('/api/dairy/daily-stock-statement', (req, res) => {
    res.json(safeRun(() => ops.getDailyStockStatement(db, req.body || {})));
});

// Month-end milk reconciliation (one month: collected / produced / sold vs closing).
app.post('/api/dairy/milk-month-reconciliation', (req, res) => {
    res.json(safeRun(() => ops.getMilkMonthReconciliation(db, req.body || {})));
});

app.post('/api/dairy/sale-traceability', (req, res) => {
    res.json(safeRun(() => ops.getSaleTraceability(db, req.body || {})));
});

app.post('/api/dairy/batch-traceability', (req, res) => {
    res.json(safeRun(() => ops.getBatchTraceability(db, req.body || {})));
});

// ──────────────────────────────────────────────────────────────
// Production Setup — configurable processing overheads + yield standards.
// Reads open to any signed-in role; writes need operator+ (deletes admin).
// ──────────────────────────────────────────────────────────────
app.post('/api/production-settings/overheads', (req, res) => {
    res.json(safeRun(() => ops.listProductionOverheads(db, req.body || {})));
});

app.post('/api/production-settings/overheads/save', requireRole('operator'), (req, res) => {
    res.json(safeRun(() => ops.saveProductionOverhead(db, req.body || {}, req.user?.id)));
});

app.post('/api/production-settings/overheads/delete', requireRole('admin'), (req, res) => {
    res.json(safeRun(() => ops.deleteProductionOverhead(db, req.body?.id, req.user?.id)));
});

app.post('/api/production-settings/yields', (req, res) => {
    res.json(safeRun(() => ops.listYieldStandards(db, req.body || {})));
});

app.post('/api/production-settings/yields/save', requireRole('operator'), (req, res) => {
    res.json(safeRun(() => ops.saveYieldStandard(db, req.body || {}, req.user?.id)));
});

app.post('/api/production-settings/yields/delete', requireRole('admin'), (req, res) => {
    res.json(safeRun(() => ops.deleteYieldStandard(db, req.body?.id, req.user?.id)));
});

// ──────────────────────────────────────────────────────────────
// Bulk (date-wise) entry — one SAVE ALL per date. Every row goes
// through the same saveMilkCollection/savePurchase/saveSale used
// by single entry and Excel import (same validation/ledger/stock).
// ──────────────────────────────────────────────────────────────
app.post('/api/bulk/collections', requireRole('operator'), (req, res) => {
    res.json(safeRun(() => ops.saveBulkCollections(db, req.body || {}, req.user?.id)));
});

app.post('/api/bulk/purchases', requireRole('operator'), (req, res) => {
    res.json(safeRun(() => ops.saveBulkPurchases(db, req.body || {}, req.user?.id)));
});

app.post('/api/bulk/sales', requireRole('operator'), (req, res) => {
    res.json(safeRun(() => ops.saveBulkSales(db, req.body || {}, req.user?.id)));
});

app.post('/api/bulk/load-collections', (req, res) => {
    res.json(safeRun(() => ops.loadBulkCollections(db, req.body || {})));
});

app.post('/api/bulk/load-sales', (req, res) => {
    res.json(safeRun(() => ops.loadBulkSales(db, req.body || {})));
});

app.post('/api/bulk/load-purchases', (req, res) => {
    res.json(safeRun(() => ops.loadBulkPurchases(db, req.body || {})));
});

// ── Payment accounting by transaction type (advances/loans never hit P&L) ──
app.post('/api/payments/transaction-types', (req, res) => {
    res.json(safeRun(() => ops.TRANSACTION_TYPES));
});

app.post('/api/payments/advance-register', (req, res) => {
    res.json(safeRun(() => ops.getAdvanceRecoveryRegister(db, req.body || {})));
});

app.post('/api/payments/loan-advance-balances', (req, res) => {
    res.json(safeRun(() => ops.getLoanAdvanceBalances(db, req.body || {})));
});

// ──────────────────────────────────────────────────────────────
// Partner Capital (accountant+ only — sensitive financial data)
// ──────────────────────────────────────────────────────────────
app.post('/api/partners/capital-list', requireRole('accountant'), (req, res) => {
    res.json(safeRun(() => ops.listPartnerCapital(db, req.body || {})));
});

app.post('/api/partners/capital-get', requireRole('accountant'), (req, res) => {
    res.json(safeRun(() => ops.getPartnerCapital(db, req.body.id)));
});

app.post('/api/partners/capital-save', requireRole('accountant'), (req, res) => {
    const validationError = validatePartnerCapital(req.body);
    if (validationError) return res.json({ success: false, error: validationError });
    res.json(safeRun(() => ops.savePartnerCapital(db, req.body)));
});

app.post('/api/partners/capital-delete', requireRole('accountant'), (req, res) => {
    res.json(safeRun(() => ops.deletePartnerCapital(db, req.body.id, req.user?.id)));
});

app.post('/api/partners/statement', requireRole('accountant'), (req, res) => {
    res.json(safeRun(() => ops.getPartnerStatement(db, req.body || {})));
});

app.post('/api/partners/with-balance', requireRole('accountant'), (req, res) => {
    res.json(safeRun(() => ops.listPartnersWithBalance(db)));
});

// ──────────────────────────────────────────────────────────────
// Database Table Info (any authenticated user)
// ──────────────────────────────────────────────────────────────
app.post('/api/db/table-info', (req, res) => {
    res.json(safeRun(() => ops.getTableInfo(db)));
});

// ──────────────────────────────────────────────────────────────
// Audit Logs (accountant+ only — sensitive audit trail)
// ──────────────────────────────────────────────────────────────
app.post('/api/audit/logs', requireRole('accountant'), (req, res) => {
    res.json(safeRun(() => ops.getAuditLogs(db, req.body || {})));
});

// ──────────────────────────────────────────────────────────────
// Data Integrity Doctor (accountant+ only — READ-ONLY diagnostics)
// ──────────────────────────────────────────────────────────────
app.post('/api/integrity/run', requireRole('accountant'), (req, res) => {
    res.json(safeRun(() => ops.runIntegrityChecks(db, req.body || {})));
});

// ──────────────────────────────────────────────────────────────
// Today Summary (for dashboard)
// ──────────────────────────────────────────────────────────────
app.post('/api/reports/farmer-statement', (req, res) => {
    res.json(safeRun(() => ops.getFarmerStatement(db, req.body || {})));
});

app.post('/api/reports/today-summary', (req, res) => {
    res.json(safeRun(() => ops.getTodaySummary(db)));
});

app.post('/api/reports/sales-register', (req, res) => {
    res.json(safeRun(() => ops.getSalesRegister(db, req.body || {})));
});

app.post('/api/reports/purchase-register', (req, res) => {
    res.json(safeRun(() => ops.getPurchaseRegister(db, req.body || {})));
});

app.post('/api/settings/save', requireRole('admin'), (req, res) => {
    const validationError = validateSettings(req.body);
    if (validationError) return res.json({ success: false, error: validationError });
    res.json(safeRun(() => ops.saveSettings(db, req.body, req.user?.id)));
});

// ──────────────────────────────────────────────────────────────
// Email (authenticated users — send party statements etc.)
// ──────────────────────────────────────────────────────────────
app.post('/api/email/send', requireRole('operator'), async (req, res) => {
    const { to, subject, html, text, cc, bcc, attachments } = req.body || {};
    if (!to) return res.json({ success: false, error: 'Recipient email address is required' });
    if (!subject && !html && !text) {
        return res.json({ success: false, error: 'Email subject or content is required' });
    }
    try {
        const result = await ops.sendEmail(db, { to, subject, html, text, cc, bcc, attachments });
        res.json(result);
    } catch (err) {
        res.json({ success: false, error: err.message });
    }
});

// ──────────────────────────────────────────────────────────────
// WhatsApp delivery history & report (read-only on the web server).
// Sending needs the Electron print engine to render the invoice PDF, so the
// web app can review status but must not pretend it can attach a PDF.
// ──────────────────────────────────────────────────────────────
app.post('/api/whatsapp/deliveries', requireAuth, (req, res) => {
    const filters = req.body || {};
    res.json(safeRun(() => filters.invoice_id
        ? ops.getWhatsAppDeliveriesForInvoice(db, Number(filters.invoice_id))
        : ops.listWhatsAppDeliveries(db, filters)));
});

app.post('/api/whatsapp/report', requireAuth, (req, res) => {
    const filters = req.body || {};
    res.json(safeRun(() => ({
        rows: ops.listWhatsAppDeliveries(db, filters),
        summary: ops.getWhatsAppDeliverySummary(db, filters)
    })));
});

app.post('/api/whatsapp/send', requireRole('operator'), (req, res) => {
    res.json({
        success: false,
        error: 'WhatsApp invoices are sent from the desktop app, which builds the invoice PDF. Status and history are available here.'
    });
});

// ──────────────────────────────────────────────────────────────
// Backup (admin only — database export)
// ──────────────────────────────────────────────────────────────
app.post('/api/backup', requireRole('admin'), (req, res) => {
    res.json(safeRun(() => ops.backupDatabase(path.join(dbDir, 'dairy-plant.db'), db)));
});

// POST /api/backup/list — List all available backups (admin only)
app.post('/api/backup/list', requireRole('admin'), (req, res) => {
    try {
        const backups = ops.listBackups(path.join(dbDir, 'dairy-plant.db'));
        res.json({ success: true, data: backups });
    } catch (err) {
        res.json({ success: false, error: err.message });
    }
});

// POST /api/backup/download — Download a specific backup file (admin only)
app.post('/api/backup/download', requireRole('admin'), (req, res) => {
    try {
        const { filename } = req.body || {};
        if (!filename) {
            return res.json({ success: false, error: 'Backup filename is required' });
        }
        const backups = ops.listBackups(path.join(dbDir, 'dairy-plant.db'));
        const target = backups.find(b => b.filename === filename);
        if (!target) {
            return res.json({ success: false, error: 'Backup not found' });
        }
        // Send the file as a download
        res.download(target.path, filename, (err) => {
            if (err) {
                console.error('Download error:', err.message);
                if (!res.headersSent) {
                    res.json({ success: false, error: 'Download failed: ' + err.message });
                }
            }
        });
    } catch (err) {
        res.json({ success: false, error: err.message });
    }
});

// POST /api/backup/delete — Delete a specific backup (admin only)
app.post('/api/backup/delete', requireRole('admin'), (req, res) => {
    try {
        const { filename } = req.body || {};
        if (!filename) {
            return res.json({ success: false, error: 'Backup filename is required' });
        }
        ops.deleteBackup(path.join(dbDir, 'dairy-plant.db'), filename);
        res.json({ success: true, data: { message: `Deleted backup: ${filename}` } });
    } catch (err) {
        res.json({ success: false, error: err.message });
    }
});

// POST /api/backup/restore-from-file — Restore from a server-side file path
// chosen by filename (used by ♻️ Restore Backup when the file is not in the
// data/backups history — e.g. a .dab snapshot saved elsewhere on the server).
app.post('/api/backup/restore-from-file', requireRole('admin'), (req, res) => {
    try {
        const { path: sourcePath } = req.body || {};
        if (!sourcePath) {
            return res.json({ success: false, error: 'Backup file path is required' });
        }
        const verify = ops.verifyBackupFile(sourcePath);
        if (!verify.ok) {
            return res.json({ success: false, error: `This file cannot be restored (${verify.reason}).` });
        }
        const result = ops.restoreDatabaseFromPath(
            path.join(dbDir, 'dairy-plant.db'),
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
            db = initDatabase(dbDir);
            console.log('  ✅ Database re-initialized after restore');
        } catch (err) {
            console.error('  ❌ Failed to re-initialize database after restore:', err.message);
            return res.json({ success: false, error: 'Backup restored but failed to re-initialize: ' + err.message });
        }
        res.json({ success: true, data: result });
    } catch (err) {
        res.json({ success: false, error: err.message });
    }
});

// POST /api/backup/restore — Restore database from a backup (admin only)
app.post('/api/backup/restore', requireRole('admin'), (req, res) => {
    try {
        const { filename } = req.body || {};
        if (!filename) {
            return res.json({ success: false, error: 'Backup filename is required' });
        }
        const result = ops.restoreDatabase(
            path.join(dbDir, 'dairy-plant.db'),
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
            db = initDatabase(dbDir);
            console.log('  ✅ Database re-initialized after restore');
        } catch (err) {
            console.error('  ❌ Failed to re-initialize database after restore:', err.message);
            return res.json({ success: false, error: 'Backup restored but failed to re-initialize: ' + err.message });
        }

        res.json({ success: true, data: result });
    } catch (err) {
        res.json({ success: false, error: err.message });
    }
});

app.post('/api/db-path', requireRole('staff'), (req, res) => {
    res.json({ success: true, data: path.join(dbDir, 'dairy-plant.db') });
});

// ──────────────────────────────────────────────────────────────
// Export to Daily Account Pro Excel
const { exportToDailyAccountExcel } = require('./shared/export-daily-account');
const { exportStockStatementExcel } = require('./shared/export-stock-statement');
const { exportMonthlyReportExcel } = require('./shared/export-monthly-report');

// POST /api/export/monthly-report — the Monthly Report as a workbook, built by
// the same engine the screen uses (so both always agree).
app.post('/api/export/monthly-report', requireAuth, (req, res) => {
    try {
        const outputPath = path.join(dbDir, 'Monthly_Report_Export.xlsx');
        const result = exportMonthlyReportExcel(db, outputPath, req.body || {});
        if (result.success) {
            res.download(result.filePath, 'Monthly_Report_Export.xlsx', (err) => {
                if (err) {
                    console.error('Monthly report export download error:', err.message);
                    if (!res.headersSent) {
                        res.json({ success: false, error: 'Download failed: ' + err.message });
                    }
                }
            });
        } else {
            res.json(result);
        }
    } catch (err) {
        res.json({ success: false, error: err.message });
    }
});

app.post('/api/export/purchase-vs-sales', requireAuth, (req, res) => {
    try {
        const { exportPurchaseVsSalesExcel } = require('./shared/export-purchase-vs-sales');
        const body = req.body || {};
        const fileName = `Purchase_vs_Sales_${safeFilePart(body.from_date, 'start')}_to_${safeFilePart(body.to_date, 'end')}.xlsx`;
        const outputPath = path.join(dbDir, fileName);
        const result = exportPurchaseVsSalesExcel(db, outputPath, body);
        if (result.success) {
            res.download(result.filePath, fileName, (err) => {
                if (err) {
                    console.error('Purchase vs Sales export download error:', err.message);
                    if (!res.headersSent) res.json({ success: false, error: 'Download failed: ' + err.message });
                }
            });
        } else {
            res.json(result);
        }
    } catch (err) {
        res.json({ success: false, error: err.message });
    }
});

app.post('/api/export/daily-account', requireAuth, (req, res) => {
    try {
        const outputPath = path.join(dbDir, 'Daily_Account_Professional_Export.xlsx');
        const result = exportToDailyAccountExcel(db, outputPath);
        if (result.success) {
            // Send the file as a download
            res.download(result.filePath, 'Daily_Account_Professional_Export.xlsx', (err) => {
                if (err) {
                    console.error('Export download error:', err.message);
                    if (!res.headersSent) {
                        res.json({ success: false, error: 'Download failed: ' + err.message });
                    }
                }
            });
        } else {
            res.json(result);
        }
    } catch (err) {
        res.json({ success: false, error: err.message });
    }
});

// POST /api/excel/sync — write the app's records back into the operator's
// workbook, one worksheet per module. Never writes Party_Ledger.
// Body: { module?: string ('all' or a module id), apply?: boolean }
app.post('/api/excel/sync', requireRole('admin'), (req, res) => {
    try {
        const body = req.body || {};
        const mod = body.module && body.module !== 'all' ? body.module : null;
        const opts = { apply: body.apply === true, backup: true };
        const result = mod ? excelSync.syncModule(db, mod, opts) : excelSync.syncAll(db, opts);
        res.json({
            success: result.success !== false,
            data: result,
            error: result.error || (result.failed && result.failed.length ? `Failed: ${result.failed.join(', ')}` : undefined)
        });
    } catch (err) {
        res.json({ success: false, error: err.message });
    }
});

// POST /api/export/lab — the laboratory workbook (samples + every test sheet).
app.post('/api/export/lab', requireAuth, (req, res) => {
    try {
        const { exportLabExcel } = require('./shared/export-lab');
        const outputPath = path.join(dbDir, 'Laboratory_Export.xlsx');
        const result = exportLabExcel(db, outputPath, req.body || {});
        if (result.success) {
            res.download(result.filePath, 'Laboratory_Export.xlsx', (err) => {
                if (err) console.error('Laboratory export download error:', err.message);
            });
        } else {
            res.json(result);
        }
    } catch (err) {
        res.json({ success: false, error: err.message });
    }
});

// POST /api/export/lab-report — one laboratory report workbook.
app.post('/api/export/lab-report', requireAuth, (req, res) => {
    try {
        const { exportLabReportExcel } = require('./shared/export-lab');
        const kind = safeFilePart((req.body && req.body.kind) || 'daily_quality', 'daily_quality');
        const outputPath = path.join(dbDir, `Lab_${kind}.xlsx`);
        const result = exportLabReportExcel(db, outputPath, kind, req.body || {});
        if (result.success) {
            res.download(result.filePath, `Lab_${kind}.xlsx`, (err) => {
                if (err) console.error('Laboratory report download error:', err.message);
            });
        } else {
            res.json(result);
        }
    } catch (err) {
        res.json({ success: false, error: err.message });
    }
});

// POST /api/export/ageing — receivables/payables ageing workbook.
app.post('/api/export/ageing', requireAuth, (req, res) => {
    try {
        const { exportAgeingExcel } = require('./shared/export-ageing');
        const outputPath = path.join(dbDir, 'Ageing_Export.xlsx');
        const result = exportAgeingExcel(db, outputPath, req.body || {});
        if (result.success) {
            res.download(result.filePath, 'Ageing_Export.xlsx', (err) => {
                if (err) {
                    console.error('Ageing export download error:', err.message);
                    if (!res.headersSent) {
                        res.json({ success: false, error: 'Download failed: ' + err.message });
                    }
                }
            });
        } else {
            res.json(result);
        }
    } catch (err) {
        res.json({ success: false, error: err.message });
    }
});

// POST /api/export/stock-statement — Excel-style stock statement (req 17).
// Same period args as /api/dairy/stock-ledger; figures come from the same
// costing engine, so the workbook reconciles with the screen.
app.post('/api/export/stock-statement', requireAuth, (req, res) => {
    try {
        const outputPath = path.join(dbDir, 'Stock_Statement_Export.xlsx');
        const result = exportStockStatementExcel(db, outputPath, req.body || {});
        if (result.success) {
            res.download(result.filePath, 'Stock_Statement_Export.xlsx', (err) => {
                if (err) {
                    console.error('Stock statement export download error:', err.message);
                    if (!res.headersSent) {
                        res.json({ success: false, error: 'Download failed: ' + err.message });
                    }
                }
            });
        } else {
            res.json(result);
        }
    } catch (err) {
        res.json({ success: false, error: err.message });
    }
});

// ──────────────────────────────────────────────────────────────
// CSV Data Import / Export (admin only)
// ──────────────────────────────────────────────────────────────

// POST /api/data-csv/tables — List all data tables available for CSV
app.post('/api/data-csv/tables', requireRole('staff'), (req, res) => {
    res.json({ success: true, data: dataCSV.getAllTableDefs() });
});

// POST /api/data-csv/sample — Generate a sample CSV for a table
app.post('/api/data-csv/sample', requireRole('staff'), (req, res) => {
    const { table } = req.body || {};
    if (!table) return res.json({ success: false, error: 'Table name is required' });
    const csv = dataCSV.generateSampleCSV(table);
    if (!csv) return res.json({ success: false, error: `Unknown table: ${table}` });
    res.json({ success: true, data: csv });
});

// POST /api/data-csv/export — Export a table's data to CSV
app.post('/api/data-csv/export', requireRole('staff'), (req, res) => {
    const { table } = req.body || {};
    if (!table) return res.json({ success: false, error: 'Table name is required' });
    try {
        const csv = dataCSV.exportToCSV(db, table);
        if (!csv) return res.json({ success: false, error: `Unknown table: ${table}` });
        res.json({ success: true, data: csv });
    } catch (err) {
        res.json({ success: false, error: err.message });
    }
});

// POST /api/data-csv/import — Import CSV data into a table
app.post('/api/data-csv/import', requireRole('admin'), (req, res) => {
    const { table, csv } = req.body || {};
    if (!table) return res.json({ success: false, error: 'Table name is required' });
    if (!csv) return res.json({ success: false, error: 'CSV content is required' });
    try {
        const result = dataCSV.importFromCSV(db, table, csv, req.user?.id || null);
        res.json(result);
    } catch (err) {
        res.json({ success: false, error: err.message });
    }
});

// POST /api/data-csv/export-all — Export ALL tables as CSV files (returns JSON with all CSVs)
app.post('/api/data-csv/export-all', requireRole('operator'), (req, res) => {
    try {
        const tables = dataCSV.getAllTableDefs();
        const files = {};
        for (const t of tables) {
            const csv = dataCSV.exportToCSV(db, t.table);
            if (csv) files[t.table + '.csv'] = csv;
        }
        res.json({ success: true, data: files });
    } catch (err) {
        res.json({ success: false, error: err.message });
    }
});

// ──────────────────────────────────────────────────────────────
// PDF Export (web version - returns HTML for print-to-PDF)
// ──────────────────────────────────────────────────────────────
app.post('/api/print-pdf', (req, res) => {
    const { html } = req.body || {};
    if (!html) return res.json({ success: false, error: 'No HTML content provided' });
    res.json({ success: true, data: { html } });
});

// ──────────────────────────────────────────────────────────────
// Serve Static Files
// ──────────────────────────────────────────────────────────────

app.get('/login', (req, res) => {
    res.sendFile(path.join(__dirname, 'renderer', 'login.html'));
});

// ── Mobile app (iPhone / Home-Screen PWA) ──
// Served from /m/ so the service worker's scope covers the whole app. It
// authenticates with the same httpOnly cookie and holds no token in storage.
const MOBILE_DIR = path.join(__dirname, 'renderer', 'mobile');
app.get('/m', (req, res) => {
    res.sendFile(path.join(MOBILE_DIR, 'index.html'));
});
app.use('/m', express.static(MOBILE_DIR, { index: false, maxAge: '1h' }));

app.use(express.static(path.join(__dirname, 'renderer'), { index: false }));

app.get('/', (req, res) => {
    const indexPath = path.join(__dirname, 'renderer', 'index.html');
    let html = fs.readFileSync(indexPath, 'utf8');
    html = html.replace('</head>', '<script src="js/auth.js?v=1"></script>\n</head>');
    res.send(html);
});

// ──────────────────────────────────────────────────────────────
// Error Handling
// ──────────────────────────────────────────────────────────────
app.use((err, req, res, next) => {
    console.error('Unhandled error:', err);
    if (req.path.startsWith('/api/')) {
        res.status(500).json({ success: false, error: err.message || 'Internal server error' });
    } else {
        res.status(500).sendFile(path.join(__dirname, 'renderer', 'index.html'));
    }
});

app.use((req, res) => {
    if (req.path.startsWith('/api/')) {
        res.status(404).json({ success: false, error: 'API endpoint not found' });
    } else {
        res.redirect('/');
    }
});

// ──────────────────────────────────────────────────────────────
// Auto-Backup Configuration
// ──────────────────────────────────────────────────────────────
const AUTO_BACKUP_INTERVAL_MS = parseInt(process.env.AUTO_BACKUP_INTERVAL, 10) || 60 * 60 * 1000; // default: 1 hour

let autoBackupTimer = null;

/**
 * Start the periodic auto-backup timer.
 * Creates a timestamped backup of the database at regular intervals.
 */
function startAutoBackup() {
    if (autoBackupTimer) {
        clearInterval(autoBackupTimer);
    }

    if (AUTO_BACKUP_INTERVAL_MS <= 0) {
        console.log('  ⏰ Auto-backup is disabled (AUTO_BACKUP_INTERVAL=0)');
        return;
    }

    const intervalMinutes = Math.round(AUTO_BACKUP_INTERVAL_MS / 60000);
    console.log(`  ⏰ Auto-backup every ${intervalMinutes} minute${intervalMinutes > 1 ? 's' : ''}`);

    autoBackupTimer = setInterval(() => {
        try {
            const result = ops.backupDatabase(path.join(dbDir, 'dairy-plant.db'), db);
            console.log(`  💾 Auto-backup created: ${result.filename} (${ops.formatFileSize(result.size)})`);
        } catch (err) {
            console.error('  ❌ Auto-backup failed:', err.message);
        }
    }, AUTO_BACKUP_INTERVAL_MS);

    // Allow the timer to not block process exit
    if (autoBackupTimer && autoBackupTimer.unref) {
        autoBackupTimer.unref();
    }
}

// ──────────────────────────────────────────────────────────────
// Graceful Shutdown Handler
// ──────────────────────────────────────────────────────────────
let isShuttingDown = false;

/**
 * Perform a graceful shutdown:
 *   1. Create a final backup of the database
 *   2. Close the database connection
 *   3. Exit the process
 */
function gracefulShutdown(signal, exitCode = 0) {
    if (isShuttingDown) return;
    isShuttingDown = true;

    console.log(`\n  🛑 Received ${signal}. Shutting down gracefully...`);

    // Step 1: Stop accepting new requests
    // (The server will stop listening, but existing requests finish)

    // Step 2: Create a final backup before exiting
    try {
        const result = ops.backupDatabase(path.join(dbDir, 'dairy-plant.db'), db);
        console.log(`  💾 Shutdown backup saved: ${result.filename} (${ops.formatFileSize(result.size)})`);
    } catch (err) {
        console.error('  ❌ Shutdown backup failed:', err.message);
    }

    // Step 3: Close the database
    try {
        if (db && typeof db.close === 'function') {
            db.close();
            console.log('  ✅ Database connection closed');
        }
    } catch (err) {
        console.error('  ❌ Error closing database:', err.message);
    }

    // Step 4: Exit
    console.log('  👋 Goodbye!\n');
    process.exit(exitCode);
}

// Listen for termination signals
// Render sends SIGTERM when stopping/restarting the service
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

// Prevent uncaught exceptions from silently exiting
process.on('uncaughtException', (err) => {
    console.error('  ❌ Uncaught exception:', err.message);
    console.error(err.stack);
    gracefulShutdown('uncaughtException', 1);
});

process.on('unhandledRejection', (reason) => {
    console.error('  ❌ Unhandled rejection:', reason);
});

// ──────────────────────────────────────────────────────────────
// Start Server
// ──────────────────────────────────────────────────────────────
const server = app.listen(PORT, HOST, () => {
    const url = `http://localhost:${PORT}`;
    console.log('');
    console.log('  🐄  Prarambha Account & Stock Management — Web Server');
    console.log('  ───────────────────────────────────────');
    console.log(`  URL:       ${url}`);
    console.log(`  Login:     ${url}/login`);
    console.log(`  Database:  ${path.join(dbDir, 'dairy-plant.db')}`);
    console.log(`  Auth:      ${AUTH_USERNAME} / ${AUTH_PASSWORD ? 'configured via AUTH_PASSWORD env var' : 'not set (first account via registration)'}`);
    console.log('  ───────────────────────────────────────');
    console.log('');

    // Start the auto-backup timer
    startAutoBackup();

    // List existing backups on startup
    try {
        const existingBackups = ops.listBackups(path.join(dbDir, 'dairy-plant.db'));
        if (existingBackups.length > 0) {
            console.log(`  💾 ${existingBackups.length} backup(s) available in: ${ops.getBackupDir(path.join(dbDir, 'dairy-plant.db'))}`);
            console.log(`     Latest: ${existingBackups[0].filename} (${ops.formatFileSize(existingBackups[0].size)})`);
        }
    } catch (e) { /* ignore */ }
});

// Set a shorter server timeout for Render's health checks
server.timeout = 120000; // 2 minutes
