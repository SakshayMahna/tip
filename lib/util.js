// Small helpers shared by templates.

// "₹1,318.40" / "318.40" -> 131840 (integer paise). Returns null if not a money string.
export function paise(s) {
  const m = String(s).replace(/[₹,\s]/g, '').match(/^(\d+)(?:\.(\d{1,2}))?$/);
  return m ? +m[1] * 100 + +(m[2] ?? '0').padEnd(2, '0') : null;
}

export const isMoney = s => /^₹\s?[\d,]+(\.\d{1,2})?$/.test(s);

const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };

// IST wall-clock -> UTC ISO string without milliseconds.
export function istToIso(y, monthIndex, d, h = 0, min = 0) {
  return new Date(Date.UTC(y, monthIndex, d, h, min) - 330 * 60000).toISOString().replace('.000', '');
}

// "Mar 3, 2026" -> {y, m, d}
export function parseMonthDate(s) {
  const m = s.match(/^([A-Za-z]{3})[a-z]* (\d{1,2}), (\d{4})$/);
  return m && { y: +m[3], m: MONTHS[m[1].toLowerCase()], d: +m[2] };
}

// "6:40 PM" -> {h, min}
export function parseClock(s) {
  const m = s.match(/^(\d{1,2}):(\d{2})\s?([AP]M)$/i);
  return m && { h: (+m[1] % 12) + (m[3].toUpperCase() === 'PM' ? 12 : 0), min: +m[2] };
}

export const toIso = date => new Date(date).toISOString().replace('.000', '');

// Sender address from a From header: 'Uber Receipts <noreply@uber.com>' -> 'noreply@uber.com'
export const senderAddress = from => (from.match(/<([^>]+)>/)?.[1] ?? from).trim().toLowerCase();

// True if Gmail's Authentication-Results report dkim=pass for `domain` or a subdomain of it.
export function dkimPass(email, domain) {
  return email.headerAll('authentication-results').some(v =>
    [...v.matchAll(/dkim=pass\s+header\.[id]=@?([\w.-]+)/gi)].some(([, d]) => d.toLowerCase() === domain || d.toLowerCase().endsWith('.' + domain)));
}

export const isBulkMail = email => email.header('list-unsubscribe') !== '';
