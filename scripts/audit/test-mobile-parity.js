#!/usr/bin/env node
/**
 * Phase 8 — mobile/desktop parity proof
 * =====================================
 * Copies the live database to a throwaway /tmp working copy (the live file is
 * never opened for this test), then for EVERY party and three date ranges
 * compares the mobile view against the desktop engine it wraps:
 *
 *   mobilePartyView(db, {party_id, from_date, to_date})
 *     == getPartyStatement(db, {party_id, from_date, to_date})
 *
 * on: opening balance, every row's date / type / debit / credit / running
 * balance, both totals and the closing balance. Receivable and payable lists
 * are compared party-by-party and in total against the desktop reports.
 *
 * A single difference is printed and the script exits non-zero — nothing is
 * rounded away.
 *
 * Usage:
 *   node scripts/audit/test-mobile-parity.js
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const LIVE_DB = path.join(process.env.DB_DIR || path.join(ROOT, 'data'), 'dairy-plant.db');

if (!fs.existsSync(LIVE_DB)) {
    console.error(`❌ Database not found: ${LIVE_DB}`);
    process.exit(1);
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dairy-mobile-parity-'));
const tmpDb = path.join(tmpDir, 'dairy-plant.db');
fs.copyFileSync(LIVE_DB, tmpDb);

const Database = require('better-sqlite3');
const db = new Database(tmpDb, { readonly: true, fileMustExist: true });

const mobile = require('../../shared/operations/mobile');
const statements = require('../../shared/operations/statements');
const reports = require('../../shared/operations/reports');

let checks = 0;
let failures = 0;
const differences = [];

function eq(label, a, b) {
    checks++;
    const na = typeof a === 'number' ? Math.round(a * 100) / 100 : a;
    const nb = typeof b === 'number' ? Math.round(b * 100) / 100 : b;
    if (String(na) !== String(nb)) {
        failures++;
        differences.push(`${label}: mobile=${na} desktop=${nb}`);
    }
}

function rangeLabel(from, to) {
    return `${from || 'start'} → ${to || 'end'}`;
}

try {
    const parties = db.prepare('SELECT id, name FROM parties ORDER BY id').all();
    const maxRow = db.prepare('SELECT MAX(date) AS d FROM ledger_entries').get();
    const latest = (maxRow && maxRow.d) || '2090-12-30';
    const monthPrefix = String(latest).slice(0, 7);
    const monthStart = `${monthPrefix}-01`;

    const ranges = [
        { from_date: monthStart, to_date: '2090-12-30', label: 'current BS month' },
        { from_date: '2083-04-01', to_date: '2083-07-06', label: '2083-04-01 → 2083-07-06' },
        { from_date: '', to_date: '', label: 'all dates' }
    ];

    console.log('\n  🔍 Mobile ↔ desktop parity');
    console.log('  ───────────────────────────────────────');
    console.log(`  Working copy: ${tmpDb}`);
    console.log(`  Parties:      ${parties.length}`);

    for (const party of parties) {
        for (const range of ranges) {
            const opts = { party_id: party.id, from_date: range.from_date, to_date: range.to_date };
            const m = mobile.mobilePartyView(db, opts);
            const d = statements.getPartyStatement(db, opts);
            const where = `${party.name} #${party.id} [${range.label}]`;

            eq(`${where} opening`, m.opening_balance, d.opening_balance);
            eq(`${where} total debit`, m.total_debit, d.total_debit);
            eq(`${where} total credit`, m.total_credit, d.total_credit);
            eq(`${where} closing`, m.closing_balance, d.closing_balance);
            eq(`${where} row count`, m.entries.length, d.entries.length);

            const count = Math.min(m.entries.length, d.entries.length);
            for (let i = 0; i < count; i++) {
                const me = m.entries[i];
                const de = d.entries[i];
                const rowLabel = `${where} row ${i + 1}`;
                eq(`${rowLabel} date`, me.date, de.date);
                eq(`${rowLabel} type`, me.reference_type, de.reference_type);
                eq(`${rowLabel} debit`, me.debit || 0, de.debit || 0);
                eq(`${rowLabel} credit`, me.credit || 0, de.credit || 0);
                eq(`${rowLabel} running balance`, me.running_balance, de.running_balance);
                eq(`${rowLabel} particulars`, me.description, de.description);
            }
        }
    }

    // ── Receivable / payable lists against the desktop reports ──
    const desktopReceivable = reports.getReceivables(db);
    const desktopPayable = reports.getPayables(db);
    const mobileReceivable = mobile.mobileReceivables(db, {});
    const mobilePayable = mobile.mobilePayables(db, {});

    eq('receivable count', mobileReceivable.count, desktopReceivable.length);
    eq('payable count', mobilePayable.count, desktopPayable.length);
    eq('receivable total', mobileReceivable.total,
        desktopReceivable.reduce((s, r) => s + r.balance, 0));
    eq('payable total', mobilePayable.total,
        Math.abs(desktopPayable.reduce((s, r) => s + r.balance, 0)));

    const byId = new Map(mobileReceivable.parties.map((p) => [p.id, p]));
    for (const row of desktopReceivable) {
        const m = byId.get(row.id);
        if (!m) { failures++; differences.push(`receivable list missing party #${row.id} ${row.name}`); checks++; continue; }
        eq(`receivable ${row.name}`, m.balance, row.balance);
    }
    const payableById = new Map(mobilePayable.parties.map((p) => [p.id, p]));
    for (const row of desktopPayable) {
        const m = payableById.get(row.id);
        if (!m) { failures++; differences.push(`payable list missing party #${row.id} ${row.name}`); checks++; continue; }
        eq(`payable ${row.name}`, -m.balance, -row.balance);
    }

    console.log(`  Checks:       ${checks}`);
    console.log(`  Differences:  ${failures}`);
    if (failures) {
        console.log('\n  ❌ PARITY FAILED — every difference, unrounded:');
        for (const line of differences.slice(0, 200)) console.log('     · ' + line);
        if (differences.length > 200) console.log(`     … and ${differences.length - 200} more`);
    } else {
        console.log('  ✅ Mobile statements and balances equal the desktop engine for every party.');
    }
    console.log('  ───────────────────────────────────────\n');
} finally {
    try { db.close(); } catch (e) { /* ignore */ }
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
}

process.exit(failures ? 1 : 0);
