// core/median.test.mjs — выбор медианного прогона из N.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickMedianRun, perfScore } from './median.mjs';

const run = (score, tag) => ({ lighthouseResult: { categories: { performance: { score } }, _tag: tag } });

test('perfScore достаёт общий скор', () => {
  assert.equal(perfScore(run(0.69)), 0.69);
  assert.equal(perfScore({}), null);
});

test('pickMedianRun: берёт прогон с медианным скором (метрики согласованы)', () => {
  const runs = [run(0.6, 'A'), run(0.74, 'B'), run(0.69, 'C')];
  const { median, scores, medianScore } = pickMedianRun(runs);
  assert.equal(median.lighthouseResult._tag, 'C', 'медианный прогон — 0.69');
  assert.deepEqual(scores, [60, 69, 74], 'скоры отсортированы');
  assert.equal(medianScore, 69);
});

test('pickMedianRun: чётное N → нижний из двух средних (детерминизм)', () => {
  const runs = [run(0.5, 'A'), run(0.9, 'B'), run(0.7, 'C'), run(0.8, 'D')];
  const { median, medianScore } = pickMedianRun(runs);
  assert.equal(median.lighthouseResult._tag, 'C', 'из 0.7/0.8 берём нижний — 0.7');
  assert.equal(medianScore, 70);
});

test('pickMedianRun: прогоны без скора отфильтрованы; пустой — не падает', () => {
  const runs = [run(0.6, 'A'), {}, run(0.8, 'B')];
  assert.equal(pickMedianRun(runs).median.lighthouseResult._tag, 'A'); // из [0.6,0.8] нижний средний
  assert.equal(pickMedianRun([]).median, null);
});
