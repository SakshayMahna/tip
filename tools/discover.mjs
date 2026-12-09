// Discover which senders in your Gmail look like money going out, to choose the next templates.
//
//   node tools/discover.mjs [days=180] [port=8000]
//
// Uses the OAuth client in config.js. Google only accepts sign-in from the origin registered for it
// (http://localhost:8000), so stop the dev server first. The script serves a one-button page there, the
// page hands the read-only token back to this script, and the script reads only From / Subject /
// List-Unsubscribe and Gmail's one-line snippet: never full bodies or attachments. The token is never written.
// Output: examples/discover.local.json (gitignored) and a summary on stdout. Numbers are masked.
import { createServer } from 'node:http';
import { mkdirSync, writeFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { CLIENT_ID } from '../config.js';
import { TEMPLATES } from '../templates/index.js';

const DAYS = +(process.argv[2] ?? 180), PORT = +(process.argv[3] ?? 8000);
const SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
const API = 'https://gmail.googleapis.com/gmail/v1/users/me';
const OUT = new URL('../examples/discover.local.json', import.meta.url);
const PARALLEL = 6, MAX = 4000;
const QUERY = [
  'category:purchases',
  'subject:(receipt OR invoice OR order OR payment OR paid OR booking OR booked OR bill OR transaction OR debited OR charged OR subscription OR renewal OR refund OR ticket OR recharge OR purchase)',
  '"debited" OR "amount paid" OR "total paid" OR "order total"',
].map(q => `(${q})`).join(' OR ') + ` newer_than:${DAYS}d`;
const MONEY = /₹\s?\d|\bRs\.?\s?\d|\bINR\s?\d/i;
const mask = s => s.replace(/\d[\d,.:/-]*/g, '#').replace(/\s+/g, ' ').trim();

// ---- 1. get a token through the browser (Google Identity Services, same as the web app) ----
const PAGE = `<!doctype html><meta charset="utf-8"><title>Tip · discover</title>
<body style="font:16px system-ui;max-width:520px;margin:15vh auto;text-align:center">
<h2>Allow read-only Gmail access for the discover script</h2>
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
    } else if (req.url === '/' ) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(PAGE);
    } else res.writeHead(404).end();
  });
  server.on('error', e => reject(e.code === 'EADDRINUSE' ? new Error(`Port ${PORT} is busy: stop the dev server first.`) : e));
  server.listen(PORT, '127.0.0.1', () => {
    const url = `http://localhost:${PORT}/`;
    console.log(`Open ${url} and press Authorize…`);
    execFile('open', [url], () => {});
  });
}).catch(e => { console.error(e.message); process.exit(1); });

// ---- 2. scan ----
// Gmail's per-user quota is per minute: on a rate limit every worker pauses together, up to a minute.
let pauseUntil = 0;
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function gmail(path) {
  for (let attempt = 0; ; attempt++) {
    while (Date.now() < pauseUntil) await sleep(pauseUntil - Date.now());
    const res = await fetch(`${API}/${path}`, { headers: { Authorization: `Bearer ${token}` } });
    if (res.ok) return res.json();
    const err = await res.json().catch(() => ({}));
    const reason = err.error?.errors?.[0]?.reason ?? '';
    if ((res.status === 429 || res.status >= 500 || /rate ?limit|concurrent/i.test(reason)) && attempt < 10) {
      const wait = Math.min(60000, 2000 * 2 ** attempt);
      if (Date.now() + wait > pauseUntil) { pauseUntil = Date.now() + wait; console.log(`\n  Gmail rate limit: pausing ${wait / 1000}s…`); }
      continue;
    }
    throw new Error(`Gmail ${res.status} ${reason}: ${err.error?.message ?? ''}`);
  }
}
async function pool(items, limit, fn) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => { while (next < items.length) await fn(items[next++]); }));
}

const ids = [];
let page = '';
do {
  const r = await gmail(`messages?q=${encodeURIComponent(QUERY)}&maxResults=500${page && `&pageToken=${page}`}`);
  ids.push(...(r.messages ?? []).map(m => m.id));
  page = r.nextPageToken ?? '';
} while (page && ids.length < MAX);
const todo = ids.slice(0, MAX);
console.log(`Found ${ids.length} candidate emails in the last ${DAYS} days; reading metadata of ${todo.length}…`);

const bySender = new Map();
let done = 0;
await pool(todo, PARALLEL, async id => {
  const m = await gmail(`messages/${id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=List-Unsubscribe&fields=snippet,labelIds,payload/headers`);
  const hd = n => m.payload?.headers?.find(x => x.name.toLowerCase() === n.toLowerCase())?.value ?? '';
  const from = hd('From').match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>/);
  const addr = (from?.[2] ?? hd('From')).trim().toLowerCase(), name = from?.[1]?.trim() ?? '';
  const subject = hd('Subject'), snippet = m.snippet ?? '';
  const s = bySender.get(addr) ?? { addr, name, count: 0, money: 0, bulk: 0, promotions: 0, subjects: {}, snippets: [] };
  s.count++;
  if (MONEY.test(`${subject} ${snippet}`)) s.money++;
  if (hd('List-Unsubscribe')) s.bulk++;
  if (m.labelIds?.includes('CATEGORY_PROMOTIONS')) s.promotions++;
  const k = mask(subject);
  s.subjects[k] = (s.subjects[k] ?? 0) + 1;
  if (s.snippets.length < 2 && MONEY.test(snippet)) s.snippets.push(mask(snippet).slice(0, 160));
  bySender.set(addr, s);
  if (++done % 50 === 0) process.stdout.write(`  ${done}/${todo.length}\r`);
});

// ---- 3. report ----
const senders = [...bySender.values()]
  .map(s => ({ ...s, template: TEMPLATES.find(t => t.gmailQuery.includes(`from:${s.addr}`))?.id ?? null,
    subjects: Object.entries(s.subjects).sort((a, b) => b[1] - a[1]).slice(0, 5) }))
  .sort((a, b) => b.money - a.money || b.count - a.count);
mkdirSync(new URL('../examples/', import.meta.url), { recursive: true });
writeFileSync(OUT, JSON.stringify({ days: DAYS, scanned: todo.length, found: ids.length, senders }, null, 1));

console.log(`\n${senders.length} senders. Likely transactional (amount seen, not mostly promotions):\n`);
for (const s of senders.filter(s => s.money && s.promotions / s.count < 0.5).slice(0, 60))
  console.log(`${String(s.count).padStart(4)} ${String(s.money).padStart(4)}₹  ${s.addr}${s.template ? `  [${s.template}]` : ''}\n          ${s.subjects.slice(0, 2).map(([k, c]) => `${c}× ${k}`).join('  |  ')}`);
console.log(`\nFull results: ${OUT.pathname}`);
