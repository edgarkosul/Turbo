// core/verdict.mjs
//
// Вердикт — честная рамка ДО списка проблем. Отвечает на вопрос «а сайт вообще
// медленный?» прежде чем сыпать рекомендациями. Родился на go/no-go: инструмент
// выдавал throttled-лабораторный результат (Slow 4G, 4× CPU) за реальный опыт и
// требовал «нужен разработчик» на уже быстром сайте — профи такому не верит.
//
// Три принципа:
//   1) НЕ путать лабораторный тест с реальностью. Нет поля CrUX → говорим прямо,
//      что оценка синтетическая, а не «ваш сайт медленный».
//   2) НЕ путать «внутренности аккуратные» (лёгкий JS, стабильная вёрстка) с «сайт
//      быстрый». Сайт на 60/100 с хорошим TBT/CLS, но медленным LCP/FCP — это НЕ
//      «крепко, микрооптимизации»: у него реальная проблема загрузки. Тон «крепко/
//      не срочно» отдаём только высокому скору, слабые метрики называем прямо.
//   3) Хвалить то, что уже хорошо, но не выдавать это за общую скорость.
//
// Шкала по общему скору Lighthouse (throttled mobile):
//   ≥90 fast «быстрый» · 80–89 solid «собран крепко» · 50–79 moderate «средняя
//   скорость, есть точки роста» · <50 slow «тормозит».

const STRENGTH = {
  tbt: 'лёгкий JS — браузер не подвисает',
  cls: 'стабильная вёрстка — ничего не прыгает',
  lcp: 'главный контент появляется быстро',
  fcp: 'быстрый первый показ',
};
const METRIC_LABEL = {
  lcp: 'главный контент (LCP)',
  fcp: 'первый показ (FCP)',
  tbt: 'отзывчивость на клики (TBT)',
  cls: 'стабильность вёрстки (CLS)',
};

export function scoreLevel(score) {
  if (score == null) return 'unknown';
  if (score >= 90) return 'fast';
  if (score >= 80) return 'solid';
  if (score >= 50) return 'moderate';
  return 'slow';
}

export function buildVerdict({ performanceScore = null, coreWebVitals = {}, field = null } = {}) {
  const scoreOf = (m) => coreWebVitals[m]?.score;
  const good = (m) => (scoreOf(m) ?? 0) >= 0.9;

  const strengths = ['tbt', 'cls', 'lcp', 'fcp'].filter(good).map((m) => STRENGTH[m]);
  // Слабые метрики (тянут вниз): score < 0.9. Их называем прямо в шапке.
  const weaknesses = ['lcp', 'fcp', 'tbt', 'cls'].filter((m) => scoreOf(m) != null && scoreOf(m) < 0.9).map((m) => METRIC_LABEL[m]);

  return {
    level: scoreLevel(performanceScore),
    score: performanceScore,
    hasField: !!field,
    // Внутренности аккуратны (лёгкий JS + стабильная вёрстка) — ФАКТ, но НЕ синоним
    // «сайт быстрый». Поведение «уже хороший» держим на level (fast/solid), не на нём.
    wellBuilt: good('tbt') && good('cls'),
    strengths,
    weaknesses,
  };
}

// «Уже хороший» сайт: тон «не срочно» и жёсткая фильтрация проблем — только для
// реально высокого скора, а не просто аккуратных внутренностей.
export function isGoodSite(verdict) {
  return verdict?.level === 'fast' || verdict?.level === 'solid';
}

// Человеческая шапка-вердикт для CLI/карточек. Возвращает массив строк.
export function verdictBanner(fs) {
  const v = fs.verdict ?? buildVerdict(fs);
  const lines = [];

  // 1) Условия теста — чтобы «4 секунды» не пугали владельца, у которого «моментально».
  lines.push('Тест PageSpeed: медленный мобильный (Slow 4G, throttled CPU) — не ваш опыт на быстром интернете.');

  // 2) Реальные пользователи или их отсутствие.
  lines.push(v.hasField
    ? `Реальные посетители (Chrome UX): ${fs.field.overall ?? '—'}.`
    : 'Данных о реальных посетителях нет (сайт не в базе Chrome UX) — всё ниже это лабораторная оценка, не факт.');

  // 3) Вердикт: тон строго по скору, слабые метрики называем прямо.
  const s = v.score != null ? `${v.score}/100` : '—';
  const strong = v.strengths.length ? ` Сильные стороны: ${v.strengths.join('; ')}.` : '';
  const weak = v.weaknesses.length ? ` На медленном мобильном проседает: ${v.weaknesses.join(', ')}.` : '';

  if (v.level === 'fast') {
    lines.push(`✅ Вердикт: сайт быстрый (${s}).${strong} Ниже — не проблемы, а тонкая доводка, если захочется.`);
  } else if (v.level === 'solid') {
    lines.push(`👍 Вердикт: сайт собран крепко (${s}).${strong} Ниже — микрооптимизации на медленном мобильном, не срочные проблемы.`);
  } else if (v.level === 'moderate') {
    const inside = v.strengths.length ? ` Внутри аккуратно: ${v.strengths.join('; ')}.` : '';
    lines.push(`Вердикт: средняя скорость (${s}).${inside}${weak} Это реальные точки роста, не мелочи — см. ниже.`);
  } else if (v.level === 'slow') {
    lines.push(`⚠️ Вердикт: на медленном мобильном сайт тормозит (${s}).${weak} Ниже — что бьёт по скорости сильнее всего.`);
  } else {
    lines.push('Оценка скорости недоступна.');
  }
  return lines;
}
