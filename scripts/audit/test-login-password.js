/**
 * Login password regression checks.
 *
 * The 8-character password minimum must apply only when a password is created
 * or changed. Existing users with shorter passwords must still be able to log in.
 * Also guards the Windows file-URL fix in the desktop navigation guard.
 *
 * Uses a fresh temporary database. Never touches data/dairy-plant.db.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const auth = require(path.join(ROOT, 'shared', 'auth'));
const { initDatabase } = require(path.join(ROOT, 'shared', 'db'));

let passed = 0;
let failed = 0;
function check(ok, name, detail) {
  if (ok) { passed++; console.log('  ✓ ' + name); }
  else { failed++; console.log('  ✗ ' + name + (detail ? ' — ' + JSON.stringify(detail).slice(0, 300) : '')); }
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prarambha-login-'));
const db = initDatabase(tmpDir, 'dairy-plant.db');

try {
  // Simulate a legacy account whose password is shorter than 8 characters.
  const legacyHash = auth.hashPassword('abc');
  db.prepare("INSERT INTO users (username, password_hash, role, is_active) VALUES ('legacy', ?, 'admin', 1)").run(legacyHash);

  const legacy = auth.getUserByUsername(db, 'legacy');
  check(!!legacy && legacy.is_active === 1, 'legacy short-password user exists and is active');
  check(auth.verifyPassword('abc', legacy.password_hash), 'legacy short password still verifies at login');

  const shortCreate = auth.createUser(db, { username: 'newshort', password: 'abc', role: 'operator' });
  check(shortCreate.success === false, 'new account still requires 8 characters', shortCreate);

  const shortChange = auth.changePassword(db, legacy.id, 'abc', 'xyz');
  check(shortChange.success === false, 'password change still requires 8 characters', shortChange);

  // Login screens must not have a minimum-length check on the password field.
  const desktopHtml = fs.readFileSync(path.join(ROOT, 'renderer', 'login-electron.html'), 'utf8');
  const desktopLogin = desktopHtml.slice(desktopHtml.indexOf('id="password"') - 200, desktopHtml.indexOf('id="password"') + 200);
  check(!/minlength/i.test(desktopLogin), 'desktop login password field has no minlength');
  const webHtml = fs.readFileSync(path.join(ROOT, 'renderer', 'login.html'), 'utf8');
  const webLogin = webHtml.slice(webHtml.indexOf('id="password"') - 200, webHtml.indexOf('id="password"') + 200);
  check(!/minlength/i.test(webLogin), 'web login password field has no minlength');

  const desktopJs = fs.readFileSync(path.join(ROOT, 'renderer', 'js', 'login-electron.js'), 'utf8');
  const loginBlock = desktopJs.slice(desktopJs.indexOf('// ── LOGIN ──'));
  check(!/password\.length\s*<\s*8/.test(loginBlock), 'desktop login submit does not enforce 8 characters');

  // Windows login redirect guard must use fileURLToPath, not URL.pathname.
  const mainJs = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  check(/fileURLToPath\(url\)/.test(mainJs), 'navigation guard uses fileURLToPath (Windows drive paths)');
  check(!/new URL\(url\)\.pathname/.test(mainJs), 'navigation guard no longer uses URL.pathname');
} finally {
  try { db.close(); } catch (e) {}
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) {}
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
