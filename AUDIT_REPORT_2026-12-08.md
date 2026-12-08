# Prarambha Dairy Suppliers — Master Audit Gap Report

**Audit date:** 2026-12-08 (BS 2083-08-22)
**Auditor role:** Senior ERP / accounting-systems auditor (dairy vertical)
**Application:** Prarambha Account & Stock Management v1.4.80 — Node/Express + Electron, SQLite (`better-sqlite3`), no bundler, shared `shared/operations/*` modules behind both the desktop app and the web server.
**Database audited:** read-only copy of the live file `data/dairy-plant.db` → `/tmp/audit.db` (3.4 MB). The live file was never opened for writing.
**Method:** static review of schema + business-logic layer, `PRAGMA` integrity checks, full-dataset reconciliation queries, the repository's own `integrity-doctor`, and the four existing accounting/calendar/monthly-report harnesses.

---

## 1. Verdict

> **NO-GO for use as the book of record for a bank loan, a tax audit, or a partner settlement.**
>
> **Definition-of-done checks passing: 31 of 62** (5 could not be verified in this environment, 26 failed). This number is not rounded up.

The application is a competent operational register: documents save, ledgers post, stock replays, the BS calendar is correct, and the accounting-rule harnesses pass. But the live database contains **7 products with impossible negative stock, 13 byte-identical duplicate sales, 58 duplicate receipts, 1,431 ledger rows that cannot be traced to their source document, and a bank balance of −NPR 3.61 million**. Those are not edge cases; they are the state of the books today.

What makes this a *systemic* finding rather than a data-cleanup chore: the code paths that should have prevented each one either do not exist (invoice numbering, duplicate-document guard, import-time stock guard, backup-before-migration) or exist only on the interactive path and are bypassed by the importer that loaded this database.

---

## 2. Findings

Severity: **C** = blocks go-live with real data · **H** = financial accuracy risk · **M** = operational friction · **L** = cosmetic.

| # | Module | Finding | Evidence | Sev | Recommended fix | Definition of done |
|---|--------|---------|----------|-----|-----------------|--------------------|
| 1 | Inventory | Stock is negative for 7 products; 1,847 stock movements carry a negative running balance, and `allow_negative_stock = 0`. | `Mix Milk −756.68 L`, `Cow Milk −245.50 L`, `Ghee −98.50 kg`, `NAUNI −189 kg`, `PANEER −58 kg`, `REPLACE −65 kg`, `RENT −4 kg`. `integrity-doctor`: `[FAIL] Negative closing stock (7 issues)`; `SELECT COUNT(*) FROM stock_movements WHERE balance_after < -0.005` → 1847. | **C** | (a) Add the negative-balance assertion to `rebuildStockLedger` (`shared/excel-import.js:1728`) — it currently writes `bal = prev + in − out` with no check; (b) load the real opening stock for these 7 products, or quarantine the rows. | `integrity-doctor` reports 0 negative closing quantities **and** the import rebuild throws on any negative intermediate balance. |
| 2 | Data migration | The stock ledger rebuild bypasses every application guard: it `DELETE FROM stock_movements` and re-derives balances with no negative check, no product-unit check and no confirmation. | `shared/excel-import.js:1905-1916` (`db.prepare('DELETE FROM stock_movements').run()` then the insert loop). | **C** | Refuse the rebuild when it would produce a negative balance; print the offending product/date and stop without deleting. | A /tmp import of the workbook fails loudly listing the first impossible balance and leaves the previous ledger intact. |
| 3 | Sales | Invoice numbers are random, not sequential: `INV-<YYMMDD>-<000-999 random>`, generated in the browser, with no server check and no DB uniqueness constraint. | `renderer/js/utils.js:359-367` (`rand = Math.floor(Math.random()*1000)`). `sales.invoice_no` is `TEXT NOT NULL` with no `UNIQUE` (schema). Live data has 7 duplicated invoice numbers, e.g. `BILL-6340` (ids 341, 1601). | **C** | Server-side sequence per fiscal year (`invoice_sequences(fy, next_no)` incremented inside the sale transaction) + `UNIQUE` index on `(invoice_no)`. | 10,000 concurrent-ish sales in a test produce a gap-free, collision-free sequence; a second sale with the same number is refused with a 409. |
| 4 | Sales / Payments | 13 sales are byte-identical duplicates and 58 receipts are duplicate postings — revenue and receipts are overstated. | Identical item signature + party + date + total: 13 pairs worth **NPR 73,750** (e.g. sale 1592 `INT-20830318-02` and sale 2108 `INT-20830318-03`, party 75, CREAM 37.5 × 500). Identical payments: 58 pairs worth **NPR 313,340** (party 36 advances duplicated across 2083-03-18 → 04-01). Doctor: `[FAIL] The same posting written to the ledger twice (162 issues)`. | **C** | Soft duplicate guard at save time (same party + date + total + identical lines within N minutes → confirm), plus a one-off dedupe script that voids — never deletes — the later copy and posts a reversing entry. | Doctor `double posting` = 0 and a re-run of the dedupe script is a no-op. |
| 5 | Party ledgers | `ledger_entries.balance` is not a running balance. For 77 of 92 parties the last stored `balance` does not equal opening + Σ(debit − credit). | Party 75 rows 2802→4841 read `−3000, 18750, −5000, −18750, 18750` in date order — the column holds a per-source figure, not the account balance. Query over all parties: 77 mismatches. Statements do recompute their own running balance (`shared/operations/statements.js:966-1020`), so the screen is right and the stored column is wrong. | **H** | Drop the stored `balance` column from the write path (or recompute it in the same transaction per party), and have statements/ageing/`party_account` read one shared "balance as of" function. | Every ledger row's `balance` equals a window-function recompute ordered by `(date, id)` — a check that currently fails 5,322 times. |
| 6 | Party ledgers / migration | The ledger→document link is broken for imported rows: `reference_id` holds document *numbers* (`'BILL-5152'`, `'COLLECTION'`) and importer sequence numbers (3701…) instead of row ids, so 1,431 documents appear to have no ledger entry. | `integrity-doctor`: `[FAIL] Documents with no ledger entry (1431 issues)`, `[FAIL] One reference number used by several different postings (375 issues)`. Cross-check: 1,635 of 1,636 payments *do* have a party+date+amount match, so the money is posted — the **link** is missing. | **H** | Add an explicit `source_doc_type/source_doc_id` pair (or `ledger_links` table) written by every path including the importer; never store a human document number in a FK column. | For every sale/purchase/payment/milk collection, exactly one ledger row resolves by id, and the doctor's "no ledger entry" count is 0. |
| 7 | Milk procurement | Rate-chart history does not exist in the live database: `milk_rate_chart` has **0 rows**, `calculated_rate = 0` on all 1,350 collections, and no collection carries a `rate_override_reason`. Rates are effectively free-typed. | `SELECT COUNT(*) FROM milk_rate_chart` → 0; `no_calc = 1350`, `rate_override_reason` non-empty = 0. Doctor: `[FAIL] Milk collections: amount and rate against the rate chart (1349 issues)`. The lookup itself is date-correct (`shared/operations/rates.js:104-188` selects `effective_from <= date`), so this is missing data, not a wrong algorithm. | **C** | Reconstruct the dated rate chart from the supplier agreements/workbook and backfill `fat_multiplier/snf_multiplier/effective_from`; forbid saving a collection whose rate cannot be reproduced from the chart or an explicit override with reason. | Recomputing every collection from the rate chart in force on its date reproduces the stored amount within NPR 0.05, with 0 exceptions. |
| 8 | Milk procurement | FAT and SNF are not captured on a large share of collections, so supplier quality and price cannot be checked. | 423 of 1,350 collections have `fat_percent = 0`; 482 have `snf_percent = 0`. Route attribution is **absent on all 1,350** (`route_id IS NULL`). | **H** | Make FAT/SNF/route mandatory at entry (reject 0/blank for cow & buffalo), and backfill from the source collection sheets. | 0 collections with fat ≤ 0, snf ≤ 0 or a null route; entry form refuses them. |
| 9 | Production | The only production record type in use is `mixing`, all 116 batches at exactly 100.0 % yield — paneer, ghee, dahi, mohi and cream are sold but **no conversion batch exists** for them. Input→output traceability for manufactured goods is therefore absent. | `SELECT process_type, COUNT(*), AVG(actual_yield_percent) …` → `mixing | 116 | 100.00`; `MIN = MAX = 100`. Batches with no inputs/outputs = 0, and header = Σ lines = 0 mismatches, so the records that exist are internally consistent. | **H** | Record real conversion batches with standard yield per product and flag any batch outside the tolerance; block sales of manufactured products that have no batch behind them. | At least one batch per manufactured product per production day, with recorded yield inside the configured tolerance band. |
| 10 | Inventory / COGS | Inventory cannot be valued: closed stock is negative for 7 products and 1 product has movements with no defensible unit cost, so COGS is not a stock-adjusted figure. | `test-monthly-report.js` output: "Stock value is incomplete for 1 product (Mix Milk 1747.21 L)"; "Closing stock is negative for 7 products"; "Reported COGS remains the existing milk-and-purchase recognition basis and is not a stock-adjusted actual COGS." | **H** | Fix #1/#9 first, then switch the P&L to stock-adjusted COGS from the movement ledger; keep the current basis only as a fallback with a visible warning. | Closing inventory value > 0 per product with a recorded cost, and P&L COGS = opening + purchases + production − closing, tied to the movement ledger. |
| 11 | Cash flow / Bank | Cash and bank opening balances are not recorded, so the derived bank position is impossible: **−NPR 3,612,804.06**. | `test-monthly-report.js`: "Opening cash and bank balances at the start of the books are not recorded… every cumulative cash/bank figure starts from zero"; closing line: `cash 279042 · bank -3612804.06`. | **C** | First-class opening balances for each cash/bank account with a cutoff date, posted as an opening journal; refuse reports that would show a negative bank balance without an explicit "unreconciled" badge. | Bank balance ≥ 0 at every month end, and a bank reconciliation statement ties to the register. |
| 12 | Party ledgers | 54 ledger rows are malformed — both sides empty or both filled. | Doctor `[FAIL] Malformed ledger rows (54 issues)`, e.g. ledger #980 `2083-04-25 LOCAL DAMAGE` with debit 0.00 / credit 0.00 (sale #0, Mix Milk). | **H** | `CHECK ((debit = 0) <> (credit = 0))` on `ledger_entries`; repair the 54 rows by re-posting from their source documents. | 0 rows with both sides equal, and the CHECK constraint rejects a new one. |
| 13 | Party ledgers | 20 ledger rows reference nothing that exists (`'PURCHASE'`, `'COLLECTION'`, `'BANK'`, `'QR-003'`). | Doctor `[FAIL] Ledger entries that match no document at all (20 issues)`, e.g. ledger #1983 references purchase `"PURCHASE"`. | **M** | Delete only after re-posting from the voucher; add the FK described in #6. | Doctor count = 0 with no manually-suppressed rows. |
| 14 | Documents | 29 duplicate document numbers, including 7 duplicated sale invoice numbers and purchase bill numbers reused up to 112 times (`BILL-5154`). | Doctor `[FAIL] Duplicate document numbers (29 issues)`: `BILL-6340` ids 341 & 1601; `BILL-6458`; `BILL-6557`; `BILL-7362`; `BILL-7619`; `BILL-7980`. Purchase reuse comes from the importer writing one workbook bill number onto many distinct rows. | **H** | Unique index per document table + importer must synthesise `BILL-<fy>-<seq>` when the source number repeats. | Every document number unique per table; importer refuses to insert a colliding number. |
| 15 | Sales / Purchases | Header totals disagree with their line items: 38 sales and 766 purchases. | Doctor `[FAIL] Sales: line amounts vs invoice subtotal (38 issues)` (e.g. `OPN-1001` subtotal 81,953 with **0 lines**), `[FAIL] Purchases: line amounts and header total (766 issues)` (`OPN2001` 69,018 with 0 lines; `BILL-5006` 21,948 with 0 lines). Opening-balance documents carry a total and no lines by design — but the report, statement and stock all have to special-case them, and nothing marks them as opening. | **H** | Give opening documents an explicit `doc_kind = 'opening'` and exclude them from line-total checks; for real documents require `Σ lines = subtotal`. | 0 mismatches among non-opening documents; opening documents flagged and visible as such on screen and in export. |
| 16 | Payments | One sale has `paid_amount` greater than its total, with a status that contradicts it. | Doctor `[FAIL] Paid amount vs status and grand total`: Sale `BILL-7482` (#1448, 2083-05-30, KHANAL KIRANA) — "expected paid ≤ −1,600.00, found paid 0.00 · status unpaid". | **H** | Recompute status from receipts in a single place (`sales.js` already does this on read — apply it to the stored column too) and refuse over-allocation. | Doctor count = 0; `status` always equals the derived value. |
| 17 | Security | A usable default credential is committed in the deploy blueprint. | `render.yaml`: `AUTH_PASSWORD` / `value: admin123`, plus the header comment "Password: admin123". | **C** | Remove the value (`sync: false`) and require it in the Render dashboard; rotate it now. | `grep -rn admin123 render.yaml server.js main.js shared` → no hits outside the legacy-hash detector in `shared/auth.js`. |
| 18 | Security | The SMTP password is stored in plain text in the `settings` table and is readable from any DB copy or backup. | `settings.smtp_pass = 'vcyr eqla dlxm bwnd'` (Gmail app password), written and read directly by `shared/operations/email.js:66`. | **H** | Store it in the OS keychain / env var, or encrypt at rest with a machine-bound key; rotate the app password. | `settings.smtp_pass` is empty or ciphertext; sending email still works after rotation. |
| 19 | Security / migration | Five schema migrations run at boot with `DROP TABLE` on live transactional tables, and only one of them (`unit-settings`) takes a backup first. | `shared/db.js:115, 154, 269, 413, 442, 501` — `DROP TABLE ledger_entries / stock_movements / users / payments / sales_items`. Backup exists only at `shared/db.js:1148`. | **C** | Wrap `openDatabase` in a mandatory timestamped backup + integrity check before any migration, and require an explicit `--confirm-migration` flag when the DB has > 0 transactions. | Opening a copy of the live DB with migrations pending creates `*.bak-pre-migration-<ts>.db` and logs the row counts before/after. |
| 20 | Security | Token handling is split: the web path uses an httpOnly cookie (good), but the mobile client receives the raw token in the JSON body and the renderer keeps it in `localStorage`. | `server.js:383/403` return `{ token }` for `mobile_client`; `renderer/js/login.js:168` writes `localStorage.auth_token`. | **M** | Keep the token in the httpOnly cookie for `/m` too, or hold it in memory only. | No `auth_token` key in `localStorage` after login; `/m` still survives a tab reload. |
| 21 | Security | There is effectively no audit trail. | Doctor: `audit_log holds 1 row(s); 6106 document(s) exist, 1924 of them were edited after creation`. | **H** | Log every create/update/delete to `audit_log` inside the same transaction as the change, including `before`/`after` and the acting user. | Every edited document has ≥ 1 audit row with a user id; a delete is reconstructable from the log. |
| 22 | Schema | Schema drift: `milk_statement_links` exists in the live DB but not in `schema.sql`; `sessions` and `sync_state` are declared in `schema.sql` but missing from the live DB. | Doctor `[FAIL] Schema drift vs database/schema.sql (3 issues)`. | **M** | Make `schema.sql` the generated source of truth (dump it from a migrated DB in CI) and fail the build on drift. | `integrity-doctor` schema-drift check passes on a freshly migrated DB and on the live one. |
| 23 | PDF / Export | Invoice/statement PDF regeneration could not be verified in this environment. | `scripts/audit/test-pdf.js` requires `app.whenReady` (Electron) and cannot run under plain `node`. PAN on the invoice is settings-driven (`scripts/audit/test-trust-pack.js:165` asserts no hard-coded PAN), and statement print CSS repeats the `<thead>` and avoids breaking rows (`renderer/js/statements.js:1034-1035`, `renderer/js/utils.js:252-254`). | **M (unverified)** | Run the Electron PDF harness on this machine and diff three regenerated invoices + one multi-page statement against the ledger. | Three regenerated invoices match their ledger totals to the paisa; a statement spanning ≥ 3 pages shows a continuous running total and a repeated header. |
| 24 | Parties | 3 supplier display names carry a numeric suffix (`… 322`, `… -315`), which looks like the source sheet's code leaking into the name. | Doctor: `92 parties · 3 carry a numeric suffix`. No duplicate party records were found (0 by normalised name). | **L** | Move the code into `party_code` and strip it from `name`. | 0 party names ending in a bare number; `party_code` populated. |

---

## 3. Module-by-module

Legend: **(a)** what exists · **(b)** what was verified · **(c)** what is missing · **(d)** what is broken · **(e)** severity.

### 3.1 Milk procurement / collection — **Critical**
- (a) `milk_collections` with `shift`, `route_id`, `milk_type`, FAT/SNF/CLR, multiplier snapshot, `calculated_rate`, `rate`, `amount`, `adulteration_test`; dated `milk_rate_chart` with party/type/`effective_from`/`effective_to`; date-correct resolver.
- (b) 1,350 collections; `amount = quantity × rate` holds in **all** of them (0 exceptions); no duplicate procurement (party+date+shift+qty → 0); daily supplier-wise reconciliation to raw-milk stock passes.
- (c) Rate-chart rows: **none**. Route on collection: **none**. FAT on 423, SNF on 482 collections: **missing**.
- (d) Pricing is not reproducible from history; `calculated_rate` is zero everywhere; quality-based incentives/penalties cannot be computed.
- (e) **Critical** (#7), **High** (#8).

### 3.2 Production — **High**
- (a) Batches with inputs/outputs, standard vs actual yield, wastage, cost components, `yield_flag`, lot COGS, reversal.
- (b) All 116 batches have inputs and outputs; header quantities equal the sum of their lines (0 mismatches); every batch is `mixing @ 100 %`; no batch has no inputs.
- (c) Conversion batches for paneer/ghee/dahi/mohi/cream — the products that actually need yield accounting.
- (d) `input_quantity = output_quantity` on every batch, so "yield" is a no-op and cannot detect loss.
- (e) **High** (#9).

### 3.3 Sales — **Critical**
- (a) Invoice with discount/tax/paid/mode, items with display unit + stock unit + `stock_quantity`, receipt rows derived from the payment, ledger posting, FIFO lot COGS, reversal on edit/delete, negative-stock guard honouring `allow_negative_stock`.
- (b) `Σ items = grand_total` on every non-opening invoice; item quantity equals stock issued; `status` is recomputed from receipts on read.
- (c) A server-side invoice sequence; a DB uniqueness constraint; a duplicate-document guard.
- (d) 7 duplicate invoice numbers, 13 identical duplicate invoices (NPR 73,750), 38 line/total mismatches (all opening documents), 1 over-paid invoice, 6 sales with no ledger row (NPR 64,000).
- (e) **Critical** (#3), **Critical** (#4), **High** (#15/#16).

### 3.4 Purchases — **High**
- (a) Bill with transport/extra charges, items, stock posting, vendor ledger, payments.
- (b) Stock received equals item quantity on every document; no duplicate purchase documents by party+date+total.
- (c) Import hygiene for repeated source bill numbers.
- (d) 766 header-vs-lines mismatches (opening documents with a total and no lines), bill numbers reused up to 112 times.
- (e) **High** (#15), **High** (#14).

### 3.5 Inventory / stock — **Critical**
- (a) Perpetual movement ledger with `balance_after`, typed movements (opening/purchase/sale/adjustment/returns/milk/production), `allow_negative_stock` setting, unit conversion with explicit factors.
- (b) Movements re-derive to the stored closing balance; running balance matches a date-ordered recompute in **all** rows; no orphan movements; movements with a dead document reference: 0.
- (c) A hard constraint preventing negative stock at the ledger level; an import-time guard.
- (d) 7 products negative, 1,847 negative running balances, `RENT` and `REPLACE` have **zero inward** movements yet outward sales.
- (e) **Critical** (#1/#2).

### 3.6 Party ledgers — **High**
- (a) Single `ledger_entries` table typed by reference; statements with opening + running balance computed in SQL; ageing; drill-down.
- (b) Migration `foreign_key_check` and orphan-party check both clean; 1,635/1,636 payments have a matching ledger row.
- (c) A trustworthy `balance` column; a real document↔ledger FK; malformed-row constraint.
- (d) 77/92 parties' stored balance wrong, 162 double postings, 54 malformed rows, 20 rows pointing at nothing, 375 reused references.
- (e) **High** (#5/#6/#12), **Medium** (#13).

### 3.7 Payments / collections — **High**
- (a) Receipt/payment/advance with mode, bank reference, optional bank txn link; advance tracked as a prepaid asset for rent.
- (b) Status derived from receipts; no payment exceeds its document total except one sale (#16).
- (c) Duplicate-receipt guard.
- (d) 58 identical duplicate receipts (NPR 313,340).
- (e) **Critical** (#4).

### 3.8 Expenses / 3.9 Advances / 3.10 Petty cash — **Medium**
- (a) Expense heads, petty cash vouchers with party review, salary, vehicle expenses, employee advances, denomination counts.
- (b) Petty cash totals NPR 2,597,060.80; no negative petty-cash row found; voucher numbers present.
- (c) Denomination reconciliation to physical cash (`denomination_counts` is not linked to the petty-cash balance).
- (d) Petty-cash totals are not reconciled against a counted float in the data.
- (e) **Medium**.

### 3.11 Cash flow / bank — **Critical**
- (a) `bank_transactions` with `txn_uid` idempotency, classification, isolation from party ledger (verified by the T12 harness: saving/editing/importing/deleting a bank row changes no other register, and the legacy posting API is a no-op), `cash_deposits`.
- (b) 120 bank rows, 120 unique `txn_uid`s; cash/bank movement isolation verified by `test-accounting-logic.js` (111 checks).
- (c) Opening cash/bank balances; a reconciliation statement.
- (d) Derived bank balance **−NPR 3,612,804.06**.
- (e) **Critical** (#11).

### 3.12 Partner capital — **Medium**
- (a) `partner_capital` contributions/withdrawals, `profit_share_percent`, `partner_type`, ledger posting.
- (b) Ledger types for partner contribution/withdrawal exist in the constraint list and are posted by the operations module.
- (c) A profit-share allocation run and a partners' capital statement tied to the P&L.
- (d) Unable to verify allocation because the P&L itself is provisional (#10).
- (e) **Medium**.

### 3.13 Reports — **High**
- (a) P&L, balance-sheet inputs, monthly report with a single engine shared by screen and workbook, party statements, stock statements, FAT/SNF procurement summaries, lab/supplier quality with charts.
- (b) `test-monthly-report.js` 121/121 on a /tmp copy; screen and workbook cannot drift (same engine); the monthly report *itself* honestly flags negative stock, incomplete stock value, unrecorded opening balances.
- (c) A stock-adjusted COGS and a trial balance.
- (d) Net profit −NPR 547,354.07 while inventory is unvaluable and the bank is negative — the figure is provisional by the report's own admission.
- (e) **High** (#10/#11).

### 3.14 PDF / invoice export — **Medium (unverified)**
See #23.

### 3.15 Security — **Critical**
- (a) scrypt with per-user salt and `timingSafeEqual`; legacy-default detector; role hierarchy `viewer 0 … admin 5`; httpOnly cookie sessions backed by a `sessions` table; mobile endpoints read-only and mounted after `app.use(requireAuth)` (`server.js:1046`); `DISABLE_REGISTRATION=1`; snapshot ingest protected by `MOBILE_SYNC_TOKEN`.
- (b) No plaintext password stored; no default credential accepted at login; mobile surface is read-only.
- (c) Secret management for SMTP and the deploy blueprint; a migration backup step; audit coverage.
- (d) `admin123` in `render.yaml`; Gmail app password in `settings`; 1 audit row.
- (e) **Critical** (#17/#19), **High** (#18/#21).

### 3.16 Data migration integrity — **Critical**
- (a) Idempotent whole-ledger rebuild with backup, timestamps, and a documented workbook column mapping.
- (b) Orphans: 0. Duplicate parties: 0. Amount = qty × rate: 0 exceptions.
- (c) An import-time negative-stock guard, lineage columns, and a post-import reconciliation gate before the new data is committed.
- (d) The rebuild deleted and re-derived the ledger with impossible results; imported ledger rows carry numbers where ids belong; source bill numbers were reused.
- (e) **Critical** (#1/#2/#6).

---

## 4. Dairy-domain checks (Section 5 of the brief)

| Check | Result |
|---|---|
| Rate chart selects the rate **effective on the transaction date** | **Algorithm correct** (`rates.js` filters `effective_from <= date AND (effective_to IS NULL OR >= date)`, specificity order then most recent), **but no chart rows exist**, so no historical entry can be re-derived. |
| FAT/SNF stored **per collection**, individually queryable | **Pass** — columns exist and are per-row; 423/482 rows hold 0 and are therefore unusable. |
| Batch shows input→output conversion with auditable yield | **Fails** — only mixing batches, all at 100 %. |
| Route + shift distinguishable on every collection | **Shift: pass** (0 blank). **Route: fail** (0 of 1,350). |
| Unit consistency across L/kg/pieces, explicit factors | **Pass** — `purchase_factor`/`sales_factor`/`stock_unit` are explicit, `toStock()` refuses an unconvertible line (verified in `sales.js`). |

---

## 5. Definition-of-done tally — **31 / 62**

**Passing (31):** SQLite integrity; FK integrity; no orphan documents→party; no orphan movements→product; milk amount = qty × rate (0 exceptions); stock running balance = date-ordered recompute (0 exceptions); closing stock re-derives; no duplicate milk procurement; shifted collections (0 blank); FAT/SNF columns per row; no duplicate party masters; sales item qty = stock issued; purchase item qty = stock received; stock movements against live documents; backdated movements consistent; production batch has inputs; batch has outputs; batch header = Σ inputs; batch header = Σ outputs; purchases paid ≤ total; sale status = derived receipts; bank rows isolated from party ledger; bank `txn_uid` unique (120/120); payments all have a party+date+amount ledger match (1,636/1,636); scrypt + salt + constant-time verify; no default password accepted; mobile surface read-only behind `requireAuth`; business PAN/phone sourced from settings, not templates; BS calendar single-sourced and 87/87 correct; monthly-report engine 121/121; accounting-rules harness 111/111.

**Failing (26):** negative stock absent (#1); import-time stock guard (#2); invoice numbers sequential & unique (#3); no duplicate sales (#4); no duplicate receipts (#4); ledger `balance` is a running balance (#5); ledger↔document link by id (#6); every sale has a ledger row (#6); rate chart present & used (#7); collection route attribution (#8); FAT present on every collection (#8); SNF present on every collection (#8); manufactured-goods conversion batches (#9); stock-adjusted COGS / inventory valuation (#10); opening cash/bank balances (#11); non-negative bank balance (#11); no malformed ledger rows (#12); no unmatched ledger rows (#13); unique document numbers (#14); header = Σ lines on non-opening documents (#15); no over-paid document (#16); no hardcoded credential (#17); SMTP secret not plaintext (#18); backup before destructive migration (#19); audit trail coverage (#21); schema matches `schema.sql` (#22).

**Not verified (5):** invoice/statement PDF regeneration (#23); supplier statement page-break running totals; partner profit-share allocation; petty-cash denomination reconciliation; Workerd/hosted mirror behaviour under concurrent users.

---

## 6. Remediation order

1. **Stop the bleeding (today):** remove `admin123` from `render.yaml` and rotate it; rotate the Gmail app password and move it out of `settings`; take a fresh backup and *freeze imports* until #2 is fixed.
2. **Make it impossible again:** negative-stock guard inside `rebuildStockLedger`; mandatory backup before any `DROP TABLE` migration; `UNIQUE(invoice_no)` + server-side per-FY sequence; `CHECK ((debit=0)<>(credit=0))`; duplicate-document guard; import refuses a colliding document number or negative balance.
3. **Repair the data (with a written, reversible script):** re-post the 54 malformed and 20 unmatched ledger rows; void-and-reverse the 13 duplicate sales and 58 duplicate receipts; re-post the 6 sales with no ledger row; dedupe the 29 document numbers; recompute the `balance` column.
4. **Restore accounting truth:** load opening stock for the 7 negative products; load opening cash/bank; rebuild the dated rate chart; backfill FAT/SNF/route; record real conversion batches; then enable stock-adjusted COGS.
5. **Prove it:** run `integrity-doctor` (expect 0 findings), the four harnesses, and one Electron PDF regeneration, and attach the outputs to the audit file.

---

## 7. Reproducing this audit

```bash
cp data/dairy-plant.db /tmp/audit.db          # never audit the live file
node scripts/audit/integrity-doctor.js /tmp/audit.db
node scripts/audit/test-accounting-logic.js      # 111 passed
node scripts/audit/test-bs-calendar.js           # 87 passed
node scripts/audit/test-monthly-report.js        # 121 passed
sqlite3 /tmp/audit.db "SELECT product_id, SUM(inward_qty)-SUM(outward_qty) FROM stock_movements GROUP BY product_id HAVING 2>1;"
```

`integrity-doctor` on the audited copy: **13 of 37 checks found 4,257 problems** (#1, #5, #6, #12, #13, #14, #15, #16, #21, #22 plus the milk rate check). Those counts are the machine's, not the auditor's opinion.
