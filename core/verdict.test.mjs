// core/verdict.test.mjs — вердикт: честная рамка над списком проблем.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildVerdict, verdictBanner, isGoodSite, scoreLevel, buildHeadline, ruDisplay } from './verdict.mjs';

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

test('unreliable: идеальный скор при недостоверном измерении не хвалим', () => {
  // Битый HTTPS-серт: PSI видит заглушку → perf 100, но unrenderable=true.
  const v = buildVerdict({ performanceScore: 100, coreWebVitals: {}, unreliable: true });
  assert.equal(v.unreliable, true);
  assert.equal(isGoodSite(v), false, 'нечего хвалить — измерение недостоверно');
  const lines = verdictBanner({ verdict: v, field: null });
  assert.ok(lines.some((l) => /не удалось достоверно измерить/i.test(l)), 'предупреждение о недостоверности');
  assert.ok(lines.some((l) => /сертификат/i.test(l)), 'называет вероятную причину — сертификат');
  assert.ok(!lines.some((l) => /100\/100|сайт быстрый/i.test(l)), 'НЕ показывает балл и не хвалит');
});

test('verdictBanner(moderate): НЕ «крепко/не срочно», а слабые метрики прямо', () => {
  const lines = verdictBanner({
    verdict: buildVerdict({ performanceScore: 60, coreWebVitals: cleanInsideSlowPaint, field: null }),
    field: null,
  });
  const text = lines.join('\n');
  assert.match(text, /мобильный интернет|Slow 4G/i);   // условия теста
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

test('buildHeadline: диагноз словами + последствие измеренным временем', () => {
  const fs = {
    verdict: buildVerdict({ performanceScore: 49, coreWebVitals: cleanInsideSlowPaint, field: null }),
    coreWebVitals: { ...cleanInsideSlowPaint, lcp: { score: 0.1, display: '7.8 s' } },
    problems: [1, 2, 3, 4, 5, 6, 7],
  };
  const h = buildHeadline(fs, 7);
  assert.equal(h.level, 'slow');
  assert.match(h.title, /медленно/i);
  assert.equal(h.lcp, '7,8 с', 'русский формат числа и единицы');
  assert.match(h.consequence, /7,8 с/);
  assert.equal(h.problems, 7);
  assert.equal(h.top, 3);
  assert.doesNotMatch(h.title, /PageSpeed|LCP/, 'в шапке нет методики и аббревиатур');
});

test('ruDisplay: единицы и разделитель по-русски', () => {
  assert.equal(ruDisplay('390 ms'), '390 мс');
  assert.equal(ruDisplay('2.4 s'), '2,4 с');
  assert.equal(ruDisplay(null), null);
});

test('buildHeadline: недостоверное измерение — без балла и последствий', () => {
  const h = buildHeadline({ verdict: buildVerdict({ performanceScore: 100, unreliable: true }), problems: [] });
  assert.equal(h.score, null);
  assert.equal(h.consequence, null);
});

test('шапка не спорит с вердиктом: на хорошем сайте — точки роста, не паника', () => {
  const good = {
    verdict: buildVerdict({ performanceScore: 91, coreWebVitals: cleanInsideSlowPaint, field: null }),
    coreWebVitals: { ...cleanInsideSlowPaint, lcp: { score: 0.76, display: '3.1 s' } },
    problems: [1],
  };
  const h = buildHeadline(good, 1);
  assert.equal(h.urgency, 'growth');
  assert.match(h.consequence, /ничего не горит|нормальный результат/i);
  assert.doesNotMatch(h.consequence, /закр(ыть|оют)|не дождавшись/i, 'на 91/100 не пугаем уходом посетителей');

  // Тот же LCP, но сайт медленный — предупреждение уместно.
  const slow = { ...good, verdict: buildVerdict({ performanceScore: 45, coreWebVitals: cleanInsideSlowPaint, field: null }) };
  const hs = buildHeadline(slow, 5);
  assert.equal(hs.urgency, 'urgent');
  assert.match(hs.consequence, /не дождавшись/i);
});

test('примечание о редиректе-артефакте объясняет, что это про способ проверки', () => {
  const h = buildHeadline({
    verdict: buildVerdict({ performanceScore: 91, coreWebVitals: cleanInsideSlowPaint, field: null }),
    coreWebVitals: cleanInsideSlowPaint,
    measurement: { requestedUrl: 'https://siteko.net/', finalUrl: 'https://www.siteko.net/', redirectArtifact: true, redirectMs: 780 },
    problems: [],
  }, 0);
  assert.match(h.note, /siteko\.net/);
  assert.match(h.note, /780/);
  assert.equal(buildHeadline({ verdict: buildVerdict({ performanceScore: 91 }), problems: [] }, 0).note, null);
});
