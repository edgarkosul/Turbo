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
};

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

// Сводка по топ-ресурсам проблемы. kinds — качественный сигнал для прозы;
// firstParty (имена файлов владельца) / thirdParty (чужие хосты) — чтобы модель
// не советовала невозможное по чужим файлам. allThirdParty — вся проблема в чужом.
export function classifyResources(topResources = [], pageUrl = '') {
  const kinds = new Set();
  const firstParty = [];
  const thirdHosts = new Set();
  for (const r of topResources) {
    let u;
    try { u = new URL(r.url); } catch { continue; }
    const k = kindOf(u);
    if (k) kinds.add(k);
    if (partyOf(r.url, pageUrl) === 'first') {
      firstParty.push(u.pathname.split('/').filter(Boolean).pop() || u.hostname);
    } else {
      thirdHosts.add(u.hostname);
    }
  }
  const thirdParty = [...thirdHosts];
  return {
    kinds: [...kinds],
    external: thirdParty.length > 0,
    firstParty,
    thirdParty,
    allThirdParty: topResources.length > 0 && firstParty.length === 0 && thirdParty.length > 0,
  };
}
