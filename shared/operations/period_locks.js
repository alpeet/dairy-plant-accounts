/**
 * Prarambha Account & Stock Management — Period Locks
 * ====================================================
 * An admin can lock a Bikram Sambat date range (usually a month or a fiscal
 * year that has been reported or filed). While a range is locked, no new
 * document can be entered in it and no existing document dated in it can be
 * changed or cancelled. Existing data is never rewritten by this module.
 *
 * Table: period_locks (additive, migration 47). Lifting a lock keeps the row
 * with lifted_at/lifted_by/lift_reason so the control stays auditable.
 */

const bsCalendar = require('../bs-calendar');
const { logAudit } = require('./audit');

function ensurePeriodLockTable(db) {
    db.exec(`
        CREATE TABLE IF NOT EXISTS period_locks (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            from_date TEXT NOT NULL,
            to_date TEXT NOT NULL,
            reason TEXT NOT NULL DEFAULT '',
            locked_by INTEGER DEFAULT NULL,
            locked_at TEXT DEFAULT (datetime('now', 'localtime')),
            lifted_by INTEGER DEFAULT NULL,
            lifted_at TEXT DEFAULT NULL,
            lift_reason TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS idx_period_locks_active
            ON period_locks(lifted_at, from_date, to_date);
    `);
}

function _shortDate(d) {
    return String(d == null ? '' : d).trim();
}

/** Find an active lock covering one BS date, or null. */
function findActiveLockForDate(db, date) {
    const d = _shortDate(date);
    if (!d) return null;
    ensurePeriodLockTable(db);
    try {
        return db.prepare(
            `SELECT * FROM period_locks
             WHERE lifted_at IS NULL AND from_date <= ? AND to_date >= ?
             ORDER BY id LIMIT 1`
        ).get(d, d) || null;
    } catch (e) {
        return null;
    }
}

function lockError(lock, label) {
    const what = label || 'This entry';
    return new Error(
        `Period ${lock.from_date} to ${lock.to_date} is locked` +
        (lock.reason ? ` (${lock.reason})` : '') +
        `. ${what} cannot be added, changed or cancelled in a locked period.`
    );
}

/**
 * Throw when any supplied BS date falls inside an active lock.
 * Accepts one date string or an array of dates. Empty values are ignored.
 */
function assertPeriodOpen(db, dates, label) {
    const list = Array.isArray(dates) ? dates : [dates];
    for (const date of list) {
        const lock = findActiveLockForDate(db, date);
        if (lock) throw lockError(lock, label);
    }
}

/** Return the active lock covering a date (or null). */
function getPeriodLockStatus(db, date) {
    const lock = findActiveLockForDate(db, date);
    return { date: _shortDate(date), locked: !!lock, lock: lock || null };
}

function _mapLock(row) {
    if (!row) return null;
    return {
        ...row,
        active: !row.lifted_at,
        locked_by_name: row.locked_by_name || '',
        lifted_by_name: row.lifted_by_name || ''
    };
}

/** List active and lifted locks, newest first. */
function listPeriodLocks(db, params = {}) {
    ensurePeriodLockTable(db);
    let rows = [];
    try {
        rows = db.prepare(
            `SELECT l.*, u.username AS locked_by_name, lu.username AS lifted_by_name
             FROM period_locks l
             LEFT JOIN users u ON u.id = l.locked_by
             LEFT JOIN users lu ON lu.id = l.lifted_by
             ORDER BY l.id DESC`
        ).all();
    } catch (e) {
        rows = db.prepare('SELECT * FROM period_locks ORDER BY id DESC').all();
    }
    const mapped = rows.map(_mapLock);
    const active = mapped.filter(r => r.active);
    const history = mapped.filter(r => !r.active);
    if (params && params.active_only) return active;
    return { active, history, total: mapped.length };
}

/** Add an active lock for a BS date range. Admin only at the API/IPC layer. */
function addPeriodLock(db, data = {}) {
    ensurePeriodLockTable(db);
    const from_date = _shortDate(data.from_date || data.from);
    const to_date = _shortDate(data.to_date || data.to);
    const reason = String(data.reason || '').trim();
    if (!from_date || !to_date) throw new Error('From date and To date are required');
    const fromCheck = bsCalendar.validateBSDate(from_date);
    if (!fromCheck.valid) throw new Error('From date: ' + fromCheck.reason);
    const toCheck = bsCalendar.validateBSDate(to_date);
    if (!toCheck.valid) throw new Error('To date: ' + toCheck.reason);
    if (from_date > to_date) throw new Error('From date must be on or before To date');
    if (reason.length < 3) throw new Error('A reason of at least 3 characters is required');

    const overlap = db.prepare(
        `SELECT * FROM period_locks
         WHERE lifted_at IS NULL AND NOT (to_date < ? OR from_date > ?)
         ORDER BY id LIMIT 1`
    ).get(from_date, to_date);
    if (overlap) {
        throw new Error(`This range overlaps an active lock (${overlap.from_date} to ${overlap.to_date}). Lift that lock first.`);
    }

    const result = db.prepare(
        `INSERT INTO period_locks (from_date, to_date, reason, locked_by)
         VALUES (?, ?, ?, ?)`
    ).run(from_date, to_date, reason, data.locked_by || null);
    const row = db.prepare('SELECT * FROM period_locks WHERE id = ?').get(result.lastInsertRowid);
    logAudit(db, 'period_locks', row.id, 'create', null,
        { from_date, to_date, reason }, data.locked_by || null);
    return _mapLock(row);
}

/** Lift (deactivate) a lock. The row and audit trail stay. */
function liftPeriodLock(db, id, data = {}) {
    ensurePeriodLockTable(db);
    const lock = db.prepare('SELECT * FROM period_locks WHERE id = ?').get(id);
    if (!lock) throw new Error('Period lock not found');
    if (lock.lifted_at) throw new Error('This period lock is already lifted');
    const reason = String(data.reason || data.lift_reason || '').trim();
    if (reason.length < 3) throw new Error('A reason of at least 3 characters is required');
    const changedBy = data.lifted_by || data.changed_by || null;
    db.prepare(
        `UPDATE period_locks
         SET lifted_at = datetime('now', 'localtime'), lifted_by = ?, lift_reason = ?
         WHERE id = ?`
    ).run(changedBy, reason, id);
    const row = db.prepare('SELECT * FROM period_locks WHERE id = ?').get(id);
    logAudit(db, 'period_locks', id, 'update', lock, { ...row, lift_reason: reason }, changedBy);
    return _mapLock(row);
}

module.exports = {
    ensurePeriodLockTable,
    findActiveLockForDate,
    assertPeriodOpen,
    getPeriodLockStatus,
    listPeriodLocks,
    addPeriodLock,
    liftPeriodLock
};
