# v1.4.94 — Purchase Voucher Numbering, Cancelled Document Fix, Journal Vouchers

## New: Controlled purchase voucher numbers
- Every new purchase gets a server-assigned voucher number: `PU-<FY>-00001` (Nepali fiscal year, starts at 1 each year).
- The supplier bill number (`bill_no`) is kept as before. The voucher number is a separate internal number.
- A typed voucher number is refused. Changing the number of an issued voucher is refused.
- The Billing & Voucher Control / Number Sequence Register now shows Purchase Vouchers with issued, cancelled, missing and duplicate counts.

## Changed: Purchase delete is now a controlled cancellation
- Deleting a purchase now asks for a reason. The voucher row and its number stay in the register as Cancelled. Stock and the supplier ledger are reversed.
- The old delete without a reason is refused. Cancelled vouchers are read-only.
- The purchase list, purchase form view, print/PDF and Purchase Register show the voucher number next to the bill number.

## Fixed: Cancelled receipts and cancelled invoices no longer count in money figures
After a receipt or invoice was cancelled, some reports still counted it. These now leave out cancelled documents:
- Invoice settlement (received / outstanding / status), cash and bank position, P&L receipts and expenses.
- P&L sales, Sales Report, Sales Register, Purchase Report, Purchase Register, Daybook and Today's Summary.
- Dashboard cash, sales, purchase, receivable, payable and monthly figures.
- Monthly Report revenue, income heads and typed expense payments.
- Company Ledger, Management Report expense rows, Party Ledger derived rows and party statement payment details.
- Cash Collection daily figures.

## New: Journal Vouchers and Chart of Accounts
- New menu item **Journal Vouchers & CoA** (accountant and above).
- Chart of Accounts with standard codes and custom accounts. An account used by a voucher cannot be deleted.
- Journal vouchers use their own controlled number `JV-<FY>-00001`.
- Lifecycle: draft → approved → posted. Posted vouchers appear in the General Ledger, Trial Balance, Balance Sheet and Cash Flow.
- A posted voucher is never edited. Cancelling keeps the number. Reversal creates a new numbered voucher.
- Every voucher must balance: total debit = total credit.

## Fixed: WhatsApp invoice share is recorded in the print log
- A successful WhatsApp invoice send now writes a row in the document print log with output kind `whatsapp`. It follows the same ORIGINAL / COPY OF ORIGINAL rule as print and PDF export.

## Test helper
- `scripts/verify-modules.js` now copies the database to a temp folder and runs the migrations on the copy. It no longer opens the live database.

## Database
- Migration 50 (additive): `purchases` gets `purchase_no`, `doc_status`, `issued_at`, `issued_by`, `cancelled_at`, `cancelled_by`, `cancellation_id`, a unique partial index on controlled `PU-` numbers and a `doc_status` index. Old bills are not renumbered.
- Migration 49 (already in the code, now released): `chart_of_accounts`, `journal_vouchers`, `journal_voucher_lines`, seeded standard account codes.

## Tests
- `scripts/audit/test-cancelled-documents.js` (new): 30 passed, 0 failed.
- `scripts/audit/test-journal-vouchers.js`: 63 passed, 0 failed.
- `scripts/audit/test-statutory-billing.js`: 51 passed, 0 failed.
- `scripts/audit/test-statutory-modules.js`: 57 passed, 0 failed.
- `scripts/audit/test-bs-calendar.js`: 87 passed, 0 failed.
- `scripts/verify-modules.js`: 39 passed, 2 known failures (statement tests need an ID argument).
- `scripts/audit/test-monthly-report.js`: 121 passed, 1 failed (purchase split differs by Rs 1.18; no cancelled document exists in that data, so this is not caused by this change).
- `scripts/audit/test-accounting-logic.js`: stops at the first test because it types a manual invoice number (`T1-0001`), which has been refused since v1.4.88. Pre-existing; not changed in this release.
- Server smoke test on a copy of the database: starts, migrates, `/` returns HTTP 302.
- UI screens were not viewed in a desktop window.

## Not changed
- The live database was not modified by tests. Migration 50 runs on the next app start.
- IRD approval, software listing and live CBMS connection remain outside requirements.
