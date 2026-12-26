# v1.4.90

## Fixes

- **Statutory Compliance menu is now visible.** The sidebar did not list the new Billing & Voucher Control and Statutory Compliance screens, so they could not be opened. Both items are now in the sidebar and the UI bundle is rebuilt.
- **CBMS submit now handles async results and errors correctly.** `safeRun` in the desktop app now resolves promises and catches rejected promises, so a failed submission returns `{ success: false, error }` instead of a Promise. The UI also catches submit errors and shows a toast.
- **CBMS queue shows the proper fiscal year label** (for example `2083/84` instead of `2083.0`).
- **Tax invoice QR no longer overlaps text.** The QR image is now fitted to its box on the Compliance Center screen and in printed/PDF invoices.
- **Invoice summary rows are aligned** on the Compliance Center invoice view.

## Checked

- Compliance Center tabs (VAT invoice, credit/debit notes, ledger reports, TDS, fixed assets, attachments, CBMS) render in a running server with a copy of the historical database.
- Trial Balance, Balance Sheet, Cash Flow and Journal all render without errors.
- Tax invoice screen view and print/PDF HTML include seller/buyer details, VAT breakdown, amount in words and QR.
- CBMS submit path tested with an unreachable URL (status becomes `failed`, message saved) and an invalid sale id (`Sale not found`).
- `scripts/audit/test-statutory-modules.js`: 57 passed, 0 failed.

## Not changed

- Live database was not touched. Tests used a temporary copy.
- No CBMS live submission was attempted without real credentials and the official endpoint.
- IRD listing / approval remains an outside requirement.
