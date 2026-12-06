#!/usr/bin/env node
/**
 * Prarambha Account & Stock Management — publish a read-only mobile snapshot
 * ==========================================================================
 * Copies the LIVE database to a verified temporary snapshot and uploads it to
 * the hosted read-only mirror (`POST /api/sync/ingest`), which replaces its
 * whole copy atomically. Nothing is merged row by row, so a duplicate
 * transaction is impossible.
 *
 * The live database is only READ, and the Excel workbook is never touched.
 *
 * Usage:
 *   node scripts/sync/publish-snapshot.js
 *
 * Environment (.env is read when present):
 *   MOBILE_SYNC_URL    https://your-app.onrender.com   (required)
 *   MOBILE_SYNC_TOKEN  the same value as the host's env var (required)
 *   DB_DIR             folder holding dairy-plant.db (optional, default ./data)
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

try { require('dotenv').config(); } catch (e) { /* dotenv optional */ }

const Database = require('better-sqlite3');
const backupOps = require('../../shared/operations/backup');
const { verifyBackupFile } = require('../../shared/operations/data_cleanup');

const ROOT = path.resolve(__dirname, '..', '..');
const DB_DIR = process.env.DB_DIR || path.join(ROOT, 'data');
const DB_PATH = path.join(DB_DIR, 'dairy-plant.db');

const SYNC_URL = String(process.env.MOBILE_SYNC_URL || '').replace(/\/+$/, '');
const SYNC_TOKEN = process.env.MOBILE_SYNC_TOKEN || '';

function fail(message) {
    console.error(`\n  ❌ ${message}\n`);
    process.exit(1);
}

function sha256(filePath) {
    return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

/** The latest BS date actually recorded, so the phone can state its data date. */
function dataAsOf(db) {
    const queries = [
        'SELECT MAX(date) AS d FROM ledger_entries',
        'SELECT MAX(date) AS d FROM sales',
        'SELECT MAX(date) AS d FROM purchases',
        'SELECT MAX(date) AS d FROM payments',
        'SELECT MAX(date) AS d FROM milk_collections'
    ];
    let max = '';
    for (const sql of queries) {
        try {
            const row = db.prepare(sql).get();
            if (row && row.d && String(row.d) > max) max = String(row.d);
        } catch (e) { /* table absent — skip */ }
    }
    return max;
}

async function main() {
    if (!SYNC_URL) fail('MOBILE_SYNC_URL is not set. Example: MOBILE_SYNC_URL=https://dairy.onrender.com');
    if (!SYNC_TOKEN) fail('MOBILE_SYNC_TOKEN is not set (it must match the host environment variable).');
    if (!fs.existsSync(DB_PATH)) fail(`Database not found: ${DB_PATH}`);

    console.log('\n  📱 Publishing mobile snapshot');
    console.log('  ───────────────────────────────────────');
    console.log(`  Source DB:  ${DB_PATH}`);
    console.log(`  Target:     ${SYNC_URL}`);

    const db = new Database(DB_PATH, { readonly: true, fileMustExist: true });
    let tmpPath = null;
    try {
        const integrity = db.pragma('integrity_check', { simple: true });
        if (String(integrity).toLowerCase() !== 'ok') {
            fail(`The live database failed integrity_check (${integrity}). Nothing was published.`);
        }
        const asOf = dataAsOf(db);
        const parties = db.prepare('SELECT COUNT(*) AS c FROM parties').get().c;
        const ledger = db.prepare('SELECT COUNT(*) AS c FROM ledger_entries').get().c;
        console.log(`  Data:       ${parties} parties, ${ledger} ledger entries, latest date ${asOf || 'unknown'}`);

        tmpPath = path.join(os.tmpdir(), `dairy-mobile-snapshot-${Date.now()}.db`);
        console.log('  Snapshot:   copying via SQLite backup API (consistent, read-only on the source)…');
        await backupOps.backupDatabaseToPath(db, DB_PATH, tmpPath, { appVersion: 'mobile-publish' });

        const verify = verifyBackupFile(tmpPath);
        if (!verify.ok) fail(`Snapshot verification failed (${verify.reason}). Nothing was published.`);

        const checksum = sha256(tmpPath);
        const size = fs.statSync(tmpPath).size;
        console.log(`  Verified:   ${(size / 1048576).toFixed(2)} MB · sha256 ${checksum.slice(0, 16)}…`);

        const payload = {
            fileBase64: fs.readFileSync(tmpPath).toString('base64'),
            checksum,
            dataAsOfBs: asOf,
            source: os.hostname()
        };

        console.log('  Uploading…');
        const response = await fetch(`${SYNC_URL}/api/sync/ingest`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'x-sync-token': SYNC_TOKEN
            },
            body: JSON.stringify(payload)
        });
        let body = null;
        try { body = await response.json(); } catch (e) { /* non-JSON error page */ }

        if (!response.ok || !body || !body.success) {
            const reason = (body && body.error) || `HTTP ${response.status} ${response.statusText}`;
            fail(`The mirror rejected the snapshot: ${reason}\n     The mirror is still serving its previous snapshot.`);
        }

        console.log('  ✅ Published');
        console.log(`     Revision:    ${body.data.revision}`);
        console.log(`     Data as of:  ${body.data.data_as_of_bs || asOf || 'unknown'} BS`);
        console.log(`     Published at:${body.data.published_at}`);
        console.log('  ───────────────────────────────────────\n');
    } finally {
        try { db.close(); } catch (e) { /* ignore */ }
        if (tmpPath) { try { fs.unlinkSync(tmpPath); } catch (e) { /* ignore */ } }
        if (tmpPath && fs.existsSync(tmpPath + '.meta.json')) {
            try { fs.unlinkSync(tmpPath + '.meta.json'); } catch (e) { /* ignore */ }
        }
    }
}

main().catch((err) => fail(err.message));
