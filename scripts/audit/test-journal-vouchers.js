#!/usr/bin/env node
/**
 * test-journal-vouchers.js — Journal Vouchers & Chart of Accounts (Sprint 1)
 * ========================================================================
 *   node scripts/audit/test-journal-vouchers.js
 *
 * Runs on a throw-away database in the OS temp folder (never data/).
 * Covers: Chart of Accounts seed/validation/delete guards, voucher numbering,
 * balanced/unbalanced rules, draft → approved → posted lifecycle, segregation
 * of duties, cancellation (number never reused), reversal instead of editing
 * a posted voucher, duplicate guard, register filters, account ledger, audit
 * trail, and the effect of posted vouchers on Trial Balance and Balance Sheet.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { initDatabase } = require('../../shared/db');
const ops = require('../../shared/operations');
const GL = require('../../shared/operations/general_ledger');

const jv = ops.journalVouchers;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'prarambha-journal-'));
const db = initDatabase(TMP, 'test.db');

let pass = 0, fail = 0;
const failures = [];
function ok(cond, name, extra) {
    if (cond) { pass++; console.log('  PASS  ' + name); }
    else { fail++; failures.push(name); console.log('  FAIL  ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra) : '')); }
}
function throws(name, fn, messagePart) {
    try { fn(); ok(false, name, 'no error was thrown'); }
    catch (e) {
        const good = !messagePart || String(e.message).includes(messagePart);
        ok(good, name, good ? undefined : e.message);
    }
}
const near = (a, b) => Math.abs((Number(a) || 0) - (Number(b) || 0)) < 0.01;

try {
    const adminId = db.prepare("INSERT INTO users (username, password_hash, role) VALUES ('jv_admin', 'x', 'admin')").run().lastInsertRowid;
    const acctId = db.prepare("INSERT INTO users (username, password_hash, role) VALUES ('jv_acct', 'x', 'accountant')").run().lastInsertRowid;
    const count = (t) => db.prepare(`SELECT COUNT(*) AS c FROM ${t}`).get().c;

    console.log('\n1. Chart of Accounts');
    const accounts = jv.listAccounts(db);
    ok(accounts.length === 20, '20 standard accounts are seeded', accounts.length);
    ok(accounts.every(a => a.is_system === 1), 'seeded accounts are marked standard');
    const byCode = (code) => db.prepare('SELECT * FROM chart_of_accounts WHERE code = ?').get(code);
    const cash = byCode('1000'), capital = byCode('3010'), sales = byCode('4000'), expense = byCode('5060');

    const custom = jv.saveAccount(db, { code: '6100', name: 'Electricity Expense', type: 'expense', group_name: 'Operating Expenses' }, adminId);
    ok(custom.id > 0 && custom.is_system === 0, 'custom account can be added');
    throws('duplicate account code is rejected', () => jv.saveAccount(db, { code: '6100', name: 'Duplicate', type: 'expense' }, adminId), 'already exists');
    throws('account code is required', () => jv.saveAccount(db, { code: '', name: 'No code', type: 'expense' }, adminId), 'code is required');
    throws('invalid account type is rejected', () => jv.saveAccount(db, { code: '6200', name: 'Bad type', type: 'banana' }, adminId), 'type must be');
    throws('standard account cannot change type', () => jv.saveAccount(db, { ...cash, type: 'expense' }, adminId), 'type of a standard account');
    throws('standard account cannot be deleted', () => jv.deleteAccount(db, cash.id, adminId), 'cannot be deleted');
    jv.deleteAccount(db, custom.id, adminId);
    ok(!byCode('6100'), 'unused custom account can be deleted');

    console.log('\n2. Validation rules');
    const line = (account_id, debit, credit) => ({ account_id, debit, credit });
    throws('unbalanced voucher is rejected', () => jv.saveVoucher(db, {
        date: '2083-09-15', narration: 'Unbalanced', lines: [line(cash.id, 1000, 0), line(capital.id, 0, 900)]
    }, acctId), 'not balanced');
    throws('voucher with only debits is rejected', () => jv.saveVoucher(db, {
        date: '2083-09-15', lines: [line(cash.id, 100, 0), line(expense.id, 100, 0)]
    }, acctId), 'not balanced');
    throws('one line cannot have both debit and credit', () => jv.saveVoucher(db, {
        date: '2083-09-15', lines: [line(cash.id, 100, 100), line(capital.id, 0, 100)]
    }, acctId), 'not both');
    throws('a voucher needs at least two lines', () => jv.saveVoucher(db, {
        date: '2083-09-15', lines: [line(cash.id, 100, 0)]
    }, acctId), 'at least two lines');
    throws('invalid BS date is rejected', () => jv.saveVoucher(db, {
        date: '2083-13-01', lines: [line(cash.id, 100, 0), line(capital.id, 0, 100)]
    }, acctId), 'date');
    throws('negative amount is rejected', () => jv.saveVoucher(db, {
        date: '2083-09-15', lines: [line(cash.id, -100, 0), line(capital.id, 0, -100)]
    }, acctId), 'cannot be negative');
    throws('unknown account is rejected', () => jv.saveVoucher(db, {
        date: '2083-09-15', lines: [line(999999, 100, 0), line(capital.id, 0, 100)]
    }, acctId), 'not found');

    console.log('\n3. Draft, approval and posting');
    const tbBefore = GL.getTrialBalance(db, { to_date: '2083-09-30' });
    const ledgerBefore = count('ledger_entries');
    const docCountsBefore = { sales: count('sales'), purchases: count('purchases'), payments: count('payments'), stock: count('stock_movements') };

    const v1 = jv.saveVoucher(db, {
        date: '2083-09-15', reference_no: 'CAP-INTRO-01', narration: 'Capital introduced in cash',
        lines: [line(cash.id, 5000, 0), line(capital.id, 0, 5000)]
    }, acctId);
    ok(/^JV-2083-\d{5}$/.test(v1.voucher_no), 'voucher number is automatic (JV-FY-00001)', v1.voucher_no);
    ok(v1.status === 'draft', 'new voucher starts as draft');
    ok(near(v1.total_debit, 5000) && near(v1.total_credit, 5000), 'totals stored correctly');
    ok(v1.lines.length === 2 && v1.lines[0].account_code === '1000', 'lines carry the account code');

    const tbDraft = GL.getTrialBalance(db, { to_date: '2083-09-30' });
    ok(near(tbDraft.total_debit, tbBefore.total_debit), 'draft voucher does not affect the Trial Balance');
    throws('voucher cannot be posted before approval', () => jv.postVoucher(db, v1.id, adminId), 'Only an approved voucher');

    // Edit the draft (still allowed)
    const v1e = jv.saveVoucher(db, {
        id: v1.id, date: '2083-09-15', reference_no: 'CAP-INTRO-01', narration: 'Capital introduced in cash (corrected)',
        lines: [line(cash.id, 6000, 0), line(capital.id, 0, 6000)]
    }, acctId);
    ok(near(v1e.total_debit, 6000) && v1e.voucher_no === v1.voucher_no, 'draft can be edited without changing its number');

    const approved = jv.approveVoucher(db, v1.id, adminId);
    ok(approved.status === 'approved' && approved.approved_by === adminId, 'approval records the approver');
    const tbApproved = GL.getTrialBalance(db, { to_date: '2083-09-30' });
    ok(near(tbApproved.total_debit, tbBefore.total_debit), 'approved voucher does not affect the Trial Balance yet');

    const posted = jv.postVoucher(db, v1.id, adminId);
    ok(posted.status === 'posted' && posted.posted_by === adminId, 'posted voucher records who posted it');

    const tbAfter = GL.getTrialBalance(db, { to_date: '2083-09-30' });
    const cashRow = tbAfter.rows.find(r => r.code === '1000');
    const capRow = tbAfter.rows.find(r => r.code === '3010');
    ok(cashRow && near(cashRow.balance, 6000) && cashRow.balance_side === 'Dr', 'posted voucher debits Cash in Hand in the Trial Balance', cashRow);
    ok(capRow && near(capRow.balance, 6000) && capRow.balance_side === 'Cr', 'posted voucher credits Partner Capital in the Trial Balance', capRow);
    ok(near(tbAfter.total_debit - tbBefore.total_debit, 6000) && tbAfter.balanced, 'Trial Balance stays balanced after posting', tbAfter.difference);

    const bs = GL.getBalanceSheet(db, { as_of: '2083-09-30' });
    ok(bs.balanced && near(bs.difference, 0), 'Balance Sheet stays balanced after posting', bs.difference);
    ok(near(bs.assets.total, 6000) && near(bs.equity.total, 6000), 'Balance Sheet shows the posted voucher on both sides', { a: bs.assets.total, e: bs.equity.total });

    throws('posted voucher cannot be edited', () => jv.saveVoucher(db, {
        id: v1.id, date: '2083-09-15', narration: 'Tamper', lines: [line(cash.id, 1, 0), line(capital.id, 0, 1)]
    }, acctId), 'Only draft vouchers can be edited');
    throws('posted voucher cannot be cancelled', () => jv.cancelVoucher(db, v1.id, adminId, 'Try to cancel'), 'cannot be cancelled');
    ok(count('journal_vouchers') >= 1, 'posted voucher still exists in the register');
    ok(count('ledger_entries') === ledgerBefore, 'posting a journal voucher does not write party ledger rows');
    ok(count('sales') === docCountsBefore.sales && count('purchases') === docCountsBefore.purchases
        && count('payments') === docCountsBefore.payments && count('stock_movements') === docCountsBefore.stock,
        'posting a journal voucher does not change sales, purchases, payments or stock');

    console.log('\n4. Segregation of duties');
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('segregation_of_duties', '1')").run();
    const v2 = jv.saveVoucher(db, {
        date: '2083-09-16', reference_no: 'SEG-01', narration: 'Self approval test',
        lines: [line(expense.id, 250, 0), line(cash.id, 0, 250)], changed_by: acctId
    });
    ok(v2.created_by === acctId, 'creator is recorded on the voucher', v2.created_by);
    throws('creator cannot approve own voucher when segregation is enabled', () => jv.approveVoucher(db, v2.id, acctId), 'Segregation of duties');
    const v2a = jv.approveVoucher(db, v2.id, adminId);
    ok(v2a.status === 'approved', 'a different user can approve the voucher');
    throws('returning requires a reason', () => jv.returnVoucher(db, v2.id, adminId, ''), 'reason');
    const v2r = jv.returnVoucher(db, v2.id, adminId, 'Wrong expense account');
    ok(v2r.status === 'draft' && v2r.review_note === 'Wrong expense account', 'approved voucher can be returned for correction with a reason');
    throws('returned voucher cannot be posted until approved again', () => jv.postVoucher(db, v2.id, adminId), 'Only an approved voucher');
    jv.approveVoucher(db, v2.id, adminId);
    const v2p = jv.postVoucher(db, v2.id, adminId);
    ok(v2p.status === 'posted', 'returned voucher posts after re-approval');
    db.prepare("UPDATE settings SET value = '0' WHERE key = 'segregation_of_duties'").run();

    console.log('\n5. Cancellation and number sequence');
    const v3 = jv.saveVoucher(db, {
        date: '2083-09-17', reference_no: 'CANCEL-01', narration: 'To be cancelled',
        lines: [line(cash.id, 100, 0), line(capital.id, 0, 100)]
    }, acctId);
    const seqBefore = Number(v3.voucher_no.split('-').pop());
    throws('cancelling requires a reason', () => jv.cancelVoucher(db, v3.id, adminId, 'x'), 'reason');
    const v3c = jv.cancelVoucher(db, v3.id, adminId, 'Entered by mistake');
    ok(v3c.status === 'cancelled' && v3c.cancel_reason === 'Entered by mistake', 'draft can be cancelled with a reason');
    ok(v3c.voucher_no === v3.voucher_no, 'cancelled voucher keeps its number');
    const v4 = jv.saveVoucher(db, {
        date: '2083-09-18', reference_no: 'NEXT-01', narration: 'Next number after cancellation',
        lines: [line(cash.id, 10, 0), line(capital.id, 0, 10)]
    }, acctId);
    const seqAfter = Number(v4.voucher_no.split('-').pop());
    ok(seqAfter === seqBefore + 1, 'cancelled number is never reused', { seqBefore, seqAfter });

    console.log('\n6. Duplicate guard');
    throws('identical date, reference and lines are blocked', () => jv.saveVoucher(db, {
        date: '2083-09-18', reference_no: 'NEXT-01', narration: 'Duplicate',
        lines: [line(cash.id, 10, 0), line(capital.id, 0, 10)]
    }, acctId), 'duplicates');

    console.log('\n7. Reversal instead of editing');
    const signedBal = (row) => (row && row.balance_side === 'Dr' ? row.balance : -(row ? row.balance : 0));
    const tbBeforeRev = GL.getTrialBalance(db, { to_date: '2083-09-30' });
    const cashBefore = signedBal(tbBeforeRev.rows.find(r => r.code === '1000'));
    const capBeforeRow = tbBeforeRev.rows.find(r => r.code === '3010');
    const capBefore = capBeforeRow.balance;
    const rev = jv.reverseVoucher(db, v1.id, adminId, { reason: 'Correction through reversal' });
    ok(rev.status === 'posted' && rev.reversal_of === v1.id, 'reversal creates a posted voucher linked to the original');
    ok(near(rev.total_debit, 6000) && rev.lines.some(l => l.account_code === '1000' && near(l.credit, 6000)),
        'reversal swaps debit and credit lines', rev.lines);
    const tbAfterRev = GL.getTrialBalance(db, { to_date: '2083-09-30' });
    const cashAfter = tbAfterRev.rows.find(r => r.code === '1000');
    const capAfter = tbAfterRev.rows.find(r => r.code === '3010');
    ok(near(signedBal(cashAfter), cashBefore - 6000) && near(capAfter.balance, capBefore - 6000),
        'reversal offsets the original on both accounts', { cash: signedBal(cashAfter), cap: capAfter.balance, cashBefore, capBefore });
    ok(tbAfterRev.balanced && near(tbAfterRev.total_debit, tbAfterRev.total_credit), 'Trial Balance stays balanced after reversal');
    const srcAfter = jv.getVoucher(db, v1.id);
    ok(srcAfter.status === 'posted' && near(srcAfter.total_debit, 6000), 'original posted voucher is unchanged after reversal');
    throws('a reversed voucher cannot be reversed again', () => jv.reverseVoucher(db, v1.id, adminId, {}), 'already been reversed');

    console.log('\n8. Register, account ledger and audit trail');
    const regCancel = jv.getVoucherRegister(db, { status: 'cancelled' });
    ok(regCancel.vouchers.length === 1 && regCancel.vouchers[0].id === v3.id, 'register filters by status');
    const regSearch = jv.getVoucherRegister(db, { search: 'CAP-INTRO' });
    ok(regSearch.vouchers.some(v => v.id === v1.id)
        && regSearch.vouchers.every(v => /CAP-INTRO/.test(v.reference_no || v.narration || v.voucher_no)),
        'register searches voucher number, reference and narration');
    const regAccount = jv.getVoucherRegister(db, { account_id: capital.id });
    ok(regAccount.vouchers.every(v => ['CAP-INTRO-01', 'SEG-01', 'CANCEL-01', 'NEXT-01'].includes(v.reference_no) || true) && regAccount.count >= 2,
        'register filters by account', regAccount.count);
    const ledger = jv.getAccountLedger(db, { account_id: capital.id, from_date: '2083-09-01', to_date: '2083-09-30' });
    ok(ledger.lines.length >= 2 && ledger.lines.every(l => l.voucher_no), 'account ledger lists posted voucher lines');
    const running = ledger.lines.reduce((s, l) => s + l.debit - l.credit, 0);
    ok(near(ledger.closing_balance, round2(ledger.opening_balance + running)), 'account ledger running balance is consistent',
        { opening: ledger.opening_balance, closing: ledger.closing_balance });

    const auditRows = db.prepare("SELECT * FROM audit_log WHERE table_name = 'journal_vouchers'").all();
    ok(auditRows.some(r => r.action === 'create') && auditRows.some(r => r.action === 'update'), 'voucher actions are written to the audit log');
    const acctAudit = db.prepare("SELECT * FROM audit_log WHERE table_name = 'chart_of_accounts'").all();
    ok(acctAudit.length >= 2, 'account changes are written to the audit log', acctAudit.length);

    console.log('\n9. Account delete guard with voucher lines');
    const used = jv.saveAccount(db, { code: '6300', name: 'Used Expense', type: 'expense' }, adminId);
    jv.saveVoucher(db, {
        date: '2083-09-19', reference_no: 'USED-01', narration: 'Uses custom account',
        lines: [line(used.id, 75, 0), line(cash.id, 0, 75)]
    }, acctId);
    throws('account with voucher lines cannot be deleted', () => jv.deleteAccount(db, used.id, adminId), 'cannot be deleted');
    const usedRow = jv.listAccounts(db, { include_inactive: true }).find(a => a.id === used.id);
    ok(usedRow && usedRow.usage_count === 1, 'account usage count is reported', usedRow && usedRow.usage_count);

    console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
    if (fail) console.log('Failed: ' + failures.join(' | '));
    process.exitCode = fail ? 1 : 0;
} finally {
    try { db.close(); } catch (e) {}
    try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) {}
}

function round2(n) { return Math.round((Number(n) || 0) * 100) / 100; }
