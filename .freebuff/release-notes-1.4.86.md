# v1.4.86 — Windows login fix and File menu Excel update

This release fixes a Windows-only login failure and adds a direct Excel update
entry to the File menu.

## Fixes

- Fixed the desktop login redirect on Windows. The navigation guard added in
  v1.4.85 compared a `file:///C:/...` URL pathname with a leading slash. That
  blocked the move from the login page to the main page, so the app stayed on
  the login screen after a correct username and password.
- The guard now converts file URLs with Node's `fileURLToPath` and compares
  Windows paths without case sensitivity.
- The 8-character password minimum stays on account setup, password change and
  password reset only. Login accepts existing shorter passwords.

## File menu

- Added **Update Data from Excel…** under the File menu. It opens the Settings
  Excel update card and starts the file picker. An administrator must be signed
  in.

## Checks

- `node --check main.js` passed.
- `scripts/audit/test-security.js`: 48 passed, 0 failed.
- A focused login check confirmed that an existing account with a short
  password can still log in, while new accounts and password changes still
  require 8 characters.
- Windows UI smoke test was not run on this Mac.
