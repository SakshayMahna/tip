// Converts a Gmail API message (format=full) into the same email shape parseEml() returns,
// without downloading attachments: they carry an `id` and `data: null` until fetched.
import { base64UrlToBytes, decodeWords, decodeText } from './mime.js';

export function fromGmail(msg) {
  const headers = (msg.payload?.headers ?? []).map(({ name, value }) => [name.toLowerCase(), decodeWords(value)]);
  const out = { html: null, text: null, attachments: [], headers };

  (function walk(p) {
    if (p.parts?.length) return p.parts.forEach(walk);
    const type = (p.headers ?? []).find(h => h.name.toLowerCase() === 'content-type')?.value ?? '';
    const charset = /charset="?([^";\s]+)/i.exec(type)?.[1] ?? 'utf-8';
    const data = p.body?.data ? base64UrlToBytes(p.body.data) : null;
    if (p.filename) {
      out.attachments.push({ filename: p.filename, mimeType: p.mimeType, size: p.body?.size ?? data?.length ?? 0, id: p.body?.attachmentId ?? null, data });
    } else if (p.mimeType === 'text/html' && out.html == null && data) {
      out.html = decodeText(data, charset);
    } else if (p.mimeType === 'text/plain' && out.text == null && data) {
      out.text = decodeText(data, charset);
    }
  })(msg.payload ?? {});

  out.header = n => headers.find(([k]) => k === n.toLowerCase())?.[1] ?? '';
  out.headerAll = n => headers.filter(([k]) => k === n.toLowerCase()).map(([, v]) => v);
  return out;
}
