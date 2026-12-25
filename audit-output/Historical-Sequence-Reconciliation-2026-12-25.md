# Historical Sequence Reconciliation Report

**Date:** 2026-12-25  
**Database (read-only):** `/Users/sushilgautam/Library/Application Support/prarambha-account-stock/data/dairy-plant.db`  
**Scope:** Existing sales invoices and receipt/payment/advance rows before the statutory numbering upgrade.  
**Mode:** READ ONLY. No historical number was changed, reused, deleted or fabricated.

## 1. Summary

| Document / check | Count |
|---|---:|
| Sales invoices total | 3243 |
| Legacy `BILL-` numbers | 3175 |
| Opening `OPN-` numbers | 19 |
| Controlled `INV-YYYY-NNNNN` numbers | 0 |
| Other non-standard numbers | 49 |
| Blank invoice numbers | 0 |
| Duplicate invoice numbers (groups) | 4 |
| Rows inside duplicate groups | 8 |
| Invalid / non-standard invoice dates | 0 |
| Payments/receipts/advances total | 2314 |
| Historical receipts/payments without a controlled receipt number | 2314 |

## 2. Sales invoices by fiscal year

| Fiscal Year | Invoices | First Date | Last Date | Cancelled | Duplicate Numbers |
|---|---:|---|---|---:|---:|
| 2082 | 345 | 2083-03-15 | 2083-03-32 | 0 | 0 |
| 2083 | 2898 | 2083-04-01 | 2083-08-29 | 0 | 4 |

## 3. Receipts, payments and advances by fiscal year

| Fiscal Year | Type | Count | Controlled Numbered | Unnumbered |
|---|---|---:|---:|---:|
| 2082 | Advance Receipt / Payment | 15 | 0 | 15 |
| 2082 | Payment Voucher | 3 | 0 | 3 |
| 2082 | Cash Collection Receipt | 209 | 0 | 209 |
| 2083 | Advance Receipt / Payment | 59 | 0 | 59 |
| 2083 | Payment Voucher | 80 | 0 | 80 |
| 2083 | Cash Collection Receipt | 1948 | 0 | 1948 |

## 4. Duplicate invoice numbers (do not silently renumber)

| Invoice No | Record ID | Date | Party ID | Total |
|---|---:|---|---:|---:|
| BILL-6458 | 27189 | 2083-04-14 | 21 | 10685.00 |
| BILL-6458 | 27190 | 2083-04-14 | 29 | 200.00 |
| BILL-6557 | 27121 | 2083-04-11 | 19 | 1275.00 |
| BILL-6557 | 27167 | 2083-04-13 | 29 | 2100.00 |
| BILL-7980 | 28529 | 2083-06-24 | 49 | 850.00 |
| BILL-7980 | 28582 | 2083-06-26 | 29 | 800.00 |
| BILL-9361 | 29758 | 2083-08-25 | 27 | 200.00 |
| BILL-9361 | 29759 | 2083-08-25 | 65 | 200.00 |

## 5. Missing-number analysis

Historical sales use legacy `BILL-` and opening `OPN-` numbers, not the controlled `INV-YYYY-NNNNN` series. Because the old numbers were manually created, a numerical gap between them cannot be treated as a missing official sequence. The register reports them as legacy/unnumbered. For new documents, gaps will be detected automatically by the Number Sequence Register.


## 6. Exceptions register (2371 rows)

The full list is in `Historical-Sequence-Exceptions-2026-12-25.csv`.

| Priority | Document Type | Number | Record ID | Date | Issue | Recommendation |
|---|---|---|---:|---|---|---|
| High | Sales Invoice | BILL-6458 | 27189 | 2083-04-14 | Duplicate invoice number in historical data | Investigate the duplicate pair; correct only after authorised review. Keep the original number history. |
| High | Sales Invoice | BILL-6458 | 27190 | 2083-04-14 | Duplicate invoice number in historical data | Investigate the duplicate pair; correct only after authorised review. Keep the original number history. |
| High | Sales Invoice | BILL-6557 | 27121 | 2083-04-11 | Duplicate invoice number in historical data | Investigate the duplicate pair; correct only after authorised review. Keep the original number history. |
| High | Sales Invoice | BILL-6557 | 27167 | 2083-04-13 | Duplicate invoice number in historical data | Investigate the duplicate pair; correct only after authorised review. Keep the original number history. |
| High | Sales Invoice | BILL-7980 | 28529 | 2083-06-24 | Duplicate invoice number in historical data | Investigate the duplicate pair; correct only after authorised review. Keep the original number history. |
| High | Sales Invoice | BILL-7980 | 28582 | 2083-06-26 | Duplicate invoice number in historical data | Investigate the duplicate pair; correct only after authorised review. Keep the original number history. |
| High | Sales Invoice | BILL-9361 | 29758 | 2083-08-25 | Duplicate invoice number in historical data | Investigate the duplicate pair; correct only after authorised review. Keep the original number history. |
| High | Sales Invoice | BILL-9361 | 29759 | 2083-08-25 | Duplicate invoice number in historical data | Investigate the duplicate pair; correct only after authorised review. Keep the original number history. |
| Medium | Sales Invoice | FP0101 | 27384 | 2083-04-25 | Non-standard historical invoice number pattern | Keep as-is. It predates the controlled series. Do not renumber without approval. |
| Medium | Sales Invoice | LD0001 | 27386 | 2083-04-25 | Non-standard historical invoice number pattern | Keep as-is. It predates the controlled series. Do not renumber without approval. |
| Medium | Sales Invoice | FP0102 | 27387 | 2083-03-18 | Non-standard historical invoice number pattern | Keep as-is. It predates the controlled series. Do not renumber without approval. |
| Medium | Sales Invoice | FP0103 | 27388 | 2083-03-20 | Non-standard historical invoice number pattern | Keep as-is. It predates the controlled series. Do not renumber without approval. |
| Medium | Sales Invoice | FP0104 | 27389 | 2083-03-24 | Non-standard historical invoice number pattern | Keep as-is. It predates the controlled series. Do not renumber without approval. |
| Medium | Sales Invoice | FP0105 | 27390 | 2083-03-28 | Non-standard historical invoice number pattern | Keep as-is. It predates the controlled series. Do not renumber without approval. |
| Medium | Sales Invoice | FP0106 | 27391 | 2083-06-07 | Non-standard historical invoice number pattern | Keep as-is. It predates the controlled series. Do not renumber without approval. |
| Medium | Sales Invoice | FP0107 | 27392 | 2083-06-09 | Non-standard historical invoice number pattern | Keep as-is. It predates the controlled series. Do not renumber without approval. |
| Medium | Sales Invoice | LD0002 | 27431 | 2083-04-30 | Non-standard historical invoice number pattern | Keep as-is. It predates the controlled series. Do not renumber without approval. |
| Medium | Sales Invoice | FP0108 | 27500 | 2083-04-31 | Non-standard historical invoice number pattern | Keep as-is. It predates the controlled series. Do not renumber without approval. |
| Medium | Sales Invoice | LD0003 | 27515 | 2083-05-01 | Non-standard historical invoice number pattern | Keep as-is. It predates the controlled series. Do not renumber without approval. |
| Medium | Sales Invoice | LD0004 | 27934 | 2083-05-24 | Non-standard historical invoice number pattern | Keep as-is. It predates the controlled series. Do not renumber without approval. |
| Medium | Sales Invoice | FP0109 | 28079 | 2083-05-31 | Non-standard historical invoice number pattern | Keep as-is. It predates the controlled series. Do not renumber without approval. |
| Medium | Sales Invoice | FP0110 | 28080 | 2083-05-31 | Non-standard historical invoice number pattern | Keep as-is. It predates the controlled series. Do not renumber without approval. |
| Medium | Sales Invoice | FP0111 | 28081 | 2083-05-13 | Non-standard historical invoice number pattern | Keep as-is. It predates the controlled series. Do not renumber without approval. |
| Medium | Sales Invoice | FP0112 | 28324 | 2083-06-13 | Non-standard historical invoice number pattern | Keep as-is. It predates the controlled series. Do not renumber without approval. |
| Medium | Sales Invoice | FP0113 | 28538 | 2083-06-24 | Non-standard historical invoice number pattern | Keep as-is. It predates the controlled series. Do not renumber without approval. |
| Medium | Sales Invoice | FP0114 | 28583 | 2083-06-26 | Non-standard historical invoice number pattern | Keep as-is. It predates the controlled series. Do not renumber without approval. |
| Medium | Sales Invoice | FP0115 | 28623 | 2083-06-28 | Non-standard historical invoice number pattern | Keep as-is. It predates the controlled series. Do not renumber without approval. |
| Medium | Sales Invoice | FP0116 | 28644 | 2083-06-29 | Non-standard historical invoice number pattern | Keep as-is. It predates the controlled series. Do not renumber without approval. |
| Medium | Sales Invoice | FP0117 | 28679 | 2083-06-31 | Non-standard historical invoice number pattern | Keep as-is. It predates the controlled series. Do not renumber without approval. |
| Medium | Sales Invoice | FP0118 | 28680 | 2083-06-17 | Non-standard historical invoice number pattern | Keep as-is. It predates the controlled series. Do not renumber without approval. |
| Medium | Sales Invoice | FP0119 | 29014 | 2083-07-18 | Non-standard historical invoice number pattern | Keep as-is. It predates the controlled series. Do not renumber without approval. |
| Medium | Sales Invoice | LO-0001 | 29110 | 2083-07-23 | Non-standard historical invoice number pattern | Keep as-is. It predates the controlled series. Do not renumber without approval. |
| Medium | Sales Invoice | FP0120 | 29673 | 2083-07-15 | Non-standard historical invoice number pattern | Keep as-is. It predates the controlled series. Do not renumber without approval. |
| Medium | Sales Invoice | FP0121 | 29674 | 2083-07-17 | Non-standard historical invoice number pattern | Keep as-is. It predates the controlled series. Do not renumber without approval. |
| Medium | Sales Invoice | FP0122 | 29675 | 2083-07-18 | Non-standard historical invoice number pattern | Keep as-is. It predates the controlled series. Do not renumber without approval. |
| Medium | Sales Invoice | FP0123 | 29676 | 2083-07-19 | Non-standard historical invoice number pattern | Keep as-is. It predates the controlled series. Do not renumber without approval. |
| Medium | Sales Invoice | FP0124 | 29677 | 2083-07-22 | Non-standard historical invoice number pattern | Keep as-is. It predates the controlled series. Do not renumber without approval. |
| Medium | Sales Invoice | FP0125 | 29678 | 2083-07-26 | Non-standard historical invoice number pattern | Keep as-is. It predates the controlled series. Do not renumber without approval. |
| Medium | Sales Invoice | FP0126 | 29679 | 2083-07-27 | Non-standard historical invoice number pattern | Keep as-is. It predates the controlled series. Do not renumber without approval. |
| Medium | Sales Invoice | FP0127 | 29680 | 2083-07-29 | Non-standard historical invoice number pattern | Keep as-is. It predates the controlled series. Do not renumber without approval. |
| Medium | Sales Invoice | FP0128 | 29681 | 2083-07-30 | Non-standard historical invoice number pattern | Keep as-is. It predates the controlled series. Do not renumber without approval. |
| Medium | Sales Invoice | LD0010 | 29682 | 2083-07-26 | Non-standard historical invoice number pattern | Keep as-is. It predates the controlled series. Do not renumber without approval. |
| Medium | Sales Invoice | FP0130 | 29683 | 2083-07-27 | Non-standard historical invoice number pattern | Keep as-is. It predates the controlled series. Do not renumber without approval. |
| Medium | Sales Invoice | FP0131 | 29684 | 2083-07-29 | Non-standard historical invoice number pattern | Keep as-is. It predates the controlled series. Do not renumber without approval. |
| Medium | Sales Invoice | FP0132 | 29685 | 2083-08-01 | Non-standard historical invoice number pattern | Keep as-is. It predates the controlled series. Do not renumber without approval. |
| Medium | Sales Invoice | FP0133 | 29686 | 2083-08-03 | Non-standard historical invoice number pattern | Keep as-is. It predates the controlled series. Do not renumber without approval. |
| Medium | Sales Invoice | FP0134 | 29687 | 2083-08-04 | Non-standard historical invoice number pattern | Keep as-is. It predates the controlled series. Do not renumber without approval. |
| Medium | Sales Invoice | FP0135 | 29688 | 2083-08-06 | Non-standard historical invoice number pattern | Keep as-is. It predates the controlled series. Do not renumber without approval. |
| Medium | Sales Invoice | FP0136 | 29689 | 2083-08-11 | Non-standard historical invoice number pattern | Keep as-is. It predates the controlled series. Do not renumber without approval. |
| Medium | Sales Invoice | FP0137 | 29690 | 2083-08-13 | Non-standard historical invoice number pattern | Keep as-is. It predates the controlled series. Do not renumber without approval. |
| Medium | Sales Invoice | FP0138 | 29691 | 2083-08-18 | Non-standard historical invoice number pattern | Keep as-is. It predates the controlled series. Do not renumber without approval. |
| Medium | Sales Invoice | FP0139 | 29692 | 2083-08-05 | Non-standard historical invoice number pattern | Keep as-is. It predates the controlled series. Do not renumber without approval. |
| Medium | Sales Invoice | FP0140 | 29693 | 2083-08-12 | Non-standard historical invoice number pattern | Keep as-is. It predates the controlled series. Do not renumber without approval. |
| Medium | Sales Invoice | FP0141 | 29694 | 2083-08-18 | Non-standard historical invoice number pattern | Keep as-is. It predates the controlled series. Do not renumber without approval. |
| Medium | Sales Invoice | FP0142 | 29834 | 2083-08-20 | Non-standard historical invoice number pattern | Keep as-is. It predates the controlled series. Do not renumber without approval. |
| Medium | Sales Invoice | FP0143 | 29835 | 2083-08-22 | Non-standard historical invoice number pattern | Keep as-is. It predates the controlled series. Do not renumber without approval. |
| Medium | Sales Invoice | FP0144 | 29836 | 2083-08-23 | Non-standard historical invoice number pattern | Keep as-is. It predates the controlled series. Do not renumber without approval. |
| Medium | Cash Receipt | (none) | 19330 | 2083-03-16 | Historical receipt/payment has no controlled number | Keep existing record. New documents after upgrade get controlled numbers. Link to manual receipt book where available. |
| Medium | Cash Receipt | (none) | 19331 | 2083-03-16 | Historical receipt/payment has no controlled number | Keep existing record. New documents after upgrade get controlled numbers. Link to manual receipt book where available. |
| Medium | Cash Receipt | (none) | 19332 | 2083-03-16 | Historical receipt/payment has no controlled number | Keep existing record. New documents after upgrade get controlled numbers. Link to manual receipt book where available. |
| Medium | Cash Receipt | (none) | 19333 | 2083-03-16 | Historical receipt/payment has no controlled number | Keep existing record. New documents after upgrade get controlled numbers. Link to manual receipt book where available. |
| Medium | Cash Receipt | (none) | 19334 | 2083-03-16 | Historical receipt/payment has no controlled number | Keep existing record. New documents after upgrade get controlled numbers. Link to manual receipt book where available. |
| Medium | Cash Receipt | (none) | 19335 | 2083-03-16 | Historical receipt/payment has no controlled number | Keep existing record. New documents after upgrade get controlled numbers. Link to manual receipt book where available. |
| Medium | Cash Receipt | (none) | 19336 | 2083-03-16 | Historical receipt/payment has no controlled number | Keep existing record. New documents after upgrade get controlled numbers. Link to manual receipt book where available. |
| Medium | Cash Receipt | (none) | 19337 | 2083-03-16 | Historical receipt/payment has no controlled number | Keep existing record. New documents after upgrade get controlled numbers. Link to manual receipt book where available. |
| Medium | Cash Receipt | (none) | 19338 | 2083-03-16 | Historical receipt/payment has no controlled number | Keep existing record. New documents after upgrade get controlled numbers. Link to manual receipt book where available. |
| Medium | Cash Receipt | (none) | 19339 | 2083-03-16 | Historical receipt/payment has no controlled number | Keep existing record. New documents after upgrade get controlled numbers. Link to manual receipt book where available. |
| Medium | Cash Receipt | (none) | 19340 | 2083-03-16 | Historical receipt/payment has no controlled number | Keep existing record. New documents after upgrade get controlled numbers. Link to manual receipt book where available. |
| Medium | Cash Receipt | (none) | 19341 | 2083-03-16 | Historical receipt/payment has no controlled number | Keep existing record. New documents after upgrade get controlled numbers. Link to manual receipt book where available. |
| Medium | Cash Receipt | (none) | 19342 | 2083-03-17 | Historical receipt/payment has no controlled number | Keep existing record. New documents after upgrade get controlled numbers. Link to manual receipt book where available. |
| Medium | Cash Receipt | (none) | 19343 | 2083-03-17 | Historical receipt/payment has no controlled number | Keep existing record. New documents after upgrade get controlled numbers. Link to manual receipt book where available. |
| Medium | Cash Receipt | (none) | 19344 | 2083-03-17 | Historical receipt/payment has no controlled number | Keep existing record. New documents after upgrade get controlled numbers. Link to manual receipt book where available. |
| Medium | Cash Receipt | (none) | 19345 | 2083-03-17 | Historical receipt/payment has no controlled number | Keep existing record. New documents after upgrade get controlled numbers. Link to manual receipt book where available. |
| Medium | Cash Receipt | (none) | 19346 | 2083-03-17 | Historical receipt/payment has no controlled number | Keep existing record. New documents after upgrade get controlled numbers. Link to manual receipt book where available. |
| Medium | Cash Receipt | (none) | 19347 | 2083-03-17 | Historical receipt/payment has no controlled number | Keep existing record. New documents after upgrade get controlled numbers. Link to manual receipt book where available. |
| Medium | Cash Receipt | (none) | 19348 | 2083-03-17 | Historical receipt/payment has no controlled number | Keep existing record. New documents after upgrade get controlled numbers. Link to manual receipt book where available. |
| Medium | Cash Receipt | (none) | 19349 | 2083-03-17 | Historical receipt/payment has no controlled number | Keep existing record. New documents after upgrade get controlled numbers. Link to manual receipt book where available. |
| Medium | Cash Receipt | (none) | 19350 | 2083-03-17 | Historical receipt/payment has no controlled number | Keep existing record. New documents after upgrade get controlled numbers. Link to manual receipt book where available. |
| Medium | Cash Receipt | (none) | 19351 | 2083-03-17 | Historical receipt/payment has no controlled number | Keep existing record. New documents after upgrade get controlled numbers. Link to manual receipt book where available. |
| Medium | Cash Receipt | (none) | 19352 | 2083-03-17 | Historical receipt/payment has no controlled number | Keep existing record. New documents after upgrade get controlled numbers. Link to manual receipt book where available. |
| … | | | | | 2291 more rows in CSV | |

## 7. Migration decision

- Existing invoice numbers were not renamed, renumbered or deleted.
- Existing receipts keep their legacy identity; new receipts start from `CR-<FY>-00001` in the controlled series.
- The sequence starts after the highest existing controlled `INV-` number for each fiscal year, if any.
- Missing or duplicate historical items require authorised review and a documented correction; the app does not fabricate them.

_Generated read-only by `scripts/audit/sequence-reconciliation.js`._
