// Text recognition for payment screenshots, entirely in the browser.
// Engine: Tesseract.js 7 (Apache-2.0), self-hosted in vendor/tesseract (see vendor/tesseract/README.md).
// Nothing is fetched from anywhere else. The engine is loaded only the first time a screenshot is read.

const BASE = new URL('../vendor/tesseract/', import.meta.url).href;
let workerPromise = null;

function getWorker() {
  workerPromise ??= (async () => {
    const { default: Tesseract } = await import('../vendor/tesseract/tesseract.esm.min.js');
    return Tesseract.createWorker('eng', 1 /* LSTM only */, {
      workerPath: `${BASE}worker.min.js`,
      corePath: `${BASE}core`,
      langPath: `${BASE}lang`,
      workerBlobURL: false, // a same-origin worker file, so the page needs no blob: scripts
      cacheMethod: 'none', // the browser's normal cache keeps the model; nothing written to IndexedDB
      gzip: true,
    });
  })().catch(e => { workerPromise = null; throw e; });
  return workerPromise;
}

// Prepare a screenshot for recognition: scale to ~1000px wide, greyscale, and make the text dark on
// light (Google Pay's dark mode is light-on-dark, which Tesseract reads poorly).
async function prepare(bytes, mime) {
  const bmp = await createImageBitmap(new Blob([bytes], { type: mime }));
  const scale = Math.min(1, 1000 / bmp.width);
  const w = Math.round(bmp.width * scale), h = Math.round(bmp.height * scale);
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(bmp, 0, 0, w, h);
  bmp.close?.();
  const img = ctx.getImageData(0, 0, w, h), d = img.data;
  let sum = 0;
  for (let i = 0; i < d.length; i += 4) sum += d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114;
  const invert = sum / (d.length / 4) < 128;
  for (let i = 0; i < d.length; i += 4) {
    let y = d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114;
    if (invert) y = 255 - y;
    d[i] = d[i + 1] = d[i + 2] = y;
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

function crop(src, y0, y1, scale) {
  const c = document.createElement('canvas');
  c.width = Math.round(src.width * scale);
  c.height = Math.max(1, Math.round((y1 - y0) * scale));
  c.getContext('2d').drawImage(src, 0, y0, src.width, y1 - y0, 0, 0, c.width, c.height);
  return c;
}

// One screenshot at a time: the amount pass switches the engine to single-line mode and back.
let queue = Promise.resolve();
const serial = fn => { const run = queue.then(fn, fn); queue = run.catch(() => {}); return run; };

// Read a screenshot. Returns { text, hero }:
//  text: all recognised text, line by line
//  hero: the big amount, read again on its own (see heroAmount), or null
export function readShot(bytes, mime) {
  return serial(async () => {
    const [worker, canvas] = await Promise.all([getWorker(), prepare(bytes, mime)]);
    const { data } = await worker.recognize(canvas, {}, { text: true, blocks: true });
    const lines = (data.blocks ?? []).flatMap(b => b.paragraphs.flatMap(p => p.lines));
    // The amount sits between the payee line ("To …") and the status / button line below it.
    const iTo = lines.findIndex(l => /^To\b/.test(l.text.trim()));
    const status = lines.find((l, i) => i > iTo && /^(Completed|Pay again|Pay via|Failed|Pending|Processing|Declined)\b/i.test(l.text.trim()));
    if (iTo < 0 || !status) return { text: data.text, hero: null };
    const y0 = lines[iTo].bbox.y1, y1 = status.bbox.y0;
    if (y1 - y0 < 20) return { text: data.text, hero: null };
    // Tesseract skips very large glyphs (Google Pay's amount is 100-200px tall): read the band again at
    // 35% scale in sparse-text mode, which ignores shapes like the "Pay again" button.
    await worker.setParameters({ tessedit_pageseg_mode: '11' });
    try {
      const row = (await worker.recognize(crop(canvas, y0, y1, 0.35), {}, { text: true, blocks: true })).data;
      return { text: data.text, hero: heroAmount(row) };
    } finally {
      await worker.setParameters({ tessedit_pageseg_mode: '3' });
    }
  });
}

// The big amount, with the ₹ sign removed. Tesseract often reads ₹ as "3", "2", "%" or "¥"; in
// Google Pay's big amount the ₹ is drawn noticeably shorter than the digits, so a leading character
// that is much shorter than the rest is the currency sign, whatever it was read as.
function heroAmount(top) {
  const words = (top.blocks ?? []).flatMap(b => b.paragraphs.flatMap(p => p.lines.flatMap(l => l.words)));
  const word = words.filter(w => /\d/.test(w.text)).sort((a, b) => (b.bbox.y1 - b.bbox.y0) - (a.bbox.y1 - a.bbox.y0))[0];
  if (!word) return { value: null, raw: top.text };
  const syms = word.symbols.map(s => ({ ch: s.text, h: s.bbox.y1 - s.bbox.y0 }));
  const digitHeights = syms.slice(1).filter(s => /\d/.test(s.ch)).map(s => s.h).sort((a, b) => a - b);
  const median = digitHeights[Math.floor(digitHeights.length / 2)] ?? 0;
  const first = syms[0];
  const dropFirst = first && (!/\d/.test(first.ch) || (median && first.h < 0.85 * median));
  const value = syms.slice(dropFirst ? 1 : 0).map(s => s.ch).join('').replace(/[^\d.,]/g, '');
  return { value, raw: word.text, heights: syms.map(s => s.h) };
}
