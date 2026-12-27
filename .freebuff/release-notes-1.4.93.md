# v1.4.93 — Fat, CLR and SNF Laboratory Calculator

## What is new
- **Fat, CLR and SNF calculator** in the Laboratory screen and in the Milk Collection entry form.
- **Two CLR modes:** automatic (observed LR + milk temperature corrected with the configured lactometer method) and manual (already-corrected CLR; no second correction is applied).
- **Configurable Richmond formula** stored in Laboratory Settings: SNF = (CLR / 4) + (0.21 × Fat) + 0.36. Formula version, coefficients and display rounding (0–4 decimals) can be changed by an admin. Full internal precision is kept.
- **Laboratory validation:** blank, non-numeric and negative inputs are rejected. Configurable realistic ranges flag unusual results. A configurable low-SNF alert threshold marks low results.
- **Manual SNF vs calculated SNF:** manually entered SNF needs a reason and is stored separately. The formula result is kept in the history.
- **Approval trail:** every result stores who performed it (operator) and who approved it, with time. Approvals and changes go to the audit log.
- **Historical data is preserved:** recalculation adds a history row and never rewrites old results. No existing laboratory row or supplier payment is changed.
- **New reports** (screen, Print / PDF and Excel): Daily Fat and SNF, Supplier-wise averages, Cow vs Buffalo, Morning vs Evening, Low-SNF Alert, Abnormal Test, Date-range Laboratory Register. The SNF report now shows CLR mode, SNF source, flags, operator and approver.
- **Milk Collection form:** live Fat / CLR / SNF calculator. Buttons let the operator copy the SNF into the collection fields (rate uses the active rate chart) or save a lab result linked to the collection.

## Database
- Migration 48 adds columns only: sample shift, CLR mode, manual CLR, SNF source, manual SNF and reason, display decimals, flag status and flags, approver and approval time. It also creates the laboratory tables on a database that does not have them yet.
- Backup before this release: `backup/pre-lab-snf-*`.

## Note on the example in the request
The formula (27 / 4) + (0.21 × 5) + 0.36 gives **8.16%**, not 8.61%. The software follows the formula. Tests cover 8.16 and other cases.

## Tests
- `scripts/audit/test-lab-snf-calculator.js`: 105 passed, 0 failed.
- `scripts/audit/test-lab.js`: 138 passed, 0 failed.
- HTTP smoke test on a temporary database copy: login, `/api/lab/preview`, `/api/lab/settings` OK.
- UI screens were not viewed in a desktop window for this release.
