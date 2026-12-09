// Unit tests for the payment-screenshot parser (lib/screens.js), on made-up OCR output that mimics
// what Tesseract returns for Google Pay screens (including its typical misreads). Run: node test/screens.mjs
import assert from 'node:assert/strict';
import { parseShot, amountCandidates, parseWhen } from '../lib/screens.js';
import { buildShotEmail, parseShotData, isOwnShot, isTipNote, READER } from '../lib/shots.js';
import { parseEml } from '../lib/mime.js';

let n = 0;
const t = (name, fn) => { fn(); n++; console.log(`  ✓ ${name}`); };

// Merchant payment, ₹ misread as "3", via a payment gateway.
const merchant = {
  hero: { value: '412.75', raw: '3412.75' },
  text: `To EXAMPLE FOODS LTD
3412.75
Pay via Razorpay
Completed
3 Feb 2027, 1:05pm
[*) sandhan Bank 1111 v
7 Payment of 3412.75 completed
Receiver's bank has confirmed
UPI transaction ID
123456789012
To: EXAMPLE FOODS LTD
eee rzp@examplebank
From: TEST USER (Example Bank)
«eccab12@oktest on Google Pay
Google transaction ID
CICAgTEST_0001
@ Google Pay
`,
};

// Person-to-person, whole rupees, big amount only (no "Payment of" card).
const person = {
  hero: { value: '60', raw: '60' },
  text: `To Mr Test  Person
Completed
14 Jan 2027, 11:59pm
) Example Bank 1111 v
UPI transaction ID
210987654321
To: Mr Test  Person
eeee4321@testupi on PhonePe
From: TEST USER (Example Bank)
«eceab12@oktest on Google Pay
Google transaction ID
CICAgTEST_0002
@ Google Pay
`,
};

t('merchant screenshot', () => {
  const f = parseShot(merchant);
  assert.equal(f.app, 'google-pay');
  assert.equal(f.status, 'Completed');
  assert.equal(f.amount, 412.75);
  assert.equal(f.paid_at, new Date(2027, 1, 3, 13, 5).getTime());
  assert.equal(f.payee, 'EXAMPLE FOODS LTD');
  assert.equal(f.payee_handle, '@examplebank');
  assert.equal(f.payee_hint, 'rzp');
  assert.equal(f.via, 'Razorpay');
  assert.equal(f.upi_ref, '123456789012');
  assert.equal(f.bank, 'Example Bank');
  assert.equal(f.account_last4, '1111');
  assert.deepEqual(f.warnings, []);
});

t('person screenshot, whole rupees, 11:59pm', () => {
  const f = parseShot(person);
  assert.equal(f.amount, 60);
  assert.equal(f.payee, 'Mr Test Person');
  assert.equal(f.payee_app, 'PhonePe');
  assert.equal(f.paid_at, new Date(2027, 0, 14, 23, 59).getTime());
  assert.equal(f.upi_ref, '210987654321');
});

t('amount from the "Payment of" line when the big figure is missing', () => {
  const f = parseShot({ ...merchant, hero: null });
  assert.equal(f.amount, 412.75);
  assert.match(f.warnings.join(), /Payment of/);
});

t('₹ misreads', () => {
  assert.deepEqual(amountCandidates('¥120'), [120]);
  assert.deepEqual(amountCandidates('%73'), [73]);
  assert.equal(amountCandidates('3412.75')[0], 412.75); // 4+ digits without a comma: first is the sign
  assert.equal(amountCandidates('31,750.00')[0], 31750); // has a comma: real
  assert.equal(amountCandidates('₹2,499')[0], 2499);
});

t('times', () => {
  assert.equal(parseWhen('9 Dec 2026, 12:07pm'), new Date(2026, 11, 9, 12, 7).getTime());
  assert.equal(parseWhen('1 Mar 2027, 12:30am'), new Date(2027, 2, 1, 0, 30).getTime());
  assert.equal(parseWhen('no date here'), null);
  // OCR drops spaces
  assert.equal(parseWhen('1Dec 2027, 12:12pm'), new Date(2027, 11, 1, 12, 12).getTime());
  assert.equal(parseWhen('2 Dec 2027,7:06pm'), new Date(2027, 11, 2, 19, 6).getTime());
});

t('close-up amount misread: page text and "Payment of" line win when they agree', () => {
  const f = parseShot({ ...merchant, hero: { value: '2081', raw: '2081' } });
  assert.equal(f.amount, 412.75);
  assert.match(f.warnings.join(), /close-up read disagreed/);
});

t('not a Google Pay screenshot', () => {
  assert.equal(parseShot({ text: 'Your order is on the way', hero: null }), null);
});

t('read data survives the Gmail note round trip', () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...Array.from({ length: 200 }, (_, i) => i % 256)]);
  const data = { v: 1, reader: READER, read_at: 1, fields: parseShot(merchant), ocr: merchant };
  const raw = buildShotEmail({ email: 'me@example.com', bytes: png, mime: 'image/png', data, date: new Date(2027, 1, 3, 13, 6) });
  assert.ok(raw.split('\r\n').every(l => l.length <= 998), 'line too long');
  const email = parseEml(new TextEncoder().encode(raw));
  assert.deepEqual(parseShotData(email.text), JSON.parse(JSON.stringify(data)));
  assert.match(email.text, /Read by Tip: Rs 412.75 to EXAMPLE FOODS LTD/);
  assert.ok(isOwnShot(email, []));
  assert.equal(email.attachments.length, 1);
});

t('the link is saved in the note, readable in Gmail', () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  const link = { status: 'linked', by: 'model', receipt: 'r1', merchant: 'Zomato', title: 'Example Kitchen', amount_paise: 41275, confidence: 0.9, reasons: [] };
  const data = { v: 1, reader: READER, read_at: 1, fields: parseShot(merchant), link };
  const email = parseEml(new TextEncoder().encode(buildShotEmail({ email: 'me@example.com', bytes: png, mime: 'image/png', data })));
  assert.match(email.text, /Linked to: Zomato · Example Kitchen · Rs 412\.75/);
  assert.deepEqual(parseShotData(email.text).link, link);
  const none = parseEml(new TextEncoder().encode(buildShotEmail({ email: 'me@example.com', bytes: png, mime: 'image/png', data: { ...data, link: { status: 'none', by: 'you' } } })));
  assert.match(none.text, /No receipt for this payment/);
});

t('"Delete Tip data" only ever selects notes Tip filed', () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
  const raw = buildShotEmail({ email: 'me@example.com', bytes: png, mime: 'image/png' });
  const note = parseEml(new TextEncoder().encode(raw));
  assert.ok(isTipNote(note), 'Tip\'s own note');
  // Someone emails you a message with Tip's header: Gmail adds Authentication-Results, so it's not Tip's.
  const spoof = parseEml(new TextEncoder().encode('Authentication-Results: mx.google.com; spf=pass\r\n' + raw));
  assert.ok(!isTipNote(spoof), 'spoofed note from outside');
  // A screenshot you emailed yourself: yours, not Tip's (no X-Tip header).
  const mine = parseEml(new TextEncoder().encode(raw.replace(/^X-Tip: .*\r\n/m, '')));
  assert.ok(!isTipNote(mine), 'your own email');
  // A future model note counts; an unknown kind does not.
  assert.ok(isTipNote(parseEml(new TextEncoder().encode(raw.replace(/^X-Tip: .*$/m, 'X-Tip: model/1')))));
  assert.ok(!isTipNote(parseEml(new TextEncoder().encode(raw.replace(/^X-Tip: .*$/m, 'X-Tip: something-else/1')))));
});

console.log(`screenshot parser: ${n} tests pass`);
