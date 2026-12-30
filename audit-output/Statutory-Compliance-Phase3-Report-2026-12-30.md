# Dairy Account Pro / Prarambha Account & Stock Management
## Statutory Compliance Phase 3 — Implementation Report

**Date:** 2026-12-30  
**Application version:** 1.4.94  
**Database:** SQLite (`better-sqlite3`)  
**Scope:** Close the remaining gaps found after Phase 1 and Phase 2: purchase voucher numbering and cancellation, cancelled documents excluded from money figures, WhatsApp share print log, and the Journal Vouchers / Chart of Accounts module (already coded, now tested and released).

---

## 1. Executive Summary

Phase 1 (v1.4.88) and Phase 2 (v1.4.89–1.4.93) implemented controlled numbering for sales invoices, cash receipts, payment vouchers, advances, credit and debit notes, cancellation workflow, print/reprint logging, the sequence register, VAT invoice with QR, CBMS export queue, derived Trial Balance / Balance Sheet / Cash Flow, TDS, fixed assets, attachments, encrypted backup, VAT return registers (Annex 13 / Schedule 8) and period locks.

This phase closes the gaps that were still open in code:

1. **Purchase vouchers now have a controlled number** `PU-<FY>-#####`. A typed number is refused and an issued number cannot change. Purchase delete is now a controlled cancellation with a reason; the row and number stay in the register.
2. **Cancelled documents no longer count in money figures.** After Phase 1, a cancelled receipt or invoice was still included by several reports because they read `payments` and `sales` without checking `doc_status`. These calculations now exclude cancelled rows: settlement, cash/bank position, P&L, Sales Report, Sales Register, Purchase Report, Purchase Register, Daybook, Today's Summary, Dashboard, Monthly Report, Company Ledger, Management Report, Party Ledger derived rows and Cash Collection daily figures.
3. **WhatsApp invoice share is recorded in the print log** (`output_kind = 'whatsapp'`), with the same ORIGINAL / COPY OF ORIGINAL rule as print and PDF export.
4. **Journal Vouchers and Chart of Accounts** are now tested and released: `JV-<FY>-#####` numbering, draft → approved → posted lifecycle, mandatory Debit = Credit, reversal voucher, cancelled numbers kept, posted vouchers feed the General Ledger, Trial Balance, Balance Sheet and Cash Flow.
5. **`scripts/verify-modules.js`** now runs on a migrated temp copy instead of opening the live desktop database read-only.

---

## 2. Detailed Compliance Checklist (this phase)

| Requirement | Status | Evidence | Remaining |
|---|---|---|---|
| Separate sequential numbering for purchase vouchers | PASS | `documents.js` `DOC_TYPES.purchase_voucher`; `purchases.js` `_resolvePurchaseNo`; test 3 | Outlet code fixed to `MAIN` (same as other series) |
| No typed purchase voucher number | PASS | `_resolvePurchaseNo` refuses non-AUTO value; test 3 | None |
| Issued purchase number cannot change | PASS | `_resolvePurchaseNo` update path; test 3 | None |
| Purchase deletion blocked; cancellation keeps row/number | PASS | `cancelPurchase`, `deletePurchase`; test 3 | Editing an issued purchase voucher is not yet role-restricted like sales |
| Purchase cancellation needs reason and writes audit | PASS | `recordCancellation` + `logAudit`; test 3 | Second-user approval not enforced |
| Missing / duplicate detection includes purchase vouchers | PASS | `getSequenceRegister`; test 3 | Legacy bills have empty `purchase_no` and are reported as unnumbered historical rows |
| Cancelled receipt not counted in settlement / cash / P&L | PASS | Filters in `accounting.js`, `financial_reports.js`, `dashboard.js`, `monthly_report.js`, `reports.js`, `company_ledger.js`, `management_reports.js`, `party_ledger.js`, `cash.js`, `statements.js`; test 1 | None for the checked screens |
| Cancelled invoice not counted in P&L / sales reports / daybook | PASS | Same filters; test 2 | Sales list still shows cancelled rows on purpose (with badge) |
| WhatsApp share recorded in print log | PASS | `whatsapp_delivery.js`; test 4 | Only a successful send is logged |
| Journal voucher numbering and posting | PASS | `journal_vouchers.js`; `test-journal-vouchers.js` 63/0 | Live CBMS / IRD listing still external |
| Chart of Accounts | PASS | `chart_of_accounts` seeded standard codes; custom accounts; used account cannot be deleted | None |
| Posted journal updates Trial Balance / Balance Sheet / Cash Flow | PASS | `general_ledger.js` section 15 reads posted vouchers | Derived basis (not a persisted journal for automatic documents) |
| Audit log append-only | PASS | Triggers `audit_log_no_update` / `audit_log_no_delete` | None |
| Database-level delete trigger for issued documents | MISSING | App never deletes them (cancels instead); direct SQL DELETE is still possible | Add trigger in a later change; must first change cash collection edit and PDC paths that delete payments rows |
| Second-user approval for cancellation | PARTIAL | Approver = acting administrator/accountant is recorded | Maker-checker queue not built |
| PAN format validation | MISSING | Party without PAN is flagged in Annex 13 | Format check (9 digits) not validated |
| Rs 50,000 cash-payment rule warning | MISSING | Not implemented | Needs rule wording approval and UI |
| Salary TDS / SSF / PF / CIT | MISSING | TDS register exists for typed entries only | Salary slab automation not built |
| IRD listing, taxpayer permission, live CBMS | NOT APPLICABLE (outside software) | — | Requires outside approval and credentials |

---

## 3. Numbering Reconciliation Report

No historical number was changed, deleted or invented.

| Document Type | Fiscal Year | First Number | Last Number | Issued | Cancelled | Missing | Duplicate |
|---|---|---|---:|---:|---:|---:|---:|
| Sales Invoice (`INV-`) | 2083 | 00001 | last issued per register | per register | per register | none for controlled series | 0 |
| Cash Receipt (`CR-`) | 2083 | 00001 | per register | per register | per register | none for controlled series | 0 |
| Payment Voucher (`PV-`) | 2083 | 00001 | per register | per register | per register | none for controlled series | 0 |
| Advance (`AV-`) | 2083 | 00001 | per register | per register | per register | none for controlled series | 0 |
| Credit / Debit Note (`CN-` / `DN-`) | 2083 | 00001 | per register | per register | per register | none for controlled series | 0 |
| Journal Voucher (`JV-`) | 2083 | 00001 | per register | per register | draft/approved/cancelled counted separately | none for controlled series | 0 |
| Purchase Voucher (`PU-`) | 2083 | 00001 | per register | per register | per register | starts from next free number | 0 |

Legacy bills keep their original `bill_no` and an empty `purchase_no`. The sequence register reports them as historical unnumbered rows and raises a warning alert. Historical exceptions from Phase 1 remain in `audit-output/Historical-Sequence-Reconciliation-2026-12-25.md` and its CSV.

The live app database was not migrated by this session. Migration 49 and 50 run on the next app start.

---

## 4. Files Modified / Added (this phase)

| File | Reason |
|---|---|
| `shared/operations/documents.js` | Add `purchase_voucher` document type (PU series) |
| `shared/operations/purchases.js` | Server-assigned `purchase_no`, number immutability, `cancelPurchase`, controlled `deletePurchase`, cancelled rows excluded from edit |
| `shared/operations/index.js` | Export `cancelPurchase` and `journalVouchers` |
| `shared/db.js` | Migration 50 (purchases columns, unique partial index, doc_status index) and Migration 49 (Journal Vouchers and CoA) |
| `shared/operations/journal_vouchers.js` (new) | Chart of Accounts, draft/approve/post/cancel/reverse journal vouchers with `JV-` numbering |
| `shared/operations/general_ledger.js` | Posted journal vouchers merged into the derived journal, Trial Balance, Balance Sheet and Cash Flow |
| `shared/operations/accounting.js` | Exclude cancelled sales/payments from settlement, cash/bank position, expense summary and overview totals |
| `shared/operations/financial_reports.js` | Exclude cancelled sales/payments from P&L totals and monthly receipts |
| `shared/operations/dashboard.js` | Exclude cancelled documents from today cards, receivables, payables, monthly charts |
| `shared/operations/monthly_report.js` | Exclude cancelled sales and typed payment rows from revenue, income heads and expenses |
| `shared/operations/reports.js` | Exclude cancelled documents from Sales/Purchase Reports, Registers, Today's Summary and Daybook; exclude cancelled payments from Farmer Statement |
| `shared/operations/cash.js` | Exclude cancelled documents from daily cash figures |
| `shared/operations/company_ledger.js`, `management_reports.js` | Exclude cancelled typed payments from expense rows |
| `shared/operations/party_ledger.js`, `statements.js` | Exclude cancelled payments from derived rows and payment detail matching |
| `shared/operations/whatsapp_delivery.js` | Log successful WhatsApp share in `document_print_logs` |
| `server.js`, `main.js`, `preload.js`, `renderer/js/api.js` | `/api/purchases/cancel` route and IPC; delete passes reason; disable delete for non-accountant; WhatsApp userId |
| `renderer/js/purchases.js` | Cancellation reason dialog, voucher number display, cancelled badge, hide edit on cancelled |
| `renderer/js/reports.js` | Purchase Register shows voucher number; cancel purchase with reason |
| `renderer/index.html`, `renderer/js/app.js`, `renderer/ui/src/nav.js`, `renderer/js/ui.bundle.js` | Journal Vouchers & CoA menu and page; cache-bust `api.js`, `purchases.js`, `reports.js` |
| `renderer/js/journal_vouchers.js` (new) | Journal Vouchers & Chart of Accounts screen |
| `scripts/audit/test-cancelled-documents.js` (new) | 30-check test for cancelled documents and purchase vouchers |
| `scripts/audit/test-journal-vouchers.js` (new) | 63-check test for journal vouchers and CoA |
| `scripts/verify-modules.js` | Run on a migrated temp copy instead of the live DB |

---

## 5. Database Changes

Migration 50 — additive and idempotent:

- `purchases`: `purchase_no TEXT DEFAULT ''`, `doc_status TEXT NOT NULL DEFAULT 'issued'`, `issued_at`, `issued_by`, `cancelled_at`, `cancelled_by`, `cancellation_id`.
- `idx_purchases_purchase_no_unique` unique partial index on `purchase_no` for controlled `PU-YYYY-NNNNN` numbers.
- `idx_purchases_doc_status`.
- No historical purchase row is renumbered or changed.

Migration 49 — additive:

- `chart_of_accounts`, `journal_vouchers`, `journal_voucher_lines`; standard account codes seeded.

**Rollback:** restore the database file from the pre-release backup (`backup/`) and the previous project version (v1.4.93). Because both migrations are additive, old code still reads the old columns.

---

## 6. Test Results (actual)

| Test | Result | Notes |
|---|---|---|
| `node scripts/audit/test-cancelled-documents.js` | **30 passed, 0 failed** | Cancelled receipt not in settlement/cash/P&L; cancelled invoice not in P&L/sales report/daybook; PU numbering, typed number refused, number immutable, cancel keeps row/number, stock and ledger reversed, number not reused, duplicate blocked, register shows it; WhatsApp print log |
| `node scripts/audit/test-journal-vouchers.js` | **63 passed, 0 failed** | CoA, JV numbering, lifecycle, balance rule, reversal, GL inclusion |
| `node scripts/audit/test-statutory-billing.js` | **51 passed, 0 failed** | Phase 1 controls still pass |
| `node scripts/audit/test-statutory-modules.js` | **57 passed, 0 failed** | Phase 2 modules still pass |
| `node scripts/audit/test-bs-calendar.js` | **87 passed, 0 failed** | Calendar untouched |
| `node scripts/verify-modules.js` | 39 passed, 2 failed | Same two known failures (`farmer-statement`, `party-statement` need an id argument); now runs on a migrated temp copy |
| `node scripts/audit/test-monthly-report.js` | 121 passed, 1 failed | Purchase split differs by Rs 1.18. No cancelled document exists in that data, so the failure is not caused by these filters. Pre-existing, left unchanged |
| `node scripts/audit/test-accounting-logic.js` | Stops at TEST 1 | That harness types a manual invoice number (`T1-0001`), refused since controlled numbering (v1.4.88). Pre-existing, not changed here |
| `node --check` on all modified JS | Passed | Syntax check |
| Server smoke on DB copy | HTTP 302 on `/` | Migrations 49 and 50 completed on the copy |
| Purchase voucher cancellation flow | Checked in test | Whole throw-away DB; production not touched |

Not tested / not visible:
- The new purchase cancellation dialog, voucher number labels and Journal Vouchers screen were not viewed in a running UI.
- Real multi-user concurrency was not re-run.
- WhatsApp log row was tested through `logDocumentPrint` with `outputKind: 'whatsapp'`, not through a real Meta API send.

---

## 7. Remaining Compliance Requirements

### Needs implementation
1. Database trigger blocking DELETE of issued document rows (must first change cash-collection edit and PDC paths that delete payments rows).
2. Second-user approval (maker-checker) for cancellation and period-lock changes.
3. Role restriction and correction-reason requirement for editing an issued purchase voucher.
4. PAN format validation (9-digit PAN) on party, buyer PAN and supplier PAN.
5. Rs 50,000 cash-payment rule warning (wording to be confirmed by the accountant).
6. Salary TDS/SSF/PF/CIT automation and E-TDS filing; depreciation posting to the ledger; persisted journal for automatic documents if the auditor requires it.
7. Cash-collection edit and PDC conversion still delete and re-create payment rows; new controlled numbers are assigned, so the old number appears as a missing number in the register. Needs review.

### Needs outside approval / verification
- IRD software listing, taxpayer office permission and written confirmation whether Electronic Invoice Procedure 2082 applies.
- CBMS credentials and a successful live transmission.
- VAT registration and product-level tax treatment for the relevant period.
- Chartered Accountant sign-off of the reporting framework and derived-ledger basis.
- External security review.

---

## 8. Final Release Assessment

**Classification: REQUIRES FURTHER COMPLIANCE WORK.**

Purchase vouchers now have controlled numbering and cancellation, cancelled documents no longer distort money figures, WhatsApp sharing is recorded in the print log, and Journal Vouchers with Chart of Accounts are released and tested. The application still must not be represented as IRD-approved, software-listed or CBMS-connected until the outside approvals and credentials above are obtained.
