# v1.4.88 — Bank PRARAMBHA records updated to the Excel sheet

This release makes the bank import bring matched app rows to the actual values
on the bank statement sheets, and applies that update to the live app data.

## What changed

- When a bank sheet row matches an existing bank transaction (same account,
  date, direction and amount), the app row is now updated to the sheet's actual
  values: Transaction ID, Counterparty Name, Description, Payment Mode, Bank
  Account, Transaction Type, Classification, Verification Status and Remarks.
- Date and amount are never changed by this update; they are the match key.
- App rows that do not exist in the sheet are kept as they are. Nothing is
  deleted.
- Classification labels are mapped to the app's stored classes:
  Transfer Between Own Accounts → cash_to_bank_transfer, Supplier Payment →
  supplier_payment, Customer Collection → customer_receipt, Expenses/Bank Charge
  → expense.
- A re-import of the same sheet updates 0 rows and inserts 0 rows.

## Live data update (BANK PRARAMBHA focus)

- Applied the three bank sheets to the live app database after a backup.
- BANK PRARAMBHA: 150 matched rows updated to the sheet's actual values.
- BANK GBIME: 34 matched rows updated.
- BANK SUSHIL: 22 matched rows updated.
- Rows inserted: 0. Row counts and debit/credit totals unchanged.
- Non-transaction rows skipped: QR-003 (no amount) and QR-024 (no date).
- App-only rows kept (not in the sheet): PRARAMBHA id 25 (QR-026, 60,000.00,
  2083-04-25), PRARAMBHA id 136 (QR-089, 16,000.00, 2083-07-13), and Sushil QR
  id 5 (QR-003, 0.00, 2083-03-28).
- Backup file: `backup/dairy-plant-pre-bank-sheet-update-2026-12-18T05-09-13-280Z.db`.

## Checks

- `scripts/audit/test-bank-sheets-import.js`: 17 passed, 0 failed.
- `scripts/audit/test-bank-idempotency.js`: 41 passed, 0 failed.
- `scripts/audit/test-date-filters.js`: 57 passed, 0 failed.
- `node --check` passed on changed files.
- Windows UI smoke test was not run on this Mac.
