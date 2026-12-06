# Mobile (iPhone / PWA) access — release report

Version **1.4.78** · Built 2026-12-06 · Architecture: **A — read-only cloud mirror**

---

## 1. What was delivered

| Phase | Requirement | Status |
|---|---|---|
| 1 | Architecture audit + plan, approval gate | Done — `MOBILE_ACCESS_AUDIT_AND_PLAN.md`, approved (D1 A · D2 persist · D3 yes · D4 Render · D5 viewer) |
| 2 | Mobile connection structure independent of the Mac | Done — the Express app serves `/m` from a hosted instance; the phone never contacts the Mac |
| 3 | Parties / search / statement views | Done — `/api/mobile/parties`, `/api/mobile/party`, rendered in `renderer/mobile` |
| 4 | Receivable / payable | Done — `/api/mobile/receivables`, `/api/mobile/payables` |
| 5 | Dashboard / today summary | Done — `/api/mobile/summary` |
| 6 | PWA + Home Screen install | Done — manifest, service worker (app shell only), 180/192/512 icons |
| 7 | Security: no tokens in browser storage | Done for mobile — login sets an httpOnly cookie and returns **no token** to the mobile client |
| 8 | Mobile vs desktop parity proof | Done — `scripts/audit/test-mobile-parity.js`: **66,701 checks, 0 differences** |
| 9 | Release checklist + report | This document |

## 2. Files

**Added**
- `shared/operations/mobile.js` — read-only view shapers over existing operations
- `shared/operations/sessions.js` — persistent session store (Map API, SQLite-backed)
- `renderer/mobile/index.html`, `mobile.css`, `mobile.js`, `manifest.webmanifest`, `sw.js`, `icon-180/192/512.png`
- `scripts/sync/publish-snapshot.js` — desktop → mirror snapshot publisher
- `scripts/audit/test-mobile-parity.js` — Phase 8 proof
- `MOBILE_ACCESS_AUDIT_AND_PLAN.md`, this report

**Changed**
- `server.js` — `/m` + mobile static, six read-only `/api/mobile/*` routes, `/api/sync/ingest`, `trust proxy`, secure cookie on HTTPS, `SameSite=Strict` for the mobile login, session store wiring, `viewer` in the role hierarchy, registration kill-switch
- `shared/auth.js` — `viewer` added to `VALID_ROLES`
- `shared/db.js` — `viewer` in the users role CHECK + additive `sessions` / `sync_state` tables
- `database/schema.sql` — same two tables + `viewer`
- `shared/operations/reports.js` — Receivable/Payable `HAVING` now references the computed balance explicitly (see §6)
- `render.yaml` — `DISABLE_REGISTRATION=1`, `MOBILE_SYNC_TOKEN`

## 3. Database changes

Additive only. No accounting table, column or row was altered.

```sql
CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY, created_at INTEGER NOT NULL, ttl_ms INTEGER NOT NULL,
    user_id INTEGER, role TEXT, username TEXT, remember_me INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS sync_state (
    id INTEGER PRIMARY KEY CHECK (id = 1), published_at TEXT, data_as_of_bs TEXT,
    revision INTEGER, source TEXT, checksum TEXT
);
```

The users table's role CHECK was widened to include `viewer` using the existing
table-rebuild migration; every existing user row keeps its role.

## 4. Tests actually run

| Check | Result |
|---|---|
| `node --check` on every changed JS file | pass |
| `scripts/audit/test-mobile-parity.js` | **66,701 checks, 0 differences** (92 parties × 3 date ranges, row-by-row; plus receivable/payable lists and totals) |
| `scripts/audit/test-bs-calendar.js` | 87 passed, 0 failed |
| `scripts/audit/test-accounting-logic.js` | 111 passed, 0 failed |
| `scripts/audit/test-monthly-report.js` | 121 passed, 0 failed |
| Viewer login over HTTP | httpOnly cookie set, **no token in the JSON body** |
| `/api/mobile/*` reads as `viewer` | summary, search, statement, receivables all return the desktop figures |
| Write attempt as `viewer` (`/api/parties/save`) | **403** |
| Session survives a server restart | verified (`/api/auth/verify` still valid on the new process) |
| Session survives a snapshot publish | verified |
| Publish twice | revisions 1 → 2, `data_as_of_bs = 2083-07-29`, published timestamp recorded |
| Ingest with a wrong sync token | **401** |
| Ingest with a corrupted checksum | **400**, previous snapshot still serving |
| `/m`, manifest, JS, icons | 200 with correct content types |
| Mobile login screen | renders, no console errors |

All server tests ran against a **copy** in `/tmp/mobile-run`; the live
`data/dairy-plant.db` was never opened by the test server.

## 5. Known limitations

- **Publish latency.** The phone shows the data as of the last snapshot publish. It
  states that date in the header banner and in Settings. Nothing is live-streamed.
- **Cloud URL.** No hosted instance has been deployed from this machine. The Render
  blueprint is ready; the URL + `MOBILE_SYNC_TOKEN` must be created in Render, then
  the same token set on the office computer and `node scripts/sync/publish-snapshot.js`
  run once. Until then there is no public address to report.
- **The phone shows the app's figures, not the workbook's.** The workbook's
  `Sales_Entry` runs to 2083-08-01 while the app's sales end 2083-07-06 — a
  pre-existing gap tracked separately, unchanged by this work.
- **`AUTH_PASSWORD=admin123` is still in `render.yaml`.** Set a real password in the
  Render dashboard before the phone goes live. Registration is already closed there.
- **Visual review.** The login screen was rendered and inspected; the signed-in
  screens were exercised over HTTP but **not** visually inspected in a real iPhone
  viewport. Check them on the phone after the first deploy.
- **Desktop web app still keeps a Bearer token in storage** for "Remember Me". It was
  deliberately left unchanged so the existing desktop web UI keeps working; the
  mobile app does not use it.

## 6. Defect found and fixed by the parity test

`getReceivables()` / `getPayables()` filtered with a bare `HAVING balance > 0.005`.
`ledger_entries` has its own `balance` column, so SQLite resolved that name to the
column instead of the computed total: settled parties were listed as outstanding and
some real balances were missing (desktop said 68 receivables; the true figure is 50).
The filter now repeats the computed expression. **No formula, amount or historical
row changed** — the report simply applies the balance rule it already declared.

## 7. iPhone install steps

1. Open the hosted URL + `/m` in **Safari**.
2. Sign in with the `viewer` account created for the phone.
3. Tap **Share** → **Add to Home Screen** → **Add**.
4. Launch **Dairy Account Pro** from the Home Screen.
5. If the data date in the banner is old, run the publisher on the office computer.

## 8. Publishing a snapshot

```bash
# once, on the office computer / .env
MOBILE_SYNC_URL=https://<your-app>.onrender.com
MOBILE_SYNC_TOKEN=<same value as Render>

# daily (or from a scheduled task)
node scripts/sync/publish-snapshot.js
```

The publisher only reads the database, verifies the copy (`integrity_check` +
checksum) and uploads it. A rejected upload leaves the previous snapshot serving.
