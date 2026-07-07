// scripts/slim-psi.mjs
//
// Ужимание ответа PSI до того, что реально нужно пайплайну анализа.
// Выкидываем презентационные тяжести (скриншоты, тримап). От network-requests
// оставляем url + метаданные ответа сервера (mimeType/protocol/размеры) — по ним
// код ПРОВЕРЯЕТ факты (уже webp? уже HTTP/2? реально тяжёлый?), а не гадает.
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

    // network-requests: url для детектора стека + метаданные ответа для проверок.
    const nr = lhr.audits?.['network-requests'];
    const items = nr?.details?.items;
    if (Array.isArray(items)) {
      nr.details.items = items
        .filter((i) => typeof i?.url === 'string')
        .map((i) => {
          const r = { url: i.url };
          if (i.mimeType != null) r.mimeType = i.mimeType;
          if (i.protocol != null) r.protocol = i.protocol;
          if (i.resourceType != null) r.resourceType = i.resourceType;
          if (i.transferSize != null) r.transferSize = i.transferSize;
          if (i.resourceSize != null) r.resourceSize = i.resourceSize;
          if (i.statusCode != null) r.statusCode = i.statusCode;
          return r;
        });
    }
  }
  return d;
}
