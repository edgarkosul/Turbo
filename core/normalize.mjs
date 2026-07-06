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

// Из details.items берём только записи с URL, сортируем по «весу» и режем топ-N.
function topResources(audit, limit = 5) {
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
      return r;
    });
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
      topResources: topResources(a),
      lcpNode: nodeSnippet(a),
    });
  }

  return {
    url: lhr.finalUrl ?? lhr.requestedUrl ?? input?.id ?? null,
    lighthouseVersion: lhr.lighthouseVersion ?? null,
    coreWebVitals: coreWebVitals(A),
    field: fieldMetrics(input),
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
