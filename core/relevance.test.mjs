// core/relevance.test.mjs — фильтр «что вообще показывать».
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { filterActionableProblems, pruneGroupResources } from './relevance.mjs';

const url = 'https://kratonshop.ru/';
const first = (name) => ({ url: `https://kratonshop.ru/build/${name}` });
const third = (host, name) => ({ url: `https://${host}/${name}` });

test('main-thread выкидывается при здоровом TBT (противоречит вердикту)', () => {
  const ranked = [
    { groupId: 'main-thread', topResources: [] },
    { groupId: 'unused-code', topResources: [first('swiper.js')] },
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

test('pruneGroupResources(images): уже-webp и почти оптимальные картинки убираются', () => {
  const group = {
    groupId: 'images',
    topResources: [
      { url: 'https://kratonshop.ru/img/orig.jpg', wastedBytes: 120 * 1024 },
      { url: 'https://kratonshop.ru/img/w768.webp', wastedBytes: 200 * 1024 }, // уже webp → вон
      { url: 'https://kratonshop.ru/img/tiny.png', wastedBytes: 1024 },        // мелкая экономия → вон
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

test('pruneGroupResources(images): современный формат по mimeType, даже без .webp в имени', () => {
  const group = {
    groupId: 'images',
    topResources: [
      { url: 'https://x.ru/img/hero', mimeType: 'image/webp', wastedBytes: 200 * 1024 }, // webp без расширения → вон
      { url: 'https://x.ru/img/old.jpg', mimeType: 'image/jpeg', wastedBytes: 120 * 1024 }, // остаётся
    ],
  };
  const kept = pruneGroupResources(group);
  assert.deepEqual(kept.map((r) => r.url.split('/').pop()), ['old.jpg']);
});
