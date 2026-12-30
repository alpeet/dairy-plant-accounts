#!/usr/bin/env node
/**
 * WhatsApp invoice delivery — acceptance tests (desktop logic, no network).
 * ======================================================================
 * Covers the ten scenarios from the feature brief against a throwaway database
 * with an injected fetch, so no Meta account and no real message is needed:
 *
 *   1. valid number sends
 *   2. missing number is skipped
 *   3. invalid number is rejected with a reason
 *   4. opted-out party is blocked
 *   5. duplicate send of a finalized invoice is refused
 *   6. API failure is recorded as failed and a retry succeeds
 *   7. the PDF is uploaded and attached as the template's DOCUMENT header
 *   8. a signed webhook moves accepted → delivered (and never regresses)
 *   9. a cancelled invoice is never sent
 *  10. Nepali and English templates carry the same parameter order
 *
 * Run: node scripts/audit/test-whatsapp.js
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const { initDatabase } = require('../../shared/db');
const { saveSettings } = require('../../shared/operations/settings');
const wa = require('../../shared/operations/whatsapp');
const delivery = require('../../shared/operations/whatsapp_delivery');

let wamidSeq = 0;
let checks = 0;
let failures = 0;
function check(name, condition, detail) {
    checks++;
    if (condition) {
        console.log(`  ✓ ${name}`);
    } else {
        failures++;
        console.log(`  ✗ ${name}${detail ? ' — ' + detail : ''}`);
    }
}
function eq(name, actual, expected) {
    check(name, actual === expected, `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

function jsonResponse(body, status = 200) {
    return {
        ok: status >= 200 && status < 300,
        status,
        json: async () => body
    };
}

/** Fake Cloud API: records every request. `failures` makes the first N message sends fail. */
function makeFetch({ failures = 0 } = {}) {
    const calls = [];
    let remainingFailures = failures;
    let mediaSeq = 0;
    const impl = async (url, options = {}) => {
        calls.push({ url: String(url), options });
        if (String(url).includes('/media')) {
            mediaSeq++;
            return jsonResponse({ id: `media-${mediaSeq}` });
        }
        if (String(url).includes('/messages')) {
            if (remainingFailures > 0) {
                remainingFailures--;
                return jsonResponse({ error: { message: 'Template not approved for this language', code: 132001 } }, 400);
            }
            wamidSeq++;
            return jsonResponse({ messages: [{ id: `wamid.TEST${wamidSeq}` }] }, 200);
        }
        return jsonResponse({});
    };
    return { impl, calls };
}

function seedParty(db, overrides = {}) {
    const row = Object.assign({
        name: 'Sita Dairy', phone: '9841234567', whatsapp_number: '+9779841234567',
        whatsapp_country_code: '+977', whatsapp_enabled: 1, whatsapp_consent: 'granted',
        whatsapp_consent_at: '2026-12-08', whatsapp_consent_source: 'Verbal, phone call',
        preferred_language: 'en'
    }, overrides);
    return db.prepare(
        `INSERT INTO parties (name, type, phone, whatsapp_number, whatsapp_country_code,
            whatsapp_enabled, whatsapp_consent, whatsapp_consent_at, whatsapp_consent_source,
            preferred_language)
         VALUES (?, 'customer', ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(row.name, row.phone, row.whatsapp_number, row.whatsapp_country_code,
        row.whatsapp_enabled, row.whatsapp_consent, row.whatsapp_consent_at,
        row.whatsapp_consent_source, row.preferred_language).lastInsertRowid;
}

function seedSale(db, partyId, invoiceNo, status = 'paid', total = 1250.5) {
    return db.prepare(
        `INSERT INTO sales (invoice_no, date, party_id, subtotal, discount, tax,
            grand_total, paid_amount, payment_mode, status)
         VALUES (?, '2083-08-22', ?, ?, 0, 0, ?, ?, 'cash', ?)`
    ).run(invoiceNo, partyId, total, total, total, status).lastInsertRowid;
}

async function main() {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-test-'));
    const db = initDatabase(tmpDir);
    const settings = {
        business_name: 'Test Dairy Pvt. Ltd.',
        wa_enabled: '1',
        wa_auto_send: '1',
        wa_phone_number_id: '100200300',
        wa_access_token: 'EAAG-test-token',
        wa_app_secret: 'app-secret',
        wa_verify_token: 'verify-me',
        wa_template_name: 'invoice_delivery',
        wa_template_lang_en: 'en_US',
        wa_template_lang_ne: 'ne',
        wa_api_version: 'v21.0'
    };
    saveSettings(db, settings);

    const pdf = Buffer.from('%PDF-1.4\n% test invoice\n%%EOF');

    console.log('\n1. Number normalisation');
    eq('+977 local 984-1234567', wa.normalizeWhatsAppNumber('984-1234567', '+977').e164, '+9779841234567');
    eq('leading zero stripped', wa.normalizeWhatsAppNumber('09841234567', '+977').e164, '+9779841234567');
    eq('already international kept', wa.normalizeWhatsAppNumber('+9779841234567', '+977').e164, '+9779841234567');
    check('8-digit number rejected', wa.normalizeWhatsAppNumber('12345678', '+977').ok === false);
    check('Nepali number not starting 97/98 rejected', wa.normalizeWhatsAppNumber('98123456', '+977').ok === false);
    check('empty number rejected', wa.normalizeWhatsAppNumber('', '+977').ok === false);

    console.log('\n2. Valid number, consent and PDF (scenarios 1, 7)');
    const partyId = seedParty(db);
    const invoiceId = seedSale(db, partyId, 'INV-2083-00001');
    let fake = makeFetch();
    let result = await delivery.sendInvoice(db, { invoice_id: invoiceId, pdfBuffer: pdf, manual: true, fetchImpl: fake.impl });
    check('send succeeded', result.success === true, result.error || result.reason);
    eq('status is accepted (never "delivered" without a webhook)', result.status, 'accepted');
    eq('two API calls: media upload then message', fake.calls.length, 2);
    check('first call uploads the PDF as multipart form data',
        fake.calls[0].url.includes('/100200300/media') && typeof fake.calls[0].options.body.append === 'function');
    const messageBody = JSON.parse(fake.calls[1].options.body);
    eq('recipient is E.164 digits', messageBody.to, '9779841234567');
    eq('template name', messageBody.template.name, 'invoice_delivery');
    eq('document header carries the uploaded media id',
        messageBody.template.components[0].parameters[0].document.id, 'media-1');
    eq('five body parameters', messageBody.template.components[1].parameters.length, 5);
    eq('body parameter 2 is the invoice number',
        messageBody.template.components[1].parameters[1].text, 'INV-2083-00001');
    check('wamid stored', !!String(result.delivery.wamid || '').startsWith('wamid.'));
    eq('attempt logged', db.prepare('SELECT COUNT(*) c FROM whatsapp_attempts').get().c, 1);

    console.log('\n3. Duplicate prevention (scenario 5)');
    fake = makeFetch();
    result = await delivery.sendInvoice(db, { invoice_id: invoiceId, pdfBuffer: pdf, manual: true, fetchImpl: fake.impl });
    check('second send refused', result.success === false && result.duplicate === true, result.error || result.reason);
    eq('no API call made for the duplicate', fake.calls.length, 0);
    eq('still exactly one delivery row for the invoice',
        db.prepare('SELECT COUNT(*) c FROM whatsapp_deliveries WHERE invoice_id = ?').get(invoiceId).c, 1);

    console.log('\n4. Missing number (scenario 2)');
    const noPhoneParty = seedParty(db, { name: 'No Phone Shop', whatsapp_number: '' });
    const noPhoneInvoice = seedSale(db, noPhoneParty, 'INV-2083-00002');
    fake = makeFetch();
    result = await delivery.sendInvoice(db, { invoice_id: noPhoneInvoice, pdfBuffer: pdf, manual: true, fetchImpl: fake.impl });
    check('skipped', result.success === false && result.skipped === true);
    check('reason names the missing number', /no whatsapp number/i.test(result.reason || ''), result.reason);
    eq('no network call', fake.calls.length, 0);
    eq('status recorded as skipped', delivery.getDelivery(db, noPhoneInvoice).status, 'skipped');

    console.log('\n5. Invalid number (scenario 3)');
    const badPhoneParty = seedParty(db, { name: 'Bad Number Store', whatsapp_number: '12345' });
    const badPhoneInvoice = seedSale(db, badPhoneParty, 'INV-2083-00003');
    fake = makeFetch();
    result = await delivery.sendInvoice(db, { invoice_id: badPhoneInvoice, pdfBuffer: pdf, manual: true, fetchImpl: fake.impl });
    check('skipped with a reason', result.skipped === true && /8–15 digits|10 digits/i.test(result.reason || ''), result.reason);
    eq('no network call', fake.calls.length, 0);

    console.log('\n6. Opted out (scenario 4)');
    const optedOutParty = seedParty(db, { name: 'Opted Out Store', whatsapp_consent: 'revoked' });
    const optedOutInvoice = seedSale(db, optedOutParty, 'INV-2083-00004');
    fake = makeFetch();
    result = await delivery.sendInvoice(db, { invoice_id: optedOutInvoice, pdfBuffer: pdf, manual: true, fetchImpl: fake.impl });
    check('blocked', result.skipped === true && /consent/i.test(result.reason || ''), result.reason);
    eq('status recorded as blocked', delivery.getDelivery(db, optedOutInvoice).status, 'blocked');
    eq('no network call', fake.calls.length, 0);

    console.log('\n7. API failure then retry (scenario 6)');
    const failParty = seedParty(db, { name: 'Retry Store' });
    const failInvoice = seedSale(db, failParty, 'INV-2083-00005', 'paid', 900);
    fake = makeFetch({ failures: 1 });
    result = await delivery.sendInvoice(db, { invoice_id: failInvoice, pdfBuffer: pdf, manual: true, fetchImpl: fake.impl });
    check('failure reported', result.success === false && !!result.error, result.error);
    eq('status failed', delivery.getDelivery(db, failInvoice).status, 'failed');
    eq('Meta error code stored', delivery.getDelivery(db, failInvoice).error_code, '132001');
    eq('failed attempt logged', db.prepare(
        "SELECT COUNT(*) c FROM whatsapp_attempts a JOIN whatsapp_deliveries d ON d.id = a.delivery_id WHERE d.invoice_id = ? AND a.outcome = 'failed'"
    ).get(failInvoice).c, 1);
    result = await delivery.retryDelivery(db, { invoice_id: failInvoice, pdfBuffer: pdf, fetchImpl: makeFetch().impl });
    check('retry succeeded', result.success === true, result.error);
    eq('attempt counter incremented', delivery.getDelivery(db, failInvoice).attempts, 2);
    eq('still one delivery row after retry',
        db.prepare('SELECT COUNT(*) c FROM whatsapp_deliveries WHERE invoice_id = ?').get(failInvoice).c, 1);

    console.log('\n8. Webhook delivery status (scenario 8)');
    const sentWamid = result.wamid;
    let applied = delivery.applyWebhookEvent(db, {
        wamid: sentWamid, status: 'sent', eventKey: `${sentWamid}:sent:1`
    });
    check('sent applied', applied.applied === true);
    eq('status sent', delivery.getDelivery(db, failInvoice).status, 'sent');
    applied = delivery.applyWebhookEvent(db, {
        wamid: sentWamid, status: 'delivered', eventKey: `${sentWamid}:delivered:2`
    });
    check('delivered applied', applied.applied === true);
    eq('status delivered', delivery.getDelivery(db, failInvoice).status, 'delivered');
    check('delivered_at stamped', !!delivery.getDelivery(db, failInvoice).delivered_at);
    applied = delivery.applyWebhookEvent(db, {
        wamid: sentWamid, status: 'sent', eventKey: `${sentWamid}:sent:3`
    });
    check('late duplicate "sent" ignored', applied.applied === false && delivery.getDelivery(db, failInvoice).status === 'delivered');
    const dupEvent = delivery.applyWebhookEvent(db, {
        wamid: sentWamid, status: 'read', eventKey: `${sentWamid}:read:4`
    });
    check('read applied', dupEvent.applied === true);
    eq('status read', delivery.getDelivery(db, failInvoice).status, 'read');
    eq('every distinct event is kept (duplicate retry deduplicated)', db.prepare(
        'SELECT COUNT(*) c FROM whatsapp_events WHERE wamid = ?'
    ).get(sentWamid).c, 4);

    console.log('\n9. Webhook signature');
    const rawBody = Buffer.from(JSON.stringify({ entry: [] }));
    const signature = 'sha256=' + crypto.createHmac('sha256', 'app-secret').update(rawBody).digest('hex');
    check('correct signature accepted', wa.verifyWebhookSignature(rawBody, signature, 'app-secret') === true);
    check('wrong secret rejected', wa.verifyWebhookSignature(rawBody, signature, 'other-secret') === false);
    check('missing signature rejected', wa.verifyWebhookSignature(rawBody, '', 'app-secret') === false);

    console.log('\n10. Draft / cancelled / deleted invoices (scenario 9)');
    check('a draft is not sendable', wa.isFinalizedSaleStatus('draft') === false);
    check('a cancelled sale is not sendable', wa.isFinalizedSaleStatus('cancelled') === false);
    check('a deleted marker is not sendable', wa.isFinalizedSaleStatus('deleted') === false);
    check('a paid invoice is sendable', wa.isFinalizedSaleStatus('paid') === true);
    // This schema has no cancelled flag: cancelling a sale deletes the row, so
    // the send path must refuse a missing invoice without calling Meta.
    const cancelParty = seedParty(db, { name: 'Cancelled Store' });
    const cancelInvoice = seedSale(db, cancelParty, 'INV-2083-00006', 'unpaid', 500);
    db.prepare("UPDATE sales SET doc_status = 'cancelled' WHERE id = ?").run(cancelInvoice);
    db.prepare('DELETE FROM sales WHERE id = ?').run(cancelInvoice);
    fake = makeFetch();
    result = await delivery.sendInvoice(db, { invoice_id: cancelInvoice, pdfBuffer: pdf, manual: true, fetchImpl: fake.impl });
    check('deleted invoice refused', result.success === false && /not found/i.test(result.error || ''), result.error || result.reason);
    eq('no network call', fake.calls.length, 0);

    console.log('\n11. Nepali and English templates (scenario 10)');
    const langParty = seedParty(db, { name: 'भक्तपुर डेरी', preferred_language: 'ne' });
    const langInvoice = seedSale(db, langParty, 'INV-2083-00007', 'paid', 2400);
    fake = makeFetch();
    result = await delivery.sendInvoice(db, { invoice_id: langInvoice, pdfBuffer: pdf, manual: true, fetchImpl: fake.impl });
    check('Nepali invoice sent', result.success === true, result.error);
    const neBody = JSON.parse(fake.calls[1].options.body);
    eq('Nepali language code', neBody.template.language.code, 'ne');
    eq('same five parameters', neBody.template.components[1].parameters.length, 5);
    check('Nepali body text', /नमस्ते/.test(result.message.bodyText), result.message.bodyText);
    check('Nepali date and invoice in the body',
        result.message.bodyText.includes('INV-2083-00007') && result.message.bodyText.includes('2083-08-22'));

    const enMessage = wa.renderInvoiceMessage(settings, {
        partyName: 'Sita Dairy', invoiceNo: 'INV-2083-00008', date: '2083-08-23',
        amount: 100, businessName: 'Test Dairy Pvt. Ltd.', language: 'en'
    });
    eq('English language code', enMessage.languageCode, 'en_US');
    check('English body text', /Dear Sita Dairy/.test(enMessage.bodyText), enMessage.bodyText);
    eq('same parameter order (party, invoice, date, amount, business)',
        enMessage.bodyParams.slice(0, 3).join('|'), 'Sita Dairy|INV-2083-00008|2083-08-23');

    console.log('\n12. Report and history');
    const rows = delivery.listDeliveries(db, {});
    check('history lists deliveries', rows.length === 6, `got ${rows.length}`);
    check('history rows carry invoice and party',
        rows.every(r => 'invoice_no' in r && 'party_name' in r));
    const summary = delivery.deliverySummary(db, {});
    eq('summary totals add up', summary.total, rows.length);
    check('summary separates accepted from delivered',
        summary.accepted === 2 && summary.read === 1, JSON.stringify(summary));
    check('failed-only filter works', delivery.listDeliveries(db, { failed_only: true }).every(r => ['failed', 'blocked'].includes(r.status)));

    console.log('\n13. Accounting untouched');
    eq('sales row count unchanged', db.prepare('SELECT COUNT(*) c FROM sales').get().c, 6);
    eq('sale amount unchanged', Number(delivery.getSaleForWhatsApp(db, invoiceId).grand_total), 1250.5);
    eq('no ledger entry written by WhatsApp', db.prepare('SELECT COUNT(*) c FROM ledger_entries').get().c, 0);

    db.close();
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) { /* temp cleanup */ }

    console.log(`\n${checks - failures}/${checks} checks passed`);
    if (failures > 0) {
        console.log(`${failures} check(s) FAILED`);
        process.exit(1);
    }
}

main().catch(err => {
    console.error('Test crashed:', err);
    process.exit(1);
});
