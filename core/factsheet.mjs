// core/factsheet.mjs
//
// Этап 1.6 — сборка фактшита: нормализатор (1.2) + детектор стека (1.5) +
// приоритизация (1.4) → компактный факт-объект, который дальше уйдёт в промпт
// Claude (этап 2). Контроль размера: топ-12 проблем, топ-3 ресурса на проблему.
//
// Ключевой принцип проекта: числа считает КОД. В фактшите только факты и числа
// из Lighthouse — модель их переформулирует, но не выдумывает.

import { extractFailedAudits, lcpElement as lcpElementOf } from './normalize.mjs';
import { stackForFactsheet } from './stack-detector.mjs';
import { prioritize, impactLevelOf, cappedImpactLevel } from './prioritize.mjs';
import { buildVerdict } from './verdict.mjs';
import { filterActionableProblems, pruneGroupResources } from './relevance.mjs';
import { cacheTtlOf } from './resources.mjs';
import { CACHING_OWNER_BY_TTL, DEFECT_GROUPS } from './groups.mjs';
import { visualProblems } from './visual.mjs';

export const FACTSHEET_VERSION = 1;
const MAX_PROBLEMS = 12;

// Заголовок карточки. Обычно берётся из GROUPS как есть; у группы «кэш» подбирается
// по измеренному сроку хранения, чтобы шапка не утверждала того, что тело обязано
// опровергать.
function ownerHeadline(group, pageUrl) {
  if (group.groupId !== 'caching') return group.owner;
  const ttl = cacheTtlOf(group.topResources, pageUrl);
  return CACHING_OWNER_BY_TTL[ttl] ?? group.owner;
}

// input — ответ PSI. visual — необязательный замер живого браузера
// (scripts/visual-probe.mjs): PSI не видит ни заставок, ни непроявившихся блоков,
// поэтому этот сигнал приходит отдельным источником. Без него всё работает как
// раньше — фактшит просто не получает двух дефектных групп.
export function buildFactsheet(input, { visual = null } = {}) {
  const base = extractFailedAudits(input);
  const { detectedStack, stackConfidence } = stackForFactsheet(input);
  const ranked = prioritize([...base.problems, ...visualProblems(visual)]);

  // Общая оценка производительности (0..100) — основа вердикта «медленный ли сайт».
  const lhr = input?.lighthouseResult ?? input ?? {};
  const rawScore = lhr.categories?.performance?.score;
  const performanceScore = rawScore == null ? null : Math.round(rawScore * 100);

  // LCP-элемент — из LCP-аудитов, а не из первой попавшейся проблемы с DOM-узлом:
  // от его типа (<img> или блок с CSS-фоном) зависит, применимы ли вообще советы
  // про fetchpriority/loading. Подробности — в lcpElement() нормализатора.
  const { snippet: lcpElementSnippet, kind: lcpElementKind } = lcpElementOf(lhr.audits ?? {});

  const verdict = buildVerdict({
    performanceScore, coreWebVitals: base.coreWebVitals, field: base.field,
    unreliable: base.network?.unrenderable === true,
  });

  // Чистим состав картиночных проблем (убираем уже-webp / почти оптимальные),
  // затем отсеиваем нерелевантное для этого сайта (чужие серверы, ложный «главный
  // поток» при здоровом TBT, общий шум без рычага на уже быстром сайте).
  const cleaned = ranked.map((g) => ({ ...g, topResources: pruneGroupResources(g) }));
  const actionable = filterActionableProblems(cleaned, {
    url: base.url, coreWebVitals: base.coreWebVitals, verdict, measurement: base.measurement,
  });

  // Дефекты вперёд оптимизаций. Сортировка по impact — это ранжирование ЭКОНОМИИ,
  // а у «картинка не отображается» или «вместо страницы заставка» экономии нет по
  // построению (нет аудита — нет savings), поэтому они встали бы последними. Для
  // владельца же это сильнейшие находки отчёта: посетитель смотрит на пустое место
  // или на спиннер, а мегабайты всё равно скачаны.
  // Закрепляем явно, а не подгоняя вымышленную цифру ради нужного места.
  const ordered = [
    ...actionable.filter((g) => DEFECT_GROUPS.has(g.groupId)),
    ...actionable.filter((g) => !DEFECT_GROUPS.has(g.groupId)),
  ];

  // Уровень влияния пересчитываем по ОСТАВШИМСЯ проблемам: если сильнейшую отсеяли
  // как нерелевантную, «высокое» должно достаться новой главной, а не исчезнуть.
  const kept = ordered.slice(0, MAX_PROBLEMS);
  const maxImpact = Math.max(0, ...kept.map((g) => g.impact ?? 0));

  const problems = kept.map((g) => ({
    groupId: g.groupId,
    title: g.name,          // техническая формулировка (CLI, логи, вход модели)
    // Заголовок для владельца — он и попадает в карточку. У кэша он зависит от
    // измеренного срока хранения: см. CACHING_OWNER_BY_TTL.
    owner: ownerHeadline(g, base.url),
    theme: g.theme,         // тематическое направление для группировки в UI
    // Относительный ранг, ограниченный измеренным состоянием метрик: «высокое
    // влияние» вправе носить только проблема с реально проваленной метрикой.
    // Исключение — дефекты: их влияние не в метриках (их никто не считал), а в
    // том, что содержимого не видно, а трафик всё равно потрачен. Формула дала бы
    // 'low' из-за нулевого impact — для веб-UI это было бы прямым враньём.
    impactLevel: DEFECT_GROUPS.has(g.groupId) ? 'high'
      : cappedImpactLevel(impactLevelOf(g.impact ?? 0, maxImpact), g.affectedMetrics, base.coreWebVitals),
    estimatedSavingsMs: g.estimatedSavingsMs,
    affectedMetrics: g.affectedMetrics,
    isLcpRelated: g.isLcpRelated,
    isQuickWin: g.isQuickWin,
    effort: g.effort,
    blockingBy: g.blockingBy,       // мс блокировки по типам: стили против скриптов
    topResources: g.topResources,   // уже ≤3, картинки уже почищены
  }));

  return {
    version: FACTSHEET_VERSION,
    url: base.url,
    detectedStack,
    stackConfidence,
    performanceScore,
    verdict,
    lcpElement: lcpElementSnippet,
    lcpElementKind,
    coreWebVitals: base.coreWebVitals,
    field: base.field,
    network: base.network,
    // Факты о самом замере: какой адрес проверяли, куда он привёл и был ли редирект
    // артефактом проверки (см. sameSiteRedirect) — это примечание к отчёту, а не
    // проблема сайта.
    measurement: base.measurement,
    // Замер живого браузера, если он проводился: миллисекунды и конкретные блоки.
    // Числа отсюда печатает КОД (visualReportLines) — в промпт они не идут.
    visual: visual ?? null,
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
  req(fs.lcpElementKind === null || ['img', 'background', 'text'].includes(fs.lcpElementKind),
    'lcpElementKind: img|background|text|null');
  req(isObj(fs.coreWebVitals), 'coreWebVitals: объект');
  req(fs.visual === null || isObj(fs.visual), 'visual: объект или null');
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
