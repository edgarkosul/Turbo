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

import { partyOf } from './resources.mjs';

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

// Из details.items берём только записи с URL, сортируем по «весу» и режем топ-N.
// index — метаданные ответа сервера, подмешиваем к каждому ресурсу для проверок.
function topResources(audit, index, limit = 5) {
  const items = audit?.details?.items;
  if (!Array.isArray(items)) return [];
  const weight = (i) => i.wastedBytes ?? i.wastedMs ?? i.totalBytes ?? 0;
  return items
    .filter((i) => typeof i?.url === 'string')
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

// Сайт уже на HTTP/2+? Смотрим ТОЛЬКО по СВОИМ ресурсам: чужие CDN (Google и т.п.)
// почти всегда на h2/h3 и маскировали бы origin на http/1.1 как «уже h2». Считаем
// по первой стороне, иначе совет «включите HTTP/2» ложно подавлялся бы.
function networkSummary(lhr, pageUrl) {
  const items = lhr.audits?.['network-requests']?.details?.items;
  if (!Array.isArray(items) || !items.length) return { http2: null, unrenderable: false };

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

  const own = items.filter((i) => i?.protocol && i.url && partyOf(i.url, pageUrl) === 'first');
  if (!own.length) return { http2: null, unrenderable };
  const modern = own.filter((i) => isModernProtocol(i.protocol)).length;
  return { http2: modern / own.length >= 0.5, unrenderable };
}

// Некоторые аудиты (image-delivery-insight) несут DOM-узел — лучший доступный
// намёк на LCP-элемент в новой схеме.
function nodeSnippet(audit) {
  const items = audit?.details?.items;
  if (!Array.isArray(items)) return null;
  const withNode = items.find((i) => i?.node?.snippet);
  return withNode ? withNode.node.snippet.replace(/\s+/g, ' ').trim().slice(0, 200) : null;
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
    });
  }

  return {
    url: lhr.finalUrl ?? lhr.requestedUrl ?? input?.id ?? null,
    lighthouseVersion: lhr.lighthouseVersion ?? null,
    coreWebVitals: coreWebVitals(A),
    field: fieldMetrics(input),
    network: networkSummary(lhr, lhr.finalUrl ?? lhr.requestedUrl ?? ''),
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
