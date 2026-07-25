// core/relevance.test.mjs — фильтр «что вообще показывать».
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { filterActionableProblems, pruneGroupResources } from './relevance.mjs';

const url = 'https://kratonshop.ru/';
const first = (name) => ({ url: `https://kratonshop.ru/build/${name}` });
const third = (host, name) => ({ url: `https://${host}/${name}` });

test('main-thread выкидывается при здоровом TBT (противоречит вердикту)', () => {
  const ranked = [
    { groupId: 'main-thread', topResources: [], estimatedSavingsMs: 300, affectedMetrics: ['TBT'] },
    { groupId: 'unused-code', topResources: [first('swiper.js')], estimatedSavingsMs: 400, affectedMetrics: ['LCP'] },
  ];
  const kept = filterActionableProblems(ranked, {
    url, coreWebVitals: { tbt: { score: 1 } }, verdict: { level: 'fast', wellBuilt: true },
  });
  assert.deepEqual(kept.map((g) => g.groupId), ['unused-code']);
});

test('серверная задача по целиком чужим файлам (Яндекс) отбрасывается', () => {
  const ranked = [{ groupId: 'caching', topResources: [third('mc.yandex.ru', 'metrika/tag.js')] }];
  const kept = filterActionableProblems(ranked, { url, coreWebVitals: {}, verdict: {} });
  assert.equal(kept.length, 0);
});

test('минификация чужого CSS (Google Fonts) — ложное срабатывание, убираем', () => {
  const ranked = [{ groupId: 'minification', topResources: [third('fonts.googleapis.com', 'css2?family=X')] }];
  const kept = filterActionableProblems(ranked, { url, coreWebVitals: {}, verdict: {} });
  assert.equal(kept.length, 0, 'чужой CSS уже сжат, минифицировать его владелец не может');
});

test('на хорошем сайте проблема с нулевым влиянием на скорость — байтовая придирка, убираем', () => {
  // image-delivery на ретина-миниатюрах: провалил аудит, но metricSavings = 0.
  const ranked = [{ groupId: 'images', topResources: [first('thumb.webp')], estimatedSavingsMs: 0, affectedMetrics: [] }];
  const solid = filterActionableProblems(ranked, { url, coreWebVitals: {}, verdict: { level: 'solid' } });
  assert.equal(solid.length, 0, 'на solid без измеримого эффекта — шум');
  // на медленном сайте оставляем: там байты важны
  const slow = filterActionableProblems(ranked, { url, coreWebVitals: {}, verdict: { level: 'slow' } });
  assert.equal(slow.length, 1);
  // а с реальным эффектом (savings>0) — оставляем даже на solid
  const withImpact = [{ groupId: 'images', topResources: [first('big.jpg')], estimatedSavingsMs: 900, affectedMetrics: ['LCP'] }];
  assert.equal(filterActionableProblems(withImpact, { url, coreWebVitals: {}, verdict: { level: 'solid' } }).length, 1);
});

test('минификация с нулевой экономией = «уже минифицировано» — глушим на ЛЮБОМ сайте', () => {
  // viewvision: агрегаты минифицированы, аудит придрался к инлайн-блоку → 0 мс, 0 метрик.
  const ranked = [{ groupId: 'minification', topResources: [first('parallax.min.js')], estimatedSavingsMs: 0, affectedMetrics: [] }];
  // на медленном сайте общий гейт «нулевой байт» НЕ срабатывает (там байты важны),
  // а спец-правило минификации — срабатывает: заголовок «не минифицирован» был бы ложью.
  assert.equal(filterActionableProblems(ranked, { url, coreWebVitals: {}, verdict: { level: 'slow' } }).length, 0, 'на slow глушим именно минификацию');
  assert.equal(filterActionableProblems(ranked, { url, coreWebVitals: {}, verdict: { level: 'solid' } }).length, 0, 'на solid тоже');
  // минификация с РЕАЛЬНОЙ экономией времени — оставляем: там правда есть что сжать.
  const real = [{ groupId: 'minification', topResources: [first('app.js')], estimatedSavingsMs: 700, affectedMetrics: ['FCP'] }];
  assert.equal(filterActionableProblems(real, { url, coreWebVitals: {}, verdict: { level: 'slow' } }).length, 1, 'реальную минификацию не трогаем');
});

test('«контент прыгает» при здоровом CLS — противоречие вердикту, убираем', () => {
  const ranked = [{ groupId: 'layout-stability', topResources: [first('articlePreview.js')] }];
  const good = filterActionableProblems(ranked, { url, coreWebVitals: { cls: { score: 1 } }, verdict: { level: 'moderate' } });
  assert.equal(good.length, 0, 'CLS в норме → «прыгает» это риск, не наблюдаемая проблема');
  // а при реально плохом CLS — оставляем
  const bad = filterActionableProblems(ranked, { url, coreWebVitals: { cls: { score: 0.3 } }, verdict: { level: 'moderate' } });
  assert.equal(bad.length, 1);
});

test('на быстром сайте проблема без единого своего файла — шум, убираем', () => {
  const ranked = [{ groupId: 'network', topResources: [] }];
  // «Хороший» = высокий скор (solid/fast), а не просто аккуратные внутренности.
  const good = filterActionableProblems(ranked, { url, coreWebVitals: {}, verdict: { level: 'solid' } });
  assert.equal(good.length, 0);
  // на среднем (60/100) и медленном — оставляем, там это может быть реально важно
  const moderate = filterActionableProblems(ranked, { url, coreWebVitals: {}, verdict: { level: 'moderate' } });
  assert.equal(moderate.length, 1);
  const slow = filterActionableProblems(ranked, { url, coreWebVitals: {}, verdict: { level: 'slow' } });
  assert.equal(slow.length, 1);
});

test('pruneGroupResources(images): почти оптимальные (малая экономия) убираются', () => {
  const group = {
    groupId: 'images',
    topResources: [
      { url: 'https://kratonshop.ru/img/orig.jpg', wastedBytes: 120 * 1024 },   // большая экономия → остаётся
      { url: 'https://kratonshop.ru/img/w768.webp', wastedBytes: 2 * 1024 },     // уже нужного размера → вон
      { url: 'https://kratonshop.ru/img/tiny.png', wastedBytes: 1024 },          // мелкая экономия → вон
    ],
  };
  const kept = pruneGroupResources(group);
  assert.deepEqual(kept.map((r) => r.url.split('/').pop()), ['orig.jpg']);
});

test('pruneGroupResources(unused-code): рантайм фреймворка убираем, page-specific оставляем', () => {
  const group = {
    groupId: 'unused-code',
    topResources: [
      { url: 'https://kratonshop.ru/build/livewire-Bu5ndfGx.js' }, // рантайм → вон
      { url: 'https://kratonshop.ru/build/flux.min.js' },          // UI-кит → вон
      { url: 'https://kratonshop.ru/build/swiper-W_Bt8lbQ.js' },   // page-specific → остаётся
    ],
  };
  const kept = pruneGroupResources(group);
  assert.deepEqual(kept.map((r) => r.url.split('/').pop()), ['swiper-W_Bt8lbQ.js']);
});

test('pruneGroupResources(images): экономия важнее формата — оверсайз-webp оставляем', () => {
  const group = {
    groupId: 'images',
    topResources: [
      { url: 'https://x.ru/img/hero', mimeType: 'image/webp', wastedBytes: 200 * 1024 }, // webp, но оверсайз → рычаг есть → остаётся
      { url: 'https://x.ru/img/tiny.webp', mimeType: 'image/webp', wastedBytes: 1024 },   // webp и почти оптимальна → вон
      { url: 'https://x.ru/img/old.jpg', mimeType: 'image/jpeg', wastedBytes: 120 * 1024 }, // остаётся
      { url: 'https://x.ru/img/opt.webp' },                                                  // формат современный, нет данных → вон
    ],
  };
  const kept = pruneGroupResources(group).map((r) => r.url.split('/').pop());
  assert.ok(kept.includes('hero'), 'оверсайз-webp — реальный рычаг (ресайз), оставляем');
  assert.ok(kept.includes('old.jpg'));
  assert.ok(!kept.includes('tiny.webp'), 'почти оптимальная webp убрана');
  assert.ok(!kept.includes('opt.webp'), 'webp без данных об экономии считаем оптимизированной');
});

test('«вес страницы» из одних картинок при уже показанной карточке картинок — дубль', () => {
  const img = (n) => ({ url: `https://kratonshop.ru/storage/${n}` });
  const opts = { url, coreWebVitals: {}, verdict: { level: 'moderate' } };

  const both = filterActionableProblems([
    { groupId: 'images', topResources: [img('a.png')], estimatedSavingsMs: 900, affectedMetrics: ['LCP'] },
    { groupId: 'page-weight', topResources: [img('a.png'), img('b.heic')], estimatedSavingsMs: 800, affectedMetrics: ['LCP'] },
  ], opts).map((g) => g.groupId);
  assert.deepEqual(both, ['images'], 'один рычаг — одна карточка');

  // Вес страницы, где есть НЕ картинки, — самостоятельный разговор, оставляем.
  const mixed = filterActionableProblems([
    { groupId: 'images', topResources: [img('a.png')], estimatedSavingsMs: 900, affectedMetrics: ['LCP'] },
    { groupId: 'page-weight', topResources: [img('a.png'), first('app.js')], estimatedSavingsMs: 800, affectedMetrics: ['LCP'] },
  ], opts).map((g) => g.groupId);
  assert.deepEqual(mixed, ['images', 'page-weight'], 'скрипты в весе — отдельная причина');

  // Без карточки картинок вес страницы — единственный носитель этой находки.
  const alone = filterActionableProblems([
    { groupId: 'page-weight', topResources: [img('a.png')], estimatedSavingsMs: 800, affectedMetrics: ['LCP'] },
  ], opts).map((g) => g.groupId);
  assert.deepEqual(alone, ['page-weight'], 'глушить нечему дублировать');
});
