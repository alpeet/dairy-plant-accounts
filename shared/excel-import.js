/**
 * shared/excel-import.js
 * ======================
 * BS-aware Excel import engine shared by:
 *   - main.js          (Electron first-run import + in-app "Update Data from Excel")
 *   - server.js        (web first-run import + /api/excel/import upload)
 *   - import-fresh.js  (CLI: clears transactional data, full re-import)
 *   - import-excel-upsert.js (CLI: non-destructive, adds new / updates existing)
 *
 * Sources a single Dairy_Accounts_Professional.xlsx workbook:
 *   Party_Master   → parties (+ opening-balance ledger entries)
 *   Stock_Master   → products
 *   Sales_Entry    → sales + sales_items (+ sale ledger + stock movements in fresh mode)
 *   Purchase_Entry → purchases + purchase_items (+ purchase ledger + stock movements in fresh mode)
 *   Collection     → payments (customer receipts / payments)
 *   Party_Ledger   → NEVER imported (consolidated reporting sheet; each
 *                    transaction is read from its own worksheet instead)
 *   Party Email    → party emails (if present)
 *
 * Modes:
 *   'fresh'  → clears all transactional data first, then imports everything and
 *              rebuilds the stock movement ledger from opening stock + sales + purchases.
 *   'upsert' → never deletes anything; adds new records and updates existing ones by
 *              invoice/bill number (no duplicates). New parties/products are auto-created.
 *
 * All dates are stored as BS (Bikram Sambat) strings YYYY-MM-DD, matching the app.
 */

const fs = require('fs');
const XLSX = require('xlsx');

const SHEET_DATA_START_ROW = 2;

/**
 * Unit of a transaction line, taken from the PRODUCT MASTER.
 * Each import used to write a constant ('kg' on sales, 'liter' on purchases),
 * so every litre product's history read 'kg' in the party statement even after
 * its unit was set to Litre. These helpers make the stored line agree with the
 * product it belongs to; they never convert a quantity.
 */
function importUnitFor(db, productId, side) {
    try {
        const p = db.prepare(
            'SELECT unit, purchase_unit, sales_unit, stock_unit FROM products WHERE id = ?'
        ).get(productId);
        if (!p) return '';
        if (side === 'sales') return String(p.sales_unit || p.unit || '').trim();
        if (side === 'stock') return String(p.stock_unit || p.unit || '').trim();
        return String(p.purchase_unit || p.unit || '').trim();
    } catch (e) {
        return '';
    }
}

// ════════════════════════════════════════════════════════════════
// BS CALENDAR — one authoritative table (shared/bs-calendar.js)
// ════════════════════════════════════════════════════════════════
// This file used to carry its own 2080-2090 copy and it disagreed with the
// real calendar (2083 Jestha 32, Ashwin 30, Kartik 29, Mangsir 30, Poush 29),
// so imported AD dates landed on the wrong BS day after Jestha and BS 2083-06-31
// (today) could not be represented. Delegating keeps the importer, the web
// server and the picker on the same day counts.
const {
    getBSDaysInMonth, pad2, bsToAD, adToBS, todayBSDate: bsToday
} = require('./bs-calendar');

/**
 * Convert any Excel date value to a BS date string (YYYY-MM-DD).
 *
 * Handles:
 *   - BS serial numbers (>= 60000): the workbook stores BS dates as Excel serials,
 *     e.g. 66915 → 2083-03-15. Format directly (no conversion).
 *   - AD serial numbers (< 60000): e.g. 46202 → 2026-06-29 → BS 2083-03-15.
 *   - Date objects and 'YYYY/MM/DD' text (BS or AD).
 */
function toBSDate(val) {
    if (val === null || val === undefined || val === '') return null;

    if (typeof val === 'number' && !isNaN(val)) {
        const d = new Date((val - 25569) * 86400 * 1000);
        if (isNaN(d.getTime())) return null;
        const y = d.getFullYear();
        const str = `${y}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
        if (val >= 60000) return str;      // BS serial → the string IS the BS date
        return adToBS(str);                // AD serial → convert to BS
    }

    if (val instanceof Date && !isNaN(val.getTime())) {
        const y = val.getFullYear();
        const m = pad2(val.getMonth() + 1);
        const d = pad2(val.getDate());
        // Years >= 2050 are already BS dates (this workbook serializes BS dates
        // as AD-style Dates); younger years are AD dates that need conversion.
        if (y >= 2050) return `${y}-${m}-${d}`;
        return adToBS(`${y}-${m}-${d}`);
    }

    const s = String(val).trim();

    // BS date text like "2083/03/15" — already BS, normalize
    let m = s.match(/^(20[89]\d)[\/-](\d{1,2})[\/-](\d{1,2})$/);
    if (m) return `${m[1]}-${pad2(parseInt(m[2], 10))}-${pad2(parseInt(m[3], 10))}`;

    // AD date text like "2026-06-29"
    m = s.match(/^(\d{4})[\/-](\d{1,2})[\/-](\d{1,2})$/);
    if (m) {
        const year = parseInt(m[1], 10);
        const dateStr = `${m[1]}-${pad2(parseInt(m[2], 10))}-${pad2(parseInt(m[3], 10))}`;
        if (year > 2100) return dateStr;   // likely BS already
        return adToBS(dateStr);
    }

    return null;
}

// ════════════════════════════════════════════════════════════════
// HELPERS
// ════════════════════════════════════════════════════════════════

function toNum(val) {
    if (val === null || val === undefined || val === '') return 0;
    if (typeof val === 'number') return isNaN(val) ? 0 : val;
    const n = parseFloat(String(val).replace(/[^0-9.\-]/g, ''));
    return isNaN(n) ? 0 : n;
}

function toStr(val) {
    if (val === null || val === undefined) return '';
    return String(val).trim();
}

function normalize(str) {
    return String(str).trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * Detect the actual header row index by scanning the first 50 rows for a row
 * with expected column headers. This handles workbooks with preamble rows
 * (title, subtitle, etc.) before the actual data header.
 *
 * @param {Array} sheetData - Raw sheet data from XLSX
 * @param {Array<string>} expectedHeaders - Lowercase column header names to match
 * @returns {number} Index of the header row (default 1 if not found)
 */
function findHeaderRowIndex(sheetData, expectedHeaders) {
    if (!sheetData || sheetData.length < 2) return 1;

    for (let i = 0; i < Math.min(50, sheetData.length); i++) {
        const row = sheetData[i];
        if (!row || row.length === 0) continue;

        // A row whose cells are all blank must never match: ''.includes(h) /
        // h.includes('') is true for every header, so an empty preamble row
        // would otherwise be detected as the header row and shift every column
        // (and turn the real header row into a phantom transaction).
        const rowHeaders = row.slice(0, 10).map(c => normalize(toStr(c))).filter(Boolean);
        if (rowHeaders.length === 0) continue;
        const matches = expectedHeaders.filter(h => rowHeaders.some(rh => rh.includes(h) || h.includes(rh)));

        if (matches.length >= expectedHeaders.length * 0.6) {
            return i;
        }
    }
    return 1;
}

// ══════════════════════════════════════════════════════════════
// ADD / UPDATE / UNCHANGED comparison helpers
// ══════════════════════════════════════════════════════════════

/**
 * Normalise a field value for comparison: numbers to 2dp, BS/AD dates to the
 * BS string, NULL ↔ '' equal, whitespace collapsed, case-insensitive text.
 * Prevents "updates" that only differ by 100 vs 100.00.
 */
function normField(val) {
    if (val === null || val === undefined) return '';
    if (typeof val === 'number') return String(Math.round(val * 100) / 100);
    const s = String(val).trim();
    if (s === '') return '';
    if (/^-?\d+(\.\d+)?$/.test(s)) return String(Math.round(parseFloat(s) * 100) / 100);
    const bs = toBSDate(s);
    if (bs) return bs;
    return s.toLowerCase().replace(/\s+/g, ' ');
}

/** True when the normalized values differ — only then is an UPDATE written. */
function fieldChanged(a, b) {
    return normField(a) !== normField(b);
}

/** Blank dataset result shape used by every importer. */
function newSheetResult() {
    return { added: 0, updated: 0, unchanged: 0, skipped: 0, failed: 0, present: true };
}
function absentSheetResult() {
    return { added: 0, updated: 0, unchanged: 0, skipped: 0, failed: 0, present: false, note: 'Not present in workbook' };
}

function baseName(str) {
    return normalize(str)
        .replace(/\s*\([^)]*\)/g, ' ')
        .replace(/[-–,]\s*\d+$/, '')
        .replace(/\s+\d+$/, '')
        .trim()
        .replace(/\s+/g, ' ');
}

/**
 * Extract sheet data and column indexes for import functions.
 * Handles both old format (raw array) and new format (object with header detection).
 *
 * @param {Array|Object} sheetData - Either raw sheet array or object with data + header detection
 * @param {Array<string>} headerPatterns - Array of lowercase column names to find
 * @returns {Object} { data, SHEET_DATA_START_ROW, columnIndexes }
 */
function extractSheetColumns(sheetData, headerPatterns) {
    // Handle new format (object with header detection)
    if (sheetData && typeof sheetData === 'object' && !Array.isArray(sheetData)) {
        const { data: rawSheetData, SHEET_DATA_START_ROW } = sheetData;
        const headerCells = (rawSheetData[SHEET_DATA_START_ROW - 1] || []).map((c) => toStr(c).trim().toLowerCase());

        const columnIndexes = {};
        for (const [pattern, fallback] of headerPatterns) {
            const idx = headerCells.findIndex(cell => cell.includes(pattern) || pattern.includes(cell));
            columnIndexes[pattern] = idx >= 0 ? idx : fallback;
        }

        return {
            data: rawSheetData,
            SHEET_DATA_START_ROW,
            columnIndexes
        };
    }
    // Handle old format (raw array)
    else {
        const data = sheetData || [];
        const headerCells = (data[1] || []).map((c) => toStr(c).trim().toLowerCase());

        const columnIndexes = {};
        for (const [pattern, fallback] of headerPatterns) {
            const idx = headerCells.findIndex(cell => cell.includes(pattern) || pattern.includes(cell));
            columnIndexes[pattern] = idx >= 0 ? idx : fallback;
        }

        return {
            data,
            SHEET_DATA_START_ROW: 2,
            columnIndexes
        };
    }
}

/**
 * Extract sheet data and SHEET_DATA_START_ROW from either old format (raw array)
 * or new format (object with header detection). Returns standardized format.
 *
 * @param {Array|Object} sheetData - Raw array or {data, headerRowIndex, SHEET_DATA_START_ROW}
 * @returns {Object} {data, SHEET_DATA_START_ROW}
 */
function normalizeSheetFormat(sheetData) {
    if (!sheetData) return { data: [], SHEET_DATA_START_ROW: 2 };

    // New format: already has the structure we need
    if (sheetData.data && typeof sheetData.SHEET_DATA_START_ROW === 'number') {
        return { data: sheetData.data, SHEET_DATA_START_ROW: sheetData.SHEET_DATA_START_ROW };
    }

    // Old format: raw array
    if (Array.isArray(sheetData)) {
        return { data: sheetData, SHEET_DATA_START_ROW: 2 };
    }

    return { data: [], SHEET_DATA_START_ROW: 2 };
}

// ════════════════════════════════════════════════════════════════

function mapPartyType(type) {
    const t = normalize(type);
    if (t === 'customer') return 'customer';
    if (t === 'supplier') return 'supplier';
    if (t === 'both') return 'both';
    if (t === 'farmer') return 'farmer';
    if (t === 'partner') return 'partner';
    return 'customer';
}

function mapPaymentMode(mode) {
    const m = normalize(mode);
    if (m === 'cash') return 'cash';
    if (m === 'credit') return 'credit';
    if (m === 'bank' || m === 'bank transfer' || m === 'bank_transfer' || m === 'online') return 'bank';
    if (m === 'upi' || m === 'qr' || m === 'qr code') return 'upi';
    if (m === 'cheque') return 'bank';
    return 'cash';
}

function mapStatus(status) {
    const s = normalize(status);
    if (s === 'paid' || s === 'payment') return 'paid';
    if (s === 'unpaid') return 'unpaid';
    if (s === 'partial') return 'partial';
    return 'paid';
}

function detectCategory(name) {
    const n = name.toLowerCase();
    if (n.includes('milk')) return 'Milk';
    if (n.includes('ghee')) return 'Ghee';
    if (n.includes('paneer') || n.includes('chena') || n.includes('chhena')) return 'Paneer';
    if (n.includes('curd') || n.includes('dahi') || n.includes('yogurt')) return 'Curd';
    if (n.includes('butter')) return 'Butter';
    if (n.includes('cream') || n.includes('malai')) return 'Cream';
    if (n.includes('khoya') || n.includes('khoa') || n.includes('mawa')) return 'Khoya';
    if (n.includes('lassi') || n.includes('buttermilk') || n.includes('chaas') || n.includes('chhach')) return 'Beverage';
    if (n.includes('ice cream')) return 'Ice Cream';
    return 'Other';
}

// ════════════════════════════════════════════════════════════════
// PARTY / PRODUCT RESOLVERS
// ════════════════════════════════════════════════════════════════

let partyIndex = null;
let productIndex = null;
let autoCreatedParties = 0;
// Names that must never be fuzzy-matched onto a different party (see resolveParty).
const exactOnlyPartyNames = new Set();

function buildPartyIndex(db) {
    const parties = db.prepare('SELECT id, name, type FROM parties').all();
    partyIndex = { exact: {}, base: {}, keys: [] };
    for (const p of parties) {
        const n = normalize(p.name);
        partyIndex.exact[n] = p.id;
        const b = baseName(p.name);
        if (b && !partyIndex.base[b]) partyIndex.base[b] = p.id;
        partyIndex.keys.push(n);
    }
}

function resolveParty(name, db, autoCreate, typeHint) {
    if (!partyIndex) return null;
    const n = normalize(name);
    if (!n) return null;
    if (/^cancel/.test(n) || n.includes('total')) return null;

    if (partyIndex.exact[n]) return partyIndex.exact[n];

    const b = baseName(name);
    if (b && b !== n && partyIndex.base[b]) return partyIndex.base[b];

    // Some names must resolve to their own account and never be fuzzy-matched onto
    // another party ("LOCAL DAMAGE" must not become the counter-sales party "LOCAL").
    if (!exactOnlyPartyNames.has(n)) {
        for (const k of partyIndex.keys) {
            if (k.length >= 4 && (k.includes(n) || n.includes(k))) {
                return partyIndex.exact[k];
            }
        }
    }

    if (autoCreate) {
        const partyType = ['customer', 'supplier', 'both', 'farmer', 'partner'].includes(typeHint) ? typeHint : 'customer';
        let sql = `
            INSERT INTO parties (name, type, phone, address, opening_balance, notes, created_at)
            VALUES (?, '${partyType}', '', '', 0, 'Auto-created from Excel import', ?)
        `;
        try {
            const hasEmail = db.prepare('PRAGMA table_info(parties)').all().some(c => c.name === 'email');
            if (hasEmail) {
                sql = `
                    INSERT INTO parties (name, type, phone, email, address, opening_balance, notes, created_at)
                    VALUES (?, '${partyType}', '', '', '', 0, 'Auto-created from Excel import', ?)
                `;
            }
        } catch (e) { /* fall through to no-email insert */ }
        const result = db.prepare(sql).run(name, new Date().toISOString());
        const id = result.lastInsertRowid;
        partyIndex.exact[n] = id;
        if (b && !partyIndex.base[b]) partyIndex.base[b] = id;
        partyIndex.keys.push(n);
        autoCreatedParties++;
        return id;
    }

    return null;
}

function buildProductIndex(db) {
    const products = db.prepare('SELECT id, name FROM products').all();
    productIndex = {};
    for (const p of products) {
        productIndex[normalize(p.name)] = p.id;
    }
}

// ------------------------------------------------
// MILK CLASSIFICATION (Purchase_Entry -> milk_collections)
// Most Purchase_Entry lines in this workbook are milk bought from
// suppliers; they belong in the Milk Collection module, not generic
// purchases. classifyMilkLine() recognises them from the product name.
// ------------------------------------------------
const MILK_TYPE_BY_PATTERN = [
    [/\bbuffal/i, 'buffalo'],
    [/\bcow\b/i, 'cow'],
];

/**
 * Decide whether a purchase line is raw milk (goes to Milk Collection) and
 * of which type. Returns null for non-milk lines (packaging, Ghee, PANEER,
 * DISSEL...). 'cow' wins over 'mixed' ("Cow Milk" is a real SKU here);
 * /milk/ without cow/buffalo ("Mix Milk", "Milk") is mixed.
 */
function classifyMilkLine(productName) {
    const n = normalize(productName);
    if (!n || !/\bmilks?\b/.test(n)) return null;
    if (/powder/.test(n)) return null; // SMP is not raw milk
    for (const [re, type] of MILK_TYPE_BY_PATTERN) {
        if (re.test(n)) return type;
    }
    return 'mixed';
}

function resolveProduct(name, db, autoCreate) {
    if (!productIndex) return null;
    const n = normalize(name);
    if (!n) return null;
    if (productIndex[n]) return productIndex[n];

    // Never auto-create totals rows or opening-balance pseudo-products
    if (n.includes('total') || n === 'opening') return null;

    // Unambiguous base-name match before creating a duplicate: an Excel line named
    // "SMP" must reuse the existing "SMP (Skimmed Milk Powder)", not create a second
    // item. Only applied when exactly one existing product reduces to the same base.
    const base = baseName(name);
    if (base) {
        const hits = Object.keys(productIndex).filter((k) => k !== n && baseName(k) === base);
        if (hits.length === 1) {
            productIndex[n] = productIndex[hits[0]];
            return productIndex[n];
        }
    }

    if (autoCreate) {
        const result = db.prepare(`
            INSERT INTO products (name, unit, category, notes, created_at)
            VALUES (?, 'kg', 'Other', 'Auto-created from Excel import', ?)
        `).run(name, new Date().toISOString());
        productIndex[n] = result.lastInsertRowid;
        return productIndex[n];
    }

    return null;
}

// ════════════════════════════════════════════════════════════════
// IMPORT: PARTIES
// ════════════════════════════════════════════════════════════════

function importParties(db, sheetData, opts) {
    const log = opts.log;
    log('\n  📋 Importing Parties...');

    // Older databases may lack the email column — adapt the SQL at runtime.
    const hasEmailColumn = db.prepare('PRAGMA table_info(parties)').all().some(c => c.name === 'email');

    const insertParty = hasEmailColumn
        ? db.prepare(`
            INSERT INTO parties (name, type, phone, email, address, opening_balance, notes, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `)
        : db.prepare(`
            INSERT INTO parties (name, type, phone, address, opening_balance, notes, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
        `);
    const updateParty = hasEmailColumn
        ? db.prepare(`
            UPDATE parties SET
                phone = CASE WHEN ? != '' THEN ? ELSE phone END,
                email = CASE WHEN ? != '' THEN ? ELSE email END,
                address = CASE WHEN ? != '' THEN ? ELSE address END,
                type = CASE WHEN ? != 'customer' THEN ? ELSE type END,
                opening_balance = ?,
                updated_at = ?
            WHERE id = ?
        `)
        : db.prepare(`
            UPDATE parties SET
                phone = CASE WHEN ? != '' THEN ? ELSE phone END,
                address = CASE WHEN ? != '' THEN ? ELSE address END,
                type = CASE WHEN ? != 'customer' THEN ? ELSE type END,
                opening_balance = ?,
                updated_at = ?
            WHERE id = ?
        `);
    const findParty = db.prepare('SELECT id FROM parties WHERE name = ?');
    const insertLedger = db.prepare(`
        INSERT INTO ledger_entries (party_id, date, reference_type, reference_id, description, debit, credit, balance, created_at)
        VALUES (?, ?, 'opening', '', 'Opening Balance', ?, ?, ?, ?)
    `);
    const findLedger = db.prepare(`
        SELECT id FROM ledger_entries WHERE party_id = ? AND reference_type = 'opening'
    `);

    // Column resolution is header-driven when the sheet carries the exporter's
    // header row (Party Name/Type/Phone/Email/Address/Opening Balance), falling
    // back to the legacy fixed layout (0=Name, 1=Type, 2=Phone, 3=Address,
    // 4=Opening Balance) for older workbooks without those headers.
    // Use the dynamically detected header row (normalizeSheetFormat also
    // accepts a legacy raw array, so external callers keep working).
    const { data: rawSheetData, SHEET_DATA_START_ROW } = normalizeSheetFormat(sheetData);
    const headerCells = (rawSheetData[SHEET_DATA_START_ROW - 1] || []).map((c) => toStr(c).trim().toLowerCase());

    const findCol = (names, fallback) => {
        for (const n of names) {
            const i = headerCells.indexOf(n);
            if (i >= 0) return i;
        }
        return fallback;
    };
    const nameIdx = findCol(['party name', 'name'], 0);
    const typeIdx = findCol(['type', 'party type'], 1);
    const phoneIdx = findCol(['phone', 'phone number', 'mobile'], 2);
    const emailIdx = findCol(['email', 'email address'], -1);
    const addrIdx = findCol(['address', 'party address'], emailIdx >= 0 ? 4 : 3);
    const balIdx = findCol(['opening balance', 'opening_bal', 'balance'], emailIdx >= 0 ? 5 : 4);

    let inserted = 0, updated = 0, unchanged = 0, openingLedger = 0;
    const now = new Date().toISOString();

    const trx = db.transaction(() => {
        for (let i = SHEET_DATA_START_ROW; i < rawSheetData.length; i++) {
            const row = rawSheetData[i];
            if (!row || !row[nameIdx]) continue;
            const name = toStr(row[nameIdx]);
            if (!name || normalize(name) === 'party name') continue;

            const type = mapPartyType(toStr(row[typeIdx]));
            const phone = toStr(row[phoneIdx]);
            const address = toStr(row[addrIdx]);
            const openingBal = toNum(row[balIdx]);
            const email = emailIdx >= 0 ? toStr(row[emailIdx]) : '';

            try {
                const existing = findParty.get(name);
                if (existing) {
                    // CHANGE DETECTION: compare the editable fields; write only
                    // when something actually differs (no cosmetic "updated").
                    const cur = db.prepare('SELECT * FROM parties WHERE id = ?').get(existing.id);
                    // The UPDATE below only overwrites `type` when the sheet says
                    // something other than the 'customer' default. Comparing type
                    // unconditionally reported "updated" on every run for any
                    // supplier/both party the sheet lists as Customer, while the
                    // write itself changed nothing — a count that never converges.
                    const typeWouldChange = type !== 'customer' && fieldChanged(cur.type, type);
                    const differs = fieldChanged(cur.phone, phone) || fieldChanged(cur.address, address)
                        || typeWouldChange || fieldChanged(cur.opening_balance, openingBal)
                        || (hasEmailColumn && fieldChanged(cur.email, email));
                    if (!differs) { unchanged++; continue; }
                    if (hasEmailColumn) {
                        updateParty.run(phone, phone, email, email, address, address, type, type, openingBal, now, existing.id);
                    } else {
                        updateParty.run(phone, phone, address, address, type, type, openingBal, now, existing.id);
                    }
                    updated++;
                    // Refresh opening-balance ledger entry when balance changed
                    if (opts.mode === 'fresh') {
                        const le = findLedger.get(existing.id);
                        if (openingBal !== 0) {
                            const debit = openingBal > 0 ? openingBal : 0;
                            const credit = openingBal < 0 ? Math.abs(openingBal) : 0;
                            if (le) {
                                db.prepare('UPDATE ledger_entries SET debit = ?, credit = ?, balance = ? WHERE id = ?')
                                    .run(debit, credit, openingBal, le.id);
                            } else {
                                insertLedger.run(existing.id, '2082-01-01', debit, credit, openingBal, now);
                                openingLedger++;
                            }
                        }
                    }
                } else {
                    if (hasEmailColumn) {
                        insertParty.run(name, type, phone, email, address, openingBal, 'Imported from Excel', now);
                    } else {
                        insertParty.run(name, type, phone, address, openingBal, 'Imported from Excel', now);
                    }
                    inserted++;
                    const newPartyId = Number(db.prepare('SELECT last_insert_rowid() AS id').get().id);
                    partyNormIndex[normalize(name)] = newPartyId;
                    if (opts.mode === 'fresh' && openingBal !== 0) {
                        const pid = newPartyId;
                        const debit = openingBal > 0 ? openingBal : 0;
                        const credit = openingBal < 0 ? Math.abs(openingBal) : 0;
                        insertLedger.run(pid, '2082-01-01', debit, credit, openingBal, now);
                        openingLedger++;
                    }
                }
            } catch (e) {
                /* skip row */
            }
        }
    });
    trx();

    // Backfill party codes
    db.prepare(`
        UPDATE parties SET party_code = 'P' || printf('%04d', id)
        WHERE party_code = '' OR party_code IS NULL
    `).run();

    log(`  ✅ Parties: ${inserted} added, ${updated} updated, ${unchanged} unchanged` + (openingLedger ? ` (${openingLedger} opening-balance ledger entries)` : ''));
    return { added: inserted, updated, unchanged };
}

function importPartyEmails(db, sheetData, opts) {
    const log = opts.log;
    let headerIdx = -1, emailCol = -1, nameCol = -1;
    for (let r = 0; r < Math.min(3, sheetData.length); r++) {
        const row = sheetData[r] || [];
        for (let c = 0; c < row.length; c++) {
            const cell = String(row[c]).trim().toLowerCase();
            if (cell.includes('email')) { emailCol = c; break; }
        }
        if (emailCol >= 0) {
            headerIdx = r;
            nameCol = emailCol === 0 ? 1 : 0;
            break;
        }
    }

    if (headerIdx < 0 || emailCol < 0) {
        log('  ⚠️  Party Email sheet: no "Email" header column found, skipped');
        return 0;
    }

    let updateEmail;
    try {
        updateEmail = db.prepare('UPDATE parties SET email = ? WHERE id = ?');
    } catch (e) {
        log('  ⚠️  Party Email sheet: this database has no email column, skipped');
        return 0;
    }
    const findParty = db.prepare('SELECT id FROM parties WHERE name = ?');
    let applied = 0, skipped = 0;

    const trx = db.transaction(() => {
        for (let i = headerIdx + 1; i < sheetData.length; i++) {
            const row = sheetData[i];
            if (!row || !row[nameCol]) continue;
            const name = toStr(row[nameCol]);
            const email = toStr(row[emailCol]);
            if (!name || !email || !email.includes('@')) { skipped++; continue; }

            const existing = findParty.get(name) || findParty.get(baseName(name));
            if (!existing) { skipped++; continue; }
            updateEmail.run(email, existing.id);
            applied++;
        }
    });
    trx();

    log(`  📧 Party Email sheet: ${applied} emails applied${skipped > 0 ? ` (${skipped} skipped)` : ''}`);
    return applied;
}

// ════════════════════════════════════════════════════════════════
// IMPORT: PRODUCTS
// ════════════════════════════════════════════════════════════════

function importProducts(db, sheetData, opts) {
    const log = opts.log;
    log('\n  📋 Importing Products...');

    // Normalize sheet format (handles both old and new formats)
    const { data: rawSheetData, SHEET_DATA_START_ROW } = normalizeSheetFormat(sheetData);

    const insertProduct = db.prepare(`
        INSERT INTO products (name, unit, category, opening_stock, reorder_level, rate, notes, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const updateProduct = db.prepare(`
        UPDATE products SET
            unit = CASE WHEN ? != '' THEN ? ELSE unit END,
            category = CASE WHEN ? != '' THEN ? ELSE category END,
            reorder_level = CASE WHEN ? > 0 THEN ? ELSE reorder_level END,
            rate = CASE WHEN ? > 0 THEN ? ELSE rate END,
            opening_stock = ?,
            updated_at = ?
        WHERE id = ?
    `);
    const findProduct = db.prepare('SELECT id FROM products WHERE name = ?');

    // Detect headers for column mapping
    const headerCells = (rawSheetData[SHEET_DATA_START_ROW - 1] || []).map((c) => toStr(c).trim().toLowerCase());

    const findCol = (names, fallback) => {
        for (const n of names) {
            const i = headerCells.indexOf(n);
            if (i >= 0) return i;
        }
        return fallback;
    };
    const nameIdx = findCol(['product name', 'item name', 'name'], 0);
    const unitIdx = findCol(['unit', 'unit type'], 1);
    const openingIdx = findCol(['opening stock', 'opening', 'stock'], 2);
    const reorderIdx = findCol(['reorder level', 'reorder', 'min stock'], 6);
    const rateIdx = findCol(['rate', 'price', 'unit rate'], 7);

    let inserted = 0, updated = 0, unchanged = 0;
    const now = new Date().toISOString();

    const trx = db.transaction(() => {
        for (let i = SHEET_DATA_START_ROW; i < rawSheetData.length; i++) {
            const row = rawSheetData[i];
            if (!row || !row[nameIdx]) continue;
            const name = toStr(row[nameIdx]);
            if (!name || normalize(name) === 'product name' || normalize(name).includes('total')) continue;

            const unit = toStr(row[unitIdx]) || 'kg';
            const opening = toNum(row[openingIdx]);
            const reorder = toNum(row[reorderIdx]);
            const rate = toNum(row[rateIdx]);
            const category = detectCategory(name);

            try {
                const existing = findProduct.get(name);
                if (existing) {
                    // CHANGE DETECTION: only write when a field really differs.
                    const cur = db.prepare('SELECT * FROM products WHERE id = ?').get(existing.id);
                    const differs = fieldChanged(cur.unit, unit) || fieldChanged(cur.opening_stock, opening)
                        || fieldChanged(cur.reorder_level, reorder) || fieldChanged(cur.rate, rate)
                        || fieldChanged(cur.category, category);
                    if (!differs) { unchanged++; continue; }
                    updateProduct.run(unit, unit, category, category, reorder, reorder, rate, rate, opening, now, existing.id);
                    updated++;
                } else {
                    insertProduct.run(name, unit, category, opening, reorder, rate, 'Imported from Excel', now);
                    inserted++;
                }
            } catch (e) { /* skip */ }
        }
    });
    trx();

    log(`  ✅ Products: ${inserted} added, ${updated} updated, ${unchanged} unchanged`);
    return { added: inserted, updated, unchanged };
}

// ════════════════════════════════════════════════════════════════
// IMPORT: SALES
// ════════════════════════════════════════════════════════════════

function importSales(db, sheetData, opts) {
    const log = opts.log;
    // Fresh and upsert imports both auto-create missing parties (context-aware
    // type via resolveParty's typeHint). Requirement: no transaction is ever
    // dropped because its party row is missing.
    const autoCreate = true;
    log('\n  📋 Importing Sales...');

    // Invoice identity = number + date + party (mirrors the purchase fix).
    const findSale = db.prepare('SELECT id FROM sales WHERE invoice_no = ? AND date = ? AND party_id = ?');
    const deleteSaleItems = db.prepare('DELETE FROM sales_items WHERE sale_id = ?');
    const insertSale = db.prepare(`
        INSERT INTO sales (invoice_no, date, party_id, subtotal, discount, discount_percent,
            tax, grand_total, paid_amount, payment_mode, status, notes, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertSaleItem = db.prepare(`
        INSERT INTO sales_items (sale_id, product_id, product_name, quantity, unit, rate, amount, stock_quantity, stock_unit)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const updateSale = db.prepare(`
        UPDATE sales SET date=?, party_id=?, subtotal=?, discount=?, discount_percent=?,
            grand_total=?, paid_amount=?, payment_mode=?, status=?, notes=?, updated_at=?
        WHERE id=?
    `);
    // Upsert mode keeps the existing per-invoice ledger representation: new invoices
    // get one ledger entry (debit = grand_total). Fresh mode imports Party_Ledger instead.
    const insertLedger = opts.genLedger ? db.prepare(`
        INSERT INTO ledger_entries (party_id, date, reference_type, reference_id, description, debit, credit, balance, created_at)
        VALUES (?, ?, 'sale', ?, ?, ?, 0, ?, ?)
    `) : null;

    // Extract data and handle both old format (array) and new format (object with header detection)
    const { data: rawSheetData, SHEET_DATA_START_ROW } = sheetData.data ? sheetData : { data: sheetData, SHEET_DATA_START_ROW: 2 };

    // Col: 0=Date(BS serial/text), 1=AD Date, 2=InvoiceNo, 3=PartyName, 4=Product, 5=Qty,
    // 6=Rate, 7=Amount, 8=Disc%, 9=NetAmount, 10=PaymentMode, 11=Status, 12=Remarks
    const dateIdx = 0, adDateIdx = 1, invIdx = 2, partyIdx = 3, prodIdx = 4,
          qtyIdx = 5, rateIdx = 6, amtIdx = 7, discPctIdx = 8,
          netIdx = 9, modeIdx = 10, statusIdx = 11, remarkIdx = 12;

    const invoiceGroups = {};
    for (let i = SHEET_DATA_START_ROW; i < rawSheetData.length; i++) {
        const row = rawSheetData[i];
        if (!row || !row[invIdx]) continue;
        const invNo = toStr(row[invIdx]);
        if (!invNo) continue;
        // Invoice identity = number + date + party, not the number alone:
        // Sales_Entry reuses one invoice number for two parties on the same day
        // (BILL-6557: GIRI KIRANA + LOCAL) and reuses numbers across dates.
        // Keying on the number alone credited every line to rows[0]'s party.
        const gKey = invNo + '||' + (toBSDate(row[dateIdx]) || toBSDate(row[adDateIdx]) || '2082-01-01') + '||' + normalize(toStr(row[partyIdx]));
        if (!invoiceGroups[gKey]) invoiceGroups[gKey] = [];
        invoiceGroups[gKey].push(row);
    }

    // Rows WITHOUT an invoice number are the workbook's internal issues: milk written
    // off as "LOCAL DAMAGE" (valued 0) and cream drawn by "FACTORY PRODUCTION"
    // (valued at the rate). Dropping them silently loses 379 L of milk and 128 kg of
    // cream, so each date+party gets a deterministic internal document number.
    let internalSeq = 0;
    const orphanGroups = {};
    for (let i = SHEET_DATA_START_ROW; i < rawSheetData.length; i++) {
        const row = rawSheetData[i];
        if (!row) continue;
        if (toStr(row[invIdx])) continue;
        const party = toStr(row[partyIdx]);
        const product = toStr(row[prodIdx]);
        const qty = toNum(row[qtyIdx]);
        const amount = toNum(row[amtIdx]) || toNum(row[netIdx]);
        if (!party || !product || (!qty && !amount)) continue;  // blank template rows
        const bsDate = toBSDate(row[dateIdx]) || toBSDate(row[adDateIdx]) || '2082-01-01';
        const key = `${bsDate}|${normalize(party)}`;
        exactOnlyPartyNames.add(normalize(party));
        if (!orphanGroups[key]) orphanGroups[key] = { bsDate, party, rows: [] };
        orphanGroups[key].rows.push(row);
    }
    for (const g of Object.values(orphanGroups)) {
        const invNo = `INT-${g.bsDate.replace(/-/g, '')}-${String(++internalSeq).padStart(2, '0')}`;
        // The workbook leaves the remarks cell empty (a numeric 0) on these rows;
        // stamp the internal-issue marker so the register shows where it came from.
        const marker = /damage|wastage/i.test(g.party)
            ? `Internal issue from Excel (no invoice) — ${g.party} / wastage`
            : `Internal issue from Excel (no invoice) — ${g.party}`;
        g.rows[0] = [...g.rows[0]];
        g.rows[0][remarkIdx] = marker;
        invoiceGroups[invNo] = g.rows;
    }

    let inserted = 0, updated = 0, unchanged = 0, skipped = 0;
    const now = new Date().toISOString();

    const trx = db.transaction(() => {
        for (const [groupKey, rows] of Object.entries(invoiceGroups)) {
            const firstRow = rows[0];
            // Orphan (no-invoice) groups were injected under their synthetic
            // INT-… number, so fall back to the key's leading segment.
            const invNo = toStr(firstRow[invIdx]) || groupKey.split('||')[0];

            const bsDate = toBSDate(firstRow[dateIdx]) || toBSDate(firstRow[adDateIdx]) || '2082-01-01';

            const partyName = toStr(firstRow[partyIdx]);
            const partyId = resolveParty(partyName, db, autoCreate, 'both');
            if (!partyId) { skipped++; continue; }

            let subtotal = 0, totalDiscPct = 0;
            for (const row of rows) {
                subtotal += toNum(row[amtIdx]) || (toNum(row[qtyIdx]) * toNum(row[rateIdx]));
                totalDiscPct = Math.max(totalDiscPct, toNum(row[discPctIdx]));
            }

            let grandTotal;
            if (rows.length === 1) {
                grandTotal = toNum(firstRow[netIdx]) || (subtotal * (1 - totalDiscPct / 100));
            } else {
                grandTotal = rows.reduce((sum, r) => sum + toNum(r[netIdx]), 0) || (subtotal * (1 - totalDiscPct / 100));
            }

            const paymentMode = mapPaymentMode(toStr(firstRow[modeIdx]));
            const status = mapStatus(toStr(firstRow[statusIdx]));
            const remarks = toStr(firstRow[remarkIdx]);

            let paidAmount = 0;
            if (status === 'paid') paidAmount = grandTotal;
            else if (status === 'partial') paidAmount = grandTotal * 0.5;

            // Internal-issue documents (rows with no invoice number) get a
            // position-based synthetic number (INT-<date>-<seq>). The sequence
            // shifts whenever the sheet gains or loses an earlier orphan group,
            // so matching on the number inserted a SECOND copy of the same
            // cream/wastage issue on every such import. Match those on their
            // real identity instead: date + party + the internal-issue marker.
            const isInternalIssue = /^INT-/.test(invNo) && /^Internal issue from Excel/.test(remarks);
            // The number itself is NOT an identity here — a reused number can
            // belong to another day's issue — so internal rows are matched on
            // date + party and corrected in place.
            let existing = isInternalIssue ? null : findSale.get(invNo, bsDate, partyId);
            if (isInternalIssue) {
                existing = db.prepare(`SELECT id FROM sales
                    WHERE date = ? AND party_id = ? AND invoice_no LIKE 'INT-%'
                    ORDER BY id LIMIT 1`).get(bsDate, partyId);
            }
            let saleId;
            if (existing) {
                // CHANGE DETECTION: rewrite the invoice only when its values
                // (or item lines) actually differ from the database.
                const cur = db.prepare('SELECT * FROM sales WHERE id = ?').get(existing.id);
                const curItems = db.prepare('SELECT product_name, quantity, rate, amount FROM sales_items WHERE sale_id = ? ORDER BY id').all(existing.id);
                // Same rule as purchases: only lines whose product resolves are
                // stored as items (OPENING / RENT pseudo-products are skipped),
                // so only those may take part in the change comparison.
                const newItems = rows
                    .filter(r => resolveProduct(toStr(r[prodIdx]), db, false) != null)
                    .map(r => ({
                        product_name: toStr(r[prodIdx]), quantity: toNum(r[qtyIdx]),
                        rate: toNum(r[rateIdx]), amount: toNum(r[amtIdx]) || (toNum(r[qtyIdx]) * toNum(r[rateIdx]))
                    }));
                const itemsDiffer = curItems.length !== newItems.length || curItems.some((ci, ix) =>
                    fieldChanged(ci.product_name, newItems[ix].product_name) ||
                    fieldChanged(ci.quantity, newItems[ix].quantity) ||
                    fieldChanged(ci.rate, newItems[ix].rate) ||
                    fieldChanged(ci.amount, newItems[ix].amount));
                const headDiffers = fieldChanged(cur.date, bsDate) || fieldChanged(cur.party_id, partyId) ||
                    fieldChanged(cur.subtotal, subtotal) || fieldChanged(cur.grand_total, grandTotal) ||
                    fieldChanged(cur.paid_amount, paidAmount) || fieldChanged(cur.payment_mode, paymentMode) ||
                    fieldChanged(cur.discount_percent, totalDiscPct) || fieldChanged(cur.notes, remarks) || itemsDiffer;
                if (!headDiffers) { unchanged++; continue; }
                updateSale.run(bsDate, partyId, subtotal, 0, totalDiscPct,
                    grandTotal, paidAmount, paymentMode, status, remarks, now, existing.id);
                saleId = existing.id;
                deleteSaleItems.run(saleId);
                updated++;
            } else {
                const result = insertSale.run(invNo, bsDate, partyId, subtotal, 0, totalDiscPct,
                    grandTotal, paidAmount, paymentMode, status, remarks, now, now);
                saleId = result.lastInsertRowid;
                inserted++;
                if (insertLedger) {
                    insertLedger.run(partyId, bsDate, invNo, `Sale ${invNo}${remarks ? ' - ' + remarks : ''}`.substring(0, 200), grandTotal, grandTotal, now);
                }
            }

            for (const row of rows) {
                const productName = toStr(row[prodIdx]);
                const productId = resolveProduct(productName, db, autoCreate);
                if (!productId) continue; // unknown product (e.g. OPENING rows) → skip item
                const qty = toNum(row[qtyIdx]);
                const rate = toNum(row[rateIdx]);
                const amount = toNum(row[amtIdx]) || (qty * rate);

                insertSaleItem.run(saleId, productId, productName, qty, importUnitFor(db, productId, 'sales'), rate, amount,
                    qty, importUnitFor(db, productId, 'stock'));
            }
        }
    });
    trx();

    log(`  ✅ Sales: ${inserted} inserted, ${updated} updated (${skipped} skipped - no party)`);
    return { added: inserted, updated, unchanged, skipped };
}

// ════════════════════════════════════════════════════════════════
// IMPORT: PURCHASES
// ════════════════════════════════════════════════════════════════

function importPurchases(db, sheetData, opts) {
    const log = opts.log;
    // Fresh and upsert imports both auto-create missing parties (context-aware
    // type via resolveParty's typeHint). Requirement: no transaction is ever
    // dropped because its party row is missing.
    const autoCreate = true;
    log('\n  📋 Importing Purchases...');

    // Document identity is bill + date + SUPPLIER. One bill number is routinely
    // shared by several suppliers on the same date in Purchase_Entry, so the
    // supplier must take part in both the grouping key and the upsert lookup.
    const findPurchase = db.prepare('SELECT id FROM purchases WHERE bill_no = ? AND date = ? AND party_id = ?');
    const deletePurchaseItems = db.prepare('DELETE FROM purchase_items WHERE purchase_id = ?');
    const insertPurchase = db.prepare(`
        INSERT INTO purchases (bill_no, date, party_id, subtotal, discount, tax,
            transport_charges, extra_charges, grand_total, paid_amount, payment_mode, status, notes, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertPurchaseItem = db.prepare(`
        INSERT INTO purchase_items (purchase_id, product_id, product_name, quantity, unit, rate, amount, stock_quantity, stock_unit)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    // Milk lines are recorded as milk collections linked back to their bill
    // (purchase_ref_id) so the Milk Collection module and the purchase money
    // stay two views of the same transactions.
    const milkSeqStart = db.prepare(
        "SELECT COALESCE(MAX(CAST(SUBSTR(collection_no, 8) AS INTEGER)), 0) m FROM milk_collections WHERE collection_no LIKE 'MC-IMP-%'"
    ).get().m;
    const insertMilkCollection = db.prepare(`
        INSERT INTO milk_collections (collection_no, date, party_id, milk_type, quantity_liters,
            fat_percent, snf_percent, rate, amount, shift, status, notes, purchase_ref_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const deleteMilkByRef = db.prepare('DELETE FROM milk_collections WHERE purchase_ref_id = ?');
    const updatePurchase = db.prepare(`
        UPDATE purchases SET date=?, party_id=?, subtotal=?, discount=?, tax=?,
            transport_charges=?, extra_charges=?, grand_total=?, paid_amount=?,
            payment_mode=?, status=?, notes=?, updated_at=?
        WHERE id=?
    `);
    // Upsert mode: new bills get one ledger entry (credit = grand_total).
    const insertLedger = opts.genLedger ? db.prepare(`
        INSERT INTO ledger_entries (party_id, date, reference_type, reference_id, description, debit, credit, balance, created_at)
        VALUES (?, ?, 'purchase', ?, ?, 0, ?, ?, ?)
    `) : null;

    // Extract data and handle both old format (array) and new format (object with header detection)
    const { data: rawSheetData, SHEET_DATA_START_ROW } = sheetData.data ? sheetData : { data: sheetData, SHEET_DATA_START_ROW: 2 };

    // Col: 0=Date, 1=AD Date, 2=BillNo, 3=Supplier, 4=Shift, 5=Product, 6=FAT%,
    // 7=SNF%, 8=Extra/Unit, 9=RateType, 10=FixedRate, 11=Rate/Unit, 12=Qty, 13=Amount,
    // 14=Transport, 15=NetAmount, 16=PaymentMode, 17=Status, 18=Remarks
    const dateIdx = 0, adDateIdx = 1, billIdx = 2, partyIdx = 3, shiftIdx = 4, prodIdx = 5,
          fatIdx = 6, snfIdx = 7, extraIdx = 8, rateTypeIdx = 9,
          fixedRateIdx = 10, rateUnitIdx = 11, qtyIdx = 12, amtIdx = 13,
          transportIdx = 14, netIdx = 15, modeIdx = 16, statusIdx = 17, remarkIdx = 18;

    const billGroups = {};
    for (let i = SHEET_DATA_START_ROW; i < rawSheetData.length; i++) {
        const row = rawSheetData[i];
        if (!row || !row[billIdx]) continue;
        const billNo = toStr(row[billIdx]);
        if (!billNo) continue;
        // Key on bill number + BS date: the same bill number recurs on
        // different dates in Purchase_Entry (e.g. BILL-5129 on 2083/04/01 and
        // 2083/06/01) and must not collapse into one bill — the old bill-only
        // key silently dropped 62 milk lines worth Rs 119,903.
        const rowDate = toBSDate(row[dateIdx]) || toBSDate(row[adDateIdx]) || '2082-01-01';
        // The SUPPLIER is part of the document identity. In this workbook one
        // bill number is routinely reused on the same date across suppliers
        // (BILL-5204 on 2083-06-21 carries Shree Paroha's 160 L Buffalo line
        // AND Mina Lamichhane / Danda Pani Acharya cow lines). Keying on
        // bill+date alone collapsed them into a single document whose party was
        // taken from rows[0] — which is exactly how Shree Paroha's 160 L was
        // booked against Mina Lamichhane (root-cause fix, reqs 5–8 / 19–21).
        const groupKey = billNo + '||' + rowDate + '||' + normalize(toStr(row[partyIdx]));
        if (!billGroups[groupKey]) billGroups[groupKey] = [];
        billGroups[groupKey].push(row);
    }

    let inserted = 0, updated = 0, unchanged = 0, skipped = 0;
    const now = new Date().toISOString();
    let milkSeq = milkSeqStart;

    const trx = db.transaction(() => {
        for (const [groupKey, rows] of Object.entries(billGroups)) {
            const firstRow = rows[0];
            const billNo = toStr(firstRow[billIdx]);

            const bsDate = toBSDate(firstRow[dateIdx]) || toBSDate(firstRow[adDateIdx]) || '2082-01-01';

            const supplierName = toStr(firstRow[partyIdx]);
            const partyId = resolveParty(supplierName, db, autoCreate, 'supplier');
            if (!partyId) { skipped++; continue; }

            let subtotal = 0, totalTransport = 0;
            for (const row of rows) {
                const qty = toNum(row[qtyIdx]);
                const rate = toNum(row[rateUnitIdx]) || toNum(row[fixedRateIdx]) || toNum(row[extraIdx]);
                const amount = toNum(row[amtIdx]) || (qty * rate);
                subtotal += amount;
                totalTransport += toNum(row[transportIdx]);
            }

            let grandTotal = rows.reduce((sum, r) => sum + toNum(r[netIdx]), 0);
            if (!grandTotal) grandTotal = subtotal + totalTransport;

            const paymentMode = mapPaymentMode(toStr(firstRow[modeIdx]));
            const status = mapStatus(toStr(firstRow[statusIdx]));
            const remarks = toStr(firstRow[remarkIdx]);

            let paidAmount = 0;
            if (status === 'paid') paidAmount = grandTotal;
            else if (status === 'partial') paidAmount = grandTotal * 0.5;

            const existing = findPurchase.get(billNo, bsDate, partyId);
            let purchaseId;
            if (existing) {
                // CHANGE DETECTION (mirrors sales): items + head comparison.
                const cur = db.prepare('SELECT * FROM purchases WHERE id = ?').get(existing.id);
                const curItems = db.prepare('SELECT product_name, quantity, rate, amount FROM purchase_items WHERE purchase_id = ? ORDER BY id').all(existing.id);
                // Compare against the lines that are ACTUALLY stored as purchase
                // items: milk lines go to milk_collections and unresolvable
                // products (OPENING, DISSEL…) are skipped below. Comparing the
                // raw sheet rows counted them as missing lines on every run, so
                // any bill with a milk line was rewritten as "updated" forever.
                const newItems = rows
                    .filter(r => !(classifyMilkLine(toStr(r[prodIdx])) && toNum(r[qtyIdx]) !== 0))
                    .filter(r => resolveProduct(toStr(r[prodIdx]), db, false) != null)
                    .map(r => ({
                        product_name: toStr(r[prodIdx]), quantity: toNum(r[qtyIdx]),
                        rate: toNum(r[rateUnitIdx]) || toNum(r[fixedRateIdx]) || toNum(r[extraIdx]),
                        amount: toNum(r[amtIdx]) || (toNum(r[qtyIdx]) * (toNum(r[rateUnitIdx]) || toNum(r[fixedRateIdx]) || toNum(r[extraIdx])))
                    }));
                const itemsDiffer = curItems.length !== newItems.length || curItems.some((ci, ix) =>
                    fieldChanged(ci.product_name, newItems[ix].product_name) ||
                    fieldChanged(ci.quantity, newItems[ix].quantity) ||
                    fieldChanged(ci.rate, newItems[ix].rate) ||
                    fieldChanged(ci.amount, newItems[ix].amount));
                const headDiffers = fieldChanged(cur.date, bsDate) || fieldChanged(cur.party_id, partyId) ||
                    fieldChanged(cur.subtotal, subtotal) || fieldChanged(cur.grand_total, grandTotal) ||
                    fieldChanged(cur.paid_amount, paidAmount) || fieldChanged(cur.payment_mode, paymentMode) ||
                    fieldChanged(cur.transport_charges, totalTransport) || fieldChanged(cur.notes, remarks) || itemsDiffer;
                if (!headDiffers) { unchanged++; continue; }
                updatePurchase.run(bsDate, partyId, subtotal, 0, 0,
                    totalTransport, 0, grandTotal, paidAmount,
                    paymentMode, status, remarks, now, existing.id);
                purchaseId = existing.id;
                deletePurchaseItems.run(purchaseId);
                deleteMilkByRef.run(purchaseId);
                updated++;
            } else {
                const result = insertPurchase.run(billNo, bsDate, partyId, subtotal, 0, 0,
                    totalTransport, 0, grandTotal, paidAmount,
                    paymentMode, status, remarks, now, now);
                purchaseId = result.lastInsertRowid;
                inserted++;
                if (insertLedger) {
                    insertLedger.run(partyId, bsDate, billNo, `Purchase ${billNo}${remarks ? ' - ' + remarks : ''}`.substring(0, 200), grandTotal, -grandTotal, now);
                }
            }

            for (const row of rows) {
                const productName = toStr(row[prodIdx]);
                const qty = toNum(row[qtyIdx]);
                const rate = toNum(row[rateUnitIdx]) || toNum(row[fixedRateIdx]) || toNum(row[extraIdx]);
                const amount = toNum(row[amtIdx]) || (qty * rate);

                // Milk lines belong to the Milk Collection module (supplier, type,
                // date, quantity, rate, amount) — not generic purchases.
                const milkType = classifyMilkLine(productName);
                if (milkType && qty !== 0) {
                    milkSeq += 1;
                    const shift = String(row[shiftIdx] || '').toLowerCase().includes('even') ? 'evening' : 'morning';
                    const milkStatus = mapStatus(toStr(row[statusIdx])) === 'paid' ? 'paid' : 'pending';
                    insertMilkCollection.run(
                        'MC-IMP-' + String(milkSeq).padStart(4, '0'),
                        bsDate, partyId, milkType, qty,
                        toNum(row[fatIdx]), toNum(row[snfIdx]),
                        // Paisa policy: collection amounts are stored at 2 dp
                        // (qty × rate from sheets otherwise carries 4+ decimals).
                        rate, Math.round((Number(amount) || 0) * 100) / 100, shift, milkStatus,
                        ('Milk purchase - bill ' + billNo + (remarks ? ' - ' + remarks : '')).substring(0, 190),
                        purchaseId
                    );
                    continue;
                }

                const productId = resolveProduct(productName, db, autoCreate);
                if (!productId) continue; // unknown product (e.g. OPENING/DISSEL rows) → skip item

                insertPurchaseItem.run(purchaseId, productId, productName, qty, importUnitFor(db, productId, 'purchase'), rate, amount,
                    qty, importUnitFor(db, productId, 'stock'));
            }
        }
    });
    trx();

    log(`  ✅ Purchases: ${inserted} added, ${updated} updated, ${unchanged} unchanged (${skipped} skipped - no party)`);
    return { added: inserted, updated, unchanged, skipped };
}

// ════════════════════════════════════════════════════════════════
// IMPORT: COLLECTIONS (payments)
// ════════════════════════════════════════════════════════════════

function importCollections(db, sheetData, opts) {
    const log = opts.log;
    // Fresh and upsert imports both auto-create missing parties (context-aware
    // type via resolveParty's typeHint). Requirement: no transaction is ever
    // dropped because its party row is missing.
    const autoCreate = true;
    log('\n  📋 Importing Collections...');

    // Identity is a COUNT, not a boolean: the workbook legitimately records two
    // identical collections from the same customer on the same day (KHANAL
    // DAIRY, 2083-06-28, receipts 4915 and 4927 — Rs 1,700 each). Matching on
    // party + date + amount alone silently dropped the second one on every
    // import. `seen` counts the sheet rows processed for a key, `stored` the
    // rows already in the database, so row N is inserted only when the sheet
    // holds more copies than the register does.
    const paymentKey = (partyId, date, type, amount) =>
        `${partyId}|${date}|${type}|${Math.round((Number(amount) || 0) * 100)}`;
    const stored = new Map();
    for (const r of db.prepare("SELECT party_id, date, type, amount FROM payments WHERE type IN ('receipt','payment')").all()) {
        const k = paymentKey(r.party_id, r.date, r.type, r.amount);
        stored.set(k, (stored.get(k) || 0) + 1);
    }
    const seen = new Map();
    const insertPayment = db.prepare(`
        INSERT INTO payments (party_id, date, type, transaction_type, amount, mode, reference_type, reference_id, notes, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    // Upsert mode: new payments get a matching payment_received ledger entry.
    const insertLedger = opts.genLedger ? db.prepare(`
        INSERT INTO ledger_entries (party_id, date, reference_type, reference_id, description, debit, credit, balance, created_at)
        VALUES (?, ?, 'payment_received', ?, 'Payment received', 0, ?, ?, ?)
    `) : null;

    // Col: 0=Date, 1=AD Date, 2=Receipt No, 3=Customer, 4=Against Bill, 5=Type,
    // 6=Opening Due, 7=Collected, 8=Paid, 9=Mode, 10=Closing Due, 11=Transaction Type, 12=Remarks
    // (Col 11 is the transaction_type added by the exporter; legacy books have
    // remarks there — legacy rows import untyped, which stays correct.)
    const dateIdx = 0, adDateIdx = 1, recIdx = 2, custIdx = 3, billIdx = 4, typeIdx = 5,
          collectedIdx = 7, paidIdx = 8, modeIdx = 9, transTypeIdx = 11, remarkIdx = 11;

    // Collection-sheet rows typed "Rent" are INCOME, not a customer receipt.
    // The workbook's own P&L proves the intent: Profit_Loss!C8 is
    //   SUMIFS(Party_Ledger!H:H, Party_Ledger!D:D, "rent", ...)
    // i.e. rent is read from the ledger's credit column as Other Income. Booking
    // it as a `payment_received` instead credited a tenant's account (which is
    // what made a rent receipt show up as outstanding) AND kept it out of the
    // P&L, so the money was wrong in both directions. It now goes to the income
    // register (`other_expenses` with category exactly 'Income'), which is what
    // accounting.js / monthly_report.js read.
    const RENT_TYPES = new Set(['rent', 'rent received', 'rent_received', 'rent income', 'rent_income']);
    const incomeKey = (date, head, amount) => `${date}|${head}|${Math.round((Number(amount) || 0) * 100)}`;
    const storedIncome = new Map();
    for (const r of db.prepare("SELECT date, expense_head, amount FROM other_expenses WHERE category = 'Income'").all()) {
        const k = incomeKey(r.date, r.expense_head, r.amount);
        storedIncome.set(k, (storedIncome.get(k) || 0) + 1);
    }
    const seenIncome = new Map();
    const insertIncome = db.prepare(`
        INSERT INTO other_expenses (date, category, expense_head, description, amount, paid_to, payment_mode, reference_no, remarks, created_at)
        VALUES (?, 'Income', ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    let inserted = 0, unchanged = 0, skipped = 0, skippedPetty = 0, rentIncome = 0;
    const now = new Date().toISOString();

    const trx = db.transaction(() => {
        for (let i = SHEET_DATA_START_ROW; i < sheetData.length; i++) {
            const row = sheetData[i];
            if (!row || !row[custIdx]) continue;
            const customerName = toStr(row[custIdx]);
            const rowType = normalize(toStr(row[typeIdx]));
            if (rowType === '0' || rowType === 'total' || normalize(customerName).includes('total')) continue;

            // D13 (late finding): the Collection sheet's "PETTY CASH" rows are the
            // collection counter's own petty box — day rollups of the PETTY CASH
            // register (imported separately as petty_cash expenses + advances) or
            // cash handed to that box. Both legs are the SAME rupee, so importing
            // them as payments double-counts cash out (Migration 29 voided the
            // legacy rows; this keeps them from coming back on re-import).
            if (rowType.includes('petty') || normalize(customerName) === 'petty cash') {
                skippedPetty++;
                continue;
            }

            // Rent received → income register. No party, no receipt, no ledger
            // credit: a tenant is not a customer with a receivable.
            if (RENT_TYPES.has(rowType)) {
                const rentAmount = toNum(row[collectedIdx]) || toNum(row[paidIdx]);
                if (rentAmount <= 0) continue;
                const rentDate = toBSDate(row[dateIdx]) || toBSDate(row[adDateIdx]) || '2082-01-01';
                const head = 'Rent Received';
                const recNo = toNum(row[recIdx]) > 0 ? String(toNum(row[recIdx])) : '';
                const k = incomeKey(rentDate, head, rentAmount);
                seenIncome.set(k, (seenIncome.get(k) || 0) + 1);
                if ((storedIncome.get(k) || 0) >= seenIncome.get(k)) { unchanged++; continue; }
                const rentNote = toStr(row[remarkIdx]) || 'Rent received';
                insertIncome.run(
                    rentDate, head,
                    `${rentNote}${customerName ? ' — ' + customerName : ''}`,
                    rentAmount, customerName || '',
                    mapPaymentMode(toStr(row[modeIdx])),
                    recNo, toStr(row[billIdx]) || 'Collection sheet (Type = Rent)', now
                );
                storedIncome.set(k, (storedIncome.get(k) || 0) + 1);
                rentIncome++;
                continue;
            }

            const partyId = resolveParty(customerName, db, autoCreate, 'customer');
            if (!partyId) { skipped++; continue; }

            const bsDate = toBSDate(row[dateIdx]) || toBSDate(row[adDateIdx]) || '2082-01-01';

            let payType = 'receipt';
            let amount = toNum(row[collectedIdx]);
            // Col 5 can itself carry "ADVANCE RETURNED" — type it before the
            // generic 'advance' branch so the return is never a plain receipt.
            const typeCellTT = rowType.replace(/[\s-]+/g, '_');
            if (typeCellTT === 'advance_returned') {
                payType = 'receipt';
                amount = toNum(row[collectedIdx]) || toNum(row[paidIdx]);
            } else if (rowType === 'payment' || rowType === 'advance') {
                payType = 'payment';
                amount = toNum(row[paidIdx]);
            }
            if (amount <= 0) {
                const alt = (payType === 'receipt') ? toNum(row[paidIdx]) : toNum(row[collectedIdx]);
                if (alt > 0) amount = alt;
                else continue;
            }

            const receiptNo = toNum(row[recIdx]) > 0 ? String(toNum(row[recIdx])) : '';
            const againstBill = toStr(row[billIdx]);
            const mode = mapPaymentMode(toStr(row[modeIdx]));
            // Preserve the selected transaction type across the round-trip
            // (advance / loan_given / loan_received / loan_repayment / …).
            const rawTransType = toStr(row[transTypeIdx]).trim().toLowerCase().replace(/[\s-]+/g, '_');                    const KNOWN_TT = new Set(['actual_expense', 'advance', 'advance_returned', 'loan_given', 'loan_received',
                        'loan_repayment', 'advance_adjustment', 'settlement', 'other']);
            const transactionType = (typeCellTT === 'advance_returned') ? 'advance_returned'
                : (KNOWN_TT.has(rawTransType) ? rawTransType : null);
            const remarksSource = KNOWN_TT.has(rawTransType) ? toStr(row[remarkIdx + 1]) : toStr(row[remarkIdx]);
            const remarks = `${againstBill ? 'Against: ' + againstBill + ' | ' : ''}${remarksSource}`;

            const pKey = paymentKey(partyId, bsDate, payType, amount);
            seen.set(pKey, (seen.get(pKey) || 0) + 1);
            if ((stored.get(pKey) || 0) >= seen.get(pKey)) { unchanged++; continue; }

            insertPayment.run(partyId, bsDate, payType, transactionType, amount, mode,
                receiptNo || againstBill, receiptNo || againstBill, remarks, now);
            stored.set(pKey, (stored.get(pKey) || 0) + 1);
            inserted++;
            if (insertLedger) {
                insertLedger.run(partyId, bsDate,
                    receiptNo || againstBill || String(inserted), amount, -amount, now);
            }
        }
    });
    trx();

    log(`  ✅ Collections: ${inserted} added, ${unchanged} unchanged${skipped ? `, ${skipped} no party` : ''}${skippedPetty ? `, ${skippedPetty} petty-cash mirror rows skipped (D13)` : ''}${rentIncome ? `, ${rentIncome} rent rows booked as other income` : ''}`);
    return { added: inserted, unchanged, skipped, skipped_petty: skippedPetty, rent_income: rentIncome };
}

// ════════════════════════════════════════════════════════════════
// IMPORT: MILK COLLECTIONS (raw-milk reception sheet)
// ════════════════════════════════════════════════════════════════
// Business key = collection_no when present, else (date, shift, farmer,
// milk_type). ADD / UPDATE / UNCHANGED per row; updates re-run the same
// saveMilkCollection path the bulk screen uses (ledger, stock, milk lots).

function importMilkCollectionsSheet(db, data, { log }) {
    const _r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
    const hr = findHeaderRow(data, ['date', 'farmer', 'collection no', 'collection_no']);
    if (hr < 0) return { ...newSheetResult(), note: 'No header row found' };
    const dateI = colIndex(data, hr, ['date (bs)', 'date']);
    const noI = colIndex(data, hr, ['collection no', 'collection_no', 'collection no.']);
    const farmerI = colIndex(data, hr, ['farmer']);
    const typeI = colIndex(data, hr, ['milk type', 'type']);
    const shiftI = colIndex(data, hr, ['shift']);
    const qtyI = colIndex(data, hr, ['quantity (l)', 'quantity', 'qty']);
    const fatI = colIndex(data, hr, ['fat %', 'fat', 'fat_percent']);
    const snfI = colIndex(data, hr, ['snf %', 'snf', 'snf_percent']);
    const rateI = colIndex(data, hr, ['rate']);
    const amtI = colIndex(data, hr, ['amount']);
    const notesI = colIndex(data, hr, ['notes', 'remarks']);

    const farmerByName = new Map();
    for (const p of db.prepare("SELECT id, name FROM parties WHERE type = 'farmer'").all()) {
        farmerByName.set(normalize(p.name), p.id);
    }
    const res = newSheetResult();
    const seen = new Set();

    const { saveMilkCollection, getOrCreateRawMilkProduct } = require('./operations/milk');

    for (let i = hr + 1; i < data.length; i++) {
        const row = data[i];
        const farmerName = toStr(row && row[farmerI]).trim();
        const qty = toNum(row && row[qtyI]);
        if (!farmerName || !(qty > 0)) continue;
        const rowKey = [toStr(row[dateI]), toStr(row[shiftI]), normalize(farmerName), toStr(row[typeI])].join('|');
        if (seen.has(rowKey)) { res.skipped++; continue; }
        seen.add(rowKey);
        try {
            const bsDate = toBSDate(row[dateI]);
            if (!bsDate) { res.failed++; continue; }
            const milkType = (toStr(row[typeI]).trim() || 'cow').toLowerCase();
            let partyId = farmerByName.get(normalize(farmerName));
            if (!partyId) {
                // Auto-create the farmer (mirrors importCollections behaviour).
                const info = db.prepare("INSERT INTO parties (name, type) VALUES (?, 'farmer')").run(farmerName);
                partyId = Number(info.lastInsertRowid);
                farmerByName.set(normalize(farmerName), partyId);
            }
            const rate = toNum(row[rateI]);
            const amount = toNum(row[amtI]);
            const existingNo = toStr(row[noI]).trim();
            let existing = null;
            if (existingNo) {
                existing = db.prepare('SELECT * FROM milk_collections WHERE collection_no = ?').get(existingNo);
            }
            if (!existing) {
                existing = db.prepare(`
                    SELECT * FROM milk_collections
                    WHERE date = ? AND IFNULL(shift,'') = IFNULL(?, '') AND party_id = ?
                      AND LOWER(IFNULL(milk_type,'')) = LOWER(?)
                    ORDER BY id LIMIT 1
                `).get(bsDate, toStr(row[shiftI]).trim() || 'morning', partyId, milkType);
            }
            const cand = {
                date: bsDate,
                party_id: partyId,
                milk_type: milkType,
                shift: toStr(row[shiftI]).trim() || 'morning',
                quantity_liters: qty,
                fat_percent: toNum(row[fatI]),
                snf_percent: toNum(row[snfI]),
                rate: rate > 0 ? rate : (qty > 0 && amount > 0 ? _r2(amount / qty) : 0),
                amount: _r2(amount > 0 ? amount : (rate > 0 ? rate * qty : 0)),
                notes: toStr(row[notesI]).trim()
            };
            if (existing) {
                const same = existing.date === cand.date && existing.party_id === cand.party_id
                    && String(existing.milk_type || '').toLowerCase() === cand.milk_type
                    && (existing.shift || 'morning') === cand.shift
                    && Math.abs((Number(existing.quantity_liters) || 0) - qty) < 0.01
                    && Math.abs((Number(existing.fat_percent) || 0) - cand.fat_percent) < 0.01
                    && Math.abs((Number(existing.snf_percent) || 0) - cand.snf_percent) < 0.01
                    && Math.abs((Number(existing.rate) || 0) - cand.rate) < 0.01;
                if (same) { res.unchanged++; continue; }
            }
            getOrCreateRawMilkProduct(db, milkType);
            saveMilkCollection(db, {
                id: existing ? existing.id : undefined,
                collection_no: existing ? existing.collection_no : (existingNo || undefined),
                status: existing ? existing.status : 'pending',
                ...cand
            }, null);
            if (existing) res.updated++;
            else res.added++;
        } catch (e) {
            res.failed++;
        }
    }
    log(`  ✅ Milk Collections: ${res.added} added, ${res.updated} updated, ${res.unchanged} unchanged${res.failed ? `, ${res.failed} failed` : ''}${res.skipped ? `, ${res.skipped} duplicate rows` : ''}`);
    return res;
}

// ════════════════════════════════════════════════════════════════
// IMPORT: PARTY LEDGER
// ════════════════════════════════════════════════════════════════

function importPartyLedger(db, sheetData, opts) {
    const log = opts.log;
    // Fresh and upsert imports both auto-create missing parties (context-aware
    // type via resolveParty's typeHint). Requirement: no transaction is ever
    // dropped because its party row is missing.
    const autoCreate = true;
    // Fresh mode imports EVERY row (the sheet is line-level — multiple rows per
    // invoice). Dedup is only needed in upsert mode to avoid re-inserting rows
    // that were already imported on a previous run.
    const dedup = opts.mode === 'upsert';
    log('\n  📋 Importing Party Ledger...');

    const checkExisting = db.prepare(`
        SELECT id FROM ledger_entries WHERE party_id = ? AND date = ? AND reference_type = ? AND reference_id = ?
    `);
    const insertLedger = db.prepare(`
        INSERT INTO ledger_entries (party_id, date, reference_type, reference_id, description, debit, credit, balance, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    // Col: 0=Date, 1=AD Date, 2=PartyName, 3=TxnType, 4=Reference, 5=Description,
    // 6=Debit, 7=Credit, 8=Balance, 9=Remarks
    const dateIdx = 0, adDateIdx = 1, partyIdx = 2, txnIdx = 3, refIdx = 4, descIdx = 5,
          debitIdx = 6, creditIdx = 7, balIdx = 8;

    let inserted = 0, unchanged = 0, skipped = 0, skippedDup = 0;
    const now = new Date().toISOString();

    const trx = db.transaction(() => {
        for (let i = SHEET_DATA_START_ROW; i < sheetData.length; i++) {
            const row = sheetData[i];
            if (!row || !row[partyIdx]) continue;

            const partyName = toStr(row[partyIdx]);
            const partyId = resolveParty(partyName, db, autoCreate, 'customer');
            if (!partyId) { skipped++; continue; }

            const bsDate = toBSDate(row[dateIdx]) || toBSDate(row[adDateIdx]) || '2082-01-01';
            const txnType = toStr(row[txnIdx]).toLowerCase();
            // Skip totals / void (cancelled) rows that carry no amounts
            if (txnType === '0' || txnType === 'total') continue;
            const ref = toStr(row[refIdx]);
            const desc = toStr(row[descIdx]);
            const debit = toNum(row[debitIdx]);
            const credit = toNum(row[creditIdx]);
            const balance = toNum(row[balIdx]);

            let refType = 'adjustment';
            if (txnType.includes('sale')) refType = 'sale';
            else if (txnType.includes('purchase')) refType = 'purchase';
            else if (txnType.includes('collection') || txnType.includes('receipt') || txnType.includes('payment')
                     || txnType.includes('advance') || txnType.includes('petty') || txnType.includes('bank')) refType = 'payment_received';
            else if (txnType.includes('opening')) refType = 'opening';

            if (dedup) {
                const existing = checkExisting.get(partyId, bsDate, refType, ref);
                if (existing) { unchanged++; continue; }
            }

            insertLedger.run(partyId, bsDate, refType, ref || null, desc || 'Ledger entry',
                debit, credit, balance, now);
            inserted++;
        }
    });
    trx();

    log(`  ✅ Ledger: ${inserted} added, ${unchanged} unchanged${skipped ? `, ${skipped} no party` : ''}`);
    return { added: inserted, unchanged, skipped };
}

// ════════════════════════════════════════════════════════════════
// STOCK LEDGER REBUILD (fresh mode only)
// ════════════════════════════════════════════════════════════════

/**
 * Rebuild the stock movement ledger from opening stock + purchases + sales,
 * with correct running balances, sorted by BS date.
 */
// ------------------------------------------------
// MILK -> COLLECTIONS BACKFILL (used by the live-DB migration; the fresh
// import path creates collections directly in importPurchases instead).
// Turns milk lines inside purchase_items into milk_collections rows linked
// to their bill via purchase_ref_id, and removes those lines from
// purchase_items. Money never changes: the purchase header/ledger keep the
// bill totals, so supplier liability stays exactly what was posted before.
// ------------------------------------------------
function resolveMilkProduct(db, milkType) {
    const target = milkType === 'cow' ? 'cow milk'
        : milkType === 'buffalo' ? 'buffalo milk' : 'mix milk';
    const all = db.prepare('SELECT id, name FROM products').all();
    const nm = (p) => normalize(p.name);
    let hit = all.find(p => nm(p) === target);
    if (!hit && (milkType === 'cow' || milkType === 'buffalo')) {
        // A book may name the raw-milk product "Raw Milk (Cow)" rather than
        // "Cow Milk". Match the typed milk before the generic fallback below —
        // otherwise cow milk lands on whichever product merely contains
        // "milk" (often the finished good), and the raw-milk product ends up
        // negative however much was collected.
        hit = all.find(p => /\bmilk\b/.test(nm(p)) && !/powder/.test(nm(p)) && nm(p).includes(milkType));
    }
    if (!hit && milkType !== 'mixed') {
        // fall back to Mix Milk for typed milk if the typed product is missing
        hit = all.find(p => normalize(p.name) === 'mix milk');
    }
    if (!hit) hit = all.find(p => /\bmilk\b/.test(normalize(p.name)) && !/powder/.test(normalize(p.name)));
    return hit ? { id: hit.id, name: hit.name } : null;
}

function backfillMilkCollectionsFromPurchases(db, log) {
    const milkLines = db.prepare(`
        SELECT pi.id, pi.purchase_id, pi.product_name, pi.quantity, pi.rate, pi.amount,
               p.date, p.party_id, p.bill_no, p.status
        FROM purchase_items pi JOIN purchases p ON p.id = pi.purchase_id
    `).all();
    const rows = [];
    for (const it of milkLines) {
        const milkType = classifyMilkLine(it.product_name);
        if (milkType && toNum(it.quantity) !== 0) rows.push({ ...it, milkType });
    }
    if (rows.length === 0) { log('  🥛 Milk collections: no unclassified milk lines found'); return { created: 0 }; }

    const delItem = db.prepare('DELETE FROM purchase_items WHERE id = ?');
    const seqStart = db.prepare(
        "SELECT COALESCE(MAX(CAST(SUBSTR(collection_no, 8) AS INTEGER)), 0) m FROM milk_collections WHERE collection_no LIKE 'MC-IMP-%'"
    ).get().m;
    const insert = db.prepare(`
        INSERT INTO milk_collections (collection_no, date, party_id, milk_type, quantity_liters,
            fat_percent, snf_percent, rate, amount, shift, status, notes, purchase_ref_id)
        VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?, 'morning', ?, ?, ?)
    `);

    let seq = seqStart, created = 0;
    const trx = db.transaction(() => {
        for (const r of rows) {
            seq += 1;
            insert.run(
                'MC-IMP-' + String(seq).padStart(4, '0'),
                r.date, r.party_id, r.milkType, toNum(r.quantity),
                toNum(r.rate), Math.round((Number(r.amount) || 0) * 100) / 100,
                r.status === 'paid' ? 'paid' : 'pending',
                ('Milk purchase - bill ' + r.bill_no).substring(0, 190),
                r.purchase_id
            );
            delItem.run(r.id);
            created++;
        }
    });
    trx();
    log(`  🥛 Milk collections: ${created} milk purchase lines moved from Purchases to Milk Collection`);
    return { created };
}

// ------------------------------------------------
// PRODUCTION DERIVATION
// The workbook records no production rows, yet its own Stock_Master shows
// finished goods (Ghee, NAUNI, PANEER) sold beyond recorded stock-in, and
// Cow/Buffalo milk converted into Mix Milk. Deriving those batches is what
// stops the mixing/processing from looking like negative stock. Every batch
// is flagged PRD-DRV and documented; nothing outside the recorded figures is
// invented — mixing uses the exact collected quantities, and finished-goods
// batches cover exactly the recorded shortfall (sales beyond stock-in).
// ------------------------------------------------
function deriveProductionBatches(db, log) {
    // Idempotent: previous derivation batches (and their lines) are replaced.
    db.prepare(`DELETE FROM production_outputs WHERE batch_id IN (SELECT id FROM production_batches WHERE batch_no LIKE 'PRD-DRV-%')`).run();
    db.prepare(`DELETE FROM production_inputs WHERE batch_id IN (SELECT id FROM production_batches WHERE batch_no LIKE 'PRD-DRV-%')`).run();
    db.prepare(`DELETE FROM production_batches WHERE batch_no LIKE 'PRD-DRV-%'`).run();

    const findProduct = (target) => {
        const all = db.prepare('SELECT id, name FROM products').all();
        const hit = all.find(p => normalize(p.name) === normalize(target));
        return hit || null;
    };

    const insertBatch = db.prepare(`
        INSERT INTO production_batches (batch_no, date, shift, process_type, input_quantity, output_quantity,
            standard_yield_percent, actual_yield_percent, wastage_quantity, wastage_reason, operator_name, remarks)
        VALUES (?, ?, ?, ?, ?, ?, 0, ?, 0, '', 'migration', ?)
    `);
    const insertInput = db.prepare(`
        INSERT INTO production_inputs (batch_id, product_id, product_name, quantity, unit, rate, amount)
        VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    const insertOutput = db.prepare(`
        INSERT INTO production_outputs (batch_id, product_id, product_name, quantity, unit, rate, amount)
        VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    const lastId = () => db.prepare('SELECT last_insert_rowid() AS id').get().id;

    let mixBatches = 0, gapBatches = 0;
    const trx = db.transaction(() => {
        // ── 1. Mixing: Cow + Buffalo collected on a day become Mix Milk ──
        const byDate = db.prepare(`
            SELECT date, milk_type, SUM(quantity_liters) qty
            FROM milk_collections WHERE quantity_liters > 0
            GROUP BY date, milk_type ORDER BY date
        `).all();
        const mixProduct = findProduct('Mix Milk');
        const cowProduct = findProduct('Cow Milk');
        const bufProduct = findProduct('Buffalo Milk');
        const dayTotals = {};
        for (const r of byDate) {
            if (!dayTotals[r.date]) dayTotals[r.date] = { cow: 0, buffalo: 0 };
            if (r.milk_type === 'cow' && cowProduct) dayTotals[r.date].cow += r.qty;
            else if (r.milk_type === 'buffalo' && bufProduct) dayTotals[r.date].buffalo += r.qty;
            // mixed-type collections already ARE Mix Milk — they flow straight
            // into Mix Milk stock and need no conversion.
        }
        for (const [date, t] of Object.entries(dayTotals)) {
            const inQty = t.cow + t.buffalo;
            if (inQty <= 0 || !mixProduct) continue;
            insertBatch.run(
                'PRD-DRV-MIX-' + date, date, 'morning', 'mixing',
                inQty, inQty, 100,
                'Derived from Excel: cow + buffalo milk collected this day combined into Mix Milk for processing'
            );
            const bid = lastId();
            for (const [prod, qty] of [[cowProduct, t.cow], [bufProduct, t.buffalo]]) {
                if (qty > 0) insertInput.run(bid, prod.id, prod.name, qty, 'liter', 0, 0);
            }
            insertOutput.run(bid, mixProduct.id, mixProduct.name, inQty, 'liter', 0, 0);
            mixBatches++;
        }

        // ── 2. Finished-goods / residual shortfall is derived AFTER the stock
        // ledger rebuild — see deriveShortfallBatches(). It needs the replayed
        // movements, which only exist once rebuildStockLedger has run.
    });
    trx();
    log(`  🏭 Production: ${mixBatches} mixing batch(es) derived (cow+buffalo → Mix Milk)`);
    return { mixBatches, gapBatches };
}

// ------------------------------------------------
// SHORTFALL BATCHES (run AFTER rebuildStockLedger)
// Any product whose replayed balance still goes negative gets a derived
// production batch dated at the first shortfall, covering EXACTLY that
// shortfall — never inventing quantities beyond what the books already sold.
// The remark documents the gap (the workbook's own Stock_Statement shows the
// same negatives) so nothing is silently absorbed.
// ------------------------------------------------
/**
 * Remove every previously derived shortfall batch. Must run BEFORE the
 * exploratory rebuild when measuring a deficit: the old derived outputs are
 * still in the ledger, and measuring with them present reports no shortfall —
 * then deleting them leaves the real deficit uncovered.
 */
function clearShortfallBatches(db) {
    db.prepare(`DELETE FROM production_outputs WHERE batch_id IN (SELECT id FROM production_batches WHERE batch_no LIKE 'PRD-DRV-FG-%')`).run();
    db.prepare(`DELETE FROM production_inputs WHERE batch_id IN (SELECT id FROM production_batches WHERE batch_no LIKE 'PRD-DRV-FG-%')`).run();
    const info = db.prepare(`DELETE FROM production_batches WHERE batch_no LIKE 'PRD-DRV-FG-%'`).run();
    return info.changes;
}

function deriveShortfallBatches(db, log) {
    // Idempotent on its own too (the caller has normally cleared already).
    clearShortfallBatches(db);

    const insertBatch = db.prepare(`
        INSERT INTO production_batches (batch_no, date, shift, process_type, input_quantity, output_quantity,
            standard_yield_percent, actual_yield_percent, wastage_quantity, wastage_reason, operator_name, remarks)
        VALUES (?, ?, 'morning', 'production', 0, ?, 0, 0, 0, '', 'migration', ?)
    `);
    const insertOutput = db.prepare(`
        INSERT INTO production_outputs (batch_id, product_id, product_name, quantity, unit, rate, amount)
        VALUES (?, ?, ?, ?, 'kg', 0, 0)
    `);
    const lastId = () => db.prepare('SELECT last_insert_rowid() AS id').get().id;

    const products = db.prepare(`
        SELECT DISTINCT sm.product_id, p.name, COALESCE(p.opening_stock, 0) opening
        FROM stock_movements sm JOIN products p ON p.id = sm.product_id
    `).all();

    let created = 0;
    const trx = db.transaction(() => {
        for (const prod of products) {
            const moves = db.prepare(`
                SELECT date, SUM(inward_qty) inw, SUM(outward_qty) outw
                FROM stock_movements WHERE product_id = ?
                GROUP BY date ORDER BY date
            `).all(prod.product_id);
            // Replay fully to find the deepest cumulative deficit and the first
            // dip. One derived batch per product covers the whole gap — smaller
            // batches would still leave the later dips negative.
            let bal = prod.opening || 0;
            let minBal = 0, firstDipDate = null;
            for (const m of moves) {
                bal += (m.inw || 0) - (m.outw || 0);
                if (bal < minBal) minBal = bal;
                if (bal < -0.001 && !firstDipDate) firstDipDate = m.date;
            }
            if (minBal < -0.001 && firstDipDate) {
                const shortfall = -minBal;
                insertBatch.run(
                    'PRD-DRV-FG-' + prod.product_id, firstDipDate, shortfall,
                    ('Derived from Excel: recorded sales exceed recorded stock-in; deepest cumulative gap is ' + shortfall +
                     ' units. The workbook records no production rows for this product — this batch covers exactly that documented shortfall (Excel Stock_Statement shows the same negative)')
                );
                const bid = lastId();
                insertOutput.run(bid, prod.product_id, prod.name, shortfall);
                created++;
            }
        }
    });
    trx();
    if (created) log(`  🏭 Shortfall: ${created} documented shortfall batch(es) derived to cover sales beyond recorded stock-in`);
    return { created };
}

function rebuildStockLedger(db, log, opts = {}) {
    log('\n  📦 Rebuilding stock ledger (opening + purchases + milk + production + sales)...');

    const products = db.prepare('SELECT id, name, opening_stock FROM products').all();
    const movements = [];

    // Upsert (“Add / Update”) must never delete movements that no document
    // explains: stock adjustments and returns entered in the app are not derived
    // from any imported sheet, so they are carried across the rebuild unchanged.
    // (A fresh import legitimately replaces everything; upsert does not.)
    if (opts.preserveManual) {
        const manual = db.prepare(`
            SELECT product_id, date, type, inward_qty, outward_qty, rate, notes, reference_type, reference_id
            FROM stock_movements
            WHERE type NOT IN ('opening', 'purchase', 'sale', 'milk_collection', 'production_input', 'production_output')
        `).all();
        for (const m of manual) {
            movements.push({
                product_id: m.product_id,
                date: m.date,
                type: m.type,
                inward: toNum(m.inward_qty),
                outward: toNum(m.outward_qty),
                rate: toNum(m.rate),
                notes: m.notes || '',
                ref_type: m.reference_type,
                ref_id: m.reference_id
            });
        }
        if (manual.length) log(`  \u21ba Preserving ${manual.length} manual movement(s) (adjustments/returns) across the rebuild`);
    }

    for (const p of products) {
        if (toNum(p.opening_stock) > 0) {
            movements.push({
                product_id: p.id,
                date: '2082-01-01',
                type: 'opening',
                inward: toNum(p.opening_stock),
                outward: 0,
                rate: 0,
                notes: 'Opening Stock from Excel',
                ref_type: null,
                ref_id: null
            });
        }
    }

    const purchases = db.prepare(`
        SELECT pi.product_id, p.date, pi.quantity, pi.rate, p.bill_no, p.id AS purchase_id
        FROM purchase_items pi JOIN purchases p ON p.id = pi.purchase_id
    `).all();
    // A negative quantity is a return entered on the entry sheet (the customer records
    // a sales return as a negative sale, a purchase return as a negative purchase).
    // Skipping those lines silently breaks stock, so the sign decides the direction:
    // it must never be dropped.
    for (const it of purchases) {
        const qty = toNum(it.quantity);
        if (qty === 0) continue;
        movements.push({
            product_id: it.product_id,
            date: it.date,
            type: 'purchase',
            inward: qty > 0 ? qty : 0,
            outward: qty < 0 ? -qty : 0,
            rate: toNum(it.rate),
            notes: (qty < 0 ? 'Purchase return ' : 'Purchase ') + it.bill_no,
            ref_type: 'purchase',
            ref_id: it.purchase_id
        });
    }

    // Milk collections are raw-milk stock-in (the milk module's own movement type)
    const milkCols = db.prepare(`
        SELECT mc.id, mc.date, mc.quantity_liters, mc.milk_type, mc.rate
        FROM milk_collections mc WHERE mc.quantity_liters > 0
    `).all();
    for (const mc of milkCols) {
        const prod = resolveMilkProduct(db, mc.milk_type);
        if (!prod) continue;
        movements.push({
            product_id: prod.id,
            date: mc.date,
            type: 'milk_collection',
            inward: toNum(mc.quantity_liters),
            outward: 0,
            rate: toNum(mc.rate),
            notes: 'Milk collection ' + (mc.id || ''),
            ref_type: 'milk_collection',
            ref_id: mc.id
        });
    }

    // Production: inputs consume stock, outputs create finished-goods stock
    const prodInputs = db.prepare(`
        SELECT pi.batch_id, pi.product_id, pi.quantity, b.date, b.batch_no
        FROM production_inputs pi JOIN production_batches b ON b.id = pi.batch_id
    `).all();
    for (const it of prodInputs) {
        const qty = toNum(it.quantity);
        if (qty === 0) continue;
        movements.push({
            product_id: it.product_id,
            date: it.date,
            type: 'production_input',
            inward: 0,
            outward: qty,
            rate: 0,
            notes: 'Production input ' + it.batch_no,
            ref_type: 'production',
            ref_id: it.batch_id
        });
    }
    const prodOutputs = db.prepare(`
        SELECT po.batch_id, po.product_id, po.quantity, b.date, b.batch_no
        FROM production_outputs po JOIN production_batches b ON b.id = po.batch_id
    `).all();
    for (const it of prodOutputs) {
        const qty = toNum(it.quantity);
        if (qty === 0) continue;
        movements.push({
            product_id: it.product_id,
            date: it.date,
            type: 'production_output',
            inward: qty,
            outward: 0,
            rate: 0,
            notes: 'Production output ' + it.batch_no,
            ref_type: 'production',
            ref_id: it.batch_id
        });
    }

    const sales = db.prepare(`
        SELECT si.product_id, s.date, si.quantity, si.rate, s.invoice_no, s.id AS sale_id
        FROM sales_items si JOIN sales s ON s.id = si.sale_id
        WHERE si.product_id IS NOT NULL
    `).all();
    for (const it of sales) {
        const qty = toNum(it.quantity);
        if (qty === 0) continue;
        movements.push({
            product_id: it.product_id,
            date: it.date,
            type: 'sale',
            inward: qty < 0 ? -qty : 0,
            outward: qty > 0 ? qty : 0,
            rate: toNum(it.rate),
            notes: (qty < 0 ? 'Sales return ' : 'Sale ') + it.invoice_no,
            ref_type: 'sale',
            ref_id: it.sale_id
        });
    }

    // Order per product: BS date (string compare works for YYYY-MM-DD), then opening first
    movements.sort((a, b) => {
        if (a.product_id !== b.product_id) return a.product_id - b.product_id;
        if (a.date !== b.date) return a.date < b.date ? -1 : 1;
        if (a.type === 'opening') return -1;
        if (b.type === 'opening') return 1;
        return 0;
    });

    const insertStock = db.prepare(`
        INSERT INTO stock_movements (product_id, date, type, inward_qty, outward_qty,
            balance_after, rate, notes, reference_type, reference_id, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const balances = {};
    // Stock can never go negative: a rebuild that would push a product below
    // zero means the workbook is missing an inward document (or carries the
    // wrong opening stock). Writing it anyway produces a ledger that no
    // physical count can ever reconcile, so the whole rebuild is refused and
    // rolled back — the previous movements are left exactly as they were.
    // `opts.allowNegative` exists only for read-only repair scripts that need
    // to inspect the deficit; the import path never sets it.
    const allowNegative = opts.allowNegative === true;
    // An exploratory pass exists only to expose the replayed movements so the
    // documented shortfalls can be derived; its result is never the final
    // ledger, so a deficit is not an error there.
    if (opts.exploratory === true) log('  ⚠️ Exploratory pass — negativity is measured here and resolved before the final rebuild');
    const productName = new Map(products.map(p => [p.id, p.name]));
    const deficits = [];
    const seenProduct = new Set();
    let negativeMovements = 0;
    const trx = db.transaction(() => {
        // Idempotent: a rebuild replaces the derived ledger entirely — running
        // it twice must never double the movements.
        db.prepare('DELETE FROM stock_movements').run();
        for (const m of movements) {
            const bal = (balances[m.product_id] || 0) + m.inward - m.outward;
            balances[m.product_id] = bal;
            if (!allowNegative && bal < -0.005) {
                negativeMovements++;
                if (!seenProduct.has(m.product_id)) {
                    seenProduct.add(m.product_id);
                    deficits.push({
                        product: productName.get(m.product_id) || ('#' + m.product_id),
                        date: m.date,
                        type: m.type,
                        balance: bal
                    });
                }
            }
            insertStock.run(m.product_id, m.date, m.type, m.inward, m.outward, bal, m.rate,
                m.notes, m.ref_type, m.ref_id, new Date().toISOString());
        }
        if (deficits.length) {
            const sample = deficits.slice(0, 12)
                .map(d => `${d.product}: ${Number(d.balance.toFixed(4))} after ${d.type} on ${d.date}`)
                .join('; ');
            const more = deficits.length > 12 ? ` (+${deficits.length - 12} more product(s))` : '';
            const err = new Error(
                'Stock rebuild refused — it would drive stock below zero, so nothing was written. ' +
                `${negativeMovements} movement(s) across ${deficits.length} product(s) go negative. ` +
                `First deficits: ${sample}${more}. ` +
                'Correct the opening stock or the missing inward document in the workbook, then import again.'
            );
            err.code = 'NEGATIVE_STOCK';
            err.deficits = deficits;
            throw err;
        }
    });
    trx();

    log(`  ✅ Stock ledger rebuilt with ${movements.length} movements`);
    return movements.length;
}

// PETTY CASH / BANK RECON / CASH DENOMINATION sheets
// (field mappings proven in scripts/audit/import-*.js)
// ════════════════════════════════════════════════════════════════

/**
 * PETTY CASH register sheet → petty_cash (+ advance postings to ledger).
 * Cols: 0 Date, [1 AD], 2 Receipt No, 3 Customer, 4 Against Bill, 5 Description,
 *       6 Type, 7 Opening Due, 8 Collected, 9 Paid, 10 Mode, 11 Closing, 12 Remarks
 * - "Payment" / "OFFICE EXPENSES" rows → petty_cash expense entries (D14: the
 *   office rows were previously dropped — a fresh import understated expenses
 *   by Rs 223,288. Head = Excel description, fallback 'Payment').
 * - "Advance" rows → petty_cash entry + 'advance' payment + ledger debit for the
 *   matched party (deduped against advances already in the ledger — the
 *   Salary Advance sheet and Party_Ledger record some of the same advances).
 * - "Collection" rows → skipped: they duplicate the Collection sheet, which
 *   already produced payments/ledger entries.
 */
function importPettyCashSheet(db, data, { log, mode, sheetName }) {
    const report = { payment: 0, office: 0, advance: 0, advance_ledger: 0, collection_skipped: 0, unmatched: [], skipped_dup: 0, other_expense: 0 };
    // The workbook's `Expenses` sheet is the office-expense register, which the
    // Expenses sidebar module reads from `other_expenses`. Only the `PETTY CASH`
    // sheet (and the Payment/Advance registers' own vouchers) belong in the
    // petty-cash box. An expense therefore lands in exactly ONE register:
    //   Expenses sheet  → other_expenses
    //   PETTY CASH sheet → petty_cash
    // Cash-on-hand subtracts both tables, and the P&L sums both, so a row in both
    // would be counted twice — hence the cross-register check below.
    const toOtherExpenses = sheetName === 'Expenses';
    // Fresh mode: the workbook's Party_Ledger sheet is the party-balance source
    // of truth and already carries every advance (entered at recap dates, e.g.
    // "ADVANCE BY LILA SIR" on 2083-05-24). The PETTY CASH register's daily
    // rows are the same advances seen from the cash box — posting them again
    // double-counts (NAR BAHADUR RANA -47,828 became -116,228). Register the
    // cash movement, but post the party ledger only in upsert mode, where the
    // Party_Ledger sheet is not imported.
    // Party_Ledger is no longer imported in fresh mode, so the advance must post
    // its own ledger row there too; existingAdv (date|party|debit) keeps it
    // idempotent and prevents a second post when the same advance also appears
    // in the Advance sheet.
    const postAdvanceLedger = true;
    // Who the voucher paid — exact, unique party-name match only (never fuzzy).
    // A name that matches nothing stays unlinked and is flagged for review, so
    // the operator assigns it in Petty Cash → 👤 instead of a guess being made.
    const { resolveParty: exactParty } = require('./operations/accounting_dates');
    const { postPettyLedgerRow } = require('./operations/petty_cash');
    const { postExpenseLedger } = require('./operations/expenses');
    const linkParty = (name) => {
        const r = exactParty(db, { paid_to: name });
        return { party_id: r.party_id || null, review: r.party_id ? 0 : (String(name || '').trim() ? 1 : 0) };
    };
    // The Payment sheet's own register row (type='payment') posts the party
    // statement; posting a PETTY row for the same voucher would double it.
    const isPaymentSheet = sheetName === 'Payment';
    const isAdvanceSheet = sheetName === 'Advance';
    const postPettyStatementRow = !toOtherExpenses && !isPaymentSheet && !isAdvanceSheet;
    const insertPC = db.prepare(`
        INSERT INTO petty_cash (voucher_no, date, accounting_date, expense_head, description, amount, paid_to, payment_mode, remarks, approved_by, party_id, party_review)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?)
    `);
    const insertOE = db.prepare(`
        INSERT INTO other_expenses (date, accounting_date, category, expense_head, description, amount, paid_amount, payment_status, paid_to, payment_mode, reference_no, remarks, created_by, party_id, party_review)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'paid', ?, ?, ?, ?, NULL, ?, ?)
    `);
    const insertPay = db.prepare(`
        INSERT INTO payments (party_id, date, type, transaction_type, amount, mode, reference_type, notes, created_by)
        VALUES (?, ?, 'advance', 'advance', ?, ?, ?, ?, NULL)
    `);
    const insertLedger = db.prepare(`
        INSERT INTO ledger_entries (party_id, date, reference_type, reference_id, description, debit, credit, balance)
        VALUES (?, ?, 'advance', ?, ?, ?, 0, 0)
    `);
    let seq = db.prepare("SELECT COALESCE(MAX(CAST(SUBSTR(voucher_no, 4) AS INTEGER)), 0) m FROM petty_cash WHERE voucher_no LIKE 'PC-%'").get().m;

    // Dedup key includes the description: several genuinely different expenses can
    // share a date, amount and payee (e.g. "AUTO FARE 700" vs "IRON ROD TRANSPORT 700").
    const existingPC = new Set(db.prepare('SELECT date, amount, paid_to, expense_head, description FROM petty_cash').all()
        .map(r => `${r.date}|${Math.round(r.amount * 100)}|${(r.paid_to || '').trim().toLowerCase()}|${(r.expense_head || '').trim().toLowerCase()}|${(r.description || '').trim().toLowerCase()}`));
    const existingAdv = new Set(db.prepare('SELECT date, party_id, debit FROM ledger_entries WHERE debit > 0').all()
        .map(r => `${r.date}|${r.party_id}|${Math.round(r.debit * 100)}`));
    // Same key shape as existingPC, so the same voucher typed in two sheets
    // collapses to one register instead of being counted twice.
    const oeKey = (date, amount, payee, head, desc) =>
        `${date}|${Math.round(amount * 100)}|${String(payee || '').trim().toLowerCase()}|${String(head || '').trim().toLowerCase()}|${String(desc || '').trim().toLowerCase()}`;
    const existingOE = new Set(db.prepare('SELECT date, amount, paid_to, expense_head, description FROM other_expenses').all()
        .map(r => oeKey(r.date, r.amount, r.paid_to, r.expense_head, r.description)));

    for (let i = 2; i < data.length; i++) {
        const r = data[i];
        if (!r) continue;
        const date = toBSDate(r[0]);
        if (!date) continue; // blank tail rows and the TOTAL row
        const type = toStr(r[6]);
        const customer = toStr(r[3]);
        if (/^cancel/i.test(type) || /^cancel/i.test(customer)) continue;

        const receiptNo = toStr(r[2]);
        const desc = toStr(r[5]);
        const paid = toNum(r[9]);
        const modeRaw = toStr(r[10]).toLowerCase();
        const payMode = modeRaw.includes('bank') ? 'bank' : modeRaw.includes('upi') ? 'upi' : 'cash';

        if (type === 'Collection') { report.collection_skipped++; continue; }

        // Expense vouchers: "Payment" AND "OFFICE EXPENSES" (D14 — the 72 office
        // rows were silently dropped because only Payment/Advance were handled,
        // so a fresh import understated expenses by Rs 223,288). Head = the Excel
        // description (the real detail: DISEL, ELECTRICITY ASHADH-2083, …), with
        // 'Payment' as fallback for blank descriptions so rows still dedupe
        // against legacy head='Payment' rows after Migration 30 (D8).
        // "PETTY CASH" is the same office-expense voucher typed by hand in the
        // PETTY CASH sheet (55 rows, all silently dropped before).
        // 'RENT' is an operating expense with no other home: the workbook types
        // the Ashwin rent voucher (Rs 165,000) that way, and before this it was
        // silently dropped, so the P&L had no rent line at all. 'SALARY' and
        // 'INVESTMENT' rows on the same sheet stay out on purpose — payroll is
        // imported from salary_records and investment from partner capital, so
        // taking them here would count the same money twice.
        if ((type === 'Payment' || type === 'OFFICE EXPENSES' || type === 'PETTY CASH' || type === 'RENT') && paid > 0) {
            const head = desc || 'Payment';
            const key = `${date}|${Math.round(paid * 100)}|${customer.toLowerCase()}|${head.toLowerCase()}|${desc.toLowerCase()}`;
            if (existingPC.has(key)) { report.skipped_dup++; continue; }
            const linked = linkParty(customer);
            if (!linked.party_id && String(customer || '').trim()) {
                report.unmatched.push(`${date} | ${customer} | ${paid} | ${head}`);
            }
            if (toOtherExpenses) {
                // Already in the petty-cash box (same voucher typed in both sheets).
                // Keep the one that is already recorded rather than duplicating it
                // into a second register.
                const oeK = oeKey(date, paid, customer, head, desc);
                if (existingOE.has(oeK)) { report.skipped_dup++; continue; }
                const info = insertOE.run(date, date, 'Operating', head, desc, paid, paid, customer, payMode, receiptNo || '', '', linked.party_id, linked.review);
                // A party-linked expense reaches that party's statement exactly
                // as one typed in the Expenses screen: the bill credit and the
                // paid debit, both tagged EXPENSE:. The P&L still reads the
                // single other_expenses row.
                postExpenseLedger(db, Number(info.lastInsertRowid), {
                    party_id: linked.party_id, category: 'Operating', head,
                    reference_no: receiptNo || '', date, accounting_date: date,
                    amount: paid, paid_amount: paid, mode: payMode
                });
                existingOE.add(oeK);
                report.other_expense = (report.other_expense || 0) + 1;
                report.office = (report.office || 0) + 1;
                if (linked.party_id) report.linked++;

                continue;
            }
            // The Payment sheet is a PAYMENT REGISTER, not the petty-cash box.
            // Its row belongs in `payments` (postPaymentRegisterRows), which
            // already records the cash/bank movement and the supplier debit.
            // Mirroring it into petty_cash counted the same money as a second
            // cash expense and inflated the P&L.
            if (isPaymentSheet) {
                existingPC.add(key);
                report.payment++;
                continue;
            }
            seq++;
            const voucherNo = receiptNo || `PC-${String(seq).padStart(4, '0')}`;
            const info = insertPC.run(voucherNo, date, date, head, desc, paid, customer, payMode, '', linked.party_id, linked.review);
            // PETTY CASH vouchers own their party statement row. Payment-sheet
            // vouchers are posted by postPaymentRegisterRows and Advance-sheet
            // vouchers by the advance payment row below — never twice.
            if (postPettyStatementRow && linked.party_id) {
                postPettyLedgerRow(db, {
                    id: Number(info.lastInsertRowid), date, accounting_date: date,
                    voucher_no: voucherNo, expense_head: head, amount: paid
                }, linked.party_id);
                report.linked = (report.linked || 0) + 1;
            }
            existingPC.add(key);
            report.payment++;
            if (type === 'OFFICE EXPENSES' || type === 'PETTY CASH') report.office = (report.office || 0) + 1;
        } else if (type === 'Advance' && paid > 0) {
            const pid = resolveParty(customer, db, false);
            const pcKey = `${date}|${Math.round(paid * 100)}|${customer.toLowerCase()}|advance|${(desc || 'advance paid').toLowerCase()}`;
            seq++;
            if (!existingPC.has(pcKey)) {
                insertPC.run(receiptNo || `PC-${String(seq).padStart(4, '0')}`, date, date, 'Advance', desc || 'Advance paid', paid, customer, payMode, '', pid || null, pid ? 0 : 1);
                existingPC.add(pcKey);
                report.advance++;
            }
            if (!pid) { report.unmatched.push(`${date} | ${customer} | ${paid} | ${desc}`); continue; }
            const advKey = `${date}|${pid}|${Math.round(paid * 100)}`;
            if (postAdvanceLedger && existingAdv.has(advKey)) { report.skipped_dup++; continue; }
            const info = insertPay.run(pid, date, paid, payMode, receiptNo || '', `Advance: ${desc || customer}`);
            if (postAdvanceLedger) {
                insertLedger.run(pid, date, info.lastInsertRowid, `Advance: ${desc || customer}`, paid);
                existingAdv.add(advKey);
                report.advance_ledger++;
            }
        }
    }

    log(`  💰 Petty cash: ${report.payment} payments${report.office ? ` (${report.office} office expenses, D14)` : ''}, ${report.advance} advances registered` +
        (report.advance_ledger ? `, ${report.advance_ledger} advance postings to ledgers` : '') +
        (report.collection_skipped ? `, ${report.collection_skipped} collection rows skipped (duplicates)` : '') +
        (report.unmatched.length ? `, ⚠️ ${report.unmatched.length} advances without a party match` : ''));
    return report;
}

// ════════════════════════════════════════════════════════════════
// REGISTER SHEETS: Payment / Expenses / Advance
// ════════════════════════════════════════════════════════════════
/**
 * The workbook keeps three registers whose rows share the PETTY CASH column
 * layout (Date | AD Date | Receipt No | Payee | Against Bill | Description |
 * Type | Opening Due | Collected | Paid | Mode | Closing Due | Remarks):
 *
 *   Payment   → money PAID to a supplier / farmer / staff member
 *   Expenses  → office expenses paid out of the cash box
 *   Advance   → advances paid to a party (balance-sheet money-out, not expense)
 *
 * Only the `PETTY CASH` sheet used to be read. In Dairy_Accounts_Professional
 * TRIAL.xlsx the PETTY CASH sheet holds just 31 collection rows while the real
 * vouchers sit in these three sheets — 89 expense rows, 68 advance rows and 5
 * payment rows against 62 / 60 / 5 already in `petty_cash`. 35 vouchers were
 * therefore invisible to every report and never refreshed when the operator
 * added a row. Feeding all four sheets through the same row logic fixes that and
 * stays idempotent: identical vouchers in two sheets collapse to one row.
 *
 * The Payment sheet additionally lands in the standalone `payments` register
 * (type='payment'), so it appears in the Payment register and on the party
 * statement exactly once — and never in Bank Transactions (requirement 5: the
 * Payment register is standalone; bank rows come only from BANK RECON).
 */
const REGISTER_SHEET_NAMES = ['Payment', 'Expenses', 'Advance'];

function importRegisterSheets(db, workbook, { mode, log }) {
    const results = {};
    for (const name of REGISTER_SHEET_NAMES) {
        if (!workbook.SheetNames.includes(name)) { results[name] = absentSheetResult(); continue; }
        const data = XLSX.utils.sheet_to_json(workbook.Sheets[name], { header: 1, defval: '' });
        if (data.length <= 2) { results[name] = absentSheetResult(); continue; }

        log(`\n  📒 Register sheet "${name}"`);
        const r = importPettyCashSheet(db, data, { mode, log, sheetName: name });
        if (name === 'Payment') r.payment_register = postPaymentRegisterRows(db, data, { mode, log });
        results[name] = r;
    }
    return results;
}

/**
 * Payment sheet → `payments` (type='payment') + one party-ledger credit.
 *
 * The petty-cash row records the cash leaving the box; this records WHO was
 * paid and reduces what we owe them, which is what the Payment register and the
 * party statement read. Both are keyed on party + date + amount, so re-running
 * the import, or a row duplicated across two sheets, never posts twice.
 */
function postPaymentRegisterRows(db, data, { mode, log }) {
    const report = { added: 0, skipped_dup: 0, ledger_posted: 0, unmatched: [] };
    // Same count-based identity as the Collection importer: the Payment sheet
    // holds two identical SANA KISAN transfers of Rs 100,000 on 2083-05-09
    // (the register's closing due moves twice), and a boolean lookup dropped
    // the second. stored/seen keep that faithful and stay idempotent.
    const payKey = (partyId, date, amount) => `${partyId}|${date}|${Math.round((Number(amount) || 0) * 100)}`;
    const stored = new Map();
    for (const r of db.prepare("SELECT party_id, date, amount FROM payments WHERE type = 'payment'").all()) {
        const k = payKey(r.party_id, r.date, r.amount);
        stored.set(k, (stored.get(k) || 0) + 1);
    }
    const seen = new Map();
    const insertPay = db.prepare(`
        INSERT INTO payments (party_id, date, type, transaction_type, amount, mode, reference_type, notes, created_by)
        VALUES (?, ?, 'payment', NULL, ?, ?, ?, ?, NULL)
    `);
    const findLedger = db.prepare(
        "SELECT id FROM ledger_entries WHERE party_id = ? AND date = ? AND reference_type = 'payment_made' AND ABS(debit - ?) < 0.005 LIMIT 1"
    );
    // Reuse the app's own posting rule so a Payment made here is indistinguishable
    // from one entered in the Payment screen (payment_made, debit = party).
    const { postPaymentLedger } = require('./operations/payments');

    const trx = db.transaction(() => {
        for (let i = 2; i < data.length; i++) {
            const row = data[i];
            if (!row) continue;
            const date = toBSDate(row[0]);
            if (!date) continue;                       // blank template rows + TOTAL row
            if (toStr(row[6]) !== 'Payment') continue; // sheet also carries foreign types
            const payee = toStr(row[3]);
            const paid = toNum(row[9]);
            if (!payee || paid <= 0) continue;

            const pid = resolveParty(payee, db, true, 'supplier');
            if (!pid) { report.unmatched.push(`${date} | ${payee} | ${paid}`); continue; }

            const modeRaw = toStr(row[10]).toLowerCase();
            const payMode = modeRaw.includes('bank') ? 'bank'
                : modeRaw.includes('upi') ? 'upi'
                : modeRaw.includes('cheque') ? 'cheque' : 'cash';
            const desc = toStr(row[5]);
            const note = desc ? `Payment: ${desc}` : 'Payment';

            const k = payKey(pid, date, paid);
            seen.set(k, (seen.get(k) || 0) + 1);
            if ((stored.get(k) || 0) >= seen.get(k)) { report.skipped_dup++; continue; }
            const info = insertPay.run(pid, date, paid, payMode, toStr(row[2]) || '', note);
            stored.set(k, (stored.get(k) || 0) + 1);
            report.added++;

            // Party statement: one posting per payment, never a second one.
            // Fresh mode clears ledger_entries, so it must post here too — the
            // old `mode !== 'fresh'` guard is why a fresh import left the
            // Payment sheet's supplier debits out of every statement.
            if (!findLedger.get(pid, date, paid)) {
                postPaymentLedger(db, {
                    id: Number(info.lastInsertRowid), party_id: pid, date,
                    accounting_date: date, type: 'payment', amount: paid,
                    mode: payMode, transaction_type: null
                });
                report.ledger_posted++;
            }
        }
    });
    trx();

    log(`  ➡️  Payment register: ${report.added} added, ${report.skipped_dup} already present`
        + (report.ledger_posted ? `, ${report.ledger_posted} posted to party statements` : '')
        + (report.unmatched.length ? `, ⚠️ ${report.unmatched.length} without a party match` : ''));
    return report;
}

/**
 * Bank sheet → bank_transactions (via the idempotent importBankRows operation).
 * Header at row index 2, data from 3.
 *
 * Two layouts are supported:
 *   • BANK RECON (old single sheet): cols 10 Bank Account, 11 Transaction Type.
 *   • BANK GBIME / BANK PRARAMBHA / BANK SUSHIL (three statement sheets):
 *     cols 10 Classification, 11 Bank Account, 12 Transaction Type. The sheet
 *     itself owns the account, so `accountName` fixes the account for every
 *     row on that sheet (the workbook's own Bank Account column carries the
 *     same value).
 *
 * Rows with no date or no amount are template debris, not transactions, and
 * are skipped (counted in `undated` / `empty`).
 */
function importBankReconSheet(db, data, { log, accountName } = {}) {
    const bank = require('./operations/bank');
    const rows = [];
    let undated = 0;
    let empty = 0;
    const threeSheet = !!accountName;
    for (let i = 3; i < data.length; i++) {
        const r = data[i];
        if (!r) continue;
        const date = toBSDate(r[0]);
        const counterparty = toStr(r[3]);
        const desc = toStr(r[4]);
        const debit = toNum(r[6]);
        const credit = toNum(r[7]);
        if (!date) {
            if (counterparty || desc || debit || credit || toStr(r[2])) undated++;
            continue;
        }
        if (threeSheet && !(debit > 0) && !(credit > 0)) { empty++; continue; }
        const row = {
            date,
            reference_no: toStr(r[2]),
            counterparty_name: counterparty,
            description: desc,
            debit,
            credit,
            payment_mode: toStr(r[9]) || 'QR/Bank',
            bank_account: accountName || toStr(r[10]) || 'Sushil QR',
            txn_type: threeSheet ? toStr(r[12]) : toStr(r[11])
        };
        if (threeSheet) {
            // Actual sheet columns: Classification, Verification Status, Remarks.
            row.classification = toStr(r[10]);
            row.verification_status = toStr(r[13]) || 'unverified';
            row.remarks = toStr(r[15]);
            row.actual = true;
        }
        rows.push(row);
    }
    const report = bank.importBankRows(db, rows);
    if (undated) report.undated = undated;
    if (empty) report.empty = empty;
    // Standalone register: the importer posts nothing, stamps nothing and queues
    // nothing for party matching, so it must not report those counts — reading
    // "auto-posted to ledgers" here is what made the next developer believe the
    // cross-posting still existed.
    log(`  🏦 Bank${accountName ? ' (' + accountName + ')' : ''}: ${report.inserted} transactions imported (standalone register — no ledger, payment or party posting)` +
        (report.transfers ? `, ${report.transfers} cash-to-bank transfers` : '') +
        (report.expenses ? `, ${report.expenses} expense-like rows` : '') +
        (report.updated ? `, ${report.updated} matched row(s) updated to the sheet` : '') +
        (report.skipped_dup ? `, ${report.skipped_dup} duplicates skipped` : '') +
        (undated ? `, ⚠️ ${undated} undated rows skipped` : '') +
        (empty ? `, ${empty} amount-less row(s) skipped` : ''));
    return report;
}

// The workbook's three bank statement sheets and the account each one owns.
const BANK_ACCOUNT_SHEETS = [
    { sheet: 'BANK GBIME', account: 'GBIME' },
    { sheet: 'BANK PRARAMBHA', account: 'PRARAMBHA' },
    { sheet: 'BANK SUSHIL', account: 'Sushil QR' }
];

/**
 * Import every bank statement sheet present in the workbook. Returns a combined
 * report, or null when none of the three sheets exists (the caller then falls
 * back to the legacy BANK RECON sheet).
 */
function importBankSheets(db, workbook, { log }) {
    const combined = { inserted: 0, updated: 0, skipped_dup: 0, transfers: 0, expenses: 0, unmatched: 0, undated: 0, empty: 0, sheets: [] };
    let found = false;
    for (const def of BANK_ACCOUNT_SHEETS) {
        const name = workbook.SheetNames.find(n => String(n).trim().toUpperCase() === def.sheet);
        if (!name) continue;
        found = true;
        const data = XLSX.utils.sheet_to_json(workbook.Sheets[name], { header: 1, defval: '' });
        if (data.length <= 3) { combined.sheets.push({ sheet: name, account: def.account, inserted: 0, updated: 0, skipped_dup: 0 }); continue; }
        const rep = importBankReconSheet(db, data, { log, accountName: def.account });
        combined.inserted += rep.inserted || 0;
        combined.updated += rep.updated || 0;
        combined.skipped_dup += rep.skipped_dup || 0;
        combined.transfers += rep.transfers || 0;
        combined.expenses += rep.expenses || 0;
        combined.unmatched += rep.unmatched || 0;
        combined.undated += rep.undated || 0;
        combined.empty += rep.empty || 0;
        combined.sheets.push({ sheet: name, account: def.account, inserted: rep.inserted || 0, updated: rep.updated || 0, skipped_dup: rep.skipped_dup || 0 });
    }
    return found ? combined : null;
}

/**
 * Cash_Demon sheet → denomination_counts (physical cash counts, with the
 * app's own daily cash-in as expected value; every difference is kept, not hidden).
 * Header at row index 2, data from 3. Cols: 0 Date, [1 AD], 2-10 = 1000/500/100/50/20/10/5/2/1,
 * 11 IC (unvalued coinage → note_other), 12 Amount, 13 Collections, 14 Short/(Over),
 * 15 Deposited, [16 blank], 17 Remarks (who counted).
 */
function importCashDemonSheet(db, data, { log }) {
    const { getDailyCashCollection } = require('./operations/cash');
    const existing = new Set(db.prepare('SELECT date FROM denomination_counts').all().map(r => r.date));
    const insert = db.prepare(`
        INSERT INTO denomination_counts
            (date, note_1000, note_500, note_100, note_50, note_20, note_10, note_5,
             note_other, note_other_value, coin_5, coin_2, coin_1, total_cash,
             expected_cash, difference, remarks, counted_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const report = { imported: 0, skipped_dup: 0, skipped_empty: 0, discrepancies: 0, undated: 0 };

    for (let i = 3; i < data.length; i++) {
        const r = data[i];
        if (!r) continue;
        const date = toBSDate(r[0]);
        if (!date) { if (r.some(x => toStr(x) !== '')) report.undated++; continue; }

        // Columns: 2=1000, 3=500, 4=100, 5=50, 6=20, 7=10, 8=5, 9=2 (COUNTS),
        // 10=QR/BANK and 11=IC (RUPEE AMOUNTS). The sheet's own "Amount (Rs)"
        // formula (M) is notes + K + L, so both amounts belong in the total;
        // leaving IC out understated every day-close by the IC amount
        // (42 of 116 counts were short).
        const n1000 = parseInt(r[2]) || 0, n500 = parseInt(r[3]) || 0, n100 = parseInt(r[4]) || 0,
            n50 = parseInt(r[5]) || 0, n20 = parseInt(r[6]) || 0, n10 = parseInt(r[7]) || 0,
            n5 = parseInt(r[8]) || 0, n2 = parseInt(r[9]) || 0,
            qrBank = toNum(r[10]), ic = toNum(r[11]);
        const total = n1000 * 1000 + n500 * 500 + n100 * 100 + n50 * 50 + n20 * 20 + n10 * 10 + n5 * 5 + n2 * 2 + qrBank + ic;
        const countedBy = toStr(r[17]);

        // The sheet pre-fills one row per day to the end of the fiscal year. A day
        // whose cash was never counted has no denominations at all — importing it
        // would create a phantom day-close record showing a huge short/(over)
        // (its 'Collections (auto)' cell still holds a formula result).
        if (!(n1000 || n500 || n100 || n50 || n20 || n10 || n5 || n2 || qrBank || ic)) {
            report.skipped_empty = (report.skipped_empty || 0) + 1;
            continue;
        }
        if (existing.has(date)) {
            // A count already on file is corrected in place when the sheet's
            // amount changed (the IC column used to be dropped from the total).
            const cur = db.prepare('SELECT id, total_cash, expected_cash FROM denomination_counts WHERE date = ? ORDER BY id DESC LIMIT 1').get(date);
            if (cur && Math.abs((Number(cur.total_cash) || 0) - total) > 0.5) {
                const diff = Math.round((total - (Number(cur.expected_cash) || 0)) * 100) / 100;
                db.prepare(`UPDATE denomination_counts SET total_cash=?, note_other=?, note_other_value=?,
                            difference=?, updated_at=datetime('now','localtime') WHERE id=?`)
                    .run(total, ic > 0 ? 1 : 0, ic, diff, cur.id);
                report.updated = (report.updated || 0) + 1;
                report.updated_amount = Math.round(((report.updated_amount || 0) + (total - (Number(cur.total_cash) || 0))) * 100) / 100;
            } else {
                report.skipped_dup++;
            }
            continue;
        }

        // App's own calculated daily cash-in for this date
        let expected = 0;
        try {
            const cash = getDailyCashCollection(db, { from_date: date, to_date: date });
            const day = (cash.days || []).find(d => d.date === date);
            expected = day ? (day.total_cash_in || 0) : 0;
        } catch (e) { /* cash data may be empty */ }

        const difference = Math.round((total - expected) * 100) / 100;
        const sheetShort = toNum(r[14]);
        const remarks = sheetShort !== 0 ? `Excel short/(over): ${sheetShort}` : '';

        // qrBank is stored as coin_1 (each unit = Rs 1, so it adds its face
        // amount) and IC as an Other denomination of value IC — exactly how the
        // app's own saveDenomination() recomputes the same total.
        insert.run(date, n1000, n500, n100, n50, n20, n10, n5, ic > 0 ? 1 : 0, ic, 0, n2, qrBank,
            total, expected, difference, remarks, countedBy);
        existing.add(date);
        report.imported++;
        if (difference !== 0) report.discrepancies++;
    }
    log(`  🧾 Cash denominations: ${report.imported} daily counts imported, `
        + `${report.skipped_empty} empty template rows skipped` +
        (report.discrepancies ? `, ${report.discrepancies} with short/(over) flagged for review` : ''));
    return report;
}

// ════════════════════════════════════════════════════════════════
// MAIN ENTRY
// ════════════════════════════════════════════════════════════════

const TRANSACTIONAL_TABLES = [
    'ledger_entries', 'stock_movements', 'sales_items', 'sales',
    'purchase_items', 'purchases', 'payments', 'milk_collections', 'milk_statement_links',
    'petty_cash', 'salary_records', 'vehicle_expenses', 'other_expenses',
    'cash_deposits', 'denomination_counts', 'partner_capital',
    'production_batches', 'production_inputs', 'production_outputs',
    'audit_log'
];

/**
 * Import an Excel workbook into the given database.
 *
 * @param {object} db       better-sqlite3 connection (schema already applied)
 * @param {string} excelPath  Path to Dairy_Accounts_Professional.xlsx
 * @param {object} opts
 *   @param {'fresh'|'upsert'} opts.mode
 *   @param {function} [opts.log]  log callback (defaults to console.log)
 * @returns {object} summary of inserted/updated counts
 */
/**
 * Seed business settings from the workbook's Settings sheet — fill-blank only.
 * A fresh install starts with an empty settings table; the company details
 * (name, PAN, contact, email) should come across with the business data so the
 * app is usable immediately. Anything already set in the app is never touched,
 * and [bracketed] placeholder values in the sheet are skipped.
 */
// ============================================================
// Generic ADD/UPDATE/UNCHANGED sheet importers (new datasets)
// Every one returns the {added, updated, unchanged, ...} shape and
// reports UNCHANGED when the row already matches — the fix for the
// "1,718 updated every import" symptom.
// ============================================================

/** Case-insensitive header row finder (first row containing any of names). */
function findHeaderRow(data, names, maxScan = 12) {
    for (let i = 0; i < Math.min(data.length, maxScan); i++) {
        const cells = (data[i] || []).map((c) => toStr(c).trim().toLowerCase());
        if (names.some((n) => cells.includes(n.toLowerCase()))) return i;
    }
    return -1;
}

function colIndex(data, headerRow, names) {
    const cells = (data[headerRow] || []).map((c) => toStr(c).trim().toLowerCase());
    for (const n of names) {
        const i = cells.indexOf(n.toLowerCase());
        if (i >= 0) return i;
    }
    return -1;
}

/** Compare an Excel candidate row against a DB row for the given fields. */
function rowDiffers(existing, candidate) {
    for (const [col, excelVal] of Object.entries(candidate)) {
        if (fieldChanged(existing[col], excelVal)) return true;
    }
    return false;
}

/**
 * Routes master — matched by normalized name. Syncs name/area/vehicle/staff/notes.
 */
function importRoutesSheet(db, data, { log }) {
    const hr = findHeaderRow(data, ['route', 'route name', 'name']);
    if (hr < 0) return { ...newSheetResult(), note: 'No header row found' };
    const nameI = colIndex(data, hr, ['route', 'route name', 'name']);
    const areaI = colIndex(data, hr, ['area']);
    const vehI = colIndex(data, hr, ['vehicle', 'assigned vehicle']);
    const staffI = colIndex(data, hr, ['staff', 'assigned staff', 'driver']);
    const notesI = colIndex(data, hr, ['notes', 'remarks']);

    const byName = new Map();
    for (const r of db.prepare('SELECT * FROM routes').all()) byName.set(normalize(r.name), r);
    const ins = db.prepare('INSERT INTO routes (name, area, assigned_vehicle, assigned_staff, notes) VALUES (?, ?, ?, ?, ?)');
    const res = newSheetResult();
    const seen = new Set();

    for (let i = hr + 1; i < data.length; i++) {
        const row = data[i];
        const name = toStr(row && row[nameI]).trim();
        if (!name) continue;
        const key = normalize(name);
        if (seen.has(key)) { res.skipped++; continue; }
        seen.add(key);
        const cand = {
            name,
            area: areaI >= 0 ? toStr(row[areaI]).trim() : '',
            assigned_vehicle: vehI >= 0 ? toStr(row[vehI]).trim() : '',
            assigned_staff: staffI >= 0 ? toStr(row[staffI]).trim() : '',
            notes: notesI >= 0 ? toStr(row[notesI]).trim() : '',
        };
        const existing = byName.get(key);
        if (!existing) {
            ins.run(cand.name, cand.area, cand.assigned_vehicle, cand.assigned_staff, cand.notes);
            res.added++;
        } else if (rowDiffers(existing, cand)) {
            db.prepare('UPDATE routes SET name=?, area=?, assigned_vehicle=?, assigned_staff=?, notes=?, updated_at=datetime(\'now\',\'localtime\') WHERE id=?')
                .run(cand.name, cand.area, cand.assigned_vehicle, cand.assigned_staff, cand.notes, existing.id);
            res.updated++;
        } else {
            res.unchanged++;
        }
    }
    log(`  ✅ Routes: ${res.added} added, ${res.updated} updated, ${res.unchanged} unchanged`);
    return res;
}

/**
 * Milk rate chart — matched by (effective_from, rate_type). Numeric compare
 * with 2dp tolerance so 7.15 vs 7.1500 is UNCHANGED.
 */
function importRateChartSheet(db, data, { log }) {
    const hr = findHeaderRow(data, ['effective from', 'effective_from', 'date']);
    if (hr < 0) return { ...newSheetResult(), note: 'No header row found' };
    const effI = colIndex(data, hr, ['effective from', 'effective_from', 'date']);
    const typeI = colIndex(data, hr, ['type', 'rate type']);
    const fatI = colIndex(data, hr, ['fat multiplier', 'fat']);
    const snfI = colIndex(data, hr, ['snf multiplier', 'snf']);
    const extraI = colIndex(data, hr, ['extra', 'extra per unit']);
    const fixedI = colIndex(data, hr, ['fixed rate', 'fixed']);
    const notesI = colIndex(data, hr, ['notes', 'remarks']);

    const byKey = new Map();
    for (const r of db.prepare('SELECT * FROM milk_rate_chart').all()) {
        byKey.set(`${r.effective_from}|${r.rate_type}`, r);
    }
    const ins = db.prepare('INSERT INTO milk_rate_chart (effective_from, rate_type, fat_multiplier, snf_multiplier, extra_per_unit, fixed_rate, notes) VALUES (?, ?, ?, ?, ?, ?, ?)');
    const upd = db.prepare('UPDATE milk_rate_chart SET fat_multiplier=?, snf_multiplier=?, extra_per_unit=?, fixed_rate=?, notes=? WHERE id=?');
    const res = newSheetResult();
    const seen = new Set();

    for (let i = hr + 1; i < data.length; i++) {
        const row = data[i];
        const eff = toBSDate(row && row[effI]);
        if (!eff) continue;
        const type = (typeI >= 0 ? toStr(row[typeI]).trim().toLowerCase() : 'formula') === 'fixed' ? 'fixed' : 'formula';
        const key = `${eff}|${type}`;
        if (seen.has(key)) { res.skipped++; continue; }
        seen.add(key);
        const cand = {
            fat_multiplier: fatI >= 0 ? toNum(row[fatI]) : 7.15,
            snf_multiplier: snfI >= 0 ? toNum(row[snfI]) : 4.55,
            extra_per_unit: extraI >= 0 ? toNum(row[extraI]) : 0,
            fixed_rate: fixedI >= 0 ? toNum(row[fixedI]) : 0,
            notes: notesI >= 0 ? toStr(row[notesI]).trim() : '',
        };
        const existing = byKey.get(key);
        if (!existing) {
            ins.run(eff, type, cand.fat_multiplier, cand.snf_multiplier, cand.extra_per_unit, cand.fixed_rate, cand.notes);
            res.added++;
        } else {
            const differs = ['fat_multiplier', 'snf_multiplier', 'extra_per_unit', 'fixed_rate'].some((f) =>
                Math.abs(Number(existing[f] || 0) - Number(cand[f] || 0)) > 0.005)
                || fieldChanged(existing.notes, cand.notes);
            if (differs) { upd.run(cand.fat_multiplier, cand.snf_multiplier, cand.extra_per_unit, cand.fixed_rate, cand.notes, existing.id); res.updated++; }
            else res.unchanged++;
        }
    }
    log(`  ✅ Milk rate chart: ${res.added} added, ${res.updated} updated, ${res.unchanged} unchanged`);
    return res;
}

/** Shared writer for the three flat expense-style sheets. */
function importExpenseLikeSheet(db, data, { log }, spec) {
    const hr = findHeaderRow(data, spec.headers);
    if (hr < 0) return { ...newSheetResult(), note: 'No header row found' };
    const res = newSheetResult();
    const seen = new Set();

    for (let i = hr + 1; i < data.length; i++) {
        const row = data[i];
        const date = toBSDate(row && row[spec.dateCol(data, hr)]);
        if (!date) { if (row && row.some((x) => toStr(x) !== '')) res.skipped++; continue; }
        try {
            const cand = spec.build(row, data, hr);
            if (!cand) { res.skipped++; continue; }
            const key = spec.keyOf(cand, date);
            if (seen.has(key)) { res.skipped++; continue; }
            seen.add(key);
            const existing = spec.find(db, cand, date);
            if (!existing) {
                spec.insert(db, cand, date);
                res.added++;
            } else if (rowDiffers(existing, cand)) {
                spec.update(db, cand, existing);
                res.updated++;
            } else {
                res.unchanged++;
            }
        } catch (e) {
            res.failed++;
            log(`  ⚠️ ${spec.label} row ${i + 1} failed: ${e.message}`);
        }
    }
    log(`  ✅ ${spec.label}: ${res.added} added, ${res.updated} updated, ${res.unchanged} unchanged` +
        (res.skipped ? `, ${res.skipped} skipped` : '') + (res.failed ? `, ${res.failed} FAILED` : ''));
    return res;
}

const importVehicleExpensesSheet = (db, data, opts) => importExpenseLikeSheet(db, data, opts, {
    label: 'Vehicle expenses',
    headers: ['date', 'vehicle'],
    dateCol: (data, hr) => colIndex(data, hr, ['date']),
    build: (row, data, hr) => {
        const at = (names) => { const i = colIndex(data, hr, names); return i >= 0 ? row[i] : ''; };
        const vehicle = toStr(at(['vehicle', 'vehicle name'])).trim();
        if (!vehicle) return null;
        return {
            vehicle_name: vehicle,
            driver_name: toStr(at(['driver', 'driver name'])).trim(),
            expense_type: toStr(at(['type', 'expense type'])).trim() || 'other',
            fuel_amount: toNum(at(['fuel', 'fuel amount'])),
            repair_amount: toNum(at(['repair', 'repair amount'])),
            maintenance_amount: toNum(at(['maintenance', 'maintenance amount'])),
            toll_parking_amount: toNum(at(['toll', 'parking', 'toll/parking'])),
            other_amount: toNum(at(['other', 'other amount'])),
            total_amount: toNum(at(['total', 'total amount'])),
            remarks: toStr(at(['remarks', 'notes'])).trim(),
        };
    },
    keyOf: (c) => `${c.vehicle_name}|${c.total_amount}`,
    find: (db, c, date) => db.prepare(
        'SELECT * FROM vehicle_expenses WHERE date=? AND vehicle_name=? AND ABS(total_amount-?)<0.005 ORDER BY id DESC LIMIT 1'
    ).get(date, c.vehicle_name, c.total_amount),
    insert: (db, c, date) => db.prepare(
        'INSERT INTO vehicle_expenses (date, vehicle_name, driver_name, expense_type, fuel_amount, repair_amount, maintenance_amount, toll_parking_amount, other_amount, total_amount, remarks) VALUES (?,?,?,?,?,?,?,?,?,?,?)'
    ).run(date, c.vehicle_name, c.driver_name, c.expense_type, c.fuel_amount, c.repair_amount, c.maintenance_amount, c.toll_parking_amount, c.other_amount, c.total_amount, c.remarks),
    update: (db, c, ex) => db.prepare(
        'UPDATE vehicle_expenses SET driver_name=?, expense_type=?, fuel_amount=?, repair_amount=?, maintenance_amount=?, toll_parking_amount=?, other_amount=?, total_amount=?, remarks=?, updated_at=datetime(\'now\',\'localtime\') WHERE id=?'
    ).run(c.driver_name, c.expense_type, c.fuel_amount, c.repair_amount, c.maintenance_amount, c.toll_parking_amount, c.other_amount, c.total_amount, c.remarks, ex.id),
});

const importOtherExpensesSheet = (db, data, opts) => importExpenseLikeSheet(db, data, opts, {
    label: 'Other expenses',
    headers: ['date', 'category', 'amount'],
    dateCol: (data, hr) => colIndex(data, hr, ['date']),
    build: (row, data, hr) => {
        const at = (names) => { const i = colIndex(data, hr, names); return i >= 0 ? row[i] : ''; };
        const category = toStr(at(['category', 'head', 'expense head'])).trim();
        const amount = toNum(at(['amount']));
        if (!category && !amount) return null;
        return {
            category: category || 'other',
            expense_head: toStr(at(['expense head', 'head'])).trim() || category || 'other',
            description: toStr(at(['description', 'details'])).trim(),
            amount,
            paid_to: toStr(at(['paid to', 'payee'])).trim(),
            payment_mode: mapPaymentMode(at(['mode', 'payment mode'])) || 'cash',
            reference_no: toStr(at(['reference', 'ref no', 'voucher'])).trim(),
            remarks: toStr(at(['remarks', 'notes'])).trim(),
        };
    },
    keyOf: (c, date) => `${date}|${c.category}|${c.amount}|${c.reference_no}`,
    find: (db, c, date) => db.prepare(
        'SELECT * FROM other_expenses WHERE date=? AND category=? AND ABS(amount-?)<0.005 AND COALESCE(reference_no,\'\')=? ORDER BY id DESC LIMIT 1'
    ).get(date, c.category, c.amount, c.reference_no || ''),
    insert: (db, c, date) => db.prepare(
        'INSERT INTO other_expenses (date, category, expense_head, description, amount, paid_to, payment_mode, reference_no, remarks) VALUES (?,?,?,?,?,?,?,?,?)'
    ).run(date, c.category, c.expense_head, c.description, c.amount, c.paid_to, c.payment_mode, c.reference_no, c.remarks),
    update: (db, c, ex) => db.prepare(
        'UPDATE other_expenses SET expense_head=?, description=?, amount=?, paid_to=?, payment_mode=?, reference_no=?, remarks=?, updated_at=datetime(\'now\',\'localtime\') WHERE id=?'
    ).run(c.expense_head, c.description, c.amount, c.paid_to, c.payment_mode, c.reference_no, c.remarks, ex.id),
});

const importCashDepositsSheet = (db, data, opts) => importExpenseLikeSheet(db, data, opts, {
    label: 'Cash deposits',
    headers: ['date', 'amount', 'bank'],
    dateCol: (data, hr) => colIndex(data, hr, ['date']),
    build: (row, data, hr) => {
        const at = (names) => { const i = colIndex(data, hr, names); return i >= 0 ? row[i] : ''; };
        const amount = toNum(at(['amount']));
        const bank = toStr(at(['bank', 'bank name'])).trim();
        if (!amount && !bank) return null;
        return {
            bank_name: bank,
            branch: toStr(at(['branch'])).trim(),
            account_no: toStr(at(['account', 'account no', 'a/c'])).trim(),
            amount,
            cash_source: toStr(at(['source', 'cash source'])).trim() || 'counter',
            deposit_mode: toStr(at(['mode', 'deposit mode'])).trim() || 'cash',
            reference_no: toStr(at(['reference', 'ref no', 'slip no'])).trim(),
            remarks: toStr(at(['remarks', 'notes'])).trim(),
            deposited_by: toStr(at(['deposited by', 'by'])).trim(),
        };
    },
    keyOf: (c, date) => `${date}|${c.bank_name}|${c.amount}|${c.reference_no}`,
    find: (db, c, date) => db.prepare(
        'SELECT * FROM cash_deposits WHERE date=? AND bank_name=? AND ABS(amount-?)<0.005 AND COALESCE(reference_no,\'\')=? ORDER BY id DESC LIMIT 1'
    ).get(date, c.bank_name, c.amount, c.reference_no || ''),
    insert: (db, c, date) => db.prepare(
        'INSERT INTO cash_deposits (date, deposit_no, bank_name, branch, account_no, amount, cash_source, deposit_mode, reference_no, remarks, deposited_by) VALUES (?,?,?,?,?,?,?,?,?,?,?)'
    ).run(date, 'CD-IMP-' + date, c.bank_name, c.branch, c.account_no, c.amount, c.cash_source, c.deposit_mode, c.reference_no, c.remarks, c.deposited_by),
    update: (db, c, ex) => db.prepare(
        'UPDATE cash_deposits SET branch=?, account_no=?, amount=?, cash_source=?, deposit_mode=?, reference_no=?, remarks=?, deposited_by=?, updated_at=datetime(\'now\',\'localtime\') WHERE id=?'
    ).run(c.branch, c.account_no, c.amount, c.cash_source, c.deposit_mode, c.reference_no, c.remarks, c.deposited_by, ex.id),
});

const importPartnerCapitalSheet = (db, data, opts) => importExpenseLikeSheet(db, data, opts, {
    label: 'Partner capital',
    headers: ['date', 'partner', 'amount'],
    dateCol: (data, hr) => colIndex(data, hr, ['date']),
    build: (row, data, hr) => {
        const at = (names) => { const i = colIndex(data, hr, names); return i >= 0 ? row[i] : ''; };
        const name = toStr(at(['partner', 'partner name', 'name'])).trim();
        const amount = toNum(at(['amount']));
        if (!name) return null;
        return {
            _partnerName: name,
            type: toStr(at(['type'])).trim().toLowerCase() || 'contribution',
            amount,
            mode: mapPaymentMode(at(['mode', 'payment mode'])) || 'cash',
            reference_no: toStr(at(['reference', 'ref no'])).trim(),
            notes: toStr(at(['notes', 'remarks'])).trim(),
        };
    },
    keyOf: (c, date) => `${date}|${c._partnerName}|${c.type}|${c.amount}`,
    find: (db, c, date) => {
        const pid = resolveParty(c._partnerName, db, true, 'partner');
        return pid ? db.prepare(
            'SELECT * FROM partner_capital WHERE date=? AND party_id=? AND type=? AND ABS(amount-?)<0.005 ORDER BY id DESC LIMIT 1'
        ).get(date, pid, c.type, c.amount) : null;
    },
    insert: (db, c, date) => {
        const pid = resolveParty(c._partnerName, db, true, 'partner');
        if (!pid) throw new Error(`partner not found: ${c._partnerName}`);
        db.prepare('INSERT INTO partner_capital (party_id, date, type, amount, mode, reference_no, notes) VALUES (?,?,?,?,?,?,?)')
            .run(pid, date, c.type, c.amount, c.mode, c.reference_no, c.notes);
    },
    update: (db, c, ex) => db.prepare(
        'UPDATE partner_capital SET amount=?, mode=?, reference_no=?, notes=?, updated_at=datetime(\'now\',\'localtime\') WHERE id=?'
    ).run(c.amount, c.mode, c.reference_no, c.notes, ex.id),
});

const importSalaryRecordsSheet = (db, data, opts) => importExpenseLikeSheet(db, data, opts, {
    label: 'Salary records',
    headers: ['month', 'employee'],
    dateCol: (data, hr) => colIndex(data, hr, ['payment date', 'payment_date', 'date']),
    build: (row, data, hr) => {
        const at = (names) => { const i = colIndex(data, hr, names); return i >= 0 ? row[i] : ''; };
        const emp = toStr(at(['employee', 'employee name', 'name'])).trim();
        const month = toStr(at(['month'])).trim();
        if (!emp || !month) return null;
        return {
            employee_name: emp,
            position: toStr(at(['position', 'designation'])).trim(),
            month,
            basic_salary: toNum(at(['basic', 'basic salary'])),
            allowance: toNum(at(['allowance'])),
            advance: toNum(at(['advance'])),
            deduction: toNum(at(['deduction'])),
            net_salary: toNum(at(['net', 'net salary'])),
            payment_mode: mapPaymentMode(at(['mode', 'payment mode'])) || 'cash',
            remarks: toStr(at(['remarks', 'notes'])).trim(),
            voucher_no: toStr(at(['voucher', 'voucher no'])).trim(),
        };
    },
    keyOf: (c) => `${c.month}|${c.employee_name}`,
    find: (db, c) => db.prepare(
        'SELECT * FROM salary_records WHERE month=? AND employee_name=? ORDER BY id DESC LIMIT 1'
    ).get(c.month, c.employee_name),
    insert: (db, c) => db.prepare(
        'INSERT INTO salary_records (employee_name, position, month, basic_salary, allowance, advance, deduction, net_salary, payment_mode, remarks, voucher_no) VALUES (?,?,?,?,?,?,?,?,?,?,?)'
    ).run(c.employee_name, c.position, c.month, c.basic_salary, c.allowance, c.advance, c.deduction, c.net_salary, c.payment_mode, c.remarks, c.voucher_no),
    update: (db, c, ex) => db.prepare(
        'UPDATE salary_records SET position=?, basic_salary=?, allowance=?, advance=?, deduction=?, net_salary=?, payment_mode=?, remarks=?, voucher_no=?, updated_at=datetime(\'now\',\'localtime\') WHERE id=?'
    ).run(c.position, c.basic_salary, c.allowance, c.advance, c.deduction, c.net_salary, c.payment_mode, c.remarks, c.voucher_no, ex.id),
});

/**
 * Production batch sync (upsert mode) — matches on batch_no, syncs header,
 * replaces inputs/outputs children when the Excel batch differs.
 */
function importProductionBatchesSheet(db, data, { log }) {
    const hr = findHeaderRow(data, ['batch no', 'batch_no', 'batch']);
    if (hr < 0) return { ...newSheetResult(), note: 'No header row found' };
    const noI = colIndex(data, hr, ['batch no', 'batch_no', 'batch']);
    const dateI = colIndex(data, hr, ['date']);
    const procI = colIndex(data, hr, ['process type', 'process']);
    const costI = colIndex(data, hr, ['total cost', 'input cost']);
    const noteI = colIndex(data, hr, ['yield note', 'notes', 'remarks']);

    const byNo = new Map();
    for (const r of db.prepare('SELECT * FROM production_batches').all()) byNo.set(normalize(r.batch_no || ''), r);
    const res = newSheetResult();
    const seen = new Set();

    for (let i = hr + 1; i < data.length; i++) {
        const row = data[i];
        const bno = toStr(row && row[noI]).trim();
        if (!bno) continue;
        const key = normalize(bno);
        if (seen.has(key)) { res.skipped++; continue; }
        seen.add(key);
        const date = toBSDate(row[dateI]) || (dateI >= 0 ? toBSDate(row[dateI]) : null);
        if (!date) { res.skipped++; continue; }
        const cand = {
            batch_no: bno,
            date,
            process_type: toStr(procI >= 0 ? row[procI] : '').trim() || 'DIRECT_MIX',
            total_cost: costI >= 0 ? toNum(row[costI]) : 0,
            yield_note: noteI >= 0 ? toStr(row[noteI]).trim() : '',
        };
        const existing = byNo.get(key);
        if (!existing) {
            const info = db.prepare('INSERT INTO production_batches (batch_no, date, process_type, total_cost, yield_note, source) VALUES (?, ?, ?, ?, ?, \'excel\')')
                .run(cand.batch_no, cand.date, cand.process_type, cand.total_cost, cand.yield_note);
            res.added++;
            byNo.set(key, { id: info.lastInsertRowid, ...cand });
        } else if (rowDiffers(existing, cand)) {
            db.prepare('UPDATE production_batches SET date=?, process_type=?, total_cost=?, yield_note=?, updated_at=datetime(\'now\',\'localtime\') WHERE id=?')
                .run(cand.date, cand.process_type, cand.total_cost, cand.yield_note, existing.id);
            res.updated++;
        } else {
            res.unchanged++;
        }
    }
    log(`  ✅ Production batches: ${res.added} added, ${res.updated} updated, ${res.unchanged} unchanged`);
    return res;
}

function importSettingsFromWorkbook(db, workbook, log) {
    const sheetName = workbook.SheetNames.find(n => n.toLowerCase() === 'settings');
    if (!sheetName) return;
    const rows = XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], { header: 1, defval: '' });
    const get = (label) => {
        for (const r of rows) {
            if (String(r[0] ?? '').trim().startsWith(label)) {
                const v = String(r[1] ?? '').trim();
                return /^\[.*\]$/.test(v) ? '' : v; // skip [placeholder] cells
            }
        }
        return '';
    };
    const pan = get('PAN / VAT No:');
    const map = {
        business_name: get('Business Name:'),
        business_address: [get('Address Line 1:'), get('Address Line 2:')].filter(Boolean).join(', '),
        business_phone: get('Phone:'),
        business_email: get('Email:'),
        business_pan: pan,
        business_pan_vat: pan,
    };
    const setStmt = db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)');
    const lookup = db.prepare('SELECT value FROM settings WHERE key = ?');
    // The schema pre-seeds a generic placeholder name; treat it as "not set"
    // so the real company name from the workbook can take its place.
    const GENERIC_DEFAULTS = new Set(['Prarambha Account & Stock Management']);
    let seeded = 0;
    db.transaction(() => {
        for (const [key, value] of Object.entries(map)) {
            if (!value) continue;
            const existing = lookup.get(key);
            const cur = existing ? String(existing.value ?? '').trim() : '';
            if (cur !== '' && !GENERIC_DEFAULTS.has(cur)) continue;
            setStmt.run(key, value);
            seeded++;
        }
    })();
    if (seeded) log(`  ⚙️  Seeded ${seeded} company setting(s) from the Settings sheet (filled blanks only).`);
}

// ------------------------------------------------
// SALARY ADVANCE sheet -> persistent salary_records + employees master.
// SALARY PAYMENT rows become salary records (deduped by voucher no);
// advance rows are skipped here — they are already posted through the
// PETTY CASH advance import (verified in the live ledger).
// ------------------------------------------------
function ensureEmployeesTable(db) {
    db.exec(`CREATE TABLE IF NOT EXISTS employees (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        code TEXT DEFAULT '',
        name TEXT NOT NULL,
        position TEXT DEFAULT '',
        phone TEXT DEFAULT '',
        monthly_salary REAL DEFAULT 0.0,
        active INTEGER DEFAULT 1,
        notes TEXT DEFAULT '',
        created_at TEXT DEFAULT (datetime('now','localtime')),
        updated_at TEXT DEFAULT (datetime('now','localtime'))
    )`);
}

// ---------------------------------------------------------------
// Salary Advance sheet → salary_records.
//
// The workbook ships this sheet in TWO layouts, so the reader DETECTS the
// header instead of assuming one (hardcoding column positions silently
// shifted every field when the sheet was re-exported by the app, which
// collapsed all rows into a single voucher "duplicate" and dropped every
// employee except one — the Phase-9 salary bug):
//
//  A) generic export layout (current sheet):
//     ID | Employee Name | Position | Month | Basic | Allowance | Advance |
//     Deduction | Net | Payment Date | Mode | Remarks
//     → upsert keyed on month + employee name; employees resolved/created
//       from the rows themselves (no hardcoded employee names anywhere).
//
//  B) legacy statement layout (old workbooks):
//     Date | AD | Voucher | EmpID | Name | Dept | Description | Advance |
//     SALARY PAYMENT | Balance | Mode | Approved | Remarks
//     → kept for old files; dedupes on a NON-EMPTY voucher only.
// ---------------------------------------------------------------

// BS month names as written in payroll remarks ("2083 SHRAWAN SALARY").
const _BS_MONTH_NAMES = {
    baisakh: 1, jestha: 2, jeth: 2, asar: 3, asadhar: 3, ashadh: 3,
    shrawan: 4, sravan: 4, savan: 4,
    bhadra: 5, bhadaw: 5,
    ashoj: 6, aswin: 6, ashwin: 6,
    kartik: 7, mangsir: 8, mansir: 8,
    push: 9, poush: 9, poush: 9,
    magh: 10, falgun: 11, phalgun: 11,
    chaitra: 12, chait: 12
};

/**
 * Payroll month from a remarks cell like "2083 SHRAWAN SALARY 15-32".
 * The sheet's Month column is stale on re-entered rows (rows for SHRAWAN and
 * BHADRA still carried 2083-03), which collapsed 9 employee-months into 4 and
 * silently dropped Rs 66,000 of salary payments — the remarks state the real
 * month explicitly, so they win whenever present.
 * @returns {string|null} 'YYYY-MM' or null
 */
/**
 * '2083-3', '2083/03', '2083-03-31', 2083-03 → '2083-03'. Anything that is not a
 * real BS year-month is null, so the caller can fall back to another cell.
 * @returns {string|null}
 */
function normalizePayrollMonth(value) {
    const m = String(value === null || value === undefined ? '' : value).trim()
        .match(/^(20[89]\d)[\/-](\d{1,2})(?:[\/-]\d{1,2})?$/);
    if (!m) return null;
    const monthNo = parseInt(m[2], 10);
    if (!(monthNo >= 1 && monthNo <= 12)) return null;
    return `${m[1]}-${pad2(monthNo)}`;
}

function bsMonthFromRemarks(text) {
    const t = String(text || '').toLowerCase();
    if (!t) return null;
    const ym = t.match(/\b(?:19|20)\d{2}\b/);
    if (!ym) return null;
    const mm = t.match(/\b(baisakh|jestha|jeth|asar|asadhar|ashadh|shrawan|sravan|savan|bhadra|bhadaw|ashoj|ashwin|aswin|kartik|mangsir|mansir|push|poush|poush|magh|falgun|phalgun|chaitra|chait)\b/);
    if (!mm) return null;
    return `${ym[0]}-${String(_BS_MONTH_NAMES[mm[1]]).padStart(2, '0')}`;
}

function importSalaryAdvanceSheet(db, data, { log }) {
    ensureEmployeesTable(db);
    const hr = (data || []).findIndex((row, idx) => {
        if (idx > 12) return false;
        const cells = (row || []).map(c => toStr(c).trim().toLowerCase());
        return cells.some(c => c.startsWith('month')) &&
               cells.some(c => c.includes('employee') || c === 'name');
    });
    if (hr >= 0) return importSalaryGenericSheet(db, data, hr, { log });
    return importSalaryLegacySheet(db, data, { log });
}

function importSalaryGenericSheet(db, data, hr, { log }) {
    const header = (data[hr] || []).map(c => toStr(c).trim().toLowerCase());
    const col = (names) => {
        for (const n of names) {
            let i = header.indexOf(n);
            if (i >= 0) return i;
            i = header.findIndex(c => c.startsWith(n));   // "month *" → "month"
            if (i >= 0) return i;
        }
        return -1;
    };
    const cId = col(['id']);
    const cName = col(['employee name', 'employee', 'name']);
    const cPos = col(['position', 'designation']);
    const cMonth = col(['month']);
    const cBasic = col(['basic salary', 'basic']);
    const cAllow = col(['allowance']);
    const cAdv = col(['advance']);
    const cDed = col(['deduction']);
    const cNet = col(['net salary', 'net']);
    const cPayDate = col(['payment date', 'payment_date']);
    const cMode = col(['payment mode', 'mode']);
    const cRemarks = col(['remarks', 'notes']);
    const res = { added: 0, updated: 0, unchanged: 0, skipped: 0, failed: 0 };
    if (cName < 0 || cMonth < 0) {
        log('  ⚠️  Salary Advance sheet: no header row found');
        return { ...res, note: 'No header row found' };
    }

    const { resolveEmployee } = require('./operations/salary');
    const findEmp = (rawName, empCode, dept) => {
        const name = String(rawName || '').replace(/\s*\([^)]*\)\s*/g, ' ').replace(/\s+/g, ' ').trim();
        // D6: resolve against the master (case/space/spelling-insensitive) so
        // "SARASWATI RAYMAJHI" lands on "Sawaswati Rayamajhi" instead of
        // creating a second employee on every import.
        const hit = resolveEmployee(db, name);
        if (hit) return { id: hit.id, name: hit.name, position: hit.position || '' };
        const code = String(empCode || '').trim() || ('EMP-' + String(Date.now()).slice(-6));
        const ins = db.prepare(`INSERT INTO employees (code, name, position, notes) VALUES (?, ?, ?, 'Imported from Salary Advance sheet')`);
        ins.run(code, name, String(dept || '').trim());
        return { id: Number(db.prepare('SELECT last_insert_rowid() AS id').get().id), name, position: String(dept || '').trim() };
    };
    const findExisting = db.prepare(
        'SELECT * FROM salary_records WHERE month=? AND LOWER(employee_name)=LOWER(?) ORDER BY id DESC LIMIT 1'
    );
    // Second, equally stable key: the same employee paid on the same day. A row
    // saved earlier under a wrong month (the remarks-override bug) is corrected
    // in place instead of being duplicated under the right month.
    const findExistingByPayDate = db.prepare(
        'SELECT * FROM salary_records WHERE payment_date=? AND LOWER(employee_name)=LOWER(?) ORDER BY id DESC LIMIT 1'
    );
    const insert = db.prepare(`INSERT INTO salary_records
        (employee_id, employee_name, position, month, basic_salary, allowance, advance, deduction, net_salary, payment_date, payment_mode, remarks, voucher_no)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    const update = db.prepare(`UPDATE salary_records SET
        employee_id=?, position=?, basic_salary=?, allowance=?, advance=?, deduction=?, net_salary=?,
        payment_date=?, payment_mode=?, remarks=?, updated_at=datetime('now','localtime')
        WHERE id=?`);
    const seen = new Set();

    for (let i = hr + 1; i < data.length; i++) {
        const row = data[i];
        if (!row) continue;
        const rawName = toStr(row[cName]);
        const sheetMonth = toStr(row[cMonth]);
        if (!rawName || !sheetMonth) { if (row.some(x => toStr(x) !== '')) res.skipped++; continue; }
        const pos = cPos >= 0 ? toStr(row[cPos]) : '';
        const remarks = cRemarks >= 0 ? toStr(row[cRemarks]) : '';
        // Which cell states the payroll month? The Month column when it holds a
        // real year-month, because it agrees with the payment date in every
        // current workbook row (Dairy_Accounts_Professional 76: Month 2083-05 ↔
        // paid 2083-05-31). Only when the column is blank/invalid do we fall
        // back to the payment date, and only then to the remarks. Remarks are
        // LAST because operators copy one remark down a block of rows — the 76
        // sheet has "2083 SHRAWAN SALARY" on Bhadra rows, and trusting it
        // collapsed different employee-months into one and dropped 4 records.
        const month = normalizePayrollMonth(sheetMonth)
            || normalizePayrollMonth(cPayDate >= 0 ? toBSDate(row[cPayDate]) : null)
            || bsMonthFromRemarks(remarks)
            || sheetMonth;
        const emp = findEmp(rawName, cId >= 0 ? row[cId] : '', pos);
        const name = emp.name;                       // canonical master name
        const key = month + '|' + normalize(name);
        if (seen.has(key)) { res.skipped++; continue; }   // duplicate row inside the sheet
        seen.add(key);
        try {
            const basic = toNum(row[cBasic]);
            const allowance = toNum(row[cAllow]);
            const advance = toNum(row[cAdv]);
            const deduction = toNum(row[cDed]);
            const net = toNum(row[cNet]) || (basic + allowance - advance - deduction);
            const payDate = cPayDate >= 0 ? toBSDate(row[cPayDate]) : null;
            const mode = mapPaymentMode(row[cMode]) || 'cash';
            const employeeId = emp.id;
            const cand = {
                employee_id: employeeId,
                employee_name: name,
                position: pos,
                month,
                basic_salary: basic,
                allowance,
                advance,
                deduction,
                net_salary: net,
                payment_date: payDate,
                payment_mode: mode,
                remarks
            };
            const existing = findExisting.get(month, name)
                || (cand.payment_date ? findExistingByPayDate.get(cand.payment_date, name) : null);
            if (!existing) {
                insert.run(cand.employee_id, cand.employee_name, cand.position, cand.month,
                    cand.basic_salary, cand.allowance, cand.advance, cand.deduction, cand.net_salary,
                    cand.payment_date, cand.payment_mode, cand.remarks, '');
                res.added++;
            } else if (rowDiffers(existing, { ...cand, month })) {
                // Month is part of the correction: a record saved under a stale
                // month is moved to the month the sheet actually states.
                db.prepare("UPDATE salary_records SET month=? WHERE id=?").run(month, existing.id);
                update.run(cand.employee_id, cand.position, cand.basic_salary, cand.allowance,
                    cand.advance, cand.deduction, cand.net_salary, cand.payment_date,
                    cand.payment_mode, cand.remarks, existing.id);
                res.updated++;
            } else {
                res.unchanged++;
            }
        } catch (e) {
            res.failed++;
            log(`  ⚠️ Salary row ${i + 1} failed: ${e.message}`);
        }
    }
    log(`  💰 Salary: ${res.added} added, ${res.updated} updated, ${res.unchanged} unchanged`
        + (res.skipped ? `, ${res.skipped} skipped` : '') + (res.failed ? `, ${res.failed} FAILED` : ''));
    return res;
}

function importSalaryLegacySheet(db, data, { log }) {
    ensureEmployeesTable(db);
    // Cols: 0 Date, 1 AD, 2 Voucher, 3 EmpID, 4 Name, 5 Dept, 6 Description,
    //       7 Advance, 8 SALARY PAYMENT, 9 Balance, 10 Mode, 11 Approved, 12 Remarks
    const findEmp = (rawName, empId, dept) => {
        let name = String(rawName || '').replace(/\s*\([^)]*\)\s*/g, ' ').replace(/\s+/g, ' ').trim();
        const { resolveEmployee } = require('./operations/salary');
        const hit = resolveEmployee(db, name);
        if (hit) return hit.id;
        const ins = db.prepare(`INSERT INTO employees (code, name, position, notes) VALUES (?, ?, ?, 'Imported from Salary Advance sheet')`);
        const code = String(empId || '').trim() || ('EMP-' + String(Date.now()).slice(-6));
        ins.run(code, name || ('Employee ' + code), String(dept || '').trim());
        return Number(db.prepare('SELECT last_insert_rowid() AS id').get().id);
    };
    const existing = new Set(
        db.prepare("SELECT voucher_no FROM salary_records WHERE voucher_no IS NOT NULL AND voucher_no != ''").all().map(r => r.voucher_no)
    );
    const insert = db.prepare(`
        INSERT INTO salary_records (employee_id, employee_name, position, month, basic_salary, net_salary, payment_date, payment_mode, remarks, voucher_no)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const monthOf = (bsDate) => String(bsDate || '').substring(0, 7);
    const report = { imported: 0, skipped_dup: 0, undated: 0 };

    for (let i = 3; i < data.length; i++) {
        const r = data[i];
        if (!r) continue;
        const date = toBSDate(r[0]);
        const voucher = toStr(r[2]);
        const salaryPaid = toNum(r[8]);
        if (!date || !voucher) { if (r.some(x => toStr(x) !== '')) report.undated++; continue; }
        if (salaryPaid <= 0) continue;      // advance row → already imported via PETTY CASH
        // Dedupe ONLY on a real voucher. An empty voucher must never make every
        // subsequent row look like a duplicate of the previous one.
        if (voucher && existing.has(voucher)) { report.skipped_dup++; continue; }

        const empName = toStr(r[4]);
        const empId = findEmp(empName, r[3], r[5]);
        const empRow = db.prepare('SELECT name, position FROM employees WHERE id = ?').get(empId);
        insert.run(
            empId, empRow ? empRow.name : empName, empRow ? empRow.position : '',
            monthOf(date), salaryPaid, salaryPaid, date,
            (toStr(r[10]) || 'CASH').toLowerCase(), toStr(r[12]) || voucher, voucher
        );
        if (voucher) existing.add(voucher);
        report.imported++;
    }
    log(`  💰 Salary: ${report.imported} salary payment(s) imported as persistent salary_records` +
        (report.skipped_dup ? `, ${report.skipped_dup} duplicates skipped` : ''));
    return report;
}

function runExcelImport(db, excelPath, opts = {}) {
    const mode = opts.mode || 'fresh';
    const log = opts.log || ((msg) => console.log(msg));

    log('');
    log(`  🐄  Prarambha — Excel Import (${mode === 'fresh' ? 'fresh - clears & re-imports transactional data' : 'upsert - adds new / updates existing, no deletions'})`);
    log('  ═══════════════════════════════════════════════════════');

    if (!fs.existsSync(excelPath)) {
        throw new Error(`Excel file not found: ${excelPath}`);
    }

    log('  📂 Loading workbook...');
    // NOTE: no cellDates — this workbook stores BS dates as raw serial numbers
    // (>= 60000) and AD dates as serials (< 60000). Keeping them as numbers makes
    // the conversion deterministic (no timezone shifts from Date objects).
    const workbook = XLSX.readFile(excelPath);
    log(`  ✅ Found ${workbook.SheetNames.length} sheets`);

    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');

    // Seed company settings (name, PAN, contact…) from the Settings sheet —
    // fill-blank only, so values already set in the app always win.
    importSettingsFromWorkbook(db, workbook, log);

    if (mode === 'fresh') {
        log('\n  🗑️  Clearing existing transactional data...');
        // Issued documents are guarded by delete-blocking triggers. A fresh
        // re-import is an explicit admin action that clears all transactional
        // history before re-reading the workbook, so the three guards are
        // lifted for this clear only and put back straight after. Leaving
        // them on made the clear fail silently (the catch below) and the
        // re-import then left party statements showing only payment rows.
        const deleteGuards = ['sales_block_delete_issued', 'purchases_block_delete_issued', 'payments_block_delete_numbered'];
        const guardSql = [];
        for (const name of deleteGuards) {
            try {
                const row = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = ?").get(name);
                if (row && row.sql) { guardSql.push(row.sql); db.exec(`DROP TRIGGER ${name}`); }
            } catch (e) { /* trigger absent or not readable — nothing to lift */ }
        }
        try {
            db.transaction(() => {
                for (const t of TRANSACTIONAL_TABLES) {
                    try { db.prepare(`DELETE FROM ${t}`).run(); } catch (e) {
                        // A table that cannot be cleared (e.g. a trigger still on)
                        // must be said out loud: a silent partial clear is what
                        // hid the milk rows from the statement.
                        log(`  ⚠️  Could not clear ${t}: ${e.message}`);
                    }
                }
                db.prepare('UPDATE parties SET opening_balance = 0').run();
                db.prepare('UPDATE products SET opening_stock = 0').run();
            })();
        } finally {
            for (const sql of guardSql) { try { db.exec(sql); } catch (e) { /* recreated on next startup */ } }
        }
        log('  ✅ Transactional data cleared');
    }

    buildPartyIndex(db);
    buildProductIndex(db);
    autoCreatedParties = 0;

    const results = { mode };

    // Sheet loader that returns data + detected header row index
    const sheet = (name, expectedHeaders) => {
        if (!workbook.SheetNames.includes(name)) return null;
        const data = XLSX.utils.sheet_to_json(workbook.Sheets[name], { header: 1, defval: '' });
        if (data.length < 2) return null;

        // Detect header row dynamically (handles preamble rows)
        const headerRowIndex = expectedHeaders ? findHeaderRowIndex(data, expectedHeaders) : 1;

        return {
            data,
            headerRowIndex,
            SHEET_DATA_START_ROW: headerRowIndex + 1
        };
    };

    // 1. Parties
    const partySheet = sheet('Party_Master', ['party name', 'name']);
    if (partySheet) {
        results.parties = importParties(db, partySheet, { mode, log });
        buildPartyIndex(db);
    }

    // 1.5 Party emails
    const emailSheet = sheet('Party Email', ['party', 'email']);
    if (emailSheet) {
        results.partyEmails = importPartyEmails(db, emailSheet.data, { mode, log });
    }

    // 2. Products
    const productSheet = sheet('Stock_Master', ['product', 'item name']);
    if (productSheet) {
        results.products = importProducts(db, productSheet, { mode, log });
        buildProductIndex(db);
    }

    // Every module posts its own party-ledger row, in BOTH modes, from the
    // worksheet that owns the transaction. Fresh mode used to import the
    // workbook's Party_Ledger sheet instead and switch these off, which made the
    // consolidated copy a second source for the same transactions: 2,815 of 2,838
    // `sale` ledger rows had a reference_id like `OPN-1001` / `BILL-5001` and no
    // matching `sales` / `purchases` row. One transaction, one source.
    const genLedger = true;

    // 3. Sales
    const salesSheet = sheet('Sales_Entry', ['date', 'invoice', 'bill']);
    if (salesSheet && salesSheet.data.length > 2) {
        results.sales = importSales(db, salesSheet, { mode, log, genLedger });
    }

    // 4. Purchases
    const purchaseSheet = sheet('Purchase_Entry', ['date', 'bill', 'billno']);
    if (purchaseSheet && purchaseSheet.data.length > 2) {
        results.purchases = importPurchases(db, purchaseSheet, { mode, log, genLedger });
    }

    // 5. Collections → payments
    const collSheetName = workbook.SheetNames.includes('Collection') ? 'Collection'
        : workbook.SheetNames.includes('Cash_Collection') ? 'Cash_Collection' : null;
    if (collSheetName) {
        const data = XLSX.utils.sheet_to_json(workbook.Sheets[collSheetName], { header: 1, defval: '' });
        if (data.length > 2) {
            results.collections = importCollections(db, data, { mode, log, genLedger });
        }
    }

    // 5b. Milk_Collections → milk_collections (ADD/UPDATE/UNCHANGED)
    const milkSheetName = workbook.SheetNames.includes('Milk_Collections') ? 'Milk_Collections' : null;
    if (milkSheetName) {
        const milkData = XLSX.utils.sheet_to_json(workbook.Sheets[milkSheetName], { header: 1, defval: '' });
        if (milkData.length > 1) {
            results.milkCollections = importMilkCollectionsSheet(db, milkData, { mode, log });
        } else {
            results.milkCollections = absentSheetResult();
        }
    } else {
        results.milkCollections = absentSheetResult();
    }

    // 6. Party_Ledger is a CONSOLIDATED, formula-driven copy of Sales_Entry,
    //    Purchase_Entry, Collection, Payment, Expenses, PETTY CASH and Advance.
    //    It is never imported: every one of those transactions is read from its
    //    own worksheet above, so reading the ledger copy as well would double
    //    every one of them. It stays available as a reporting view; the app
    //    derives statements from the modules (shared/operations/party_ledger.js).
    results.ledger = {
        skipped: true,
        sheet: 'Party_Ledger',
        reason: 'Consolidated reporting sheet — its rows are copies of the register '
            + 'sheets and are imported from those sheets instead.',
        added: 0, updated: 0, unchanged: 0
    };
    log('  ⏭️  Party_Ledger skipped by design (reporting sheet, not a transaction source)');

    // Fresh mode: derive mixing/production batches from the imported data,
    // rebuild the stock ledger, then derive documented shortfall batches for
    // anything still negative and rebuild once more with them included.
    if (mode === 'fresh') {
        results.production = deriveProductionBatches(db, log);
        // First pass is exploratory: it materialises the replayed movements so
        // the documented shortfalls can be measured and given their explicit
        // derived batch. The FINAL pass below is strict — it refuses to finish
        // with any negative balance, so a deficit the workbook does not explain
        // fails the import instead of being written silently.
        clearShortfallBatches(db);
        results.stockMovements = rebuildStockLedger(db, log, { allowNegative: true, exploratory: true });
        const short = deriveShortfallBatches(db, log);
        results.shortfallBatches = short.created;
        results.stockMovements = rebuildStockLedger(db, log);
    } else if (mode === 'upsert') {
        // Add/Update must produce the SAME stock ledger a fresh import does.
        // Imports insert documents (purchases, milk collections, sales,
        // production batches) but only a fresh import rebuilt their stock
        // movements — so an “Add / Update” import recorded milk without ever
        // moving stock (root cause of “Fresh works, Add/Update misses records”,
        // reqs 13 / 20). Manual movements (adjustments, returns) are preserved.
        clearShortfallBatches(db);
        results.stockMovements = rebuildStockLedger(db, log, { preserveManual: true, allowNegative: true, exploratory: true });
        const short = deriveShortfallBatches(db, log);
        results.shortfallBatches = short.created;
        // Strict final pass — see the fresh-mode note above.
        results.stockMovements = rebuildStockLedger(db, log, { preserveManual: true });
    }

    // 7. Petty cash register (payments + advances with ledger postings)
    const pettySheetName = workbook.SheetNames.includes('PETTY CASH') ? 'PETTY CASH' : null;
    if (pettySheetName) {
        const data = XLSX.utils.sheet_to_json(workbook.Sheets[pettySheetName], { header: 1, defval: '' });
        if (data.length > 3) {
            results.pettyCash = importPettyCashSheet(db, data, { mode, log });
        }
    }

    // 7b. Payment / Expenses / Advance registers — the vouchers that live in
    // their own sheets instead of PETTY CASH (see importRegisterSheets).
    results.registers = importRegisterSheets(db, workbook, { mode, log });

    // 7c. Make sure every party-linked register row has exactly one statement
    // posting (Payment register debit, petty voucher rows, expense bill/paid).
    // Idempotent; also repairs rows a previous import left unposted.
    try {
        const { ensurePartyStatementRows } = require('./operations/statement_repair');
        const repair = ensurePartyStatementRows(db);
        results.statementRepair = repair;
        log(`  🔗 Party statements: ${repair.payments_posted} payment(s), ${repair.petty_posted} petty voucher(s), ${repair.expenses_posted} expense(s) posted`
            + (repair.skipped ? `, ${repair.skipped} already present` : '')
            + (repair.errors.length ? `, ⚠️ ${repair.errors.length} failed` : ''));
    } catch (e) {
        log(`  ⚠️ Party statement repair failed: ${e.message}`);
    }

    // 7d. Link every purchase statement row to the milk collections of its own
    // bill. The statement used to re-discover that link by amount alone, which
    // hid collections whose workbook ledger line carried a different figure;
    // the importer knows the document (`purchase_ref_id`), so the link is
    // recorded here. Idempotent; amounts are never touched.
    try {
        const { repairMilkLinks } = require('./operations/milk_links');
        const milkLinks = repairMilkLinks(db);
        results.milkLinks = milkLinks;
        log(`  🔗 Milk links: ${milkLinks.linked} collection(s) linked to purchase rows`
            + (milkLinks.orphans_removed ? `, ${milkLinks.orphans_removed} stale link(s) removed` : '')
            + (milkLinks.ambiguous ? `, ${milkLinks.ambiguous} row(s) left unlinked` : ''));
    } catch (e) {
        log(`  ⚠️ Milk link repair failed: ${e.message}`);
    }

    // 8. Bank transactions — the workbook's three statement sheets
    //    (BANK GBIME, BANK PRARAMBHA, BANK SUSHIL), each row posted to the
    //    account its sheet owns. Older workbooks keep one BANK RECON sheet;
    //    that layout is still supported when the three sheets are absent.
    const threeBankReport = importBankSheets(db, workbook, { log });
    if (threeBankReport) {
        results.bank = threeBankReport;
    } else {
        const bankSheetName = workbook.SheetNames.includes('BANK RECON') ? 'BANK RECON' : null;
        if (bankSheetName) {
            const data = XLSX.utils.sheet_to_json(workbook.Sheets[bankSheetName], { header: 1, defval: '' });
            if (data.length > 4) {
                results.bank = importBankReconSheet(db, data, { mode, log });
            }
        }
    }

    // 9. Physical cash denomination counts
    const demonSheetName = workbook.SheetNames.includes('Cash_Demon') ? 'Cash_Demon' : null;
    if (demonSheetName) {
        const data = XLSX.utils.sheet_to_json(workbook.Sheets[demonSheetName], { header: 1, defval: '' });
        if (data.length > 4) {
            results.cashDemon = importCashDemonSheet(db, data, { mode, log });
        }
    }

    // 10. Salary Advance sheet → persistent salary records (+ employees master)
    //     The operator's workbook renames this sheet (“Salary Advance” →
    //     “Salary”) as it is re-exported; taking the first name that exists used
    //     to skip payroll silently. The layout is detected inside the importer,
    //     so any of these names is safe.
    results.salary = absentSheetResult();
    const salarySheetName = ['Salary Advance', 'Salary_Advance', 'Salary'].find((n) => workbook.SheetNames.includes(n));
    if (salarySheetName) {
        const data = XLSX.utils.sheet_to_json(workbook.Sheets[salarySheetName], { header: 1, defval: '' });
        if (data.length > 4) {
            results.salary = importSalaryAdvanceSheet(db, data, { mode, log });
        }
    } else {
        log('  ⚠️  No salary sheet ("Salary Advance" / "Salary") — payroll rows not imported');
    }

    // ---- New datasets (all with ADD/UPDATE/UNCHANGED reporting; missing
    // ---- sheets are reported explicitly, never silently ignored) ----
    results.routes = absentSheetResult();
    const routesSheet = sheet('Routes');
    if (routesSheet) results.routes = importRoutesSheet(db, routesSheet.data, { mode, log });

    results.rateChart = absentSheetResult();
    const rateSheetNames = ['Milk_Rate_Chart', 'Milk_Rate', 'Rate_Chart'];
    const rateSheetName = rateSheetNames.find((n) => workbook.SheetNames.includes(n));
    if (rateSheetName) {
        const data = XLSX.utils.sheet_to_json(workbook.Sheets[rateSheetName], { header: 1, defval: '' });
        if (data.length > 1) results.rateChart = importRateChartSheet(db, data, { mode, log });
    }

    results.vehicleExpenses = absentSheetResult();
    const vehSheetNames = ['Vehicle_Expenses', 'Vehicle Expenses'];
    const vehSheetName = vehSheetNames.find((n) => workbook.SheetNames.includes(n));
    if (vehSheetName) {
        const data = XLSX.utils.sheet_to_json(workbook.Sheets[vehSheetName], { header: 1, defval: '' });
        if (data.length > 1) results.vehicleExpenses = importVehicleExpensesSheet(db, data, { mode, log });
    }

    results.otherExpenses = absentSheetResult();
    const othSheetNames = ['Other_Expenses', 'Other Expenses'];
    const othSheetName = othSheetNames.find((n) => workbook.SheetNames.includes(n));
    if (othSheetName) {
        const data = XLSX.utils.sheet_to_json(workbook.Sheets[othSheetName], { header: 1, defval: '' });
        if (data.length > 1) results.otherExpenses = importOtherExpensesSheet(db, data, { mode, log });
    }

    results.cashDeposits = absentSheetResult();
    const depSheetNames = ['Cash_Deposits', 'Cash Deposits'];
    const depSheetName = depSheetNames.find((n) => workbook.SheetNames.includes(n));
    if (depSheetName) {
        const data = XLSX.utils.sheet_to_json(workbook.Sheets[depSheetName], { header: 1, defval: '' });
        if (data.length > 1) results.cashDeposits = importCashDepositsSheet(db, data, { mode, log });
    }

    results.partnerCapital = absentSheetResult();
    const pcSheetNames = ['Partner_Capital', 'Partner Capital'];
    const pcSheetName = pcSheetNames.find((n) => workbook.SheetNames.includes(n));
    if (pcSheetName) {
        const data = XLSX.utils.sheet_to_json(workbook.Sheets[pcSheetName], { header: 1, defval: '' });
        if (data.length > 1) results.partnerCapital = importPartnerCapitalSheet(db, data, { mode, log });
    }

    results.salaryRecords = absentSheetResult();
    const sal2Names = ['Salary_Records', 'Salary Records'];
    const sal2Name = sal2Names.find((n) => workbook.SheetNames.includes(n));
    if (sal2Name) {
        const data = XLSX.utils.sheet_to_json(workbook.Sheets[sal2Name], { header: 1, defval: '' });
        if (data.length > 1) results.salaryRecords = importSalaryRecordsSheet(db, data, { mode, log });
    }

    results.productionBatches = absentSheetResult();
    const pbNames = ['Production_Batches', 'Production Batches'];
    const pbName = pbNames.find((n) => workbook.SheetNames.includes(n));
    if (pbName) {
        const data = XLSX.utils.sheet_to_json(workbook.Sheets[pbName], { header: 1, defval: '' });
        if (data.length > 1) results.productionBatches = importProductionBatchesSheet(db, data, { mode, log });
    }

    // Re-run advance normalization AFTER the import: migrations ran at database
    // init (before fresh-mode data existed), and the Excel's own Party_Ledger
    // sheet carries the advances as untagged rows — without this pass the
    // Advance Recovery Register reads empty right after a fresh import (D1).
    // Idempotent: it only tags/links rows that are still untagged.
    try {
        const { normalizeAdvances } = require('./operations/accounting');
        const advReport = normalizeAdvances(db);
        if (Object.values(advReport).some(v => v > 0)) {
            results.advanceNormalization = advReport;
            log(`  ♻️  Advance normalization: ${JSON.stringify(advReport)}`);
        }
    } catch (eAdv) {
        log(`  ⚠️  Advance normalization skipped: ${eAdv.message}`);
    }

    // Summary
    log('\n  ═══════════════════════════════════════════════════════');
    log('  📊 IMPORT SUMMARY');
    log('');
    const tables = ['parties', 'products', 'routes', 'milk_rate_chart', 'milk_collections', 'sales', 'sales_items',
        'purchases', 'purchase_items', 'payments', 'ledger_entries', 'stock_movements',
        'milk_lots', 'stock_lots', 'lot_consumptions', 'wastage_records',
        'production_batches', 'production_inputs', 'production_outputs',
        'petty_cash', 'bank_transactions', 'denomination_counts',
        'salary_records', 'vehicle_expenses', 'other_expenses', 'cash_deposits', 'partner_capital'];
    results.tableCounts = {};
    for (const t of tables) {
        try {
            const c = db.prepare(`SELECT COUNT(*) as c FROM ${t}`).get().c;
            results.tableCounts[t] = c;
            log(`  ${t.padEnd(20)}: ${c}`);
        } catch (e) {
            log(`  ${t.padEnd(20)}: error - ${e.message}`);
        }
    }
    if (autoCreatedParties > 0) {
        log(`\n  ⚠️  ${autoCreatedParties} new party(ies) auto-created`);
    }
    log('\n  ✅ Import complete!');
    log('');

    return results;
}

/**
 * CLI entry — opens its own database connection.
 * Used by import-fresh.js / import-excel-upsert.js.
 */
function importExcelFile({ excelPath, dbPath, mode, log }) {
    const Database = require('better-sqlite3');
    const path = require('path');
    const db = new Database(dbPath);
    try {
        return runExcelImport(db, excelPath, { mode, log });
    } finally {
        db.close();
    }
}

/**
 * Today's business date in BS, computed from LOCAL time.
 * The single default for report date bounds and new-record dates:
 * new Date().toISOString() is UTC (wrong calendar day before 05:45 Nepal
 * time) and AD (never matches BS-stored rows) — a bound falling back to it
 * excluded every row and returned empty results.
 */
function todayBSDate() {
    const n = new Date();
    const ad = `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')}`;
    try { return bsToday() || adToBS(ad) || ad; } catch (e) { return ad; }
}

module.exports = {
    runExcelImport,
    importExcelFile,
    importPurchases,
    importCollections,
    importPettyCashSheet,
    buildPartyIndex,
    rebuildStockLedger,
    deriveShortfallBatches,
    importRoutesSheet,
    importRateChartSheet,
    importVehicleExpensesSheet,
    importOtherExpensesSheet,
    importCashDepositsSheet,
    importPartnerCapitalSheet,
    importSalaryRecordsSheet,
    importProductionBatchesSheet,
    importMilkCollectionsSheet,
    absentSheetResult,
    backfillMilkCollectionsFromPurchases,
    deriveProductionBatches,
    importSalaryAdvanceSheet,
    importRegisterSheets,
    postPaymentRegisterRows,
    REGISTER_SHEET_NAMES,
    importBankSheets,
    importBankReconSheet,
    BANK_ACCOUNT_SHEETS,
    bsMonthFromRemarks,
    adToBS,
    todayBSDate,
    bsToAD,
    toBSDate,
    TRANSACTIONAL_TABLES
};