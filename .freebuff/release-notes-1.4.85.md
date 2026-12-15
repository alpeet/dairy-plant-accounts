# v1.4.85 — Security audit fixes

This release closes the confirmed critical and high security findings from the
application security audit. It also includes the pending Bank Centre refinements.

## Access control

- Desktop IPC now checks roles in the main process for every action. The role is
  re-read from the database on each call, so a disabled or deleted user loses access.
- Admin-only actions (settings, backup, restore, cleanup, user management, raw CSV
  import, Excel import) are blocked for lower roles.
- Public registration is closed once any user exists. The first account on an empty
  database becomes admin.
- Public password reset is removed. Only a signed-in admin can reset a password.
- The server no longer creates a fallback admin identity from token claims.
- Setup and forced password change now require at least 8 characters.

## Financial integrity

- Sales, purchases and milk collection totals are recalculated on the server.
  Tampered totals, negative quantities, invalid rates and over-payments are rejected.
- Payment save validates amount, party, type, mode and date.
- Reconciled bank rows cannot be edited or deleted. Bank remains standalone and
  never posts to party ledgers, petty cash, expenses or collections.
- Duplicate bank references are rejected.
- Audit entries now record the acting user for sales, purchases, milk and payments.

## Data protection and input safety

- UI toast and confirm text is rendered as plain text or escaped. This closes the
  stored and reflected XSS paths through party names, invoice numbers and errors.
- Added a Content Security Policy and security response headers.
- SMTP password and WhatsApp secrets are masked in the settings response. A blank
  field keeps the saved value.
- Raw CSV import is admin-only and writes an audit entry. CSV export neutralises
  spreadsheet formula injection.
- Export filenames are sanitised against path traversal.
- Electron navigation is limited to the application folder.

## Checks

- `scripts/audit/test-security.js`: 48 passed, 0 failed (fresh temporary database).
- `test-accounting-logic.js`: 111 passed; `test-bank-centre.js`: 59 passed.
- Related bank, payment, money, milk, accounting, Excel, mobile, product, employee
  and ERP tests all passed.
- `test-pdf.js` is Electron-only and did not run under plain Node.

## Remaining notes

- Login tokens are still stored in browser storage for the web client. CSP and output
  encoding reduce XSS risk, but a strict HttpOnly-cookie-only flow is a future task.
- Payment authenticity is manual: the app has no payment gateway, so a user with
  write access can still record a receipt. Use bank reconciliation and audit logs.
- Desktop IPC role checks passed syntax checks and share the tested operation layer,
  but a full Electron UI role smoke test is still recommended before wide rollout.
