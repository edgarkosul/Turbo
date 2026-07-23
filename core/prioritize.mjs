// core/prioritize.mjs
//
// Этап 1.4 — приоритизация. Проблемы нормализатора агрегируем по группам (1.3),
// считаем impact = взвешенная сумма metricSavings и сортируем. «Быстрые победы» =
// impact выше медианы + низкий effort.
//
// Влияние на пользователя важнее «технической тяжести»: LCP/INP весят больше FCP.
// Коэффициенты вынесены в IMPACT_WEIGHTS — их придётся калибровать на этапе 1.7,
// поэтому они здесь, а не зашиты в формулу.

import { groupFor } from './groups.mjs';

export const IMPACT_WEIGHTS = {
  LCP: 1.0,   // очки за 1 мс экономии
  INP: 1.0,
  TBT: 0.5,   // лабораторный прокси интерактивности — слабее реального INP
  FCP: 0.3,   // первая отрисовка заметна, но LCP важнее
  CLS: 5000,  // CLS в безразмерных единицах (~0..0.5) → приводим к масштабу «мс»
};

// Вклад одного набора metricSavings в общий impact.
export function scoreSavings(savings) {
  let impact = 0;
  for (const [metric, ms] of Object.entries(savings ?? {})) {
    impact += (ms ?? 0) * (IMPACT_WEIGHTS[metric] ?? 0);
  }
  return impact;
}

function median(nums) {
  if (!nums.length) return 0;
  const s = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

// Топ-ресурсы по группе: объединяем, дедупим по url, берём тяжелейшие.
function mergeResources(problems, limit = 3) {
  const byUrl = new Map();
  for (const p of problems) {
    for (const r of p.topResources ?? []) {
      const prev = byUrl.get(r.url);
      const w = r.wastedBytes ?? r.wastedMs ?? r.totalBytes ?? 0;
      const pw = prev ? (prev.wastedBytes ?? prev.wastedMs ?? prev.totalBytes ?? 0) : -1;
      if (!prev || w > pw) byUrl.set(r.url, r);
    }
  }
  const weight = (r) => r.wastedBytes ?? r.wastedMs ?? r.totalBytes ?? 0;
  return [...byUrl.values()].sort((a, b) => weight(b) - weight(a)).slice(0, limit);
}

// Складывает разборы блокировки участников группы. null, если ни один аудит
// группы его не считал (у большинства групп рендер-блокировки нет вовсе).
function sumBlocking(members) {
  const parts = (members ?? []).map((m) => m.blockingBy).filter(Boolean);
  if (!parts.length) return null;
  return parts.reduce((acc, p) => ({
    css: acc.css + (p.css ?? 0),
    js: acc.js + (p.js ?? 0),
    other: acc.other + (p.other ?? 0),
  }), { css: 0, js: 0, other: 0 });
}

// problems[] (из extractFailedAudits) → отсортированные по impact группы.
export function prioritize(problems) {
  // 1) агрегируем по группе
  const groups = new Map();
  for (const p of problems ?? []) {
    const g = groupFor(p.id);
    const acc = groups.get(g.id) ?? {
      groupId: g.id, name: g.name, owner: g.owner, theme: g.theme, effort: g.effort,
      savings: {}, audits: [], members: [],
    };
    for (const [m, ms] of Object.entries(p.metricSavings ?? {})) {
      acc.savings[m] = (acc.savings[m] ?? 0) + (ms ?? 0);
    }
    acc.audits.push(p.id);
    acc.members.push(p);
    groups.set(g.id, acc);
  }

  // 2) считаем impact и производные признаки
  const scored = [...groups.values()].map((g) => ({
    groupId: g.groupId,
    name: g.name,
    owner: g.owner,
    theme: g.theme,
    effort: g.effort,
    impact: Math.round(scoreSavings(g.savings)),
    // ВНУТРЕННИЙ относительный ранг, НЕ показывать владельцу как «сэкономите X мс».
    // Это сумма модельных Lighthouse-savings по перекрывающимся метрикам (LCP и FCP
    // улучшает один и тот же фикс — сложение считает одну секунду дважды). Годится
    // только для сортировки/бакетов кэша, не для обещания wall-clock. Наружу показываем
    // измеренное состояние метрики (coreWebVitals), а не этот вымышленный дельта.
    estimatedSavingsMs: Math.round(['LCP', 'FCP', 'TBT', 'INP'].reduce((s, m) => s + (g.savings[m] ?? 0), 0)),
    affectedMetrics: Object.keys(g.savings).filter((m) => g.savings[m] > 0),
    isLcpRelated: (g.savings.LCP ?? 0) > 0,
    audits: g.audits,
    topResources: mergeResources(g.members),
    // Разбор блокировки по типам суммируем по всем аудитам группы (их два: новый
    // insight и классический). Нужен прозе, чтобы не советовать defer там, где
    // первую отрисовку держат стили, а не скрипты.
    blockingBy: sumBlocking(g.members),
  }));

  // 3) сортировка: по impact, при равенстве — LCP-связанные выше
  scored.sort((a, b) => (b.impact - a.impact) || (Number(b.isLcpRelated) - Number(a.isLcpRelated)));

  // 4) быстрые победы: заметный эффект при малых усилиях
  const med = median(scored.map((g) => g.impact));
  for (const g of scored) g.isQuickWin = g.effort === 'low' && g.impact > med;

  // 5) уровень влияния — ОТНОСИТЕЛЬНЫЙ, доля от сильнейшей проблемы этого сайта.
  // Абсолютных порогов у impact нет (это сумма модельных savings, см. выше), зато
  // «эта проблема весит почти как главная» — честное и понятное владельцу сравнение.
  const max = Math.max(0, ...scored.map((g) => g.impact));
  for (const g of scored) g.impactLevel = impactLevelOf(g.impact, max);

  return scored;
}

// Доля от максимума → high/medium/low. При нулевом максимуме (нет измеримой
// экономии) уровень не выдумываем — всё low.
export function impactLevelOf(impact, max) {
  if (!max || impact <= 0) return 'low';
  const share = impact / max;
  if (share >= 0.5) return 'high';
  if (share >= 0.15) return 'medium';
  return 'low';
}

// Потолок уровня по ИЗМЕРЕННОМУ состоянию метрик, на которые проблема влияет.
// Без него относительная доля врёт на хорошем сайте: главная из двух мелочей всё
// равно получает «Высокое влияние» (siteko.net, 91/100 — обе карточки «высокое»).
// Правило простое и проверяемое: «высокое» вправе носить только проблема, чья
// метрика реально провалена; при метрике в норме влияние небольшое по определению.
const RANK = { low: 0, medium: 1, high: 2 };
const CWV_KEY = { LCP: 'lcp', FCP: 'fcp', TBT: 'tbt', CLS: 'cls', INP: 'tbt' };

export function metricCeiling(affectedMetrics = [], coreWebVitals = {}) {
  const scores = affectedMetrics
    .map((m) => coreWebVitals?.[CWV_KEY[m] ?? '']?.score)
    .filter((s) => typeof s === 'number');
  if (!scores.length) return 'high';            // нечем ограничить — не занижаем
  const worst = Math.min(...scores);
  if (worst >= 0.9) return 'low';               // метрика в норме — это доводка
  if (worst >= 0.5) return 'medium';            // «средне» — точка роста, не пожар
  return 'high';
}

export function cappedImpactLevel(level, affectedMetrics, coreWebVitals) {
  const ceiling = metricCeiling(affectedMetrics, coreWebVitals);
  return RANK[level] <= RANK[ceiling] ? level : ceiling;
}
