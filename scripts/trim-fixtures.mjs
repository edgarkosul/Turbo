// scripts/trim-fixtures.mjs
//
// Разовое ужимание уже собранных фикстур на месте (см. slim-psi.mjs).
// Идемпотентно: повторный запуск ничего не портит.
//   node scripts/trim-fixtures.mjs

import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { slimPsi } from './slim-psi.mjs';

const FIX = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures');
const files = readdirSync(FIX).filter((f) => f.endsWith('.json'));

let before = 0, after = 0;
for (const f of files) {
  const p = join(FIX, f);
  const raw = readFileSync(p);
  const slim = JSON.stringify(slimPsi(JSON.parse(raw)), null, 2);
  writeFileSync(p, slim);
  const b = raw.length, a = Buffer.byteLength(slim);
  before += b; after += a;
  console.log(`${f.padEnd(28)} ${(b / 1024).toFixed(0).padStart(5)} → ${(a / 1024).toFixed(0).padStart(5)} КБ`);
}
console.log(`\nИтого: ${(before / 1024 / 1024).toFixed(1)} → ${(after / 1024 / 1024).toFixed(1)} МБ ` +
  `(−${Math.round(100 * (1 - after / before))}%)`);
