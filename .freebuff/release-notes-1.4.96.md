# v1.4.96 — Period-lock check on delete paths and approver credential test

## Fixes
- Deleting a sales invoice, purchase voucher or receipt/payment now checks the period lock before the reason check. A locked-period delete is refused with the lock message, not a missing-reason message. Fixes the last failing check in `test-period-locks.js` (now 36/0).

## Tests
- `test-cancelled-documents.js` (now 59 checks) adds the maker-checker username + password path: wrong password, missing password, unknown user and maker self-approval are refused; a correct second-user username + password cancels the invoice and records the approver; payment cancellation also accepts approver username + password.

## UI check (temp database copy, not live data)
- Cancel dialog shows the second-user approval username and password fields.
- Purchase edit dialog shows the required Correction Reason field with the role note.
- Salary dialog shows the TDS field and SSF checkbox; net preview calculated Rs 8,400 for basic 10,000, TDS 500, SSF 11%.
- Payment form shows the Rs 50,000 cash-payment warning toast after save.
