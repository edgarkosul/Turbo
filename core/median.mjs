// core/median.mjs
//
// Медиана из N прогонов PSI. Одиночный throttled-прогон Lighthouse шумит на ±20
// пунктов (Google Fonts в LCP-пути раскачивает LCP на секунды), поэтому before/
// after-цикл по одному прогону недостоверен — не отличить «правка помогла» от
// «прогону повезло». Гасим медианой.
//
// Стратегия: НЕ синтезируем метрики по-полю (получился бы «франкенштейн», где
// аудиты не совпадают с числами), а ВЫБИРАЕМ прогон с медианным общим скором —
// его метрики, проблемы и ресурсы согласованы между собой. Так делает Lighthouse CI.

export function perfScore(psi) {
  const s = (psi?.lighthouseResult ?? psi)?.categories?.performance?.score;
  return typeof s === 'number' ? s : null;
}

// runs: массив PSI-объектов. scoreOf — как достать общий скор (0..1).
// Возвращает { median: <psi>, scores: number[0..100 отсортированы], medianScore }.
export function pickMedianRun(runs, scoreOf = perfScore) {
  const scored = runs
    .map((r) => ({ r, s: scoreOf(r) }))
    .filter((x) => x.s != null)
    .sort((a, b) => a.s - b.s);

  if (!scored.length) {
    return { median: runs[0] ?? null, scores: [], medianScore: null };
  }
  const mid = Math.floor((scored.length - 1) / 2); // нижний из двух средних при чётном N
  return {
    median: scored[mid].r,
    scores: scored.map((x) => Math.round(x.s * 100)),
    medianScore: Math.round(scored[mid].s * 100),
  };
}
