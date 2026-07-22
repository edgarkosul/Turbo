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
  lcp: 'появление основного содержимого (LCP)',
  fcp: 'первый показ (FCP)',
  tbt: 'отзывчивость на клики (TBT)',
  cls: 'стабильность вёрстки (CLS)',
};

// Русские имена метрик для отчёта владельцу: сначала смысл, аббревиатура — вторым.
export const METRIC_RU = {
  LCP: 'Появление основного содержимого',
  FCP: 'Первый показ',
  TBT: 'Отзывчивость на действия',
  CLS: 'Стабильность вёрстки',
  INP: 'Реакция на нажатия',
};

// Оценка реальных посетителей (CrUX) словами — «AVERAGE» владельцу ничего не говорит.
const FIELD_RU = {
  FAST: 'быстро',
  AVERAGE: 'средняя скорость',
  SLOW: 'медленно',
};
export const fieldWord = (overall) => FIELD_RU[String(overall).toUpperCase()] ?? null;

export function scoreLevel(score) {
  if (score == null) return 'unknown';
  if (score >= 90) return 'fast';
  if (score >= 80) return 'solid';
  if (score >= 50) return 'moderate';
  return 'slow';
}

export function buildVerdict({ performanceScore = null, coreWebVitals = {}, field = null, unreliable = false } = {}) {
  const scoreOf = (m) => coreWebVitals[m]?.score;
  const good = (m) => (scoreOf(m) ?? 0) >= 0.9;

  const strengths = ['tbt', 'cls', 'lcp', 'fcp'].filter(good).map((m) => STRENGTH[m]);
  // Слабые метрики (тянут вниз): score < 0.9. Их называем прямо в шапке.
  const weaknesses = ['lcp', 'fcp', 'tbt', 'cls'].filter((m) => scoreOf(m) != null && scoreOf(m) < 0.9).map((m) => METRIC_LABEL[m]);

  return {
    level: scoreLevel(performanceScore),
    score: performanceScore,
    hasField: !!field,
    // Измерение недостоверно (страница не отрендерилась — ресурсы заблокированы,
    // вероятен битый HTTPS-серт). Скор здесь артефакт, хвалить и «не срочно» нельзя.
    unreliable: unreliable === true,
    // Внутренности аккуратны (лёгкий JS + стабильная вёрстка) — ФАКТ, но НЕ синоним
    // «сайт быстрый». Поведение «уже хороший» держим на level (fast/solid), не на нём.
    wellBuilt: good('tbt') && good('cls'),
    strengths,
    weaknesses,
  };
}

// «Уже хороший» сайт: тон «не срочно» и жёсткая фильтрация проблем — только для
// реально высокого скора, а не просто аккуратных внутренностей. Недостоверное
// измерение (unreliable) «хорошим» не считается — там нечего хвалить.
export function isGoodSite(verdict) {
  if (verdict?.unreliable) return false;
  return verdict?.level === 'fast' || verdict?.level === 'solid';
}

// Человеческая шапка-вердикт для CLI/карточек. Возвращает массив строк.
export function verdictBanner(fs) {
  const v = fs.verdict ?? buildVerdict(fs);
  const lines = [];

  // 0) Измерение недостоверно: страница не отрендерилась (0 подресурсов при крупном
  // HTML). Скор — артефакт заглушки, а не сайта. Не показываем ни балл, ни похвалу —
  // называем вероятную причину и что проверить. Всё остальное ниже опускаем.
  if (v.unreliable) {
    return [
      '⚠️ Не удалось достоверно измерить сайт: браузер открыл страницу, но не подгрузил ни одного ресурса (стили, скрипты, картинки).',
      'Частая причина — невалидный HTTPS-сертификат (не совпадает с доменом) или блокировка запроса. Оценка скорости здесь недоказательна.',
      'Что проверить: открывается ли сайт по https без предупреждения браузера и совпадает ли SSL-сертификат с доменом.',
    ];
  }

  // 1) Сначала — диагноз. Владелец должен понять «нормально или нет» раньше, чем
  // прочитает про методику: методика — это то, КАК мерили, а не результат.
  // Значки-эмодзи здесь не ставим: они добавляют тревоги, а не понимания.
  const s = v.score != null ? `${v.score}/100` : '—';
  const strong = v.strengths.length ? ` Сильные стороны: ${v.strengths.join('; ')}.` : '';
  const weak = v.weaknesses.length ? ` На медленном мобильном проседает: ${v.weaknesses.join(', ')}.` : '';

  if (v.level === 'fast') {
    lines.push(`Вердикт: сайт быстрый (${s}).${strong} Ниже — не проблемы, а тонкая доводка, если захочется.`);
  } else if (v.level === 'solid') {
    lines.push(`Вердикт: сайт собран крепко (${s}).${strong} Ниже — микрооптимизации на медленном мобильном, не срочные проблемы.`);
  } else if (v.level === 'moderate') {
    const inside = v.strengths.length ? ` Внутри аккуратно: ${v.strengths.join('; ')}.` : '';
    lines.push(`Вердикт: средняя скорость (${s}).${inside}${weak} Это реальные точки роста, не мелочи — см. ниже.`);
  } else if (v.level === 'slow') {
    lines.push(`Вердикт: на медленном мобильном сайт тормозит (${s}).${weak} Ниже — что бьёт по скорости сильнее всего.`);
  } else {
    lines.push('Оценка скорости недоступна.');
  }

  // 2) Условия теста — чтобы «4 секунды» не пугали владельца, у которого «моментально».
  lines.push('Проверка идёт в нарочно сложных условиях: небыстрый смартфон и мобильный интернет (Slow 4G). На вашем устройстве скорость может отличаться.');

  // 3) Реальные пользователи или их отсутствие.
  const word = v.hasField ? fieldWord(fs.field?.overall) : null;
  lines.push(v.hasField
    ? `Реальные посетители (данные Chrome): ${word ?? fs.field?.overall ?? '—'}.`
    : 'Данных о реальных посетителях нет (сайт не в базе Chrome UX) — всё ниже это лабораторная оценка, не факт.');

  return lines;
}

// Шапка первого экрана для веб-UI: диагноз человеческим языком + последствие,
// выраженное ИЗМЕРЕННЫМ временем появления содержимого (не выдуманной дельтой).
// Числа берём из coreWebVitals — код, не модель.
const HEADLINE = {
  fast: 'Сайт загружается быстро',
  solid: 'Сайт загружается хорошо',
  moderate: 'На мобильных сайт заметно задумывается',
  slow: 'На мобильных сайт может загружаться медленно',
  unknown: 'Оценить скорость не удалось',
};

// «7.8 s» / «390 ms» → «7,8 с» / «390 мс».
export function ruDisplay(display) {
  if (!display) return null;
  return String(display)
    .replace(/ /g, ' ')
    .replace(/(\d)\.(\d)/, '$1,$2')
    .replace(/\bms\b/, 'мс')
    .replace(/\bs\b/, 'с');
}

export function buildHeadline(fs, cardsCount = fs.problems?.length ?? 0) {
  const v = fs.verdict ?? buildVerdict(fs);
  if (v.unreliable) {
    return {
      level: 'unknown', title: 'Не удалось достоверно измерить сайт', score: null,
      lcp: null, consequence: null, urgency: 'unknown', problems: 0, top: 0, note: null,
    };
  }

  // Срочность — из ВЕРДИКТА, а не из отдельной метрики. Иначе шапка спорит сама с
  // собой: «Сайт загружается хорошо» и тут же «посетители могут уйти, не дождавшись»
  // (siteko.net, 91/100 при LCP 3,1 с). На хорошем сайте всё ниже — точки роста.
  const urgency = isGoodSite(v) ? 'growth' : 'urgent';
  const lcp = ruDisplay(fs.coreWebVitals?.lcp?.display);
  const lcpGood = (fs.coreWebVitals?.lcp?.score ?? 0) >= 0.9;

  let consequence = null;
  if (lcp && lcpGood) {
    consequence = `В проверке основное содержимое страницы появилось примерно через ${lcp} — даже на медленном мобильном это быстро.`;
  } else if (lcp && urgency === 'growth') {
    consequence = `В проверке основное содержимое страницы появилось примерно через ${lcp}. Для медленного мобильного это нормальный результат — запас есть, но ничего не горит.`;
  } else if (lcp) {
    consequence = `В проверке основное содержимое страницы появилось примерно через ${lcp}. Часть посетителей может закрыть сайт, не дождавшись загрузки.`;
  }

  // Примечание к замеру: проверяли неканонический адрес, и переадресацию на него
  // Lighthouse записал в задержку. Это про способ проверки, не про сайт.
  const m = fs.measurement;
  const note = m?.redirectArtifact
    ? `Проверяли адрес ${m.requestedUrl}, он переадресует на ${m.finalUrl}. Переадресация добавила к замеру около ${m.redirectMs} мс — посетители, приходящие сразу на ${m.finalUrl}, этой задержки не платят.`
    : null;

  return {
    level: v.level,
    title: HEADLINE[v.level] ?? HEADLINE.unknown,
    score: v.score,
    lcp,
    consequence,
    urgency,
    note,
    problems: cardsCount,
    top: Math.min(3, cardsCount),
  };
}
