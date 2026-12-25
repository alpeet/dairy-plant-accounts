/**
 * Prarambha Account & Stock Management — Document Attachments
 * ===========================================================
 * Stores supporting files (scanned bills, challans, agreements) next to the
 * database and links each file to one document. Filenames are random and the
 * SHA-256 checksum is stored so tampering can be detected.
 */

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { logAudit } = require('./audit');

const MAX_BYTES = 10 * 1024 * 1024; // 10 MB per file
const ENTITY_TYPES = ['sales_invoice', 'purchase', 'payment', 'credit_note', 'fixed_asset', 'party', 'other'];

function ensureAttachmentTables(db) {
    db.exec(`
        CREATE TABLE IF NOT EXISTS attachments (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            entity_type TEXT NOT NULL DEFAULT 'other',
            entity_id INTEGER DEFAULT NULL,
            file_name TEXT NOT NULL DEFAULT '',
            mime_type TEXT DEFAULT 'application/octet-stream',
            size_bytes INTEGER DEFAULT 0,
            stored_name TEXT NOT NULL DEFAULT '',
            checksum_sha256 TEXT DEFAULT '',
            notes TEXT DEFAULT '',
            uploaded_by INTEGER DEFAULT NULL,
            created_at TEXT DEFAULT (datetime('now', 'localtime'))
        );
        CREATE INDEX IF NOT EXISTS idx_attachments_entity ON attachments(entity_type, entity_id);
    `);
}

function getAttachmentDir(db) {
    const dbFile = (db && db.name) ? String(db.name) : path.join(process.cwd(), 'data', 'dairy-plant.db');
    const dir = path.join(path.dirname(dbFile), 'attachments');
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    return dir;
}

function _safeExt(fileName) {
    const ext = path.extname(String(fileName || '')).toLowerCase();
    return /^\.[a-z0-9]{1,8}$/.test(ext) ? ext : '';
}

function listAttachments(db, { entity_type, entity_id } = {}) {
    ensureAttachmentTables(db);
    let q = 'SELECT * FROM attachments WHERE 1=1';
    const params = [];
    if (entity_type) { q += ' AND entity_type = ?'; params.push(entity_type); }
    if (entity_id != null) { q += ' AND entity_id = ?'; params.push(entity_id); }
    q += ' ORDER BY created_at DESC, id DESC';
    return db.prepare(q).all(...params).map(r => ({ ...r, exists: fs.existsSync(path.join(getAttachmentDir(db), r.stored_name)) }));
}

function getAttachment(db, id) {
    ensureAttachmentTables(db);
    const row = db.prepare('SELECT * FROM attachments WHERE id = ?').get(id);
    if (!row) throw new Error('Attachment not found');
    const filePath = path.join(getAttachmentDir(db), row.stored_name);
    return { ...row, file_path: filePath, exists: fs.existsSync(filePath) };
}

/**
 * Save an attachment. Provide the file as a base64 string (`data_base64`) or
 * a Buffer (`buffer`). Returns the stored metadata row.
 */
function saveAttachment(db, data = {}) {
    ensureAttachmentTables(db);
    const entityType = ENTITY_TYPES.includes(data.entity_type) ? data.entity_type : 'other';
    const fileName = String(data.file_name || '').trim();
    if (!fileName) throw new Error('Attachment file name is required');
    let buffer;
    if (Buffer.isBuffer(data.buffer)) buffer = data.buffer;
    else if (typeof data.data_base64 === 'string' && data.data_base64.length) {
        const raw = data.data_base64.includes(',') ? data.data_base64.split(',').pop() : data.data_base64;
        buffer = Buffer.from(raw, 'base64');
    } else {
        throw new Error('Attachment content is required');
    }
    if (!buffer || !buffer.length) throw new Error('Attachment is empty');
    if (buffer.length > MAX_BYTES) throw new Error('Attachment is larger than the 10 MB limit');

    const dir = getAttachmentDir(db);
    const storedName = `${Date.now()}-${crypto.randomBytes(6).toString('hex')}${_safeExt(fileName)}`;
    fs.writeFileSync(path.join(dir, storedName), buffer);
    const checksum = crypto.createHash('sha256').update(buffer).digest('hex');

    const res = db.prepare(`
        INSERT INTO attachments (entity_type, entity_id, file_name, mime_type, size_bytes, stored_name, checksum_sha256, notes, uploaded_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(entityType, data.entity_id || null, fileName, data.mime_type || 'application/octet-stream',
        buffer.length, storedName, checksum, data.notes || '', data.uploaded_by || null);
    logAudit(db, 'attachments', res.lastInsertRowid, 'create', null,
        { entity_type: entityType, entity_id: data.entity_id || null, file_name: fileName, size_bytes: buffer.length }, data.uploaded_by || null);
    return getAttachment(db, res.lastInsertRowid);
}

/** Read the stored file as base64 and verify its checksum. */
function readAttachment(db, id) {
    const meta = getAttachment(db, id);
    if (!meta.exists) throw new Error('Stored attachment file is missing');
    const buffer = fs.readFileSync(meta.file_path);
    const checksum = crypto.createHash('sha256').update(buffer).digest('hex');
    return {
        ...meta,
        integrity_ok: checksum === meta.checksum_sha256,
        data_base64: buffer.toString('base64')
    };
}

function deleteAttachment(db, id, changedBy = null) {
    const meta = getAttachment(db, id);
    if (meta.exists) {
        try { fs.unlinkSync(meta.file_path); } catch (e) { /* file already gone */ }
    }
    db.prepare('DELETE FROM attachments WHERE id = ?').run(id);
    logAudit(db, 'attachments', id, 'delete', meta, null, changedBy);
    return { deleted: true, id };
}

module.exports = {
    MAX_BYTES,
    ENTITY_TYPES,
    ensureAttachmentTables,
    getAttachmentDir,
    listAttachments,
    getAttachment,
    saveAttachment,
    readAttachment,
    deleteAttachment
};
