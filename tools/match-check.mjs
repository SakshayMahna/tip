// Check screenshot ↔ receipt matching on your real Gmail data, from the terminal.
//
//   node tools/match-check.mjs <from YYYY-MM-DD> <to YYYY-MM-DD> [port=8000] [--save]
//
// Same sign-in as tools/discover.mjs (stop the dev server first): one Authorize click hands a read-only token
// to this script. It reads the receipts Tip's templates recognise and the payment screenshots Tip filed in
// that window, runs lib/match.js, and prints every candidate pair with its score and reasons.
// Nothing is written to disk (the token stays in memory), unless you pass --save: then the screenshot images and
// what Tip read from them go to examples/shots/gmail/ (private, gitignored), to re-run the reader on them.
// Screenshots whose notes don't carry read details yet can be supplied from a local OCR run:
// examples/shots/ocr.local.json (output of tools/ocr-test.html), matched to notes by image size.
import { createServer } from 'node:http';
import { existsSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { CLIENT_ID } from '../config.js';
import { TEMPLATES, recognise } from '../templates/index.js';
import { fromGmail } from '../lib/gmail.js';
import { isOwnShot, shotImages, parseShotData, SHOT_QUERY, SHOT_HEADER, SHOT_MARK } from '../lib/shots.js';
import { scorePair, matchAll } from '../lib/match.js';

const SAVE = process.argv.includes('--save');
const [FROM, TO, port] = process.argv.slice(2).filter(a => a !== '--save'), PORT = +(port ?? 8000);
const SAVE_DIR = new URL('../examples/shots/gmail/', import.meta.url);
if (!/^\d{4}-\d\d-\d\d$/.test(FROM ?? '') || !/^\d{4}-\d\d-\d\d$/.test(TO ?? '')) {
  console.error('Usage: node tools/match-check.mjs 2026-12-07 2026-12-10'); process.exit(1);
}
const since = new Date(`${FROM}T00:00`).getTime(), until = new Date(`${TO}T00:00`).getTime() + 86400000;
const SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
const API = 'https://gmail.googleapis.com/gmail/v1/users/me';

const PAGE = `<!doctype html><meta charset="utf-8"><title>Tip · match check</title>
<body style="font:16px system-ui;max-width:520px;margin:15vh auto;text-align:center">
<h2>Allow read-only Gmail access for the match check</h2>
<p>The token goes only to the script running on this computer.</p>
<button id="go" style="font:inherit;padding:10px 20px">Authorize</button><p id="s"></p>
<script src="https://accounts.google.com/gsi/client"></script>
<script>
go.onclick = () => google.accounts.oauth2.initTokenClient({
  client_id: ${JSON.stringify(CLIENT_ID)}, scope: ${JSON.stringify(SCOPE)},
  callback: r => r.error ? (s.textContent = r.error) :
    fetch('/token', { method: 'POST', body: r.access_token }).then(() => { s.textContent = 'Done. You can close this tab; results are in the terminal.'; go.remove(); }),
}).requestAccessToken();
</script>`;

const token = await new Promise((resolve, reject) => {
  const server = createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/token') {
      let body = '';
      req.on('data', c => { body += c; });
      req.on('end', () => { res.end('ok'); server.close(); resolve(body.trim()); });
    } else if (req.url === '/') res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(PAGE);
    else res.writeHead(404).end();
  });
  server.on('error', e => reject(e.code === 'EADDRINUSE' ? new Error(`Port ${PORT} is busy: stop the dev server first.`) : e));
  server.listen(PORT, '127.0.0.1', () => {
    console.log(`Open http://localhost:${PORT}/ and press Authorize…`);
    execFile('open', [`http://localhost:${PORT}/`], () => {});
  });
}).catch(e => { console.error(e.message); process.exit(1); });

async function gmail(path) {
  const res = await fetch(`${API}/${path}`, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`Gmail ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return res.json();
}
async function listIds(q) {
  const ids = [];
  let page = '';
  do {
    const r = await gmail(`messages?q=${encodeURIComponent(q)}&maxResults=500${page && `&pageToken=${page}`}`);
    ids.push(...(r.messages ?? []).map(m => m.id));
    page = r.nextPageToken ?? '';
  } while (page);
  return ids;
}

const after = Math.floor((since - 2 * 86400000) / 1000), before = Math.ceil((until + 2 * 86400000) / 1000);
const fmt = ms => new Date(ms).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

// Receipts
const receiptIds = await listIds(`(${TEMPLATES.map(t => `(${t.gmailQuery})`).join(' OR ')}) after:${after} before:${before}`);
const receipts = [];
for (const id of receiptIds) {
  const hit = recognise(fromGmail(await gmail(`messages/${id}?format=full&fields=id,payload`)));
  const t = hit && Date.parse(hit.record.purchase_at);
  if (hit && t >= since && t < until) receipts.push({ id, merchant: hit.template.merchant, record: hit.record });
}

// Screenshots
const local = existsSync(new URL('../examples/shots/ocr.local.json', import.meta.url))
  ? JSON.parse(readFileSync(new URL('../examples/shots/ocr.local.json', import.meta.url), 'utf8')) : [];
const shots = [];
for (const id of await listIds(`${SHOT_QUERY} after:${after} before:${before}`)) {
  const m = await gmail(`messages/${id}?format=full&fields=id,labelIds,internalDate,payload`);
  const email = fromGmail(m);
  if (!isOwnShot(email, m.labelIds ?? [])) continue;
  const own = email.header(SHOT_HEADER) === SHOT_MARK;
  for (const [i, att] of shotImages(email).entries()) {
    const data = own ? parseShotData(email.text) : null;
    let fields = data?.fields ?? null, source = 'note';
    if (!fields) { fields = local.find(l => l.size === att.size)?.fields ?? null; source = fields ? 'local OCR' : 'none'; }
    const at = +m.internalDate;
    if (!(at >= since && at < until || (fields?.paid_at >= since && fields.paid_at < until))) continue;
    // The OCR line the date was read from, to see misreads.
    const dateLine = (data?.ocr?.text ?? '').split('\n').find(l => /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b.*\d{4}/i.test(l));
    shots.push({ key: `${id}:${i}`, fields, source, at, link: data?.link, dateLine });
    if (SAVE) {
      mkdirSync(SAVE_DIR, { recursive: true });
      if (!att.data && att.id) {
        const b = (await gmail(`messages/${id}/attachments/${att.id}`)).data;
        att.data = Buffer.from(b.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
      }
      if (att.data) writeFileSync(new URL(`${id}_${i}.${att.mimeType.split('/')[1] ?? 'img'}`, SAVE_DIR), att.data);
      writeFileSync(new URL(`${id}_${i}.json`, SAVE_DIR), JSON.stringify({ id, at, size: att.size, data }, null, 1));
    }
  }
}

// Report
console.log(`\n${receipts.length} receipts, ${shots.length} screenshots (${FROM} to ${TO})\n`);
console.log('Receipts:');
for (const r of receipts.sort((a, b) => a.record.purchase_at.localeCompare(b.record.purchase_at))) {
  const extra = r.merchant === 'Uber' ? ` · paid ${r.record.paid_at ? fmt(Date.parse(r.record.paid_at)) : '?'} · ${r.record.payment_method}` : '';
  console.log(`  ${r.merchant.padEnd(7)} ₹${(r.record.amount_paise / 100).toFixed(2).padStart(8)}  ${fmt(Date.parse(r.record.purchase_at))}${extra}  ${r.record.title}`);
}
const { byShot } = matchAll(shots, receipts);
console.log('\nScreenshots:');
for (const s of shots.sort((a, b) => (a.fields?.paid_at ?? 0) - (b.fields?.paid_at ?? 0))) {
  const f = s.fields;
  console.log(`\n  ₹${f?.amount ?? '?'} to ${f?.payee ?? '?'} · ${f?.paid_at ? fmt(f.paid_at) : '?'}  [details from ${s.source}; saved ${fmt(s.at)}; ${s.key}]`);
  if (s.dateLine) console.log(`    OCR date line: ${JSON.stringify(s.dateLine)}`);
  if (s.link) console.log(`    stored link: ${s.link.status}${s.link.status === 'linked' ? ` ${s.link.merchant} ${s.link.title} (${s.link.by})` : ` (${s.link.by})`}`);
  const m = byShot.get(s.key);
  const r = m && receipts.find(x => x.id === m.receiptId);
  console.log(r ? `    → ${m.level.toUpperCase()} ${Math.round(m.score * 100)}%: ${r.merchant} ₹${(r.record.amount_paise / 100).toFixed(2)} ${r.record.title}` : '    → no match');
  const cands = f ? receipts.map(r => ({ r, p: scorePair(f, r.record, r.merchant) })).filter(x => x.p).sort((a, b) => b.p.score - a.p.score).slice(0, 3) : [];
  for (const { r, p } of cands) console.log(`      ${String(Math.round(p.score * 100)).padStart(3)}%  ${r.merchant} ₹${(r.record.amount_paise / 100).toFixed(2)} ${fmt(Date.parse(r.record.purchase_at))}: ${p.reasons.join(' · ')}`);
}
