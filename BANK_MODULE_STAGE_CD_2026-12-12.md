# Bank Centre — Stage C and D (2026-12-12)

Version 1.4.84. Built on the Stage A schema (1.4.83) and the Stage B historical
import, which is now applied to the live book.

## Live book after Stage B (applied 2026-12-12)

| Account | Rows | Debit | Credit | Balance |
|---|---|---|---|---|
| GBIME | 34 | 2,338,002.00 | 3,021,000.00 | **682,998.00** (matches workbook) |
| Sushil QR | 23 | 734,450.00 | 734,450.00 | **0.00** (matches workbook) |
| PRARAMBHA | 152 | 4,113,794.93 | 4,052,325.00 | −61,469.93 (pre-existing, reported not forced) |
| **Total** | **209** | | | |

53 rows were inserted. No existing row was edited or deleted. Backup taken first:
`backup/pre-bank-import-2026-12-12/live-dairy-plant.db`.

Note: the live database runs in WAL mode. A plain `cp` of `dairy-plant.db` alone
omits recent writes. Use SQLite's backup API (`db.backup()`) or list `-wal` too.
The backup above was taken before the import, so it does not contain the new rows.

## What is new in 1.4.84

### Statement import (Stage C)

- `shared/operations/bank_centre.js`: reads `.xlsx`, `.xls`, `.csv` or pasted CSV.
  It finds the header row, guesses the column mapping, and shows a preview.
- Preview columns: date, value date, reference, particulars, counterparty, debit,
  credit, balance. Any column can be re-mapped before import; sheet and header row
  can be changed too.
- Duplicate detection, all reported with a reason and never silently dropped:
  identical line in the same file, same reference in the same file, same date +
  amount + reference already in the book, same reference with another amount,
  same date + amount with other wording.
- A line with a bad date (for example `2083-13-40`), no amount, or both debit and
  credit is **flagged**, recorded, and not imported.
- Each import creates one `bank_import_batches` row and one `bank_statement_lines`
  row per line with its outcome and reason.
- Imported rows carry `source = 'statement_import'`, `batch_id`, `statement_ref`
  and `verification_status = 'pending'`.
- A backup is taken before every commit.

### Reconciliation (Stage D)

- `runReconciliation` compares one account's book with a statement batch (or all
  statement lines). It suggests a match on the same side, the same amount and a
  date within ±3 days (BS dates converted to AD for the gap).
- Statuses: Pending, Matched, Partially Matched, Unmatched, Discrepancy, Reviewed,
  Reconciled.
- Each run stores `bank_recon_runs` (statement closing, app closing, difference,
  counts) and one `bank_matches` row per line.
- Confirming a match writes only `recon_status`, `recon_date`, `recon_remarks` and
  `verification_status`. Amounts, dates and descriptions are never touched.
- The difference is reported as found. Nothing is adjusted to make it zero.

### Bank dashboard

Per-account opening, money in, money out, closing, row count and unreconciled
count; movement by category; latest 10 rows; totals for the chosen period.
Balances stay per account and are never added into one figure.

### Twelve reports

Bank Book, Account-wise Summary, Bank Reconciliation Statement, Category Analysis,
Cash Deposit Register, Internal Transfers, Unreconciled / Unverified Items, Daily
Bank Position, Monthly Bank Movement, Bank Charges and Interest, Counterparty
Summary, Bank Change Log. Each has account and date filters, print, PDF and Excel
export (`shared/export-bank-centre.js`).

### Other

- Void (⛔) writes an equal and opposite reversal row and marks the original
  `status = 'reversed'`. History is kept. Transfer legs must be deleted as a pair.
- Account numbers are masked (`••••1234`) on the screen, in the accounts list, in
  the mobile view and in the Bank Centre. A toggle shows them in Bank Centre.
- Categories: the 17 seeded categories plus new ones added on screen.
- Mobile: a new Bank tab. Read-only, same server and same database, masked
  numbers, balances and last 300 rows per account.

## Files changed

New: `shared/operations/bank_centre.js`, `shared/export-bank-centre.js`,
`renderer/js/bank_centre.js`, `scripts/audit/test-bank-centre.js`.
Changed: `shared/operations/index.js`, `shared/operations/mobile.js`, `main.js`,
`server.js`, `preload.js`, `renderer/js/api.js`, `renderer/js/app.js`,
`renderer/js/bank.js`, `renderer/index.html`, `renderer/mobile/mobile.js`,
`renderer/mobile/index.html`, `scripts/audit/test-bank-isolation-restart.js`.

## Database changes

None in this release. Stage A's Migration 44 tables and columns are used:
`bank_categories`, `bank_import_batches`, `bank_statement_lines`,
`bank_recon_runs`, `bank_matches`, `bank_links`.

## Tests performed

`node scripts/audit/test-bank-centre.js` on a copy of the live database —
**59 checks, 0 failed**. Covers: screen load, the three account filters,
consolidated balances, running balance, search, date filters, add, edit, duplicate
reference refusal, verification, reconciliation without amount change, import
preview/commit/duplicate/flag handling, re-import detection, Excel export opening,
party search, party statement, receivables, payables, dashboard, monthly report,
print HTML, mobile bank view and masking.

Existing suites, all re-run after the change:
`test-bank-accounts` 63/63, `test-bank-standalone` 11/11,
`test-bank-idempotency` 41/41, `test-bank-isolation-restart` 33/33,
`test-mobile-parity` (0 differences), `test-money-precision` 24/24,
`crud-probe` 48/48.

## Not verified

- The new screens were not opened on screen in this session. The backend paths,
  the renderer files' syntax and the page wiring were checked; the layout, the
  file picker and the print/PDF output still need one look by the user.
- PDF printing needs the Electron app; it was not executed here.

## Unresolved

- PRARAMBHA keeps −61,469.93 against the workbook. Part is real (4 rows dated
  2083-08-18, after the sheet ends on 2083-08-17). The reconciliation screen now
  shows the open items; no row was changed to close it.
- 67 rows still carry the placeholder reference `QR-089`. They are listed in the
  Unreconciled report for manual review.
- Duplicate candidates D1 (PRARAMBHA 2083-05-08 SANA KISAN 100,000 ×2) and D2
  (SUSHIL 2083-04-06 KESHAB GAUTAM 100,000) are still held for manual review.
