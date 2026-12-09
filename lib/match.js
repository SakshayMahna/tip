// Transaction intelligence: match payment screenshots to receipts.
// Pure functions (no DOM), tested in Node with made-up data (test/match.mjs).
//
// Each (screenshot, receipt) pair gets a fit in 0..1, the product of three likelihoods:
//   time      when the payment happened vs when this merchant's receipt says it should (main signal)
//   amount    paid vs receipt total; for Uber paid directly to the driver, paying more (a tip) is fine
//   merchant  payee name vs the merchant (weak for Uber: you pay the driver, so the payee is a person)
// The confidence of a match is then a probability against the alternatives: this pair's fit divided by
// the fits of all candidate receipts for the screenshot plus NONE (the chance it pays for something Tip has
// no receipt for, like a shop). So a good fit with no rival is near-certain, and two similar candidates
// split it. Pairs are assigned one-to-one, most confident first. Confidence ≥ MATCHED (with a decent fit)
// is attached; ≥ LIKELY is a suggestion; below, the screenshot stays unmatched.

export const MATCHED = 0.75;
export const LIKELY = 0.4;
const NONE = 0.1;
const MIN_FIT = 0.2; // below this, a pair is never attached however alone it is
const MAX_GAP_MIN = 12 * 60; // never pair a payment with a receipt more than 12 hours apart

const MIN = 60000;
const rupees = paise => (paise == null ? null : paise / 100);

// Per merchant: which receipt time the payment should line up with, and how tightly.
//   offset: expected (payment time − receipt time) in minutes; spread: how far off is still normal.
//   tip: 'paid-more' (tip added to the payment: Uber paid to the driver) or 'receipt-more' (tip on the
//        receipt, paid separately: Zomato's delivery tip).
//   window: [from, to] minutes: anywhere inside is equally normal (spread then applies outside it).
// Calibrated on real data (1–10 Dec 2026, 13 Zomato orders): Zomato payments came 10–102 min before
// purchase_at (the email time minus Zomato's "delivered in N minutes", so it lands after checkout, by a
// varying amount), so time only narrows Zomato down to a window and the exact amount decides. Uber payments
// came within a minute of the receipt's "paid" time, rounded up to the rupee.
const MERCHANTS = {
  zomato: { anchor: r => r.purchase_at, window: [-120, -5], spread: 10, label: 'order', payee: /zomato|eternal/i, tip: 'receipt-more' },
  swiggy: { anchor: r => r.placed_at ?? r.purchase_at, offset: -1, spread: 4, label: 'order', payee: /swiggy|bundl/i },
  uber: {
    // Paid to the driver at the end of the trip: Uber's "paid at" time, else drop-off.
    anchor: r => r.paid_at ?? r.dropoff_at ?? r.purchase_at, offset: 0, spread: 4, label: 'trip end',
    payee: /\buber\b/i, personPayee: true, tip: 'paid-more',
  },
};
const merchantOf = name => Object.keys(MERCHANTS).find(k => name?.toLowerCase().includes(k)) ?? null;

// Laplace-shaped: 1 at the expected offset (or anywhere in the window), about 0.37 one spread away, ~0.05 three.
const closeness = (x, [lo, hi], spread) => Math.exp(-Math.max(lo - x, x - hi, 0) / spread);

function timeScore(shot, receipt, m) {
  const anchor = Date.parse(m.anchor(receipt));
  if (!shot.paid_at || !Number.isFinite(anchor)) return null;
  const gap = (shot.paid_at - anchor) / MIN;
  if (Math.abs(gap) > MAX_GAP_MIN) return null;
  const win = m.window ?? [m.offset, m.offset], score = closeness(gap, win, m.spread);
  const mins = Math.round(Math.abs(gap));
  const when = mins === 0 ? `at the ${m.label} time` : `${mins} min ${gap < 0 ? 'before' : 'after'} the ${m.label}`;
  const side = v => `${Math.abs(v)} min ${v < 0 ? 'before' : 'after'}`;
  const expected = win[0] === win[1] ? `about ${side(win[0])}` : `${Math.abs(win[1])}–${side(win[0])}`;
  const fit = score > 0.36 ? 'as expected' : `expected ${expected}`;
  return { score, why: win[0] || win[1] ? `paid ${when} (${fit})` : `paid ${when}` };
}

function amountScore(shot, receipt, m) {
  const paid = shot.amount;
  const due = rupees(receipt.amount_paise);
  if (paid == null || due == null) return { score: 0.5, why: 'amount unknown' };
  const diff = paid - due;
  if (Math.abs(diff) < 0.5) return { score: 1, why: 'amount matches' };
  if (m.tip === 'paid-more' && diff > 0 && diff < 1) return { score: 0.95, why: 'amount matches (rounded up)' };
  const tipCap = Math.max(100, due * 0.5);
  if (m.tip === 'paid-more' && diff > 0 && diff <= tipCap) {
    return { score: 0.85 - 0.25 * (diff / tipCap), why: `₹${Math.round(diff)} more than the fare (tip?)` };
  }
  if (m.tip === 'receipt-more' && diff < 0 && -diff <= Math.min(100, due * 0.25)) {
    return { score: 0.75, why: `₹${Math.round(-diff)} less than the receipt (tip paid separately?)` };
  }
  if (Math.abs(diff) <= Math.max(1, due * 0.01)) return { score: 0.7, why: 'amount within 1%' };
  return { score: 0.03, why: `amount differs by ₹${Math.abs(diff).toFixed(2)}` };
}

function merchantScore(shot, merchant, m, key) {
  const payee = `${shot.payee ?? ''} ${shot.payee_hint ?? ''}`;
  if (m.payee.test(payee)) return { score: 1, why: `paid to ${shot.payee}` };
  const other = Object.entries(MERCHANTS).find(([k, o]) => k !== key && o.payee.test(payee));
  if (other) return { score: 0.01, why: `paid to ${shot.payee}, not ${merchant}` };
  // Uber trips paid to the driver: the payee is a person, which is exactly what's expected.
  if (m.personPayee) return { score: 0.9, why: shot.payee ? `paid to ${shot.payee} (driver?)` : 'payee unknown' };
  return { score: 0.2, why: shot.payee ? `payee ${shot.payee} isn't ${merchant}` : 'payee unknown' };
}

// Uber: only trips paid directly to the driver ("Cash" on the receipt) need a screenshot.
function priorScore(receipt, key) {
  if (key === 'uber' && receipt.payment_method && receipt.payment_method !== 'off_platform') return { score: 0.3, why: 'Uber says it was paid in the app' };
  return null;
}

// Score one pair. shot: parsed screenshot fields (lib/screens.js); receipt: a receipt record;
// merchant: the receipt template's merchant name ("Zomato", "Swiggy", "Uber").
export function scorePair(shot, receipt, merchant) {
  const key = merchantOf(merchant);
  if (!key || shot.status && !/completed/i.test(shot.status)) return null;
  const m = MERCHANTS[key];
  const t = timeScore(shot, receipt, m);
  if (!t) return null;
  const parts = [t, amountScore(shot, receipt, m), merchantScore(shot, merchant, m, key), priorScore(receipt, key)].filter(Boolean);
  return { score: parts.reduce((p, x) => p * x.score, 1), reasons: parts.map(x => x.why) };
}

// Your decisions override the model: shots may carry decisions [{ receipt, verdict: 'confirmed' | 'rejected' }]
// (receipt = the receipt email's Gmail id). A confirmed pair is always matched (level 'confirmed'); a rejected
// pair is never proposed again.
// shots: [{ key, fields, decisions? }], receipts: [{ id, merchant, record }]. Returns { byShot: Map, byReceipt: Map } of
// { shotKey, receiptId, score (confidence 0..1), fit, level: 'matched' | 'likely', reasons }.
export function matchAll(shots, receipts) {
  const byShot = new Map(), byReceipt = new Map();
  const present = new Set(receipts.map(r => r.id));
  for (const s of shots) {
    const c = s.decisions?.find(d => d.verdict === 'confirmed' && present.has(d.receipt));
    if (!c || byReceipt.has(c.receipt)) continue;
    const m = { shotKey: s.key, receiptId: c.receipt, score: 1, fit: 1, level: 'confirmed', reasons: ['you confirmed this'] };
    byShot.set(s.key, m);
    byReceipt.set(c.receipt, m);
  }
  const pairs = [];
  for (const s of shots) {
    if (!s.fields || byShot.has(s.key)) continue;
    const rejected = new Set((s.decisions ?? []).filter(d => d.verdict === 'rejected').map(d => d.receipt));
    const cands = receipts.filter(r => !rejected.has(r.id) && !byReceipt.has(r.id))
      .map(r => ({ r, p: scorePair(s.fields, r.record, r.merchant) })).filter(x => x.p && x.p.score > 0.001);
    const total = cands.reduce((sum, x) => sum + x.p.score, NONE);
    for (const { r, p } of cands) {
      const confidence = p.score / total;
      if (confidence >= LIKELY && p.score >= MIN_FIT / 2) pairs.push({ shotKey: s.key, receiptId: r.id, fit: p.score, score: confidence, reasons: p.reasons });
    }
  }
  pairs.sort((a, b) => b.score - a.score);
  for (const p of pairs) {
    if (byShot.has(p.shotKey) || byReceipt.has(p.receiptId)) continue;
    const m = { ...p, level: p.score >= MATCHED && p.fit >= MIN_FIT ? 'matched' : 'likely' };
    byShot.set(p.shotKey, m);
    byReceipt.set(p.receiptId, m);
  }
  return { byShot, byReceipt };
}
