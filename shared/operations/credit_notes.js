/**
 * Prarambha Account & Stock Management — Credit / Debit Notes & Returns
 * =====================================================================
 * A credit note is a sales return (goods come back from a customer, the
 * customer's receivable is reduced). A debit note is a purchase return
 * (goods go back to a supplier, our payable is reduced).
 *
 * Both use the controlled numbering layer (CN- / DN- per fiscal year) and
 * keep the issued note forever. Reversal is a cancellation with a reason.
 */

const documents = require('./documents');
const { round2 } = require('./accounting');
const { logAudit } = require('./audit');
const bsCalendar = require('../bs-calendar');
const settingsOps = require('./tax_and_statutory_settings');

function ensureCreditNoteTables(db) {
    db.exec(`
        CREATE TABLE IF NOT EXISTS credit_notes (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            note_type TEXT NOT NULL CHECK(note_type IN ('credit', 'debit')),
            note_no TEXT NOT NULL DEFAULT '',
            date TEXT NOT NULL DEFAULT (date('now', 'localtime')),
            party_id INTEGER NOT NULL,
            against_type TEXT DEFAULT '',
            against_id INTEGER DEFAULT NULL,
            against_no TEXT DEFAULT '',
            reason TEXT DEFAULT '',
            subtotal REAL DEFAULT 0.0,
            vat_amount REAL DEFAULT 0.0,
            total REAL DEFAULT 0.0,
            restock INTEGER NOT NULL DEFAULT 1,
            doc_status TEXT NOT NULL DEFAULT 'issued',
            issued_at TEXT DEFAULT '',
            issued_by INTEGER DEFAULT NULL,
            cancelled_at TEXT DEFAULT '',
            cancelled_by INTEGER DEFAULT NULL,
            cancellation_id INTEGER DEFAULT NULL,
            notes TEXT DEFAULT '',
            created_by INTEGER DEFAULT NULL,
            created_at TEXT DEFAULT (datetime('now', 'localtime')),
            updated_at TEXT DEFAULT (datetime('now', 'localtime')),
            FOREIGN KEY (party_id) REFERENCES parties(id)
        );
        CREATE TABLE IF NOT EXISTS credit_note_items (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            note_id INTEGER NOT NULL,
            product_id INTEGER DEFAULT NULL,
            product_name TEXT NOT NULL DEFAULT '',
            quantity REAL NOT NULL DEFAULT 0.0,
            unit TEXT DEFAULT 'kg',
            rate REAL NOT NULL DEFAULT 0.0,
            amount REAL NOT NULL DEFAULT 0.0,
            stock_quantity REAL DEFAULT 0.0,
            stock_unit TEXT DEFAULT '',
            vat_rate REAL DEFAULT 0.0,
            vat_amount REAL DEFAULT 0.0,
            restock INTEGER NOT NULL DEFAULT 1,
            FOREIGN KEY (note_id) REFERENCES credit_notes(id) ON DELETE CASCADE,
            FOREIGN KEY (product_id) REFERENCES products(id)
        );
        CREATE INDEX IF NOT EXISTS idx_credit_notes_party ON credit_notes(party_id);
        CREATE INDEX IF NOT EXISTS idx_credit_notes_date ON credit_notes(date);
        CREATE INDEX IF NOT EXISTS idx_credit_note_items_note ON credit_note_items(note_id);
    `);
}

function _checkNegativeStock(db, newBalance, productName) {
    if (newBalance < 0) {
        const allowNeg = db.prepare("SELECT value FROM settings WHERE key = 'allow_negative_stock'").get();
        if (!allowNeg || allowNeg.value !== '1') throw new Error(`Negative stock not allowed for: ${productName}`);
    }
}

function _stockBalance(db, productId) {
    const last = db.prepare('SELECT balance_after FROM stock_movements WHERE product_id = ? ORDER BY id DESC LIMIT 1').get(productId);
    return last ? Number(last.balance_after) || 0 : 0;
}

function listCreditNotes(db, { note_type, from_date, to_date, party_id } = {}) {
    ensureCreditNoteTables(db);
    let q = `SELECT n.*, p.name as party_name, p.pan_vat as party_pan
             FROM credit_notes n LEFT JOIN parties p ON n.party_id = p.id WHERE 1=1`;
    const params = [];
    if (note_type) { q += ' AND n.note_type = ?'; params.push(note_type); }
    if (from_date) { q += ' AND n.date >= ?'; params.push(from_date); }
    if (to_date) { q += ' AND n.date <= ?'; params.push(to_date); }
    if (party_id) { q += ' AND n.party_id = ?'; params.push(party_id); }
    q += ' ORDER BY n.date DESC, n.id DESC';
    return db.prepare(q).all(...params);
}

function getCreditNote(db, id) {
    ensureCreditNoteTables(db);
    const note = db.prepare(
        `SELECT n.*, p.name as party_name, p.address as party_address, p.phone as party_phone, p.pan_vat as party_pan
         FROM credit_notes n LEFT JOIN parties p ON n.party_id = p.id WHERE n.id = ?`
    ).get(id);
    if (!note) return null;
    return { ...note, items: db.prepare('SELECT * FROM credit_note_items WHERE note_id = ? ORDER BY id').all(id) };
}

/**
 * Create a credit note (sales return) or debit note (purchase return).
 */
function saveCreditNote(db, data = {}) {
    const noteType = String(data.note_type || '').toLowerCase();
    if (noteType !== 'credit' && noteType !== 'debit') throw new Error('note_type must be "credit" or "debit"');
    const dateCheck = bsCalendar.validateBSDate(data.date);
    if (!dateCheck.valid) throw new Error('Note date: ' + dateCheck.reason);
    require('./period_locks').assertPeriodOpen(db, [data.date], 'Credit / debit note');
    if (!Number.isFinite(Number(data.party_id)) || Number(data.party_id) <= 0) throw new Error('A valid party is required');
    if (!db.prepare('SELECT id FROM parties WHERE id = ?').get(data.party_id)) throw new Error('Party not found');
    if (!Array.isArray(data.items) || data.items.length === 0) throw new Error('At least one item is required');
    const reason = String(data.reason || '').trim();
    if (reason.length < 3) throw new Error('A reason of at least 3 characters is required');

    const trx = db.transaction(() => {
        ensureCreditNoteTables(db);
        const docType = noteType === 'credit' ? 'credit_note' : 'debit_note';
        const noteNo = documents.takeDocumentNo(db, docType, data.date);
        const settings = settingsOps.getStatutorySettings(db);
        const restockDefault = data.restock == null ? 1 : (data.restock ? 1 : 0);

        const items = data.items.map(it => {
            const qty = Number(it.quantity);
            const rate = Number(it.rate);
            if (!Number.isFinite(qty) || qty <= 0) throw new Error('Each note quantity must be greater than 0');
            if (!Number.isFinite(rate) || rate < 0) throw new Error('Each note rate must be a non-negative number');
            const product = it.product_id ? db.prepare('SELECT * FROM products WHERE id = ?').get(it.product_id) : null;
            const name = String(it.product_name || (product && product.name) || '').trim();
            if (!name) throw new Error('Each note line needs a product name');
            const amount = round2(qty * rate);
            let vatRate = it.vat_rate != null && it.vat_rate !== '' ? Number(it.vat_rate)
                : settingsOps.productVatRate(product, 0);
            const vat = round2((amount * vatRate) / 100);
            const unit = it.unit || (product && product.unit) || 'kg';
            const stockQty = product ? qty : 0; // stock uses the recorded unit for now
            const restock = it.restock == null ? restockDefault : (it.restock ? 1 : 0);
            return {
                product_id: it.product_id || null,
                product_name: name,
                quantity: qty,
                unit,
                rate: round2(rate),
                amount,
                vat_rate: vatRate,
                vat_amount: vat,
                stock_quantity: stockQty,
                stock_unit: unit,
                restock
            };
        });

        const subtotal = round2(items.reduce((s, it) => s + it.amount, 0));
        const vatAmount = round2(items.reduce((s, it) => s + it.vat_amount, 0));
        const total = round2(subtotal + vatAmount);

        const ins = db.prepare(`
            INSERT INTO credit_notes
                (note_type, note_no, date, party_id, against_type, against_id, against_no, reason,
                 subtotal, vat_amount, total, restock, doc_status, issued_at, issued_by, notes, created_by)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'issued', datetime('now','localtime'), ?, ?, ?)
        `).run(
            noteType, noteNo, data.date, data.party_id,
            data.against_type || '', data.against_id || null, data.against_no || '',
            reason, subtotal, vatAmount, total, restockDefault,
            data.created_by || null, data.notes || '', data.created_by || null
        );
        const noteId = ins.lastInsertRowid;

        for (const it of items) {
            db.prepare(`
                INSERT INTO credit_note_items
                    (note_id, product_id, product_name, quantity, unit, rate, amount,
                     stock_quantity, stock_unit, vat_rate, vat_amount, restock)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `).run(noteId, it.product_id, it.product_name, it.quantity, it.unit, it.rate, it.amount,
                it.stock_quantity, it.stock_unit, it.vat_rate, it.vat_amount, it.restock);

            if (!it.product_id || !it.restock) continue;
            const current = _stockBalance(db, it.product_id);
            if (noteType === 'credit') {
                // Customer returns goods: stock comes back in.
                const newBalance = current + it.stock_quantity;
                db.prepare(
                    "INSERT INTO stock_movements (product_id, date, type, reference_type, reference_id, inward_qty, outward_qty, balance_after, rate, notes) VALUES (?, ?, 'return_in', 'credit_note', ?, ?, 0, ?, ?, ?)"
                ).run(it.product_id, data.date, noteId, it.stock_quantity, newBalance, it.rate, `Credit Note ${noteNo}`);
            } else {
                // Goods go back to the supplier.
                const newBalance = current - it.stock_quantity;
                _checkNegativeStock(db, newBalance, it.product_name);
                db.prepare(
                    "INSERT INTO stock_movements (product_id, date, type, reference_type, reference_id, inward_qty, outward_qty, balance_after, rate, notes) VALUES (?, ?, 'return_out', 'debit_note', ?, 0, ?, ?, ?, ?)"
                ).run(it.product_id, data.date, noteId, it.stock_quantity, newBalance, it.rate, `Debit Note ${noteNo}`);
            }
        }

        // Party ledger effect: credit note reduces a customer receivable;
        // debit note reduces a supplier payable.
        if (noteType === 'credit') {
            db.prepare(
                "INSERT INTO ledger_entries (party_id, date, reference_type, reference_id, description, debit, credit, balance) VALUES (?, ?, 'adjustment', ?, ?, 0, ?, 0)"
            ).run(data.party_id, data.date, noteId, `Credit Note ${noteNo}`, total);
        } else {
            db.prepare(
                "INSERT INTO ledger_entries (party_id, date, reference_type, reference_id, description, debit, credit, balance) VALUES (?, ?, 'adjustment', ?, ?, ?, 0, 0)"
            ).run(data.party_id, data.date, noteId, `Debit Note ${noteNo}`, total);
        }

        logAudit(db, 'credit_notes', noteId, 'create', null,
            { note_type: noteType, note_no: noteNo, party_id: data.party_id, total, reason }, data.created_by || null);
        return { id: noteId, note_no: noteNo, note_type: noteType, subtotal, vat_amount: vatAmount, total };
    });
    return trx();
}

/** Cancel an issued credit/debit note with a documented reason. */
function cancelCreditNote(db, id, options = {}) {
    const reasonCode = options.reason_code || options.reasonCode || '';
    const reasonText = options.reason_text || options.reasonText || '';
    const changedBy = options.changedBy || options.changed_by || null;
    const trx = db.transaction(() => {
        ensureCreditNoteTables(db);
        const note = db.prepare('SELECT * FROM credit_notes WHERE id = ?').get(id);
        if (!note) throw new Error('Credit/debit note not found');
        if (note.doc_status === 'cancelled') throw new Error(`Note ${note.note_no} is already cancelled`);
        require('./period_locks').assertPeriodOpen(db, [note.date], 'Credit / debit note cancellation');
        const items = db.prepare('SELECT * FROM credit_note_items WHERE note_id = ?').all(id);

        for (const it of items) {
            if (!it.product_id || !it.restock) continue;
            const current = _stockBalance(db, it.product_id);
            const delta = note.note_type === 'credit' ? -it.stock_quantity : it.stock_quantity;
            const newBalance = current + delta;
            if (delta < 0) _checkNegativeStock(db, newBalance, it.product_name);
            db.prepare(
                "INSERT INTO stock_movements (product_id, date, type, reference_type, reference_id, inward_qty, outward_qty, balance_after, rate, notes) VALUES (?, ?, 'adjustment', 'credit_note_cancel', ?, ?, ?, ?, ?, ?)"
            ).run(it.product_id, note.date, id,
                delta > 0 ? delta : 0, delta < 0 ? -delta : 0, newBalance, it.rate,
                `Cancelled ${note.note_type === 'credit' ? 'Credit' : 'Debit'} Note ${note.note_no}`);
        }
        db.prepare("DELETE FROM ledger_entries WHERE reference_type = 'adjustment' AND reference_id = ? AND description LIKE ?")
            .run(id, `${note.note_type === 'credit' ? 'Credit' : 'Debit'} Note ${note.note_no}%`);

        const cancel = documents.recordCancellation(db, {
            docType: note.note_type === 'credit' ? 'credit_note' : 'debit_note',
            docId: id, docNo: note.note_no, date: note.date,
            reasonCode, reasonText, cancelledBy: changedBy,
            reversalRef: `Stock/ledger reversed for note ${note.note_no}`
        });
        db.prepare("UPDATE credit_notes SET doc_status = 'cancelled', cancelled_at = datetime('now','localtime'), cancelled_by = ?, cancellation_id = ?, updated_at = datetime('now','localtime') WHERE id = ?")
            .run(changedBy, cancel.id, id);
        logAudit(db, 'credit_notes', id, 'update', note, { doc_status: 'cancelled', cancellation_id: cancel.id, reason_code: cancel.reason.code, reason_text: cancel.reason.text }, changedBy);
        return { cancelled: true, id, note_no: note.note_no, cancellation_id: cancel.id };
    });
    return trx();
}

module.exports = {
    ensureCreditNoteTables,
    listCreditNotes,
    getCreditNote,
    saveCreditNote,
    cancelCreditNote
};
