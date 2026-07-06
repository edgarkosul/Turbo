// core/factsheet.test.mjs — фактшиты валидны и компактны на всём корпусе.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { buildFactsheet, validateFactsheet } from './factsheet.mjs';

const FIX = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures');
const files = readdirSync(FIX).filter((f) => f.endsWith('.json'));

test('фактшит валиден по схеме на всём корпусе', () => {
  for (const f of files) {
    const fs = buildFactsheet(JSON.parse(readFileSync(join(FIX, f), 'utf8')));
    const { ok, errors } = validateFactsheet(fs);
    assert.ok(ok, `${f}: ${errors.join('; ')}`);
  }
});

test('фактшит компактный (единицы КБ)', () => {
  for (const f of files) {
    const fs = buildFactsheet(JSON.parse(readFileSync(join(FIX, f), 'utf8')));
    const kb = Buffer.byteLength(JSON.stringify(fs)) / 1024;
    assert.ok(kb < 20, `${f}: фактшит ${kb.toFixed(1)} КБ — слишком большой`);
  }
});

test('быстрый сайт: валиден и без проблем; тяжёлый: проблемы есть', () => {
  const ex = buildFactsheet(JSON.parse(readFileSync(join(FIX, 'example.com.json'), 'utf8')));
  assert.equal(ex.problems.length, 0);
  assert.equal(validateFactsheet(ex).ok, true);

  const woo = buildFactsheet(JSON.parse(readFileSync(join(FIX, 'woocommerce.com.json'), 'utf8')));
  assert.ok(woo.problems.length > 0);
  assert.ok(woo.problems.length <= 12);
  assert.equal(woo.detectedStack.includes('WooCommerce'), true);
});
