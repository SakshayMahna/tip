// Tip (Transaction Intelligence Platform): browser app.
// Google sign-in (token in this tab only) → read Gmail → templates → summary, list, bulk ZIP; payment screenshots saved to / trashed from the user's own Gmail.
import { CLIENT_ID } from './config.js';

// Clickjacking guard: never run inside another site's frame (it could trick taps on Save, Delete or sign-in).
if (window.top !== window.self) { document.documentElement.hidden = true; throw new Error('Tip does not run inside a frame.'); }
import { parseEml, base64UrlToBytes } from './lib/mime.js';
import { fromGmail } from './lib/gmail.js';
import { makeZip } from './lib/zip.js';
import { TEMPLATES, recognise } from './templates/index.js';
import { imageType, buildShotEmail, bytesToBase64, toBase64Url, isOwnShot, shotImages, SHOT_QUERY, MAX_SHOT_BYTES, SHOT_HEADER, SHOT_MARK, parseShotData, READER, isTipNote, TIP_NOTES_QUERY } from './lib/shots.js';
import { readShot } from './lib/ocr.js';
import { parseShot } from './lib/screens.js';
import { matchAll } from './lib/match.js';

// gmail.readonly reads receipts; gmail.insert only adds the payment screenshots you save (it can't send, change or delete).
const SCOPE_READ = 'https://www.googleapis.com/auth/gmail.readonly', SCOPE_INSERT = 'https://www.googleapis.com/auth/gmail.insert';
const SCOPE = `${SCOPE_READ} ${SCOPE_INSERT}`;
// Asked for only when the user first deletes a screenshot; used only to move Tip's own screenshot notes to Trash.
const SCOPE_MODIFY = 'https://www.googleapis.com/auth/gmail.modify';
const API = 'https://gmail.googleapis.com/gmail/v1/users/me';
const DAY = 86400000, IST = 330 * 60000, BUFFER_DAYS = 2;
const PARALLEL = 6; // concurrent Gmail requests (more triggers Gmail's per-user concurrency limit)
const PERIODS = { 'this-month': 'This month', 'last-month': 'Last month', '30': 'Last 30 days', '90': 'Last 90 days' };
const ROLE_LABEL = { tax_invoice: 'Tax invoice', supporting: 'Order summary', receipt: 'Receipt' };
const PAYMENT_LABEL = { digital_unknown: 'Paid online (via Zomato)', off_platform: 'Paid to driver (cash or UPI)' };

// cache: Gmail message id -> receipt or null (not a receipt). Memory only; gone when the tab closes.
// shots: payment screenshots saved in Gmail (shotCache: message id -> screenshots in it). Memory only.
const state = { token: null, tokenExp: 0, scopes: '', email: null, period: '30', range: null, receipts: [], selected: new Set(), merchant: 'all', q: '', cache: new Map(), shots: [], shotCache: new Map() };
const $ = id => document.getElementById(id);
const dark = matchMedia('(prefers-color-scheme: dark)');

// ---------- formatting ----------
const inr = p => (p < 0 ? '−₹' : '₹') + (Math.abs(p) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const inrShort = p => '₹' + Math.round(p / 100).toLocaleString('en-IN');
const fmt = (iso, o) => new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', ...o });
const time = iso => fmt(iso, { hour: 'numeric', minute: '2-digit' });
const dayKey = t => new Date(+new Date(t) + IST).toISOString().slice(0, 10);
const dayLabel = key => new Date(key + 'T00:00:00Z').toLocaleDateString('en-IN', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });
const amountOf = r => r.record.amount_paise ?? 0;
const chartColor = t => (dark.matches ? t.brand.chartDark : t.brand.chart);

// Tiny DOM builder: text is always set as text nodes (email content is never parsed as HTML).
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'checked') el.checked = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat(Infinity).filter(x => x != null && x !== false));
  return el;
}

const logo = (t, size = '') => h('span', {
  class: `logo ${size}`, 'aria-hidden': 'true',
  style: `background:${t.brand.tile};color:${t.brand.ink};${t.brand.italic ? 'font-style:italic;' : ''}`,
}, t.brand.wordmark);

// ---------- periods ----------
function rangeFor(period) {
  const now = Date.now();
  const ist = new Date(now + IST), y = ist.getUTCFullYear(), m = ist.getUTCMonth();
  const monthStart = (yy, mm) => Date.UTC(yy, mm, 1) - IST;
  if (period === 'this-month') return { since: monthStart(y, m), until: now };
  if (period === 'last-month') return { since: monthStart(y, m - 1), until: monthStart(y, m) };
  return { since: now - +period * DAY, until: now };
}

// ---------- Google + Gmail ----------
// Staying signed in: Google gives a browser-only app a 1-hour token and no refresh token.
// - The token is kept in sessionStorage: survives reloads, dropped when the tab closes or it expires.
// - Only the Gmail address is kept in localStorage, so the next sign-in is one tap with no consent screen.
const TOKEN_KEY = 'tip.session', HINT_KEY = 'tip.account';
const savedHint = () => localStorage.getItem(HINT_KEY);
function savedToken() {
  try {
    const s = JSON.parse(sessionStorage.getItem(TOKEN_KEY));
    if (s && s.exp > Date.now() + 60000) return s;
  } catch {}
  sessionStorage.removeItem(TOKEN_KEY);
  return null;
}
function setToken(token, expiresIn, scopes = '') {
  state.token = token;
  state.tokenExp = token ? Date.now() + expiresIn * 1000 : 0;
  state.scopes = token ? scopes : '';
  if (token) sessionStorage.setItem(TOKEN_KEY, JSON.stringify({ token, exp: state.tokenExp, scopes }));
  else sessionStorage.removeItem(TOKEN_KEY);
}

function signIn(scope = SCOPE) {
  return new Promise((resolve, reject) => {
    if (!window.google?.accounts?.oauth2) return reject(new Error('Google sign-in did not load. Check your connection and reload.'));
    const hint = savedHint();
    google.accounts.oauth2.initTokenClient({
      client_id: CLIENT_ID, scope, ...(hint && { login_hint: hint }),
      callback: r => {
        if (r.error) return reject(new Error(r.error_description || r.error));
        setToken(r.access_token, +r.expires_in || 3600, r.scope ?? '');
        if (!canRead()) return reject(new Error('Tip needs permission to read your Gmail to find receipts.'));
        resolve(r.access_token);
      },
      error_callback: e => reject(new Error(e.type === 'popup_closed' ? 'Sign-in was cancelled.' : e.message || e.type)),
    }).requestAccessToken(hint ? { prompt: '' } : {}); // prompt '' skips the consent screen once granted
  });
}

const canRead = () => state.scopes.split(' ').includes(SCOPE_READ);
const canSave = () => state.scopes.split(' ').includes(SCOPE_INSERT);
const canDelete = () => state.scopes.split(' ').includes(SCOPE_MODIFY);
// Signed in with save permission and at least a minute left: saving needs no sign-in tap.
const readyToSave = () => Boolean(state.token && state.tokenExp > Date.now() + 60000 && canSave());

// Show which Gmail account is connected, and remember it as the next sign-in hint.
async function showAccount() {
  try {
    const { emailAddress } = await gmail('profile?fields=emailAddress');
    state.email = emailAddress;
    localStorage.setItem(HINT_KEY, emailAddress);
    $('accountLabel').textContent = emailAddress;
  } catch {}
}

// Gmail's per-user quota is per minute: on a rate limit, all parallel requests pause together (up to a minute).
let pauseUntil = 0;
async function gmail(path, init = {}) {
  for (let attempt = 0; ; attempt++) {
    while (Date.now() < pauseUntil) await new Promise(r => setTimeout(r, pauseUntil - Date.now()));
    if (state.token && Date.now() > state.tokenExp - 30000) setToken(null);
    if (!state.token) throw new Error('Your Google session expired. Press Refresh to continue.');
    const res = await fetch(`${API}/${path}`, { ...init, headers: { Authorization: `Bearer ${state.token}`, ...init.headers } });
    if (res.status === 401) { setToken(null); throw new Error('Your Google session expired. Press Refresh to continue.'); }
    if (res.ok) return res.json();
    // Gmail signals rate limits as 429, or as 403 with reason rateLimitExceeded / userRateLimitExceeded.
    const err = await res.json().catch(() => ({}));
    const reason = err.error?.errors?.[0]?.reason ?? err.error?.status ?? '';
    if (res.status === 403 && /insufficient/i.test(`${reason} ${err.error?.message ?? ''}`)) {
      throw new Error('Tip doesn\'t have that Gmail permission yet. Use "Allow saving" or Refresh to approve it.');
    }
    const limited = res.status === 429 || res.status >= 500 || /rate ?limit|concurrent/i.test(`${reason} ${err.error?.message ?? ''}`);
    if (limited && attempt < 10) {
      const wait = Math.min(60000, 1000 * 2 ** attempt);
      if (Date.now() + wait > pauseUntil) { pauseUntil = Date.now() + wait; if (wait >= 4000) setStatus(`Gmail asked to slow down. Waiting ${wait / 1000}s…`); }
      continue;
    }
    throw new Error(`Gmail returned ${res.status}${reason ? ` (${reason})` : ''}: ${err.error?.message ?? 'request failed'}`);
  }
}

// Run fn over items with at most `limit` in flight.
async function pool(items, limit, fn) {
  let next = 0;
  const worker = async () => { while (next < items.length) { const i = next++; await fn(items[i], i); } };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

// Attachments and the original email are fetched only when needed (download / ZIP), then kept in memory.
async function attachmentData(r, att) {
  if (!att.data) att.data = base64UrlToBytes((await gmail(`messages/${r.id}/attachments/${att.id}`)).data);
  return att.data;
}
async function rawOf(r) {
  if (!r.raw) r.raw = base64UrlToBytes((await gmail(`messages/${r.id}?format=raw&fields=raw`)).raw);
  return r.raw;
}

async function listIds(query) {
  const ids = [];
  let page = '';
  do {
    const r = await gmail(`messages?q=${encodeURIComponent(query)}&maxResults=500${page && `&pageToken=${page}`}`);
    ids.push(...(r.messages ?? []).map(m => m.id));
    page = r.nextPageToken ?? '';
  } while (page);
  return ids;
}

// ---------- loading ----------
const setStatus = msg => { $('status').textContent = msg; };
function setProgress(f) {
  $('progress').hidden = f == null;
  $('progress').firstElementChild.style.width = `${Math.round((f ?? 0) * 100)}%`;
}

function showApp() {
  $('welcome').hidden = true;
  $('app').hidden = false;
  $('account').hidden = false;
  $('accountLabel').textContent = savedHint() ?? 'Gmail connected';
  $('signout').textContent = 'Sign out';
  showAccount();
}

async function connect() {
  try {
    await signIn();
    showApp();
    await load();
  } catch (e) {
    setStatus(e.message);
    if ($('app').hidden) alert(e.message);
  }
}

// Demo: the redacted samples shipped in templates/*/samples (file names come from expected.json).
async function demo() {
  const receipts = [];
  for (const t of TEMPLATES) {
    const dir = `templates/${t.id.replace('.', '-')}`;
    const expected = await (await fetch(`${dir}/expected.json`)).json();
    for (const file of Object.keys(expected).filter(k => !k.startsWith('_'))) {
      const raw = new Uint8Array(await (await fetch(`${dir}/samples/${encodeURIComponent(file)}`)).arrayBuffer());
      const email = parseEml(raw);
      const hit = recognise(email);
      if (hit) receipts.push({ id: file, raw, email, ...hit });
    }
  }
  receipts.sort((a, b) => b.record.purchase_at.localeCompare(a.record.purchase_at));
  const times = receipts.map(r => Date.parse(r.record.purchase_at));
  const since = Date.parse(dayKey(Math.min(...times)) + 'T00:00:00Z') - IST - 6 * DAY;
  Object.assign(state, { demo: true, receipts, selected: new Set(), range: { since, until: Math.max(...times) + DAY } });
  $('welcome').hidden = true; $('app').hidden = false; $('account').hidden = false;
  $('accountLabel').textContent = 'Sample data';
  $('signout').textContent = 'Exit demo';
  setStatus('Showing redacted sample receipts. Connect Gmail to see your own.');
  render();
}

async function load() {
  const wasDemo = state.demo;
  if (wasDemo) Object.assign(state, { demo: false, receipts: [], selected: new Set() });
  try {
    if (!state.token) await signIn();
    if (wasDemo) showApp();
    const range = rangeFor(state.period);
    const after = Math.floor((range.since - BUFFER_DAYS * DAY) / 1000); // epoch seconds: avoids Gmail's PST date parsing
    const before = Math.ceil((range.until + BUFFER_DAYS * DAY) / 1000);
    // Each template's query in its own parentheses: in Gmail search OR binds tighter than the implicit AND.
    const query = `(${TEMPLATES.map(t => `(${t.gmailQuery})`).join(' OR ')}) after:${after} before:${before}`;

    setStatus('Searching Gmail…');
    setProgress(0.02);
    const ids = await listIds(query);
    const inRange = r => { const t = Date.parse(r.record.purchase_at); return t >= range.since && t < range.until; };
    const collect = () => ids.map(id => state.cache.get(id)).filter(r => r && inRange(r))
      .sort((a, b) => b.record.purchase_at.localeCompare(a.record.purchase_at));
    const keep = new Set(ids);
    Object.assign(state, { range, receipts: collect(), selected: new Set([...state.selected].filter(id => keep.has(id))) });
    render();

    // Read only emails not seen this session; show receipts as they arrive.
    const todo = ids.filter(id => !state.cache.has(id));
    let done = 0, queued = false;
    const refreshSoon = () => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => { queued = false; state.receipts = collect(); render(); });
    };
    await pool(todo, PARALLEL, async id => {
      const m = await gmail(`messages/${id}?format=full&fields=id,payload`);
      const email = fromGmail(m);
      const hit = recognise(email);
      state.cache.set(id, hit ? { id, raw: null, email, ...hit } : null);
      done++;
      setStatus(`Reading emails ${done} of ${todo.length}…`);
      setProgress(done / todo.length);
      if (hit) refreshSoon();
    });
    state.receipts = collect();
    setProgress(null);
    const receipts = state.receipts;
    const skipped = ids.length - receipts.length;
    setStatus('Looking for payment screenshots…');
    await loadShots(range, after, before);
    setStatus(`Checked ${ids.length} email${ids.length === 1 ? '' : 's'} · ${receipts.length} receipt${receipts.length === 1 ? '' : 's'}` +
      (skipped ? ` · ${skipped} skipped (promotions or outside the period)` : '') +
      (state.shots.length ? ` · ${state.shots.length} payment screenshot${state.shots.length === 1 ? '' : 's'}` : ''));
    render(); // links screenshots to receipts; the banner says if any need you
    const linked = state.shots.filter(s => shotState(s) === 'linked').length;
    if (linked) $('status').append(` · ${linked} linked to receipts (📎)`);
  } catch (e) {
    setProgress(null);
    setStatus(e.message);
  }
}

// ---------- rendering ----------
const visible = () => state.receipts.filter(r =>
  (state.merchant === 'all' || r.template.id === state.merchant) &&
  (!state.q || `${r.template.merchant} ${r.record.title} ${r.record.subtitle ?? ''} ${r.record.order_id ?? ''}`.toLowerCase().includes(state.q)));

// Screenshot ↔ receipt matches, recomputed whenever receipts or screenshot details change (cheap).
// A screenshot's link lives in its Gmail note (data.link), so it's decided once:
//   { status: 'linked', by: 'model' | 'you', receipt (Gmail id), merchant, title, amount_paise, confidence, reasons }
//   { status: 'none', by }   no receipt (a shop, a person…): stop looking
//   absent                   not settled yet: the model tries again on each load
// Receipts load before screenshots, so linking happens as the screenshots arrive.
const NO_MATCHES = { byShot: new Map(), byReceipt: new Map(), dupes: new Map() };
const LINK_AFTER_DAYS = 3; // a payment still without a receipt after this is marked "no receipt"
let matches = NO_MATCHES;
function updateMatches() {
  if (state.demo) { matches = NO_MATCHES; return; }
  const byShot = new Map(), byReceipt = new Map(), dupes = new Map();
  const present = new Set(state.receipts.map(r => r.id));
  // The same payment saved twice (same UPI or Google transaction ID): the first saved counts, the rest are copies.
  const first = new Map();
  for (const s of [...state.shots].sort((a, b) => a.at - b.at)) {
    const f = s.data?.fields, id = f?.upi_ref ?? f?.app_txn_id;
    if (!id) continue;
    if (first.has(id)) dupes.set(s.key, first.get(id)); else first.set(id, s);
  }
  // 1. Stored links are final (made at an earlier load, or by you).
  for (const s of state.shots) {
    const l = s.data?.link;
    if (l?.status !== 'linked' || !present.has(l.receipt) || byReceipt.has(l.receipt) || dupes.has(s.key)) continue;
    const m = { shotKey: s.key, receiptId: l.receipt, score: l.confidence ?? 1, level: l.by === 'you' ? 'confirmed' : 'matched', reasons: l.reasons ?? [] };
    byShot.set(s.key, m);
    byReceipt.set(l.receipt, m);
  }
  // 2. The model, only for screenshots not settled yet, against receipts not already taken.
  const open = state.shots.filter(s => s.data?.fields && !s.data.link && !dupes.has(s.key));
  const fresh = matchAll(open.map(s => ({ key: s.key, fields: s.data.fields, decisions: s.data.decisions })),
    state.receipts.filter(r => !byReceipt.has(r.id)).map(r => ({ id: r.id, merchant: r.template.merchant, record: r.record })));
  for (const [k, m] of fresh.byShot) { byShot.set(k, m); byReceipt.set(m.receiptId, m); }
  matches = { byShot, byReceipt, dupes };
}

// Where a screenshot stands: reading | unreadable | duplicate | linked | none | pending (needs you).
function shotState(s) {
  if (!s.data) return s.readFailed || s.bad ? 'unreadable' : 'reading';
  if (matches.dupes.has(s.key)) return 'duplicate';
  if (s.data.link?.status === 'linked' || attached(matches.byShot.get(s.key))) return 'linked';
  if (s.data.link?.status === 'none') return 'none';
  return 'pending';
}

const linkTo = (r, m, by) => ({
  status: 'linked', by, receipt: r.id, merchant: r.template.merchant, title: r.record.title, amount_paise: r.record.amount_paise,
  confidence: by === 'you' ? 1 : Math.round(m.score * 1000) / 1000, reasons: by === 'you' ? ['you linked this'] : m.reasons, at: Date.now(),
});

// The link a screenshot's note should carry now (null: not settled yet, keep trying).
function desiredLink(s) {
  const l = s.data?.link;
  if (l) return l;
  const m = matches.byShot.get(s.key);
  if (m?.level === 'matched') return linkTo(state.receipts.find(r => r.id === m.receiptId), m, 'model');
  // "No receipt" only once Tip has seen the receipts on both sides of the payment (not at the period's edge).
  const paid = s.data?.fields?.paid_at ?? s.at, { since, until } = state.range ?? {};
  const seen = since != null && paid - since > DAY && until - paid > DAY;
  if (!m && seen && Date.now() - paid > LINK_AFTER_DAYS * DAY) return { status: 'none', by: 'model', at: Date.now() };
  return null;
}

// Save new details and links into the notes: one re-file per screenshot, only when something changed.
let persisting = false;
async function persistLinks() {
  if (persisting || readingShots || state.demo || !canDelete()) return;
  const todo = state.shots.filter(s => s.own && s.data && !s.saveFailed && shotState(s) !== 'duplicate' && (s.dirty || (!s.data.link && desiredLink(s))));
  if (!todo.length) return;
  persisting = true;
  try {
    await pool(todo, 2, async s => {
      try {
        const link = desiredLink(s);
        await shotUrl(s);
        await refileShot(s, link ? { ...s.data, link } : s.data);
        s.dirty = false;
      } catch (e) { s.saveFailed = true; console.warn('Could not save screenshot link', e); } // retried next session
    });
  } finally { persisting = false; }
  render();
}
const shotOf = m => m && state.shots.find(s => s.key === m.shotKey);
const pct = m => `${Math.round(m.score * 100)}%`;
const attached = m => Boolean(m) && m.level !== 'likely'; // matched by the model, or confirmed by you

function render() {
  updateMatches();
  renderPeriods();
  renderSummary();
  renderChips();
  renderList();
  renderSelection();
  renderShots();
}

function renderPeriods() {
  $('periods').replaceChildren(...Object.entries(PERIODS).map(([k, label]) =>
    h('button', { role: 'tab', 'aria-selected': String(!state.demo && k === state.period), onclick: () => { state.period = k; renderPeriods(); load(); } }, label)));
}

function renderSummary() {
  const all = state.receipts;
  const total = all.reduce((s, r) => s + amountOf(r), 0);
  const review = all.filter(r => r.record.status !== 'validated').length;
  const docs = all.reduce((s, r) => s + r.record.documents.length, 0);
  const byMerchant = TEMPLATES.map(t => {
    const rs = all.filter(r => r.template.id === t.id);
    return { t, count: rs.length, total: rs.reduce((s, r) => s + amountOf(r), 0) };
  }).filter(m => m.count);

  const toggle = id => { state.merchant = state.merchant === id ? 'all' : id; render(); };
  $('summary').replaceChildren(...[
    h('div', { class: 'top' },
      h('div', {},
        h('div', { class: 'kicker' }, `Spent · ${state.demo ? 'Sample data' : PERIODS[state.period]}`),
        h('div', { class: 'hero' }, inr(total))),
      h('div', { class: 'stats' },
        h('div', { class: 'stat' }, h('b', {}, String(all.length)), h('span', {}, 'receipts')),
        h('div', { class: 'stat' }, h('b', {}, String(docs)), h('span', {}, 'documents')),
        h('div', { class: `stat ${review ? 'warn' : ''}` }, h('b', {}, review ? `⚠ ${review}` : '✓ 0'), h('span', {}, 'need review')))),
    total ? h('div', { class: 'split', role: 'img', 'aria-label': byMerchant.map(m => `${m.t.merchant} ${inr(m.total)}`).join(', ') },
      byMerchant.map(m => h('div', { style: `flex:${m.total};background:${chartColor(m.t)}` }))) : null,
    h('div', { class: 'legend' }, byMerchant.map(m =>
      h('button', { 'aria-pressed': String(state.merchant === m.t.id), title: `Show only ${m.t.merchant}`, onclick: () => toggle(m.t.id) },
        h('span', { class: 'sw', style: `background:${chartColor(m.t)}` }),
        h('span', {}, m.t.merchant, ' · ', h('b', {}, inr(m.total)),
          h('span', { class: 'muted' }, ` · ${m.count} · ${Math.round((m.total / total) * 100)}%`))))),
    total ? dailyChart() : null].filter(Boolean));
}

// Daily spend, stacked by merchant. One bar per IST day in the period; hover/focus for exact values.
function dailyChart() {
  const { since, until } = state.range;
  const days = [];
  for (let t = Date.parse(dayKey(since) + 'T00:00:00Z'); t <= Date.parse(dayKey(until - 1) + 'T00:00:00Z'); t += DAY) days.push(new Date(t).toISOString().slice(0, 10));
  const sums = new Map(days.map(d => [d, new Map()]));
  for (const r of state.receipts) {
    const m = sums.get(dayKey(r.record.purchase_at));
    if (m) m.set(r.template, (m.get(r.template) ?? 0) + amountOf(r));
  }
  const dayTotal = d => [...sums.get(d).values()].reduce((a, b) => a + b, 0);
  const max = Math.max(...days.map(dayTotal), 1);
  const tip = $('tooltip');

  const show = (el, d) => {
    const parts = [...sums.get(d)].map(([t, v]) => h('div', {}, h('span', { class: 'sw', style: `background:${chartColor(t)}` }), `${t.merchant} ${inr(v)}`));
    tip.replaceChildren(h('div', {}, h('b', {}, dayLabel(d))), ...(parts.length ? parts : [h('div', {}, 'No receipts')]),
      parts.length > 1 ? h('div', {}, h('b', {}, `Total ${inr(dayTotal(d))}`)) : null);
    tip.hidden = false;
    const b = el.getBoundingClientRect(), w = tip.offsetWidth;
    tip.style.left = `${Math.min(Math.max(8, b.left + b.width / 2 - w / 2), innerWidth - w - 8)}px`;
    tip.style.top = `${b.top - tip.offsetHeight - 8}px`;
  };
  const hide = () => { tip.hidden = true; };

  return h('div', { class: 'chart' },
    h('div', { class: 'kicker', style: 'margin-bottom:8px' }, 'Daily spend'),
    h('span', { class: 'gridmax' }, inrShort(max)),
    h('div', { class: 'bars' }, days.map(d =>
      h('div', { class: 'bar', tabindex: '0', 'aria-label': `${dayLabel(d)}: ${inr(dayTotal(d))}`,
        onmouseenter: e => show(e.currentTarget, d), onfocus: e => show(e.currentTarget, d), onmouseleave: hide, onblur: hide },
        [...sums.get(d)].map(([t, v]) => h('div', { style: `height:calc(${(v / max) * 100}% - 2px);background:${chartColor(t)}` }))))),
    h('div', { class: 'axis' }, h('span', {}, dayLabel(days[0])), h('span', {}, dayLabel(days.at(-1)))));
}

function renderChips() {
  const chip = (id, label, t) => h('button', { 'aria-pressed': String(state.merchant === id), onclick: () => { state.merchant = id; render(); } },
    t ? logo(t, 'sm') : null, label);
  $('chips').replaceChildren(chip('all', 'All'), ...TEMPLATES.map(t => chip(t.id, t.merchant, t)));
}

function renderList() {
  const rows = visible();
  const groups = new Map();
  for (const r of rows) {
    const k = dayKey(r.record.purchase_at);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  $('list').replaceChildren(...[...groups].map(([k, rs]) => [
    h('div', { class: 'day' }, h('span', {}, dayLabel(k)), h('span', {}, inr(rs.reduce((s, r) => s + amountOf(r), 0)))),
    h('div', { class: 'group' }, rs.map(rowFor)),
  ]).flat());

  const total = rows.reduce((s, r) => s + amountOf(r), 0);
  $('count').textContent = rows.length ? `${rows.length} shown · ${inr(total)}` : '';
  $('selectAll').checked = rows.length > 0 && rows.every(r => state.selected.has(r.id));
  $('selectAll').disabled = rows.length === 0;
  const empty = $('empty');
  empty.hidden = rows.length > 0;
  empty.textContent = state.receipts.length ? 'No receipts match this filter.' : `No Zomato or Uber receipts found for ${PERIODS[state.period].toLowerCase()}.`;
}

function rowFor(r) {
  const ok = r.record.status === 'validated';
  const sel = state.selected.has(r.id);
  return h('div', { class: `row ${sel ? 'selected' : ''}`, onclick: () => openDetail(r) },
    h('label', { class: 'tap', onclick: e => e.stopPropagation() },
      h('input', { type: 'checkbox', checked: sel, 'aria-label': `Select ${r.record.title}`,
        onchange: e => toggleSelect(r.id, e.target.checked) })),
    logo(r.template),
    h('div', { class: 'main' },
      h('div', { class: 'title' }, r.record.title),
      h('div', { class: 'sub' }, `${r.template.merchant} · ${time(r.record.purchase_at)}${r.record.subtitle ? ' · ' + r.record.subtitle : ''}`)),
    h('div', { class: 'right' },
      h('div', { class: 'amount' }, r.record.amount_paise == null ? '—' : inr(r.record.amount_paise)),
      h('div', { class: 'badges' }, proofBadge(r),
        h('span', { class: `badge ${ok ? 'good' : 'warn'}`, title: ok ? 'Amounts and references checked' : r.record.problems.join('; ') },
          ok ? '✓ Checked' : '⚠ Review'))));
}

function proofBadge(r) {
  const m = matches.byReceipt.get(r.id);
  if (!m) return null;
  const sure = attached(m);
  return h('span', { class: `badge proof ${sure ? 'good' : 'warn'}`,
    title: `${sure ? 'Payment screenshot attached' : 'Possible payment screenshot: check it'} (${m.level === 'confirmed' ? 'confirmed by you' : pct(m)}): ${m.reasons.join(' · ')}` },
  sure ? '📎' : '📎?');
}

// ---------- selection ----------
function toggleSelect(id, on) {
  on ? state.selected.add(id) : state.selected.delete(id);
  renderList();
  renderSelection();
}

function renderSelection() {
  const sel = state.receipts.filter(r => state.selected.has(r.id));
  $('selbar').hidden = sel.length === 0;
  $('selCount').textContent = `${sel.length} selected`;
  $('selTotal').textContent = `· ${inr(sel.reduce((s, r) => s + amountOf(r), 0))}`;
  const printable = sel.filter(isEmailReceipt).length;
  $('selPrint').hidden = printable === 0;
  $('selPrint').textContent = `Print ${printable} receipt${printable === 1 ? '' : 's'}`;
}

// ---------- documents, ZIP, printing ----------
const isEmailReceipt = r => r.record.documents.some(d => d.role === 'receipt');
const slug = s => s.normalize('NFKD').replace(/[^\w]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
const folderOf = r => `${dayKey(r.record.purchase_at)}_${r.template.merchant}_${slug(r.record.title)}_${((r.record.amount_paise ?? 0) / 100).toFixed(2)}`;

function receiptHtml(htmls) {
  const clean = s => s.replace(/<script\b[\s\S]*?<\/script>/gi, '').replace(/<(meta|base|form|iframe|object|embed)\b[^>]*>/gi, '').replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  const body = s => s.match(/<body[^>]*>([\s\S]*)<\/body>/i)?.[1] ?? s;
  const styles = s => (s.match(/<style[\s\S]*?<\/style>/gi) ?? []).join('');
  return `<!doctype html><html><head><meta charset="utf-8">` +
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'">` +
    `<title>Receipts</title>${clean(styles(htmls[0]))}` +
    `<style>.ir-page{break-after:page}.ir-page:last-child{break-after:auto}.ir-note{font:14px system-ui;background:#fffbeb;color:#92400e;padding:10px 14px;text-align:center}@media print{.ir-note{display:none}}</style></head>` +
    `<body><div class="ir-note">To save as PDF: Print (⌘P / Ctrl+P, or Share → Print on iPhone) → Save as PDF. Images are blocked for privacy.</div>` +
    htmls.map(x => `<div class="ir-page">${clean(body(x))}</div>`).join('') + `</body></html>`;
}

function openHtml(doc) {
  const url = URL.createObjectURL(new Blob([doc], { type: 'text/html' }));
  window.open(url, '_blank', 'noopener');
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

function download(name, data, type) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.body.appendChild(h('a', { href: url, download: name, hidden: true }));
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

const csvCell = v => /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v);

// Fetch any attachments / original emails not yet downloaded, in parallel.
async function prefetch(receipts) {
  const jobs = receipts.flatMap(r => [
    () => rawOf(r),
    ...r.record.documents.map(d => r.email.attachments.find(a => a.filename === d.file)).filter(Boolean).map(a => () => attachmentData(r, a)),
  ]);
  let done = 0;
  await pool(jobs, PARALLEL, async job => { await job(); setStatus(`Preparing download ${++done} of ${jobs.length}…`); });
}

function buildZip(receipts) {
  const files = [];
  const rows = [['Date', 'Time', 'Merchant', 'Category', 'Description', 'Amount (INR)', 'Status', 'Reference', 'Payment', 'Folder', 'Documents', 'Payment proof']];
  for (const r of [...receipts].sort((a, b) => a.record.purchase_at.localeCompare(b.record.purchase_at))) {
    const folder = folderOf(r);
    const names = [];
    for (const doc of r.record.documents) {
      const att = r.email.attachments.find(a => a.filename === doc.file);
      if (att) { files.push({ name: `${folder}/${att.filename}`, data: att.data }); names.push(att.filename); }
      else if (doc.role === 'receipt' && r.email.html) { files.push({ name: `${folder}/receipt.html`, data: receiptHtml([r.email.html]) }); names.push('receipt.html'); }
    }
    files.push({ name: `${folder}/original-email.eml`, data: r.raw });
    // The matched payment screenshot (confident matches only), as proof the money left your account.
    const m = matches.byReceipt.get(r.id), s = shotOf(m);
    let proof = '';
    if (attached(m) && s?.att.data && !s.bad) {
      const name = `payment-screenshot.${s.att.mimeType.split('/')[1].replace('jpeg', 'jpg')}`;
      files.push({ name: `${folder}/${name}`, data: s.att.data });
      names.push(name);
      const f = s.data.fields;
      proof = `${f.app ?? 'screenshot'}: Rs ${f.amount} to ${f.payee ?? '?'}${f.upi_ref ? `, UPI ref ${f.upi_ref}` : ''} (${m.level === 'confirmed' ? 'confirmed' : `match ${pct(m)}`})`;
    }
    rows.push([dayKey(r.record.purchase_at), time(r.record.purchase_at), r.template.merchant, r.template.category, r.record.title,
      ((r.record.amount_paise ?? 0) / 100).toFixed(2), r.record.status === 'validated' ? 'checked' : 'needs review',
      r.record.order_id ?? '', PAYMENT_LABEL[r.record.payment_method] ?? r.record.payment_method ?? '', folder, names.join('; '), proof]);
  }
  files.unshift({ name: 'summary.csv', data: '﻿' + rows.map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n' });
  return makeZip(files);
}

function zipName(receipts) {
  const keys = receipts.map(r => dayKey(r.record.purchase_at)).sort();
  return `receipts_${keys[0]}_to_${keys.at(-1)}.zip`;
}

async function downloadZip(receipts) {
  const before = $('status').textContent;
  try {
    await prefetch(receipts);
    await Promise.all(receipts.map(r => shotOf(matches.byReceipt.get(r.id))).filter(Boolean).map(s => shotUrl(s)));
    download(zipName(receipts), buildZip(receipts), 'application/zip');
    setStatus(before);
  } catch (e) {
    setStatus(e.message);
    alert(e.message);
  }
}

async function downloadAttachment(r, att) {
  try { download(att.filename, await attachmentData(r, att), att.mimeType); } catch (e) { alert(e.message); }
}

// ---------- detail sheet ----------
const HIDDEN = new Set(['documents', 'problems', 'purchase_at', 'amount_paise', 'title', 'subtitle', 'template', 'status']);
const fieldValue = (k, v) =>
  /_at$/.test(k) ? fmt(v, { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' })
  : /_paise$/.test(k) ? inr(v)
  : k === 'payment_method' ? PAYMENT_LABEL[v] ?? v
  : Array.isArray(v) ? v.map(x =>
      typeof x !== 'object' ? String(x)
      : x.name != null ? `${x.name}${x.qty > 1 ? ` ×${x.qty}` : ''}${x.amount_paise != null ? ` ${inr(x.amount_paise)}` : ''}`
      : x.amount_paise != null ? `${x.label} ${inr(x.amount_paise)}`
      : JSON.stringify(x)).join(' · ')
  : String(v);

function openDetail(r) {
  const d = $('detail');
  const ok = r.record.status === 'validated';
  const docs = r.record.documents.map(doc => {
    const att = r.email.attachments.find(a => a.filename === doc.file);
    if (att) {
      return h('div', { class: 'doc' }, h('span', { class: 'ico' }, 'PDF'),
        h('div', { class: 'meta' }, h('div', {}, ROLE_LABEL[doc.role] ?? doc.role), h('div', {}, `${att.filename} · ${Math.max(1, Math.round((att.size ?? att.data?.length ?? 0) / 1024))} KB`)),
        h('button', { class: 'btn', onclick: () => downloadAttachment(r, att) }, 'Download'));
    }
    if (doc.role === 'receipt' && r.email.html) {
      return h('div', { class: 'doc' }, h('span', { class: 'ico' }, 'HTML'),
        h('div', { class: 'meta' }, h('div', {}, 'Receipt'), h('div', {}, 'Valid for reimbursement · open and print to PDF')),
        h('button', { class: 'btn', onclick: () => openHtml(receiptHtml([r.email.html])) }, 'Open'));
    }
    return null;
  });

  d.replaceChildren(
    h('div', { class: 'head' }, logo(r.template, 'lg'),
      h('div', {}, h('div', { style: 'font-weight:650' }, r.record.title), h('div', { class: 'muted', style: 'font-size:13px' }, `${r.template.merchant} · ${r.template.category}`)),
      h('button', { class: 'close', 'aria-label': 'Close', onclick: () => d.close() }, '×')),
    h('div', { class: 'body' },
      h('div', { class: 'big' }, r.record.amount_paise == null ? '—' : inr(r.record.amount_paise)),
      h('div', { class: 'muted' }, fmt(r.record.purchase_at, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }), '  ',
        h('span', { class: `badge ${ok ? 'good' : 'warn'}` }, ok ? '✓ Checked' : '⚠ Needs review')),
      r.record.problems.length ? h('div', { class: 'banner warn' }, r.record.problems.join('; ')) : null,
      proofSection(r),
      h('h4', {}, 'Documents'), h('div', { class: 'docs' }, docs),
      h('h4', {}, 'Details'),
      h('dl', { class: 'details' }, Object.entries(r.record).filter(([k, v]) => !HIDDEN.has(k) && v != null && v !== '' && !(Array.isArray(v) && !v.length) &&
          !(k === 'payment_label' && String(v).toLowerCase() === r.record.payment_method))
        .map(([k, v]) => [h('dt', {}, k.replace(/_/g, ' ').replace(/ paise$/, '')), h('dd', {}, fieldValue(k, v))]))),
    h('div', { class: 'foot' },
      h('button', { class: 'btn', onclick: async () => { try { download(`original-email_${folderOf(r)}.eml`, await rawOf(r), 'message/rfc822'); } catch (e) { alert(e.message); } } }, 'Original email'),
      h('button', { class: 'btn primary', onclick: () => downloadZip([r]) }, 'Download all (ZIP)')));
  if (!d.open) d.showModal();
}

function proofSection(r) {
  const m = matches.byReceipt.get(r.id), s = shotOf(m);
  if (!s) return null;
  const f = s.data.fields;
  return [h('h4', {}, 'Payment proof'),
    proofCard(s, r, m, { onOpen: () => { $('detail').close(); openShot(s); }, after: () => openDetail(r) },
      thumbFor(s),
      h('b', {}, `${f.amount != null ? inr(Math.round(f.amount * 100)) : '—'} to ${f.payee ?? 'unknown'}`),
      h('span', { class: 'muted' }, ` · ${f.paid_at ? fmt(f.paid_at, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : ''}`))];
}

const levelBadge = m => h('span', { class: `badge ${attached(m) ? 'good' : 'warn'}` },
  m.level === 'confirmed' ? '✓ Confirmed by you' : m.level === 'matched' ? `Matched · ${pct(m)}` : `Likely · ${pct(m)} · check`);

// A screenshot ↔ receipt match, with your say on it: confirm a likely one, reject a wrong one, undo either.
// Decisions are saved in the screenshot's Gmail note and override the model (and later teach it).
function proofCard(s, r, m, { onOpen, after }, thumb, ...title) {
  const act = (label, verdict, cls = 'btn small') =>
    h('button', { class: cls, onclick: async e => { e.stopPropagation(); e.target.disabled = true; if (await decide(s, r, verdict)) after?.(); else e.target.disabled = false; } }, label);
  return h('div', { class: `proof-card ${m.level}` },
    h('button', { class: 'proof-open', onclick: onOpen }, thumb,
      h('span', {}, ...title, h('br'), levelBadge(m), h('span', { class: 'muted reasons' }, m.reasons.join(' · ')))),
    h('div', { class: 'proof-actions' },
      m.level === 'confirmed' ? act('Undo', null, 'btn ghost small')
        : [m.level === 'likely' ? act('✓ Yes, this is it', 'confirmed', 'btn primary small') : null, act('✗ Not this', 'rejected', 'btn ghost small')]));
}

// Your say on a screenshot, saved by re-filing its note:
//   'confirmed' (with r): link to r   'rejected' (with r): never pair with r again, unlink if linked to it
//   'none': no receipt for this payment   null: undo (back to unsettled; the model looks again)
async function decide(s, r, verdict) {
  try {
    if (!canDelete()) await signIn(`${SCOPE} ${SCOPE_MODIFY}`); // re-filing replaces the note: first time, inside the tap
    if (!canDelete()) throw new Error('Saving your choice needs the delete permission (Tip replaces the screenshot\'s note). Nothing was changed.');
    await shotUrl(s);
    let decisions = (s.data.decisions ?? []).filter(d => !r || d.receipt !== r.id);
    let link = s.data.link ?? null;
    if (verdict === 'confirmed') link = linkTo(r, null, 'you');
    if (verdict === 'rejected') {
      decisions = [...decisions, { receipt: r.id, merchant: r.template.merchant, verdict, at: Date.now() }];
      if (link?.receipt === r.id || matches.byShot.get(s.key)?.receiptId === r.id) link = null;
    }
    if (verdict === 'none') link = { status: 'none', by: 'you', at: Date.now() };
    if (verdict === null) link = null;
    await refileShot(s, { ...s.data, decisions, link: link ?? undefined });
    s.dirty = false;
    setStatus({ confirmed: 'Linked: saved with the screenshot.', rejected: 'Got it: Tip won\'t pair those again.', none: 'Marked as a payment without a receipt.' }[verdict] ?? 'Undone.');
    render();
    return true;
  } catch (e) { setStatus(e.message); alert(e.message); return false; }
}

// A screenshot thumbnail that downloads the image only when shown.
function thumbFor(s) {
  if (s.url) return h('img', { src: s.url, alt: '' });
  const ph = h('span', { class: 'ph' }, s.bad ? '✕' : '…');
  if (!s.bad) shotUrl(s).then(u => u && ph.replaceWith(h('img', { src: u, alt: '' }))).catch(() => {});
  return ph;
}

// Replace a Tip screenshot note with one carrying new data (same image and date): Gmail notes can't be edited.
async function refileShot(s, data) {
  const { id } = await fileShot({ bytes: s.att.data, mime: s.att.mimeType, data, date: new Date(s.at) });
  await gmail(`messages/${s.id}/trash?fields=id`, { method: 'POST' });
  state.shotCache.delete(s.id);
  Object.assign(s, { id, key: `${id}:0`, data });
  state.shotCache.set(id, [s]);
}

// ---------- payment screenshots (stored in your Gmail as notes to yourself) ----------
async function loadShots(range, after, before) {
  const ids = await listIds(`${SHOT_QUERY} after:${after} before:${before}`);
  await pool(ids.filter(id => !state.shotCache.has(id)), PARALLEL, async id => {
    const m = await gmail(`messages/${id}?format=full&fields=id,labelIds,internalDate,payload`);
    const email = fromGmail(m);
    const imgs = isOwnShot(email, m.labelIds ?? []) ? shotImages(email) : [];
    const own = email.header(SHOT_HEADER) === SHOT_MARK; // filed by Tip (one image), vs sent by you
    const data = own ? parseShotData(email.text) : null;
    // Re-run today's parser on the stored OCR text: instant, and older notes get parser fixes without re-reading.
    if (data?.ocr) try { data.fields = parseShot(data.ocr); } catch (e) { console.warn('Could not re-parse screenshot', e); }
    state.shotCache.set(id, imgs.map((att, i) => ({ key: `${id}:${i}`, id, at: +m.internalDate, att, url: null, bad: false, own, data })));
  });
  for (const s of state.shots) if (s.url && !ids.includes(s.id)) URL.revokeObjectURL(s.url); // deleted in Gmail
  // If a re-file was interrupted (new note saved, old one not yet trashed), show the copy with details.
  const best = new Map();
  for (const s of ids.flatMap(id => state.shotCache.get(id) ?? [])) {
    const k = s.own ? `${s.at}|${s.att.size}` : s.key;
    if (!best.has(k) || (s.data && !best.get(k).data)) best.set(k, s);
  }
  state.shots = [...best.values()].filter(s => s.at >= range.since && s.at < range.until).sort((a, b) => b.at - a.at);
}

// Download image bytes (once), check they really are an image, and make a preview URL.
async function shotUrl(s) {
  if (s.url || s.bad) return s.url;
  const bytes = await attachmentData(s, s.att);
  const type = imageType(bytes);
  if (!type) { s.bad = true; return null; }
  s.att.mimeType = type;
  return (s.url = URL.createObjectURL(new Blob([bytes], { type })));
}

// No strip: linked screenshots live on their receipt (📎). A one-line banner appears only while screenshots are
// being read or when some couldn't be linked; "Review" opens them.
function renderShots() {
  const show = !state.demo && Boolean(state.range);
  $('shotAdd').hidden = !show;
  $('shotAll').hidden = !show || !state.shots.length;
  if (!show) { $('shotsSection').hidden = true; return; }
  $('shotAll').textContent = `📎 ${state.shots.length}`;
  updateMatches();
  renderList(); // links may have changed: refresh the 📎 badges
  $('shotAdd').textContent = canSave() ? '+ Screenshot' : 'Allow saving screenshots';
  const reading = state.shots.filter(s => shotState(s) === 'reading');
  const review = reviewShots(), dupes = state.shots.filter(s => shotState(s) === 'duplicate');
  $('shotsSection').hidden = !reading.length && !review.length && !dupes.length;
  const plural = n => (n === 1 ? '' : 's');
  $('shotCount').textContent = [
    reading.length ? `Reading ${reading.length} payment screenshot${plural(reading.length)}…` : '',
    review.length ? `${review.length} payment screenshot${plural(review.length)} not linked to a receipt` : '',
    dupes.length ? `${dupes.length} saved twice` : '',
  ].filter(Boolean).join(' · ');
  $('shotReview').hidden = !review.length && !dupes.length;
  if (reading.length) readPendingShots(); else persistLinks();
  if ($('detail').open && $('detail').dataset.view === 'review') renderReview();
}

const reviewShots = () => state.shots.filter(s => ['pending', 'unreadable'].includes(shotState(s)));

// Review: screenshots Tip couldn't link. For each: the best guess (if any), link by hand, "no receipt", delete.
function openReview() {
  $('detail').dataset.view = 'review';
  renderReview();
  if (!$('detail').open) $('detail').showModal();
}

function renderReview() {
  const d = $('detail');
  const when = ms => fmt(ms, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  const receiptLabel = r => `${r.template.merchant} · ${r.record.title} · ${inr(r.record.amount_paise ?? 0)} · ${when(r.record.purchase_at)}`;
  // Receipts not already linked, nearest in time first.
  const linkPicker = s => {
    const t = s.data?.fields?.paid_at ?? s.at;
    const free = state.receipts.filter(r => !matches.byReceipt.has(r.id) || matches.byReceipt.get(r.id).shotKey === s.key)
      .sort((a, b) => Math.abs(Date.parse(a.record.purchase_at) - t) - Math.abs(Date.parse(b.record.purchase_at) - t));
    const sel = h('select', { class: 'btn small', 'aria-label': 'Link to a receipt' },
      h('option', { value: '' }, 'Link to…'), free.map(r => h('option', { value: r.id }, receiptLabel(r))));
    sel.onchange = async () => { const r = state.receipts.find(x => x.id === sel.value); if (r) { sel.disabled = true; await decide(s, r, 'confirmed'); } };
    return free.length ? sel : null;
  };
  // kind: 'review' (needs you) | 'linked' | 'none' (no receipt) | 'reading'
  const item = (s, kind) => {
    const f = s.data?.fields, m = matches.byShot.get(s.key), l = s.data?.link;
    const r = m && state.receipts.find(x => x.id === m.receiptId);
    const act = (label, fn, cls = 'btn ghost small') => h('button', { class: cls, onclick: async e => { e.target.disabled = true; await fn(); } }, label);
    const note = {
      review: r ? `Best guess: ${receiptLabel(r)} (${pct(m)}): ${m.reasons.join(' · ')}`
        : s.readFailed || s.bad ? 'Tip could not read this screenshot. Link it yourself.'
        : 'No receipt found nearby. Tip looks again when new receipts arrive.',
      linked: r ? `Linked to ${receiptLabel(r)} (${m.level === 'confirmed' ? 'by you' : pct(m)})`
        : l?.status === 'linked' ? `Linked to ${[l.merchant, l.title].filter(Boolean).join(' · ')} (a receipt outside this period)` : 'Linked',
      none: 'Marked as no receipt',
      reading: 'Reading…',
      duplicate: `The same payment as the screenshot saved ${when(matches.dupes.get(s.key)?.at)} (same transaction ID). Delete this copy.`,
    }[kind];
    return h('div', { class: `review-item ${kind}` },
      h('button', { class: 'proof-open', onclick: () => { delete d.dataset.view; openShot(s); } }, thumbFor(s),
        h('span', {},
          h('b', {}, f?.amount != null ? `${inr(Math.round(f.amount * 100))} to ${f.payee ?? 'unknown'}` : kind === 'reading' ? 'Payment screenshot' : (s.readFailed || s.bad ? 'Could not read this screenshot' : 'Not a Google Pay screenshot')),
          h('span', { class: 'muted' }, f && !f.paid_at ? ` · saved ${when(s.at)}` : ` · ${when(f?.paid_at ?? s.at)}`),
          doubtBadge(s), h('br'),
          h('span', { class: 'muted reasons' }, note))),
      kind === 'reading' ? null : h('div', { class: 'proof-actions' },
        kind === 'review' && r ? [act('✓ Yes', () => decide(s, r, 'confirmed'), 'btn primary small'), act('✗ Not this', () => decide(s, r, 'rejected'))] : null,
        kind === 'linked' ? (r ? act('✗ Not this', () => decide(s, r, 'rejected')) : act('Unlink', () => decide(s, null, null))) : null,
        kind === 'review' || kind === 'none' ? linkPicker(s) : null,
        kind === 'none' ? act('Undo', () => decide(s, null, null)) : kind === 'review' ? act('No receipt', () => decide(s, null, 'none')) : null,
        act('Delete', () => trashShots([s]))));
  };
  const by = k => state.shots.filter(s => (k === 'review' ? reviewShots().includes(s) : shotState(s) === k))
    .sort((a, b) => (b.data?.fields?.paid_at ?? b.at) - (a.data?.fields?.paid_at ?? a.at));
  const section = (k, title) => { const list = by(k); return list.length ? [h('h4', {}, `${title} (${list.length})`), list.map(s => item(s, k))] : null; };
  d.replaceChildren(
    h('div', { class: 'head' }, h('img', { class: 'appicon', src: 'assets/logo.svg', alt: '' }),
      h('div', {}, h('div', { style: 'font-weight:650' }, 'Payment screenshots'),
        h('div', { class: 'muted', style: 'font-size:13px' }, 'Saved in your Gmail, for this period')),
      h('button', { class: 'close', 'aria-label': 'Close', onclick: () => { delete d.dataset.view; d.close(); } }, '×')),
    h('div', { class: 'body' },
      state.shots.length ? null : h('p', { class: 'muted' }, 'No payment screenshots in this period. Add one with + Screenshot, or share it from Google Pay.'),
      section('review', 'Not linked'), section('duplicate', 'Duplicates'), section('reading', 'Reading'), section('linked', 'Linked'), section('none', 'No receipt')));
}

// "Delete Tip data": move everything Tip ever filed in this Gmail account (screenshot notes, any date, and the
// learned model) to Trash. Only notes that pass isTipNote; screenshots you emailed yourself are yours and stay.
// Trash, not permanent deletion: that would need full Gmail access. Gmail empties Trash after 30 days.
async function wipeTipData() {
  try {
    if (!canDelete()) await signIn(`${SCOPE} ${SCOPE_MODIFY}`); // first time: inside the tap
    if (!canDelete()) throw new Error('Deleting needs the extra Gmail permission. Nothing was deleted.');
    setStatus('Finding everything Tip saved in your Gmail…');
    const ids = await listIds(TIP_NOTES_QUERY);
    const tipIds = [];
    await pool(ids, PARALLEL, async id => {
      const m = await gmail(`messages/${id}?format=metadata&metadataHeaders=X-Tip&metadataHeaders=Authentication-Results&fields=id,payload/headers`);
      if (isTipNote(fromGmail(m))) tipIds.push(id);
    });
    if (!tipIds.length) { setStatus('Tip has nothing saved in this Gmail account.'); alert('Tip has nothing saved in this Gmail account.'); return; }
    if (!confirm(`Move all ${tipIds.length} item${tipIds.length === 1 ? '' : 's'} Tip saved in your Gmail to Trash?\n\n` +
      'That is every payment screenshot Tip filed (any date), with what it read from them and your confirm / reject choices, ' +
      'plus the learned matching model. Screenshots you emailed yourself are not touched. Your receipts are not touched.\n\n' +
      'Gmail keeps Trash for 30 days, or you can empty it now.')) { setStatus(''); return; }
    let done = 0;
    await pool(tipIds, PARALLEL, async id => {
      await gmail(`messages/${id}/trash?fields=id`, { method: 'POST' });
      setStatus(`Moving to Trash ${++done} of ${tipIds.length}…`);
    });
    for (const s of state.shots) if (s.url) URL.revokeObjectURL(s.url);
    Object.assign(state, { shots: state.shots.filter(s => !s.own), shotCache: new Map() });
    render();
    $('status').replaceChildren(`Moved ${tipIds.length} item${tipIds.length === 1 ? '' : 's'} to Gmail Trash. `,
      h('a', { href: 'https://mail.google.com/mail/u/0/#trash', target: '_blank', rel: 'noopener' }, 'Open Trash to empty it now'));
  } catch (e) { setStatus(e.message); alert(e.message); }
}
$('wipe').onclick = wipeTipData;

// What Tip isn't sure it read right. Shown as "check" instead of guessing (e.g. using the day it was saved).
function shotDoubts(s) {
  const f = s.data?.fields;
  if (!f) return [];
  return [
    !f.paid_at && 'date not read',
    f.amount == null && 'amount not read',
    f.amount != null && f.warnings?.some(w => /disagree/.test(w)) && 'amount unsure',
  ].filter(Boolean);
}
const doubtBadge = s => { const d = shotDoubts(s); return d.length ? h('span', { class: 'badge warn', title: 'Open the screenshot to check' }, `⚠ ${d.join(' · ')} · check`) : null; };

function shotDetails(s) {
  const f = s.data?.fields;
  if (!f) return h('p', { class: 'muted', style: 'font-size:13px' }, s.data ? 'Tip could not recognise this screenshot (it reads Google Pay screens for now).' : s.readFailed ? 'Tip could not read this screenshot.' : 'Reading…');
  const rows = [
    ['Paid to', f.payee], ['Amount', f.amount != null ? inr(Math.round(f.amount * 100)) : null], ['Status', f.status],
    ['When', f.paid_at ? fmt(f.paid_at, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'Not read: check the screenshot'],
    ['UPI ID', [f.payee_hint && `…${f.payee_hint}`, f.payee_handle].filter(Boolean).join('') || null], ['Via', [f.via, f.payee_app].filter(Boolean).join(' · ') || null],
    ['UPI reference', f.upi_ref], ['From', [f.bank, f.account_last4 && `••${f.account_last4}`].filter(Boolean).join(' ') || null],
  ].filter(([, v]) => v);
  const m = matches.byShot.get(s.key);
  const r = m && state.receipts.find(x => x.id === m.receiptId);
  return h('div', {},
    r ? proofCard(s, r, m, { onOpen: () => { $('detail').close(); openDetail(r); }, after: () => openShot(s) },
      logo(r.template),
      h('b', {}, `${r.template.merchant} · ${r.record.title}`),
      h('span', { class: 'muted' }, ` · ${inr(r.record.amount_paise ?? 0)}`))
      : unlinkedNote(s),
    doubtBadge(s),
    h('dl', { class: 'details' }, rows.map(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])),
    f.warnings?.length ? h('p', { class: 'muted', style: 'font-size:12px' }, `Check: ${f.warnings.join('; ')}`) : null);
}

// A screenshot with no receipt shown: linked to one outside this period, marked "no receipt", or still open.
function unlinkedNote(s) {
  const l = s.data?.link, p = (...c) => h('p', { class: 'muted', style: 'font-size:13px' }, ...c);
  const undo = h('button', { class: 'link', onclick: async () => { if (await decide(s, null, null)) openShot(s); } }, 'Undo');
  if (l?.status === 'linked') return p(`Linked to ${[l.merchant, l.title].filter(Boolean).join(' · ')} (a receipt outside this period). `, undo);
  if (l?.status === 'none') return p(`Marked as a payment without a receipt${l.by === 'you' ? '' : ' (no receipt turned up within 3 days)'}. `, undo);
  return p('Not linked to a receipt yet. ', h('button', { class: 'link', onclick: openReview }, 'Link it'));
}

async function openShot(s) {
  const d = $('detail');
  delete d.dataset.view;
  const url = await shotUrl(s).catch(e => { alert(e.message); return null; });
  d.replaceChildren(
    h('div', { class: 'head' }, h('img', { class: 'appicon', src: 'assets/logo.svg', alt: '' }),
      h('div', {}, h('div', { style: 'font-weight:650' }, 'Payment screenshot'),
        h('div', { class: 'muted', style: 'font-size:13px' }, `Saved ${fmt(s.at, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' })}`)),
      h('button', { class: 'close', 'aria-label': 'Close', onclick: () => d.close() }, '×')),
    h('div', { class: 'body' }, url ? h('img', { class: 'shotfull', src: url, alt: 'Payment screenshot' }) : h('p', {}, 'This attachment is not an image.'),
      shotDetails(s)),
    h('div', { class: 'foot' },
      h('button', { class: 'btn ghost', onclick: () => { d.close(); trashShots([s]); } }, 'Delete'),
      h('a', { class: 'btn', href: `https://mail.google.com/mail/u/0/#all/${s.id}`, target: '_blank', rel: 'noopener' }, 'Open in Gmail'),
      url ? h('button', { class: 'btn primary', onclick: () => download(s.att.filename, s.att.data, s.att.mimeType) }, 'Download') : null));
  if (!d.open) d.showModal();
}

// Read a screenshot's details (amount, payee, time, UPI reference…). Runs in this browser; the result is
// stored in the screenshot's Gmail note, so each image is read once. Returns null if reading failed.
async function readScreenshot(bytes, mime) {
  try {
    const ocr = await readShot(bytes, mime);
    return { v: 1, reader: READER, read_at: Date.now(), fields: parseShot(ocr), ocr };
  } catch (e) {
    console.warn('Could not read screenshot', e);
    return null;
  }
}

// File one screenshot note into the user's mailbox (gmail.insert: nothing is sent). Returns its id.
async function fileShot({ email, bytes, mime, data, date }) {
  email ??= state.email ?? (state.email = (await gmail('profile?fields=emailAddress')).emailAddress);
  const raw = buildShotEmail({ email, bytes, mime, data, date });
  const { id } = await gmail('messages?internalDateSource=dateHeader&fields=id', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ raw: toBase64Url(bytesToBase64(new TextEncoder().encode(raw))) }),
  });
  return { id, filename: raw.match(/filename="([^"]+)"/)[1] };
}

// Screenshots not read yet (saved straight from the share sheet, or emailed by you): read them now, in the
// background, a couple at a time. persistLinks then re-files Tip's own notes once with the details and the
// link (new note, old one to Trash), so they're never read again; that needs the delete permission.
let readingShots = false;
async function readPendingShots() {
  if (readingShots) return;
  readingShots = true;
  try {
    const todo = state.shots.filter(s => !s.data && !s.bad && !s.readFailed);
    let done = 0;
    await pool(todo, 2, async s => {
      try {
        await shotUrl(s);
        if (s.bad) return;
        const data = await readScreenshot(s.att.data, s.att.mimeType);
        if (!data) { s.readFailed = true; return; }
        s.data = data;
        s.dirty = true; // saved together with its link by persistLinks, in one re-file
      } catch (e) { s.readFailed = true; console.warn('Could not read screenshot', e); }
      finally {
        setStatus(`Read ${++done} of ${todo.length} payment screenshot${todo.length === 1 ? '' : 's'}…`);
      }
    });
    if (todo.length) setStatus(`Read ${todo.length} payment screenshot${todo.length === 1 ? '' : 's'}.`);
  } finally { readingShots = false; }
  renderShots(); // now link them and save
}

// Save images (Uint8Array[]) to Gmail. Returns the number saved.
async function saveShots(images) {
  if (!canSave()) throw new Error('Tip doesn\'t have permission to save screenshots yet. Tap "Allow saving" first.');
  const email = state.email ?? (state.email = (await gmail('profile?fields=emailAddress')).emailAddress);
  const skipped = [];
  let saved = 0;
  for (const [i, bytes] of images.entries()) {
    const mime = imageType(bytes);
    if (!mime) { skipped.push(`#${i + 1} is not an image`); continue; }
    if (bytes.length > MAX_SHOT_BYTES) { skipped.push(`#${i + 1} is over 10 MB`); continue; }
    // Saved as is, straight away; read and linked afterwards (readPendingShots, persistLinks).
    setStatus(`Saving screenshot ${i + 1} of ${images.length} to Gmail…`);
    const at = Date.now();
    const { id, filename } = await fileShot({ email, bytes, mime, data: null, date: new Date(at) });
    const att = { filename, mimeType: mime, size: bytes.length, id: null, data: bytes };
    const shot = { key: `${id}:0`, id, at, att, url: URL.createObjectURL(new Blob([bytes], { type: mime })), bad: false, own: true, data: null };
    state.shotCache.set(id, [shot]);
    state.shots.unshift(shot);
    saved++;
    renderShots();
  }
  setStatus(`Saved ${saved} screenshot${saved === 1 ? '' : 's'} to Gmail${skipped.length ? ` · skipped: ${skipped.join(', ')}` : ''}.`);
  return saved;
}

// Delete = move the screenshot's email to Gmail Trash (recoverable for 30 days; Undo offered).
// Only ever called with shots from state.shots, which passed isOwnShot: Tip never trashes other mail.
async function trashShots(shots) {
  try {
    if (!canDelete()) await signIn(`${SCOPE} ${SCOPE_MODIFY}`); // first time: must start inside the tap
    if (!canDelete()) throw new Error('Deleting needs the extra Gmail permission. Nothing was deleted.');
    const ids = [...new Set(shots.map(s => s.id))];
    const alsoGoes = state.shots.filter(s => ids.includes(s.id) && !shots.includes(s)).length;
    const n = shots.length + alsoGoes;
    if ((shots.length > 1 || alsoGoes) && !confirm(`Move ${n} screenshot${n === 1 ? '' : 's'} to Gmail Trash?${alsoGoes ? ` ${alsoGoes} other image${alsoGoes === 1 ? ' is' : 's are'} in the same email and will go too.` : ''}`)) return;
    let done = 0;
    await pool(ids, PARALLEL, async id => {
      await gmail(`messages/${id}/trash?fields=id`, { method: 'POST' });
      for (const s of state.shotCache.get(id) ?? []) if (s.url) URL.revokeObjectURL(s.url);
      state.shotCache.delete(id);
      state.shots = state.shots.filter(s => s.id !== id);
      done++;
      renderShots();
    });
    const undo = h('button', { class: 'link', onclick: async () => {
      try {
        setStatus('Restoring…');
        await pool(ids, PARALLEL, id => gmail(`messages/${id}/untrash?fields=id`, { method: 'POST' }));
        await load();
      } catch (e) { setStatus(e.message); }
    } }, 'Undo');
    $('status').replaceChildren(`Moved ${n} screenshot${n === 1 ? '' : 's'} to Gmail Trash. `, undo);
  } catch (e) { setStatus(e.message); alert(e.message); }
}

// "Add screenshots": first time, ask Google for the save permission (needs a tap, so it's its own step).
$('shotAdd').onclick = async () => {
  if (canSave()) return $('shotInput').click();
  try { await signIn(); renderShots(); } catch (e) { setStatus(e.message); }
};
$('shotInput').onchange = async e => {
  const files = [...e.target.files];
  e.target.value = '';
  if (!files.length) return;
  try { await saveShots(await Promise.all(files.map(async f => new Uint8Array(await f.arrayBuffer())))); }
  catch (err) { setStatus(err.message); alert(err.message); }
};
$('shotReview').onclick = openReview;
$('shotAll').onclick = openReview;

// ---------- wiring ----------
$('welcomeTiles').replaceChildren(...TEMPLATES.map(t => logo(t, 'lg')));
$('connect').onclick = connect;
$('demo').onclick = () => demo().catch(e => alert(`Could not load samples: ${e.message}`));
// Samples are private (made from real emails), so the demo only exists where they are present.
fetch(`templates/${TEMPLATES[0].id.replace('.', '-')}/expected.json`, { method: 'HEAD' })
  .then(r => { $('demo').hidden = !r.ok; }).catch(() => { $('demo').hidden = true; });
$('reload').onclick = load;
$('signout').onclick = () => {
  if (!state.demo) { // "Exit demo" keeps the Gmail sign-in; "Sign out" forgets it
    if (state.token) window.google?.accounts?.oauth2?.revoke(state.token, () => {});
    setToken(null);
    localStorage.removeItem(HINT_KEY);
    state.cache = new Map();
    for (const s of state.shots) if (s.url) URL.revokeObjectURL(s.url);
    Object.assign(state, { shots: [], shotCache: new Map(), email: null });
  }
  Object.assign(state, { demo: false, receipts: [], selected: new Set() });
  $('app').hidden = true; $('account').hidden = true; $('welcome').hidden = false; $('selbar').hidden = true;
  setStatus('');
  greet();
};

// Hand-off from the phone's share sheet: the iPhone Shortcut opens …/tip/#shot=<base64>[,<base64>…].
// The hash never reaches a server. Read it, wipe it from the address bar and history at once, then
// show a preview: nothing is saved until the user taps "Save to Gmail" (a link alone can't save anything).
function takeHandOff() {
  if (!location.hash.startsWith('#shot=')) return null;
  const payload = location.hash.slice(6);
  history.replaceState(null, '', location.pathname + location.search);
  return payload.split(',').slice(0, 10).map(part => {
    try { return base64UrlToBytes(decodeURIComponent(part)); } catch { return new Uint8Array(); }
  });
}

// For error messages: what arrived, so a cut-off or wrong-format share can be told apart.
function describeBytes(b) {
  const kb = `${Math.max(1, Math.round(b.length / 1024))} KB`;
  if (!b.length) return 'empty';
  if (b.length > MAX_SHOT_BYTES) return `${kb}, over the 10 MB limit`;
  const head = String.fromCharCode(...b.slice(0, 12)).replace(/[^\x20-\x7e]/g, '.');
  return `${kb}, starting "${head}"`;
}

function showSaved(images) {
  const d = $('detail');
  const urls = images.map(b => URL.createObjectURL(new Blob([b], { type: imageType(b) })));
  const done = () => { d.close(); urls.forEach(u => URL.revokeObjectURL(u)); if ($('app').hidden) { showApp(); load(); } };
  d.replaceChildren(
    h('div', { class: 'head' }, h('img', { class: 'appicon', src: 'assets/logo.svg', alt: '' }),
      h('div', { style: 'font-weight:650' }, '✓ Saved to Gmail'),
      h('button', { class: 'close', 'aria-label': 'Close', onclick: done }, '×')),
    h('div', { class: 'body' }, ...urls.map(u => h('img', { class: 'shotfull', src: u, alt: 'Saved screenshot', style: 'margin-bottom:10px' })),
      h('p', { class: 'muted', style: 'font-size:13px' }, 'You can go back to Google Pay. Tip reads it and links it to its receipt (📎) next time you open it.')),
    h('div', { class: 'foot' }, h('button', { class: 'btn primary', onclick: done }, 'Done')));
  if (!d.open) d.showModal();
}

// Clipboard hand-off: the iPhone Shortcut copies the shared image and opens …/tip/#paste.
// Reading the clipboard needs a tap (and iOS shows its own "Paste" bubble), so Tip can never read it unasked.
function showPaste() {
  const d = $('detail');
  const msg = h('p', { class: 'muted', style: 'font-size:13px' }, readyToSave() ? 'Tap Paste & save, then Paste when your iPhone asks. It goes straight to your Gmail.' : 'Tap Paste, then Paste when your iPhone asks. You\'ll see a preview and sign in to save.');
  const pick = h('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true });
  pick.onchange = async () => showHandOff(await Promise.all([...pick.files].map(async f => new Uint8Array(await f.arrayBuffer()))));
  const paste = h('button', { class: 'btn primary' }, readyToSave() ? 'Paste & save' : 'Paste');
  paste.onclick = async () => {
    try {
      if (!navigator.clipboard?.read) throw new Error('This browser can\'t paste images. Use Choose image instead.');
      const images = [];
      for (const item of await navigator.clipboard.read()) {
        const type = item.types.find(t => t.startsWith('image/'));
        if (type) images.push(new Uint8Array(await (await item.getType(type)).arrayBuffer()));
      }
      if (!images.length) throw new Error('There is no image on the clipboard. Share the screenshot to Tip again, or use Choose image.');
      const good = images.filter(b => imageType(b) && b.length <= MAX_SHOT_BYTES);
      // Signed in already: save straight away (one tap). Otherwise the preview's Save button signs in,
      // since a tap can open either the Paste bubble or Google sign-in, not both.
      if (!readyToSave() || good.length !== images.length) return showHandOff(images);
      paste.disabled = true;
      msg.textContent = 'Saving to Gmail…';
      await saveShots(good);
      showSaved(good);
    } catch (e) {
      msg.textContent = e.name === 'NotAllowedError' ? 'Paste was cancelled or blocked. Tap the button again, or use Choose image.' : e.message;
    }
  };
  d.replaceChildren(
    h('div', { class: 'head' }, h('img', { class: 'appicon', src: 'assets/logo.svg', alt: '' }),
      h('div', { style: 'font-weight:650' }, 'Add payment screenshot'),
      h('button', { class: 'close', 'aria-label': 'Close', onclick: () => d.close() }, '×')),
    h('div', { class: 'body' }, msg, pick),
    h('div', { class: 'foot' }, h('button', { class: 'btn ghost', onclick: () => pick.click() }, 'Choose image'), paste));
  if (!d.open) d.showModal();
}

function showHandOff(images) {
  const d = $('detail');
  const good = images.filter(b => imageType(b) && b.length <= MAX_SHOT_BYTES);
  const urls = good.map(b => URL.createObjectURL(new Blob([b], { type: imageType(b) })));
  const n = good.length, bad = images.length - n;
  const msg = h('p', { class: 'muted', style: 'font-size:13px' },
    n ? `It will be filed in your Gmail as a note to yourself (not in your inbox; nothing is sent). Only save screenshots you took.${bad ? ` ${bad} item${bad === 1 ? ' was' : 's were'} skipped: not an image, or over 10 MB.` : ''}`
      : `That share did not contain a readable image (PNG, JPEG, WebP, HEIC or GIF, up to 10 MB). Received: ${images.map(describeBytes).join('; ') || 'nothing'}.`);
  const save = h('button', { class: 'btn primary' }, n > 1 ? `Save ${n} to Gmail` : 'Save to Gmail');
  const done = () => { d.close(); urls.forEach(u => URL.revokeObjectURL(u)); };
  save.onclick = async () => {
    save.disabled = true;
    try {
      // Sign-in must start inside this tap (popup rules), so check before any other await.
      if (!readyToSave()) await signIn();
      save.textContent = 'Saving…';
      await saveShots(good);
      save.replaceWith(h('button', { class: 'btn primary', onclick: () => { done(); if ($('app').hidden) { showApp(); load(); } } }, '✓ Saved · Open Tip'));
      msg.textContent = 'Saved to your Gmail. You can close this tab and go back to Google Pay.';
    } catch (e) {
      save.disabled = false;
      msg.textContent = e.message;
    }
  };
  d.replaceChildren(
    h('div', { class: 'head' }, h('img', { class: 'appicon', src: 'assets/logo.svg', alt: '' }),
      h('div', { style: 'font-weight:650' }, n > 1 ? `Save ${n} payment screenshots` : 'Save payment screenshot'),
      h('button', { class: 'close', 'aria-label': 'Close', onclick: done }, '×')),
    h('div', { class: 'body' }, ...urls.map(u => h('img', { class: 'shotfull', src: u, alt: 'Shared screenshot', style: 'margin-bottom:10px' })), msg),
    h('div', { class: 'foot' }, h('button', { class: 'btn ghost', onclick: done }, 'Cancel'), n ? save : null));
  if (!d.open) d.showModal();
}

// Start: resume this tab's session if still valid, else offer one-tap "Continue as …".
function greet() {
  const hint = savedHint();
  $('connect').textContent = hint ? `Continue as ${hint}` : 'Connect Gmail';
}
const resumed = savedToken();
if (resumed) {
  Object.assign(state, { token: resumed.token, tokenExp: resumed.exp, scopes: resumed.scopes ?? '' });
  showApp();
  load();
} else greet();
function route() {
  if (location.hash === '#paste') {
    history.replaceState(null, '', location.pathname + location.search);
    return showPaste();
  }
  const imgs = takeHandOff(); // older Shortcuts: image inside the link
  if (imgs) showHandOff(imgs);
}
route();
window.addEventListener('hashchange', route);
// On a computer: paste an image anywhere in Tip (⌘V / Ctrl+V) to save it as a payment screenshot.
document.addEventListener('paste', async e => {
  if (e.target.closest?.('input, textarea')) return;
  const files = [...(e.clipboardData?.files ?? [])].filter(f => f.type.startsWith('image/'));
  if (!files.length) return;
  e.preventDefault();
  showHandOff(await Promise.all(files.map(async f => new Uint8Array(await f.arrayBuffer()))));
});
$('search').oninput = e => { state.q = e.target.value.trim().toLowerCase(); renderList(); };
$('selectAll').onchange = e => { for (const r of visible()) e.target.checked ? state.selected.add(r.id) : state.selected.delete(r.id); renderList(); renderSelection(); };
$('selClear').onclick = () => { state.selected.clear(); renderList(); renderSelection(); };
$('selZip').onclick = () => downloadZip(state.receipts.filter(r => state.selected.has(r.id)));
$('selPrint').onclick = () => openHtml(receiptHtml(state.receipts.filter(r => state.selected.has(r.id) && isEmailReceipt(r)).map(r => r.email.html)));
$('detail').addEventListener('click', e => { if (e.target === $('detail')) $('detail').close(); });
dark.addEventListener('change', () => state.receipts.length && renderSummary());
