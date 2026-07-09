// core/crawl.mjs
//
// Кросс-страничный сигнал БЕЗ доступа к исходникам: грузится ли ассет там, где
// он не нужен. Родилось на kratonshop — Swiper импортируется глобально в app.js,
// поэтому слайдерный код едет на каждую страницу, даже без слайдера. Из исходника
// это видно, из одной PSI-выдачи — нет. Решение: прогнать PSI по нескольким
// страницам и сравнить фактические сетевые запросы (PSI исполняет JS, поэтому
// видит и динамические import()-чанки, которых нет в статичном HTML).
//
// Чистые функции (парсинг/диффы) — здесь и под тестом; сам сбор (fetch/PSI) — в
// scripts/, чтобы ядро оставалось без I/O.

import { partyOf } from './resources.mjs';

const ASSET_EXT = /\.(jpe?g|png|webp|avif|gif|svg|css|js|mjs|pdf|zip|xml|json|ico|woff2?|ttf|eot|mp4|webm|mp3|webmanifest|txt|rss|atom)(\?|$)/i;

// Ссылки на страницы того же сайта — ТОЛЬКО из <a> (навигация), не из <link>
// (manifest/preload/canonical) и не из <area>: иначе в цель краулинга попадал
// /site.webmanifest и PSI падал FAILED_DOCUMENT_REQUEST.
export function extractLinks(html, baseUrl) {
  let base;
  try { base = new URL(baseUrl); } catch { return []; }
  const out = new Set();
  const re = /<a\b[^>]*?\shref\s*=\s*["']([^"']+)["']/gi;
  let m;
  while ((m = re.exec(String(html)))) {
    const raw = m[1].trim();
    if (!raw || raw.startsWith('#') || /^(mailto:|tel:|javascript:|data:)/i.test(raw)) continue;
    let u;
    try { u = new URL(raw, base); } catch { continue; }
    if (u.origin !== base.origin) continue;   // только свой origin
    if (ASSET_EXT.test(u.pathname)) continue;  // это файл, а не страница
    u.hash = '';
    u.search = '';
    out.add(u.href);
  }
  out.delete(base.href);
  const noSlash = base.href.replace(/\/$/, '');
  out.delete(noSlash);
  out.delete(noSlash + '/');
  return [...out];
}

// Выбираем до n РАЗНЫХ по первому сегменту пути страниц — чтобы покрыть разные
// типы (каталог, карточка, статика), а не три соседних товара.
export function pickCrawlTargets(links, n = 2) {
  const firstSeg = (href) => { try { return new URL(href).pathname.split('/').filter(Boolean)[0] ?? ''; } catch { return ''; } };
  const picked = [];
  const usedSeg = new Set();
  for (const href of links) {
    const seg = firstSeg(href);
    if (usedSeg.has(seg)) continue;
    usedSeg.add(seg);
    picked.push(href);
    if (picked.length >= n) break;
  }
  for (const href of links) { // добить, если разнообразия не хватило
    if (picked.length >= n) break;
    if (!picked.includes(href)) picked.push(href);
  }
  return picked.slice(0, n);
}

// Свои (first-party) код/стили из сетевых запросов PSI одной страницы.
export function firstPartyAssets(psi, pageUrl) {
  const lhr = psi?.lighthouseResult ?? psi ?? {};
  const items = lhr.audits?.['network-requests']?.details?.items ?? [];
  const set = new Set();
  for (const i of items) {
    if (typeof i?.url !== 'string') continue;
    if (!/\.(css|js|mjs)(\?|$)/i.test(i.url)) continue;   // только код/стили
    if (partyOf(i.url, pageUrl) !== 'first') continue;    // только свои
    set.add(i.url.split('?')[0]);
  }
  return set;
}

// pages: [{ url, assets:Set }] → по каждому ассету на скольких страницах встретился.
// siteWide — на всех: кандидат «грузится везде», реальный рычаг для scope/lazy.
export function crossPageAssets(pages) {
  const count = new Map();
  for (const p of pages) for (const a of p.assets) count.set(a, (count.get(a) ?? 0) + 1);
  const total = pages.length;
  return [...count.entries()]
    .map(([url, n]) => ({ url, pages: n, total, siteWide: total > 1 && n === total }))
    .sort((a, b) => b.pages - a.pages);
}

const RUNTIME_NAMES = /^(livewire|flux|alpine|alpinejs|turbo|htmx|jquery|view|interactivity)$/i; // рантайм/ядро — не рычаг
const ENTRY_NAMES = /^(app|index|main|runtime|vendor|chunk|bundle|common)$/i; // ядро сборки — нужно везде
// Код платформы/ядра (WordPress core, чанки фреймворков) — не «случайная библиотека»,
// точечно не разгрузить. Напр. /wp-includes/blocks/navigation/view.min.js.
const CORE_PATH_RE = /\/wp-includes\/|\/wp-json\/|\/_next\/|\/_nuxt\/|\/bitrix\//i;

// Имя библиотеки из хешированного файла: swiper-W_Bt8lbQ.js → swiper,
// nouislider--DU6hECO.js → nouislider, flux.min.js → flux.
export function assetName(url) {
  let p; try { p = new URL(url).pathname; } catch { p = String(url); }
  const file = p.split('/').filter(Boolean).pop() || '';
  const base = file.replace(/\.(min\.)?(js|mjs|css)$/i, '');
  return base.replace(/[-.][A-Za-z0-9_]{6,}$/, '').replace(/[-.]+$/, '') || base;
}

// Доп. кандидаты на ленивую загрузку: свои vendor-библиотеки, что грузятся ВЕЗДЕ,
// но не ядро (app-бандл) и не рантайм фреймворка — именно их разумно грузить
// точечно (Swiper, noUiSlider, Tippy…). Даёт рычаги, которых нет в одностраничном.
export function lazyLoadCandidates(cross) {
  const out = [];
  const seen = new Set();
  for (const a of cross) {
    if (!a.siteWide || !/\.(js|mjs)(\?|$)/i.test(a.url)) continue;
    if (CORE_PATH_RE.test(a.url)) continue; // код ядра платформы — не кандидат
    const name = assetName(a.url);
    if (RUNTIME_NAMES.test(name) || ENTRY_NAMES.test(name) || seen.has(name)) continue;
    seen.add(name);
    out.push({ url: a.url.split('?')[0], name });
  }
  return out;
}

// Вплетаем кросс-страничный факт в фактшит: метим ресурсы карточек siteWide и
// кладём доп. кандидатов (что не попали ни в одну проблему). Числа/факты — код.
export function applyCrawl(factsheet, cross) {
  const siteWide = new Set(cross.filter((a) => a.siteWide).map((a) => a.url.split('?')[0]));
  const flagged = new Set();
  for (const p of factsheet.problems ?? []) {
    for (const r of p.topResources ?? []) {
      const base = r.url.split('?')[0];
      flagged.add(base);
      if (siteWide.has(base)) r.siteWide = true;
    }
  }
  const extraCandidates = lazyLoadCandidates(cross).filter((c) => !flagged.has(c.url));
  factsheet.crawl = { pages: cross[0]?.total ?? 0, extraCandidates };
  return factsheet;
}
