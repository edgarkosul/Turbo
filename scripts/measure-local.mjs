// scripts/measure-local.mjs
//
// Локальный замер с троттлингом — воспроизводимая дельта «до/после» без раннера PSI.
//
// Зачем: на калибровке viewvision.ru скор PSI трижды прыгал (67 → 54 → 56) при
// НЕИЗМЕННЫХ байтах, запросах и ответе сервера — раннер Google бывает загружен, и
// один и тот же сторонний файл съедал то 552, то 669 мс CPU. Медиана трёх прогонов
// подряд от этого не спасает: шум внутри сессии скоррелирован. Здесь троттлинг наш
// и постоянный, поэтому дельта правки видна, а не тонет в чужой загрузке.
//
// Это НЕ замена PSI: Lighthouse считает скор по своей модели и симулированному
// троттлингу, тут — прямой замер в реальном времени с applied-троттлингом. Числа с
// PSI сравнивать нельзя, между собой (до/после) — можно и нужно.
//
// ОГОВОРКА про CLS: он тут бимодальный, а не шумящий на проценты. На viewvision.ru
// при НЕИЗМЕННОЙ странице соседние прогоны дали 0.0879 и 0 — сдвиг слайдера либо
// успевает до отрисовки, либо нет, это гонка. FCP/LCP/TBT/запросы/вес держатся в
// пределах 1–3%, а по CLS вывод «стало лучше/хуже» на паре прогонов делать НЕЛЬЗЯ:
// нужна доля прогонов со сдвигом на большом N. (PSI на этом же сайте стабильно
// показывал CLS 0 — то есть сдвиг ловится не всегда и не всеми.)
//
//   node scripts/measure-local.mjs <url> [--runs N] [--save f.json] [--baseline f.json]
//   node scripts/measure-local.mjs <url> --screenshot shot.png
//   node scripts/measure-local.mjs <url> --no-throttle     # без троттлинга
//
// Браузер берём уже стоящий в системе (см. память local-headless-chrome): бинарь
// лежит вне PATH, а пакет puppeteer — в соседнем проекте. Ставить в turbo нечего.

import { createRequire } from 'node:module';
import { writeFileSync, readFileSync } from 'node:fs';

const require = createRequire(import.meta.url);

// Профиль Lighthouse «mobile / Slow 4G»: те же условия, в которых нас меряет PSI.
const THROTTLE = {
  latencyMs: 150,
  downKbps: 1638.4,
  upKbps: 750,
  cpuRate: 4,
  viewport: { width: 412, height: 823, deviceScaleFactor: 1.75, isMobile: true, hasTouch: true },
};

const args = process.argv.slice(2);
const flag = (name, def = null) => {
  const i = args.indexOf(name);
  return i >= 0 ? (args[i + 1] ?? true) : def;
};
const url = args.find((a) => !a.startsWith('--') && !/^\d+$/.test(a) && !/\.(json|png)$/.test(a));
const runs = Number(flag('--runs', 5));
const savePath = flag('--save');
const baselinePath = flag('--baseline');
const shotPath = flag('--screenshot');
const noThrottle = args.includes('--no-throttle');

if (!url) {
  console.error('Укажи URL: node scripts/measure-local.mjs https://example.com [--runs 5]');
  process.exit(1);
}

function loadPuppeteer() {
  const candidates = [
    process.env.PUPPETEER_MODULE,
    'puppeteer',
    '/home/edgar/dev/siteko/node_modules/puppeteer',
  ].filter(Boolean);
  for (const c of candidates) {
    try { return require(c); } catch { /* следующий кандидат */ }
  }
  console.error('puppeteer не найден. Укажи путь: PUPPETEER_MODULE=/путь/к/node_modules/puppeteer');
  process.exit(1);
}

// Наблюдатели ставим ДО загрузки документа, иначе ранние записи (FCP, первые
// сдвиги) уже потеряны к моменту, когда мы спросим.
const COLLECTOR = () => {
  window.__perf = { fcp: 0, lcp: 0, cls: 0, longtasks: [] };
  const obs = (type, fn) => {
    try { new PerformanceObserver((l) => l.getEntries().forEach(fn)).observe({ type, buffered: true }); }
    catch { /* тип не поддержан — метрика останется нулевой */ }
  };
  obs('paint', (e) => { if (e.name === 'first-contentful-paint') window.__perf.fcp = e.startTime; });
  obs('largest-contentful-paint', (e) => { window.__perf.lcp = e.startTime; });
  obs('layout-shift', (e) => { if (!e.hadRecentInput) window.__perf.cls += e.value; });
  obs('longtask', (e) => { window.__perf.longtasks.push([e.startTime, e.duration]); });
};

async function measureOnce(browser, { screenshot } = {}) {
  const context = await browser.createBrowserContext();   // чистый профиль: холодная загрузка
  const page = await context.newPage();
  const client = await page.createCDPSession();

  await client.send('Network.enable');
  await client.send('Network.setCacheDisabled', { cacheDisabled: true });
  if (!noThrottle) {
    await client.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: THROTTLE.latencyMs,
      downloadThroughput: (THROTTLE.downKbps * 1024) / 8,
      uploadThroughput: (THROTTLE.upKbps * 1024) / 8,
    });
    await client.send('Emulation.setCPUThrottlingRate', { rate: THROTTLE.cpuRate });
    await page.setViewport(THROTTLE.viewport);
  }

  const kinds = new Map();          // requestId → 'css' | 'js' | 'font' | 'image' | 'other'
  const stats = { requests: 0, bytes: 0, byKind: {} };
  client.on('Network.requestWillBeSent', () => { stats.requests++; });
  client.on('Network.responseReceived', (e) => {
    const m = e.response.mimeType || '';
    const kind = /css/.test(m) ? 'css' : /javascript/.test(m) ? 'js'
      : /font/.test(m) ? 'font' : /image/.test(m) ? 'image' : 'other';
    kinds.set(e.requestId, kind);
  });
  client.on('Network.loadingFinished', (e) => {
    stats.bytes += e.encodedDataLength || 0;
    const k = kinds.get(e.requestId) || 'other';
    stats.byKind[k] = (stats.byKind[k] || 0) + 1;
  });

  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 200)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });

  await page.evaluateOnNewDocument(COLLECTOR);
  await page.goto(url, { waitUntil: 'networkidle2', timeout: 120000 });
  await new Promise((r) => setTimeout(r, 2000));   // дать LCP и длинным задачам осесть

  const perf = await page.evaluate(() => window.__perf);
  if (screenshot) await page.screenshot({ path: screenshot });

  // TBT: сумма «хвостов» длинных задач после первой отрисовки. Lighthouse режет
  // интервал по TTI — здесь верхней границы нет, поэтому число сопоставимо только
  // с таким же локальным замером, не с PSI.
  const tbt = perf.longtasks
    .filter(([start]) => start >= perf.fcp)
    .reduce((s, [, dur]) => s + Math.max(0, dur - 50), 0);

  await context.close();
  return {
    fcp: Math.round(perf.fcp),
    lcp: Math.round(perf.lcp),
    cls: Number(perf.cls.toFixed(4)),
    tbt: Math.round(tbt),
    requests: stats.requests,
    kb: Math.round(stats.bytes / 1024),
    css: stats.byKind.css || 0,
    js: stats.byKind.js || 0,
    errors: errors.length,
  };
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : Math.round((s[s.length / 2 - 1] + s[s.length / 2]) / 2);
};

const METRICS = [
  ['fcp', 'FCP, мс'], ['lcp', 'LCP, мс'], ['tbt', 'TBT, мс'], ['cls', 'CLS'],
  ['requests', 'запросов'], ['kb', 'вес, КБ'], ['css', 'CSS-файлов'], ['js', 'JS-файлов'],
];

const puppeteer = loadPuppeteer();
const browser = await puppeteer.launch({ headless: 'new', args: ['--no-sandbox', '--disable-gpu'] });

console.log(`… ${runs} прогон(ов) ${url}${noThrottle ? ' (БЕЗ троттлинга)' : ` (Slow 4G, CPU ×${THROTTLE.cpuRate})`}`);
const results = [];
for (let i = 0; i < runs; i++) {
  const r = await measureOnce(browser, { screenshot: i === 0 ? shotPath : null });
  results.push(r);
  console.log(`  ${i + 1}/${runs}: FCP ${r.fcp} · LCP ${r.lcp} · TBT ${r.tbt} · ${r.requests} запр. · ${r.kb} КБ${r.errors ? ` · ошибок JS: ${r.errors}` : ''}`);
}
await browser.close();

const summary = {};
for (const [k] of METRICS) summary[k] = median(results.map((r) => r[k]));
summary.errors = median(results.map((r) => r.errors));
summary.url = url;
summary.runs = runs;

console.log('\n──────── медиана ────────');
for (const [k, label] of METRICS) {
  const vals = results.map((r) => r[k]);
  const spread = Math.min(...vals) === Math.max(...vals) ? '' : `   (разброс ${Math.min(...vals)}–${Math.max(...vals)})`;
  console.log(`  ${label.padEnd(12)} ${String(summary[k]).padStart(8)}${spread}`);
}
if (summary.errors) console.log(`  ⚠️  ошибок JS: ${summary.errors}`);

if (baselinePath) {
  const base = JSON.parse(readFileSync(baselinePath, 'utf8'));
  console.log(`\n──────── дельта к ${baselinePath} ────────`);
  for (const [k, label] of METRICS) {
    const d = summary[k] - base[k];
    const mark = d === 0 ? '=' : d < 0 ? '▼' : '▲';
    console.log(`  ${label.padEnd(12)} ${String(base[k]).padStart(8)} → ${String(summary[k]).padStart(8)}   ${mark} ${d > 0 ? '+' : ''}${d}`);
  }
}

if (savePath) {
  writeFileSync(savePath, JSON.stringify(summary, null, 2));
  console.log(`\nсохранено: ${savePath}`);
}
