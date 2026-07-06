// core/prioritize.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { extractFailedAudits } from './normalize.mjs';
import { prioritize, scoreSavings } from './prioritize.mjs';

const FIX = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures');
const ranked = (f) => prioritize(extractFailedAudits(JSON.parse(readFileSync(join(FIX, f), 'utf8'))).problems);

test('LCP весит больше FCP при равной экономии', () => {
  assert.ok(scoreSavings({ LCP: 100 }) > scoreSavings({ FCP: 100 }));
});

test('группы отсортированы по impact по убыванию', () => {
  const r = ranked('woocommerce.com.json');
  for (let i = 1; i < r.length; i++) assert.ok(r[i - 1].impact >= r[i].impact, 'нарушен порядок');
});

test('на тяжёлом сайте наверху высоко-влияющая группа', () => {
  const top = ranked('woocommerce.com.json')[0];
  assert.ok(['render-blocking', 'unused-code', 'main-thread', 'images', 'lcp'].includes(top.groupId),
    `неожиданный топ: ${top.groupId}`);
  assert.ok(top.impact > 0);
});

test('LCP-связанность и быстрые победы согласованы', () => {
  for (const g of ranked('woocommerce.com.json')) {
    if (g.affectedMetrics.includes('LCP')) assert.ok(g.isLcpRelated);
    if (g.isQuickWin) assert.equal(g.effort, 'low');
  }
});

test('быстрый сайт → нет проблем', () => {
  assert.equal(ranked('example.com.json').length, 0);
});
