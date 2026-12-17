#!/usr/bin/env node
/**
 * test-bank-sheets-import.js — the three bank statement sheets (BANK GBIME,
 * BANK PRARAMBHA, BANK SUSHIL) import into bank_transactions with the right
 * account, and a re-import adds nothing.
 *
 * Runs against a THROWAWAY COPY of the live database (online backup API; the
 * live file is only read). The real workbook is read, never written.
 *
 *   node scripts/audit/test-bank-sheets-import.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const XLSX = require('xlsx');

const ROOT = path.join(__dirname, '..', '..');
const Database = require(path.join(ROOT, 'node_modules', 'better-sqlite3'));
const { runExcelImport, toBSDate, BANK_ACCOUNT_SHEETS } = require(path.join(ROOT, 'shared', 'excel-import'));
const { validateBSDate } = require(path.join(ROOT, 'shared', 'bs-calendar'));

const WORKBOOK = process.env.WORKBOOK_PATH || path.join(ROOT, 'Dairy_Accounts_Professional 76.xlsx');
const LIVE_DB = path.join(os.homedir(), 'Library', 'Application Support', 'prarambha-account-stock', 'data', 'dairy-plant.db');
const SOURCE = process.env.DB_PATH || (fs.existsSync(LIVE_DB) ? LIVE_DB : path.join(ROOT, 'data', 'dairy-plant.db'));

let pass = 0, fail = 0;
const failures = [];
function ok(cond, name, extra) {
    if (cond) { pass++; return; }
    fail++;
    failures.push(name + (extra ? ` — ${extra}` : ''));
}

function num(v) {
    const n = typeof v === 'number' ? v : parseFloat(String(v || '').replace(/[,\s]/g, ''));
    return isFinite(n) ? n : 0;
}
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
function normDate(v) {
    if (v == null || v === '') return '';
    if (typeof v === 'number' && v >= 58000) {
        try { return String(toBSDate(v)).replace(/\//g, '-'); } catch (e) { return ''; }
    }
    const s = String(v).trim().replace(/\//g, '-');
    if (/^\d{4}-\d{1,2}-\d{1,2}$/.test(s)) {
        const [y, m, d] = s.split('-');
        return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
    return '';
}

function workbookRows(wb, sheet) {
    const g = XLSX.utils.sheet_to_json(wb.Sheets[sheet], { header: 1, defval: '', raw: true });
    const rows = [];
    let debris = 0;
    for (let i = 3; i < g.length; i++) {
        const r = g[i] || [];
        const date = normDate(r[0]);
        const debit = round2(num(r[6]));
        const credit = round2(num(r[7]));
        const cp = String(r[3] || '').trim();
        const desc = String(r[4] || '').trim();
        const ref = String(r[2] || '').trim();
        if (!date && !cp && !desc && !ref && !debit && !credit) continue;
        if (!date || !(debit > 0 || credit > 0) || !validateBSDate(date).valid) { debris++; continue; }
        rows.push({ date, dir: credit > 0 ? 'C' : 'D', amount: round2(debit > 0 ? debit : credit), ref, cp, desc, debit, credit });
    }
    return { rows, debris };
}

async function main() {
    ok(fs.existsSync(WORKBOOK), 'workbook exists', WORKBOOK);
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dpa-bankimport-'));
    const dbPath = path.join(tmpDir, 'dairy-plant.db');
    const src = new Database(SOURCE, { readonly: true });
    await src.backup(dbPath);
    src.close();
    const db = new Database(dbPath);

    const wb = XLSX.readFile(WORKBOOK);
    const q = () => db.prepare('SELECT COUNT(*) n FROM bank_transactions').get().n;
    const beforeTotal = q();
    const beforeByAccount = db.prepare(`
        SELECT a.bank_name AS name, COUNT(*) AS n, ROUND(SUM(t.debit),2) AS d, ROUND(SUM(t.credit),2) AS c
          FROM bank_transactions t JOIN bank_accounts a ON a.id = t.account_id
         GROUP BY a.bank_name`).all();
    const beforeMap = new Map(beforeByAccount.map(r => [r.name, r]));

    // 1. Every valid workbook row is already present under the right account
    //    (same account + date + direction + amount; multiplicity-aware).
    for (const def of BANK_ACCOUNT_SHEETS) {
        const { rows, debris } = workbookRows(wb, def.sheet);
        const dbRows = db.prepare(`
            SELECT t.date, t.debit, t.credit FROM bank_transactions t
              JOIN bank_accounts a ON a.id = t.account_id WHERE a.bank_name = ?
        `).all(def.account);
        const pool = new Map();
        for (const r of dbRows) {
            const k = `${r.date}|${(r.credit > 0 ? 'C' : 'D')}|${round2(r.credit > 0 ? r.credit : r.debit).toFixed(2)}`;
            pool.set(k, (pool.get(k) || 0) + 1);
        }
        let matched = 0;
        for (const r of rows) {
            const k = `${r.date}|${r.dir}|${r.amount.toFixed(2)}`;
            if ((pool.get(k) || 0) > 0) { pool.set(k, pool.get(k) - 1); matched++; }
        }
        ok(rows.length > 0, `${def.sheet} has valid rows`, `${rows.length}`);
        ok(matched === rows.length,
            `${def.sheet}: all ${rows.length} rows are in bank_transactions under ${def.account}`,
            `${matched}/${rows.length} matched (${debris} non-transaction rows skipped)`);
    }

    // 2. Re-import (upsert) adds no duplicate bank row and leaves the counts alone.
    const res = runExcelImport(db, WORKBOOK, { mode: 'upsert', log: () => {} });
    ok(res.bank && Array.isArray(res.bank.sheets) && res.bank.sheets.length === 3,
        'import reads all three bank sheets',
        res.bank ? JSON.stringify(res.bank.sheets) : 'no bank report');
    ok(res.bank && res.bank.inserted === 0,
        're-import inserts no duplicate bank transaction', res.bank && `inserted ${res.bank.inserted}`);
    ok(q() === beforeTotal,
        'bank_transactions count is unchanged after re-import', `${beforeTotal} -> ${q()}`);
    for (const r of beforeByAccount) {
        const after = db.prepare(`
            SELECT COUNT(*) AS n, ROUND(SUM(t.debit),2) AS d, ROUND(SUM(t.credit),2) AS c
              FROM bank_transactions t JOIN bank_accounts a ON a.id = t.account_id
             WHERE a.bank_name = ?`).get(r.name);
        ok(after.n === r.n && after.d === r.d && after.c === r.c,
            `${r.name}: rows and totals unchanged`, `${JSON.stringify(r)} -> ${JSON.stringify(after)}`);
    }

    db.close();
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) { /* temp */ }
}

main().then(() => {
    console.log(`\n${pass} passed, ${fail} failed`);
    if (fail) {
        console.log('\nFailures:');
        failures.forEach(f => console.log('  ✗ ' + f));
        process.exit(1);
    }
    console.log('All three-sheet bank import checks passed.');
}).catch(err => {
    console.error('test-bank-sheets-import crashed:', err && err.stack || err);
    process.exit(1);
});
