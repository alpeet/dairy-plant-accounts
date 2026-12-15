/**
 * Prarambha Account & Stock Management — Settings Operations
 * ==========================================
 * Single source of truth for settings CRUD.
 * Used by both Electron (main.js) and Web (server.js).
 */

const { encryptSecret, decryptSecret } = require('../secret-store');

// Settings that are encrypted at rest (see shared/secret-store.js). They are
// returned decrypted to the caller, so every consumer is unchanged.
const SECRET_SETTING_KEYS = new Set(['smtp_pass', 'wa_access_token', 'wa_app_secret']);

/**
 * Get all settings as a key-value object.
 */
function getSettings(db) {
    const rows = db.prepare("SELECT * FROM settings").all();
    const settings = {};
    for (const row of rows) {
        if (SECRET_SETTING_KEYS.has(row.key)) {
            try {
                settings[row.key] = decryptSecret(row.value, db);
            } catch (e) {
                // Unreadable ciphertext must not brick the Settings screen.
                settings[row.key] = '';
            }
        } else {
            settings[row.key] = row.value;
        }
    }
    return settings;
}

/**
 * Save multiple settings at once (upsert by key).
 * Every changed key is recorded in the audit trail (old → new, secrets redacted
 * by the audit layer).
 */
function saveSettings(db, settings, userId = null) {
    const before = getSettings(db);
    const stmt = db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)");
    const trx = db.transaction(() => {
        for (const [key, value] of Object.entries(settings)) {
            // Credentials are never written to the database in readable form.
            stmt.run(key, SECRET_SETTING_KEYS.has(key) ? encryptSecret(value, db) : String(value));
        }
    });
    trx();
    const after = getSettings(db);
    // Audit only the keys that actually changed, and never record secret values
    const changed = {};
    for (const [key, value] of Object.entries(settings)) {
        if (String(before[key] ?? '') !== String(value ?? '')) changed[key] = value;
    }
    if (Object.keys(changed).length > 0) {
        logAudit(db, 'settings', null, 'update',
            Object.fromEntries(Object.keys(changed).map(k => [k, before[k] ?? null])),
            changed, userId);
    }
    return { success: true };
}

/** Keys stored encrypted at rest (used by the UI to mask saved values). */
function getSecretSettingKeys() {
    return Array.from(SECRET_SETTING_KEYS);
}

const { logAudit } = require('./audit');

// WhatsApp credentials must never reach the renderer/browser. The settings
// screen only needs to know that a value is saved, so it gets a marker instead
// of the token; an empty field on save means "keep the saved value".
const WHATSAPP_SECRET_KEYS = ['wa_access_token', 'wa_app_secret'];
// All credentials stay in the main process/server. The UI only learns whether
// a value is saved; an empty field on save means "keep the saved value".
const UI_MASKED_SECRET_KEYS = ['wa_access_token', 'wa_app_secret', 'smtp_pass', 'security_code_hash'];

function getSettingsForUi(db) {
    const settings = getSettings(db);
    for (const key of UI_MASKED_SECRET_KEYS) {
        if (Object.prototype.hasOwnProperty.call(settings, key)) {
            settings[key] = settings[key] ? '__SAVED__' : '';
        }
    }
    return settings;
}

module.exports = {
    getSettings,
    getSettingsForUi,
    saveSettings,
    getSecretSettingKeys,
    SECRET_SETTING_KEYS,
    WHATSAPP_SECRET_KEYS
};
