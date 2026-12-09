// Dev tool script for tools/ocr-test.html (kept separate: Tip's security policy forbids inline scripts).
import { readShot } from '../lib/ocr.js';
import { imageType } from '../lib/shots.js';
const parse = await import('../lib/screens.js').then(m => m.parseShot).catch(() => null);
const files = new URLSearchParams(location.search).get('files')?.split(',') ?? [];
const results = [];
for (const f of files) {
  const t0 = performance.now();
  try {
    const bytes = new Uint8Array(await (await fetch(`../${f}`)).arrayBuffer());
    const { text, hero } = await readShot(bytes, imageType(bytes));
    results.push({ file: f.split('/').pop(), ms: Math.round(performance.now() - t0), hero, text, fields: parse ? parse({ text, hero }) : null });
  } catch (e) { results.push({ file: f, error: String(e?.stack ?? e) }); }
}
document.getElementById('out').textContent = 'RESULT' + JSON.stringify(results) + 'END';
