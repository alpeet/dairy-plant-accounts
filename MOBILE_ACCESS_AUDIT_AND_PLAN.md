# Dairy Account Pro — iPhone / PWA Access
## Phase 1 architecture audit + implementation plan

Prepared: 2026-12-06 · App version audited: **1.4.77** · Status: **plan only — no code or database was changed**

---

## 0. Bottom line

The accounting engine you need on the phone **already exists and is already the single source of
truth**. Nothing about party balances, statements, receivable/payable or the dashboard has to be
rebuilt — every one of those is a read-only function in `shared/operations/` that the Express
server already exposes under `/api/*`.

What is missing is entirely around it:

| Need | Current state |
|---|---|
| Mobile layout | Desktop-first SPA (46 `<script>` tags, 43-item sidebar, wide tables). Only partial `@media` reflow. |
| PWA | No manifest, no service worker, no app icons (only `favicon.png`), no theme colour. |
| Read-only mobile login | Roles exist (`admin/accountant/operator/staff/agent`) but there is **no read-only role**; anyone who can log in and is `accountant` or above can also *write*. |
| Sessions that survive a restart | Sessions live in an **in-memory `Map`** — a server restart or a second instance logs everybody out. |
| Hosting independent of the Mac | `render.yaml` blueprint exists; there is no confirmed live URL and no HTTPS/secure-cookie hardening in the app itself. |
| Desktop → cloud freshness | **No sync engine.** One-way Excel→app import, app→Excel monthly sheet, and JSON/CSV export. |

The recommended shape (Section 7) is a **read-only cloud mirror**: the office keeps recording in
the desktop app exactly as today, a publish step pushes a verified snapshot of the database to the
hosted read-only instance, and the iPhone reads that. No row-level merge, no duplicate
transactions, no history rewriting — because the phone never writes and the sync replaces a
whole snapshot atomically instead of importing rows.

Two decisions need your approval before implementation starts (Section 10).

---

## 1. Existing architecture (measured, not assumed)

```
┌─────────────────────────────┐        ┌──────────────────────────────┐
│  Electron desktop (main.js) │        │  Express web server (server) │
│  2185 lines, IPC handlers   │        │  2693 lines, POST /api/*     │
└───────────┬─────────────────┘        └───────────┬──────────────────┘
            │  preload.js (375) contextBridge      │
            ▼                                      ▼
     renderer/js/api.js  ── same shape: { success, data } ──
            │
            ▼
┌──────────────────────────────────────────────────────────────────┐
│ shared/operations/  — 48 modules, the accounting source of truth │
│  parties · statements · party_ledger · party_account · ageing ·  │
│  accounting · dashboard · monthly_report · integrity · search …  │
└──────────────────────────────┬───────────────────────────────────┘
                               ▼
              better-sqlite3 12.11  →  data/dairy-plant.db (3.4 MB)
```

- **Frontend framework:** none, deliberately. Vanilla ES5/ES2017 modules loaded by 46 `<script>`
  tags in `renderer/index.html` (609 lines), 7 CSS files. One React island exists
  (`renderer/ui/src/**` → committed `renderer/js/ui.bundle.js`, built by `npm run build:ui`) and it
  owns only the sidebar and the Dashboard — it is *not* loaded at runtime by a bundler.
- **Backend:** Express 5, ~200 POST endpoints, JSON in/JSON out, `{success, data}` envelope.
  `POST /api/statements/party`, `/api/parties/list`, `/api/reports/receivables`, `/api/reports/payables`,
  `/api/reports/ageing`, `/api/dashboard`, `/api/search` already return exactly what Phases 3–5 ask for.
- **Database:** SQLite, one file, BS (Bikram Sambat) text dates in `YYYY-MM-DD`. Sizing from a
  read-only copy of the live database:

  | table | rows |
  |---|---|
  | parties | 92 (29 have a phone number, 92 have a `party_code`) |
  | sales | 2,185 |
  | purchases | 819 |
  | milk_collections | 1,350 |
  | payments | 1,636 |
  | ledger_entries | 5,746 |
  | users | 2 |

  Data ends at **2083-07-06** (sales/payments) and **2083-07-29** (milk). Whole database is 3.4 MB,
  so *any* mobile view is cheap: a full statement for the heaviest party is a few hundred rows.
- **Authentication:** scrypt password hashes (`shared/auth.js`), single bearer token per login held
  in an **in-memory `Map`** on the server, delivered as an `httpOnly` cookie **and** in the JSON
  response body. Roles: `agent(1) staff(2) operator(3) accountant(4) admin(5)`; writes are gated by
  `requireRole('operator')`, reads only by `requireAuth`.
- **Deployment:** `render.yaml` (Node 20 web service, `DB_DIR` on a 1 GB persistent disk,
  `/api/health`, `autoDeploy: true`). Electron installers from `electron-builder` (DMG + NSIS +
  portable). The local machine currently serves the same code from a `screen` session on port 3000.
- **Sync/backup today:** `shared/excel-sync.js` (idempotent upsert workbook→DB, never deletes),
  `node scripts/audit/excel-sync.js --apply`, app→workbook monthly sheet writer, `data-exchange.js`
  (JSON/CSV export-import), `shared/operations/backup.js` (SQLite online backup + verify).
  **There is no desktop↔cloud synchronisation of any kind.**

## 2. How the money is calculated (what must be reused, untouched)

Two layers already exist and are deliberately separate:

1. **Register rows** — `sales`, `purchases`, `milk_collections`, `payments`, `petty_cash`,
   `other_expenses`. Each row belongs to exactly one module.
2. **Derived ledger** — `shared/operations/party_ledger.js` consolidates the registers into one row
   per transaction carrying `source_table`/`source_id` (this mirrors the workbook's `Party_Ledger`
   sheet, which is a formula consolidation, not a typed sheet). Nothing writes to it.

Conventions used by every party view (must not be changed):

- `balance = parties.opening_balance + Σ debit − Σ credit`
- `debit` = party owes us more (sale, advance paid, payment made)
- `credit` = we owe the party more (purchase, milk collection, receipt)
- `balance > 0` → **Receivable**, `balance < 0` → **Payable**
- Milk already carried on a purchase bill is **excluded** from the collection rows
  (`COALESCE(purchase_ref_id,0)=0`) so litres and rupees are never counted twice.
- Advances/loans are never revenue or expense; receipts/payments only move the balance.
- BS dates are compared as **strings** (`2083-03-32` is a legal date).

`getPartyStatement()` (`shared/operations/statements.js`, 1,113 lines) already produces per line:
date, reference, statement type, particulars, product, quantity, unit, rate, debit, credit,
**running balance**, plus opening/period totals, quantity summary (cow / buffalo / mixed, morning /
evening), and it already accepts filters `from_date, to_date, transaction_type, source, reference,
milk_type, shift`. Every field Phase 3 asks for is therefore already computed in one place.

## 3. What can be reused as-is

- All accounting logic (Sections 1–2). The mobile screens will call the **same** functions.
- `getPartyStatement`, `listPartiesWithBalance`, `getPartyAccountSummary`, `getAgeingReport`,
  `getDashboard`/`buildAnalytics`, `globalSearch` — no new ledger, no new totals.
- Express routing, `requireAuth`/`requireRole` middleware, audit log, scrypt hashing, login throttle.
- SQLite backup machinery (`shared/operations/backup.js`) for both the cloud snapshot and the
  iPhone-safety story.
- The server-side session/cookie mechanism (needs hardening, not replacement).
- Existing CSS design language (colours/tokens in `renderer/css/saas.css`) so mobile looks like the
  same product.

## 4. What must be modified or added

| # | Item | Why |
|---|---|---|
| 1 | `renderer/mobile/` — separate mobile app shell (`index.html`, `mobile.css`, `mobile.js`, `pages/*`), served at `/m` | Desktop SPA cannot be made mobile-first without risking the desktop layout you rely on |
| 2 | `GET /m` route + `requireAuth` + forced password change + role gate | Mobile must be behind the same login |
| 3 | `POST /api/mobile/*` — thin read-only wrappers over existing operations | One place to enforce "read-only", and to shape payloads for phones |
| 4 | Role `viewer` (rank 0) in `shared/auth.js` `VALID_ROLES` + `requireRole` hierarchy | Gives a genuinely read-only login for the phone |
| 5 | Session store hardening in `server.js`: `app.set('trust proxy', 1)`, `secure` cookie when HTTPS, `SameSite=Strict` for `/m`, drop the token from the JSON body for web logins | Requirement: no tokens in browser storage; today `Remember Me` writes the token to `localStorage` for 30 days |
| 6 | `renderer/mobile/manifest.webmanifest`, icons (180/192/512), `sw.js` (app-shell only) | PWA installation on the iPhone Home Screen |
| 7 | Sync publisher `scripts/sync/publish-snapshot.js` + `POST /api/sync/ingest` + `sync_state` table | Cloud freshness, "last synchronised" timestamp, no duplicates |
| 8 | Offline banner + cached-read marking in the mobile app | Requirement: never present stale data as live |
| 9 | `scripts/audit/test-mobile-parity.js` | Phase 8 proof: mobile numbers == desktop numbers, party by party |

**Not changed:** no accounting formula, no historical row, no migration of existing tables except
one additive `sync_state` table (three columns) if you approve it.

## 5. Security and data-risk register

| Risk | Today | Plan |
|---|---|---|
| Session lost on restart / second instance | in-memory `Map` | persist sessions (see decision D2) so a deploy doesn't log everyone out |
| Bearer token in `localStorage` (30 days) | yes, `Remember Me` | mobile app uses `httpOnly` cookie only, never storage; web login stops returning the token in JSON when the cookie is set |
| Cookie not `secure`; no `trust proxy` | yes | set both once HTTPS is confirmed |
| No CSRF protection on POST endpoints | `SameSite=lax` only | `SameSite=Strict` for `/m` + same-origin check on `/api/mobile/*` (all mobile routes are GET-equivalent reads anyway) |
| Default `admin`/`admin123` in `render.yaml` | yes | force change on first login (already enforced by `isDefaultPassword`), plus set a real `AUTH_PASSWORD` in the host env |
| Open self-registration on a fresh DB | `/api/auth/register` | must be closed on the cloud instance before the phone goes live |
| Host sleeps / single instance | Render disk + free plan | paid instance recommended; a sleeping host = a 30–60 s first load on the road |
| Snapshot could be half-uploaded | — | ingest writes to `*.tmp`, `PRAGMA integrity_check`, then atomic rename; rejected uploads leave the previous snapshot serving |
| Mobile shows stale numbers | no timestamp anywhere | `sync_state` → banner "Data as of <BS date> · last sync <time>" |
| Workbook is the master record | unchanged | publish step never writes to the workbook; it only copies the DB |

## 6. Which figures will differ from the workbook (state now, verify later)

The audit copy shows the software's sales stop at **2083-07-06** while the workbook's `Sales_Entry`
runs to 2083-08-01 (a known, previously reported gap). The phone will show **the app's** figures.
Phase 8 verifies *mobile == desktop*, not *mobile == workbook* — the workbook reconciliation is a
separate, pre-existing task (`EXCEL_TO_SOFTWARE_RECONCILIATION.md`).

---

## 7. Recommended architecture (Decision D1)

### Option A — Read-only cloud mirror (recommended)

```
Office Mac                                    Render (single Node service, HTTPS)
┌─────────────────────┐   publish snapshot   ┌──────────────────────────────────┐
│ Electron desktop    │ ───────────────────► │ same Express app, mirror DB      │
│ data/dairy-plant.db │  (verified backup +  │  /api/* unchanged (read paths)   │
│   = writing system  │   integrity_check +  │  /m/** + /manifest + /sw.js      │
└─────────────────────┘   sha256 + secret)   │  role=viewer, read-only enforced │
                                              └───────────────┬──────────────────┘
                                                              │ HTTPS
                                                     iPhone Safari / PWA
```

- The phone can never corrupt books: the cloud copy has **no write endpoints enabled for `viewer`**,
  and mobile routes are read-only by construction.
- No duplicate transactions are possible: the sync replaces the whole snapshot atomically; it does
  not insert rows.
- Latest-sync honesty: `sync_state.published_at`, `data_as_of_bs`, `revision` shown in the app.
- Office keeps working offline exactly as today; the Mac is **not** needed for the phone to load.
- Cost of the design: the phone sees data as of the **last publish** (see the publish cadence below).

Publish cadence: a Windows Task Scheduler / `launchd` job (or a "Publish to mobile" button in
Settings) runs `node scripts/sync/publish-snapshot.js` after the day's entries — automatically at
20:00 and on demand. Documented, not guessed.

### Option B — One cloud database, desktop uses the web app

Live data, zero sync, but the office must have internet to record anything and the daily workflow
moves from the Electron app to the browser. Rejected for now because it changes how you work and
because the workbook import/export flow is tuned to the desktop app.

### Option C — True bidirectional row-level sync

Would need per-row revisions on 12+ tables, conflict resolution on money, and an idempotency key on
every register. High risk of exactly what your rules forbid (duplicate transactions, overwritten
history) for a read-only requirement. Not recommended.

## 8. Implementation plan (small, verifiable stages)

**Stage 1 — Mobile read-only API (no UI yet)**
- `shared/operations/mobile.js`: `mobileSearchParties` (name / `party_code` / phone / partial),
  `mobilePartyView` (party + statement summary + rows with item/qty/unit/rate), `mobileReceivables`,
  `mobilePayables`, `mobileSummary` (today's milk, today's sales, receivable, payable, cash & bank
  from `getCashBankPosition`, outstanding supplier payments / customer collections).
  Every function **calls the existing operations** — no arithmetic of its own.
- Mount `POST /api/mobile/*` behind `requireAuth` + `viewer` union; reject non-read methods.
- Check: `node scripts/audit/test-mobile-parity.js` (below) + `node --check`.

**Stage 2 — Read-only role and session hardening**
- Add `viewer` to the role lists; `requireRole` hierarchy `viewer: 0`.
- `trust proxy`, `secure` cookie under HTTPS, `SameSite=Strict` for `/m`, remove token from JSON
  body on web login, mobile app never touches storage.
- Close public registration on the cloud instance.
- Check: login/logout, `viewer` gets 403 on a write route, `accountant` unchanged.

**Stage 3 — Mobile UI + PWA**
- `renderer/mobile/`: Home (Dashboard), Parties (search), Party statement, Receivable, Payable,
  Settings. Bottom tab bar, 44 px targets, single-column tables→cards, no horizontal scroll,
  BS dates everywhere, explicit "cached / offline" banner.
- `manifest.webmanifest` (name **Dairy Account Pro**, standalone, theme `#3b6ef0`, bg `#ffffff`,
  icons 180/192/512), `sw.js` caching only the app shell + last successful JSON per view with a
  visible timestamp.
- Check: preview on 390×844 viewport, then a real iPhone.

**Stage 4 — Snapshot publish + ingest**
- `scripts/sync/publish-snapshot.js`: verify backup → `PRAGMA integrity_check` → sha256 →
  `POST /api/sync/ingest` (shared secret) → cloud writes `*.tmp`, re-checks integrity, atomic
  rename, records `sync_state`.
- Check: publish twice, then a corrupted upload; phone must keep serving the previous snapshot.

**Stage 5 — Phase 8 parity proof**
- `scripts/audit/test-mobile-parity.js` on a `/tmp` copy of the live DB: for **all 92 parties** and
  three date ranges (current BS month, 2083-04-01→2083-07-06, all dates), assert
  `mobilePartyView(...)` row-for-row equals `getPartyStatement(...)`: opening, every debit/credit,
  every running balance, totals, quantity summary. Also the receivable/payable totals against
  `/api/reports/receivables` and `/api/reports/payables`. Any difference is printed, never rounded
  away.

**Stage 6 — Release**
- Desktop regression (`test-bs-calendar`, `test-accounting-logic`, `test-monthly-report`,
  `integrity-doctor`), version bump, DMG + Windows installers, GitHub release — per the standing
  release policy. Plus the release report and iPhone install instructions.

## 9. What Phase 8 and Phase 9 will actually record

Release checklist is Section 9 of the request, item by item; the report will carry: files changed,
schema delta (only `sync_state`, if approved), test names and pass/fail counts, deployment URL, the
snapshot/backup location, known limitations (publish latency, phone shows app data not workbook
data, host plan), and Home-Screen install steps. Nothing will be marked "working" that was only
compiled.

## 10. Decisions needed before I write code

| | Decision | Recommendation |
|---|---|---|
| **D1** | Sync model: read-only cloud mirror (A) vs cloud-only (B) vs bidirectional (C) | **A** — safest, zero risk to the books, phone never writes |
| **D2** | Sessions: keep in-memory (restart logs out the phone) vs add a small `sessions` table | **persist** — otherwise every deploy and every host sleep-cycle sign-in is lost |
| **D3** | Add one additive table `sync_state` (and `sessions` if D2 = persist) | **yes** — no existing table is touched, no accounting row changes |
| **D4** | Hosting: the existing Render blueprint, on a paid instance with the 1 GB disk | **Render paid** — the Mac must not be in the loop, and sleeping hosts are painful on the road |
| **D5** | Mobile login identity | a dedicated `viewer` user (e.g. `mobile`) with its own password — not your admin password on a phone |

Answer with e.g. "D1 A, D2 persist, D3 yes, D4 Render, D5 viewer" and I will start at Stage 1.
No file outside this report has been created or modified, no database row has been read except from
a throwaway `/tmp` copy, and no build or release was made for this phase.
