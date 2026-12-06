/**
 * Prarambha Account & Stock Management — Persistent Session Store
 * ==============================================================
 * The web server keeps its login tokens in an in-memory Map. That is fine for
 * one long-running process, but a restart (a deploy, a host sleep/wake cycle)
 * silently logged every phone out. This module keeps the SAME Map API and
 * mirrors every token to a small additive `sessions` table, so a session
 * survives a restart without touching a single accounting row.
 *
 * No accounting table is read or written here. Tokens are random 32-byte hex
 * strings; the password hash is never stored, only the user id.
 */

const crypto = require('crypto');

function ensureSessionTable(db) {
    db.exec(`
        CREATE TABLE IF NOT EXISTS sessions (
            token TEXT PRIMARY KEY,
            created_at INTEGER NOT NULL,
            ttl_ms INTEGER NOT NULL,
            user_id INTEGER DEFAULT NULL,
            role TEXT DEFAULT NULL,
            username TEXT DEFAULT NULL,
            remember_me INTEGER NOT NULL DEFAULT 0
        );
    `);
}

function rowToEntry(row) {
    return {
        createdAt: row.created_at,
        ttlMs: row.ttl_ms,
        userId: row.user_id == null ? undefined : row.user_id,
        role: row.role || undefined,
        username: row.username || undefined,
        rememberMe: !!row.remember_me
    };
}

/**
 * Create a Map-compatible session store that is mirrored to SQLite.
 * @param {object} db better-sqlite3 connection
 */
function createSessionStore(db) {
    ensureSessionTable(db);
    const cache = new Map();
    const selectStmt = db.prepare('SELECT * FROM sessions WHERE token = ?');
    const upsertStmt = db.prepare(`
        INSERT INTO sessions (token, created_at, ttl_ms, user_id, role, username, remember_me)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(token) DO UPDATE SET
            created_at = excluded.created_at,
            ttl_ms = excluded.ttl_ms,
            user_id = excluded.user_id,
            role = excluded.role,
            username = excluded.username,
            remember_me = excluded.remember_me
    `);
    const deleteStmt = db.prepare('DELETE FROM sessions WHERE token = ?');

    function load(token) {
        let row;
        try { row = selectStmt.get(token); } catch (e) { return undefined; }
        if (!row) return undefined;
        const entry = rowToEntry(row);
        cache.set(token, entry);
        return entry;
    }

    return {
        has(token) {
            if (!token) return false;
            return cache.has(token) || !!load(token);
        },
        get(token) {
            if (!token) return undefined;
            return cache.get(token) || load(token);
        },
        set(token, data) {
            const entry = { ...data };
            cache.set(token, entry);
            try {
                upsertStmt.run(
                    token,
                    entry.createdAt || Date.now(),
                    entry.ttlMs || 0,
                    entry.userId == null ? null : entry.userId,
                    entry.role || null,
                    entry.username || null,
                    entry.rememberMe ? 1 : 0
                );
            } catch (e) {
                // A read-only or locked database must not break login: the
                // session still works for this process.
                console.warn('  ⚠️ Session not persisted:', e.message);
            }
            return this;
        },
        delete(token) {
            cache.delete(token);
            try { deleteStmt.run(token); } catch (e) { /* ignore */ }
            return this;
        },
        /** Remove tokens that expired long ago. Sliding sessions are kept. */
        prune() {
            try {
                // Sliding sessions refresh createdAt in memory only, so leave a
                // generous grace period before deleting a still-active token.
                db.prepare('DELETE FROM sessions WHERE created_at + (ttl_ms * 2) < ?').run(Date.now());
            } catch (e) { /* ignore */ }
        },
        get size() {
            return cache.size;
        }
    };
}

/**
 * Create a new random session token.
 */
function newToken() {
    return crypto.randomBytes(32).toString('hex');
}

module.exports = { ensureSessionTable, createSessionStore, newToken };
