# v1.4.89 — Statutory compliance modules (Phase 2)

Adds the remaining compliance controls on top of the v1.4.88 billing controls.

## What changed

- VAT tax invoice content: seller PAN/VAT, buyer PAN, line VAT, taxable and
  exempt split, VAT amount, amount in words and QR. Shown on the sale print/PDF
  and in the new Compliance Center.
- Product tax categories: VAT 13%, VAT 5%, exempt, zero-rated. When VAT is
  registered, the server calculates VAT on new sales.
- QR code: pure-JS QR encoder, included on the tax invoice print/PDF.
- CBMS export queue: build payloads, queue invoices and export a batch. Live
  posting only runs when a CBMS URL/key is configured. No IRD approval is claimed.
- Credit notes and debit notes (sales and purchase returns) with CN-/DN-
  numbering, stock movement, party ledger effect and controlled cancellation.
- General ledger reports: derived balanced journal, Trial Balance, Balance Sheet
  and Cash Flow Statement.
- TDS register and report by section and party.
- Fixed asset register with straight-line depreciation, schedule and disposal.
- Document attachments stored beside the database with a SHA-256 checksum.
- Encrypted backup (AES-256-GCM + PBKDF2-SHA256) and decrypt/restore helper.
- New screen: Statutory Compliance (VAT invoice, product tax, notes, ledger,
  TDS, fixed assets, attachments, CBMS).

## Database

Migration 46 is additive. It adds columns to products, sales and purchases and
creates credit_notes, credit_note_items, tds_entries, fixed_assets, attachments
and cbms_submissions. No existing row or invoice number is changed.

## Still requires outside approval

IRD listing/permission, CBMS credentials and a live test transmission, VAT
registration confirmation and Chartered Accountant sign-off.
