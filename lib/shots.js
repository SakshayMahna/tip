// Payment screenshots stored in the user's own Gmail.
// A screenshot is saved as a note to yourself (From and To = you), with one image attached and a
// marker header, inserted straight into the mailbox (gmail.insert: nothing is sent). It lands in
// All Mail, not the inbox. Runs in the browser and in Node (tests).

export const SHOT_HEADER = 'x-tip';
export const SHOT_MARK = 'payment-screenshot/1';
export const SHOT_SUBJECT = 'Payment screenshot (Tip)';
export const MAX_SHOT_BYTES = 10 * 1024 * 1024;
// Everything Tip ever files carries X-Tip: <kind>/<version>. Kinds: payment-screenshot, model (learned matching).
export const TIP_KINDS = ['payment-screenshot/', 'model/'];
export const MODEL_SUBJECT = 'Tip model (learned matching)';
// Search for every note Tip filed, any date (used by "Delete everything Tip saved"). Each hit is then checked
// with isTipNote before anything is deleted.
export const TIP_NOTES_QUERY = `from:me to:me (subject:"${SHOT_SUBJECT}" OR subject:"${MODEL_SUBJECT}")`;

// Identify an image by its first bytes (never trust the file name or the sender's MIME type).
// SVG is deliberately not accepted: it can carry script.
export function imageType(b) {
  const at = (i, ...xs) => xs.every((x, k) => b[i + k] === x);
  const ascii = (i, s) => [...s].every((c, k) => b[i + k] === c.charCodeAt(0));
  if (b.length < 12) return null;
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  if (at(0, 0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (ascii(0, 'RIFF') && ascii(8, 'WEBP')) return 'image/webp';
  if (ascii(0, 'GIF87a') || ascii(0, 'GIF89a')) return 'image/gif';
  if (ascii(4, 'ftyp') && /^(heic|heix|hevc|mif1|msf1)$/.test(String.fromCharCode(...b.slice(8, 12)))) return 'image/heic';
  return null;
}

const EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'image/heic': 'heic' };

export function bytesToBase64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
export const toBase64Url = s => s.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

// What Tip read from the screenshot travels in the note's text part, after this marker, as one JSON line:
// { v, reader, read_at, fields, ocr: { text, hero } }. Read once at upload; later loads need no image.
export const DATA_MARK = 'tip-shot-data:';
export const READER = 'tesseract.js@7.0.0/google-pay@1';

const utf8Base64 = s => bytesToBase64(new TextEncoder().encode(s)).replace(/.{76}/g, '$&\r\n');

// One readable line for people looking at the note in Gmail (also makes it searchable there).
function summary(data) {
  const f = data?.fields;
  if (!f) return 'Tip could not read the details of this screenshot.';
  const l = data.link;
  const linked = l?.status === 'linked'
    ? `\r\nLinked to: ${[l.merchant, l.title, l.amount_paise != null ? `Rs ${(l.amount_paise / 100).toFixed(2)}` : null].filter(Boolean).join(' · ')}${l.by === 'you' ? ' (by you)' : ''}`
    : l?.status === 'none' ? '\r\nNo receipt for this payment.' : '';
  const when = f.paid_at ? new Date(f.paid_at).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : null;
  return ['Read by Tip:', f.amount != null ? `Rs ${f.amount}` : null, f.payee ? `to ${f.payee}` : null, when ? `on ${when}` : null,
    f.status, f.upi_ref ? `UPI ref ${f.upi_ref}` : null].filter(Boolean).join(' ') + linked;
}

export function parseShotData(text) {
  const line = (text ?? '').split(/\r?\n/).find(l => l.startsWith(DATA_MARK));
  if (!line) return null;
  try { return JSON.parse(line.slice(DATA_MARK.length)); } catch { return null; }
}

// RFC 822 message holding one screenshot. `email` is the user's own address; `data` is what Tip read.
export function buildShotEmail({ email, bytes, mime, data = null, date = new Date(), rand = Math.random().toString(36).slice(2) }) {
  const stamp = date.toISOString().slice(0, 16).replace(/[-:T]/g, '');
  const filename = `payment-screenshot-${stamp}.${EXT[mime] ?? 'img'}`;
  const boundary = `tip-${rand}`;
  const b64 = bytesToBase64(bytes).replace(/.{76}/g, '$&\r\n');
  return [
    `From: ${email}`, `To: ${email}`, `Subject: ${SHOT_SUBJECT}`, `Date: ${date.toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: <${stamp}.${rand}@tip.invalid>`, `X-Tip: ${SHOT_MARK}`, 'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${boundary}"`, '',
    `--${boundary}`, 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', '',
    utf8Base64([
      'Payment screenshot saved by Tip (Transaction Intelligence Platform). Delete this email to remove it from Tip.',
      '', summary(data), '',
      ...(data ? [DATA_MARK + JSON.stringify(data)] : []),
    ].join('\r\n')), '',
    `--${boundary}`, `Content-Type: ${mime}; name="${filename}"`, `Content-Disposition: attachment; filename="${filename}"`,
    'Content-Transfer-Encoding: base64', '', b64, `--${boundary}--`, '',
  ].join('\r\n');
}

// Gmail search for candidate screenshot emails: notes to yourself with an image attached.
export const SHOT_QUERY = 'from:me to:me has:attachment (filename:png OR filename:jpg OR filename:jpeg OR filename:webp OR filename:heic OR filename:gif)';

// Trust rule: only screenshots you saved yourself. Either Tip filed it (marker header, and no
// Authentication-Results, which Gmail adds to every message delivered from outside), or you sent it
// from your own account (Gmail's SENT label). A stranger can't fake either by emailing you.
// A note Tip filed itself: Tip's marker header, and no Authentication-Results (Gmail adds that to every message
// delivered from outside, so nobody can send you something that passes this). Screenshots you emailed yourself
// are yours, not Tip's, and never count.
export function isTipNote(email) {
  const mark = email.header(SHOT_HEADER);
  return TIP_KINDS.some(k => mark.startsWith(k)) && email.headerAll('authentication-results').length === 0;
}

export function isOwnShot(email, labelIds = []) {
  const filedByTip = email.header(SHOT_HEADER) === SHOT_MARK && email.headerAll('authentication-results').length === 0;
  return filedByTip || labelIds.includes('SENT');
}

// Image attachments of a screenshot email (by declared type; bytes are checked again when downloaded).
export const shotImages = email => email.attachments.filter(a => /^image\/(png|jpe?g|webp|heic|gif)$/i.test(a.mimeType));
