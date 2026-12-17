# v1.4.87 — Date-range fixes and three-sheet bank import

This release fixes date-range filters that lost the chosen range, and makes
"Update Data from Excel" import bank transactions from all three bank sheets.

## Date range fixes

- Payment Collection: clicking **Generate** used to re-render the page with the
  default month and drop the chosen From/To dates. That showed "No data for this
  period" even when the selected range had rows. The chosen range is now kept.
- Daybook: clicking **View** had the same problem. The chosen range is now kept.
- Daybook report **Today** button now sets today's date (it used to show the
  whole month).
- Sales, Purchases, Sales Register, Purchase Register and Farmer Statement:
  clearing From/To now means all dates, not "reset to this month".
- Date values entered as BS or AD are normalised through the shared date layer
  on these screens.

## Bank transactions from Excel

- **Update Data from Excel** now reads the three bank statement sheets:
  `BANK GBIME`, `BANK PRARAMBHA` and `BANK SUSHIL`. Each row is saved to
  `bank_transactions` under its own account (`GBIME`, `PRARAMBHA`, `Sushil QR`).
- The old single `BANK RECON` sheet still works for older workbooks.
- Bank import duplicate matching now uses account + date + direction + amount.
  A re-import does not create duplicates when the counterparty spelling or the
  repeated transaction ID differs from the database.

## Verification (live database copy)

- All 206 valid workbook bank rows are in `bank_transactions` under the correct
  account:
  - BANK GBIME: 34 of 34 rows (Dr 2,338,002.00 / Cr 3,021,000.00)
  - BANK PRARAMBHA: 150 of 150 rows (workbook Dr 4,037,794.93 / Cr 4,052,325.00)
  - BANK SUSHIL: 22 of 22 rows (Dr 734,450.00 / Cr 734,450.00)
- Non-transaction rows skipped: one zero-amount row (QR-003) and one row with
  no date (QR-024).
- Extra existing rows in the database not in the current workbook (kept, not
  deleted): PRARAMBHA id 25 (QR-026, 60,000.00 debit, 2083-04-25), PRARAMBHA
  id 136 (QR-089, 16,000.00 debit, 2083-07-13), and Sushil QR id 5 (QR-003,
  0.00, 2083-03-28).
- `runExcelImport` upsert on a copy of the live database: 0 bank rows inserted,
  206 duplicates skipped, account counts and totals unchanged.

## Checks

- `scripts/audit/test-date-filters.js`: 57 passed, 0 failed.
- `scripts/audit/test-bank-sheets-import.js`: 13 passed, 0 failed.
- `scripts/audit/test-bank-idempotency.js`: 41 passed, 0 failed.
- `node --check` passed on all changed JS files.
- Windows UI smoke test was not run on this Mac.
