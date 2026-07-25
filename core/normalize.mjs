// core/normalize.mjs
//
// Этап 1.2 — нормализатор аудитов Lighthouse/PSI.
// Вход: полный ответ PSI ЛИБО lhr (как и stack-detector).
// Выход: { url, lighthouseVersion, coreWebVitals, field, problems[] }.
//
// Замечание по факту (PSI, 2026-07): современный Lighthouse отдаёт аудиты
// нового поколения — «insights» (render-blocking-insight, lcp-discovery-insight,
// network-dependency-tree-insight …). Классических `largest-contentful-paint-element`
// и `critical-request-chains` из плана больше нет. Поэтому:
//   • «проблемы» = провальные аудиты со score<0.9, кроме самих метрик-исходов;
//   • связь с LCP берём из per-audit `metricSavings.LCP` (чистый сигнал влияния),
//     а не из пересечения ресурсов с LCP-элементом, как предполагал план 1.4.

import { partyOf, undisplayableFormat, UNDISPLAYABLE_IMAGE_MIME, kindOfUrl } from './resources.mjs';

// Аудиты-метрики (это исходы, а не «что чинить») — уходят в coreWebVitals, не в problems.
const METRIC_AUDITS = new Set([
  'largest-contentful-paint', 'first-contentful-paint', 'speed-index',
  'total-blocking-time', 'interactive', 'max-potential-fid',
  'cumulative-layout-shift',
]);

const SKIP_MODES = new Set(['informative', 'notApplicable', 'manual']);

function lhrOf(input) {
  return input?.lighthouseResult ?? input ?? {};
}

// Индекс метаданных ответа сервера из network-requests: url → факты, по которым
// код ПРОВЕРЯЕТ (уже webp? уже HTTP/2? реальный вес по проводу?), а не гадает.
function buildResourceIndex(lhr) {
  const items = lhr.audits?.['network-requests']?.details?.items;
  const index = new Map();
  if (!Array.isArray(items)) return index;
  for (const i of items) {
    if (typeof i?.url !== 'string' || index.has(i.url)) continue;
    index.set(i.url, {
      mimeType: i.mimeType ?? null,
      protocol: i.protocol ?? null,
      resourceType: i.resourceType ?? null,
      transferSize: i.transferSize ?? null,
      resourceSize: i.resourceSize ?? null,
    });
  }
  return index;
}

// Настоящий ли это адрес ресурса, а не инлайновый блок. Аудиты unminified-css и
// подобные для инлайновых <style>/<script> кладут в url НЕ путь, а сам текст правила
// (`.wpcf7 .screen-reader-response { position: absolute; …`) — и он утекал в «Какие
// файлы» как «(сторонний) файл» с обрывком CSS вместо имени (viewvision, карточка
// минификации). Файл — только то, что похоже на URL/путь; остальное инлайн, не ресурс.
const looksLikeResourceUrl = (u) => /^(?:https?:)?\/\//i.test(u) || /^\/[^/\s]/.test(u) || /^data:/i.test(u);

// Из details.items берём только записи с URL, сортируем по «весу» и режем топ-N.
// index — метаданные ответа сервера, подмешиваем к каждому ресурсу для проверок.
function topResources(audit, index, limit = 5) {
  const items = audit?.details?.items;
  if (!Array.isArray(items)) return [];
  const weight = (i) => i.wastedBytes ?? i.wastedMs ?? i.totalBytes ?? 0;
  return items
    .filter((i) => typeof i?.url === 'string' && looksLikeResourceUrl(i.url))
    .sort((a, b) => weight(b) - weight(a))
    .slice(0, limit)
    .map((i) => {
      const r = { url: i.url };
      if (i.totalBytes != null) r.totalBytes = i.totalBytes;
      if (i.wastedBytes != null) r.wastedBytes = i.wastedBytes;
      if (i.wastedMs != null) r.wastedMs = i.wastedMs;
      // Реальный срок браузерного кэша из cache-insight: код передаёт модели ФАКТ
      // (нет кэша / часы / дни / недели), чтобы проза не писала «хранятся очень
      // недолго» при недельном TTL (рецидив на culturaprof: 7 дней ≠ «недолго»).
      if (i.cacheLifetimeMs != null) r.cacheLifetimeMs = i.cacheLifetimeMs;
      const meta = index?.get(i.url);
      if (meta?.mimeType != null) r.mimeType = meta.mimeType;
      if (meta?.protocol != null) r.protocol = meta.protocol;
      if (meta?.transferSize != null) r.transferSize = meta.transferSize;
      // Факты из DOM-сниппета аудита: чтобы не советовать уже сделанное
      // (lazy/приоритет). Напр. image-delivery несёт сниппет <img …>.
      const snip = i.node?.snippet;
      if (snip) {
        if (/loading\s*=\s*["']?lazy/i.test(snip)) r.lazy = true;
        if (/fetchpriority\s*=\s*["']?high/i.test(snip)) r.priority = true;
      }
      return r;
    });
}

// Модерн-протокол? h2/h3 (варианты записи: 'h2', 'h3', 'http/2', 'HTTP/3').
function isModernProtocol(p) {
  return /h[23]\b|http\/[23]/i.test(String(p || ''));
}

// Картинки, которые браузер СКАЧАЛ, но показать не может (heic/heif/tiff/jxl).
// Почему вывод строгий, а не догадка: раз файл лежит в сетевом логе Lighthouse,
// его запросил сам Chrome при загрузке страницы. Значит это <img src>, а не
// <picture> с фолбэком (из <picture> Chrome неподдерживаемый source просто не
// берёт) и не ссылка на скачивание. То есть трафик потрачен, а на месте картинки
// у посетителя пусто — и в самом замере тоже: PSI гоняет Chrome.
// Считаем ТОЛЬКО свои файлы: чужой сервер владельцу не подчиняется.
// mimeType не требуем — Laravel-storage отдаёт .heic как application/octet-stream
// (intertooler.ru), так что расширение здесь надёжнее заголовка.
function undisplayableImages(items, pageUrl) {
  const out = [];
  const seen = new Set();
  for (const i of items) {
    if (typeof i?.url !== 'string' || seen.has(i.url)) continue;
    if (partyOf(i.url, pageUrl) !== 'first') continue;
    if (i.statusCode != null && i.statusCode >= 400) continue;   // не догрузилось — другая история
    const format = undisplayableFormat(i.url) ?? (UNDISPLAYABLE_IMAGE_MIME.test(i.mimeType || '')
      ? (i.mimeType.split('/')[1] || '').toLowerCase() : null);
    if (!format) continue;
    // Запрошен именно как картинка. Отсекает случай, когда такой файл тянет
    // скрипт себе в обработку (canvas, конвертер) — там он и не должен рисоваться.
    if (i.resourceType && !/image/i.test(i.resourceType)) continue;
    seen.add(i.url);
    out.push({ url: i.url, format, totalBytes: i.transferSize ?? i.resourceSize ?? null });
  }
  // Тяжелейшие вперёд: они же и главные пожиратели трафика впустую.
  return out.sort((a, b) => (b.totalBytes ?? 0) - (a.totalBytes ?? 0));
}

// Сайт уже на HTTP/2+? Смотрим ТОЛЬКО по СВОИМ ресурсам: чужие CDN (Google и т.п.)
// почти всегда на h2/h3 и маскировали бы origin на http/1.1 как «уже h2». Считаем
// по первой стороне, иначе совет «включите HTTP/2» ложно подавлялся бы.
function networkSummary(lhr, pageUrl) {
  const items = lhr.audits?.['network-requests']?.details?.items;
  if (!Array.isArray(items) || !items.length) return { http2: null, unrenderable: false, undisplayable: [] };

  // Признак «страница не отрендерилась»: PSI открыл документ (крупный HTML), но не
  // загрузил НИ ОДНОГО подресурса (стили/скрипты/картинки). Так выглядит блокировка
  // ресурсов — частая причина невалидный HTTPS-сертификат / mixed content. Тривиальный
  // 100/100 тогда меряет пустую страницу-заглушку, а не сайт. Родилось на калибровке
  // Joomla (sansanych-honda.ru): битый серт → PSI видит 1 запрос, perf 100.
  // Порог docBytes>4096 отсекает легитимно-минимальные самодостаточные страницы
  // (example.com — крошечный HTML без подресурсов, честные 100/100).
  const doc = items.find((i) => /document/i.test(i.resourceType || '')) || items[0];
  const subResources = items.filter((i) => i !== doc);
  const docBytes = doc?.resourceSize ?? 0;
  const unrenderable = subResources.length === 0 && docBytes > 4096;
  const undisplayable = undisplayableImages(items, pageUrl);

  const own = items.filter((i) => i?.protocol && i.url && partyOf(i.url, pageUrl) === 'first');
  if (!own.length) return { http2: null, unrenderable, undisplayable };
  const modern = own.filter((i) => isModernProtocol(i.protocol)).length;
  return { http2: modern / own.length >= 0.5, unrenderable, undisplayable };
}

// Некоторые аудиты (image-delivery-insight) несут DOM-узел — лучший доступный
// намёк на LCP-элемент в новой схеме.
// Узел лежит по-разному: у image-delivery-insight это item.node.snippet, у
// lcp-discovery/lcp-breakdown — сам item с type:'node', у старого
// largest-contentful-paint-element — на уровень глубже, внутри таблицы.
function nodeSnippet(audit) {
  const items = audit?.details?.items;
  if (!Array.isArray(items)) return null;

  const pick = (list) => {
    for (const i of list) {
      if (!i || typeof i !== 'object') continue;
      if (i.node?.snippet) return i.node.snippet;
      if (i.type === 'node' && i.snippet) return i.snippet;
      if (Array.isArray(i.items)) {
        const deeper = pick(i.items);
        if (deeper) return deeper;
      }
    }
    return null;
  };

  const snippet = pick(items);
  return snippet ? snippet.replace(/\s+/g, ' ').trim().slice(0, 200) : null;
}

// Аудиты рендер-блокировки: только у них имеет смысл разбирать, ЧТО именно
// держит первую отрисовку — стили или скрипты.
const RENDER_BLOCKING_AUDITS = new Set(['render-blocking-insight', 'render-blocking-resources']);

// Сколько миллисекунд блокировки приходится на стили, а сколько на скрипты.
// Считаем по ВСЕМ элементам аудита, а не по топ-3: на viewvision.ru в топ попадали
// и css, и js, поэтому качественный признак kinds (просто «в списке есть js»)
// разрешал советовать defer — а замер показал, что defer там ухудшает FCP на 1.4 с,
// потому что держит отрисовку именно CSS (74 КБ одним блокирующим файлом), и
// отложенный JS лишь отбирает у него полосу. Нужна доля, а не факт присутствия.
function blockingBreakdown(audit, index) {
  const items = audit?.details?.items;
  if (!Array.isArray(items)) return null;

  const by = { css: 0, js: 0, other: 0 };
  let seen = 0;
  for (const i of items) {
    if (typeof i?.url !== 'string') continue;
    const ms = i.wastedMs ?? 0;
    // Расширения в URL может не быть (/assets/app?v=3) — тогда спрашиваем mime из
    // индекса сетевых запросов, иначе ресурс уедет в 'other' и исказит вердикт.
    let kind = kindOfUrl(i.url);
    if (!kind) {
      const mime = index?.get(i.url)?.mimeType ?? '';
      if (/css/.test(mime)) kind = 'css';
      else if (/javascript|ecmascript/.test(mime)) kind = 'js';
    }
    // Последняя попытка — конкатенаторы вида /_static/??/path/style.min.css
    // (WordPress.com VIP): расширения на конце нет, mime в ужатой фикстуре тоже.
    // Тип берём, только если в строке встречается РОВНО один из двух — смешанный
    // бандл честнее оставить неопознанным, чем приписать половину не туда.
    if (!kind) {
      const hasCss = /\.css\b/.test(i.url);
      const hasJs = /\.js\b/.test(i.url);
      if (hasCss !== hasJs) kind = hasCss ? 'css' : 'js';
    }
    by[kind === 'css' || kind === 'js' ? kind : 'other'] += ms;
    seen++;
  }
  return seen ? by : null;
}

// Какой именно элемент оказался LCP — берём из ЛСP-аудитов, а не из первого
// попавшегося узла. Раньше lcpElement приходил из image-delivery-insight (первая
// проблема с DOM-узлом), и на viewvision.ru это был посторонний <img> из середины
// страницы, тогда как настоящий LCP — <div> с CSS-фоном от jarallax. Разница не
// косметическая: советы «повесьте fetchpriority=high на картинку» вешать не на что.
const LCP_ELEMENT_AUDITS = [
  'lcp-discovery-insight',
  'lcp-breakdown-insight',
  'largest-contentful-paint-element',
];

// 'img' — обычная <img>, к ней применимы fetchpriority/loading/srcset.
// 'background' — блок с CSS-фоном: атрибутов картинки у него нет, лечится
//                preload'ом фона и отказом от подстановки фона скриптом.
// 'text' — текстовый блок: грузить нечего, дело в шрифтах и блокирующем CSS.
function lcpElementKind(snippet) {
  if (!snippet) return null;
  if (/^<img[\s>]/i.test(snippet)) return 'img';
  if (/^<(video|picture|svg)[\s>]/i.test(snippet)) return 'img';
  // Тег решает раньше стиля: LCP у <p>/<h1> красит ТЕКСТ, даже если в inline-стиле
  // случайно оказался фон. На spbkayak.ru это вставленный из Word <p> со стилевым
  // мусором — он давал ложный 'background'.
  if (/^<(p|h[1-6]|span|li|a|blockquote|td|strong|em)[\s>]/i.test(snippet)) return 'text';
  // background-size/position без background-image — типовой слайдер-парallax
  // (jarallax на viewvision.ru): саму картинку подставляет скрипт, в разметке
  // остаётся только геометрия фона. Для советов это всё равно «блок с фоном».
  if (/background(-(image|size|position))?\s*:/i.test(snippet)) return 'background';
  return 'text';
}

export function lcpElement(A) {
  for (const id of LCP_ELEMENT_AUDITS) {
    const snippet = nodeSnippet(A?.[id]);
    if (snippet) return { snippet, kind: lcpElementKind(snippet) };
  }
  return { snippet: null, kind: null };
}

// document-latency-insight — не одна проблема, а ЧЕКЛИСТ из трёх независимых
// проверок первого запроса: редиректы, сжатие текста, скорость ответа сервера.
// Проваленный аудит целиком мы раньше звали «сервер отвечает медленно» — и на
// siteko.net это оказалось враньём: сервер отвечал за 3 мс, а провалила аудит
// единственная переадресация. Разбираем чеклист и заводим отдельную проблему на
// каждый проваленный пункт: у них разные причины и разные починки.
const LATENCY_CHECKS = [
  { key: 'noRedirects', id: 'document-latency:redirects', title: 'Переадресация перед показом страницы' },
  { key: 'usesCompression', id: 'document-latency:compression', title: 'HTML отдаётся без сжатия' },
  { key: 'serverResponseIsFast', id: 'document-latency:server', title: 'Сервер отвечает медленно' },
];

function splitDocumentLatency(audit) {
  const items = audit?.details?.items;
  if (!items || typeof items !== 'object') return null;   // старый Lighthouse — оставляем как есть
  const failed = LATENCY_CHECKS.filter((c) => items[c.key] && items[c.key].value === false);
  if (!failed.length) return null;

  // Экономию аудит даёт общей суммой, по пунктам не раскладывает. Делим поровну:
  // приписать все 200 мс «медленному серверу», который ответил за 3 мс, — хуже.
  const savings = {};
  for (const [k, v] of Object.entries(audit.metricSavings ?? {})) {
    if (v) savings[k] = Math.round(v / failed.length);
  }
  const debug = audit.details?.debugData ?? {};
  return failed.map((c) => ({
    id: c.id,
    title: c.title,
    score: audit.score,
    scoreDisplayMode: audit.scoreDisplayMode,
    metricSavings: savings,
    isLcpRelated: (savings.LCP ?? 0) > 0,
    // Наблюдённые факты пункта — чтобы проза не гадала о причине.
    numericValue: c.key === 'noRedirects' ? debug.redirectDuration ?? null
      : c.key === 'serverResponseIsFast' ? debug.serverResponseTime ?? null : null,
    numericUnit: 'millisecond',
    checkLabel: items[c.key]?.label ?? null,
    topResources: [],
    lcpNode: null,
    blockingBy: null,
  }));
}

// Адрес, который проверяли, и адрес, на котором замер закончился, различаются
// только www / http→https / слэшем? Тогда переадресация — АРТЕФАКТ ЗАМЕРА: её
// оплатили мы, вписав в форму неканонический адрес, а не посетитель из поиска.
// Родилось на siteko.net: карточка «сервер отвечает медленно» с «высоким влиянием»
// целиком держалась на редиректе siteko.net → www.siteko.net.
export function sameSiteRedirect(requestedUrl, finalUrl) {
  try {
    const a = new URL(requestedUrl), b = new URL(finalUrl);
    const host = (u) => u.hostname.replace(/^www\./i, '').toLowerCase();
    const path = (u) => u.pathname.replace(/\/+$/, '');
    return host(a) === host(b) && path(a) === path(b) && a.search === b.search;
  } catch { return false; }
}

function measurementFacts(lhr) {
  const requestedUrl = lhr.requestedUrl ?? null;
  const finalUrl = lhr.finalDisplayedUrl ?? lhr.finalUrl ?? null;
  const chain = lhr.audits?.redirects?.details?.items ?? [];
  const redirectMs = Math.round(lhr.audits?.redirects?.numericValue
    ?? lhr.audits?.['document-latency-insight']?.details?.debugData?.redirectDuration ?? 0);
  // Артефактом считаем только КОРОТКУЮ цепочку (проверенный адрес → канонический).
  // Длинная цепочка — реальная проблема сайта даже при том же домене.
  const redirectArtifact = !!requestedUrl && !!finalUrl && requestedUrl !== finalUrl
    && sameSiteRedirect(requestedUrl, finalUrl) && chain.length <= 2;
  return { requestedUrl, finalUrl, redirectArtifact, redirectMs };
}

// Только ненулевые экономии — это и есть сигнал влияния на метрики.
function metricSavings(audit) {
  const ms = audit?.metricSavings;
  if (!ms) return {};
  const out = {};
  for (const [k, v] of Object.entries(ms)) if (v) out[k] = v;
  return out;
}

export function extractFailedAudits(input) {
  const lhr = lhrOf(input);
  const A = lhr.audits ?? {};
  const index = buildResourceIndex(lhr);

  const problems = [];
  for (const [id, a] of Object.entries(A)) {
    if (a.score == null || a.score >= 0.9) continue;      // не провальный
    if (METRIC_AUDITS.has(id)) continue;                  // это метрика-исход
    if (SKIP_MODES.has(a.scoreDisplayMode)) continue;     // не actionable

    // Чеклист первого запроса разворачиваем в отдельные проблемы (см. выше).
    if (id === 'document-latency-insight') {
      const split = splitDocumentLatency(a);
      if (split) { problems.push(...split); continue; }
    }

    const savings = metricSavings(a);
    problems.push({
      id,
      title: a.title,
      score: a.score,
      scoreDisplayMode: a.scoreDisplayMode,
      metricSavings: savings,
      isLcpRelated: (savings.LCP ?? 0) > 0,
      numericValue: a.numericValue,
      numericUnit: a.numericUnit,
      topResources: topResources(a, index),
      lcpNode: nodeSnippet(a),
      blockingBy: RENDER_BLOCKING_AUDITS.has(id) ? blockingBreakdown(a, index) : null,
    });
  }

  const pageUrl = lhr.finalUrl ?? lhr.requestedUrl ?? '';
  const network = networkSummary(lhr, pageUrl);

  // Синтетическая проблема. У Lighthouse НЕТ аудита «формат, который браузер не
  // покажет»: он меряет скорость, а это дефект — картинки нет вовсе. Заводим её
  // сами из сетевого лога. metricSavings пустой намеренно: экономию никто не
  // мерил, а выдумать миллисекунды — нарушить главное правило проекта. Место в
  // отчёте ей даёт factsheet явным закреплением, а не вымышленной цифрой.
  if (network.undisplayable.length) {
    problems.push({
      id: 'image-format-unsupported',
      title: 'Картинки в формате, который браузеры не показывают',
      score: 0,
      scoreDisplayMode: 'binary',
      metricSavings: {},
      isLcpRelated: false,
      numericValue: network.undisplayable.reduce((s, r) => s + (r.totalBytes ?? 0), 0),
      numericUnit: 'byte',
      topResources: network.undisplayable.slice(0, 3),
      lcpNode: null,
      blockingBy: null,
    });
  }

  return {
    url: lhr.finalUrl ?? lhr.requestedUrl ?? input?.id ?? null,
    lighthouseVersion: lhr.lighthouseVersion ?? null,
    coreWebVitals: coreWebVitals(A),
    field: fieldMetrics(input),
    network,
    measurement: measurementFacts(lhr),
    problems,
  };
}

// Лабораторные метрики: значение + оценка + человекочитаемое.
function coreWebVitals(A) {
  const pick = (id) => {
    const a = A[id];
    if (!a) return null;
    return { value: a.numericValue ?? null, score: a.score ?? null, display: a.displayValue ?? null };
  };
  return {
    lcp: pick('largest-contentful-paint'),
    fcp: pick('first-contentful-paint'),
    cls: pick('cumulative-layout-shift'),
    tbt: pick('total-blocking-time'),      // лабораторный прокси для INP
    speedIndex: pick('speed-index'),
    tti: pick('interactive'),
  };
}

// Полевые данные CrUX (реальные пользователи) — если PSI их вернул.
function fieldMetrics(input) {
  const le = input?.loadingExperience;
  const metrics = le?.metrics;
  if (!metrics) return null;
  const pick = (key) => {
    const m = metrics[key];
    return m ? { p75: m.percentile ?? null, category: m.category ?? null } : null;
  };
  return {
    overall: le.overall_category ?? null,
    lcp: pick('LARGEST_CONTENTFUL_PAINT_MS'),
    inp: pick('INTERACTION_TO_NEXT_PAINT'),
    cls: pick('CUMULATIVE_LAYOUT_SHIFT_SCORE'),
    fcp: pick('FIRST_CONTENTFUL_PAINT_MS'),
    ttfb: pick('EXPERIMENTAL_TIME_TO_FIRST_BYTE'),
  };
}
