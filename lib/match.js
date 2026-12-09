// Transaction intelligence: match payment screenshots to receipts.
// Pure functions (no DOM), tested in Node with made-up data (test/match.mjs).
//
// Each (screenshot, receipt) pair gets a score in 0..1, the product of three likelihoods:
//   time      when the payment happened vs when this merchant's receipt says it should (main signal)
//   amount    paid vs receipt total; for Uber paid directly to the driver, paying more (a tip) is fine
//   merchant  payee name vs the merchant (weak for Uber: you pay the driver, so the payee is a person)
// Pairs are then assigned one-to-one, best first. Scores above MATCHED are attached; between LIKELY
// and MATCHED they are suggestions; below, the screenshot stays unmatched.

export const MATCHED = 0.6;
export const LIKELY = 0.25;
const MAX_GAP_MIN = 12 * 60; // never pair a payment with a receipt more than 12 hours apart

const MIN = 60000;
const rupees = paise => (paise == null ? null : paise / 100);

// Per merchant: which receipt time the payment should line up with, and how tightly.
//   offset: expected (payment time − receipt time) in minutes; spread: how far off is still normal.
const MERCHANTS = {
  zomato: {
    // purchase_at is estimated (email time − delivery minutes), so allow more spread.
    anchor: r => r.purchase_at, offset: -2, spread: 8, label: 'order',
    payee: /zomato|eternal/i,
  },
  swiggy: { anchor: r => r.placed_at ?? r.purchase_at, offset: -1, spread: 4, label: 'order', payee: /swiggy|bundl/i },
  uber: {
    // Paid to the driver at the end of the trip: Uber's "paid at" time, else drop-off.
    anchor: r => r.paid_at ?? r.dropoff_at ?? r.purchase_at, offset: 2, spread: 8, label: 'trip end',
    payee: /\buber\b/i, weakPayee: true, tips: true,
  },
};
const merchantOf = name => Object.keys(MERCHANTS).find(k => name?.toLowerCase().includes(k)) ?? null;

// Laplace-shaped: 1 at the expected offset, about 0.37 one spread away, ~0.05 three spreads away.
const closeness = (x, center, spread) => Math.exp(-Math.abs(x - center) / spread);

function timeScore(shot, receipt, m) {
  const anchor = Date.parse(m.anchor(receipt));
  if (!shot.paid_at || !Number.isFinite(anchor)) return null;
  const gap = (shot.paid_at - anchor) / MIN;
  if (Math.abs(gap) > MAX_GAP_MIN) return null;
  const mins = Math.round(Math.abs(gap));
  const when = mins === 0 ? `at the ${m.label} time` : `${mins} min ${gap < 0 ? 'before' : 'after'} the ${m.label}`;
  return { score: closeness(gap, m.offset, m.spread), why: `paid ${when}` };
}

function amountScore(shot, receipt, m) {
  const paid = shot.amount;
  const due = rupees(receipt.amount_paise);
  if (paid == null || due == null) return { score: 0.5, why: 'amount unknown' };
  const diff = paid - due;
  if (Math.abs(diff) < 0.5) return { score: 1, why: 'amount matches' };
  if (m.tips && diff > 0 && diff <= Math.max(100, due * 0.5)) {
    return { score: 0.85 - 0.25 * (diff / Math.max(100, due * 0.5)), why: `₹${Math.round(diff)} more than the fare (tip?)` };
  }
  if (Math.abs(diff) <= Math.max(1, due * 0.01)) return { score: 0.7, why: 'amount within 1%' };
  return { score: 0.03, why: `amount differs by ₹${Math.abs(diff).toFixed(2)}` };
}

function merchantScore(shot, merchant, m, key) {
  const payee = `${shot.payee ?? ''} ${shot.payee_hint ?? ''}`;
  if (m.payee.test(payee)) return { score: 1, why: `paid to ${shot.payee}` };
  const other = Object.entries(MERCHANTS).find(([k, o]) => k !== key && o.payee.test(payee));
  if (other) return { score: 0.01, why: `paid to ${shot.payee}, not ${merchant}` };
  if (m.weakPayee) return { score: 0.8, why: shot.payee ? `paid to ${shot.payee} (driver?)` : 'payee unknown' };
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

// shots: [{ key, fields }], receipts: [{ id, merchant, record }]. Returns { byShot: Map, byReceipt: Map } of
// { shotKey, receiptId, score, level: 'matched' | 'likely', reasons }.
export function matchAll(shots, receipts) {
  const pairs = [];
  for (const s of shots) {
    if (!s.fields) continue;
    for (const r of receipts) {
      const p = scorePair(s.fields, r.record, r.merchant);
      if (p && p.score >= LIKELY) pairs.push({ shotKey: s.key, receiptId: r.id, ...p });
    }
  }
  pairs.sort((a, b) => b.score - a.score);
  const byShot = new Map(), byReceipt = new Map();
  for (const p of pairs) {
    if (byShot.has(p.shotKey) || byReceipt.has(p.receiptId)) continue;
    const m = { ...p, level: p.score >= MATCHED ? 'matched' : 'likely' };
    byShot.set(p.shotKey, m);
    byReceipt.set(p.receiptId, m);
  }
  return { byShot, byReceipt };
}
