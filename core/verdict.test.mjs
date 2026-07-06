// core/verdict.test.mjs — вердикт: честная рамка над списком проблем.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildVerdict, verdictBanner } from './verdict.mjs';

const wellBuiltCwv = {
  lcp: { score: 0.47 }, fcp: { score: 0.59 },
  tbt: { score: 1 }, cls: { score: 1 },
};

test('buildVerdict: крепко собран (лёгкий JS + стабильная вёрстка), средний скор', () => {
  const v = buildVerdict({ performanceScore: 79, coreWebVitals: wellBuiltCwv, field: null });
  assert.equal(v.level, 'moderate');
  assert.equal(v.wellBuilt, true);
  assert.equal(v.hasField, false);
  assert.ok(v.strengths.some((s) => s.includes('JS')));
  assert.ok(v.strengths.some((s) => s.includes('вёрстка')));
});

test('buildVerdict: пороги скора → fast / slow / unknown', () => {
  assert.equal(buildVerdict({ performanceScore: 95, coreWebVitals: {} }).level, 'fast');
  assert.equal(buildVerdict({ performanceScore: 30, coreWebVitals: {} }).level, 'slow');
  assert.equal(buildVerdict({ performanceScore: null, coreWebVitals: {} }).level, 'unknown');
});

test('verdictBanner: без полевых данных честно помечает оценку лабораторной', () => {
  const lines = verdictBanner({
    verdict: buildVerdict({ performanceScore: 79, coreWebVitals: wellBuiltCwv, field: null }),
    field: null,
  });
  const text = lines.join('\n');
  assert.match(text, /медленный мобильный/i);       // условия теста названы
  assert.match(text, /нет.*Chrome UX|лабораторная/i); // отсутствие поля названо
  assert.match(text, /крепко/i);                      // похвала за well-built
});
