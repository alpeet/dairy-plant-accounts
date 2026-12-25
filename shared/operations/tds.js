/**
 * Prarambha Account & Stock Management — Tax Deducted at Source (TDS)
 * ===================================================================
 * Standalone TDS register: records the tax withheld from a payment or bill,
 * links it to the source document and party, and reports the payable by
 * section and by party. It never changes the source document amount.
 */

const bsCalendar = require('../bs-calendar');
const { round2 } = require('./accounting');
const { logAudit } = require('./audit');

const TDS_SECTIONS = [
    { code: 'rent', label: 'Rent (10%)', default_rate: 10 },
    { code: 'service', label: 'Service fee / contract (1.5%)', default_rate: 1.5 },
    { code: 'salary', label: 'Salary (monthly slab)', default_rate: 0 },
    { code: 'interest', label: 'Interest (15%)', default_rate: 15 },
    { code: 'dividend', label: 'Dividend (5%)', default_rate: 5 },
    { code: 'other', label: 'Other', default_rate: 0 }
];

function ensureTdsTables(db) {
    db.exec(`
        CREATE TABLE IF NOT EXISTS tds_entries (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            source_type TEXT DEFAULT '',
            source_id INTEGER DEFAULT NULL,
            party_id INTEGER DEFAULT NULL,
            date TEXT NOT NULL,
            section TEXT NOT NULL DEFAULT 'other',
            base_amount REAL NOT NULL DEFAULT 0.0,
            rate REAL NOT NULL DEFAULT 0.0,
            tds_amount REAL NOT NULL DEFAULT 0.0,
            notes TEXT DEFAULT '',
            created_by INTEGER DEFAULT NULL,
            created_at TEXT DEFAULT (datetime('now', 'localtime')),
            FOREIGN KEY (party_id) REFERENCES parties(id)
        );
        CREATE INDEX IF NOT EXISTS idx_tds_entries_date ON tds_entries(date);
        CREATE INDEX IF NOT EXISTS idx_tds_entries_party ON tds_entries(party_id);
    `);
}

function listTds(db, { from_date, to_date, party_id, section } = {}) {
    ensureTdsTables(db);
    let q = `SELECT t.*, p.name as party_name, p.pan_vat as party_pan
             FROM tds_entries t LEFT JOIN parties p ON t.party_id = p.id WHERE 1=1`;
    const params = [];
    if (from_date) { q += ' AND t.date >= ?'; params.push(from_date); }
    if (to_date) { q += ' AND t.date <= ?'; params.push(to_date); }
    if (party_id) { q += ' AND t.party_id = ?'; params.push(party_id); }
    if (section) { q += ' AND t.section = ?'; params.push(section); }
    q += ' ORDER BY t.date DESC, t.id DESC';
    return db.prepare(q).all(...params);
}

function recordTds(db, data = {}) {
    ensureTdsTables(db);
    const dateCheck = bsCalendar.validateBSDate(data.date);
    if (!dateCheck.valid) throw new Error('TDS date: ' + dateCheck.reason);
    if (!Number.isFinite(Number(data.party_id)) || Number(data.party_id) <= 0) throw new Error('A valid party is required');
    if (!db.prepare('SELECT id FROM parties WHERE id = ?').get(data.party_id)) throw new Error('Party not found');
    const baseAmount = round2(Number(data.base_amount) || 0);
    if (!(baseAmount > 0)) throw new Error('TDS base amount must be greater than 0');
    const rate = Number(data.rate) || 0;
    if (rate < 0 || rate > 100) throw new Error('TDS rate must be between 0 and 100');
    let tdsAmount = data.tds_amount != null && data.tds_amount !== '' ? round2(Number(data.tds_amount)) : round2((baseAmount * rate) / 100);
    if (!(tdsAmount >= 0)) throw new Error('TDS amount must be a non-negative number');
    if (tdsAmount > baseAmount + 0.005) throw new Error('TDS amount cannot exceed the base amount');
    const section = String(data.section || 'other');
    const res = db.prepare(`
        INSERT INTO tds_entries (source_type, source_id, party_id, date, section, base_amount, rate, tds_amount, notes, created_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(data.source_type || '', data.source_id || null, data.party_id, data.date, section,
        baseAmount, rate, tdsAmount, data.notes || '', data.created_by || null);
    logAudit(db, 'tds_entries', res.lastInsertRowid, 'create', null,
        { party_id: data.party_id, date: data.date, section, base_amount: baseAmount, rate, tds_amount: tdsAmount }, data.created_by || null);
    return { id: res.lastInsertRowid, base_amount: baseAmount, rate, tds_amount: tdsAmount };
}

function deleteTds(db, id, changedBy = null) {
    ensureTdsTables(db);
    const row = db.prepare('SELECT * FROM tds_entries WHERE id = ?').get(id);
    if (!row) throw new Error('TDS entry not found');
    db.prepare('DELETE FROM tds_entries WHERE id = ?').run(id);
    logAudit(db, 'tds_entries', id, 'delete', row, null, changedBy);
    return { deleted: true, id };
}

function getTdsReport(db, { from_date = '', to_date = '' } = {}) {
    const rows = listTds(db, { from_date, to_date });
    const bySection = new Map();
    const byParty = new Map();
    let totalBase = 0, totalTds = 0;
    for (const r of rows) {
        totalBase = round2(totalBase + r.base_amount);
        totalTds = round2(totalTds + r.tds_amount);
        if (!bySection.has(r.section)) bySection.set(r.section, { section: r.section, base_amount: 0, tds_amount: 0, count: 0 });
        const s = bySection.get(r.section);
        s.base_amount = round2(s.base_amount + r.base_amount);
        s.tds_amount = round2(s.tds_amount + r.tds_amount);
        s.count++;
        const pkey = r.party_id || 0;
        if (!byParty.has(pkey)) byParty.set(pkey, { party_id: r.party_id, party_name: r.party_name || '(unknown)', party_pan: r.party_pan || '', base_amount: 0, tds_amount: 0, count: 0 });
        const p = byParty.get(pkey);
        p.base_amount = round2(p.base_amount + r.base_amount);
        p.tds_amount = round2(p.tds_amount + r.tds_amount);
        p.count++;
    }
    return {
        generated_at: new Date().toISOString(),
        from_date, to_date,
        entries: rows,
        by_section: [...bySection.values()].sort((a, b) => a.section.localeCompare(b.section)),
        by_party: [...byParty.values()].sort((a, b) => a.party_name.localeCompare(b.party_name)),
        total_base: totalBase,
        total_tds: totalTds
    };
}

module.exports = {
    TDS_SECTIONS,
    ensureTdsTables,
    listTds,
    recordTds,
    deleteTds,
    getTdsReport
};
