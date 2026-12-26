# Dairy Account Pro / Prarambha Account & Stock Management
## Statutory Compliance Phase 2 — Implementation Report

**Date:** 2026-12-25  
**Application version:** 1.4.89  
**Database:** SQLite (`better-sqlite3`)  
**Scope:** Phase 2 of the statutory compliance work: VAT tax invoice content, product tax categories, QR payload, CBMS export queue, credit/debit notes and returns, formal double-entry journal with Trial Balance, Balance Sheet and Cash Flow, TDS, fixed assets, attachments and encrypted backup.

---

## 1. Executive Summary

All items listed for Phase 2 are now implemented in the trusted backend as new, additive modules. Migration 46 adds the new columns and tables on the next app start. Every module is covered by an isolated test (`scripts/audit/test-statutory-modules.js`, **57 passed, 0 failed**). The Phase 1 billing controls still pass (**51 passed, 0 failed**).

The following items still need **outside approval or credentials** and are not claimed:
- IRD software listing / taxpayer office permission.
- Official CBMS endpoint credentials and a successful live transmission.
- VAT registration status and the correct tax treatment of each dairy product.
- Final reporting framework sign-off by a Chartered Accountant.

---

## 2. Compliance Checklist (Phase 2)

| # | Requirement | Status | Evidence | Remaining |
|---|---|---|---|---|
| 1 | VAT tax invoice content (seller PAN/VAT, buyer PAN, BS date, line VAT, taxable/exempt split, VAT amount, amount in words, footer) | PASS | `shared/operations/tax_invoice.js` `getTaxInvoice`; printed in `renderer/js/sales.js` print + PDF; test section 2 | Invoice stays a derived view; stored sale row is not rewritten |
| 2 | Product tax categories (VAT 13%, VAT 5%, exempt, zero-rated) | PASS | `products.tax_category`, `products.vat_rate`; `productVatRate`; Compliance screen saves category; `products.js` persists it | Existing products default to "Use rate" until set |
| 3 | VAT calculation on new sales | PASS | `sales.js` computes VAT on the server when `vat_registered = 1`; test section 2 | Purchases store tax as entered; no separate VAT return register yet |
| 4 | QR code on tax invoice | PASS | Pure-JS QR encoder `shared/qr.js`; compact payload (version 10, ECC M); SVG embedded in print/PDF and Compliance view | Payload is an internal verification payload, **not** an approved CBMS/IRD QR format |
| 5 | CBMS integration / export | PARTIAL | `shared/operations/cbms.js`: payload builder, queue, export batch, optional HTTP submit when URL/key set; `cbms_submissions` table; test section 8 | No official endpoint or credentials; offline mode is `export_ready`. No submission success is claimed |
| 6 | Credit notes and sales returns | PASS | `credit_notes.js` + CN-<FY>-##### numbering; stock `return_in`; customer ledger credit; VAT reversal; controlled cancel; test section 3 | Not linked back to a specific invoice total automatically; links are optional fields |
| 7 | Debit notes and purchase returns | PASS | Same module; DN-<FY>-##### numbering; stock `return_out`; supplier ledger debit; input VAT reversal; test section 3 | Same note as above |
| 8 | Formal double-entry journal | PARTIAL (derived) | `general_ledger.js` builds a balanced journal from source documents for every entry; test checks every entry balances | Derived, not a persisted journal table. Does not replace the party sub-ledger |
| 9 | Trial Balance | PASS (derived) | `getTrialBalance`; balanced on test data and on a copy of the real database; test sections 4 and 10 | Derived basis, see report notes |
| 10 | Balance Sheet | PASS (derived) | `getBalanceSheet`; assets = liabilities + equity on test data and on the real-database copy; test sections 4 and 10 | Inventory is expensed on purchase (matches the app's existing P&L); no inventory asset line |
| 11 | Cash Flow Statement | PASS (derived) | `getCashFlowStatement` (operating / investing / financing, opening and closing cash); test section 4 | Direct method only; no indirect reconciliation |
| 12 | TDS register and report | PASS | `tds.js` + `tds_entries`; record/delete/report by section and party; TDS payable in the derived ledger; test section 5 | No E-TDS filing or salary slab auto-calculation; TDS is recorded per entry |
| 13 | Fixed assets + depreciation | PARTIAL | `fixed_assets.js` + `fixed_assets` table; straight-line monthly depreciation, schedule, disposal, category report; test section 6 | No depreciation posting to the party ledger; straight-line only |
| 14 | Attachments | PASS | `attachments.js`; files stored in `attachments/` beside the DB; SHA-256 checksum; list/read/delete; test section 7 | 10 MB per file; no virus scan |
| 15 | Encrypted backup | PASS | `backupDatabaseEncrypted` / `decryptBackupFile` in `backup.js` (AES-256-GCM, PBKDF2-SHA256 150,000 iterations); test section 9 | Passphrase is user-supplied; no key escrow |
| 16 | Migration on historical data (additive, no number changes) | PASS | Migration 46 on a copy of the pre-statutory backup; sales/payment counts and all invoice numbers unchanged; new tables created; test section 10 | Live app DB migrates on next app start |
| 17 | IRD approval / listing / CBMS live connection | NOT APPLICABLE (outside approval) | — | Requires outside approval and credentials |

---

## 3. Files Added / Modified (Phase 2)

| File | Reason |
|---|---|
| `shared/qr.js` (new) | Pure-JS QR encoder (byte mode, ECC M, versions 1–10) and SVG renderer |
| `shared/operations/tax_and_statutory_settings.js` (new) | VAT/CBMS settings keys, product tax category mapping |
| `shared/operations/tax_invoice.js` (new) | Tax invoice content, VAT computation, amount in words, QR payload |
| `shared/operations/credit_notes.js` (new) | Credit notes / debit notes and returns |
| `shared/operations/general_ledger.js` (new) | Derived double-entry journal, Trial Balance, Balance Sheet, Cash Flow |
| `shared/operations/tds.js` (new) | TDS register and report |
| `shared/operations/fixed_assets.js` (new) | Fixed asset register and straight-line depreciation |
| `shared/operations/attachments.js` (new) | Document attachments with checksum |
| `shared/operations/cbms.js` (new) | CBMS payload, queue, export batch and optional submit |
| `shared/operations/statutory_schema.js` (new) | Migration 46 schema helper |
| `shared/operations/documents.js` | Added CN/DN document types and credit note tables |
| `shared/operations/sales.js` | Server-side VAT calculation and tax-invoice columns |
| `shared/operations/products.js` | Persist product tax category and VAT rate |
| `shared/operations/backup.js` | Encrypted backup and decrypt functions |
| `shared/operations/index.js` | Exported all new functions |
| `shared/db.js` | Migration 46 |
| `server.js`, `main.js`, `preload.js`, `renderer/js/api.js` | Routes / IPC / API for all new modules |
| `renderer/js/sales.js` | Tax invoice print/PDF with VAT breakdown, buyer/seller PAN and QR |
| `renderer/js/statutory_compliance.js` (new) | Compliance Center screen (VAT invoice, product tax, notes, ledger, TDS, assets, attachments, CBMS) |
| `renderer/index.html`, `renderer/js/app.js` | Menu item, page container, script load, route and title |
| `scripts/audit/test-statutory-modules.js` (new) | 57-check isolated test |

---

## 4. Database Changes (Migration 46)

Additive and idempotent. No existing row is changed or deleted.

- `settings`: new keys — `vat_registered`, `vat_number`, `seller_pan`, `default_vat_rate`, `vat_inclusive`, `invoice_footer`, `cbms_enabled`, `cbms_url`, `cbms_api_key`.
- `products`: `tax_category`, `vat_rate`.
- `sales`: `buyer_pan`, `buyer_name`, `is_tax_invoice`, `taxable_amount`, `exempt_amount`, `vat_rate`, `vat_amount`, `qr_payload`.
- `purchases`: `taxable_amount`, `vat_amount`.
- New tables: `credit_notes`, `credit_note_items`, `tds_entries`, `fixed_assets`, `attachments`, `cbms_submissions`.

**Rollback:** stop the app, restore `backup/pre-statutory-20261225-203706/dairy-plant.db` and the pre-change project copy. Migration 46 is additive, so old code still reads the old columns.

---

## 5. Actual Test Results

| Test | Result | Notes |
|---|---|---|
| `node scripts/audit/test-statutory-modules.js` | **57 passed, 0 failed** (exit 0) | QR, VAT invoice, product tax, credit/debit notes, journal/TB/BS/cash flow, TDS, fixed assets, attachments, CBMS offline queue/export, encrypted backup, migration on real-DB copy |
| `node scripts/audit/test-statutory-billing.js` | **51 passed, 0 failed** (exit 0) | Phase 1 numbering/cancellation/print/audit controls still pass |
| `node scripts/verify-modules.js` | 39 passed, 2 failed | Same two known failures (`farmer-statement`, `party-statement` need an id argument), not touched by this work |
| `node --check` on all new/modified JS files | Passed | Syntax check |
| Historical database copy | Sales 3,243 and payments 2,314 unchanged; invoice numbers unchanged; derived Trial Balance and Balance Sheet balanced | Migration 46 only adds columns/tables |

Checked in a running server with a copy of the historical database (v1.4.90):
- Compliance Center opens from the sidebar; all tabs render (VAT invoice, credit/debit notes, ledger reports, TDS, fixed assets, attachments, CBMS).
- Trial Balance, Balance Sheet, Cash Flow and Journal render with no runtime errors.
- Tax invoice screen view and print/PDF HTML contain seller/buyer details, VAT breakdown, amount in words and QR; QR is fitted to its box and does not overlap text.
- CBMS submit path: unreachable URL returns `status: failed` and saves the response; invalid sale id returns `Sale not found`.
- Fixes found during this check: sidebar did not list the new screens; `safeRun` did not handle async results; CBMS `fy` stored `2083.0` instead of `2083/84`; invoice QR overflowed its box; screen summary rows used print-only CSS.

Not tested in this session:
- Live CBMS transmission was not tested because no credentials or official endpoint exist.
- Real multi-user concurrency was not re-run.
- Electron window layout was not inspected; the check used the web server UI in Chromium.

---

## 6. Remaining Requirements

### Implemented in Phase 2 (above)
VAT tax-invoice content, product tax categories, QR payload, CBMS export queue, credit/debit notes, sales/purchase returns, derived double-entry journal, Trial Balance, Balance Sheet, Cash Flow, TDS register, fixed assets, attachments, encrypted backup.

### Still outside this software or needing outside approval
1. IRD software listing, taxpayer office permission and written confirmation of the applicable Electronic Invoice Procedure.
2. CBMS credentials, official endpoint and a successful live transmission.
3. VAT registration confirmation and product-level tax treatment for the relevant period.
4. Chartered Accountant sign-off of the reporting framework (NFRS for SMEs vs NAS for MEs) and the derived-ledger basis.
5. E-TDS filing, SSF/PF/CIT, salary slab automation and the Rs 50,000 cash-payment rule.
6. Period locks, a second-user approval step for cancellations, and a persisted (non-derived) journal if the auditor requires one.
7. External security review and a virus scan for attachments.

---

## 7. Release Classification

**Classification: IMPLEMENTED PHASE 2 — STATUTORY SIGNOFF STILL REQUIRED.**

The Phase 2 modules are implemented, additive and tested on isolated databases. The application still must **not** be represented as IRD-approved, software-listed or CBMS-connected until the outside approvals and credentials above are obtained.
