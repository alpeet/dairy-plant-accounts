# v1.4.91 — VAT Return Registers (Annex 13 and Schedule 8)

## New: VAT Return Registers screen
A new tab in **Statutory Compliance → VAT Returns (Annex 13 / Schedule 8)**.
It builds four registers from saved sales invoices, purchase bills, credit
notes and debit notes. Nothing is written or changed.

- **VAT Return (Annex 13)** — period summary boxes 1.1 to 3.1, totals (box 4),
  debit–credit (box 5), previous credit you enter (box 6) and net tax payable
  (box 7), plus document counts.
- **Annex 13 Party Schedule** — one line per customer or supplier with PAN,
  opening and closing balance (from the party ledger), and sales and
  purchases split into taxable, exempt, VAT and total. The rows are net of
  credit and debit notes. A party without a PAN is flagged.
- **Schedule 8 Purchase Book** — one line per purchase bill and debit note:
  total purchase amount, taxable purchase and tax, tax-exempt purchase, and
  the capital purchase columns.
- **Sales Book** — one line per sales invoice and credit note.

Choose a BS From/To period, enter the previous credit if you have one, open a
register and click **Export CSV**. The CSV opens in Excel with clear headers
and a totals row, ready for review by your accountant.

## Data rules
- Cancelled sales invoices and cancelled credit/debit notes are left out.
- Credit notes reduce sales; debit notes reduce purchases.
- Historic rows without VAT columns use the stored tax and totals as they are.
- Boxes with no data in this app show 0 and are listed in the notes with the
  result: imports, exports, capital purchases, goods/services split. The
  previous credit is entered by the user because the app does not store it.
- The CSV is a working register, not an IRD upload file.

## Wiring
- New module `shared/operations/vat_returns.js`, exported from
  `shared/operations/index.js`.
- Web server routes under `/api/vat-returns/` and Electron IPC handlers
  `db:vat-returns:*`, with `preload.js` and `renderer/js/api.js` bindings.
- `renderer/js/statutory_compliance.js` adds the new tab and CSV download.

## Checks
- `node scripts/audit/test-vat-returns.js`: 40 passed, 0 failed. Covers box
  figures, credit/debit note netting, cancelled invoice exclusion, period
  filter, Annex 13 balances, PAN warning, CSV escaping, validation, and a
  read-only run on a copy of the real database.
- `node scripts/audit/test-statutory-modules.js`: 57 passed, 0 failed.
- `node --check` passed on all changed JS files.
- Server smoke test on a temporary copy of the live database: login and
  `/api/vat-returns/get` / `/api/vat-returns/export` returned data.
- The screen itself was not opened in a browser window. Check the tab layout
  after install.
