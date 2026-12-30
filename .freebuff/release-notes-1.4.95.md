# v1.4.95 — Statutory controls: delete triggers, maker-checker, purchase edit control, PAN/cash/salary checks

## Database-level delete protection
- New triggers block direct SQL DELETE of an issued sales invoice, an issued purchase voucher, and any numbered receipt or payment (`CR-/PV-/AV-<FY>-#####`).
- Issued documents must be cancelled with a documented reason (row and number stay in the register).
- Cash-collection and PDC payment rows carry no controlled number, so their own edit/reversal paths can still remove them.
- Invoice corrections now mark old invoice-time receipts cancelled instead of deleting them.

## Maker-checker cancellation approval
- Sales invoice, purchase voucher and receipt/payment cancellation now needs a second user (active admin or accountant) who is not the maker.
- The approver is verified from username + password on the server and in the desktop app; the client can no longer supply an approver id.
- The cancellation record stores maker and approver separately. The cancel dialog now asks for the approver credentials.

## Issued purchase voucher edit control
- Only an administrator or accountant can edit an issued purchase voucher, and a correction reason (3+ characters) is required.
- The edit dialog shows a Correction Reason field. Voucher number stays unchanged.

## Compliance checks
- Party PAN/VAT must be exactly 9 digits when entered (checked in the shared layer and the web validator).
- A cash payment of Rs 50,000 or more returns a warning that it may be disallowed as an expense under Nepal income tax rules; the payment screen shows it.
- Salary records gain gross salary, TDS (monthly) and optional SSF (employee 11% + employer 20% of basic). Employee SSF and TDS reduce net salary. SSF rates can be overridden in settings (`salary_ssf_enabled`, `salary_ssf_employee_rate`, `salary_ssf_employer_rate`).

## Migrations
- Migration 51 adds the salary columns and the delete-protection triggers. It runs on the next app start; existing data is not rewritten.

## Not verified
- UI screens were not viewed in a running window (cancel approver dialog, purchase correction reason, salary SSF/TDS fields, payment cash warning). Check them in the desktop app.
- The live database was not modified by this work.
- IRD software listing, taxpayer permission and live CBMS submission still need outside approval and credentials.
