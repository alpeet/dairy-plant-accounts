/**
 * Security regression tests (web server + shared operations).
 *
 * Runs against a FRESH temporary database. Never touches data/dairy-plant.db
 * or the live desktop database.
 *
 * Usage: node scripts/audit/test-security.js
 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');

const ROOT = path.resolve(__dirname, '..', '..');
const ADMIN_PASSWORD = 'SecurityTest-Admin-2026!';
const TEMP_PASSWORD = 'SecurityTest-User-2026!';
let passed = 0;
let failed = 0;

function check(ok, name, detail) {
  if (ok) { passed++; console.log('  ✓ ' + name); }
  else { failed++; console.log('  ✗ ' + name + (detail ? ' — ' + JSON.stringify(detail).slice(0, 300) : '')); }
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

(async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prarambha-security-'));
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      DB_DIR: tmpDir,
      PORT: String(port),
      HOST: '127.0.0.1',
      AUTH_USERNAME: 'admin',
      AUTH_PASSWORD: ADMIN_PASSWORD,
      AUTO_BACKUP_INTERVAL: '0',
      DISABLE_REGISTRATION: '',
      NODE_ENV: 'test'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let logs = '';
  child.stdout.on('data', d => { logs += d.toString(); });
  child.stderr.on('data', d => { logs += d.toString(); });

  const req = async (method, url, body, token, extra = {}) => {
    const headers = { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(extra.headers || {}) };
    if (token) headers.Authorization = 'Bearer ' + token;
    const res = await fetch(base + url, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      redirect: extra.redirect
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch (e) { /* non-JSON */ }
    return { status: res.status, json, text, headers: res.headers, url: res.url };
  };
  const post = (url, body, token, extra) => req('POST', url, body || {}, token, extra);
  const login = async (username, password) => {
    const r = await post('/api/auth/login', { username, password });
    return { token: r.json && r.json.data && r.json.data.token, status: r.status, json: r.json };
  };

  try {
    // Wait for server
    let up = false;
    for (let i = 0; i < 100; i++) {
      try { const r = await req('GET', '/api/health'); if (r.status === 200) { up = true; break; } } catch (e) {}
      await sleep(150);
    }
    if (!up) throw new Error('Server did not start: ' + logs.slice(-1200));

    console.log('\n1 · Authentication and role authorization');
    let r = await post('/api/dashboard', {});
    check(r.status === 401, 'unauthenticated business API is rejected (401)', r.status);

    const adminLogin = await login('admin', ADMIN_PASSWORD);
    const adminToken = adminLogin.token;
    check(!!adminToken, 'admin can log in', adminLogin.json);
    // Web login returns a bearer token and also sets an HttpOnly cookie; mobile clients do not receive the token.

    const mk = async (username, role) => {
      const c = await post('/api/auth/users/create', { username, password: TEMP_PASSWORD, role }, adminToken);
      check(c.json && c.json.success, `admin creates ${role} user`, c.json);
      const l = await login(username, TEMP_PASSWORD);
      return { token: l.token, id: l.json && l.json.data ? null : null };
    };
    const operator = await mk('sec_operator', 'operator');
    const viewer = await mk('sec_viewer', 'viewer');
    const accountant = await mk('sec_accountant', 'accountant');

    r = await post('/api/auth/users/list', {}, adminToken);
    const users = (r.json && r.json.data) || [];
    operator.id = (users.find(u => u.username === 'sec_operator') || {}).id;
    viewer.id = (users.find(u => u.username === 'sec_viewer') || {}).id;
    accountant.id = (users.find(u => u.username === 'sec_accountant') || {}).id;

    r = await post('/api/parties/list', {}, viewer.token);
    check(r.json && r.json.success, 'viewer can read lists', r.status);
    r = await post('/api/parties/save', { name: 'Viewer Should Not Write', type: 'customer' }, viewer.token);
    check(r.status === 403, 'viewer cannot create parties (403)', r.status);
    r = await post('/api/sales/save', { party_id: 1, date: '2083-09-28', items: [], subtotal: 0, grand_total: 0 }, viewer.token);
    check(r.status === 403, 'viewer cannot save sales (403)', r.status);
    r = await post('/api/settings/get', {}, operator.token);
    check(r.status === 403, 'operator cannot read settings (admin only)', r.status);
    r = await post('/api/auth/users/create', { username: 'x123', password: 'LongEnough-123', role: 'admin' }, operator.token);
    check(r.status === 403, 'operator cannot create users', r.status);
    r = await post('/api/data-csv/import', { table: 'parties', csv: 'ID,Name\n' }, operator.token);
    check(r.status === 403, 'operator cannot run raw CSV import (admin only)', r.status);
    r = await post('/api/audit/logs', {}, operator.token);
    check(r.status === 403, 'operator cannot read audit logs', r.status);
    r = await post('/api/audit/logs', {}, accountant.token);
    check(r.json && r.json.success, 'accountant can read audit logs', r.status);
    r = await post('/api/partners/capital-list', {}, viewer.token);
    check(r.status === 403, 'viewer cannot read partner capital', r.status);
    r = await post('/api/partners/capital-list', {}, accountant.token);
    check(r.json && r.json.success, 'accountant can read partner capital', r.status);

    console.log('\n2 · Registration and password reset');
    r = await post('/api/auth/register', { username: 'intruder', password: 'Intruder-12345', role: 'admin' });
    check(r.status === 403, 'public registration is closed once any user exists', r.status);
    r = await post('/api/auth/reset-password', { username: 'admin', newPassword: 'Hijacked-12345' });
    check(r.status === 403, 'public password reset is closed (admin only)', r.status);
    r = await login('admin', 'Hijacked-12345');
    check(!(r.json && r.json.success), 'attacker password does not log in', r.json);

    console.log('\n3 · Login rate limiting');
    const mkRate = await post('/api/auth/users/create', { username: 'sec_ratelimit', password: TEMP_PASSWORD, role: 'operator' }, adminToken);
    check(mkRate.json && mkRate.json.success, 'rate-limit test user created', mkRate.json);
    let last = null;
    for (let i = 0; i < 5; i++) last = await post('/api/auth/login', { username: 'sec_ratelimit', password: 'wrong-password' });
    const locked = await post('/api/auth/login', { username: 'sec_ratelimit', password: TEMP_PASSWORD });
    check(locked.status === 429, 'sixth login attempt is throttled (429)', locked.status);
    void last;

    console.log('\n4 · Secrets are masked from the UI');
    r = await post('/api/settings/save', { smtp_pass: 'SecretSmtp-123', wa_access_token: 'SecretWa-123' }, adminToken);
    check(r.json && r.json.success, 'admin can save test credentials', r.json);
    r = await post('/api/settings/get', {}, adminToken);
    const s = (r.json && r.json.data) || {};
    check(s.smtp_pass === '__SAVED__', 'SMTP password is masked in settings response', s.smtp_pass);
    check(s.wa_access_token === '__SAVED__', 'WhatsApp token is masked in settings response', s.wa_access_token);
    check(!JSON.stringify(s).includes('SecretSmtp-123') && !JSON.stringify(s).includes('SecretWa-123'), 'no test credential appears in UI settings JSON', null);

    console.log('\n5 · Financial values are calculated server-side');
    r = await post('/api/parties/save', { name: 'Security Test Customer', type: 'customer' }, operator.token);
    check(r.json && r.json.success, 'operator can create a test customer', r.json);
    const partyId = r.json && r.json.data && r.json.data.id;
    const goodSale = {
      invoice_no: 'SEC-INV-1', date: '2083-09-28', party_id: partyId,
      items: [{ product_id: null, product_name: 'Manual item', name: 'Manual item', quantity: 2, unit: 'kg', rate: 100, amount: 200 }],
      subtotal: 200, discount: 0, discount_percent: 0, tax: 0, grand_total: 200,
      paid_amount: 0, payment_mode: 'credit', notes: 'security test'
    };
    r = await post('/api/sales/save', { ...goodSale, invoice_no: 'SEC-INV-TAMPER', grand_total: 1 }, operator.token);
    check(r.json && !r.json.success && /does not match/i.test(r.json.error || ''), 'tampered grand_total is rejected', r.json);
    r = await post('/api/sales/save', {
      ...goodSale, invoice_no: 'SEC-INV-NEG',
      items: [{ product_id: null, product_name: 'Negative', name: 'Negative', quantity: -2, unit: 'kg', rate: 100, amount: -200 }],
      subtotal: -200, grand_total: -200
    }, operator.token);
    check(r.json && !r.json.success, 'negative manual-item quantity is rejected', r.json);
    r = await post('/api/sales/save', { ...goodSale, invoice_no: 'SEC-INV-PAID', paid_amount: 999 }, operator.token);
    check(r.json && !r.json.success, 'paid_amount above total is rejected', r.json);
    r = await post('/api/sales/save', goodSale, operator.token);
    check(r.json && r.json.success, 'valid sale is accepted', r.json);
    const saleId = r.json && r.json.data && r.json.data.id;

    r = await post('/api/payments/save', { party_id: partyId, date: '2083-09-28', type: 'receipt', amount: -500, mode: 'cash' }, operator.token);
    check(r.json && !r.json.success, 'negative payment amount is rejected', r.json);

    r = await post('/api/milk/save', {
      collection_no: 'SEC-MC-1', date: '2083-09-28', party_id: partyId, milk_type: 'cow',
      quantity_liters: 10, fat_percent: 4, snf_percent: 8, rate: 50, amount: 1,
      rate_override_reason: 'security regression test', shift: 'morning', status: 'pending'
    }, operator.token);
    check(r.json && !r.json.success && /does not match/i.test(r.json.error || ''), 'tampered milk amount is rejected', r.json);

    r = await post('/api/audit/logs', { table_name: 'sales', action: 'create' }, adminToken);
    const audit = (r.json && r.json.data) || [];
    const saleAudit = audit.find(a => Number(a.record_id) === Number(saleId));
    check(!!saleAudit && Number(saleAudit.changed_by) === Number(operator.id), 'sale audit entry records the acting user', saleAudit && { changed_by: saleAudit.changed_by, expected: operator.id });

    console.log('\n6 · Bank duplicate and reconciled-row protection');
    r = await post('/api/bank/accounts', {}, operator.token);
    let accounts = (r.json && (r.json.data || r.json)) || [];
    if (!Array.isArray(accounts)) accounts = accounts.accounts || [];
    let accountId = accounts.length ? accounts[0].id : null;
    if (!accountId) {
      r = await post('/api/bank/account/save', { bank_name: 'Security Test Bank', account_number: '0000', account_type: 'Current' }, operator.token);
      accountId = r.json && r.json.data && r.json.data.id;
    }
    check(!!accountId, 'a bank account exists for bank tests', accountId);
    const bankRow = { account_id: accountId, date: '2083-09-28', reference_no: 'SEC-BANK-1', counterparty_name: 'Test', description: 'Security test bank row', credit: 100 };
    r = await post('/api/bank/save', bankRow, operator.token);
    check(r.json && r.json.success, 'bank row is saved', r.json);
    const bankId = r.json && r.json.data && r.json.data.id;
    r = await post('/api/bank/save', bankRow, operator.token);
    check(r.json && !r.json.success && /duplicate/i.test(r.json.error || ''), 'duplicate bank reference is rejected', r.json);
    r = await post('/api/bank/reconcile', { ids: [bankId], status: 'reconciled', recon_date: '2083-09-28' }, operator.token);
    check(r.json && r.json.success, 'bank row can be marked reconciled', r.json);
    r = await post('/api/bank/save', { ...bankRow, id: bankId, description: 'Edited after reconcile' }, operator.token);
    check(r.json && !r.json.success && /reconciled/i.test(r.json.error || ''), 'reconciled bank row cannot be edited', r.json);
    r = await post('/api/bank/delete', { id: bankId }, operator.token);
    check(r.json && !r.json.success && /reconciled/i.test(r.json.error || ''), 'reconciled bank row cannot be deleted', r.json);
    r = await post('/api/bank/post', { id: bankId }, operator.token);
    check(r.json && r.json.success && r.json.posted === false, 'bank row is never posted to party ledger', r.json);

    console.log('\n7 · CSV formula injection and raw import');
    r = await post('/api/parties/save', { name: '=HYPERLINK("http://evil.example","click")', type: 'customer' }, operator.token);
    check(r.json && r.json.success, 'party with formula-like name is stored as text', r.json);
    r = await post('/api/data-csv/export', { table: 'parties' }, operator.token);
    const csv = (r.json && r.json.data) || '';
    check(csv.includes("'=HYPERLINK") || csv.includes("\"'=HYPERLINK"), 'CSV export neutralises formula-like text', csv.slice(-200));

    console.log('\n8 · SQL injection and public files');
    r = await post('/api/parties/list', { search: "' OR 1=1 --" }, operator.token);
    check(r.json && r.json.success && Array.isArray(r.json.data), 'SQL injection-like search is handled safely', r.json && r.json.error);
    for (const p of ['/.env', '/server.js', '/data/dairy-plant.db', '/.git/config']) {
      const f = await req('GET', p, undefined, undefined, { redirect: 'manual' });
      check(f.status !== 200, 'sensitive file is not served: ' + p, f.status);
    }
    r = await req('GET', '/api/health');
    check((r.headers.get('content-security-policy') || '').includes("default-src 'self'"), 'CSP header is present', r.headers.get('content-security-policy'));
    check(r.headers.get('x-content-type-options') === 'nosniff', 'nosniff header is present', r.headers.get('x-content-type-options'));

    console.log('\n=== ' + passed + ' passed, ' + failed + ' failed ===');
  } catch (err) {
    failed++;
    console.error('Security test crashed:', err.message);
    console.error(logs.slice(-2000));
  } finally {
    try { child.kill('SIGTERM'); } catch (e) {}
    await sleep(300);
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) {}
  }
  process.exit(failed ? 1 : 0);
})();
