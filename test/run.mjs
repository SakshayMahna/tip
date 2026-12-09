// Runs every template against its samples and compares with expected.json.
// Usage: node test/run.mjs
// Expected fields the template doesn't produce yet are reported as "pending", not failures.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parseEml } from '../lib/mime.js';
import { recognise } from '../templates/index.js';

await import('./screens.mjs'); // payment-screenshot parser (made-up fixtures, always runs)
await import('./match.mjs'); // screenshot ↔ receipt matching (made-up data, always runs)

const root = new URL('../templates/', import.meta.url).pathname;
let failures = 0, tested = 0;

for (const dir of readdirSync(root, { withFileTypes: true }).filter(d => d.isDirectory())) {
  const expectedPath = join(root, dir.name, 'expected.json');
  if (!existsSync(expectedPath)) continue; // samples are private: only on the maintainer's machine
  tested++;
  const expected = JSON.parse(readFileSync(expectedPath, 'utf8'));
  console.log(`\n${dir.name}`);

  for (const [file, exp] of Object.entries(expected)) {
    if (file.startsWith('_')) continue;
    const email = parseEml(readFileSync(join(root, dir.name, 'samples', file)));
    const got = recognise(email);
    const errors = [], pending = [];

    if (exp.template == null) {
      if (got) errors.push(`should be ignored, but matched ${got.template.id}`);
    } else if (!got) {
      errors.push(`not recognised (expected ${exp.template})`);
    } else {
      for (const [k, v] of Object.entries(exp)) {
        if (!(k in got.record)) pending.push(k);
        else if (!isDeepStrictEqual(got.record[k], v)) errors.push(`${k}: expected ${JSON.stringify(v)}, got ${JSON.stringify(got.record[k])}`);
      }
      if (got.record.problems.length) errors.push(`problems: ${got.record.problems.join('; ')}`);
    }

    failures += errors.length ? 1 : 0;
    console.log(`  ${errors.length ? '✗' : '✓'} ${file}${pending.length ? `  (pending: ${pending.join(', ')})` : ''}`);
    for (const e of errors) console.log(`      ${e}`);
  }
}

if (!tested) console.log('No samples on this machine: they are private (made from real emails) and not in the repository.');
else console.log(failures ? `\n${failures} sample(s) failed` : '\nall samples pass');
process.exit(failures ? 1 : 0);
