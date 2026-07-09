// core/normalize.test.mjs — прогон нормализатора по всему корпусу фикстур.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { extractFailedAudits } from './normalize.mjs';

const FIX = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures');
const files = readdirSync(FIX).filter((f) => f.endsWith('.json'));
const load = (f) => JSON.parse(readFileSync(join(FIX, f), 'utf8'));

const METRIC_IDS = new Set([
  'largest-contentful-paint', 'first-contentful-paint', 'speed-index',
  'total-blocking-time', 'interactive', 'max-potential-fid', 'cumulative-layout-shift',
]);

test('корпус не пуст (иначе тесты бессмысленны)', () => {
  assert.ok(files.length >= 5, `ожидал ≥5 фикстур, есть ${files.length}`);
});

test('нормализатор не падает и даёт валидную форму на всём корпусе', () => {
  for (const f of files) {
    const fs = extractFailedAudits(load(f));
    assert.ok(Array.isArray(fs.problems), `${f}: problems не массив`);
    assert.ok(fs.coreWebVitals && typeof fs.coreWebVitals === 'object', `${f}: нет coreWebVitals`);
    for (const p of fs.problems) {
      assert.equal(typeof p.id, 'string', `${f}: у проблемы нет id`);
      assert.ok(!METRIC_IDS.has(p.id), `${f}: метрика-исход ${p.id} попала в problems`);
      assert.equal(typeof p.isLcpRelated, 'boolean', `${f}/${p.id}: isLcpRelated не boolean`);
      assert.ok(Array.isArray(p.topResources) && p.topResources.length <= 5, `${f}/${p.id}: topResources`);
      assert.ok(p.metricSavings && typeof p.metricSavings === 'object', `${f}/${p.id}: metricSavings`);
    }
  }
});

test('медленный сайт даёт проблемы, быстрый — почти нет', () => {
  const tc = extractFailedAudits(load('techcrunch.com.json'));
  assert.ok(tc.problems.length >= 5, `techcrunch: ждал много проблем, есть ${tc.problems.length}`);
  const ids = new Set(tc.problems.map((p) => p.id));
  assert.ok(ids.has('unused-javascript'), 'techcrunch: нет unused-javascript');

  const ex = extractFailedAudits(load('example.com.json'));
  assert.ok(ex.problems.length <= 3, `example.com: ждал мало проблем, есть ${ex.problems.length}`);
});

test('metricSavings.LCP > 0 → isLcpRelated', () => {
  const tc = extractFailedAudits(load('techcrunch.com.json'));
  const img = tc.problems.find((p) => p.id === 'image-delivery-insight');
  if (img) {
    assert.ok(img.isLcpRelated, 'image-delivery-insight должен быть isLcpRelated');
    assert.ok((img.metricSavings.LCP ?? 0) > 0);
  }
});

test('Core Web Vitals извлечены (LCP как значение+оценка)', () => {
  const tc = extractFailedAudits(load('techcrunch.com.json'));
  assert.ok(tc.coreWebVitals.lcp, 'нет LCP');
  assert.equal(typeof tc.coreWebVitals.lcp.value, 'number');
  assert.equal(typeof tc.coreWebVitals.lcp.score, 'number');
});

test('метаданные ответа сервера подмешиваются к ресурсам + факт HTTP/2', () => {
  const psi = {
    lighthouseResult: {
      finalUrl: 'https://x.ru/',
      audits: {
        'image-delivery-insight': {
          score: 0.5, scoreDisplayMode: 'metricSavings', metricSavings: { LCP: 100 },
          details: { items: [
            { url: 'https://x.ru/a.jpg', wastedBytes: 50000 },
            { url: 'https://x.ru/b.webp', wastedBytes: 40000 },
          ] },
        },
        'network-requests': {
          details: { items: [
            { url: 'https://x.ru/a.jpg', mimeType: 'image/jpeg', protocol: 'h2', transferSize: 60000 },
            { url: 'https://x.ru/b.webp', mimeType: 'image/webp', protocol: 'h2', transferSize: 42000 },
          ] },
        },
      },
    },
  };
  const out = extractFailedAudits(psi);
  assert.equal(out.network.http2, true, 'свои запросы h2 → http2:true');
  const rs = out.problems.find((p) => p.id === 'image-delivery-insight').topResources;
  const jpg = rs.find((r) => r.url.endsWith('a.jpg'));
  const webp = rs.find((r) => r.url.endsWith('b.webp'));
  assert.equal(jpg.mimeType, 'image/jpeg');
  assert.equal(jpg.protocol, 'h2');
  assert.equal(webp.mimeType, 'image/webp');
});

test('DOM-сниппет: снимаем lazy/priority с флагнутых картинок', () => {
  const psi = { lighthouseResult: { finalUrl: 'https://x.ru/', audits: {
    'image-delivery-insight': {
      score: 0.5, scoreDisplayMode: 'metricSavings', metricSavings: { LCP: 0 },
      details: { items: [
        { url: 'https://x.ru/hero.webp', wastedBytes: 50000, node: { snippet: '<img src="hero.webp" fetchpriority="high" width="800">' } },
        { url: 'https://x.ru/below.webp', wastedBytes: 40000, node: { snippet: '<img src="below.webp" loading="lazy" decoding="async">' } },
      ] },
    },
  } } };
  const rs = extractFailedAudits(psi).problems.find((p) => p.id === 'image-delivery-insight').topResources;
  assert.equal(rs.find((r) => r.url.endsWith('hero.webp')).priority, true);
  assert.equal(rs.find((r) => r.url.endsWith('below.webp')).lazy, true);
});

test('http2:null когда протокол неизвестен (старые ужатые фикстуры)', () => {
  const psi = { lighthouseResult: { audits: { 'network-requests': { details: { items: [{ url: 'https://x.ru/a.js' }] } } } } };
  assert.equal(extractFailedAudits(psi).network.http2, null);
});

test('http2 считается по СВОИМ ресурсам: чужой h2 не маскирует origin на http/1.1', () => {
  const psi = { lighthouseResult: { finalUrl: 'https://blog.ru/', audits: { 'network-requests': { details: { items: [
    { url: 'https://blog.ru/build/app.css', protocol: 'http/1.1' },   // свой origin — h1.1
    { url: 'https://blog.ru/build/app.js', protocol: 'http/1.1' },    // свой origin — h1.1
    { url: 'https://fonts.gstatic.com/font.woff2', protocol: 'h3' },  // чужой Google — не в счёт
    { url: 'https://fonts.googleapis.com/css2', protocol: 'h2' },     // чужой Google — не в счёт
  ] } } } } };
  assert.equal(extractFailedAudits(psi).network.http2, false, 'свой сервер на http/1.1 → http2:false');
});
