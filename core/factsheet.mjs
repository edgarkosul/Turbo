// core/factsheet.mjs
//
// Этап 1.6 — сборка фактшита: нормализатор (1.2) + детектор стека (1.5) +
// приоритизация (1.4) → компактный факт-объект, который дальше уйдёт в промпт
// Claude (этап 2). Контроль размера: топ-12 проблем, топ-3 ресурса на проблему.
//
// Ключевой принцип проекта: числа считает КОД. В фактшите только факты и числа
// из Lighthouse — модель их переформулирует, но не выдумывает.

import { extractFailedAudits } from './normalize.mjs';
import { stackForFactsheet } from './stack-detector.mjs';
import { prioritize } from './prioritize.mjs';
import { buildVerdict } from './verdict.mjs';
import { classifyResources } from './resources.mjs';

// Группы, где действие требует доступа к серверу/заголовкам: для файлов на чужих
// доменах (аналитика, реклама, CDN сервисов) это невыполнимо — владелец не
// управляет их сервером. Такую проблему выкидываем, чтобы не давать ложных задач.
const DROP_IF_ALL_THIRD_PARTY = new Set(['caching', 'server-response']);

export const FACTSHEET_VERSION = 1;
const MAX_PROBLEMS = 12;

export function buildFactsheet(input) {
  const base = extractFailedAudits(input);
  const { detectedStack, stackConfidence } = stackForFactsheet(input);
  const ranked = prioritize(base.problems);

  // Общая оценка производительности (0..100) — основа вердикта «медленный ли сайт».
  const lhr = input?.lighthouseResult ?? input ?? {};
  const rawScore = lhr.categories?.performance?.score;
  const performanceScore = rawScore == null ? null : Math.round(rawScore * 100);

  // LCP-элемент в новой схеме Lighthouse — из DOM-узла картиночного инсайта.
  const lcpElement = base.problems.find((p) => p.lcpNode)?.lcpNode ?? null;

  // Отсекаем невыполнимое: «настройте кэш/сервер» по проблемам, где все ресурсы
  // сторонние (напр. кэш скрипта Яндекс.Метрики — это сервер Яндекса, не ваш).
  const actionable = ranked.filter((g) => {
    if (!DROP_IF_ALL_THIRD_PARTY.has(g.groupId)) return true;
    return !classifyResources(g.topResources, base.url).allThirdParty;
  });

  const problems = actionable.slice(0, MAX_PROBLEMS).map((g) => ({
    groupId: g.groupId,
    title: g.name,
    estimatedSavingsMs: g.estimatedSavingsMs,
    affectedMetrics: g.affectedMetrics,
    isLcpRelated: g.isLcpRelated,
    isQuickWin: g.isQuickWin,
    effort: g.effort,
    topResources: g.topResources,   // уже ≤3
  }));

  const verdict = buildVerdict({ performanceScore, coreWebVitals: base.coreWebVitals, field: base.field });

  return {
    version: FACTSHEET_VERSION,
    url: base.url,
    detectedStack,
    stackConfidence,
    performanceScore,
    verdict,
    lcpElement,
    coreWebVitals: base.coreWebVitals,
    field: base.field,
    problems,
  };
}

// Лёгкая валидация схемы фактшита без внешних зависимостей.
// Возвращает { ok, errors[] }.
export function validateFactsheet(fs) {
  const errors = [];
  const req = (cond, msg) => { if (!cond) errors.push(msg); };
  const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);

  req(isObj(fs), 'фактшит не объект');
  if (!isObj(fs)) return { ok: false, errors };

  req(fs.version === FACTSHEET_VERSION, `version должен быть ${FACTSHEET_VERSION}`);
  req(typeof fs.url === 'string' || fs.url === null, 'url: строка или null');
  req(Array.isArray(fs.detectedStack), 'detectedStack: массив');
  req(['high', 'medium', 'low', 'none'].includes(fs.stackConfidence), 'stackConfidence: high|medium|low|none');
  req(fs.performanceScore === null || typeof fs.performanceScore === 'number', 'performanceScore: число или null');
  req(isObj(fs.verdict) && typeof fs.verdict.level === 'string', 'verdict: объект с level');
  req(fs.lcpElement === null || typeof fs.lcpElement === 'string', 'lcpElement: строка или null');
  req(isObj(fs.coreWebVitals), 'coreWebVitals: объект');
  req(Array.isArray(fs.problems), 'problems: массив');
  req((fs.problems?.length ?? 0) <= MAX_PROBLEMS, `problems: не больше ${MAX_PROBLEMS}`);

  for (const [i, p] of (fs.problems ?? []).entries()) {
    const at = `problems[${i}]`;
    req(typeof p.groupId === 'string', `${at}.groupId: строка`);
    req(typeof p.title === 'string' && p.title.length > 0, `${at}.title: непустая строка`);
    req(typeof p.estimatedSavingsMs === 'number', `${at}.estimatedSavingsMs: число`);
    req(Array.isArray(p.affectedMetrics), `${at}.affectedMetrics: массив`);
    req(typeof p.isLcpRelated === 'boolean', `${at}.isLcpRelated: boolean`);
    req(['low', 'medium', 'high'].includes(p.effort), `${at}.effort: low|medium|high`);
    req(Array.isArray(p.topResources) && p.topResources.length <= 3, `${at}.topResources: массив ≤3`);
    for (const [j, r] of (p.topResources ?? []).entries()) {
      req(typeof r.url === 'string', `${at}.topResources[${j}].url: строка`);
    }
  }

  return { ok: errors.length === 0, errors };
}
