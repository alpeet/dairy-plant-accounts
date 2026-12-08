/**
 * Prarambha Account & Stock Management — Secrets at rest
 * =====================================================
 * Encrypts stored credentials (currently the SMTP password) so a copy of the
 * database — a backup, a sync snapshot, a support zip — never exposes them in
 * readable form.
 *
 * Design:
 *   - AES-256-GCM, a fresh random IV per value, authentication tag stored with
 *     the ciphertext, so tampering is detected instead of silently decrypting.
 *   - Stored form: `enc:v1:<iv hex>:<tag hex>:<ciphertext hex>`.
 *   - Key source, in order:
 *       1. PRARAMBHA_SECRET_KEY env var (use it on servers / Render).
 *       2. `.prarambha-secret.key` beside the database file (0600), created on
 *          first use. It lives on the same persistent disk as the DB, so a
 *          restart keeps decrypting and a stolen .db alone is not enough.
 *   - Values without the `enc:v1:` prefix are treated as legacy plaintext and
 *     are encrypted in place by `encryptExistingSecrets` at startup.
 *
 * No function here writes a secret to a log or an error message.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const PREFIX = 'enc:v1:';
const ALGO = 'aes-256-gcm';
const IV_BYTES = 12;
const KEY_FILE = '.prarambha-secret.key';

const _keyCache = new Map();

/** True when a stored value is already ciphertext from this module. */
function isEncrypted(value) {
    return typeof value === 'string' && value.startsWith(PREFIX);
}

/** Turn an arbitrary passphrase into a 32-byte key. */
function deriveKey(secret) {
    return crypto.createHash('sha256').update(String(secret), 'utf8').digest();
}

/** Path of the key file that sits next to the database. */
function keyPathFor(db) {
    const dbPath = db && db.name && db.name !== ':memory:' ? String(db.name) : null;
    const dir = dbPath ? path.dirname(dbPath) : (process.env.DB_DIR || process.cwd());
    return path.join(dir, KEY_FILE);
}

/**
 * Resolve the encryption key for a database.
 * Cached per key file so repeated settings writes do not re-read the file.
 */
function getKey(db) {
    const envKey = process.env.PRARAMBHA_SECRET_KEY;
    if (envKey && String(envKey).trim()) return deriveKey(String(envKey).trim());

    const file = keyPathFor(db);
    if (_keyCache.has(file)) return _keyCache.get(file);

    let material = null;
    try {
        material = fs.readFileSync(file, 'utf8').trim();
    } catch (e) {
        material = crypto.randomBytes(32).toString('hex');
        try {
            fs.writeFileSync(file, material + '\n', { mode: 0o600 });
            console.log('Created encryption key for stored secrets at', file);
        } catch (writeErr) {
            // Without a writable key the ciphertext would not survive a restart,
            // so fall back to a value derived from the database location rather
            // than writing an unreadable secret.
            console.log('Could not persist the secrets key (' + writeErr.message + ') — deriving it from the database path instead.');
            material = 'db-path:' + String(db && db.name ? db.name : 'default');
        }
    }
    const key = /^[0-9a-f]{64}$/i.test(material) ? Buffer.from(material, 'hex') : deriveKey(material);
    _keyCache.set(file, key);
    return key;
}

/**
 * Encrypt a secret for storage. Empty values stay empty; an already encrypted
 * value is returned unchanged so saving settings twice never double-wraps it.
 */
function encryptSecret(plain, db) {
    const text = String(plain == null ? '' : plain);
    if (!text) return '';
    if (isEncrypted(text)) return text;
    const iv = crypto.randomBytes(IV_BYTES);
    const cipher = crypto.createCipheriv(ALGO, getKey(db), iv);
    const encrypted = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return PREFIX + [iv.toString('hex'), tag.toString('hex'), encrypted.toString('hex')].join(':');
}

/**
 * Decrypt a stored secret. Legacy plaintext is returned as-is so an existing
 * installation keeps sending email before the startup migration runs.
 * Throws a message fit for the UI if the ciphertext cannot be authenticated
 * (wrong key / corrupt value) — never the value itself.
 */
function decryptSecret(value, db) {
    const text = String(value == null ? '' : value);
    if (!text || !isEncrypted(text)) return text;
    try {
        const parts = text.slice(PREFIX.length).split(':');
        if (parts.length !== 3) throw new Error('malformed');
        const [ivHex, tagHex, dataHex] = parts;
        const decipher = crypto.createDecipheriv(ALGO, getKey(db), Buffer.from(ivHex, 'hex'));
        decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
        return Buffer.concat([decipher.update(Buffer.from(dataHex, 'hex')), decipher.final()]).toString('utf8');
    } catch (e) {
        throw new Error('The saved SMTP password could not be decrypted on this computer (the key file or PRARAMBHA_SECRET_KEY changed). Re-enter the app password in Settings → Email (SMTP).');
    }
}

/**
 * Encrypt secrets that are still stored as plaintext. Idempotent; safe to run
 * on every startup. Returns the number of values converted.
 */
function encryptExistingSecrets(db) {
    let converted = 0;
    const targets = [
        ['settings', 'key', 'value', 'smtp_pass'],
        ['settings', 'key', 'value', 'wa_access_token'],
        ['settings', 'key', 'value', 'wa_app_secret']
    ];
    for (const [table, keyCol, valCol, keyName] of targets) {
        try {
            const row = db.prepare(`SELECT ${valCol} AS v FROM ${table} WHERE ${keyCol} = ?`).get(keyName);
            if (!row || !row.v || isEncrypted(row.v)) continue;
            db.prepare(`UPDATE ${table} SET ${valCol} = ? WHERE ${keyCol} = ?`).run(encryptSecret(row.v, db), keyName);
            converted++;
        } catch (e) {
            console.log(`Secret encryption for ${keyName} skipped:`, e.message);
        }
    }
    return converted;
}

module.exports = {
    isEncrypted,
    encryptSecret,
    decryptSecret,
    encryptExistingSecrets
};
