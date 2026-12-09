// Payment-screenshot templates: turn the recognised text of a screenshot into fields.
// Like the email templates, each one recognises one app's layout. Pure functions (no DOM), tested in Node.
//
// Input: { text, hero } from lib/ocr.js readShot (hero = the big amount read on its own, or null).
// Output (or null if no template recognises it):
//   { app, status, amount, paid_at (epoch ms, phone's local time), payee, payee_handle, payee_app,
//     via, upi_ref, bank, account_last4, app_txn_id, warnings: [] }

const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };

// "9 Dec 2026, 6:24pm" → epoch ms in the device's time zone (the phone and Tip are normally in the same one).
export function parseWhen(s) {
  // Spaces are optional: OCR often drops them ("1Dec 2026", "2026,7:06pm").
  const m = s.match(/\b(\d{1,2})\s*(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s*(\d{4}),?\s*(\d{1,2})[:.](\d{2})\s*([ap])\.?\s*m\b/i);
  if (!m) return null;
  let hour = +m[4] % 12;
  if (m[6].toLowerCase() === 'p') hour += 12;
  return new Date(+m[3], MONTHS[m[2].toLowerCase()], +m[1], hour, +m[5]).getTime();
}

// An amount token as read by OCR, e.g. "₹1,234.50", "¥100", "3412.75" (₹ read as 3), "%73".
// Returns the candidate values, most likely first.
export function amountCandidates(token) {
  const t = token.replace(/[^\d.,]/g, m => (m === '₹' ? '' : m)).trim();
  const lead = t.match(/^[^\d]+/)?.[0] ?? '';
  const digits = t.slice(lead.length).replace(/[^\d.,]/g, '');
  if (!/\d/.test(digits)) return [];
  const num = s => Number(s.replace(/,/g, ''));
  const full = num(digits), dropped = digits.length > 1 ? num(digits.slice(1)) : NaN;
  if (lead) return [full]; // the sign was read as a non-digit: it's already gone
  // No visible sign: the first digit may be a misread ₹. Google Pay writes 1,000 and up with commas, so
  // four or more digits without a comma means the first one isn't real.
  const intPart = digits.split('.')[0];
  if (!intPart.includes(',') && intPart.length >= 4) return [dropped, full].filter(Number.isFinite);
  return [full, dropped].filter(Number.isFinite);
}

const lineAfter = (lines, re) => { const i = lines.findIndex(l => re.test(l)); return i >= 0 ? lines[i + 1] ?? '' : ''; };

export const googlePay = {
  id: 'google-pay',
  name: 'Google Pay',
  match: ({ text }) => /Google transaction ID/i.test(text) || (/UPI transaction ID/i.test(text) && /Google Pay/i.test(text)),
  extract({ text, hero }) {
    const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
    const warnings = [];

    // Amount: the big amount (hero) is the most reliable; "Payment of ₹X completed" confirms it.
    const heroValue = hero?.value ? Number(hero.value.replace(/,/g, '')) : null;
    const payLine = text.match(/Payment of\s+(\S+)\s+(completed|failed|pending)/i);
    const lineValues = payLine ? amountCandidates(payLine[1]) : [];
    let amount = null;
    // The big amount as it appears in the page text (a line that is only an amount, e.g. "3412.75" with ₹ read as 3).
    const bigLineValues = lines.filter(l => /^\S{0,2}[\d,]+(\.\d{1,2})?$/.test(l)).flatMap(amountCandidates);
    const agreed = lineValues.find(v => bigLineValues.includes(v));
    if (heroValue != null && Number.isFinite(heroValue) && (!lineValues.length || lineValues.includes(heroValue) || agreed == null)) {
      amount = heroValue;
      if (lineValues.length && !lineValues.includes(heroValue)) warnings.push('amount: big figure and "Payment of" line disagree');
    } else if (agreed != null) {
      amount = agreed; // the close-up read disagreed, but the page text and the "Payment of" line agree
      warnings.push(heroValue != null ? 'amount: close-up read disagreed; page text and "Payment of" line agree'
        : 'amount: read from the "Payment of" line and page text (no close-up read)');
    } else if (lineValues.length) {
      amount = lineValues[0];
      warnings.push('amount: read from the "Payment of" line only');
    } else warnings.push('amount: not found');

    const status = text.match(/^\s*(Completed|Failed|Pending|Processing|Declined|Cancelled|Refunded)\b/im)?.[1] ?? null;
    const paid_at = parseWhen(text);
    if (!paid_at) warnings.push('time: not found');

    // Payee: "To: NAME" in the details card; fall back to the heading "To NAME".
    const toLine = lines.find(l => /^To:\s*/i.test(l)) ?? lines.find(l => /^To\s+\S/.test(l)) ?? '';
    const payee = toLine.replace(/^To:?\s*/i, '').replace(/\s{2,}/g, ' ').trim() || null;
    const vpaLine = lineAfter(lines, /^To:\s*/i);
    const handle = vpaLine.match(/([A-Za-z0-9._-]*)@([A-Za-z]+)/);
    const payee_app = vpaLine.match(/\bon\s+(PhonePe|Google Pay|Paytm|BHIM|Amazon Pay|CRED|Navi|super\.money|MobiKwik)\b/i)?.[1] ?? null;

    const upi_ref = (lineAfter(lines, /UPI transaction ID/i).match(/\b\d{12}\b/) ?? text.match(/UPI transaction ID\D{0,20}(\d{12})/i)?.slice(1))?.[0] ?? null;
    if (!upi_ref) warnings.push('UPI transaction ID: not found');
    const fromBank = text.match(/From:.*\(([^)]*Bank[^)]*)\)/i)?.[1] ?? null;
    const last4 = text.match(/Bank\s+(\d{4})\b/)?.[1] ?? null;

    return {
      app: 'google-pay',
      status,
      amount,
      paid_at,
      payee,
      // The handle's visible end (e.g. "rzp@bank"): the masked start is unreadable (•••• reads as letters).
      payee_handle: handle ? `@${handle[2].toLowerCase()}` : null,
      payee_hint: handle ? handle[1].replace(/^[eecs«•.\s]*(?=[a-z0-9])/i, '').slice(-8).toLowerCase() : null,
      payee_app,
      via: text.match(/Pay via\s+([A-Za-z]+)/)?.[1] ?? null,
      upi_ref,
      bank: fromBank,
      account_last4: last4,
      app_txn_id: lineAfter(lines, /Google transaction ID/i).split(/\s/)[0] || null,
      warnings,
    };
  },
};

export const SHOT_TEMPLATES = [googlePay];

export function parseShot(read) {
  const t = SHOT_TEMPLATES.find(t => t.match(read));
  return t ? t.extract(read) : null;
}
