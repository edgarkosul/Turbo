// scripts/slim-psi.mjs
//
// Ужимание ответа PSI до того, что реально нужно пайплайну анализа.
// Выкидываем презентационные тяжести (скриншоты, тримап) и оставляем от
// network-requests только url (детектору стека больше ничего не нужно).
// Аналитические данные аудитов и полевые метрики CrUX сохраняются полностью.

// Аудиты чисто презентационные/отладочные — в анализе не участвуют.
const DROP_AUDITS = [
  'screenshot-thumbnails', 'final-screenshot', 'full-page-screenshot',
  'script-treemap-data', 'main-thread-tasks', 'user-timings',
];

export function slimPsi(data) {
  const d = structuredClone(data);
  delete d.originLoadingExperience;   // нам нужен page-level loadingExperience, не origin
  delete d.captchaResult;

  const lhr = d.lighthouseResult;
  if (lhr) {
    delete lhr.fullPageScreenshot;    // base64-скриншот всей страницы
    delete lhr.i18n;
    delete lhr.timing;
    for (const id of DROP_AUDITS) delete lhr.audits?.[id];

    // network-requests нужен детектору стека только ради url.
    const nr = lhr.audits?.['network-requests'];
    const items = nr?.details?.items;
    if (Array.isArray(items)) {
      nr.details.items = items
        .filter((i) => typeof i?.url === 'string')
        .map((i) => ({ url: i.url }));
    }
  }
  return d;
}
