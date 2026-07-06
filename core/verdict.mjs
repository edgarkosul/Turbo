// core/verdict.mjs
//
// Вердикт — честная рамка ДО списка проблем. Отвечает на вопрос «а сайт вообще
// медленный?» прежде чем сыпать рекомендациями. Родился на go/no-go: инструмент
// выдавал throttled-лабораторный результат (Slow 4G, 4× CPU) за реальный опыт и
// требовал «нужен разработчик» на уже быстром сайте — профи такому не верит.
//
// Два принципа:
//   1) НЕ путать лабораторный тест с реальностью. Если поля CrUX нет — говорим
//      прямо, что оценка синтетическая, а не «ваш сайт медленный».
//   2) Хвалить то, что уже хорошо (лёгкий JS, стабильная вёрстка), и понижать
//      тон для крепко собранных сайтов — у них проблемы это микрооптимизации.

export function buildVerdict({ performanceScore = null, coreWebVitals = {}, field = null } = {}) {
  const good = (m) => (coreWebVitals[m]?.score ?? 0) >= 0.9;

  const strengths = [];
  if (good('tbt')) strengths.push('лёгкий JS — браузер не подвисает');
  if (good('cls')) strengths.push('стабильная вёрстка — ничего не прыгает');
  if (good('lcp')) strengths.push('главный контент появляется быстро');
  if (good('fcp')) strengths.push('быстрый первый показ');

  // Крепко собран: лёгкий и стабильный, даже если LCP проседает под throttle.
  const wellBuilt = good('tbt') && good('cls');

  let level;
  if (performanceScore == null) level = 'unknown';
  else if (performanceScore >= 90) level = 'fast';
  else if (performanceScore >= 50) level = 'moderate';
  else level = 'slow';

  return { level, score: performanceScore, hasField: !!field, wellBuilt, strengths };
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

  // 3) Собственно вердикт + похвала.
  const s = v.score != null ? `${v.score}/100` : '—';
  const praise = v.strengths.length ? ` Сильные стороны: ${v.strengths.join('; ')}.` : '';
  if (v.level === 'fast') {
    lines.push(`✅ Вердикт: сайт быстрый (${s}).${praise} Ниже — не проблемы, а тонкая доводка, если захочется.`);
  } else if (v.level === 'moderate' && v.wellBuilt) {
    lines.push(`👍 Вердикт: сайт собран крепко (${s}).${praise} То, что ниже, ощутимо только на медленном мобильном; на быстром соединении разница почти незаметна — это микрооптимизации, не срочные проблемы.`);
  } else if (v.level === 'moderate') {
    lines.push(`Вердикт: средняя скорость (${s}).${praise} Есть что улучшить — см. ниже.`);
  } else if (v.level === 'slow') {
    lines.push(`⚠️ Вердикт: на медленном мобильном сайт тормозит (${s}).${praise} Ниже — что бьёт по скорости сильнее всего.`);
  } else {
    lines.push('Оценка скорости недоступна.');
  }
  return lines;
}
