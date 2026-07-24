// core/resources.mjs
//
// Классификация ресурсов проблемы: тип (css/js/font/image) и «чей файл» —
// свой (first-party) или сторонний (third-party). Родилось на go/no-go
// (kratonshop.ru): сервис требовал «настройте кэш» для файлов на серверах
// Яндекса и рекламных сетей — невыполнимое действие. Владелец не управляет
// чужим сервером, поэтому first/third надо разделять и НЕ давать задач по чужим.

const KIND_BY_EXT = {
  css: 'css', js: 'js', mjs: 'js',
  woff: 'font', woff2: 'font', ttf: 'font', otf: 'font', eot: 'font',
  png: 'image', jpg: 'image', jpeg: 'image', webp: 'image', avif: 'image', gif: 'image', svg: 'image',
  // Картинки, которые массовые браузеры не рисуют (см. UNDISPLAYABLE_IMAGE): по
  // типу это всё равно image — иначе проблема с одними .heic ушла бы к модели с
  // пустым kinds, и правило «советуй строго про эти типы» осталось бы без типа.
  heic: 'image', heif: 'image', tif: 'image', tiff: 'image', jxl: 'image',
};

// Форматы изображений, которые НЕ показывает массовый браузер.
//   heic/heif — формат камеры iPhone: рисует только Safari, в Chrome и Firefox
//     на месте картинки пусто. Попадает на сайты через загрузку фото «как есть».
//   tif/tiff  — наследие сканеров и полиграфии, в вебе не отображается.
//   jxl       — JPEG XL: Chrome убрал поддержку в 2023, Firefox её не включал.
// Списка «поддерживается везде» здесь намеренно нет: неизвестное расширение —
// не повод обвинять сайт, флагаем только то, про что знаем точно.
export const UNDISPLAYABLE_IMAGE = /\.(heic|heif|tiff?|jxl)(\?|$)/i;
export const UNDISPLAYABLE_IMAGE_MIME = /image\/(heic|heif|tiff|jxl)/i;

// Расширение из URL, приведённое к канону ('tif' → 'tiff'), либо null.
// Формат — качественный факт, его и показываем: он объясняет владельцу причину.
export function undisplayableFormat(url) {
  const m = String(url || '').match(UNDISPLAYABLE_IMAGE);
  if (!m) return null;
  const ext = m[1].toLowerCase();
  return ext === 'tif' ? 'tiff' : ext;
}

// Второй уровень, за которым идёт настоящий домен (co.uk, com.br, …).
const MULTI_SLD = new Set(['co', 'com', 'org', 'net', 'gov', 'edu', 'ac', 'go', 'or', 'ne']);

// Грубый eTLD+1 без внешних зависимостей: yandex.ru, kratonshop.ru, shop.co.uk.
export function regDomain(host) {
  const parts = String(host || '').toLowerCase().replace(/\.$/, '').split('.').filter(Boolean);
  if (parts.length <= 2) return parts.join('.');
  const sld = parts[parts.length - 2];
  const take = MULTI_SLD.has(sld) ? 3 : 2;
  return parts.slice(-take).join('.');
}

// 'first' — тот же сайт (свой домен/поддомен/CDN на своём домене), иначе 'third'.
export function partyOf(url, pageUrl) {
  let host, pageHost;
  try { host = new URL(url).hostname; } catch { return 'third'; }
  try { pageHost = new URL(pageUrl).hostname; } catch { return 'third'; }
  return regDomain(host) === regDomain(pageHost) ? 'first' : 'third';
}

function kindOf(u) {
  const ext = (u.pathname.match(/\.([a-z0-9]+)$/i)?.[1] || '').toLowerCase();
  if (KIND_BY_EXT[ext]) return KIND_BY_EXT[ext];
  if (/fonts\.googleapis\.com/.test(u.hostname)) return 'css'; // Google Fonts CSS без расширения
  return null;
}

// Худший реальный срок браузерного кэша среди СВОИХ файлов проблемы:
// 'none' | 'hours' | 'days' | 'weeks' | undefined (данных нет).
// Качественный факт вместо миллисекунд: на нём держится и формулировка карточки,
// и запрет драматизировать живой TTL (culturaprof: 7 дней ≠ «скачиваются заново»).
export function cacheTtlOf(topResources = [], pageUrl = '') {
  const own = topResources.filter((r) => r.cacheLifetimeMs != null &&
    (!pageUrl || partyOf(r.url, pageUrl) === 'first'));
  if (!own.length) return undefined;
  const h = Math.min(...own.map((r) => r.cacheLifetimeMs)) / 3600000;
  if (h <= 0) return 'none';
  if (h < 24) return 'hours';
  if (h < 24 * 14) return 'days';
  return 'weeks';
}

// Тип ресурса по URL ('css' | 'js' | 'font' | 'image' | null) — для подсчётов
// вне classifyResources (напр. разбор блокирующей стоимости в нормализаторе).
export function kindOfUrl(url) {
  try { return kindOf(new URL(url)); } catch { return null; }
}

// Известные сторонние сервисы/виджеты по URL. Хост сам по себе безлик
// (www.gstatic.com — это и reCAPTCHA, и шрифты, и картинки Google), а модели важно
// ИМЯ: правило «reCAPTCHA/чат/карта/аналитика — не мёртвый код, грузить по
// требованию» срабатывает только когда виджет опознан. Идентичность лежит в URL
// (`/recaptcha/…/recaptcha__en.js`) — вытаскиваем её кодом, как и прочие факты.
// Родилось на калибровке viewvision (карточка «лишний код»): externalServices
// отдавал «www.gstatic.com», и проза советовала «отключите неиспользуемое» —
// про АНТИСПАМ на странице с формой.
const KNOWN_SERVICES = [
  [/\/recaptcha\/|google\.com\/recaptcha|\brecaptcha\b/i, 'Google reCAPTCHA (антиспам для форм)'],
  [/maps\.(?:googleapis|gstatic)\.com|\/maps\/api\//i, 'Google Maps'],
  [/youtube\.com\/(?:embed|iframe)|youtube-nocookie\.com|\.ytimg\.com/i, 'YouTube'],
  [/googletagmanager\.com/i, 'Google Tag Manager'],
  [/google-analytics\.com|analytics\.google\.com|\/gtag\/js/i, 'Google Analytics'],
  [/mc\.yandex\.(?:ru|com)|\/metrika\//i, 'Яндекс.Метрика'],
  [/(?:^|\.)vk\.com|userapi\.com|vk\.ru/i, 'виджет VK'],
  [/connect\.facebook\.net|facebook\.com\/plugins/i, 'виджет Facebook'],
  [/jivosite|jivo\.chat|code\.jivo|tawk\.to|callibri|envybox/i, 'виджет чата/обратной связи'],
];

// Имя известного сервиса по URL, либо null. Только то, что знаем точно, —
// неизвестный хост так и остаётся хостом (не выдумываем сервис).
export function knownServiceOf(url) {
  const s = String(url || '');
  for (const [re, name] of KNOWN_SERVICES) if (re.test(s)) return name;
  return null;
}

// Сводка по топ-ресурсам проблемы. kinds — качественный сигнал для прозы;
// firstParty (имена файлов владельца) / thirdParty (чужие хосты) — чтобы модель
// не советовала невозможное по чужим файлам. allThirdParty — вся проблема в чужом.
export function classifyResources(topResources = [], pageUrl = '') {
  const kinds = new Set();
  const firstParty = [];
  const thirdHosts = new Set();
  const services = new Set();
  for (const r of topResources) {
    let u;
    try { u = new URL(r.url); } catch { continue; }
    const k = kindOf(u);
    if (k) kinds.add(k);
    if (partyOf(r.url, pageUrl) === 'first') {
      firstParty.push(u.pathname.split('/').filter(Boolean).pop() || u.hostname);
    } else {
      thirdHosts.add(u.hostname);
      // Для модели — опознанное ИМЯ сервиса, иначе хост как есть.
      services.add(knownServiceOf(r.url) || u.hostname);
    }
  }
  const thirdParty = [...thirdHosts];
  return {
    kinds: [...kinds],
    external: thirdParty.length > 0,
    firstParty,
    thirdParty,
    // Как thirdParty, но с опознанными именами виджетов (reCAPTCHA, чат, карта…).
    // Хосты держим отдельно (thirdParty) — на них завязана внутренняя логика и тесты.
    services: [...services],
    allThirdParty: topResources.length > 0 && firstParty.length === 0 && thirdParty.length > 0,
  };
}
