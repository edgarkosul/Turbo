// core/groups.mjs
//
// Этап 1.3 — карта группировки: audit_id → группа.
// Десятки провальных аудитов Lighthouse сводим к горстке человеческих проблем.
// Тон имён — «проблема + польза»: что не так, но понятно нетехническому владельцу
// (не «Render-blocking resources», а «Стили и скрипты задерживают первый показ»).
// ВАЖНО: render-blocking/unused-code — это ЧАЩЕ ВСЕГО файлы самого сайта, а не
// «сторонние». Не называем их «сторонними» — реальных виновников показывает код.
// effort — грубая оценка сложности починки (для «быстрых побед» в 1.4 и апсела в 5).
//
// Покрываем и новые id Lighthouse («…-insight»), и классические — на случай
// дрейфа версий PSI/Lighthouse.

// name  — техническая формулировка проблемы (для CLI-калибровки и логов).
// owner — заголовок для владельца сайта: последствие, которое он видит глазами,
//         а не механизм («Страница долго остаётся пустой», не «Стили блокируют
//         показ»). Именно он идёт в отчёт — модель заголовки больше не пишет:
//         она на них срывалась («Браузер зависает при работе с браузером»).
// theme  — тематическое направление для UI: семь однотипных карточек читаются как
//         дубликаты (картинки встречаются и в images, и в lcp), по темам — как
//         четыре понятных направления.
export const GROUPS = {
  images:           { name: 'Картинки не оптимизированы и замедляют загрузку', owner: 'Некоторые изображения слишком тяжёлые',        theme: 'images',     effort: 'low' },
  // Не «медленно», а «не видно»: формат, который Chrome и Firefox не рисуют.
  // Заголовок владельцу — про то, что он может проверить глазами.
  'image-unsupported': { name: 'Картинки в формате, который браузеры не показывают', owner: 'Часть картинок не видна посетителям',   theme: 'images',     effort: 'medium' },
  'render-blocking':{ name: 'Стили и скрипты задерживают первый показ страницы', owner: 'Страница долго остаётся пустой',             theme: 'paint',      effort: 'medium' },
  'unused-code':    { name: 'На страницу грузится лишний код',                owner: 'Сайт загружает лишние скрипты',                 theme: 'scripts',    effort: 'medium' },
  'main-thread':    { name: 'Тяжёлые скрипты нагружают браузер',              owner: 'Сайт не сразу реагирует на действия',           theme: 'scripts',    effort: 'high' },
  caching:          { name: 'Повторные визиты не кэшируются',                 owner: 'Повторным посетителям приходится ждать снова',  theme: 'revisits',   effort: 'low' },
  'server-response':{ name: 'Сервер отвечает медленно',                       owner: 'Сервер отвечает с задержкой',                   theme: 'paint',      effort: 'high' },
  redirects:        { name: 'Переадресация перед показом страницы',           owner: 'Браузер сначала попадает на другой адрес',      theme: 'paint',      effort: 'low' },
  compression:      { name: 'HTML отдаётся без сжатия',                       owner: 'Страница передаётся без сжатия',                theme: 'paint',      effort: 'low' },
  'page-weight':    { name: 'Страница весит слишком много',                   owner: 'Страница слишком тяжёлая для мобильного',       theme: 'paint',      effort: 'medium' },
  fonts:            { name: 'Шрифты задерживают появление текста',            owner: 'Текст появляется не сразу',                     theme: 'paint',      effort: 'low' },
  'layout-stability':{ name: 'Контент прыгает во время загрузки',             owner: 'Содержимое прыгает при загрузке',               theme: 'paint',      effort: 'medium' },
  lcp:              { name: 'Главный блок появляется поздно',                 owner: 'Главное изображение появляется слишком поздно', theme: 'images',     effort: 'medium' },
  'third-party':    { name: 'Сторонние сервисы замедляют сайт',              owner: 'Внешние сервисы тормозят страницу',             theme: 'scripts',    effort: 'high' },
  network:          { name: 'Длинная цепочка загрузки ресурсов',             owner: 'Важные файлы загружаются по очереди',           theme: 'paint',      effort: 'high' },
  // «Сжат» здесь не про gzip: аудит про минификацию — пробелы и комментарии в
  // исходнике. Прежний заголовок «Файлы сайта передаются без сжатия» описывал
  // ЧУЖОЕ понятие (транспортное сжатие, группа compression), и модель послушно
  // разворачивала его в советы «попросите хостинг включить gzip» — на сайте, где
  // gzip уже включён (viewvision.ru, калибровка №19).
  minification:     { name: 'Код не минифицирован',                           owner: 'Стили и скрипты занимают больше места, чем нужно', theme: 'scripts', effort: 'low' },
  // Два дефекта, видимых только в живом браузере (core/visual.mjs). Формулировки
  // владельцу — про то, что он проверит глазами за десять секунд, а не про
  // механизм: «заставка» и «пустое место», не «preloader» и не «AOS offsets».
  overlay:          { name: 'Содержимое закрыто заставкой до конца загрузки',  owner: 'Вместо страницы посетитель видит заставку',     theme: 'paint',      effort: 'medium' },
  'hidden-content': { name: 'Блоки со скролл-анимацией не проявляются',        owner: 'Часть блоков не появляется при прокрутке',      theme: 'scripts',    effort: 'medium' },
  viewport:         { name: 'Проблема с отображением на мобильных',           owner: 'Страница неудобно открывается на телефоне',     theme: 'paint',      effort: 'low' },
  interactivity:    { name: 'Сайт медленно реагирует на действия',            owner: 'Нажатия срабатывают с задержкой',               theme: 'scripts',    effort: 'high' },
  other:            { name: 'Прочее',                                         owner: 'Прочее',                                        theme: 'other',      effort: 'medium' },
};

// Заголовок карточки «кэш» зависит от РЕАЛЬНОГО срока хранения. Безусловное
// «приходится ждать снова» верно только при полном отсутствии кэша, а при живом
// TTL это враньё — и вдобавок оно ломало прозу: модели велено не противоречить
// заголовку, поэтому она послушно писала «загружает заново» вопреки прямому
// запрету, стабильно (culturaprof.ru, 4 прогона из 4). Чиним причину, а не текст.
export const CACHING_OWNER_BY_TTL = {
  none:  'Повторным посетителям приходится ждать снова',
  hours: 'Браузер помнит файлы сайта меньше суток',
  days:  'Браузер помнит файлы сайта всего несколько дней',
  weeks: 'Срок хранения файлов в браузере стоит продлить',
};

// Группы-ДЕФЕКТЫ: не «медленно», а «не работает». Общее у них то, что делает их
// особыми во всей остальной логике: Lighthouse-savings у них нет и быть не может
// (аудита под такое не существует), поэтому любое правило, рассуждающее об
// экономии миллисекунд, обойдётся с ними неверно — отсортирует в хвост, посчитает
// «байтовой придиркой» и погасит на быстром сайте. А посетитель ровно так же
// видит пустое место или заставку, каким бы быстрым сайт ни был.
// Раньше этот список был одним захардкоженным id в двух файлах.
export const DEFECT_GROUPS = new Set(['image-unsupported', 'overlay', 'hidden-content']);

// Человеческие имена тем — заголовки направлений в отчёте.
export const THEMES = {
  paint:    'Появление страницы',
  scripts:  'Скрипты и отзывчивость',
  images:   'Изображения',
  revisits: 'Повторные посещения',
  other:    'Прочее',
};

// audit_id → groupId. Слева — и новые «insight», и классические id.
export const AUDIT_TO_GROUP = {
  // Картинки
  'image-delivery-insight': 'images',
  'uses-optimized-images': 'images',
  'modern-image-formats': 'images',
  'uses-webp-images': 'images',
  'offscreen-images': 'images',
  'uses-responsive-images': 'images',
  'efficient-animated-content': 'images',
  // Синтетический id из normalize.mjs — аудита Lighthouse под это нет.
  'image-format-unsupported': 'image-unsupported',

  // Синтетические id из visual.mjs — эти дефекты меряет наш браузер, не PSI.
  'visual-overlay-blocking': 'overlay',
  'visual-content-not-revealed': 'hidden-content',

  // Рендер-блокировка
  'render-blocking-insight': 'render-blocking',
  'render-blocking-resources': 'render-blocking',

  // Лишний код
  'unused-javascript': 'unused-code',
  'unused-css-rules': 'unused-code',
  'legacy-javascript-insight': 'unused-code',
  'legacy-javascript': 'unused-code',
  'duplicated-javascript-insight': 'unused-code',
  'duplicated-javascript': 'unused-code',

  // Минификация
  'unminified-javascript': 'minification',
  'unminified-css': 'minification',

  // Нагрузка на主 поток
  'mainthread-work-breakdown': 'main-thread',
  'bootup-time': 'main-thread',
  'forced-reflow-insight': 'main-thread',
  'dom-size-insight': 'main-thread',
  'dom-size': 'main-thread',
  'long-tasks': 'main-thread',
  'no-document-write': 'main-thread',

  // Кэш
  'cache-insight': 'caching',
  'uses-long-cache-ttl': 'caching',

  // Ответ сервера. ВАЖНО: переадресация и сжатие — НЕ «медленный сервер», у них
  // свои группы: сервер может отвечать за 3 мс и всё равно проваливать аудит
  // первого запроса из-за одного редиректа (см. splitDocumentLatency).
  'server-response-time': 'server-response',
  'document-latency-insight': 'server-response',   // старый Lighthouse без чеклиста
  'document-latency:server': 'server-response',
  'document-latency:redirects': 'redirects',
  'document-latency:compression': 'compression',
  'redirects': 'redirects',

  // Вес страницы
  'total-byte-weight': 'page-weight',

  // Шрифты
  'font-display-insight': 'fonts',
  'font-display': 'fonts',

  // Стабильность вёрстки (CLS)
  'cls-culprits-insight': 'layout-stability',
  'layout-shifts': 'layout-stability',
  'layout-shift-elements': 'layout-stability',
  'unsized-images': 'layout-stability',
  'non-composited-animations': 'layout-stability',

  // LCP
  'lcp-discovery-insight': 'lcp',
  'lcp-breakdown-insight': 'lcp',
  'largest-contentful-paint-element': 'lcp',
  'prioritize-lcp-image': 'lcp',

  // Сторонние сервисы
  'third-parties-insight': 'third-party',
  'third-party-summary': 'third-party',
  'third-party-facades': 'third-party',

  // Сеть / цепочки запросов
  'network-dependency-tree-insight': 'network',
  'critical-request-chains': 'network',
  'network-rtt': 'network',
  'network-server-latency': 'network',
  'uses-rel-preconnect': 'network',
  'uses-rel-preload': 'network',

  // Интерактивность (INP)
  'inp-breakdown-insight': 'interactivity',

  // Мобильный вьюпорт
  'viewport-insight': 'viewport',
  'viewport': 'viewport',
};

// Группа для аудита. Неизвестный id → 'other' (доля должна быть < 10%, см. тест).
export function groupFor(auditId) {
  const id = AUDIT_TO_GROUP[auditId] ?? 'other';
  return { id, ...GROUPS[id] };
}
