# Bank module — Stage A and Stage B (2026-12-11)

Approved plan: all stages A–D. Duplicate candidates D1/D2 stay as candidates for
manual review. Category mapping approved: `CAPITAL` → Capital Introduction
(credit), `LOAN RETURNED` → Loan Repayment (debit).

## Stage A — schema (done, version 1.4.83)

Migration 44 is additive. It creates the bank accounting tables and adds audit
columns. It changes no amount, no date, no text and deletes no row.

New tables:

| Table | Purpose |
|---|---|
| `bank_categories` | category master; 17 standard rows seeded once |
| `bank_import_batches` | one record per statement/history import |
| `bank_statement_lines` | staged statement lines with outcome and reason |
| `bank_recon_runs` | one reconciliation run per account and period |
| `bank_matches` | line ↔ transaction match with status and difference |
| `bank_links` | two legs of one transfer, one transfer ID |

New `bank_transactions` columns: `internal_txn_no` (unique when set),
`statement_ref`, `verification_status`, `status`, `reversal_of`,
`attachment_path`, `source`, `batch_id`, `category_id`, `updated_by`.
New `bank_accounts` columns: `account_kind`, `currency`.

### Checks (run on a copy of the live database)

- Before: 156 rows, debit 4,521,971.93, credit 4,507,085.00.
- After migration: same 156 rows, same debit and credit. **Unchanged.**
- 17 categories seeded; every existing row keeps `status = 'posted'`.
- All existing bank tests pass: 63 + 41 + 11 + 33 + 32 = 180 checks, 0 failed.

## Stage B — historical import (dry run done, not applied to the live book)

Tool: `scripts/audit/import-bank-history.js`. Dry run by default; `--apply`
writes. It never deletes and never edits an existing row.

Workbook `Dairy_Accounts_Professional 76.xlsx`, sheets `BANK GBIME`,
`BANK PRARAMBHA`, `BANK SUSHIL`.

| Sheet | Rows | Debris | Already in app | Other reference | Other wording | To import |
|---|---|---|---|---|---|---|
| BANK GBIME | 34 | 0 | 0 | 0 | 0 | **34** |
| BANK PRARAMBHA | 150 | 0 | 49 | 56 | 26 | **19** |
| BANK SUSHIL | 24 | 2 | 16 | 0 | 6 | **0** |
| **Total** | **208** | **2** | **65** | **56** | **32** | **53** |

Debris rows (never imported, they are not transactions):

- SUSHIL line 8 — "BANK DEBOSIT FOR ACCOUNT OPENING", no amount.
- SUSHIL line 27 — "PRARAMBHA DAIRY SUPPLIES", no date, no amount.

`QR-089` placeholder: 67 app rows carry it; the workbook has no such
reference. The tool leaves the reference unchanged and the reconciliation
screen flags these rows. A reference number is history, not a duplicate key.

### Result on a database copy after `--apply`

| Account | Rows | Debit | Credit | Balance |
|---|---|---|---|---|
| GBIME | 34 | 2,338,002.00 | 3,021,000.00 | **682,998.00** ✅ matches workbook |
| Sushil QR | 23 | 734,450.00 | 734,450.00 | **0.00** ✅ matches workbook |
| PRARAMBHA | 152 | 4,113,794.93 | 4,052,325.00 | −61,469.93 |

PRARAMBHA keeps the difference that was already in the app before this stage.
Part of it is real: 4 app rows are dated 2083-08-18, after the workbook sheet
ends on 2083-08-17. The balance is **reported, not forced to zero**. The
reconciliation screen (Stage D) will show the open items. No row was changed
to make the numbers agree.

## Not done yet

- Stage B has not been applied to the live database. That needs your go-ahead,
  because it writes 53 rows into the book you use.
- Stage C (statement import screen with column mapping and preview) and
  Stage D (reconciliation screen, 12 reports, dashboard, mobile, tests) are next.
