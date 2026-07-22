// core/prioritize.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { extractFailedAudits } from './normalize.mjs';
import { prioritize, scoreSavings, impactLevelOf } from './prioritize.mjs';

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

test('impactLevel: относительная доля от сильнейшей проблемы сайта', () => {
  const r = ranked('woocommerce.com.json');
  assert.equal(r[0].impactLevel, 'high', 'сильнейшая проблема — всегда high');
  assert.ok(r.every((g) => ['high', 'medium', 'low'].includes(g.impactLevel)));
  assert.equal(impactLevelOf(0, 0), 'low', 'без измеримой экономии уровень не выдумываем');
  assert.equal(impactLevelOf(10, 100), 'low');
  assert.equal(impactLevelOf(30, 100), 'medium');
});

test('карточка несёт человеческий заголовок и тему группы', () => {
  const r = ranked('woocommerce.com.json');
  assert.ok(r.every((g) => typeof g.owner === 'string' && g.owner.length > 0), 'у группы есть owner-заголовок');
  assert.ok(r.every((g) => typeof g.theme === 'string'), 'у группы есть тема');
});
