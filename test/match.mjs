// Tests for screenshot ↔ receipt matching (lib/match.js), on made-up data. Run: node test/match.mjs
import assert from 'node:assert/strict';
import { matchAll, scorePair, MATCHED } from '../lib/match.js';

let n = 0;
const t = (name, fn) => { fn(); n++; console.log(`  ✓ ${name}`); };
const at = (h, m, d = 10) => new Date(2027, 0, d, h, m).getTime();
const iso = ms => new Date(ms).toISOString();
const shot = (key, amount, paid_at, payee, extra = {}) => ({ key, fields: { status: 'Completed', amount, paid_at, payee, ...extra } });
// Zomato's purchase_at (email time − delivery minutes) lands ~45 min after you pay: build it from the payment time.
const zomato = (id, rupees, paidAt, lag = 45) => ({ id, merchant: 'Zomato', record: { amount_paise: Math.round(rupees * 100), purchase_at: iso(paidAt + lag * 60000) } });
const swiggy = (id, rupees, placedAt) => ({ id, merchant: 'Swiggy', record: { amount_paise: Math.round(rupees * 100), placed_at: iso(placedAt), purchase_at: iso(placedAt) } });
const uber = (id, rupees, paidAt, method = 'off_platform') => ({ id, merchant: 'Uber', record: { amount_paise: Math.round(rupees * 100), paid_at: iso(paidAt), dropoff_at: iso(paidAt), purchase_at: iso(paidAt - 20 * 60000), payment_method: method } });

t('Zomato: exact amount, the usual ~45 min before the estimated order time', () => {
  const weak = scorePair(shot('', 412.75, at(13, 2), 'EXAMPLE FOODS').fields, zomato('', 412.75, at(13, 2), 42).record, 'Zomato');
  const strong = matchAll([shot('s1', 412.75, at(13, 2), 'ZOMATO')], [zomato('r1', 412.75, at(13, 2), 42)]).byShot.get('s1');
  assert.equal(strong.level, 'matched');
  assert.ok(strong.fit > weak.score);
  assert.match(strong.reasons.join(), /amount matches/);
});

t('Zomato: anywhere from ~10 to ~100 min before the estimated order time is normal', () => {
  for (const lag of [10, 45, 100]) assert.equal(matchAll([shot('s1', 318.20, at(13, 0), 'ZOMATO')], [zomato('r1', 318.20, at(13, 0), lag)]).byShot.get('s1')?.level, 'matched', `lag ${lag}`);
  assert.equal(matchAll([shot('s1', 318.20, at(13, 0), 'ZOMATO')], [zomato('r1', 318.20, at(13, 0), -60)]).byShot.get('s1'), undefined); // paid an hour after
});

t('Zomato via Razorpay ("ZOMATO LTD")', () => {
  const m = matchAll([shot('s1', 199, at(12, 0), 'ZOMATO LTD', { via: 'Razorpay' })], [zomato('r1', 199, at(12, 0), 44)]).byShot.get('s1');
  assert.equal(m?.level, 'matched');
});

t('time decides between two orders of the same amount', () => {
  const { byShot } = matchAll(
    [shot('lunch', 250, at(12, 30), 'ZOMATO'), shot('dinner', 250, at(20, 10), 'ZOMATO')],
    [zomato('rLunch', 250, at(12, 30), 46), zomato('rDinner', 250, at(20, 10), 43)]);
  assert.equal(byShot.get('lunch').receiptId, 'rLunch');
  assert.equal(byShot.get('dinner').receiptId, 'rDinner');
});

t('Uber paid to the driver, with a tip, payee is a person', () => {
  const m = matchAll([shot('s1', 90, at(19, 6), 'Mr Test Driver')], [uber('r1', 81, at(19, 4))]).byShot.get('s1');
  assert.equal(m?.level, 'matched');
  assert.match(m.reasons.join(), /tip/);
  assert.match(m.reasons.join(), /driver/);
});

t('Uber paid in the app is unlikely to have a screenshot', () => {
  const offPlatform = scorePair(shot('', 81, at(19, 6), 'Mr Test Driver').fields, uber('', 81, at(19, 4)).record, 'Uber').score;
  const inApp = scorePair(shot('', 81, at(19, 6), 'Mr Test Driver').fields, uber('', 81, at(19, 4), 'upi').record, 'Uber').score;
  assert.ok(inApp < offPlatform / 2);
});

t('paying less than the fare does not match', () => {
  const p = scorePair(shot('', 60, at(19, 5), 'Mr Test Driver').fields, uber('', 81, at(19, 4)).record, 'Uber');
  assert.ok(p.score < 0.1);
});

t('a payment to a shop hours away from any order stays unmatched', () => {
  const { byShot } = matchAll([shot('s1', 100, at(18, 24), 'TEST STORE')], [zomato('r1', 612.30, at(12, 0)), uber('r2', 120, at(9, 0))]);
  assert.equal(byShot.get('s1'), undefined);
});

t('a person paid near an Uber trip time but for a different amount is only "likely" at most', () => {
  const m = matchAll([shot('s1', 300, at(19, 6), 'Mr Test Person')], [uber('r1', 81, at(19, 4))]).byShot.get('s1');
  assert.ok(!m || m.level === 'likely');
});

t('Swiggy: exact order time is tight', () => {
  const near = scorePair(shot('', 300, at(20, 0), 'SWIGGY').fields, swiggy('', 300, at(20, 1)).record, 'Swiggy').score;
  const far = scorePair(shot('', 300, at(20, 0), 'SWIGGY').fields, swiggy('', 300, at(20, 25)).record, 'Swiggy').score;
  assert.ok(near >= MATCHED && far < near / 5);
});

t('one screenshot, one receipt: no double use', () => {
  const { byShot, byReceipt } = matchAll(
    [shot('a', 250, at(12, 30), 'ZOMATO'), shot('b', 250, at(12, 31), 'ZOMATO')], [zomato('r1', 250, at(12, 30), 45)]);
  assert.equal(byReceipt.size, 1);
  assert.equal([...byShot.values()].length, 1);
});

t('failed payments never match', () => {
  assert.equal(scorePair({ status: 'Failed', amount: 250, paid_at: at(12, 30), payee: 'ZOMATO' }, zomato('', 250, at(12, 30)).record, 'Zomato'), null);
});

t('a payment to Swiggy is not matched to a Zomato order', () => {
  const p = scorePair(shot('', 250, at(12, 30), 'SWIGGY').fields, zomato('', 250, at(12, 30)).record, 'Zomato');
  assert.ok(p.score < 0.05);
});

t('Zomato: receipt higher than the payment by a delivery tip', () => {
  const m = matchAll([shot('s1', 500, at(19, 0), 'ZOMATO')], [zomato('r1', 530, at(19, 0))]).byShot.get('s1');
  assert.equal(m?.level, 'matched');
  assert.match(m.reasons.join(), /tip paid separately/);
});

t('Uber fare rounded up to the rupee', () => {
  const m = matchAll([shot('s1', 65, at(18, 24), 'Mr Test Driver')], [uber('r1', 64.40, at(18, 25))]).byShot.get('s1');
  assert.equal(m?.level, 'matched');
  assert.match(m.reasons.join(), /rounded up/);
});

t('two equally good candidates split the confidence: only "likely"', () => {
  const m = matchAll([shot('s1', 250, at(12, 30), 'ZOMATO')], [zomato('r1', 250, at(12, 30)), zomato('r2', 250, at(12, 30))]).byShot.get('s1');
  assert.equal(m?.level, 'likely');
});

t('your decisions override the model', () => {
  const shots = [{ ...shot('s1', 250, at(12, 30), 'ZOMATO'), decisions: [{ receipt: 'r1', verdict: 'rejected' }] }];
  const receipts = [zomato('r1', 250, at(12, 30)), zomato('r2', 250, at(20, 0))];
  assert.notEqual(matchAll(shots, receipts).byShot.get('s1')?.receiptId, 'r1'); // rejected: never proposed
  shots[0].decisions = [{ receipt: 'r2', verdict: 'confirmed' }];
  const m = matchAll(shots, receipts).byShot.get('s1');
  assert.equal(m.receiptId, 'r2');
  assert.equal(m.level, 'confirmed'); // confirmed even though the time fits r1 better
});

console.log(`matching: ${n} tests pass`);
