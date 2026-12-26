# v1.4.92 — Period Locks and Statutory Screen Layout Fix

## New: Period Locks
Statutory Compliance now has a **Period Locks** tab. An administrator can lock
a Bikram Sambat date range (for example, a month whose VAT return was filed).

- **Lock Period** — enter From (BS), To (BS) and a reason of at least 3
  characters. Only an administrator can lock or lift a period.
- **Period Locks list** — shows active locks with the reason, who locked it and
  when. Each active lock has a **Lift** button. Lifting asks for a reason and
  keeps the lock in the "Lifted locks" history.
- Overlapping active locks are refused. Invalid BS dates, reversed ranges and
  short reasons are refused.

### What a lock blocks
While a date range is locked, the shared operations layer refuses new, changed,
cancelled or deleted entries dated inside it:
- sales invoices (new, correction, cancellation)
- purchase bills (new, correction, delete)
- receipts and payments (new, correction, cancellation)
- credit and debit notes (new, cancellation)
- milk collections (new, correction, delete)
- other expenses, petty cash, salary records, vehicle expenses
- cash collections, stock adjustments and production batches

Entries outside the locked range still work. Nothing in existing data is
rewritten by locking or lifting.

### Wiring
- New module `shared/operations/period_locks.js` with table `period_locks`
  (migration 47, additive and idempotent).
- Web routes `/api/period-locks/list`, `/api/period-locks/add`,
  `/api/period-locks/lift` (add/lift require admin).
- Electron IPC channels `db:period-locks:*` (add/lift require admin) with
  `preload.js` and `renderer/js/api.js` bindings.
- New tab in `renderer/js/statutory_compliance.js`.

## Layout fix
- **Tax Invoice View** table is now inside a horizontal scroll container with
  a minimum width, so at small window sizes rate, amount and VAT numbers no
  longer wrap onto two lines. Numeric cells in app tables no longer wrap.

## Checks
- New `scripts/audit/test-period-locks.js`: 36 passed, 0 failed. Covers add,
  list, overlap/date validation, blocking new/changed/cancelled/deleted entries
  across the registers, allowing entries outside the lock, and lifting with
  history.
- `scripts/audit/test-vat-returns.js`: 40 passed, 0 failed.
- `scripts/audit/test-statutory-modules.js`: 57 passed, 0 failed.
- `scripts/audit/test-statutory-billing.js`: 51 passed, 0 failed.
- `node --check` passed on all changed JS files.
- Desktop app opened on a temporary copy of the database and checked at
  1920px and 1024px: Statutory Compliance tabs, tax invoice view, tax invoice
  print preview, and Period Locks add/lift. The layout fix was checked in the
  running window.
- The live database was not used for the lock tests.
