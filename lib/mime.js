// Minimal RFC 822 / MIME parser. Runs in the browser and in Node (tests).
// parseEml(bytes) -> { headers, header(name), headerAll(name), html, text, attachments: [{filename, mimeType, data}] }

const latin1 = new TextDecoder('latin1');

export function base64UrlToBytes(s) {
  return base64ToBytes(s.replace(/-/g, '+').replace(/_/g, '/'));
}

function base64ToBytes(s) {
  const bin = atob(s.replace(/[^A-Za-z0-9+/]/g, ''));
  return Uint8Array.from(bin, c => c.charCodeAt(0));
}

function qpToBytes(s) {
  const out = [];
  s = s.replace(/=\r?\n/g, '');
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(s.slice(i + 1, i + 3))) { out.push(parseInt(s.slice(i + 1, i + 3), 16)); i += 2; }
    else out.push(s.charCodeAt(i) & 0xff);
  }
  return Uint8Array.from(out);
}

export function decodeText(bytes, charset = 'utf-8') {
  try { return new TextDecoder(charset).decode(bytes); } catch { return new TextDecoder('utf-8').decode(bytes); }
}

// RFC 2047 encoded words: =?utf-8?B?...?= / =?utf-8?Q?...?=
export function decodeWords(s) {
  return s
    .replace(/\?=\s+=\?/g, '?==?')
    .replace(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g, (_, cs, enc, data) =>
      decodeText(enc.toUpperCase() === 'B' ? base64ToBytes(data) : qpToBytes(data.replace(/_/g, ' ')), cs));
}

function parseHeaders(block) {
  const headers = [];
  for (const line of block.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
    const i = line.indexOf(':');
    if (i > 0) headers.push([line.slice(0, i).trim().toLowerCase(), decodeWords(line.slice(i + 1).trim())]);
  }
  return headers;
}

function params(value) {
  const [type, ...rest] = value.split(';');
  const p = { _: type.trim().toLowerCase() };
  for (const part of rest) {
    const m = part.match(/^\s*([\w*-]+)\s*=\s*"?([^"]*)"?\s*$/);
    if (!m) continue;
    let [, k, v] = m;
    k = k.toLowerCase();
    if (k.endsWith('*')) { k = k.slice(0, -1); v = decodeURIComponent(v.replace(/^[^']*'[^']*'/, '')); } // RFC 2231
    p[k] = v;
  }
  return p;
}

function parsePart(str, out) {
  const split = str.search(/\r?\n\r?\n/);
  const headers = parseHeaders(split < 0 ? str : str.slice(0, split));
  const body = split < 0 ? '' : str.slice(split).replace(/^\r?\n\r?\n/, '');
  const get = n => headers.find(([k]) => k === n)?.[1] ?? '';
  const ct = params(get('content-type') || 'text/plain');
  const cd = params(get('content-disposition') || 'inline');

  if (ct._.startsWith('multipart/') && ct.boundary) {
    const parts = body.split(new RegExp(`\\r?\\n?--${ct.boundary.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:--)?[ \\t]*\\r?\\n?`));
    for (const p of parts.slice(1)) if (p.trim()) parsePart(p, out);
    return headers;
  }
  const enc = get('content-transfer-encoding').toLowerCase();
  const bytes = enc === 'base64' ? base64ToBytes(body) : enc === 'quoted-printable' ? qpToBytes(body) : Uint8Array.from(body, c => c.charCodeAt(0) & 0xff);
  const filename = cd.filename || ct.name;
  if (cd._ === 'attachment' || (filename && !ct._.startsWith('text/'))) {
    out.attachments.push({ filename: filename || 'attachment', mimeType: ct._, data: bytes });
  } else if (ct._ === 'text/html' && out.html == null) {
    out.html = decodeText(bytes, ct.charset);
  } else if (ct._ === 'text/plain' && out.text == null) {
    out.text = decodeText(bytes, ct.charset);
  }
  return headers;
}

export function parseEml(bytes) {
  const out = { html: null, text: null, attachments: [] };
  const headers = parsePart(latin1.decode(bytes), out);
  out.headers = headers;
  out.header = n => headers.find(([k]) => k === n.toLowerCase())?.[1] ?? '';
  out.headerAll = n => headers.filter(([k]) => k === n.toLowerCase()).map(([, v]) => v);
  return out;
}

// HTML -> non-empty, whitespace-normalised text lines (one per text node, like BeautifulSoup get_text("\n")).
const ENTITIES = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', bull: '•', copy: '©', hellip: '…', zwnj: '', shy: '', ndash: '–', mdash: '—', rupee: '₹' };
export function htmlToLines(html) {
  return html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(head|style|script|title)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/<[^>]+>/g, '\n')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) =>
      e[0] === '#' ? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : +e.slice(1)) : ENTITIES[e.toLowerCase()] ?? m)
    .split('\n')
    .map(l => l.replace(/[\s ​‌͏­]+/g, ' ').trim())
    .filter(Boolean);
}
