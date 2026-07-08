// core/verdict.test.mjs — вердикт: честная рамка над списком проблем.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildVerdict, verdictBanner, isGoodSite, scoreLevel } from './verdict.mjs';

// Аккуратные внутренности (лёгкий JS + стабильная вёрстка), но медленный LCP/FCP.
const cleanInsideSlowPaint = {
  lcp: { score: 0.47 }, fcp: { score: 0.59 },
  tbt: { score: 1 }, cls: { score: 1 },
};

test('scoreLevel: шкала по скору', () => {
  assert.equal(scoreLevel(95), 'fast');
  assert.equal(scoreLevel(85), 'solid');
  assert.equal(scoreLevel(60), 'moderate');
  assert.equal(scoreLevel(30), 'slow');
  assert.equal(scoreLevel(null), 'unknown');
});

test('60/100 с хорошим TBT/CLS — это moderate, НЕ «уже хороший сайт»', () => {
  const v = buildVerdict({ performanceScore: 60, coreWebVitals: cleanInsideSlowPaint, field: null });
  assert.equal(v.level, 'moderate');
  assert.equal(v.wellBuilt, true, 'внутренности аккуратны — это факт');
  assert.equal(isGoodSite(v), false, 'но 60 — не «уже хороший», проблемы не глушим');
  assert.ok(v.strengths.some((s) => s.includes('JS')));
  assert.ok(v.weaknesses.some((w) => w.includes('LCP')), 'слабый LCP назван');
  assert.ok(v.weaknesses.some((w) => w.includes('FCP')));
});

test('80+ с аккуратными внутренностями — solid, «уже хороший»', () => {
  const v = buildVerdict({ performanceScore: 85, coreWebVitals: cleanInsideSlowPaint });
  assert.equal(v.level, 'solid');
  assert.equal(isGoodSite(v), true);
});

test('verdictBanner(moderate): НЕ «крепко/не срочно», а слабые метрики прямо', () => {
  const lines = verdictBanner({
    verdict: buildVerdict({ performanceScore: 60, coreWebVitals: cleanInsideSlowPaint, field: null }),
    field: null,
  });
  const text = lines.join('\n');
  assert.match(text, /медленный мобильный/i);          // условия теста
  assert.match(text, /нет.*Chrome UX|лабораторная/i);  // отсутствие поля
  assert.match(text, /средняя скорость/i);
  assert.doesNotMatch(text, /крепко/i, 'на 60 не называем «крепко»');
  assert.doesNotMatch(text, /не срочн/i, 'на 60 не говорим «не срочно»');
  assert.match(text, /LCP/, 'слабая метрика названа');
});

test('verdictBanner(solid): «крепко», микрооптимизации', () => {
  const lines = verdictBanner({
    verdict: buildVerdict({ performanceScore: 85, coreWebVitals: cleanInsideSlowPaint, field: null }),
    field: null,
  });
  const text = lines.join('\n');
  assert.match(text, /крепко/i);
  assert.match(text, /микрооптимизац/i);
});
