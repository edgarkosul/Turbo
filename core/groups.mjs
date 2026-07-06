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

export const GROUPS = {
  images:           { name: 'Картинки не оптимизированы и замедляют загрузку', effort: 'low' },
  'render-blocking':{ name: 'Стили и скрипты задерживают первый показ страницы', effort: 'medium' },
  'unused-code':    { name: 'На страницу грузится лишний код',                effort: 'medium' },
  'main-thread':    { name: 'Тяжёлые скрипты нагружают браузер',              effort: 'high' },
  caching:          { name: 'Повторные визиты не кэшируются',                 effort: 'low' },
  'server-response':{ name: 'Сервер отвечает медленно',                       effort: 'high' },
  'page-weight':    { name: 'Страница весит слишком много',                   effort: 'medium' },
  fonts:            { name: 'Шрифты задерживают появление текста',            effort: 'low' },
  'layout-stability':{ name: 'Контент прыгает во время загрузки',             effort: 'medium' },
  lcp:              { name: 'Главный блок появляется поздно',                 effort: 'medium' },
  'third-party':    { name: 'Сторонние сервисы замедляют сайт',              effort: 'high' },
  network:          { name: 'Длинная цепочка загрузки ресурсов',             effort: 'high' },
  minification:     { name: 'Код не сжат',                                    effort: 'low' },
  viewport:         { name: 'Проблема с отображением на мобильных',           effort: 'low' },
  interactivity:    { name: 'Сайт медленно реагирует на действия',            effort: 'high' },
  other:            { name: 'Прочее',                                         effort: 'medium' },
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

  // Ответ сервера
  'server-response-time': 'server-response',
  'document-latency-insight': 'server-response',
  'redirects': 'server-response',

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
