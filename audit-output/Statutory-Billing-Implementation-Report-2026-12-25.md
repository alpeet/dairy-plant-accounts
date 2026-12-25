# Dairy Account Pro / Prarambha Account & Stock Management
## Statutory Billing, Sequential Numbering & Accounting Compliance — Implementation Report

**Date:** 2026-12-25  
**Application version:** 1.4.88  
**Database:** SQLite (`better-sqlite3`)  
**Scope:** Implemented controlled numbering, issued-document protection, cancellation workflow, audit-log protection, print/reprint control, sequence register and historical reconciliation. Existing architecture and financial workflows are kept.

---

## 1. Executive Summary

### What was implemented

The highest-priority statutory controls are now implemented in the trusted backend and database:

1. **Controlled document numbering** for sales invoices (`INV-<FY>-00001`), cash receipts (`CR-<FY>-00001`), payment vouchers (`PV-<FY>-00001`) and advances (`AV-<FY>-00001`). Numbers are assigned only by the server inside the database transaction. A typed number is refused.
2. **Issued invoices and receipts are never deleted.** The old delete operation now requires a documented cancellation reason. Cancelled documents keep their number and stay visible in the register.
3. **Issued-document protection.** Ordinary edits are blocked. Only an administrator or accountant can correct an issued document, and only with a correction reason. An issued invoice number cannot be changed. A cancelled document is read-only.
4. **Append-only audit log.** Database triggers block UPDATE and DELETE on `audit_log`. Payment cancellation now writes an audit row (the old delete wrote none).
5. **Print and reprint control.** Every print or PDF export is written to `document_print_logs`. First print is `ORIGINAL`; later prints are `COPY OF ORIGINAL` with a print count. The UI cannot reset the counter.
6. **Number Sequence Register and Billing Control screen** added to the menu. It shows issued, cancelled, missing, duplicate and unnumbered documents, raises alerts, and never fills gaps automatically.
7. **Historical reconciliation report** produced in read-only mode. No historical number was changed or fabricated.

### Still open — not implemented in this change

These items from the audit brief remain **MISSING** or **PARTIAL** and are listed in Section 7:

- IRD Electronic Billing Procedure 2082 full features: dynamic QR payload, CBMS integration/API, offline queue, sync status per invoice, software listing and taxpayer permission (external approvals).
- VAT tax invoice content: product-level tax category, taxable/exempt/zero-rated split, 13% VAT calculation, input VAT, VAT period return, Annex 13, Schedule 8, TDS/E-TDS, SSF/PF/CIT.
- Credit notes, debit notes, sales-return and purchase-return registers and linked documents.
- Chart of Accounts, balanced Journal Voucher table with mandatory Debit = Credit, Trial Balance, formal classified Balance Sheet and formal Cash Flow Statement, Contra voucher.
- Purchase voucher and journal/contra numbering, and print templates for receipts/vouchers.
- Fixed Asset Register and Income Tax depreciation pools/schedules.
- Source-document attachments, milk can/crate register, BOM/recipe master, expiry alerts/approval, encrypted backups, purchase/expense deletion controls.
- PAN format validation and buyer PAN snapshot on the invoice.

### Initial status vs current status

The earlier read-only audit scored weighted readiness **36%** (22 PASS, 30 PARTIAL, 30 MISSING, 4 RISK). This change closes the main numbering, deletion and audit-trail blockers. The application is **not yet a complete statutory tax-invoice / IRD electronic-billing system** because QR, CBMS, VAT, credit/debit notes and formal financial statements are still missing.

---

## 2. Detailed Compliance Checklist (implemented scope)

| Requirement | Status | Evidence | Remaining action |
|---|---|---|---|
| Mandatory unique sales invoice number | PASS | `shared/operations/documents.js` `takeDocumentNo`; `sales.js` `_resolveInvoiceNo`; test 1 | None for new documents |
| Continuous sequence per Nepali fiscal year | PASS | `document_sequences` table; `fiscalYearOf` (Shrawan 1 → Ashadh end); test 1 | Outlet code fixed to `MAIN`; multiple outlets need setup UI when used |
| No blank invoice number | PASS | Server assigns number on save; test 1 | None |
| No arbitrary typed invoice number | PASS | Typed `MANUAL-999` refused; test 2 | None |
| No number reuse after cancel | PASS | Cancel keeps row/number; next is `00004`; test 1 | None |
| Issued invoice number cannot change | PASS | `_resolveInvoiceNo` refuses a different number; test 2 | None |
| Automatic invoice number if generation fails | PASS | Allocation runs in the save transaction; failed save rolls back the sequence | None |
| Atomic, concurrency-safe allocation | PASS | `document_sequences` primary key + transaction in `saveSale` | SQLite single-writer serialises writes |
| Duplicate invoice number blocked | PASS | Existing partial unique index for `INV-YYYY-NNNNN`; test 2 | Legacy duplicate `BILL-` numbers remain for authorised review |
| Separate cash receipt sequence | PASS | `CR-<FY>-00001`; separate from `INV-`; test 3 | None |
| Cash receipt required fields | PARTIAL | Receipt row stores number, BS date, party, amount, mode, reference, user, timestamp, status | Printed receipt layout with number not yet built |
| Partial payments and multiple receipts | PASS | Existing payment/receipt model supports many receipts per invoice; invoice-time receipt gets its own `CR-` number | None |
| No automatic invoice from receipt or reverse | PASS | Receipt save never creates a sale; sale save creates only its own paid receipt | None |
| Duplicate receipt posting prevented | PASS | Unique partial index on `payments.receipt_no`; test 3 | No idempotency token for double-click beyond unique numbering |
| Payment/advance numbering | PASS | `PV-<FY>-00001`, `AV-<FY>-00001`; test 3 scope | Journal/contra/purchase/credit/debit numbering not built |
| Issued invoice editing blocked | PASS | Only admin/accountant with correction reason; operator refused; test 2 | None |
| Issued invoice deletion blocked | PASS | `deleteSale` becomes cancellation and needs reason; test 2 | Database trigger on `sales` delete not added (import tools still use rebuild scripts) |
| Cancellation reason required | PASS | 8 reason codes; `other` needs explanation; `document_cancellations` table; tests 1/3 | Approval by a separate second user is not enforced; the acting accountant/admin is recorded as approver |
| Cancelled invoice remains visible | PASS | `doc_status='cancelled'` row retained; `listSales` returns it; test 1 | UI shows Cancelled badge |
| Cancelled receipt remains visible | PASS | `doc_status='cancelled'` row retained with `CR-` number; test 3 | None |
| Cancellation records user/time/reversal | PASS | `document_cancellations` stores doc, reason, user, approver, timestamp, reversal reference | Accounting adjustment is reversal by deleting active ledger legs; formal reversal journal not built |
| Missing number detection | PASS | `getSequenceRegister` reports gaps and raises alerts; test 6 | Gaps are not auto-filled |
| Duplicate number detection | PASS | Register groups duplicates; historical 4 `BILL-` pairs reported | Legacy duplicates need authorised correction |
| Billing Control dashboard | PASS | `/api/documents/billing-dashboard`; new screen `renderer/js/billing_control.js` | UI not visually checked in this session |
| Immutable audit trail | PARTIAL→PASS (core) | `audit_log` UPDATE/DELETE triggers; tests 4 | Import-created rows (`shared/excel-import.js`, CSV import) still do not each write an audit row; `logAudit` still swallows insert failure |
| First print ORIGINAL, later COPY OF ORIGINAL | PASS | `logDocumentPrint`; `sales.js` print and PDF call it; test 5 | Other document print templates not wired |
| Print user/date/time history | PASS | `document_print_logs` stores print sequence, label, user, timestamp, output kind | None |
| Print counter cannot be reset by UI | PASS | Counter is count of append-only log rows; no reset endpoint | Direct DB access could delete log rows; add DB trigger later |
| Sales invoice sign-off / issuer | PARTIAL | `issued_at`, `issued_by`, `sales.created_by` stored | Print template does not yet show issuer name/issue timestamp/AD date |
| Tax invoice content (VAT/PAN/QR) | MISSING | Not implemented in this change | See Section 7 |
| Statutory registers (Sales Book, Purchase Book, VAT, credit/debit note) | PARTIAL | Existing Sales/Purchase registers; no statutory VAT columns | See Section 7 |
| Double-entry Debit = Credit enforcement | MISSING | Existing party ledger model unchanged | See Section 7 |
| Database backup and restore | PASS (existing) | Timestamped backup created and verified; restore tested via copy | Backup encryption still missing |

---

## 3. Numbering Reconciliation Report (before migration)

Source: `audit-output/Historical-Sequence-Reconciliation-2026-12-25.md` (read-only live DB).

| Document Type | Fiscal Year | First Number | Last Number | Issued | Cancelled | Missing | Duplicate |
|---|---|---:|---:|---:|---:|---:|---:|
| Sales Invoice (legacy `BILL-`/`OPN-`/other) | 2082 | — | — | 345 | 0 | Not applicable to legacy manual numbers | 0 |
| Sales Invoice (legacy `BILL-`/`OPN-`/other) | 2083 | — | — | 2,898 | 0 | Not applicable to legacy manual numbers | 4 pairs |
| Cash Collection Receipt | 2082 | — | — | 209 | 0 | No controlled series existed | 0 |
| Cash Collection Receipt | 2083 | — | — | 1,948 | 0 | No controlled series existed | 0 |
| Payment Voucher | 2082 | — | — | 3 | 0 | No controlled series existed | 0 |
| Payment Voucher | 2083 | — | — | 80 | 0 | No controlled series existed | 0 |
| Advance Receipt / Payment | 2082 | — | — | 15 | 0 | No controlled series existed | 0 |
| Advance Receipt / Payment | 2083 | — | — | 59 | 0 | No controlled series existed | 0 |

**Historical exceptions:** 2,371 rows listed in `audit-output/Historical-Sequence-Exceptions-2026-12-25.csv`:

- 4 duplicate invoice number groups (8 rows): `BILL-6458`, `BILL-6557`, `BILL-7980`, `BILL-9361`.
- 49 non-standard invoice number rows (19 `OPN-` opening rows + 30 other patterns).
- 0 blank invoice numbers; 0 invalid dates.
- 2,314 historical receipts/payments/advances have no controlled receipt number (the field did not exist before this change).

No historical number was renumbered, deleted or invented.

**After upgrade:** the controlled `INV-`, `CR-`, `PV-`, `AV-` series start from the next free number of each fiscal year. Historical rows stay with `doc_status = 'issued'`, and historical receipts stay unnumbered in the old record while new receipts receive `CR-` numbers. The register reports historical unnumbered rows as alerts.

---

## 4. Files Modified / Added

| File | Reason |
|---|---|
| `shared/operations/documents.js` (new) | Document type registry, atomic sequence allocation, cancellation validation/records, print log, sequence register, billing dashboard |
| `shared/operations/sales.js` | Server-only invoice numbers; block manual numbers; issued-edit protection with correction reason and role; cancelSale retaining row/number; deleteSale becomes controlled cancellation; invoice-time receipt numbering; issued status fields |
| `shared/operations/payments.js` | Receipt/payment/advance numbering; duplicate/typed number rejection; issued-edit protection; cancelPayment retaining row/number; audit on cancellation; deletePayment becomes controlled cancellation |
| `shared/operations/index.js` | Export new document-control functions and `cancelSale`/`cancelPayment` |
| `shared/db.js` | Migration 45: new tables, columns, indexes, sequence seed from existing `INV-` numbers, audit-log immutability triggers |
| `server.js` | `/api/sales/cancel`, `/api/payments/cancel`, `/api/documents/*` routes; delete routes now require accountant role and pass reason |
| `main.js` | Electron IPC handlers for cancel and document-control functions; pass current user |
| `preload.js`, `renderer/js/api.js` | Expose new APIs to desktop and web UI |
| `renderer/js/sales.js` | Cancelled badge; Edit only for issued; Cancel dialog replacing delete; invoice number field read-only; correction reason field; ORIGINAL/COPY label and print logging in print/PDF |
| `renderer/js/utils.js` | Shared cancellation reason dialog (reason + remarks) |
| `renderer/js/financial_reports.js`, `renderer/js/advances.js`, `renderer/js/farmer_payment.js`, `renderer/js/reports.js` | Replace payment/sale delete prompts with controlled cancellation and reason |
| `renderer/js/billing_control.js` (new) | Billing Control dashboard and Number Sequence Register screen |
| `renderer/index.html`, `renderer/js/app.js` | Add Billing & Voucher Control menu item, page section, script include and router entry |
| `scripts/audit/test-statutory-billing.js` (new) | Automated statutory billing control tests on throw-away DB |
| `scripts/audit/sequence-reconciliation.js` (new) | Read-only historical sequence reconciliation generator |
| `audit-output/Historical-Sequence-Reconciliation-2026-12-25.md` (new) | Historical reconciliation report |
| `audit-output/Historical-Sequence-Exceptions-2026-12-25.csv` (new) | Exception list |

---

## 5. Database Changes (Migration 45)

Additive and idempotent. Applied automatically on next app start. On the test copy of the live database, all historical rows and invoice numbers were unchanged.

### New tables

1. `document_sequences (doc_type, fy, outlet, next_no, updated_at)` — composite primary key on `(doc_type, fy, outlet)`.
2. `document_cancellations (id, doc_type, doc_id, doc_no, fy, outlet, reason_code, reason_text, cancelled_by, approved_by, cancelled_at, reversal_ref, adjustment_status)`.
3. `document_print_logs (id, doc_type, doc_id, doc_no, print_seq, print_label, output_kind, printed_by, printed_at)`.

### New columns

- `sales`: `doc_status` (default `'issued'`), `issued_at`, `issued_by`, `cancelled_at`, `cancelled_by`, `cancellation_id`.
- `payments`: same six columns plus `receipt_no` (default `''`).

### Indexes and triggers

- `idx_sales_doc_status`, `idx_payments_doc_status`, `idx_payments_receipt_no`.
- Unique partial index `idx_payments_receipt_no_unique` on `payments(receipt_no)` for controlled numbers (`*-YYYY-NNNNN`).
- Existing unique partial index on `sales(invoice_no)` for `INV-YYYY-NNNNN`.
- Indexes on `document_cancellations(doc_type, doc_id)` and `document_print_logs(doc_type, doc_id)`.
- Triggers `audit_log_no_update` and `audit_log_no_delete` block changes/deletion of audit rows.
- Sequence seed: for each fiscal year, next invoice number is set after the highest existing controlled `INV-` number. No historical row changed.

### Rollback plan

Backup before change: `backup/pre-statutory-20261225-203706/` (project copy + `dairy-plant.db`). To roll back: stop the app, restore `dairy-plant.db` from that folder to the live data directory, restore the project source from `project/`. Because migration 45 is additive, no existing column or row is dropped by the upgrade.

---

## 6. Test Results (actual)

**Command:** `node scripts/audit/test-statutory-billing.js`  
**Result:** **51 passed, 0 failed**, exit 0, on a throw-away `/tmp` database.

Verified by the test:

- First three invoices: `INV-2083-00001`, `00002`, `00003`; cancel `00003`; next is `00004`; cancelled row and number retained and visible.
- Manual `MANUAL-999` rejected; operator edit rejected; admin edit without reason rejected; admin edit with reason keeps number; number change rejected; delete without reason rejected; duplicate DB insert rejected.
- Receipts: `CR-2083-00001`, `00002`, `00003`; cancel `00002`; next `00004`; cancelled receipt retained with number; manual number rejected; delete without reason rejected; duplicate DB insert rejected; invoice-time receipts carry `CR-` numbers.
- `audit_log` UPDATE and DELETE blocked by triggers.
- Print log: sequence 1 = `ORIGINAL`; sequence 2 and 3 = `COPY OF ORIGINAL`; history has 3 rows.
- Register: cancelled count, missing numbers `INV-2083-00005..00008` detected with warning alert, next slot `00005`, receipt row present.
- Dashboard: last invoice/receipt numbers and cancellation counts present.
- Migration on a copy of the real database: sales count 3,243 → 3,243; payments 2,314 → 2,314; all invoice numbers identical; historical rows `issued`; historical register generated with 7 alerts (4 duplicate `BILL-` groups and unnumbered historical receipts/vouchers/advances).

**Server smoke test:** started `node server.js` with `DB_DIR` pointing to a temporary copy of the live database on `127.0.0.1:3199`. Server started, migration 45 completed, `/` returned HTTP 302 (login redirect). Temporary copy deleted.

**Not tested / not visible to the agent:**

- The new Billing Control screen and cancellation dialogs were not visually inspected in the running UI.
- Real multi-user concurrency was not run with two live sessions; allocation uses SQLite transaction + primary key.
- The production database was **not** migrated or modified by this session. Migration 45 will run on the next app start. Existing live data remains as backed up.

---

## 7. Remaining Compliance Requirements

### Needs implementation (Phase 2–3 roadmap)

1. Tax invoice template: seller/buyer PAN and address, invoice BS and AD date, issuer user/timestamp, taxable/exempt/VAT split, VAT amount, amount in words, original/copy/reprint, dynamic QR payload.
2. Product-level tax categories (exempt/taxable/zero-rated), VAT calculation and VAT registers/returns, input VAT, Annex 13, Schedule 8.
3. Credit notes, debit notes, sales returns and purchase returns with separate numbering, original invoice link, reason and tax adjustment.
4. Chart of Accounts, balanced journal table with mandatory Debit = Credit, journal/contra/purchase voucher numbering, Trial Balance, formal Balance Sheet and Cash Flow Statement.
5. Purchase, payment, receipt and cancellation workflows for suppliers/expenses (currently purchase deletion is unchanged).
6. TDS/E-TDS, salary TDS, SSF/PF/CIT, Rs 50,000 cash-payment warning, PAN format validation.
7. Fixed Asset Register, depreciation pools and schedules; attachments (scanned bills, slips, signed milk sheets); milk can/crate register; BOM/recipe; expiry alerts.
8. Encrypted backups, restore audit record, import idempotency and per-row audit for Excel/CSV imports; database-level trigger blocking deletion of issued document rows.
9. Separate second-user approval for cancellation and period locks; cancellation print template.
10. WhatsApp/PDF share bypass review: PDF export is logged as a print event now, but WhatsApp sharing path should also call the print log where the invoice image/PDF is generated.

### Needs external verification / approval

- Written confirmation from IRD whether Electronic Invoice Procedure 2082 applies to this business, its commencement notice and category listing.
- Software listing and taxpayer office permission under the Procedure.
- CBMS credentials and successful test transmission (not implemented; do not claim CBMS connection).
- VAT registration status and tax treatment of each dairy product for the relevant period.
- Applicable income year/Finance Act for the Rs 50,000 cash-payment rule.
- Entity reporting framework (NFRS for SMEs vs NAS for MEs) and Chartered Accountant sign-off.
- External security testing of the desktop/web deployment.

---

## 8. Final Release Assessment

**Classification: REQUIRES FURTHER COMPLIANCE WORK.**

The core sequential numbering, no-delete issued documents, cancellation reason workflow, append-only audit log, print/reprint logging, sequence register and historical reconciliation are implemented and tested on an isolated database. The application is suitable for controlled internal validation of these billing controls.

It is **not yet ready for statutory tax invoicing / IRD electronic billing** because VAT tax invoice content, QR, CBMS integration, credit/debit notes and formal statutory financial statements are still missing. Do not represent the software as IRD-approved, software-listed or CBMS-connected.
