// core/normalize.test.mjs — прогон нормализатора по всему корпусу фикстур.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { extractFailedAudits, lcpElement } from './normalize.mjs';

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

test('инлайн-блок (не URL) не попадает в «файлы» — фильтр topResources', () => {
  // Аудит unminified-css кладёт в url ТЕКСТ инлайнового <style> — он утекал как
  // «(сторонний) файл» с обрывком CSS. Оставляем только настоящие URL/пути.
  const psi = { lighthouseResult: { finalUrl: 'https://x.ru/', audits: {
    'image-delivery-insight': {
      score: 0.5, scoreDisplayMode: 'metricSavings', metricSavings: { LCP: 10 },
      details: { items: [
        { url: 'https://x.ru/a.jpg', wastedBytes: 50000 },
        { url: '.wpcf7 .screen-reader-response { position: absolute; overflow: hidden }', wastedBytes: 40000 },
        { url: '/wp-content/inline.css', wastedBytes: 30000 },
      ] },
    },
  } } };
  const rs = extractFailedAudits(psi).problems.find((p) => p.id === 'image-delivery-insight').topResources;
  assert.ok(rs.some((r) => r.url.endsWith('a.jpg')), 'настоящий URL остался');
  assert.ok(rs.some((r) => r.url === '/wp-content/inline.css'), 'корневой путь остался');
  assert.ok(!rs.some((r) => r.url.includes('screen-reader-response')), 'инлайн-обрывок отфильтрован');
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

// Чеклист первого запроса: редирект ≠ медленный сервер ≠ отсутствие сжатия.
test('document-latency разбирается на пункты чеклиста', () => {
  const b = extractFailedAudits(load('siteko.net.json'));
  const ids = b.problems.map((p) => p.id);
  assert.ok(ids.includes('document-latency:redirects'), 'провал по редиректу — отдельная проблема');
  assert.ok(!ids.includes('document-latency:server'), 'сервер ответил за 3 мс — проблемой не называем');
  assert.ok(!ids.includes('document-latency-insight'), 'исходный сводный аудит не дублируется');

  // Сайты, где провалено только сжатие: сервер быстрый, проблема — gzip/brotli.
  for (const f of ['karavellaiv.su.json', 'vavilonprint.ru.json']) {
    const ids2 = extractFailedAudits(load(f)).problems.map((p) => p.id);
    assert.ok(ids2.includes('document-latency:compression'), `${f}: ожидал проблему сжатия`);
    assert.ok(!ids2.includes('document-latency:server'), `${f}: сервер быстрый, не обвиняем его`);
  }
});

test('редирект проверяемого адреса на канонический — артефакт замера', () => {
  const m = extractFailedAudits(load('siteko.net.json')).measurement;
  assert.equal(m.redirectArtifact, true, 'siteko.net → www.siteko.net');
  assert.ok(m.redirectMs > 0, 'стоимость редиректа известна и попадает в примечание');

  // Замер без переадресации — никакого примечания.
  const clean = extractFailedAudits(load('example.com.json')).measurement;
  assert.equal(clean.redirectArtifact, false);
});

test('sameSiteRedirect: www/https/слэш — тот же сайт, другой домен — нет', async () => {
  const { sameSiteRedirect } = await import('./normalize.mjs');
  assert.equal(sameSiteRedirect('https://siteko.net/', 'https://www.siteko.net/'), true);
  assert.equal(sameSiteRedirect('http://a.ru/', 'https://a.ru'), true);
  assert.equal(sameSiteRedirect('https://a.ru/', 'https://b.ru/'), false, 'другой домен — реальная переадресация');
  assert.equal(sameSiteRedirect('https://a.ru/старый', 'https://a.ru/новый'), false, 'другая страница — реальная');
});

test('картинки в heic: браузер скачал, показать не может → отдельная проблема', () => {
  const b = extractFailedAudits(load('intertooler.ru.json'));
  const bad = b.network.undisplayable;
  assert.equal(bad.length, 2, 'на главной две .heic-картинки');
  assert.ok(bad.every((r) => r.format === 'heic'), 'формат распознан по расширению');
  // Laravel-storage отдаёт их как application/octet-stream — детект НЕ должен
  // опираться на mimeType, иначе именно этот реальный случай он и пропустит.
  assert.ok(bad.every((r) => r.totalBytes > 1024 * 1024), 'вес по проводу известен');

  const p = b.problems.find((x) => x.id === 'image-format-unsupported');
  assert.ok(p, 'синтетическая проблема заведена');
  assert.deepEqual(p.metricSavings, {}, 'миллисекунды не выдумываем: аудита нет — экономии нет');
  assert.equal(p.topResources.length, 2);
});

test('обычный сайт без экзотических форматов — проблема не выдумывается', () => {
  for (const f of ['siteko.net.json', 'example.com.json', 'nextjs.org.json']) {
    const b = extractFailedAudits(load(f));
    assert.deepEqual(b.network.undisplayable, [], `${f}: ложное срабатывание`);
    assert.ok(!b.problems.some((p) => p.id === 'image-format-unsupported'), `${f}: лишняя карточка`);
  }
});

// Круг №19 (viewvision.ru): тип LCP-элемента решает, применимы ли советы про
// атрибуты картинки. Раньше lcpElement брался из первой попавшейся проблемы с
// DOM-узлом — на viewvision это был посторонний <img> из середины страницы, и
// карточка советовала fetchpriority элементу, у которого атрибутов нет вовсе.
test('LCP-элемент читается из LCP-аудита и типизируется', () => {
  const vv = lcpElement(load('viewvision.ru.json').lighthouseResult.audits);
  assert.match(vv.snippet, /^<div/, 'взят узел LCP-аудита, а не картинка из image-delivery');
  assert.equal(vv.kind, 'background', 'jarallax-слайдер: блок с CSS-фоном, не <img>');

  const wc = lcpElement(load('woocommerce.com.json').lighthouseResult.audits);
  assert.equal(wc.kind, 'img', 'настоящая <img> распознана как картинка');

  const cp = lcpElement(load('culturaprof.ru.json').lighthouseResult.audits);
  assert.equal(cp.kind, 'background', 'слайдер с background-image — фон');
});

test('тег важнее inline-стиля: <p> со стилевым мусором — это текст', () => {
  // spbkayak.ru: вставленный из Word <p class="MsoNormal" style="…"> с фоновым
  // свойством внутри. LCP красит ТЕКСТ — советы про preload фона тут вредны.
  const sk = lcpElement(load('spbkayak.ru.json').lighthouseResult.audits);
  assert.equal(sk.kind, 'text', 'абзац остаётся текстом, несмотря на background в стиле');
});

test('тип LCP-элемента известен и допустим на всём корпусе', () => {
  for (const f of files) {
    const { kind } = lcpElement(load(f).lighthouseResult?.audits ?? {});
    assert.ok([null, 'img', 'background', 'text'].includes(kind), `${f}: недопустимый kind=${kind}`);
  }
});

// Круг 4 (viewvision.ru): defer для JS ухудшил FCP на 1.4 с, потому что первую
// отрисовку держал CSS. Признак kinds («в списке есть js») этого не различал —
// нужен разбор стоимости блокировки по типам, и по ВСЕМ элементам аудита.
test('разбор рендер-блокировки: стили против скриптов', () => {
  // Случай «держат оба типа» закреплён на lemuriya.ru: viewvision для этого не
  // годится — после круга 5 (критический CSS) стили там больше не блокируют,
  // и фикстура честно показывает css=0. Кейс должен стоять на стабильном сайте.
  const lem = extractFailedAudits(load('lemuriya.ru.json'));
  const lemRb = lem.problems.find((p) => p.id === 'render-blocking-insight');
  assert.ok(lemRb.blockingBy.css > 0 && lemRb.blockingBy.js > 0, 'на lemuriya держат и стили, и скрипты');

  const vv = extractFailedAudits(load('viewvision.ru.json'));
  const rb = vv.problems.find((p) => p.id === 'render-blocking-insight');
  assert.ok(rb?.blockingBy, 'у аудита рендер-блокировки есть разбор');
  // Итог круга 5: блокировку стилями сняли, остались только скрипты в <head>.
  assert.equal(rb.blockingBy.css, 0, 'критический CSS убрал блокировку стилями');
  assert.ok(rb.blockingBy.js > 0, 'скрипты в <head> ещё блокируют');

  // Считаем по всем элементам, а не по топ-3: сумма должна сойтись с аудитом.
  const items = load('viewvision.ru.json').lighthouseResult.audits['render-blocking-insight'].details.items;
  const total = items.reduce((s, i) => s + (i.wastedMs ?? 0), 0);
  const got = rb.blockingBy.css + rb.blockingBy.js + rb.blockingBy.other;
  assert.equal(Math.round(got), Math.round(total), 'ничего не потеряно и не посчитано дважды');
});

test('разбор блокировки заводится только у аудитов рендер-блокировки', () => {
  for (const f of files) {
    for (const p of extractFailedAudits(load(f)).problems) {
      const isRb = p.id === 'render-blocking-insight' || p.id === 'render-blocking-resources';
      if (!isRb) assert.equal(p.blockingBy, null, `${f}/${p.id}: лишний разбор блокировки`);
    }
  }
});

test('ресурс без расширения в URL не уезжает молча в other', () => {
  // WordPress.com VIP отдаёт конкатенаторы вида /_static/??/path/style.min.css —
  // расширения на конце нет, mime в ужатой фикстуре тоже отсутствует.
  const wc = extractFailedAudits(load('woocommerce.com.json'));
  const rb = wc.problems.find((p) => p.id === 'render-blocking-insight');
  assert.ok(rb.blockingBy.css > 2000, 'путь внутри строки запроса распознан как css');
});
