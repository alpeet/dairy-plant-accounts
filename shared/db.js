/**
 * Prarambha Account & Stock Management — Shared Database Module
 * ==============================================
 * Single source of truth for database initialization, schema loading,
 * and migration logic. Used by both the Electron main process (main.js)
 * and the web server (server.js).
 *
 * Usage:
 *   const { initDatabase, getDb } = require('./shared/db');
 *   const db = initDatabase('/path/to/database.sqlite');
 */

const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');
const { ensurePlantHelperProducts } = require('./operations/products');

// ──────────────────────────────────────────────────────────────
// Database Initialization
// ──────────────────────────────────────────────────────────────

/**
 * Initialize a SQLite database at the given path.
 * - Creates the directory if it doesn't exist
 - Runs the schema SQL
 * - Applies any required migrations
 * - Returns the database instance
 *
 * @param {string} dbDir  - Directory to store the database file
 * @param {string} dbName - Database filename (default: 'dairy-plant.db')
 * @returns {object} Database instance
 */
function initDatabase(dbDir, dbName = 'dairy-plant.db') {
    if (!fs.existsSync(dbDir)) {
        fs.mkdirSync(dbDir, { recursive: true });
    }

    const dbPath = path.join(dbDir, dbName);
    const db = new Database(dbPath);

    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');

    // ── Load schema ──
    const schemaPath = path.join(__dirname, '..', 'database', 'schema.sql');
    if (fs.existsSync(schemaPath)) {
        const schema = fs.readFileSync(schemaPath, 'utf8');
        db.exec(schema);
    } else {
        console.warn('Schema file not found at:', schemaPath);
    }

    // ── Migrations ──
    runMigrations(db);

    // ── Plant helper products (Mixed Milk, Cream, SMP, Water) ──
    try {
        ensurePlantHelperProducts(db);
    } catch (e) {
        console.warn('Plant helper product setup skipped:', e.message);
    }

    console.log('Database initialized at:', dbPath);
    return db;
}

/**
 * Open an existing database without running schema or migrations.
 * Useful for tools and scripts that connect to an already-initialized DB.
 */
function openDatabase(dbPath) {
    const db = new Database(dbPath);
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    return db;
}

// ──────────────────────────────────────────────────────────────
// Migrations
// ──────────────────────────────────────────────────────────────

/**
 * Run all required migrations on the database.
 * Each migration is idempotent — safe to run multiple times.
 */
function runMigrations(db) {
    // Migration 1: Add 'milk_collection' to ledger_entries CHECK constraint
    db.pragma('foreign_keys = OFF');
    try {
        db.prepare(
            "INSERT INTO ledger_entries (party_id, date, reference_type, description, debit, credit, balance) VALUES (1, '2000-01-01', 'milk_collection', 'migration test', 0, 0, 0)"
        ).run();
        db.prepare(
            "DELETE FROM ledger_entries WHERE date = '2000-01-01' AND description = 'migration test' AND reference_type = 'milk_collection'"
        ).run();
    } catch (e) {
        db.prepare(
            "DELETE FROM ledger_entries WHERE date = '2000-01-01' AND description = 'migration test'"
        ).run();
        db.exec(`
            CREATE TABLE IF NOT EXISTS ledger_entries_new (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                party_id INTEGER NOT NULL,
                date TEXT NOT NULL DEFAULT (date('now', 'localtime')),
                reference_type TEXT NOT NULL CHECK(reference_type IN ('sale', 'purchase', 'payment_received', 'payment_made', 'opening', 'adjustment', 'milk_collection')),
                reference_id INTEGER DEFAULT NULL,
                description TEXT DEFAULT '',
                debit REAL DEFAULT 0.0,
                credit REAL DEFAULT 0.0,
                balance REAL DEFAULT 0.0,
                created_at TEXT DEFAULT (datetime('now', 'localtime')),
                FOREIGN KEY (party_id) REFERENCES parties(id) ON DELETE CASCADE
            );
            INSERT INTO ledger_entries_new SELECT * FROM ledger_entries;
            DROP TABLE ledger_entries;
            ALTER TABLE ledger_entries_new RENAME TO ledger_entries;
            CREATE INDEX IF NOT EXISTS idx_ledger_entries_party ON ledger_entries(party_id);
            CREATE INDEX IF NOT EXISTS idx_ledger_entries_date ON ledger_entries(date);
        `);
        console.log('Migrated ledger_entries table to include milk_collection constraint');
    }
    db.pragma('foreign_keys = ON');

    // Migration 2: Add 'milk_collection' to stock_movements CHECK constraint
    db.pragma('foreign_keys = OFF');
    try {
        db.prepare(
            "INSERT INTO stock_movements (product_id, date, type, inward_qty, outward_qty, balance_after, notes) VALUES (1, '2000-01-01', 'milk_collection', 0, 0, 0, 'migration test')"
        ).run();
        db.prepare(
            "DELETE FROM stock_movements WHERE date = '2000-01-01' AND notes = 'migration test' AND type = 'milk_collection'"
        ).run();
    } catch (e) {
        db.prepare(
            "DELETE FROM stock_movements WHERE date = '2000-01-01' AND notes = 'migration test'"
        ).run();
        db.exec(`
            CREATE TABLE IF NOT EXISTS stock_movements_new (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                product_id INTEGER NOT NULL,
                date TEXT NOT NULL DEFAULT (date('now', 'localtime')),
                type TEXT NOT NULL CHECK(type IN ('opening', 'purchase', 'sale', 'adjustment', 'return_in', 'return_out', 'milk_collection')),
                reference_type TEXT DEFAULT '',
                reference_id INTEGER DEFAULT NULL,
                inward_qty REAL DEFAULT 0.0,
                outward_qty REAL DEFAULT 0.0,
                balance_after REAL DEFAULT 0.0,
                rate REAL DEFAULT 0.0,
                notes TEXT DEFAULT '',
                created_at TEXT DEFAULT (datetime('now', 'localtime')),
                FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
            );
            INSERT INTO stock_movements_new SELECT * FROM stock_movements;
            DROP TABLE stock_movements;
            ALTER TABLE stock_movements_new RENAME TO stock_movements;
            CREATE INDEX IF NOT EXISTS idx_stock_movements_product ON stock_movements(product_id);
            CREATE INDEX IF NOT EXISTS idx_stock_movements_date ON stock_movements(date);
        `);
        console.log('Migrated stock_movements table to include milk_collection constraint');
    }
    db.pragma('foreign_keys = ON');

    // Migration 3: Add created_by column to sales, purchases, payments, milk_collections
    try {
        db.prepare("SELECT created_by FROM sales LIMIT 1").get();
    } catch (e) {
        try {
            db.exec(`
                ALTER TABLE sales ADD COLUMN created_by INTEGER DEFAULT NULL REFERENCES users(id);
                ALTER TABLE purchases ADD COLUMN created_by INTEGER DEFAULT NULL REFERENCES users(id);
                ALTER TABLE payments ADD COLUMN created_by INTEGER DEFAULT NULL REFERENCES users(id);
                ALTER TABLE milk_collections ADD COLUMN created_by INTEGER DEFAULT NULL REFERENCES users(id);
            `);
            console.log('Added created_by columns to sales, purchases, payments, milk_collections');
        } catch (e2) {
            console.log('Migration 3 (created_by columns) skipped:', e2.message);
        }
    }

    // Migration 4: Add new columns to parties table (route_id, route_name, profit_share_percent, partner_type)
    try {
        db.prepare("SELECT route_id FROM parties LIMIT 1").get();
    } catch (e) {
        try {
            db.exec(`ALTER TABLE parties ADD COLUMN route_id INTEGER DEFAULT NULL;`);
            db.exec(`ALTER TABLE parties ADD COLUMN route_name TEXT DEFAULT '';`);
            db.exec(`ALTER TABLE parties ADD COLUMN profit_share_percent REAL DEFAULT 0.0;`);
            db.exec(`ALTER TABLE parties ADD COLUMN partner_type TEXT DEFAULT '';`);
            db.exec(`ALTER TABLE parties ADD COLUMN notes TEXT DEFAULT '';`);
            console.log('Added columns to parties table');
        } catch (e2) {
            console.log('Migration 4 (parties columns) skipped:', e2.message);
        }
    }

    // Migration 5: Add new columns to milk_collections table
    try {
        db.prepare("SELECT route_id FROM milk_collections LIMIT 1").get();
    } catch (e) {
        try {
            db.exec(`ALTER TABLE milk_collections ADD COLUMN route_id INTEGER DEFAULT NULL;`);
            db.exec(`ALTER TABLE milk_collections ADD COLUMN clr_percent REAL DEFAULT 0.0;`);
            db.exec(`ALTER TABLE milk_collections ADD COLUMN adulteration_test TEXT DEFAULT 'not_tested';`);
            db.exec(`ALTER TABLE milk_collections ADD COLUMN rate_type TEXT DEFAULT 'formula';`);
            db.exec(`ALTER TABLE milk_collections ADD COLUMN extra_per_unit REAL DEFAULT 0.0;`);
            db.exec(`ALTER TABLE milk_collections ADD COLUMN fixed_rate REAL DEFAULT 0.0;`);
            db.exec(`ALTER TABLE milk_collections ADD COLUMN fat_multiplier REAL DEFAULT 7.15;`);
            db.exec(`ALTER TABLE milk_collections ADD COLUMN snf_multiplier REAL DEFAULT 4.55;`);
            db.exec(`ALTER TABLE milk_collections ADD COLUMN calculated_rate REAL DEFAULT 0.0;`);
            console.log('Added columns to milk_collections table');
        } catch (e2) {
            console.log('Migration 5 (milk_collections columns) skipped:', e2.message);
        }
    }

    // Migration 6: Add expiry_days to products table
    try {
        db.prepare("SELECT expiry_days FROM products LIMIT 1").get();
    } catch (e) {
        try {
            db.exec(`ALTER TABLE products ADD COLUMN expiry_days INTEGER DEFAULT 0;`);
            console.log('Added expiry_days to products table');
        } catch (e2) {
            console.log('Migration 6 (products expiry_days) skipped:', e2.message);
        }
    }

    // Migration 7: Add assigned_route_id to users table and update role CHECK
    try {
        db.prepare("SELECT assigned_route_id FROM users LIMIT 1").get();
    } catch (e) {
        try {
            db.exec(`ALTER TABLE users ADD COLUMN assigned_route_id INTEGER DEFAULT NULL REFERENCES routes(id);`);
            console.log('Added assigned_route_id to users table');
        } catch (e2) {
            console.log('Migration 7 (users assigned_route_id) skipped:', e2.message);
        }
    }

    // Migration 8: Update users role CHECK to include accountant, staff, agent
    // (and the read-only 'viewer' role used by the mobile app)
    db.pragma('foreign_keys = OFF');
    try {
        db.prepare(
            "INSERT INTO users (username, password_hash, role) VALUES ('_migration_test_', '_test_', 'viewer')"
        ).run();
        db.prepare("DELETE FROM users WHERE username = '_migration_test_'").run();
    } catch (e) {
        try {
            db.prepare("DELETE FROM users WHERE username = '_migration_test_'").run();
        } catch (e2) { /* ignore */ }
        try {
            db.exec(`
                CREATE TABLE IF NOT EXISTS users_new (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    username TEXT NOT NULL UNIQUE,
                    password_hash TEXT NOT NULL,
                    role TEXT NOT NULL DEFAULT 'operator' CHECK(role IN ('admin', 'operator', 'accountant', 'staff', 'agent', 'viewer')),
                    assigned_route_id INTEGER DEFAULT NULL,
                    is_active INTEGER NOT NULL DEFAULT 1,
                    created_at TEXT DEFAULT (datetime('now', 'localtime')),
                    updated_at TEXT DEFAULT (datetime('now', 'localtime')),
                    FOREIGN KEY (assigned_route_id) REFERENCES routes(id)
                );
                INSERT INTO users_new SELECT id, username, password_hash, 
                    CASE WHEN role IN ('admin','operator','accountant','staff','agent','viewer') THEN role ELSE 'operator' END,
                    assigned_route_id, is_active, created_at, updated_at 
                FROM users;
                DROP TABLE users;
                ALTER TABLE users_new RENAME TO users;
            `);
            console.log('Updated users table to include new roles');
        } catch (e2) {
            console.log('Migration 8 (users role CHECK) skipped:', e2.message);
        }
    }
    db.pragma('foreign_keys = ON');

    // Migration 8b: Mobile read-only mirror support — TWO additive tables only.
    //   sessions   : login tokens that survive a server restart (no accounting data)
    //   sync_state : the last published snapshot's timestamp / BS data date / revision
    // No existing table is altered by this migration.
    try {
        const { ensureSessionTable } = require('./operations/sessions');
        ensureSessionTable(db);
        db.exec(`
            CREATE TABLE IF NOT EXISTS sync_state (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                published_at TEXT DEFAULT '',
                data_as_of_bs TEXT DEFAULT '',
                revision INTEGER DEFAULT 0,
                source TEXT DEFAULT '',
                checksum TEXT DEFAULT ''
            );
        `);
    } catch (e8b) {
        console.log('Migration 8b (mobile sessions/sync_state) skipped:', e8b.message);
    }

    // Migration 9: Normalize date delimiters — replace / with - in all date columns
    const dateTables = [
        { table: 'sales', col: 'date' },
        { table: 'purchases', col: 'date' },
        { table: 'milk_collections', col: 'date' },
        { table: 'payments', col: 'date' },
        { table: 'ledger_entries', col: 'date' },
        { table: 'stock_movements', col: 'date' },
        { table: 'production_batches', col: 'date' },
        { table: 'partner_capital', col: 'date' },
        { table: 'petty_cash', col: 'date' },
        { table: 'salary_records', col: 'payment_date' },
        { table: 'other_expenses', col: 'date' },
        { table: 'vehicle_expenses', col: 'date' },
        { table: 'denomination_counts', col: 'date' },
        { table: 'milk_rate_chart', col: 'effective_from' },
    ];
    let totalFixed = 0;
    db.pragma('foreign_keys = OFF');
    for (const { table, col } of dateTables) {
        try {
            // Check if column exists by trying to query it
            db.prepare(`SELECT "${col}" FROM "${table}" LIMIT 1`).get();
            // Use REPLACE() to normalize all / to - in one SQL statement
            const stmt = db.prepare(`UPDATE "${table}" SET "${col}" = REPLACE("${col}", '/', '-') WHERE "${col}" LIKE '%/%'`);
            const info = stmt.run();
            if (info.changes > 0) {
                totalFixed += info.changes;
                console.log(`  → ${table}.${col}: ${info.changes} dates normalized (/ → -)`);
            }
        } catch (e) {
            // Table or column doesn't exist — skip
        }
    }
    db.pragma('foreign_keys = ON');
    if (totalFixed > 0) {
        console.log(`  ✅ Date normalization complete: ${totalFixed} dates fixed (replaced / with -)`);
    }

    // Migration 10: Add note_5, note_other columns to denomination_counts
    try {
        db.prepare("SELECT note_5 FROM denomination_counts LIMIT 1").get();
    } catch (e) {
        try {
            db.exec(`ALTER TABLE denomination_counts ADD COLUMN note_5 INTEGER DEFAULT 0;`);
            db.exec(`ALTER TABLE denomination_counts ADD COLUMN note_other INTEGER DEFAULT 0;`);
            db.exec(`ALTER TABLE denomination_counts ADD COLUMN note_other_value REAL DEFAULT 0.0;`);
            console.log('Added note_5, note_other columns to denomination_counts');
        } catch (e2) {
            console.log('Migration 10 (denomination columns) skipped:', e2.message);
        }
    }

    // Migration 11: Add party_code column (only runs if column doesn't exist yet)
    try {
        db.prepare("SELECT party_code FROM parties LIMIT 1").get();
    } catch (e) {
        try {
            db.exec(`ALTER TABLE parties ADD COLUMN party_code TEXT DEFAULT '';`);
            console.log('Added party_code column to parties table');
        } catch (e2) {
            console.log('Migration 11 (party_code column) skipped:', e2.message);
        }
    }

    // Migration 12: Add email column to parties table
    try {
        db.prepare("SELECT email FROM parties LIMIT 1").get();
    } catch (e) {
        try {
            db.exec(`ALTER TABLE parties ADD COLUMN email TEXT DEFAULT '';`);
            console.log('Added email column to parties table');
        } catch (e2) {
            console.log('Migration 12 (parties email column) skipped:', e2.message);
        }
    }

    // Migration 14: Add archived column to parties (soft-delete / duplicate archive)
    try {
        db.prepare("SELECT archived FROM parties LIMIT 1").get();
    } catch (e) {
        try {
            db.exec(`ALTER TABLE parties ADD COLUMN archived INTEGER DEFAULT 0;`);
            console.log('Added archived column to parties table');
        } catch (e2) {
            console.log('Migration 14 (parties archived column) skipped:', e2.message);
        }
    }

    // Migration 15: Add 'advance' to payments type CHECK constraint
    db.pragma('foreign_keys = OFF');
    try {
        db.prepare("INSERT INTO payments (party_id, date, type, amount) VALUES (1, '2000-01-01', 'advance', 0)").run();
        db.prepare("DELETE FROM payments WHERE date = '2000-01-01' AND type = 'advance' AND amount = 0").run();
    } catch (e) {
        db.prepare("DELETE FROM payments WHERE date = '2000-01-01' AND amount = 0 AND type = 'advance'").run();
        db.exec(`
            CREATE TABLE IF NOT EXISTS payments_new (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                party_id INTEGER NOT NULL,
                date TEXT NOT NULL DEFAULT (date('now', 'localtime')),
                type TEXT NOT NULL CHECK(type IN ('receipt', 'payment', 'advance')),
                amount REAL NOT NULL DEFAULT 0.0,
                mode TEXT DEFAULT 'cash' CHECK(mode IN ('cash', 'bank', 'upi', 'cheque')),
                reference_type TEXT DEFAULT '',
                reference_id INTEGER DEFAULT NULL,
                notes TEXT DEFAULT '',
                created_by INTEGER DEFAULT NULL,
                created_at TEXT DEFAULT (datetime('now', 'localtime')),
                FOREIGN KEY (party_id) REFERENCES parties(id),
                FOREIGN KEY (created_by) REFERENCES users(id)
            );
            INSERT INTO payments_new SELECT * FROM payments;
            DROP TABLE payments;
            ALTER TABLE payments_new RENAME TO payments;
        `);
        console.log('Migrated payments table to include advance type');
    }
    db.pragma('foreign_keys = ON');

    // Migration 16: Add 'advance' to ledger_entries reference_type CHECK constraint
    db.pragma('foreign_keys = OFF');
    try {
        db.prepare("INSERT INTO ledger_entries (party_id, date, reference_type, description, debit, credit, balance) VALUES (1, '2000-01-01', 'advance', 'migration test', 0, 0, 0)").run();
        db.prepare("DELETE FROM ledger_entries WHERE date = '2000-01-01' AND description = 'migration test' AND reference_type = 'advance'").run();
    } catch (e) {
        db.prepare("DELETE FROM ledger_entries WHERE date = '2000-01-01' AND description = 'migration test'").run();
        db.exec(`
            CREATE TABLE IF NOT EXISTS ledger_entries_new (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                party_id INTEGER NOT NULL,
                date TEXT NOT NULL DEFAULT (date('now', 'localtime')),
                reference_type TEXT NOT NULL CHECK(reference_type IN ('sale', 'purchase', 'payment_received', 'payment_made', 'opening', 'adjustment', 'milk_collection', 'production', 'partner_contribution', 'partner_withdrawal', 'advance')),
                reference_id INTEGER DEFAULT NULL,
                description TEXT DEFAULT '',
                debit REAL DEFAULT 0.0,
                credit REAL DEFAULT 0.0,
                balance REAL DEFAULT 0.0,
                created_at TEXT DEFAULT (datetime('now', 'localtime')),
                FOREIGN KEY (party_id) REFERENCES parties(id) ON DELETE CASCADE
            );
            INSERT INTO ledger_entries_new SELECT * FROM ledger_entries;
            DROP TABLE ledger_entries;
            ALTER TABLE ledger_entries_new RENAME TO ledger_entries;
            CREATE INDEX IF NOT EXISTS idx_ledger_entries_party ON ledger_entries(party_id);
            CREATE INDEX IF NOT EXISTS idx_ledger_entries_date ON ledger_entries(date);
        `);
        console.log('Migrated ledger_entries table to include advance reference type');
    }
    db.pragma('foreign_keys = ON');

    // Migration 17: Ensure bank_transactions table exists (for existing DBs)
    db.exec(`
        CREATE TABLE IF NOT EXISTS bank_transactions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            date TEXT NOT NULL DEFAULT (date('now', 'localtime')),
            reference_no TEXT DEFAULT '',
            counterparty_name TEXT DEFAULT '',
            description TEXT DEFAULT '',
            debit REAL DEFAULT 0.0,
            credit REAL DEFAULT 0.0,
            amount REAL DEFAULT 0.0,
            payment_mode TEXT DEFAULT 'QR/Bank',
            bank_account TEXT DEFAULT '',
            txn_type TEXT DEFAULT '',
            party_id INTEGER DEFAULT NULL,
            match_status TEXT DEFAULT 'none' CHECK(match_status IN ('auto', 'review', 'unmatched', 'none')),
            ledger_posted INTEGER DEFAULT 0,
            ledger_entry_id INTEGER DEFAULT NULL,
            remarks TEXT DEFAULT '',
            created_by INTEGER DEFAULT NULL,
            created_at TEXT DEFAULT (datetime('now', 'localtime')),
            updated_at TEXT DEFAULT (datetime('now', 'localtime')),
            FOREIGN KEY (party_id) REFERENCES parties(id),
            FOREIGN KEY (created_by) REFERENCES users(id)
        );
        CREATE INDEX IF NOT EXISTS idx_bank_transactions_date ON bank_transactions(date);
        CREATE INDEX IF NOT EXISTS idx_bank_transactions_party ON bank_transactions(party_id);
    `);

    // Migration 18: Allow NULL product_id in sales_items (manual / free-typed invoice items)
    try {
        const cols = db.prepare("PRAGMA table_info(sales_items)").all();
        const pidCol = cols.find(c => c.name === 'product_id');
        if (pidCol && pidCol.notnull === 1) {
            db.pragma('foreign_keys = OFF');
            db.exec(`
                CREATE TABLE sales_items_new (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    sale_id INTEGER NOT NULL,
                    product_id INTEGER,
                    product_name TEXT NOT NULL,
                    quantity REAL NOT NULL DEFAULT 1.0,
                    unit TEXT DEFAULT 'kg',
                    rate REAL NOT NULL DEFAULT 0.0,
                    amount REAL NOT NULL DEFAULT 0.0,
                    FOREIGN KEY (sale_id) REFERENCES sales(id) ON DELETE CASCADE,
                    FOREIGN KEY (product_id) REFERENCES products(id)
                );
                INSERT INTO sales_items_new (id, sale_id, product_id, product_name, quantity, unit, rate, amount)
                    SELECT id, sale_id, product_id, product_name, quantity, unit, rate, amount FROM sales_items;
                DROP TABLE sales_items;
                ALTER TABLE sales_items_new RENAME TO sales_items;
                CREATE INDEX IF NOT EXISTS idx_sales_items_sale ON sales_items(sale_id);
            `);
            db.pragma('foreign_keys = ON');
            console.log('Migrated sales_items to allow manual (product-less) invoice items');
        }
    } catch (e) {
        db.pragma('foreign_keys = ON');
        console.log('Migration 18 (sales_items manual items) skipped:', e.message);
    }

    // Migration 13: Ensure SMTP settings exist (for in-app email sending)
    const smtpDefaults = [
        ['smtp_host', ''], ['smtp_port', '587'], ['smtp_secure', '0'],
        ['smtp_user', ''], ['smtp_pass', ''], ['smtp_from', ''], ['smtp_from_name', '']
    ];
    for (const [key, value] of smtpDefaults) {
        db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)").run(key, value);
    }

    // Migration 19: milk_collections.purchase_ref_id — link imported milk
    // collections back to their purchase bill (money stays on the purchase).
    try {
        const mcCols = db.prepare('PRAGMA table_info(milk_collections)').all().map(c => c.name);
        if (!mcCols.includes('purchase_ref_id')) {
            db.exec("ALTER TABLE milk_collections ADD COLUMN purchase_ref_id INTEGER DEFAULT NULL");
        }
        db.exec("CREATE INDEX IF NOT EXISTS idx_milk_collections_purchase_ref ON milk_collections(purchase_ref_id)");
    } catch (e19) {
        console.log('Migration 19 (milk purchase_ref_id) skipped:', e19.message);
    }

    // Migration 20: employees master + salary_records.employee_id / voucher_no.
    // Employee master persists across handover cleanup; salary records link to it.
    try {
        db.exec(`CREATE TABLE IF NOT EXISTS employees (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            code TEXT DEFAULT '',
            name TEXT NOT NULL,
            position TEXT DEFAULT '',
            phone TEXT DEFAULT '',
            monthly_salary REAL DEFAULT 0.0,
            active INTEGER DEFAULT 1,
            notes TEXT DEFAULT '',
            created_at TEXT DEFAULT (datetime('now','localtime'))
        )`);
        const srCols = db.prepare('PRAGMA table_info(salary_records)').all().map(c => c.name);
        if (!srCols.includes('employee_id')) {
            db.exec("ALTER TABLE salary_records ADD COLUMN employee_id INTEGER DEFAULT NULL");
        }
        if (!srCols.includes('voucher_no')) {
            db.exec("ALTER TABLE salary_records ADD COLUMN voucher_no TEXT DEFAULT ''");
        }
        db.exec("CREATE INDEX IF NOT EXISTS idx_salary_records_employee ON salary_records(employee_id)");
    } catch (e20) {
        console.log('Migration 20 (employees master) skipped:', e20.message);
    }

    // Migration 21 (data backfill): turn milk lines inside purchase_items into
    // milk_collections rows, derive mixing/production batches, and seed the
    // required employees. Idempotent and transactional.
    //
    // IMPORTANT (§Fresh Start): this backfill must NEVER resurrect business
    // data on a cleared/reset book. After a Fresh Start / Handover Reset the
    // database is intentionally empty — nothing to derive, and the old staff
    // master (Dipak Nepal, …) must NOT be re-seeded for the next client. So:
    //   • no business data at all  → skip the whole backfill (empty book)
    //   • fresh-start marker set   → derive from imported data, but never
    //                                re-seed the previous business's employees
    // (`fresh_start_completed_at` is written by the reset and kept as a
    //  system setting so it survives future resets.)
    try {
        let hasBusinessData = false;
        try {
            hasBusinessData = db.prepare(`SELECT
                (SELECT COUNT(*) FROM parties) +
                (SELECT COUNT(*) FROM purchases) +
                (SELECT COUNT(*) FROM sales) +
                (SELECT COUNT(*) FROM milk_collections) AS n`).get().n > 0;
        } catch (e) {
            hasBusinessData = false;
        }
        if (!hasBusinessData) {
            console.log('Migration 21 (milk/production/employee backfill) skipped — empty book (fresh start).');
        } else {
            const excelImport = require('./excel-import');
            const backfillLog = (m) => console.log('  ' + m);
            db.transaction(() => {
                const milk = excelImport.backfillMilkCollectionsFromPurchases(db, backfillLog);
                const prod = excelImport.deriveProductionBatches(db, backfillLog);
                if (milk.created > 0 || prod.mixBatches > 0 || prod.gapBatches > 0) {
                    excelImport.rebuildStockLedger(db, backfillLog);
                }
            })();
        }
    } catch (e21) {
        console.log('Migration 21 (milk/production backfill) skipped:', e21.message);
    }

    // Migration 22: post-dated cheque (PDC) register. A PDC is an instrument,
    // not money: while HELD/DEPOSITED it posts nothing, so the bank balance and
    // the receivable/payable stay untouched. Clearing it writes a normal
    // receipt/payment row (mode 'cheque') exactly once; bouncing a cleared
    // cheque removes it again. Idempotent — safe on every existing database.
    // (Same DDL as database/schema.sql, kept here so an existing production DB
    // picks the tables up without a schema rewrite.)
    try {
        db.exec(`
            CREATE TABLE IF NOT EXISTS pdc_cheques (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                pdc_no TEXT DEFAULT '',
                pdc_type TEXT NOT NULL CHECK(pdc_type IN ('received', 'issued')),
                party_id INTEGER NOT NULL,
                cheque_no TEXT NOT NULL,
                cheque_date TEXT NOT NULL,
                txn_date TEXT NOT NULL,
                bank_name TEXT DEFAULT '',
                bank_account_no TEXT DEFAULT '',
                amount REAL NOT NULL DEFAULT 0.0,
                status TEXT NOT NULL DEFAULT 'HELD' CHECK(status IN ('HELD', 'DEPOSITED', 'CLEARED', 'BOUNCED', 'CANCELLED')),
                reference_no TEXT DEFAULT '',
                remarks TEXT DEFAULT '',
                deposit_date TEXT DEFAULT NULL,
                deposit_bank TEXT DEFAULT '',
                deposit_remarks TEXT DEFAULT '',
                clearance_date TEXT DEFAULT NULL,
                clearance_bank TEXT DEFAULT '',
                clearance_ref TEXT DEFAULT '',
                clearance_remarks TEXT DEFAULT '',
                bounce_date TEXT DEFAULT NULL,
                bounce_reason TEXT DEFAULT '',
                bounce_charge REAL DEFAULT 0.0,
                cancel_date TEXT DEFAULT NULL,
                cancel_reason TEXT DEFAULT '',
                payment_id INTEGER DEFAULT NULL,
                created_by INTEGER DEFAULT NULL,
                created_at TEXT DEFAULT (datetime('now', 'localtime')),
                updated_by INTEGER DEFAULT NULL,
                updated_at TEXT DEFAULT (datetime('now', 'localtime')),
                FOREIGN KEY (party_id) REFERENCES parties(id),
                FOREIGN KEY (created_by) REFERENCES users(id)
            );
            CREATE TABLE IF NOT EXISTS pdc_allocations (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                pdc_id INTEGER NOT NULL,
                invoice_type TEXT DEFAULT 'on_account' CHECK(invoice_type IN ('sale', 'purchase', 'on_account')),
                invoice_id INTEGER DEFAULT NULL,
                allocated_amount REAL NOT NULL DEFAULT 0.0,
                payment_id INTEGER DEFAULT NULL,
                created_by INTEGER DEFAULT NULL,
                created_at TEXT DEFAULT (datetime('now', 'localtime')),
                FOREIGN KEY (pdc_id) REFERENCES pdc_cheques(id) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS idx_pdc_cheques_party ON pdc_cheques(party_id);
            CREATE INDEX IF NOT EXISTS idx_pdc_cheques_status ON pdc_cheques(status);
            CREATE INDEX IF NOT EXISTS idx_pdc_cheques_cheque_date ON pdc_cheques(cheque_date);
            CREATE INDEX IF NOT EXISTS idx_pdc_cheques_txn_date ON pdc_cheques(txn_date);
            CREATE INDEX IF NOT EXISTS idx_pdc_allocations_pdc ON pdc_allocations(pdc_id);
            CREATE INDEX IF NOT EXISTS idx_pdc_allocations_invoice ON pdc_allocations(invoice_type, invoice_id);
            CREATE UNIQUE INDEX IF NOT EXISTS idx_pdc_active_cheque
                ON pdc_cheques(pdc_type, cheque_no, bank_name, party_id)
                WHERE status IN ('HELD', 'DEPOSITED', 'CLEARED');
        `);
    } catch (e22) {
        console.log('Migration 22 (PDC register) skipped:', e22.message);
    }

    // Migration 23: production lot costing. Adds the cost/traceability layer
    // over the existing stock_movements quantity ledger: milk lots (per
    // collection, cow/buffalo kept separate), finished-goods stock lots, FIFO
    // consumption trail, wastage records, and cost columns on production
    // batches. Purely additive and idempotent — safe on every existing DB.
    try {
        db.exec(`
            CREATE TABLE IF NOT EXISTS milk_lots (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                collection_id INTEGER NOT NULL,
                milk_type TEXT NOT NULL DEFAULT 'cow' CHECK(milk_type IN ('cow', 'buffalo', 'mixed')),
                party_id INTEGER DEFAULT NULL,
                date TEXT NOT NULL,
                shift TEXT DEFAULT 'morning',
                quantity REAL NOT NULL DEFAULT 0.0,
                fat_percent REAL DEFAULT 0.0,
                snf_percent REAL DEFAULT 0.0,
                unit_cost REAL NOT NULL DEFAULT 0.0,
                total_cost REAL NOT NULL DEFAULT 0.0,
                qty_remaining REAL NOT NULL DEFAULT 0.0,
                created_at TEXT DEFAULT (datetime('now', 'localtime')),
                FOREIGN KEY (collection_id) REFERENCES milk_collections(id)
            );
            CREATE INDEX IF NOT EXISTS idx_milk_lots_remaining ON milk_lots(milk_type, qty_remaining);
            CREATE INDEX IF NOT EXISTS idx_milk_lots_date ON milk_lots(date);
            CREATE TABLE IF NOT EXISTS stock_lots (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                batch_id INTEGER DEFAULT NULL,
                product_id INTEGER NOT NULL,
                produced_date TEXT NOT NULL,
                expires_date TEXT DEFAULT NULL,
                quantity REAL NOT NULL DEFAULT 0.0,
                qty_remaining REAL NOT NULL DEFAULT 0.0,
                unit_cost REAL NOT NULL DEFAULT 0.0,
                estimated_opening_cost INTEGER NOT NULL DEFAULT 0,
                notes TEXT DEFAULT '',
                created_at TEXT DEFAULT (datetime('now', 'localtime')),
                FOREIGN KEY (batch_id) REFERENCES production_batches(id),
                FOREIGN KEY (product_id) REFERENCES products(id)
            );
            CREATE INDEX IF NOT EXISTS idx_stock_lots_remaining ON stock_lots(product_id, qty_remaining);
            CREATE INDEX IF NOT EXISTS idx_stock_lots_batch ON stock_lots(batch_id);
            CREATE INDEX IF NOT EXISTS idx_stock_lots_expiry ON stock_lots(expires_date);
            CREATE TABLE IF NOT EXISTS lot_consumptions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                lot_type TEXT NOT NULL CHECK(lot_type IN ('milk', 'stock')),
                lot_id INTEGER NOT NULL,
                reference_type TEXT NOT NULL,
                reference_id INTEGER DEFAULT NULL,
                date TEXT NOT NULL,
                quantity REAL NOT NULL DEFAULT 0.0,
                unit_cost REAL NOT NULL DEFAULT 0.0,
                total_cost REAL NOT NULL DEFAULT 0.0,
                created_at TEXT DEFAULT (datetime('now', 'localtime'))
            );
            CREATE INDEX IF NOT EXISTS idx_lot_consumptions_lot ON lot_consumptions(lot_type, lot_id);
            CREATE INDEX IF NOT EXISTS idx_lot_consumptions_ref ON lot_consumptions(reference_type, reference_id);
            CREATE TABLE IF NOT EXISTS wastage_records (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                lot_type TEXT NOT NULL CHECK(lot_type IN ('milk', 'stock')),
                lot_id INTEGER DEFAULT NULL,
                product_id INTEGER DEFAULT NULL,
                date TEXT NOT NULL,
                quantity REAL NOT NULL DEFAULT 0.0,
                unit_cost REAL NOT NULL DEFAULT 0.0,
                total_cost REAL NOT NULL DEFAULT 0.0,
                reason TEXT DEFAULT '',
                reference_type TEXT DEFAULT 'wastage',
                reference_id INTEGER DEFAULT NULL,
                created_by INTEGER DEFAULT NULL,
                created_at TEXT DEFAULT (datetime('now', 'localtime'))
            );
            CREATE INDEX IF NOT EXISTS idx_wastage_date ON wastage_records(date);
            CREATE INDEX IF NOT EXISTS idx_wastage_lot ON wastage_records(lot_type, lot_id);
        `);
        // Cost columns on production_batches (ALTER ... ADD is idempotent-guarded
        // by the column probe below; SQLite has no IF NOT EXISTS for columns).
        const pbCols = db.prepare('PRAGMA table_info(production_batches)').all().map(c => c.name);
        const pbAdd = [
            ['input_cost', 'REAL DEFAULT 0.0'],
            ['processing_cost', 'REAL DEFAULT 0.0'],
            ['total_cost', 'REAL DEFAULT 0.0'],
            ['cost_allocation', "TEXT DEFAULT 'single'"],
            ['cost_approximate', 'INTEGER NOT NULL DEFAULT 0'],
            ['status', "TEXT NOT NULL DEFAULT 'posted' CHECK(status IN ('posted','reversed'))"],
            ['yield_note', "TEXT DEFAULT ''"],
            ['lot_cogs', 'REAL DEFAULT 0.0']
        ];
        for (const [col, def] of pbAdd) {
            if (!pbCols.includes(col)) {
                try { db.exec(`ALTER TABLE production_batches ADD COLUMN ${col} ${def};`); } catch (e) { /* concurrent */ }
            }
        }
        // Sales carry their actual FIFO COGS once lots exist.
        const sCols = db.prepare('PRAGMA table_info(sales)').all().map(c => c.name);
        if (!sCols.includes('lot_cogs')) {
            try { db.exec('ALTER TABLE sales ADD COLUMN lot_cogs REAL DEFAULT 0.0;'); } catch (e) { /* concurrent */ }
        }
    } catch (e23) {
        console.log('Migration 23 (production lot costing) skipped:', e23.message);
    }

    // Migration 24: payment transaction types. Records WHY a payment moved —
    // actual_expense / advance / loan_given / loan_received / loan_repayment /
    // advance_adjustment / settlement / other — so advances and loans post to
    // Receivable/Payable (balance sheet) instead of P&L. Nullable: legacy rows
    // keep their historical settlement behaviour.
    try {
        const pCols = db.prepare("PRAGMA table_info(payments)").all().map(c => c.name);
        if (!pCols.includes('transaction_type')) {
            db.exec("ALTER TABLE payments ADD COLUMN transaction_type TEXT DEFAULT NULL;");
        }
    } catch (e24) {
        console.log('Migration 24 (payment transaction types) skipped:', e24.message);
    }

    // Migration 25: scientific milk-to-finished-product costing. Adds the
    // processing-cost breakdown + yield-control columns on production batches,
    // a configurable production-overhead register, and expected-yield
    // standards per process. Purely additive/idempotent — existing books keep
    // working; the lot engine (v1.4.16) supplies the actual cost chain.
    try {
        db.exec(`
            CREATE TABLE IF NOT EXISTS production_overheads (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                basis TEXT NOT NULL DEFAULT 'per_batch'
                    CHECK(basis IN ('per_input_liter','per_batch','percent_of_input_cost')),
                rate REAL NOT NULL DEFAULT 0.0,
                active INTEGER NOT NULL DEFAULT 1,
                notes TEXT DEFAULT '',
                created_at TEXT DEFAULT (datetime('now', 'localtime'))
            );
            CREATE TABLE IF NOT EXISTS yield_standards (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                process_type TEXT NOT NULL DEFAULT '',
                output_product_id INTEGER DEFAULT NULL,
                expected_yield_percent REAL NOT NULL DEFAULT 0.0,
                warn_low_percent REAL NOT NULL DEFAULT 0.0,
                warn_high_percent REAL NOT NULL DEFAULT 0.0,
                notes TEXT DEFAULT '',
                created_at TEXT DEFAULT (datetime('now', 'localtime'))
            );
            CREATE INDEX IF NOT EXISTS idx_yield_standards_process ON yield_standards(process_type);
        `);
        // Seed the seven spec overhead categories once (rate 0 — the owner fills
        // the actual rates in; they are never invented).
        const overheadCount = db.prepare('SELECT COUNT(*) c FROM production_overheads').get().c;
        if (overheadCount === 0) {
            const seed = db.prepare('INSERT INTO production_overheads (name, basis, rate) VALUES (?, ?, 0)');
            for (const [name, basis] of [
                ['Electricity', 'per_input_liter'],
                ['Boiler / Fuel', 'per_input_liter'],
                ['Labour', 'per_batch'],
                ['Packaging', 'per_input_liter'],
                ['Water', 'per_input_liter'],
                ['Cleaning / CIP', 'per_batch'],
                ['Refrigeration / Chilling', 'per_input_liter']
            ]) seed.run(name, basis);
        }
        // Processing-cost breakdown + yield-control columns.
        const pbCols25 = db.prepare('PRAGMA table_info(production_batches)').all().map(c => c.name);
        const pbAdd25 = [
            ['labour_cost', 'REAL DEFAULT 0.0'],
            ['fuel_cost', 'REAL DEFAULT 0.0'],
            ['electricity_cost', 'REAL DEFAULT 0.0'],
            ['packaging_cost', 'REAL DEFAULT 0.0'],
            ['water_cost', 'REAL DEFAULT 0.0'],
            ['cip_cost', 'REAL DEFAULT 0.0'],
            ['refrigeration_cost', 'REAL DEFAULT 0.0'],
            ['other_processing_cost', 'REAL DEFAULT 0.0'],
            ['overhead_cost', 'REAL DEFAULT 0.0'],
            ['expected_output_quantity', 'REAL DEFAULT 0.0'],
            ['yield_variance_percent', 'REAL DEFAULT 0.0'],
            ['yield_flag', "TEXT DEFAULT 'ok'"],
            ['input_fat_percent', 'REAL DEFAULT 0.0'],
            ['output_fat_percent', 'REAL DEFAULT 0.0']
        ];
        for (const [col, def] of pbAdd25) {
            if (!pbCols25.includes(col)) {
                try { db.exec(`ALTER TABLE production_batches ADD COLUMN ${col} ${def};`); } catch (e) { /* concurrent */ }
            }
        }
    } catch (e25) {
        console.log('Migration 25 (scientific dairy costing) skipped:', e25.message);
    }

    // Migration 26: supplier-specific milk pricing. The rate chart stays ONE
    // authoritative engine — it simply gains a supplier dimension (party_id),
    // an effective-to date, an optional milk-type scope and an active flag, so
    // a farmer can be priced Fixed while others follow the fat/SNF formula.
    // Collections gain the override reason the spec requires when the operator
    // departs from the calculated rate. Purely additive/idempotent.
    try {
        const rcCols26 = db.prepare('PRAGMA table_info(milk_rate_chart)').all().map(c => c.name);
        const rcAdd26 = [
            ['party_id', 'INTEGER DEFAULT NULL'],
            ['effective_to', 'TEXT DEFAULT NULL'],
            ['milk_type', "TEXT DEFAULT ''"],
            ['is_active', 'INTEGER DEFAULT 1']
        ];
        for (const [col, def] of rcAdd26) {
            if (!rcCols26.includes(col)) {
                try { db.exec(`ALTER TABLE milk_rate_chart ADD COLUMN ${col} ${def};`); } catch (e) { /* concurrent */ }
            }
        }
        const mcCols26 = db.prepare('PRAGMA table_info(milk_collections)').all().map(c => c.name);
        if (!mcCols26.includes('rate_override_reason')) {
            try { db.exec("ALTER TABLE milk_collections ADD COLUMN rate_override_reason TEXT DEFAULT '';"); } catch (e) { /* concurrent */ }
        }
        try {
            db.exec('CREATE INDEX IF NOT EXISTS idx_rate_chart_party ON milk_rate_chart(party_id);');
        } catch (e) { /* index already there */ }
    } catch (e26) {
        console.log('Migration 26 (supplier milk pricing) skipped:', e26.message);
    }

    // Migration 27: persistent link cash_deposits ↔ bank_transactions.
    // Lets a register deposit be traced to the exact bank-statement row it
    // deposited (and back), with the audit trail already written on every
    // cash_deposits change. Purely additive/idempotent.
    try {
        const cdCols27 = db.prepare('PRAGMA table_info(cash_deposits)').all().map(c => c.name);
        if (!cdCols27.includes('bank_txn_id')) {
            db.exec('ALTER TABLE cash_deposits ADD COLUMN bank_txn_id INTEGER DEFAULT NULL;');
        }
    } catch (e27) {
        console.log('Migration 27 (cash deposit ↔ bank link) skipped:', e27.message);
    }

    // Migration 28: advance normalization (idempotent, runs every startup).
    // Backfills transaction_type on advance payments, links each advance
    // payment to its ledger debit row, tags leftover advance receipts and
    // reclassifies "advance returned" receipts — so the Advance Recovery
    // Register, P&L and cash/bank reports all agree with the Excel history.
    // Lazy require avoids a db↔accounting circular import at load time.
    try {
        const { normalizeAdvances } = require('./operations/accounting');
        const advReport = normalizeAdvances(db);
        if (Object.values(advReport).some(v => v > 0)) {
            console.log('Migration 28 (advance normalization):', JSON.stringify(advReport));
        }
    } catch (e28) {
        console.log('Migration 28 (advance normalization) skipped:', e28.message);
    }

    // Migration 29: D13 (late finding — docs/AUDIT-NORMALIZATION-2026-10.md)
    // Void the Collection-sheet "PETTY CASH" mirror payments.
    // The Collection sheet logs cash handed from the collection counter to the
    // petty box; the same money is already counted through the PETTY CASH
    // register (petty_cash expense rows + payments type='advance'). Keeping
    // both legs double-counted cash out by Rs 301,420 (69 payments). The
    // pseudo-party's 71 ledger rows are all zero-value placeholders, so removing
    // them changes no balance — verified before/after on a database copy.
    // The importer now skips those rows (importCollections), so this runs once.
    try {
        const pettyIds = db.prepare(
            "SELECT id FROM parties WHERE UPPER(TRIM(name)) = 'PETTY CASH'"
        ).all().map(r => r.id);
        if (pettyIds.length) {
            const ph = pettyIds.map(() => '?').join(',');
            const payRows = db.prepare(
                `SELECT id, amount FROM payments WHERE type = 'payment' AND party_id IN (${ph})`
            ).all(...pettyIds);
            // Only zero-value placeholder rows are removed: a real ledger row
            // (debit/credit != 0) would change a party balance and must be
            // reviewed by hand, never silently dropped.
            const ledRows = db.prepare(
                `SELECT id FROM ledger_entries
                  WHERE reference_type = 'payment_received' AND party_id IN (${ph})
                    AND debit = 0 AND credit = 0`
            ).all(...pettyIds);
            if (payRows.length || ledRows.length) {
                const paySum = payRows.reduce((s, r) => s + (Number(r.amount) || 0), 0);
                db.transaction(() => {
                    const delPay = db.prepare('DELETE FROM payments WHERE id = ?');
                    const delLed = db.prepare('DELETE FROM ledger_entries WHERE id = ?');
                    for (const r of payRows) delPay.run(r.id);
                    for (const r of ledRows) delLed.run(r.id);
                })();
                console.log(`Migration 29 (petty mirror void): removed ${payRows.length} payments (Rs ${paySum.toFixed(2)}) + ${ledRows.length} zero-value ledger rows for party 'PETTY CASH'`);
            }
        }
    } catch (e29) {
        console.log('Migration 29 (petty mirror void) skipped:', e29.message);
    }

    // Migration 30: D8 — petty expense head mis-mapped.
    // Imported expense vouchers carried the meaningless head 'Payment' with the
    // real detail in description. Re-head those rows to their description so
    // grouping/search works, and so future imports (which write head =
    // description, fallback 'Payment') dedupe against them exactly.
    // Rows with a blank description keep 'Payment' (the import fallback).
    try {
        const rehead = db.prepare(`
            UPDATE petty_cash SET expense_head = TRIM(description)
             WHERE expense_head = 'Payment'
               AND COALESCE(TRIM(description), '') <> ''
        `).run();
        if (rehead.changes > 0) {
            console.log(`Migration 30 (petty expense heads): ${rehead.changes} voucher(s) re-headed to their description`);
        }
    } catch (e30) {
        console.log('Migration 30 (petty expense heads) skipped:', e30.message);
    }

    // Migration 31: employees.updated_at — saveEmployee's UPDATE and the merge
    // path write it, but schema.sql/Migration 20 created the table without the
    // column, so editing an employee threw "no such column: updated_at" (D6).
    // ALTER cannot use a non-constant default, so new rows fall back to the
    // column default in the CREATE and to datetime('now') in code.
    try {
        const empCols = db.prepare('PRAGMA table_info(employees)').all().map(c => c.name);
        if (empCols.length && !empCols.includes('updated_at')) {
            db.exec('ALTER TABLE employees ADD COLUMN updated_at TEXT DEFAULT NULL');
            console.log('Migration 31 (employees.updated_at): column added');
        }
    } catch (e31) {
        console.log('Migration 31 (employees.updated_at) skipped:', e31.message);
    }

    // Migration 32: product master normalization (D7/D9, req 10/11/12/33/34/45).
    // Additive only: code, archive flag, four type flags, and the rate-history
    // table. Existing products keep full behaviour (active=1, all flags on).
    try {
        const pCols = db.prepare('PRAGMA table_info(products)').all().map(c => c.name);
        const added = [];
        if (pCols.length) {
            const add = (col, ddl) => { if (!pCols.includes(col)) { db.exec(`ALTER TABLE products ADD COLUMN ${ddl}`); added.push(col); } };
            add('code', "code TEXT DEFAULT ''");
            add('active', 'active INTEGER DEFAULT 1');
            add('is_stocked', 'is_stocked INTEGER DEFAULT 1');
            add('is_saleable', 'is_saleable INTEGER DEFAULT 1');
            add('is_purchaseable', 'is_purchaseable INTEGER DEFAULT 1');
            add('is_produced', 'is_produced INTEGER DEFAULT 1');
        }
        db.exec(`CREATE TABLE IF NOT EXISTS product_rate_history (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            product_id INTEGER NOT NULL,
            old_rate REAL DEFAULT 0,
            new_rate REAL DEFAULT 0,
            effective_from TEXT DEFAULT '',
            reason TEXT DEFAULT '',
            changed_by INTEGER DEFAULT NULL,
            created_at TEXT DEFAULT (datetime('now','localtime'))
        )`);
        if (added.length) console.log(`Migration 32 (product master): added ${added.join(', ')} + product_rate_history`);
    } catch (e32) {
        console.log('Migration 32 (product master) skipped:', e32.message);
    }

    // Migration 33 (legacy): retain payment bank metadata columns for compatibility.
    // Bank rows are standalone; do not create or backfill cross-module links.
    try {
        const payCols = db.prepare('PRAGMA table_info(payments)').all().map(c => c.name);
        const added = [];
        const addPay = (col, ddl) => { if (!payCols.includes(col)) { db.exec(`ALTER TABLE payments ADD COLUMN ${ddl}`); added.push(col); } };
        addPay('bank_txn_id', 'bank_txn_id INTEGER DEFAULT NULL');
        addPay('bank_account', "bank_account TEXT DEFAULT ''");
        addPay('bank_reference', "bank_reference TEXT DEFAULT ''");

        if (added.length) {
            console.log(`Migration 33 (legacy payment bank metadata): added ${added.join(', ')}`);
        }
    } catch (e33) {
        console.log('Migration 33 (payment↔bank link) skipped:', e33.message);
    }

    // Migration 34: prepaid expenses (advance rent). A payment for future use is
    // an asset — six months of rent must not hit one month's P&L. Additive and
    // idempotent; existing books are untouched until a record is added.
    try {
        const { ensureSchema } = require('./operations/prepaid_rent');
        ensureSchema(db);
    } catch (e34) {
        console.log('Migration 34 (prepaid expenses) skipped:', e34.message);
    }

    // Migration 35: transaction date vs accounting / effective date. Adds the
    // columns and backfills accounting_date from the existing date (never moves
    // a historical amount to another month), and links petty-cash/expense
    // payees to parties only on an exact unique name match.
    try {
        const { ensureAccountingDates } = require('./operations/accounting_dates');
        const report = ensureAccountingDates(db);
        if (report.added_columns.length || !report.already_current || report.totals) {
            console.log('Accounting-date migration:', JSON.stringify(report));
        }
    } catch (e35) {
        console.log('Migration 35 (accounting dates) skipped:', e35.message);
    }

    // Migration 36: party-statement repair. An Excel fresh import used to
    // rebuild petty cash / expenses / the Payment register without posting the
    // supplier debit, so the statement showed no payment for those vouchers.
    // This posts the missing row from the original register row — idempotent,
    // no guessing (unlinked rows are left for manual review), no register row
    // altered.
    try {
        const { ensurePartyStatementRows } = require('./operations/statement_repair');
        ensurePartyStatementRows(db);
    } catch (e36) {
        console.log('Migration 36 (party statement repair) skipped:', e36.message);
    }

    // Migration 37: remove the Payment-sheet mirror rows an older importer
    // created in petty_cash. The same voucher was written to BOTH `payments`
    // (the register + supplier debit) and `petty_cash`, so cash was reduced
    // twice and the P&L counted a supplier payment as operating expense.
    // Only provable mirrors are removed: same party, date, amount and payee
    // name, the payment note that the importer itself wrote, and no operator
    // edit on the petty row. The Payment register row — the actual record — is
    // never touched, so no history is lost. A backup is taken before any change.
    try {
        const mirrors = db.prepare(`
            SELECT pc.id, pc.date, pc.amount, pc.paid_to
              FROM petty_cash pc
              JOIN payments p ON p.party_id = pc.party_id AND p.type = 'payment'
                              AND p.date = pc.date AND ABS(p.amount - pc.amount) < 0.005
              JOIN parties pt ON pt.id = pc.party_id
             WHERE UPPER(TRIM(pt.name)) = UPPER(TRIM(pc.paid_to))
               AND (p.notes = 'Payment: ' || COALESCE(pc.description, '')
                    OR (COALESCE(pc.description, '') = '' AND p.notes = 'Payment'))
               AND NOT EXISTS (SELECT 1 FROM audit_log a
                                WHERE a.table_name = 'petty_cash' AND a.record_id = pc.id AND a.action = 'update')
        `).all();
        if (mirrors.length) {
            const delLedger = db.prepare("DELETE FROM ledger_entries WHERE reference_type = 'adjustment' AND reference_id = ? AND description LIKE 'PETTY:%'");
            const delPc = db.prepare('DELETE FROM petty_cash WHERE id = ?');
            db.transaction(() => {
                for (const m of mirrors) { delLedger.run(m.id); delPc.run(m.id); }
            })();
            console.log(`Migration 37 (payment mirror rows): removed ${mirrors.length} duplicate petty-cash row(s) that the Payment register already records`);
        }
    } catch (e37) {
        console.log('Migration 37 (payment mirror rows) skipped:', e37.message);
    }

    // Migration 38: link purchase statement rows to their milk collections.
    // The importer knows which bill produced every collection
    // (milk_collections.purchase_ref_id); older databases were read with an
    // amount-only guess, so a bill whose Party_Ledger line carried a different
    // figure left its collections off the statement. The link is persisted
    // once here and refreshed after every import. Idempotent, and it writes no
    // amount: only rows in milk_statement_links.
    try {
        const { repairMilkLinks } = require('./operations/milk_links');
        const milkLinks = repairMilkLinks(db);
        if (milkLinks.linked || milkLinks.orphans_removed) {
            console.log(`Milk statement links: ${milkLinks.linked} collection(s) linked to purchase rows`
                + (milkLinks.ambiguous ? `, ${milkLinks.ambiguous} row(s) left unlinked` : ''));
        }
    } catch (e38) {
        console.log('Migration 38 (milk statement links) skipped:', e38.message);
    }

    // Migration 39: per-product purchase / sales / stock units with explicit
    // conversion. ADDITIVE ONLY — columns and one table are added, every
    // existing transaction keeps its quantity, unit, rate and amount. New
    // `stock_quantity` columns are backfilled with the OLD behaviour
    // (quantity === stock quantity) so closing stock is identical the moment
    // the migration finishes; from then on only NEW lines convert.
    // A copy of the database is taken before the columns are added.
    try {
        const unitCols = [
            ['purchase_unit', "TEXT DEFAULT ''"], ['sales_unit', "TEXT DEFAULT ''"],
            ['stock_unit', "TEXT DEFAULT ''"], ['purchase_factor', 'REAL DEFAULT 1'],
            ['sales_factor', 'REAL DEFAULT 1'], ['decimal_precision', 'INTEGER DEFAULT 2']
        ];
        const have = new Set(db.prepare("PRAGMA table_info('products')").all().map(c => c.name));
        const needProducts = unitCols.some(([name]) => !have.has(name));
        const itemHave = (t) => new Set(db.prepare(`PRAGMA table_info('${t}')`).all().map(c => c.name));
        const needItems = !itemHave('purchase_items').has('stock_quantity') || !itemHave('sales_items').has('stock_quantity');

        if (needProducts || needItems) {
            try {
                const fs = require('fs');
                const stamp = new Date().toISOString().replace(/[:.]/g, '-');
                db.pragma('wal_checkpoint(TRUNCATE)');
                const dest = db.name.replace(/\.db$/, '') + '.bak-pre-unit-settings-' + stamp + '.db';
                fs.copyFileSync(db.name, dest);
                console.log('Unit-settings migration: database copied to', dest);
            } catch (e) { console.log('Unit-settings migration: backup skipped —', e.message); }
        }

        for (const [name, type] of unitCols) {
            if (!have.has(name)) db.exec(`ALTER TABLE products ADD COLUMN ${name} ${type}`);
        }
        for (const table of ['purchase_items', 'sales_items']) {
            const cols = itemHave(table);
            if (!cols.has('stock_quantity')) db.exec(`ALTER TABLE ${table} ADD COLUMN stock_quantity REAL`);
            if (!cols.has('stock_unit')) db.exec(`ALTER TABLE ${table} ADD COLUMN stock_unit TEXT DEFAULT ''`);
        }

        const { ensureUnits, STANDARD_UNITS } = require('./operations/units');
        ensureUnits(db);
        const normalize = require('./operations/unit_conversion').normalizeUnit;
        const codes = new Set(db.prepare('SELECT code FROM units').all().map(r => r.code));
        const rows = db.prepare('SELECT id, unit, purchase_unit, sales_unit, stock_unit, purchase_factor, sales_factor, decimal_precision FROM products').all();
        const upd = db.prepare(`UPDATE products SET purchase_unit=?, sales_unit=?, stock_unit=?,
            purchase_factor=?, sales_factor=?, decimal_precision=?,
            unit=COALESCE(NULLIF(?, ''), unit) WHERE id=?`);
        const tx = db.transaction(() => {
            for (const p of rows) {
                const legacy = normalize(p.unit) || 'kg';
                const stock = normalize(p.stock_unit) || legacy;
                const purchase = normalize(p.purchase_unit) || stock;
                const sales = normalize(p.sales_unit) || stock;
                // A unit mentioned by a product but missing from the table is
                // added as an active custom unit so no setting is unlabelled.
                for (const c of [stock, purchase, sales]) {
                    if (c && !codes.has(c)) {
                        db.prepare("INSERT OR IGNORE INTO units (code, name, kind, is_system, active, sort_order) VALUES (?, ?, 'other', 0, 1, 500)").run(c, c);
                        codes.add(c);
                    }
                }
                const pf = Number(p.purchase_factor);
                const sf = Number(p.sales_factor);
                const dp = Number(p.decimal_precision);
                upd.run(
                    purchase, sales, stock,
                    isFinite(pf) && pf > 0 ? pf : 1,
                    isFinite(sf) && sf > 0 ? sf : 1,
                    Number.isInteger(dp) && dp >= 0 && dp <= 4 ? dp : 2,
                    stock, p.id
                );
            }
        });
        tx();

        // Historical lines: today's meaning of `quantity` IS the stock quantity.
        for (const table of ['purchase_items', 'sales_items']) {
            db.prepare(`UPDATE ${table} SET stock_quantity = quantity WHERE stock_quantity IS NULL`).run();
            db.prepare(`UPDATE ${table} SET stock_unit = COALESCE(NULLIF(stock_unit,''),
                (SELECT COALESCE(NULLIF(p.stock_unit,''), p.unit) FROM products p WHERE p.id = ${table}.product_id), unit, '')
                WHERE stock_unit IS NULL OR stock_unit = ''`).run();
        }
        if (needProducts || needItems) {
            const p = db.prepare('SELECT COUNT(*) n FROM products').get().n;
            const pi = db.prepare('SELECT COUNT(*) n FROM purchase_items').get().n;
            const si = db.prepare('SELECT COUNT(*) n FROM sales_items').get().n;
            console.log(`Unit settings ready: ${p} product(s), ${pi} purchase line(s), ${si} sales line(s); historical quantities untouched (stock quantity = entered quantity)`);
        }
    } catch (e39) {
        console.log('Migration 39 (product units) skipped:', e39.message);
    }

    // Migration 40: Milk Quality Control & Laboratory. Additive only — new
    // laboratory tables and settings; no existing table, amount or supplier is
    // touched. Seeded coefficients are editable laboratory defaults, and the
    // bench equipment row carries only what the machine photograph confirms
    // (RPM, rotor radius and RCF stay empty until documentation is checked).
    try {
        const { ensureLabTables } = require('./operations/lab');
        ensureLabTables(db);
    } catch (e40) {
        console.log('Migration 40 (laboratory) skipped:', e40.message);
    }

    // Migration 41: encrypt stored credentials (SMTP password) at rest.
    // Non-destructive: the value is read, encrypted with the machine key from
    // shared/secret-store.js, and written back. Sending email keeps working.
    try {
        const { encryptExistingSecrets } = require('./secret-store');
        const n = encryptExistingSecrets(db);
        if (n > 0) console.log(`Migration 41: ${n} stored secret(s) encrypted at rest`);
    } catch (e41) {
        console.log('Migration 41 (encrypt secrets) skipped:', e41.message);
    }

    // Migration 42: server-side invoice numbering. Adds the sequence table and
    // makes the numbers the system issues impossible to duplicate.
    //
    // The UNIQUE index is PARTIAL — it covers only numbers in the format the
    // sequence produces (INV-<4-digit fiscal year>-<5 digits>). Historical and
    // imported document numbers (BILL-…, the old INV-YYMMDD-NNN, a workbook row
    // entered twice) are left exactly as they are: rewriting an old invoice
    // number would alter history, and a full UNIQUE index would refuse to load
    // a workbook that already contains a duplicate. Duplicates of *any* number
    // are still refused at save time (shared/operations/sales.js).
    try {
        db.exec('CREATE TABLE IF NOT EXISTS invoice_sequences (fy TEXT PRIMARY KEY, next_no INTEGER NOT NULL DEFAULT 1)');
        db.exec('CREATE INDEX IF NOT EXISTS idx_sales_invoice_no ON sales(invoice_no)');
        db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_sales_invoice_seq_unique
                 ON sales(invoice_no)
                 WHERE invoice_no GLOB 'INV-[0-9][0-9][0-9][0-9]-[0-9][0-9][0-9][0-9][0-9]'`);
        const dup = db.prepare('SELECT COUNT(*) c FROM (SELECT invoice_no FROM sales GROUP BY invoice_no HAVING COUNT(*) > 1)').get().c;
        if (dup > 0) {
            console.log(`Migration 42: ${dup} historical invoice number(s) are still duplicated. They are left untouched and new invoices are numbered from invoice_sequences; see scripts/audit/detect-duplicates.js to resolve them.`);
        }
    } catch (e42) {
        console.log('Migration 42 (invoice sequences) skipped:', e42.message);
    }

    // Migration 43: WhatsApp invoice delivery (official Meta Cloud API).
    // Additive only: seven optional party columns plus three delivery-tracking
    // tables. No existing column, row or financial calculation is touched, and
    // the database file is copied before the first ALTER like the earlier
    // unit-settings migration.
    try {
        const partyColumns = db.prepare('PRAGMA table_info(parties)').all().map(c => c.name);
        if (!partyColumns.includes('whatsapp_number')) {
            const dbFile = db.name && db.name !== ':memory:' ? db.name : null;
            if (dbFile) {
                try {
                    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
                    fs.copyFileSync(dbFile, `${dbFile}.bak-pre-whatsapp-${stamp}`);
                } catch (copyErr) {
                    console.log('Migration 43: could not copy the database before the party columns were added:', copyErr.message);
                }
            }
        }
        const addPartyColumn = (name, ddl) => {
            if (!partyColumns.includes(name)) db.exec(`ALTER TABLE parties ADD COLUMN ${ddl}`);
        };
        addPartyColumn('whatsapp_number', "whatsapp_number TEXT DEFAULT ''");
        addPartyColumn('whatsapp_country_code', "whatsapp_country_code TEXT DEFAULT '+977'");
        addPartyColumn('whatsapp_enabled', 'whatsapp_enabled INTEGER DEFAULT 0');
        addPartyColumn('whatsapp_consent', "whatsapp_consent TEXT DEFAULT ''");
        addPartyColumn('whatsapp_consent_at', "whatsapp_consent_at TEXT DEFAULT ''");
        addPartyColumn('whatsapp_consent_source', "whatsapp_consent_source TEXT DEFAULT ''");
        addPartyColumn('preferred_language', "preferred_language TEXT DEFAULT 'en'");

        db.exec(`CREATE TABLE IF NOT EXISTS whatsapp_deliveries (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            invoice_id INTEGER NOT NULL,
            notification_type TEXT NOT NULL DEFAULT 'invoice',
            party_id INTEGER DEFAULT NULL,
            to_number TEXT DEFAULT '',
            language TEXT DEFAULT 'en',
            template_name TEXT DEFAULT '',
            status TEXT NOT NULL DEFAULT 'not_sent',
            wamid TEXT DEFAULT NULL,
            error_code TEXT DEFAULT NULL,
            error_message TEXT DEFAULT NULL,
            attempts INTEGER NOT NULL DEFAULT 0,
            created_at TEXT DEFAULT (datetime('now','localtime')),
            updated_at TEXT DEFAULT (datetime('now','localtime')),
            sent_at TEXT DEFAULT NULL,
            delivered_at TEXT DEFAULT NULL,
            read_at TEXT DEFAULT NULL,
            failed_at TEXT DEFAULT NULL,
            UNIQUE(invoice_id, notification_type)
        )`);
        db.exec(`CREATE TABLE IF NOT EXISTS whatsapp_attempts (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            delivery_id INTEGER NOT NULL,
            attempt_no INTEGER NOT NULL,
            requested_at TEXT DEFAULT (datetime('now','localtime')),
            outcome TEXT NOT NULL,
            http_status INTEGER DEFAULT NULL,
            wamid TEXT DEFAULT NULL,
            error_code TEXT DEFAULT NULL,
            error_message TEXT DEFAULT NULL,
            FOREIGN KEY (delivery_id) REFERENCES whatsapp_deliveries(id)
        )`);
        db.exec(`CREATE TABLE IF NOT EXISTS whatsapp_events (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            wamid TEXT DEFAULT NULL,
            event_type TEXT NOT NULL DEFAULT 'status',
            status TEXT DEFAULT NULL,
            event_key TEXT UNIQUE,
            payload TEXT DEFAULT NULL,
            received_at TEXT DEFAULT (datetime('now','localtime'))
        )`);
        db.exec('CREATE INDEX IF NOT EXISTS idx_whatsapp_deliveries_status ON whatsapp_deliveries(status)');
        db.exec('CREATE INDEX IF NOT EXISTS idx_whatsapp_deliveries_wamid ON whatsapp_deliveries(wamid)');
        db.exec('CREATE INDEX IF NOT EXISTS idx_whatsapp_attempts_delivery ON whatsapp_attempts(delivery_id)');
    } catch (e43) {
        console.log('Migration 43 (WhatsApp delivery) skipped:', e43.message);
    }

    // Migration 44: multi-account bank accounting — SCHEMA ONLY.
    // Additive and idempotent. It creates the category master, import batches,
    // staged statement lines, reconciliation runs/matches, transfer links and a
    // few audit columns on bank_transactions / bank_accounts. It moves no money,
    // edits no existing row and deletes nothing. Historical rows keep
    // status='posted' (the column default) and stay exactly as they are.
    try {
        db.exec(`
            CREATE TABLE IF NOT EXISTS bank_categories (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL UNIQUE,
                direction TEXT NOT NULL DEFAULT 'both'
                    CHECK(direction IN ('credit', 'debit', 'both')),
                is_system INTEGER NOT NULL DEFAULT 0,
                is_active INTEGER NOT NULL DEFAULT 1,
                sort_order INTEGER NOT NULL DEFAULT 100,
                notes TEXT DEFAULT '',
                created_by INTEGER DEFAULT NULL,
                created_at TEXT DEFAULT (datetime('now', 'localtime')),
                updated_at TEXT DEFAULT (datetime('now', 'localtime'))
            );
            CREATE TABLE IF NOT EXISTS bank_import_batches (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                account_id INTEGER DEFAULT NULL,
                source_file TEXT DEFAULT '',
                source_kind TEXT DEFAULT 'excel',
                mapping_json TEXT DEFAULT '',
                rows_total INTEGER NOT NULL DEFAULT 0,
                rows_imported INTEGER NOT NULL DEFAULT 0,
                rows_skipped INTEGER NOT NULL DEFAULT 0,
                rows_flagged INTEGER NOT NULL DEFAULT 0,
                opening_balance REAL DEFAULT 0.0,
                closing_balance REAL DEFAULT 0.0,
                status TEXT NOT NULL DEFAULT 'preview'
                    CHECK(status IN ('preview', 'committed', 'undone')),
                notes TEXT DEFAULT '',
                created_by INTEGER DEFAULT NULL,
                created_at TEXT DEFAULT (datetime('now', 'localtime')),
                committed_at TEXT DEFAULT NULL
            );
            CREATE TABLE IF NOT EXISTS bank_statement_lines (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                batch_id INTEGER NOT NULL,
                account_id INTEGER DEFAULT NULL,
                line_no INTEGER DEFAULT 0,
                date TEXT DEFAULT '',
                value_date TEXT DEFAULT '',
                description TEXT DEFAULT '',
                counterparty_name TEXT DEFAULT '',
                reference_no TEXT DEFAULT '',
                debit REAL DEFAULT 0.0,
                credit REAL DEFAULT 0.0,
                balance REAL DEFAULT NULL,
                raw_json TEXT DEFAULT '',
                dedupe_key TEXT DEFAULT '',
                outcome TEXT NOT NULL DEFAULT 'pending'
                    CHECK(outcome IN ('pending', 'imported', 'skipped_duplicate', 'flagged', 'ignored')),
                reason TEXT DEFAULT '',
                bank_txn_id INTEGER DEFAULT NULL,
                created_at TEXT DEFAULT (datetime('now', 'localtime')),
                FOREIGN KEY (batch_id) REFERENCES bank_import_batches(id) ON DELETE CASCADE
            );
            CREATE TABLE IF NOT EXISTS bank_recon_runs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                account_id INTEGER DEFAULT NULL,
                period_from TEXT DEFAULT '',
                period_to TEXT DEFAULT '',
                statement_opening REAL DEFAULT NULL,
                statement_closing REAL DEFAULT NULL,
                app_opening REAL DEFAULT NULL,
                app_closing REAL DEFAULT NULL,
                difference REAL DEFAULT NULL,
                pending_count INTEGER NOT NULL DEFAULT 0,
                matched_count INTEGER NOT NULL DEFAULT 0,
                partial_count INTEGER NOT NULL DEFAULT 0,
                unmatched_count INTEGER NOT NULL DEFAULT 0,
                reviewed_count INTEGER NOT NULL DEFAULT 0,
                reconciled_count INTEGER NOT NULL DEFAULT 0,
                status TEXT NOT NULL DEFAULT 'in_progress'
                    CHECK(status IN ('in_progress', 'reviewed', 'reconciled')),
                notes TEXT DEFAULT '',
                created_by INTEGER DEFAULT NULL,
                created_at TEXT DEFAULT (datetime('now', 'localtime')),
                completed_at TEXT DEFAULT NULL
            );
            CREATE TABLE IF NOT EXISTS bank_matches (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                run_id INTEGER NOT NULL,
                statement_line_id INTEGER DEFAULT NULL,
                bank_txn_id INTEGER DEFAULT NULL,
                status TEXT NOT NULL DEFAULT 'pending'
                    CHECK(status IN ('pending', 'matched', 'partially_matched', 'unmatched', 'discrepancy', 'reviewed', 'reconciled')),
                matched_amount REAL DEFAULT 0.0,
                difference REAL DEFAULT 0.0,
                remarks TEXT DEFAULT '',
                created_by INTEGER DEFAULT NULL,
                created_at TEXT DEFAULT (datetime('now', 'localtime')),
                updated_at TEXT DEFAULT (datetime('now', 'localtime')),
                FOREIGN KEY (run_id) REFERENCES bank_recon_runs(id) ON DELETE CASCADE
            );
            CREATE TABLE IF NOT EXISTS bank_links (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                transfer_id TEXT NOT NULL,
                bank_txn_id INTEGER NOT NULL,
                leg TEXT NOT NULL CHECK(leg IN ('from', 'to')),
                note TEXT DEFAULT '',
                created_at TEXT DEFAULT (datetime('now', 'localtime')),
                UNIQUE(transfer_id, leg),
                UNIQUE(bank_txn_id)
            );
            CREATE INDEX IF NOT EXISTS idx_bank_categories_active ON bank_categories(is_active, sort_order);
            CREATE INDEX IF NOT EXISTS idx_bank_import_batches_account ON bank_import_batches(account_id);
            CREATE INDEX IF NOT EXISTS idx_bank_statement_lines_batch ON bank_statement_lines(batch_id);
            CREATE INDEX IF NOT EXISTS idx_bank_statement_lines_dedupe ON bank_statement_lines(dedupe_key);
            CREATE INDEX IF NOT EXISTS idx_bank_recon_runs_account ON bank_recon_runs(account_id);
            CREATE INDEX IF NOT EXISTS idx_bank_matches_run ON bank_matches(run_id);
            CREATE INDEX IF NOT EXISTS idx_bank_matches_txn ON bank_matches(bank_txn_id);
            CREATE INDEX IF NOT EXISTS idx_bank_links_transfer ON bank_links(transfer_id);
        `);

        // Audit / reconciliation columns. Each ADD is guarded by a column probe.
        const txnCols = db.prepare('PRAGMA table_info(bank_transactions)').all().map(c => c.name);
        const txnAdd = [
            ['internal_txn_no', 'TEXT DEFAULT NULL'],
            ['statement_ref', "TEXT DEFAULT ''"],
            ['verification_status', "TEXT NOT NULL DEFAULT 'unverified'"],
            ['status', "TEXT NOT NULL DEFAULT 'posted'"],
            ['reversal_of', 'INTEGER DEFAULT NULL'],
            ['attachment_path', "TEXT DEFAULT ''"],
            ['source', "TEXT DEFAULT 'manual'"],
            ['batch_id', 'INTEGER DEFAULT NULL'],
            ['category_id', 'INTEGER DEFAULT NULL'],
            ['updated_by', 'INTEGER DEFAULT NULL']
        ];
        for (const [col, def] of txnAdd) {
            if (!txnCols.includes(col)) {
                try { db.exec(`ALTER TABLE bank_transactions ADD COLUMN ${col} ${def}`); } catch (e) { /* concurrent */ }
            }
        }
        try {
            db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_bank_internal_txn_no
                     ON bank_transactions(internal_txn_no) WHERE internal_txn_no IS NOT NULL`);
        } catch (e) { /* duplicate values would be surfaced by the audit tools */ }

        const acctCols = db.prepare('PRAGMA table_info(bank_accounts)').all().map(c => c.name);
        if (acctCols.length) {
            if (!acctCols.includes('account_kind')) {
                try { db.exec("ALTER TABLE bank_accounts ADD COLUMN account_kind TEXT DEFAULT 'bank'"); } catch (e) { /* concurrent */ }
            }
            if (!acctCols.includes('currency')) {
                try { db.exec("ALTER TABLE bank_accounts ADD COLUMN currency TEXT DEFAULT 'NPR'"); } catch (e) { /* concurrent */ }
            }
        }

        // Seed the 17 standard categories once. Direction follows the bank's own
        // view: credit = money in, debit = money out.
        const seeded = db.prepare('SELECT COUNT(*) c FROM bank_categories').get().c;
        if (seeded === 0) {
            const seed = db.prepare(`INSERT OR IGNORE INTO bank_categories
                (name, direction, is_system, sort_order) VALUES (?, ?, 1, ?)`);
            let order = 10;
            for (const [name, direction] of [
                ['Customer Receipt', 'credit'],
                ['Cash Deposit', 'credit'],
                ['Loan Received', 'credit'],
                ['Capital Introduction', 'credit'],
                ['Other Income', 'credit'],
                ['Cheque Bounce / Reversal', 'credit'],
                ['Supplier Payment', 'debit'],
                ['Salary Payment', 'debit'],
                ['Rent Payment', 'debit'],
                ['Electricity / Utilities', 'debit'],
                ['Loan Repayment', 'debit'],
                ['Bank Charges', 'debit'],
                ['Tax / Government Fee', 'debit'],
                ['Cash Withdrawal', 'debit'],
                ['Petty Cash Top-up', 'debit'],
                ['Transport / Fuel', 'debit'],
                ['Miscellaneous Expense', 'debit']
            ]) {
                seed.run(name, direction, order);
                order += 10;
            }
            console.log('Migration 44: seeded 17 standard bank categories');
        }
    } catch (e44) {
        console.log('Migration 44 (multi-account bank schema) skipped:', e44.message);
    }

    // Migration 45: statutory document control. Additive and idempotent.
    // Adds the controlled document sequence, cancellation register, print log,
    // issued-document status columns and an append-only audit_log guard.
    // No historical invoice or receipt number is rewritten.
    try {
        const docs = require('./operations/documents');
        docs.ensureDocumentTables(db);

        const ensureColumn = (table, col, ddl) => {
            const cols = db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name);
            if (!cols.includes(col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
        };
        for (const table of ['sales', 'payments']) {
            ensureColumn(table, 'doc_status', "doc_status TEXT NOT NULL DEFAULT 'issued'");
            ensureColumn(table, 'issued_at', "issued_at TEXT DEFAULT ''");
            ensureColumn(table, 'issued_by', 'issued_by INTEGER DEFAULT NULL');
            ensureColumn(table, 'cancelled_at', "cancelled_at TEXT DEFAULT ''");
            ensureColumn(table, 'cancelled_by', 'cancelled_by INTEGER DEFAULT NULL');
            ensureColumn(table, 'cancellation_id', 'cancellation_id INTEGER DEFAULT NULL');
        }
        ensureColumn('payments', 'receipt_no', "receipt_no TEXT DEFAULT ''");

        db.exec(`CREATE INDEX IF NOT EXISTS idx_sales_doc_status ON sales(doc_status);
                 CREATE INDEX IF NOT EXISTS idx_payments_doc_status ON payments(doc_status);
                 CREATE INDEX IF NOT EXISTS idx_payments_receipt_no ON payments(receipt_no);`);
        try {
            db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_receipt_no_unique
                     ON payments(receipt_no)
                     WHERE receipt_no GLOB '*-[0-9][0-9][0-9][0-9]-[0-9][0-9][0-9][0-9][0-9]'`);
        } catch (e) { console.log('Migration 45: receipt number unique index skipped:', e.message); }

        // Historical rows keep 'issued' status; issued_at is filled from created_at
        // only when it is empty. Nothing else on those rows changes.
        for (const table of ['sales', 'payments']) {
            try {
                db.prepare(`UPDATE ${table} SET issued_at = created_at
                            WHERE (issued_at IS NULL OR issued_at = '') AND created_at IS NOT NULL`).run();
            } catch (e) { /* column may differ in test DBs */ }
        }

        // Seed the controlled sequence from the last INV number already used per
        // fiscal year. Existing numbers stay exactly as they are.
        try {
            const rows = db.prepare("SELECT invoice_no FROM sales WHERE invoice_no GLOB 'INV-[0-9][0-9][0-9][0-9]-[0-9][0-9][0-9][0-9][0-9]'").all();
            const maxByFy = new Map();
            for (const r of rows) {
                const m = String(r.invoice_no).match(/^INV-(\d{4})-(\d+)$/);
                if (!m) continue;
                const seq = parseInt(m[2], 10);
                if (!maxByFy.has(m[1]) || seq > maxByFy.get(m[1])) maxByFy.set(m[1], seq);
            }
            for (const [fy, maxSeq] of maxByFy) {
                const cur = db.prepare("SELECT next_no FROM document_sequences WHERE doc_type='sales_invoice' AND fy=? AND outlet='MAIN'").get(fy);
                const next = maxSeq + 1;
                if (!cur) {
                    db.prepare("INSERT INTO document_sequences (doc_type, fy, outlet, next_no) VALUES ('sales_invoice', ?, 'MAIN', ?)").run(fy, next);
                } else if (cur.next_no <= maxSeq) {
                    db.prepare("UPDATE document_sequences SET next_no = ? WHERE doc_type='sales_invoice' AND fy=? AND outlet='MAIN'").run(next, fy);
                }
            }
        } catch (e) { console.log('Migration 45: sequence seed skipped:', e.message); }

        // Append-only audit log: block UPDATE and DELETE at the database layer.
        db.exec(`CREATE TRIGGER IF NOT EXISTS audit_log_no_update
                 BEFORE UPDATE ON audit_log
                 BEGIN SELECT RAISE(ABORT, 'audit_log is append-only and cannot be changed'); END;
                 CREATE TRIGGER IF NOT EXISTS audit_log_no_delete
                 BEFORE DELETE ON audit_log
                 BEGIN SELECT RAISE(ABORT, 'audit_log is append-only and cannot be deleted'); END;`);
    } catch (e45) {
        console.log('Migration 45 (statutory document control) skipped:', e45.message);
    }

    // Migration 46: remaining statutory modules — VAT tax invoice columns,
    // product tax categories, credit/debit notes, TDS, fixed assets,
    // attachments and the CBMS export/submission queue. Additive and idempotent.
    try {
        const statutorySchema = require('./operations/statutory_schema');
        statutorySchema.ensureStatutorySchema(db);
    } catch (e46) {
        console.log('Migration 46 (statutory modules) skipped:', e46.message);
    }

    // Migration 47: period locks — admin-controlled BS date ranges that block
    // new, changed or cancelled entries. Additive and idempotent.
    try {
        const periodLocks = require('./operations/period_locks');
        periodLocks.ensurePeriodLockTable(db);
    } catch (e47) {
        console.log('Migration 47 (period locks) skipped:', e47.message);
    }

    // Migration 48: Fat / CLR / SNF laboratory calculator — additive columns
    // for CLR mode, manual SNF, flags, approval and sample shift. No existing
    // laboratory row is rewritten.
    try {
        const labModule = require('./operations/lab');
        labModule.ensureLabTables(db);
    } catch (e48) {
        console.log('Migration 48 (lab SNF calculator) skipped:', e48.message);
    }

    // Migration 49: Journal Vouchers and Chart of Accounts. Additive and
    // idempotent. Seeds the standard account codes; never rewrites a document.
    try {
        require('./operations/journal_vouchers').ensureJournalTables(db);
    } catch (e49) {
        console.log('Migration 49 (journal vouchers and chart of accounts) skipped:', e49.message);
    }

    // Migration 50: controlled purchase voucher numbers (PU-<FY>-#####) and
    // issued-document protection for purchases. Additive and idempotent: old
    // bills keep their bill_no and get an empty purchase_no (never renumbered).
    try {
        require('./operations/documents').ensureDocumentTables(db);
        const pCols = db.prepare('PRAGMA table_info(purchases)').all().map(c => c.name);
        if (pCols.length) {
            if (!pCols.includes('purchase_no')) db.exec("ALTER TABLE purchases ADD COLUMN purchase_no TEXT DEFAULT ''");
            if (!pCols.includes('doc_status')) db.exec("ALTER TABLE purchases ADD COLUMN doc_status TEXT NOT NULL DEFAULT 'issued'");
            if (!pCols.includes('issued_at')) db.exec("ALTER TABLE purchases ADD COLUMN issued_at TEXT DEFAULT ''");
            if (!pCols.includes('issued_by')) db.exec('ALTER TABLE purchases ADD COLUMN issued_by INTEGER DEFAULT NULL');
            if (!pCols.includes('cancelled_at')) db.exec("ALTER TABLE purchases ADD COLUMN cancelled_at TEXT DEFAULT ''");
            if (!pCols.includes('cancelled_by')) db.exec('ALTER TABLE purchases ADD COLUMN cancelled_by INTEGER DEFAULT NULL');
            if (!pCols.includes('cancellation_id')) db.exec('ALTER TABLE purchases ADD COLUMN cancellation_id INTEGER DEFAULT NULL');
            db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_purchases_purchase_no_unique
                     ON purchases(purchase_no)
                     WHERE purchase_no GLOB 'PU-[0-9][0-9][0-9][0-9]-[0-9][0-9][0-9][0-9][0-9]'`);
            db.exec('CREATE INDEX IF NOT EXISTS idx_purchases_doc_status ON purchases(doc_status)');
        }
    } catch (e50) {
        console.log('Migration 50 (purchase voucher numbering) skipped:', e50.message);
    }

    // Migration 51: database-level delete protection for issued documents, and
    // salary TDS / SSF columns. Direct SQL DELETE of an issued invoice,
    // purchase voucher or numbered receipt/payment is blocked by a trigger;
    // the app cancels the row instead (doc_status = 'cancelled'). Cash
    // collection and PDC payment rows carry no controlled number and stay
    // deletable by their own edit/reversal paths. Additive and idempotent.
    try {
        db.exec(`
            CREATE TRIGGER IF NOT EXISTS sales_block_delete_issued
            BEFORE DELETE ON sales
            WHEN COALESCE(OLD.doc_status, 'issued') <> 'cancelled'
            BEGIN
                SELECT RAISE(ABORT, 'Issued sales invoice cannot be deleted; cancel it with a documented reason');
            END;
            CREATE TRIGGER IF NOT EXISTS purchases_block_delete_issued
            BEFORE DELETE ON purchases
            WHEN COALESCE(OLD.doc_status, 'issued') <> 'cancelled'
            BEGIN
                SELECT RAISE(ABORT, 'Issued purchase voucher cannot be deleted; cancel it with a documented reason');
            END;
            CREATE TRIGGER IF NOT EXISTS payments_block_delete_numbered
            BEFORE DELETE ON payments
            WHEN OLD.receipt_no GLOB '*-[0-9][0-9][0-9][0-9]-[0-9][0-9][0-9][0-9][0-9]'
            BEGIN
                SELECT RAISE(ABORT, 'Numbered receipt or payment cannot be deleted; cancel it with a documented reason');
            END;
        `);
        const srCols = db.prepare('PRAGMA table_info(salary_records)').all().map(c => c.name);
        if (srCols.length) {
            const ensureCol = (name, ddl) => { if (!srCols.includes(name)) db.exec(`ALTER TABLE salary_records ADD COLUMN ${ddl}`); };
            ensureCol('gross_salary', 'gross_salary REAL DEFAULT 0.0');
            ensureCol('ssf_employee', 'ssf_employee REAL DEFAULT 0.0');
            ensureCol('ssf_employer', 'ssf_employer REAL DEFAULT 0.0');
            ensureCol('tds', 'tds REAL DEFAULT 0.0');
        }
    } catch (e51) {
        console.log('Migration 51 (issued-document delete triggers / salary TDS-SSF) skipped:', e51.message);
    }

    // Backfill any parties that are still missing party_code (runs every startup)
    // This catches parties created by seed scripts, imports, or initial bulk inserts
    try {
        const typePrefixes = {
            'customer': 'CUS',
            'supplier': 'SUP',
            'both': 'PTY',
            'farmer': 'FRM',
            'partner': 'PTR'
        };
        const noCodeParties = db.prepare(
            "SELECT id, type FROM parties WHERE party_code IS NULL OR party_code = ''"
        ).all();
        if (noCodeParties.length > 0) {
            const updateStmt = db.prepare("UPDATE parties SET party_code = ? WHERE id = ?");
            for (const p of noCodeParties) {
                const prefix = typePrefixes[p.type] || 'PTY';
                const code = prefix + '-' + String(p.id).padStart(4, '0');
                updateStmt.run(code, p.id);
            }
            console.log(`  → ${noCodeParties.length} parties backfilled with auto-generated codes`);
        }
    } catch (e3) {
        console.log('Party code backfill skipped:', e3.message);
    }

    console.log('Migrations complete');
}

// ──────────────────────────────────────────────────────────────
// Safe query helper
// ──────────────────────────────────────────────────────────────

/**
 * Wrap a database operation in a try/catch and return a standard
 * { success, data } or { success, error } response.
 */
function safeRun(fn) {
    try {
        const result = fn();
        // Async operations (for example CBMS submit) must resolve before the
        // result goes back over HTTP/IPC; otherwise callers receive a Promise.
        if (result && typeof result.then === 'function') {
            return result.then(
                (value) => ({ success: true, data: value }),
                (error) => {
                    console.error('DB Error:', (error && error.message) || error);
                    return { success: false, error: (error && error.message) || String(error) };
                }
            );
        }
        return { success: true, data: result };
    } catch (error) {
        console.error('DB Error:', error.message);
        return { success: false, error: error.message };
    }
}

module.exports = {
    initDatabase,
    openDatabase,
    safeRun,
    runMigrations,
};
