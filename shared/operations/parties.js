/**
 * Prarambha Account & Stock Management — Party Operations
 * =======================================
 * Single source of truth for party CRUD and ledger queries.
 * Used by both Electron (main.js) and Web (server.js).
 */

const { logAudit } = require('./audit');
const { normalizeWhatsAppNumber } = require('./whatsapp');

const CONSENT_STATES = ['granted', 'pending', 'revoked'];

/** Keep the stored WhatsApp columns when an older caller omits them. */
function mergeWhatsAppInput(party, oldParty) {
    const pick = (key, fallback) => party[key] !== undefined ? party[key] : (oldParty ? oldParty[key] : fallback);
    return {
        whatsapp_number: pick('whatsapp_number', ''),
        whatsapp_country_code: pick('whatsapp_country_code', '+977'),
        whatsapp_enabled: pick('whatsapp_enabled', 0),
        whatsapp_consent: pick('whatsapp_consent', ''),
        whatsapp_consent_at: pick('whatsapp_consent_at', ''),
        whatsapp_consent_source: pick('whatsapp_consent_source', ''),
        preferred_language: pick('preferred_language', 'en')
    };
}

/**
 * Validate and normalise the WhatsApp block of a party.
 * A number is stored in E.164 form, so every later send uses one canonical
 * value. A registered phone number is NOT assumed to have WhatsApp: enabled
 * and consent are separate, explicit flags.
 */
function whatsappFields(input) {
    const raw = String(input.whatsapp_number == null ? '' : input.whatsapp_number).trim();
    const country = String(input.whatsapp_country_code || '+977').trim() || '+977';
    let number = '';
    if (raw) {
        const normalized = normalizeWhatsAppNumber(raw, country);
        if (!normalized.ok) throw new Error(`WhatsApp number: ${normalized.reason}`);
        number = normalized.e164;
    }
    const consent = CONSENT_STATES.includes(String(input.whatsapp_consent || '').toLowerCase())
        ? String(input.whatsapp_consent).toLowerCase() : '';
    const consentAt = String(input.whatsapp_consent_at || '')
        || (consent === 'granted' ? new Date().toISOString().slice(0, 10) : '');
    return {
        number,
        country,
        enabled: (input.whatsapp_enabled === true || input.whatsapp_enabled === 1 || input.whatsapp_enabled === '1') ? 1 : 0,
        consent,
        consentAt,
        consentSource: String(input.whatsapp_consent_source || (consent ? 'Party master' : '')),
        language: String(input.preferred_language || 'en').toLowerCase() === 'ne' ? 'ne' : 'en'
    };
}

/**
 * List parties with optional search and type filter.
 */
function listParties(db, { search, type } = {}) {
    let query = `SELECT p.*, r.name as route_name
                 FROM parties p
                 LEFT JOIN routes r ON p.route_id = r.id
                 WHERE 1=1`;
    const params = [];
    if (search) {
        query += " AND (p.name LIKE ? OR p.phone LIKE ?)";
        params.push(`%${search}%`, `%${search}%`);
    }
    if (type) {
        query += " AND (p.type = ? OR p.type = 'both')";
        params.push(type);
    }
    query += " ORDER BY p.name";
    return db.prepare(query).all(...params);
}

/**
 * Get a single party by ID.
 */
function getParty(db, id) {
    return db.prepare(
        `SELECT p.*, r.name as route_name
         FROM parties p
         LEFT JOIN routes r ON p.route_id = r.id
         WHERE p.id = ?`
    ).get(id);
}

/**
 * Create or update a party.
 * When creating with a non-zero opening balance, also inserts a ledger entry.
 * Supports extended fields: route_id, partner_type, profit_share_percent.
 */
function saveParty(db, party) {
    const panVat = String(party && party.pan_vat != null ? party.pan_vat : '').trim();
    if (panVat && !/^\d{9}$/.test(panVat)) {
        throw new Error('PAN/VAT must be exactly 9 digits');
    }
    party = { ...party, pan_vat: panVat };
    const trx = db.transaction(() => {
        if (party.id) {
            const oldParty = db.prepare("SELECT * FROM parties WHERE id = ?").get(party.id);
            const wa = whatsappFields(mergeWhatsAppInput(party, oldParty));
            db.prepare(
                `UPDATE parties SET name=?, phone=?, email=?, address=?, pan_vat=?, type=?,
                 opening_balance=?, route_id=?, partner_type=?, profit_share_percent=?,
                 notes=?, whatsapp_number=?, whatsapp_country_code=?, whatsapp_enabled=?,
                 whatsapp_consent=?, whatsapp_consent_at=?, whatsapp_consent_source=?,
                 preferred_language=?, updated_at=datetime('now','localtime') WHERE id=?`
            ).run(
                party.name, party.phone || '', party.email || '', party.address || '',
                party.pan_vat || '', party.type || 'customer',
                party.opening_balance || 0,
                party.route_id || null,
                party.partner_type || '',
                party.profit_share_percent || 0,
                party.notes || '',
                wa.number, wa.country, wa.enabled, wa.consent, wa.consentAt, wa.consentSource, wa.language,
                party.id
            );
            logAudit(db, 'parties', party.id, 'update', oldParty, party, party.created_by);
            return { id: party.id };
        } else {
            const wa = whatsappFields(mergeWhatsAppInput(party, null));
            const result = db.prepare(
                `INSERT INTO parties (name, phone, email, address, pan_vat, type, opening_balance,
                 route_id, partner_type, profit_share_percent, notes,
                 whatsapp_number, whatsapp_country_code, whatsapp_enabled,
                 whatsapp_consent, whatsapp_consent_at, whatsapp_consent_source, preferred_language)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            ).run(
                party.name, party.phone || '', party.email || '', party.address || '',
                party.pan_vat || '', party.type || 'customer',
                party.opening_balance || 0,
                party.route_id || null,
                party.partner_type || '',
                party.profit_share_percent || 0,
                party.notes || '',
                wa.number, wa.country, wa.enabled, wa.consent, wa.consentAt, wa.consentSource, wa.language
            );
            const newId = result.lastInsertRowid;

            // Auto-generate a human-readable party code
            const typePrefixes = {
                'customer': 'CUS',
                'supplier': 'SUP',
                'both': 'PTY',
                'farmer': 'FRM',
                'partner': 'PTR'
            };
            const prefix = typePrefixes[party.type] || 'PTY';
            const partyCode = prefix + '-' + String(newId).padStart(4, '0');
            db.prepare("UPDATE parties SET party_code = ? WHERE id = ?").run(partyCode, newId);

            logAudit(db, 'parties', newId, 'create', null, {...party, party_code: partyCode}, party.created_by);
            const bal = parseFloat(party.opening_balance || 0);
            if (bal !== 0) {
                db.prepare(
                    "INSERT INTO ledger_entries (party_id, date, reference_type, description, debit, credit, balance) VALUES (?, date('now','localtime'), 'opening', 'Opening Balance', ?, 0, ?)"
                ).run(newId, bal > 0 ? bal : 0, bal);
            }
            return { id: newId, party_code: partyCode };
        }
    });
    return trx();
}

/**
 * Delete a party if it has no transactions.
 * Throws if the party has sales or purchases.
 */
function deleteParty(db, id, changedBy = null) {
    const hasSales = db.prepare("SELECT COUNT(*) as count FROM sales WHERE party_id = ?").get(id);
    const hasPurchases = db.prepare("SELECT COUNT(*) as count FROM purchases WHERE party_id = ?").get(id);
    if (hasSales.count > 0 || hasPurchases.count > 0) {
        throw new Error('Cannot delete party with existing transactions. You can deactivate them instead.');
    }
    const oldParty = db.prepare("SELECT * FROM parties WHERE id = ?").get(id);
    db.prepare("DELETE FROM parties WHERE id = ?").run(id);
    logAudit(db, 'parties', id, 'delete', oldParty, null, changedBy);
    return { deleted: true };
}

/**
 * Get ledger entries for a party with optional date range.
 */
function getPartyLedger(db, { party_id, from_date, to_date }) {
    let query = "SELECT * FROM ledger_entries WHERE party_id = ?";
    const params = [party_id];
    if (from_date) { query += " AND date >= ?"; params.push(from_date); }
    if (to_date) { query += " AND date <= ?"; params.push(to_date); }
    query += " ORDER BY date, id";
    const entries = db.prepare(query).all(...params);
    const party = db.prepare("SELECT * FROM parties WHERE id = ?").get(party_id);
    // Item / quantity / unit / rate detail (same helper as the party
    // statement) so the ledger modal shows the real goods, not just text.
    try {
        const { attachEntryItemDetails } = require('./statements');
        attachEntryItemDetails(db, party_id, entries);
    } catch (e) { /* statements module unavailable — plain ledger */ }
    return { entries, party };
}

module.exports = { listParties, getParty, saveParty, deleteParty, getPartyLedger };
