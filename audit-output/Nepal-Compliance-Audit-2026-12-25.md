# Dairy Account Pro / Prarambha Account & Stock Management
## Read-Only Nepal Statutory, IRD Compliance & Sequential Billing Audit

**Audit date:** 2026-12-25  
**Application version:** 1.4.88 (`package.json` line 3)  
**Scope:** Plain Node/Express + Electron app, SQLite (`better-sqlite3`), renderer JavaScript.  
**Mode:** READ-ONLY. No source code, schema, configuration, or live database record was changed.

**Method:**
- Inspected schema, operations modules, IPC/API routes, UI forms, print/PDF templates, import/export, backup/restore, auth/roles and reports.
- Queried the live database read-only and ran a small behavioral probe against a `/tmp` snapshot of the live database only.
- Checked Nepal legal sources on the web. Legal status of Procedure 2082 commencement remains an open item (see Section 6).

---

# 1. Executive Summary

## Readiness score

**Weighted compliance readiness: 36%.** Checklist raw completion (equal weight) is 43% (22 PASS, 30 PARTIAL, 30 MISSING, 4 RISK, 0 N/A out of 86 items).

**Scoring method:** PASS = 1, PARTIAL = 0.5, MISSING = 0, RISK = 0. Sections are weighted so legal/billing blockers are not hidden by strong operational features:

| Area | Weight | Section score |
|---|---:|---:|
| Section 1 — IRD electronic billing & security | 45% | 25.0% |
| Section 2 — Double-entry accounting & statements | 20% | 55.0% |
| Section 3 — Nepal tax & IRD registers | 15% | 16.7% |
| Section 4 — Dairy operations & inventory | 10% | 77.8% |
| Section 5 — Fixed assets, payroll, documentation | 10% | 34.6% |
| **Weighted total** | **100%** | **36.0%** |

The weighted score is low mainly because the statutory invoice/receipt lifecycle, tax invoice content, QR/CBMS integration and audit-trail controls are missing or weak. The operational dairy, FIFO stock, bank centre and P&L features are comparatively strong.

## Status counts

| PASS | PARTIAL | MISSING | RISK | NOT APPLICABLE | Total |
|---:|---:|---:|---:|---:|---:|
| 22 | 30 | 30 | 4 | 0 | 86 |

## Top five critical legal and audit blockers

1. **Issued invoices and receipts can be edited or permanently deleted.** `saveSale` updates issued invoices (including changing `invoice_no`); `deleteSale` hard-deletes the sale and its lines (`shared/operations/sales.js` lines 216–466, 431–466). `deletePayment` hard-deletes a receipt/payment (`shared/operations/payments.js` lines 352–399). There is no cancel/void workflow with reason, approver, timestamp or retained document. UI exposes Edit and Delete to operators (`renderer/js/sales.js` lines 92–93, 617–635; routes `server.js` lines 1328, 1334).
2. **Sequential numbering is not enforced end-to-end.** Auto numbers are per fiscal year and duplicate-checked (`sales.js` lines 31–110), but a user can type any number (`MANUAL-999` accepted), change it on edit (`MANUAL-998` accepted), delete the invoice, and reuse the same number (`REUSE-1` accepted twice). There is no missing-number detection/reconciliation report. Cash receipts have **no receipt number field, sequence, duplicate check or receipt register** at all (`schema.sql` lines 360–388; `payments.js` lines 43–113).
3. **Audit trail is not immutable or complete.** `audit_log` has no database triggers preventing UPDATE/DELETE (probe: 0 triggers); `logAudit` swallows errors ("non-fatal", `audit.js` lines 63–70); `deletePayment` writes no audit row; Excel/CSV imports write rows without per-row audit rows (`shared/excel-import.js`, `import-excel.js`; CSV logs only one summary row at `shared/data-csv.js` line 505). Old/new values can be changed by anyone with DB access.
4. **Tax invoice / IRD electronic billing is not implemented.** Sales and purchases hard-code `tax: 0` in the forms (`renderer/js/sales.js` line 497, `renderer/js/purchases.js` line 460, `renderer/js/invoice_generator.js` line 460). There is no VAT rate/taxable/exempt split, buyer registration number requirement, amount-in-words on the normal sale print/PDF, original/copy/reprint control, QR payload, CBMS sync, offline queue or visible sync status. Normal sale print is headed `SALE INVOICE` (`renderer/js/sales.js` line 657) and the separate generator is headed `TAX INVOICE` without tax/VAT lines (`renderer/js/invoice_generator.js` lines 321, 393, 617).
5. **Accounting and statutory reporting controls are incomplete.** `ledger_entries` is a party-wise table with no balanced journal table, no chart-of-accounts table/UI and no service/database rule that total debit equals total credit (`schema.sql` lines 304–320; `shared/operations/accounting.js` hard-coded account constants around line 88). There is no Trial Balance, no full formal Balance Sheet or Cash Flow Statement screen, no credit/debit note register, no VAT/TDS registers, no fixed-asset/depreciation register. Backups are plain SQLite copies (`shared/operations/backup.js` lines 46–90), not encrypted. Excel/CSV import can clear or replace transactional tables (`shared/excel-import.js` around line 3281; `import-excel.js` around line 262; `shared/data-csv.js` uses `INSERT OR REPLACE`).

## Suitability

- **Suitable for internal record keeping and dairy operations only with compensating manual controls.** The app has practical milk procurement, product/stock, FIFO lot costing, production batch, bank centre, party ledger, P&L, ageing and backup/export features.
- **Not suitable as a statutory tax-invoice / IRD electronic-billing system in its current state.** The issued-document lifecycle, receipt numbering, tax invoice content, audit trail and statutory registers need remediation.
- **Professional confirmation is required** on: whether Procedure 2082 applies and its commencement date; the business's VAT registration status and tax treatment of dairy products; Companies Act / NFRS for SMEs applicability; and the applicable income year for the Rs 50,000 cash-payment rule.

---

# 2. Detailed Compliance Checklist

Evidence references are file/function/line from the inspected repository. "RISK" means implemented in a way that undermines the requirement.

## Section 1 — IRD Electronic Billing and Security (20 items)

| # | Requirement | Status | Evidence: File / Function / Line | Gap / Fix Needed |
|---:|---|---|---|---|
| 1 | Relational database integrity | PARTIAL | SQLite with foreign keys `database/schema.sql` lines 54–55; transactions in `sales.js` 221, 432, `payments.js` 68, 367; live DB read-only checked | No DB triggers or immutability constraints; imports may delete/overwrite rows; direct DB edits are not blocked |
| 2 | Issued invoice zero-edit and zero-delete | RISK | `shared/operations/sales.js` `saveSale` 216–429 updates issued sales; `deleteSale` 431–466 hard-deletes; probe confirmed edit and delete; routes `server.js` 1328, 1334; UI `renderer/js/sales.js` 92–93, 617–635 | Add issue/finalise status, block edits after issue, replace delete with approved cancel/void or credit note |
| 3 | Sequential invoice numbering and fiscal-year segregation | RISK | `sales.js` `fiscalYearOf` 36–46, `takeInvoiceNo` 65–76, `_resolveInvoiceNo` 99–113, format `INV-2083-00001`; probe: blank number auto-assigned, but `MANUAL-999` accepted and edited to `MANUAL-998` | Make numbering mandatory server-side; reject arbitrary numbers for official invoices; prevent number edits after issue; include outlet/fiscal-year structure |
| 4 | Missing invoice/receipt number detection and reconciliation | MISSING | Repository search found no missing-number report/dashboard or exception table; no receipt sequence at all | Implement gap detection by fiscal year/outlet, exception review, printable reconciliation report |
| 5 | Cancellation and void reason records | MISSING | No cancel/void action or reason fields for sales/payments; `deleteSale` and `deletePayment` delete rows. Only PDC has `cancel_date`/`cancel_reason` (`schema.sql` 484–485) | Add cancellation document with original number/date, reason category, free-text for Other, user, approver, timestamp, reversal reference, status |
| 6 | Immutable audit trail | PARTIAL | `shared/operations/audit.js` 36–72; `audit_log` table `schema.sql` 991–1003; sales/payments update/create logged; no triggers (`sqlite_master` trigger count = 0); `logAudit` catches failure at 67–70 | Make audit append-only at DB/app layer; log every delete and import; fail closed or queue if logging fails; capture user, before/after, reason |
| 7 | First-print Original and later Copy of Original | MISSING | No print counter/original/copy logic; `renderer/js/sales.js` 642–708 (heading at 657) prints plain invoice each time; search for reprint/copy/original found none | Add print sequence, "ORIGINAL" first print and "COPY OF ORIGINAL" later prints, stored print history |
| 8 | Reprint counter and reprint history | MISSING | No print/reprint table or field; `renderer/js/sales.js` `printSale` 642, `exportSalePDF` 712 | Store reprint count, user, timestamp, reason |
| 9 | Seller PAN and buyer PAN fields | PARTIAL | Seller `settings.business_pan` (`schema.sql` 786), party `pan_vat` (`schema.sql` 67), shown in `invoice_generator.js` 319, 392; buyer PAN only in party dropdown label at line 78, not printed in preview/print body; validation only max length 50 (`shared/validate.js` 120) | Validate PAN format/checksum; store seller/buyer PAN snapshot on invoice; print buyer PAN/address and registration number when required |
| 10 | Sequential bill number and BS/AD dates | PARTIAL | BS date required/validated (`sales.js` 218–219; `shared/bs-calendar.js`); invoice preview prints BS date (`invoice_generator.js` 325, 397); sequence partly implemented | Need reliable sequence plus AD date printed where required; no separate AD date/issue timestamp on document |
| 11 | Itemized product lines and totals | PASS | `sales_items` `schema.sql` 244–258; server recalculates amounts/totals `sales.js` 237–255; print line table `sales.js` 668–685; `invoice_generator.js` 330–354 | Add tax/VAT columns when applicable; keep server-side calculation |
| 12 | Amount in words | PARTIAL | Present in invoice generator preview/print `invoice_generator.js` 358, 416; absent from normal `printSale`/PDF `sales.js` 642–780 | Print amount in words on every official invoice/PDF |
| 13 | Issuer identity and timestamp | PARTIAL | `created_by` exists in schema `sales` 225, but insert/update SQL in `sales.js` 314–315, 370–371 does not write it; audit new-values include caller (`sales.js` 423, 466; server sets `created_by` at 1328); print shows print-time date only `sales.js` 707 | Persist issuer user on invoice; print issuer and issue date/time; separate print time from issue time |
| 14 | Applicable VAT separation, including 13% where taxable | MISSING | `sales.tax`/`purchases.tax` generic columns `schema.sql` 217, 270; sale forms submit `tax: 0` (`renderer/js/sales.js` 497, `renderer/js/purchases.js` 460, `invoice_generator.js` 460); no VAT rate/taxable/exempt fields or VAT report found | Add VAT registration settings, product tax category, rate, taxable/exempt breakdown, VAT amount, input VAT and tax-period reports |
| 15 | QR code data payload | MISSING | No QR code generation/payload in invoice code (search found only QR payment references, not invoice QR) | Generate dynamic QR payload with seller PAN, invoice no/date, buyer PAN if available, total, tax, IRD verification link if applicable |
| 16 | CBMS integration and synchronization readiness | MISSING | No CBMS/IRD client, API config, sync queue or status fields in repository search | Add CBMS integration and status per invoice where applicable; confirm category with IRD |
| 17 | Offline queueing, if applicable | MISSING | No offline invoice queue or sync state for invoices; only mobile read-only mirror `sync_state` table `schema.sql` 764–774 | Determine if offline issuance is permitted; if applicable implement controlled queue and sync status |
| 18 | Visible synchronization status per invoice | MISSING | No invoice sync status field or UI badge in `sales` schema/UI | Add per-invoice sync state and error visibility |
| 19 | Encrypted backup and recovery | PARTIAL | Backup/restore/verify exists: `shared/operations/backup.js` 46–90, 180–225; `server.js` 2537–2665; main `.dab` save/restore `main.js` 1974–1985, 2197–2220; DB backups are plain SQLite copies; only SMTP/WhatsApp secrets encrypted (`shared/secret-store.js`) | Encrypt backups at rest (or document controlled storage), test restore, protect backup keys; log restore in audit trail |
| 20 | Auditor-friendly PDF, Excel and CSV exports | PARTIAL | Exports: monthly report `shared/export-monthly-report.js`; daily account, ageing, purchase vs sales, bank statement; CSV `shared/data-csv.js`; audit log print/PDF `renderer/js/audit_log.js` 133–134, 265–284 | Add statutory sales/purchase/VAT registers, numbering reconciliation, complete audit-log export with immutable evidence |

## Section 2 — Double-Entry Accounting and Financial Statements (20 items)

| # | Requirement | Status | Evidence: File / Function / Line | Gap / Fix Needed |
|---:|---|---|---|---|
| 1 | Structured Chart of Accounts | PARTIAL | Hard-coded account constants/mapping in `shared/operations/accounting.js` around line 88; no chart-of-accounts table in `database/schema.sql` | Add COA master with account codes/types and map postings to it |
| 2 | Assets, liabilities, equity, revenue, expenses | PARTIAL | Monthly report closing balances cover cash, bank, inventory, receivables, payables, advances, loans, prepaid rent (`monthly_report.js` 394–534, 700–749); `partner_capital` `schema.sql` 715–732; P&L heads `financial_reports.js` | Formal classified Balance Sheet and equity roll-forward missing; complete mapping needed |
| 3 | Raw milk procurement and dairy product sub-ledgers | PASS | `milk_collections` `schema.sql` 322–358; `shared/operations/milk.js` save/list; products `schema.sql` 122–150; stock and FIFO lots 631–690; milk lot flows `production_costing.js` | Keep milk can/crate tracking separate (missing below) |
| 4 | Double-entry accounting enforcement | RISK | `ledger_entries` `schema.sql` 304–320 stores party debit/credit rows; `sales.js` posts one party ledger row (341–343, 398–400); `payments.js` posts one or two tagged rows (150–200); no balanced journal table/constraint | Implement journal header/lines with mandatory debit=credit and post all modules through it |
| 5 | Total debit equals total credit at service/database layer | MISSING | No journal-level balance check or constraint; `ledger_entries` has debit/credit columns but no equality rule; probe found 0 DB triggers | Enforce balanced postings at DB/service layer; add trial-balance control |
| 6 | Journal Vouchers | MISSING | No journal voucher module/table/route in operations list or schema | Add JV with number, date, narration, balanced lines, attachment/reference, approval |
| 7 | Payment Vouchers | PARTIAL | `payments` table and `shared/operations/payments.js`; transaction types; no voucher number/series/print template | Add payment voucher number and printable voucher; link source documents |
| 8 | Receipt Vouchers | PARTIAL | Receipts are `payments.type='receipt'` (`payments.js` 87–110); no receipt number/voucher print in schema/UI (see sequential table) | Add sequential receipt voucher and print/register |
| 9 | Contra Vouchers | PARTIAL | Bank transfers/own-account transfers exist (`bank_centre.js` reports transfers, lines 672–692; `/api/bank/transfer` `server.js` 1874); no contra voucher document/number | Add contra voucher with paired legs and numbering |
| 10 | General Ledger | PARTIAL | `shared/operations/company_ledger.js` `getCompanyLedger` classified company ledger; screen `company-ledger`; comments line 30 say it is not a substitute for Balance Sheet | Add true GL by account with opening/closing balances and drill-down |
| 11 | Party sub-ledgers | PASS | `shared/operations/parties.js` `getPartyLedger` 183; `shared/operations/party_ledger.js`; party statements UI | Add ledger lock/period close and audit trail for adjustments |
| 12 | Cash Book | PASS | Daily account/cash collection `shared/operations/cash.js`; daybook `reports.js` 86; denomination counts; petty cash | Add closing/locking and receipt-level numbering |
| 13 | Bank Book | PASS | `bank_transactions` `schema.sql` 414–444; bank module `shared/operations/bank.js`; bank centre | Enforce unique reference/statement import controls |
| 14 | Bank Reconciliation Statement | PASS | `shared/operations/bank_centre.js` reconciliation report 574–627, `reconcile` around 867–997; route `/api/bank/reconcile` `server.js` 1877 | Keep reconciliation evidence/approval and lock reconciled rows |
| 15 | Trial Balance | MISSING | No trial-balance operation/route/screen found (names list and search; only report-lang label at `renderer/js/report-lang.js` 245) | Build trial balance from COA/journal |
| 16 | Profit and Loss Statement | PASS | `shared/operations/financial_reports.js` `getProfitLoss` 44, `getProfitLossByMonth` 259; `/api/reports/profit-loss` `server.js` 1510; `page-profit-loss` | Add statutory schedule/annex mapping as needed |
| 17 | Balance Sheet | PARTIAL | Monthly report closing balances `monthly_report.js` 394–534, 700–749; no formal full classified Balance Sheet route/screen | Build formal Balance Sheet with assets/liabilities/equity and retained earnings |
| 18 | Cash Flow Statement | PARTIAL | Cash/bank movement and cash-bank details in monthly report (`monthly_report.js` 398–534, 864–885); no formal operating/investing/financing Cash Flow Statement | Add formal cash flow statement with reconciliation to cash/bank |
| 19 | Voucher sequence integrity | PARTIAL | Sales `INV-FY-#####` sequence `sales.js` 65–76; petty cash `voucher_no` free text (`schema.sql` 833); purchase `bill_no` required but not sequenced/unique (`purchases.js` 55–70; `schema.sql` 262); payments have no voucher no | Add controlled numbering for all voucher types with gap/duplicate reports |
| 20 | Prevention of duplicate accounting postings | PARTIAL | Payments settlement/reversal `payments.js` 205–240; bank standalone rule `payments.js` 88–112; Excel import deletes/rebuilds and can create duplicates (`shared/excel-import.js` 3281; `import-excel.js` 262) | Add idempotency keys for imports and all postings; prevent repeated imports |

## Section 3 — Nepal Tax and IRD Registers (15 items)

| # | Requirement | Status | Evidence: File / Function / Line | Gap / Fix Needed |
|---:|---|---|---|---|
| 1 | BS and AD dual-date support | PARTIAL | BS dates stored/validated across app (`shared/bs-calendar.js`; `shared/validate.js`; `schema.sql` date fields); AD conversion available for Excel/export; UI and invoice print mainly show BS date; no AD field on transaction | Add consistent BS and AD display/storage on documents and statutory reports |
| 2 | Purchase Book and applicable Schedule 8 format | PARTIAL | Purchase register exists (`/api/reports/purchase-register` `server.js` 2480; purchase module `purchases.js`); no VAT/Schedule 8 columns or format | Add tax invoice fields, VAT summary and Schedule 8 export where applicable |
| 3 | Sales Book | PARTIAL | Sales register (`/api/reports/sales-register` `server.js` 2476) and sales module; no statutory tax sales book format | Add tax sales book with invoice date, buyer PAN, VAT/exempt split, returns |
| 4 | Sales invoice sequence | RISK | Auto sequence for new `INV-` numbers; manual arbitrary/edit/delete/reuse accepted (probe; `sales.js` 99–113, 431–466); partial unique index only for `INV-####-#####` format (`shared/db.js` 1251–1256) | Enforce mandatory sequence, block edits/reuse, add gap report |
| 5 | Sales and purchase return registers | MISSING | No sales return/purchase return module or register; `sales.js` rejects non-positive qty (`sales.js` 240), so returns cannot be entered as negative lines through service; Excel import notes negative qty but no approval/register | Add return documents with original invoice link, reason, credit/debit note, tax effect |
| 6 | Credit notes and debit notes | MISSING | No credit/debit note table, sequence, route or print template found | Implement per VAT Rules Rule 20 with numbering, original invoice/date, reason, tax amount, monthly record |
| 7 | Annex 13 party-wise annual summaries | MISSING | No Annex 13 report or annual party summary by VAT transaction found | Add party-wise annual purchase/sales summary export |
| 8 | VAT-exempt and taxable dairy product classification | MISSING | `products` has no tax category/rate field (`schema.sql` 122–150); no VAT classification UI | Add tax category per product and validation/reporting |
| 9 | Input VAT treatment | MISSING | Purchase `tax` generic column only; forms submit `tax: 0` (`renderer/js/purchases.js` 460); no input VAT ledger/claim report | Add input VAT account, eligible/blocked tracking and return reconciliation |
| 10 | TDS calculations and records | MISSING | No TDS fields/tables/rates in schema; salary has generic `deduction` only (`schema.sql` 914–936; `salary.js` 44–85) | Add TDS sections, thresholds/rates, ledger and certificates |
| 11 | E-TDS export | MISSING | No E-TDS file/export function found | Add E-TDS export in current IRD format after TDS module exists |
| 12 | Cash transaction threshold alerts | MISSING | Search for 50000/cash limit/threshold found no transaction-level warning in `shared/operations` or renderer | Add configurable warning for single cash payment/receipt above Rs 50,000 with exceptions/override note; treat as tax-deduction control under Income Tax Act s.21(2), not blanket ban |
| 13 | PAN validation and storage | PARTIAL | `parties.pan_vat` `schema.sql` 67; `shared/validate.js` 120 only checks length <=50; no format check/checksum; no buyer PAN stored on invoice | Add PAN validation, optional registration number field, snapshot on invoice |
| 14 | Tax invoice print and export | PARTIAL | `renderer/js/invoice_generator.js` 321, 393, 617 prints "TAX INVOICE" with seller PAN and amount in words; no tax/VAT lines, buyer PAN body, QR, original/copy/reprint; normal `printSale` prints "SALE INVOICE" without PAN/tax/VAT (`renderer/js/sales.js` 642–708) | Build compliant tax invoice template with required fields, VAT/tax break-up, original/copy marking, QR and reprint control |
| 15 | Tax-period reporting and reconciliation | MISSING | Reports are date/month P&L/registers; no VAT/tax period return, purchase/sales VAT reconciliation or filing lock found | Add tax period filters, VAT return summary, reconciliation to ledgers and exports |

## Section 4 — Dairy Operations and Inventory (18 items)

| # | Requirement | Status | Evidence: File / Function / Line | Gap / Fix Needed |
|---:|---|---|---|---|
| 1 | Daily milk procurement | PASS | `milk_collections` `schema.sql` 322–358; `shared/operations/milk.js` `saveMilkCollection` 98; milk screen/routes | Add signed collection sheet/attachment reference |
| 2 | Supplier/farmer records | PASS | Parties table with farmer type `schema.sql` 60–88; `shared/operations/parties.js`; farmer operations `farmer.js` | Validate farmer identity/PAN/bank details where needed |
| 3 | Morning and evening shifts | PASS | `shift CHECK IN ('morning','evening','combined')` `schema.sql` 341; used in `milk.js` 101, 179 | Keep shift close/lock controls |
| 4 | Milk quantity and unit consistency | PASS | Quantity/liters fields `schema.sql` 331; unit conversion `shared/operations/unit_conversion.js`; `milk.js` validates amount = rate × quantity 134–145 | Add milk can/crate reconciliation |
| 5 | Fat and SNF records | PASS | `fat_percent`, `snf_percent`, CLR, adulteration test `schema.sql` 332–336; validation `milk.js` 139–142 | Add lab result linkage/approval |
| 6 | Rate calculations | PASS | Rate chart `schema.sql` 166–185; `shared/operations/rates.js`; `milk.js` resolves rate/formula/fat-SNF multipliers 110–130; override reason field `schema.sql` 348; `milk.js` 103, 129 | Lock approved rates by period |
| 7 | Deductions and advances | PARTIAL | Advances/loans in `payments.js` (transaction types, 10–19); salary advance `salary_records`; farmer bulk payout `farmer.js` 42–93; no explicit milk-bill deduction lines per collection | Add deduction types linked to collection/payout and farmer statement |
| 8 | Farmer payout summaries | PASS | `shared/operations/farmer.js` `getFarmerOutstanding` 13, `bulkPayFarmers` 42; `/api/farmer/bulk-pay` route `server.js` 1464; UI `farmer_payment.js` | Print signed payout sheet/voucher |
| 9 | Self-prepared purchase vouchers | PARTIAL | Purchases module `shared/operations/purchases.js` save/list; `bill_no` required; no statutory self-prepared voucher print/signature | Add printable purchase voucher with supplier/date/items/approval |
| 10 | Production batch and BOM records | PARTIAL | `production_batches`, `production_inputs`, `production_outputs` `schema.sql` 524–628; `production_costing.js` saves inputs/outputs; yield standards `yield_standards` 584–592 | No separate BOM master; add BOM/recipe standard per product |
| 11 | Raw material to finished product conversion | PASS | `production_costing.js` consumes milk/product lots and creates outputs around 384–451; FIFO consumption 117–146 | Keep batch approval/lock |
| 12 | Process loss and evaporation | PARTIAL | `wastage_records` `schema.sql` 694–710; yield variance in production costing 445–451; no explicit evaporation/process-loss category or expected-loss formula | Add separate process loss/evaporation reason and standard loss % |
| 13 | Spoilage and expiry records | PARTIAL | `stock_lots.expires_date` `schema.sql` 666; `wastage_records` 694–710; `production_costing.js` wastage logging around 738–791 | Add expiry alerts and spoilage approval workflow |
| 14 | Opening + In − Out − Wastage = Closing stock | PASS | `stock_movements` `schema.sql` 187–203; stock service; integrity doctor/test checks; monthly inventory reconciliation `monthly_report.js` 855–861 | Keep period lock to prevent back-dated silent changes |
| 15 | FIFO stock valuation | PASS | `milk_lots` 631–647, `stock_lots` 654–671, `lot_consumptions` 676–690; `production_costing.js` `consumeFIFO` 117–146; sales lot costing `sales.js` 354–366 | Document valuation for opening/pre-cutover stock |
| 16 | Batch and expiry tracking | PASS | `stock_lots.batch_id`, `expires_date` `schema.sql` 654–670; production batch tables; wastage linked to lots `schema.sql` 710 | Add batch traceability report/recall view |
| 17 | Milk can and crate returnable asset tracking | MISSING | No can/crate/returnable container table or fields in schema/operations search | Add returnable asset register, issue/return, deposit and aging |
| 18 | Production and stock audit trail | PARTIAL | `stock_movements`, lot consumptions, `logAudit` in `production.js` 103–165 and `production_costing.js`; reversal rows on edit/delete; no immutable append-only trail | Make production/stock edits reversible documents with approval; lock audit log |

## Section 5 — Fixed Assets, Payroll and Documentation (13 items)

| # | Requirement | Status | Evidence: File / Function / Line | Gap / Fix Needed |
|---:|---|---|---|---|
| 1 | Fixed Asset Register | MISSING | No fixed asset table/module found in schema/operations; only glossary mention in `renderer/js/user_manual.js` 1032 | Add asset class, purchase date, cost, location, custodian, disposal |
| 2 | Applicable Income Tax depreciation pools | MISSING | No depreciation/pool fields or calculation code found | Add pool/category and depreciation per Income Tax Act/Rules |
| 3 | Depreciation schedule | MISSING | No depreciation schedule/report found | Generate schedule and post depreciation journal |
| 4 | Employee payroll | PASS | `employees`, `salary_records` `schema.sql` 901–937; `shared/operations/salary.js` 14–103; `renderer/js/salary.js` | Add payroll approval/lock and payslip document |
| 5 | Basic salary and allowances | PASS | `basic_salary`, `allowance`, `advance`, `deduction`, `net_salary` `schema.sql` 920–925; net calculation `salary.js` 57–58 | Store earning/deduction components by type |
| 6 | SSF/PF/CIT deductions, where applicable | MISSING | Only generic `deduction` text/number field in `salary_records`; no SSF/PF/CIT fields, rates, employer share or contribution register | Add statutory contribution setup, employee/employer share and returns |
| 7 | Salary TDS | MISSING | Payroll save has generic deduction only (`salary.js` 44–85); no TDS tax slabs/calculation/certificate | Add salary TDS calculation and records |
| 8 | Receivable aging | PASS | `shared/operations/ageing.js` `getAgeingReport` 212, `getAgeingPartyDetail` 316; `/api/reports/ageing` `server.js` 1494; UI `ageing` | Add statement confirmations/attachments |
| 9 | Payable aging | PASS | Same `ageing.js` service and report route; party ledger balances include supplier payables | Add supplier statement/confirmation workflow |
| 10 | Source document attachments | MISSING | No attachment/document path table or upload fields in schema/operations search | Add document attachment store with link to voucher/invoice |
| 11 | Scanned bills and bank slips | MISSING | No scan/upload/attachment fields in purchases, payments, bank or expenses tables | Add scanned document upload and verification status |
| 12 | Signed milk collection sheets | MISSING | Milk collection has notes only (`schema.sql` 345); no attachment/signature reference | Add collection sheet reference/signature/photo attachment |
| 13 | Voucher-to-document references | PARTIAL | `payments.reference_type/reference_id` links payments to sale/purchase/expense/milk collection (`payments.js` 87–110, 205–240); `ledger_entries.reference_type/reference_id`; no document attachment and references are string/free-form | Enforce structured foreign references and store source document link |

---

# 3. Critical Sequential Billing Audit

## Sales invoice vs cash receipt controls

| Control | Sales Invoice | Cash Receipt | Evidence | Risk |
|---|---|---|---|---|
| Mandatory number | PARTIAL — blank number gets server `INV-FY-#####`; typed arbitrary number accepted | MISSING — no `receipt_no` column/field; only payment `id`/generic reference | `sales.js` 65–113; `schema.sql` 360–388; `payments.js` 43–113; Excel sync synthesizes "Receipt No" from reference (`shared/excel-sync.js` 221–260) | Receipts cannot be traced to a pre-numbered receipt book |
| Sequential numbering | PARTIAL — auto `INV-2083-00001` increments per FY; manual numbers can jump sequence; no numbering for imported `BILL-` docs | MISSING — no receipt sequence table | `sales.js` 31–76; probe; `schema.sql` no payment sequence | Gaps and unexplained series |
| Fiscal-year segregation | PASS for auto numbers (month >=4 uses BS year; else year−1); manual numbers bypass | MISSING | `sales.js` `fiscalYearOf` 36–46 | Receipts cannot be segregated by FY |
| Duplicate prevention | PARTIAL — service rejects duplicate existing invoice number; partial DB unique index only for `INV-####-#####`; legacy `BILL-` duplicates exist | MISSING — two identical receipts saved successfully in probe | `sales.js` 99–113; `shared/db.js` 1251–1256; probe; live DB has 4 duplicate `BILL-` numbers | Duplicate official receipts/invoices |
| Missing number detection | MISSING — no gap/reconciliation report; deleting a row leaves no exception record | MISSING | Repository search; no exception table | Missing numbers can go unnoticed |
| Cancellation reason | MISSING — no cancel; only hard delete; delete audit has old values but no reason/approver | MISSING — no cancel; only hard delete | `sales.js` 431–466; `payments.js` 352–399 | Cannot prove why an issued document disappeared |
| Original record retention | RISK — `DELETE FROM sales` physically removes invoice; lines cascade; stock/ledger reversed | RISK — `DELETE FROM payments` physically removes receipt; ledger deleted | `sales.js` 310, 459; `payments.js` 388; probe confirmed deletion; UI `sales.js` 617–635 | Issued documents can vanish; numbered history is not retained |
| No number reuse | RISK — edit changes invoice number; delete frees manual number and probe reused `REUSE-1`; generated sequence itself does not roll back, but old/deleted business number can be recreated by typing | MISSING — no receipt number exists | Probe (`MANUAL-999` → `MANUAL-998`; `REUSE-1` twice); `sales.js` 99–113 | Number history can be rewritten |
| Audit trail | PARTIAL — create/update/delete `logAudit` in `sales.js` 423, 466, 460; non-fatal; no immutable DB guard; import bypass | PARTIAL/RISK — create/update logged (`payments.js` 110, 447); delete not logged (probe: 0 delete audit rows); `logAudit` non-fatal | `audit.js` 63–70; `payments.js` 352–399; probe | Audit trail can be incomplete or altered |
| Reconciliation report | MISSING | MISSING | No invoice/receipt sequence reconciliation report found | Auditor cannot reconcile document series to ledgers |

## Direct answer: can the app silently issue, skip, delete or reuse bill numbers?

- **Issue a blank number:** No for new sales — server assigns the next sequence number if blank. However, the user can type an arbitrary number, and a printed preview can show a typed number before/without server validation.
- **Skip a number:** Yes — typing a manual number bypasses the sequence; no exception is raised.
- **Delete an issued invoice/receipt:** Yes — operator-level hard delete is available; no cancel reason/approval is required. Payment delete leaves no audit row.
- **Reuse a number:** Yes — after deleting a manually numbered sale, the same number can be saved again; an issued sale's number can also be changed on edit.
- **Duplicate an existing number:** Blocked by service check for currently stored sales, but not all numbers have a DB-level unique constraint (legacy/imported `BILL-` duplicates exist); receipts have no duplicate-number concept.

---

# 4. Critical Risks Found (locations)

1. **Issued invoice can be edited/deleted without authorization/reason**
   - `shared/operations/sales.js` `saveSale` 216–429 (updates any sale; `invoice_no` change allowed via `_resolveInvoiceNo` 99–113).
   - `shared/operations/sales.js` `deleteSale` 431–466 (`DELETE FROM sales WHERE id = ?` line 459).
   - `server.js` routes 1328–1336 (`requireRole('operator')`).
   - `renderer/js/sales.js` 92–93 (Edit/Delete buttons), 617–635 (delete UI).
2. **Number sequence bypass/gap/reuse**
   - `shared/operations/sales.js` `_resolveInvoiceNo` 99–113; `takeInvoiceNo` 65–76; probe accepted `MANUAL-999`, edit to `MANUAL-998`, and reuse `REUSE-1`.
   - `shared/db.js` 1251–1256 partial unique index only for `INV-####-#####`; live DB has duplicate `BILL-6458`, `BILL-6557`, `BILL-7980`, `BILL-9361`.
3. **Cash receipt identity and deletion**
   - `database/schema.sql` `payments` 360–388 (no receipt_no, no sequence).
   - `shared/operations/payments.js` `deletePayment` 352–399 (physical delete, no `logAudit` call; probe confirmed 0 payment delete audit rows).
   - `shared/operations/payments.js` `savePayment` 43–113 (identical receipts accepted; probe created IDs 21644 and 21645).
4. **Audit log can be altered/lost**
   - `database/schema.sql` 991–1003 (`audit_log` ordinary table, no triggers; probe 0 triggers).
   - `shared/operations/audit.js` 63–70 catches insert error and continues.
   - `shared/excel-import.js` / `import-excel.js` no per-row `logAudit`; imports can delete all transactional rows (`shared/excel-import.js` around 3281; `import-excel.js` around 262); `shared/data-csv.js` uses `INSERT OR REPLACE` and logs only one summary row (line 505).
5. **Tax invoices and IRD electronic billing missing**
   - Forms force tax 0: `renderer/js/sales.js` 497, `renderer/js/purchases.js` 460, `renderer/js/invoice_generator.js` 460.
   - Normal print "SALE INVOICE": `renderer/js/sales.js` 642–708; generator "TAX INVOICE": `renderer/js/invoice_generator.js` 321, 393, 617; no VAT lines, buyer PAN body, QR, CBMS, offline queue, original/copy/reprint logic.
6. **Cancellation/void and legal reversal documents missing**
   - No sales/payment cancellation fields or workflow; only PDC has cancellation reason (`database/schema.sql` 484–485; `shared/operations/pdc.js` cancellation around 1087–1122).
   - No credit/debit note or return register found.
7. **Accounting entries not enforced as balanced double-entry**
   - `ledger_entries` `database/schema.sql` 304–320 (party sub-ledger only); `shared/operations/sales.js` one-sided party entry 341–343/398–400; `shared/operations/payments.js` 145–200 manually posts tagged legs; no balance constraint/journal table.
8. **Transaction imports can overwrite or duplicate postings**
   - `shared/excel-import.js` deletes/rebuilds tables around 3281; `import-excel.js` clears tables around 262; `shared/data-csv.js` `INSERT OR REPLACE` lines 79–255; no per-row audit/idempotency key.
9. **Backup/restore data protection**
   - `shared/operations/backup.js` 46–90 copies database plain; restore 180–225 replaces live DB with only pre-restore file copy; `main.js` 1974–1985 `.dab` is SQLite snapshot; no encryption of DB backup, no restore audit record found.
10. **Tax reports can differ from source records**
    - No VAT/TDS/Annex/Schedule 8/credit-note registers; tax hard-coded zero; `settings.tax_rate` default `'0'` (`database/schema.sql` 787); P&L and registers exist but no statutory tax reconciliation.

---

# 5. Prioritized Remediation Roadmap

## Phase 1 — Mandatory legal and IRD blockers

1. Introduce an **invoice lifecycle** (`draft` vs `issued` vs `cancelled`), issue number at finalise, block all edits/deletes after issue, and replace hard delete with cancel/void or credit note with original link, reason, approver, user, timestamp and reversal reference.
2. Make **sequential numbering server-only** for sales invoices and **new sequential receipt numbers** for collections/payments. Add fiscal-year and outlet handling, duplicate rejection at DB level for official series, no number change after issue, no reuse after cancel/delete, and a gap/duplicate reconciliation dashboard with printable export.
3. Make the **audit trail append-only**: DB triggers/permissions, log all deletes/imports/cancels/restores, fail or queue when logging fails, record user/reason/before-after.
4. Build a **compliant tax invoice template**: seller/buyer name/address/PAN, invoice number and BS/AD date, line items, discount, taxable/exempt/VAT break-up, total, amount in words, issuer/timestamp, original first print and "Copy of Original" reprint with counter; dynamic QR and CBMS readiness; add original/copy and reprint history.
5. Confirm applicability with IRD/qualified Nepal tax professional. If the business is in the mandatory category, implement QR/CBMS integration and offline/sync status before using the app for official tax invoices.

## Phase 2 — Accounting, audit and tax reporting

1. Add **Chart of Accounts + Journal Voucher table** with mandatory balanced debits/credits; post every module through it; add Trial Balance, formal Balance Sheet, formal Cash Flow Statement, and running control checks.
2. Add **credit/debit notes and sales/purchase return registers**; statutory Sales Book, Purchase Book/Schedule 8, VAT-exempt/taxable product classification, input VAT treatment, Annex 13 party annual summary and tax-period VAT reconciliation.
3. Add **PAN validation**, buyer PAN snapshot, **TDS** (including salary TDS), SSF/PF/CIT where applicable, E-TDS export, and configurable **Rs 50,000 single cash payment** warning with exception notes (tax-deduction control per Income Tax Act s.21(2)).
4. Add **receipt/payment/contra voucher numbering and print templates**, structured document links and source attachments.
5. Add **encrypted backups**, restore audit logging, import idempotency and period locks.

## Phase 3 — Dairy operations and additional controls

1. Add returnable **milk can/crate** asset register and reconciliation.
2. Add **BOM/recipe master**, explicit evaporation/process-loss categories, expiry alerts and spoilage approval.
3. Add **Fixed Asset Register**, Income Tax depreciation pools and depreciation schedule.
4. Add source-document attachments: scanned bills, bank slips, signed milk collection sheets, voucher references.
5. Add supplier/customer statement confirmations and period close/approval controls.

---

# 6. Evidence and Legal References

**Legal verification date:** 2026-12-25. Sources below are from web research; exact applicability to this business needs confirmation by a Nepal tax professional. Do not treat every recommended internal control as a statutory mandate.

| Requirement / issue | Legal source and provision (as verified) | Type | Official source |
|---|---|---|---|
| Electronic invoicing, QR, original/reprint, sequential numbering, cancellation/reverse entry | **Electronic Invoice Procedure, 2082 (विद्युतीय बीजक सम्बन्धी कार्यविधि, २०८२)**, §6.2–6.3 (as summarized from government-hosted PDF; publication 9 March 2026; commencement date not verified) | Mandatory when applicable | [Procedure 2082 PDF](https://giwmscdntwo.gov.np/media/pdf_upload/%E0%A4%B5%E0%A4%BF%E0%A4%A6%E0%A5%8D%E0%A4%AF%E0%A5%81%E0%A4%A4%E0%A5%80%E0%A4%AF%20%E0%A4%AC%E0%A5%80%E0%A4%9C%E0%A4%95%20%E0%A4%B8%E0%A4%AE%E0%A5%8D%E0%A4%AC%E0%A4%A8%E0%A5%8D%E0%A4%A7%E0%A5%80%20%E0%A4%95%E0%A4%BE%E0%A4%B0%E0%A5%8D%E0%A4%AF%E0%A4%B5%E0%A4%BF%E0%A4%A7%E0%A4%BF%2C%20%E0%A5%A8%E0%A5%A6%E0%A5%AE%E0%A5%A2_ab3ktjz.pdf) |
| CBMS linkage at invoice issuance for turnover above Rs 20 crore | IRD notice dated 4 Baisakh 2083 (decision 2082/12/27); VAT Act s.14A(1)–(3) | Category-specific (turnover > Rs 20 crore) | [IRD CBMS notice](https://ird.gov.np/content/13488/cbms-notice-01-04/); [VAT Act 2052](https://ird.gov.np/content/13407/value-added-tax-act--2052--as-amended/) |
| VAT tax invoice content, copies, buyer registration, tax rate/amount | **VAT Act 2052 s.14(1)–(3)**; **VAT Rules 2053 r.17(1)–(2), Schedule 5** | Mandatory for VAT-registered persons subject to exceptions | [VAT Rules 2053 PDF](https://ird.gov.np/public/pdf/1825021765.pdf); [IRD VAT Rules page](https://ird.gov.np/content/13412/value-added-tax-rules--2053--with-twenty-seventh) |
| Credit/debit notes and monthly record | **VAT Rules 2053 r.20(1)–(2)** | Mandatory when credit/debit note issued | [VAT Rules 2053 PDF](https://ird.gov.np/public/pdf/1825021765.pdf) |
| Record retention | **VAT Rules 2053 r.23(1), r.23(7)** (up to six years); **Income Tax Act 2058 s.81(1)–(2)** (generally five years); **Companies Act 2063 s.109(8)** (at least five years) | Mandatory with entity-specific rules | [VAT Rules](https://ird.gov.np/public/pdf/1825021765.pdf); [Income Tax Act PDF](https://www.ird.gov.np/public/pdf/379988550.pdf); [Companies Act page](https://lawcommission.gov.np/content/12157/12157-company-act-2063) |
| Cash payment above Rs 50,000 | **Income Tax Act 2058 s.21(2)** (as amended through Finance Act 2082): person with annual turnover > Rs 20 lakh cannot deduct a single cash payment > Rs 50,000, with exceptions; this is disallowance, not a blanket ban on paying cash | Conditional tax-deduction control | [IRD Income Tax Act page](https://ird.gov.np/content/13405/income-tax-act--2058--as-amended-by/); [Act PDF](https://www.ird.gov.np/public/pdf/379988550.pdf) |
| TDS on employment, service/contract payments | **Income Tax Act 2058 ss.87–90**; Income Tax Rules 2059 (16th amendment page) | Category-specific | [Income Tax Act](https://ird.gov.np/content/13405/income-tax-act--2058--as-amended-by/); [Income Tax Rules](https://ird.gov.np/content/13410/income-tax-rules--2059--with-sixteenth-amendment) |
| Company accounts, double-entry and financial statements | **Companies Act 2063 s.108(1)–(2), s.109** | Mandatory for companies incorporated under the Act | [Companies Act 2063](https://lawcommission.gov.np/content/12157/12157-company-act-2063) |
| NFRS for SMEs / NAS for MEs applicability | ASB notice dated 2082/05/02 amending NFRS for SMEs 2017 §1.11 and NAS for MEs 2018; micro-entity limits include turnover ≤ Rs 200 million, borrowings ≤ Rs 100 million, balance-sheet total ≤ Rs 200 million, fiduciary assets ≤ Rs 100 million | Applicability depends on entity/public accountability; not automatic for every small dairy | [ASB notice](https://asbnepal.gov.np/notices/nas-for-mes-2018-%E0%A4%95%E0%A5%8B--introduction-%E0%A4%95%E0%A5%8B-c-%E0%A4%B0-nfrs-for-smes-2017-%E0%A4%95%E0%A5%8B-section-1-11-%E0%A4%AE%E0%A4%BE-%E0%A4%B8%E0%A4%82%E0%A4%B6%E0%A5%8B%E0%A4%A7%E0%A4%A8-%E0%A4%97%E0%A4%B0%E0%A4%BF%E0%A4%8F%E0%A4%95%E0%A5%8B-%E0%A4%B8%E0%A4%AE%E0%A5%8D%E0%A4%AC%E0%A4%A8%E0%A5%8D%E0%A4%A7%E0%A5%80-%E0%A4%B8%E0%A5%82%E0%A4%9A%E0%A4%A8%E0%A4%BE-[new]-2082-05-02); [ASB NFRS for SMEs](https://asbnepal.gov.np/nfrs-for-sme-2017) |

**Open legal verification items:**
- The controlling commencement notice for Electronic Invoice Procedure 2082 and the current IRD category listing: get written confirmation from IRD before marking e-invoice readiness PASS.
- Whether the dairy is VAT-registered and which products are taxable/exempt in the relevant tax period.
- Applicable income year and Finance Act version for the Rs 50,000 cash-payment rule.
- Entity form (proprietorship/partnership/company) and applicable reporting framework (NFRS for SMEs vs NAS for MEs vs other).

---

# 7. Test Scenarios — Read-Only / Isolated Evidence

The behavioral probe ran against a **`/tmp` snapshot** of the live DB, created via the read-only SQLite backup API. The snapshot was deleted after the test. No live record was changed.

| # | Test scenario | Expected behavior | Actual implementation evidence | Result |
|---:|---|---|---|---|
| 1 | Create sales invoice without bill number | Controlled number or rejection | Probe: blank number accepted and server assigned `INV-2083-00001` | PASS (auto-assigns valid sequence number) |
| 2 | Attempt to issue blank-number invoice | Blank cannot be official | Server assigns number when blank (`sales.js` 99–113); preview uses form value but save assigns | PASS for save path; preview should show server-assigned number before print |
| 3 | Attempt duplicate invoice number | Reject duplicate | Probe: duplicate `INV-2083-00001` rejected with error; service checks current sales (`sales.js` 109–112) | PASS at service for stored duplicates; PARTIAL at DB for legacy numbers |
| 4 | Attempt to manually skip a number | Reject or flag skip | Probe: `MANUAL-999` accepted and saved; no gap exception | FAIL |
| 5 | Attempt change already issued invoice number | Reject | Probe: edit changed `MANUAL-999` to `MANUAL-998` and saved | FAIL |
| 6 | Attempt delete issued invoice | Reject or cancel with reason | Probe: `deleteSale` permanently deleted sale; audit row added | FAIL |
| 7 | Cancel invoice without reason | Reject | No cancel/void action exists; only hard delete without reason | FAIL (feature missing) |
| 8 | Cancel invoice with reason Other but no explanation | Reject missing explanation | No cancellation reason field/workflow | FAIL (feature missing) |
| 9 | Attempt reuse cancelled invoice number | Reject | No cancel; probe deleted `REUSE-1` then saved `REUSE-1` again successfully | FAIL |
| 10 | Concurrent invoice issue from two users | Unique sequential numbers | `takeInvoiceNo` runs inside `saveSale` transaction (`sales.js` 65–76, 221); concurrency runtime test not executed | NOT EXECUTED (code uses transaction; DB sequence exists) |
| 11 | Create cash receipt without receipt number | Controlled receipt number or rejection | Probe: payment saved with ID 21644; `payments` table has no receipt number | FAIL |
| 12 | Attempt duplicate receipt number | Reject duplicate | No receipt-number field; probe saved two identical receipts (IDs 21644 and 21645) | FAIL |
| 13 | Attempt delete issued receipt | Reject/cancel with reason | Probe: `deletePayment` removed payment; no delete audit row | FAIL |
| 14 | Cancel receipt without reason | Reject | No receipt cancel workflow | FAIL (feature missing) |
| 15 | Attempt reuse cancelled receipt number | Reject | No receipt number/cancel mechanism | FAIL (feature missing) |
| 16 | Compare receipt sequence with cash book | Reconciled register | No receipt sequence; cash book uses payment documents without receipt numbers | FAIL |
| 17 | Cancel invoice reverses/adjusts accounting correctly | Balanced reversal document retained | No cancel; hard delete reverses stock/ledger in `sales.js` 431–466, but original is erased | FAIL for cancel; PARTIAL for delete reversal code |
| 18 | Cancelled bills remain visible in sequence register | Retain cancelled number | No cancel/status; deleted invoice disappears from `sales` | FAIL |
| 19 | Missing numbers detected | Gap report/exception | No missing-number report/dashboard found | FAIL |
| 20 | Reports include cancelled invoices/receipts in separate categories | Separate cancelled/void section | No cancelled status/category; only paid/unpaid/partial status; no cancelled category | FAIL |
| 21 | Sales, receipts, party balances consistent after cancel | Consistent after cancellation | Delete reversal code exists; runtime balance test not executed; no cancel path | NOT EXECUTED / PARTIAL |
| 22 | Import can bypass sequential numbering | Import uses controlled sequence/rejects duplicates | `shared/excel-import.js` inserts sheet `invoice_no`/`bill_no` directly; no sequence/log; import can clear tables around 3281 | FAIL |
| 23 | Date or fiscal-year filters hide numbering gaps | Gap detection works with filters | No gap detection feature | FAIL |

---

# 8. Read-Only Audit Statement

- Source files were read and inspected only. No application source code, database schema, configuration or live business record was changed.
- The live database was opened with `readonly: true`; the behavioral probe used a temporary copy in `/tmp` and deleted it after the test.
- This report is an audit inspection. No remediation was implemented.

**Prepared as:** Read-only Nepal statutory, IRD compliance and sequential billing audit.
