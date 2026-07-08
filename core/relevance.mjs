// core/relevance.mjs
//
// Фильтр релевантности: какие проблемы вообще показывать. Родился на go/no-go
// (kratonshop.ru, 99/100, полностью оптимизирован): сервис выдавал 4 карточки,
// из них половина — невыполнимые или противоречащие собственному вердикту.
// Разбор оптимизатора сайта был прямым ТЗ:
//   • по чужим (third-party) серверам нельзя давать задачи «настройте кэш/сервер»;
//   • нельзя пугать «браузер зависает», если TBT в норме (мы же хвалим лёгкий JS);
//   • на уже быстром сайте не сыпать общими проблемами без конкретного рычага;
//   • не флагать уже-webp картинку как «переведите в webp».

import { classifyResources } from './resources.mjs';
import { isGoodSite } from './verdict.mjs';

// Действие требует доступа к серверу/заголовкам — по целиком чужим ресурсам невыполнимо.
const SERVER_SIDE_GROUPS = new Set(['caching', 'server-response']);
// Диагностики главного потока: их метрика-исход — TBT. Если TBT в норме, это шум.
const MAIN_THREAD_GROUPS = new Set(['main-thread', 'interactivity']);

const WEBP_RE = /\.(webp|avif)(\?|$)/i;          // фолбэк по имени, если нет mimeType
const MODERN_IMG_MIME = /image\/(webp|avif)/i;   // факт из ответа сервера — надёжнее имени
const MIN_IMAGE_WASTE = 8 * 1024; // < 8 КБ экономии — картинка практически оптимальна

// Рантайм фреймворка/UI-кита: один и тот же бандл переиспользуется при навигации
// и кэшируется, поэтому «не исполнен на этой странице» ≠ «мёртвый код». Его нельзя
// «резать» — прячем из unused-code, оставляя только page-specific библиотеки
// (слайдер, редактор карт), которые и есть реальный кандидат на ленивую загрузку.
const FRAMEWORK_RUNTIME_RE = /\/(livewire|flux|alpinejs|alpine|turbo|htmx|jquery)[.\-]/i;

// Убираем из картиночной проблемы уже оптимизированные ресурсы: современный формат
// или мизерная потенциальная экономия. Иначе советуем «дожать» то, что уже дожато.
function pruneImages(topResources = []) {
  return topResources.filter((r) => {
    // Уже современный формат — по факту ответа сервера (mimeType), иначе по имени.
    if (r.mimeType) { if (MODERN_IMG_MIME.test(r.mimeType)) return false; }
    else if (WEBP_RE.test(r.url)) return false;
    if (r.wastedBytes != null && r.wastedBytes < MIN_IMAGE_WASTE) return false;
    return true;
  });
}

// Чистим состав ресурсов проблемы по её типу. Что осталось пусто по first-party —
// отсеет уже filterActionableProblems (нет рычага → не показываем на быстром сайте).
export function pruneGroupResources(group) {
  const rs = group.topResources ?? [];
  if (group.groupId === 'images') return pruneImages(rs);
  if (group.groupId === 'unused-code') return rs.filter((r) => !FRAMEWORK_RUNTIME_RE.test(r.url));
  return rs;
}

// ranked (из prioritize) → только те проблемы, по которым владелец реально может
// что-то сделать на ЭТОМ сайте. verdict/coreWebVitals задают строгость фильтра.
export function filterActionableProblems(ranked, { url, coreWebVitals, verdict } = {}) {
  const tbtGood = (coreWebVitals?.tbt?.score ?? 0) >= 0.9;
  // «Уже хороший» = высокий скор (fast/solid), а не просто аккуратные внутренности:
  // на 60/100 с медленным LCP проблемы реальны, их не глушим как на 90+.
  const siteIsGood = isGoodSite(verdict);

  return ranked.filter((g) => {
    const cls = classifyResources(g.topResources, url);

    // 1) Серверные задачи по целиком сторонним файлам (Яндекс.Метрика, рекламные
    //    CDN) — невыполнимо: это чужой сервер, владелец им не управляет.
    if (SERVER_SIDE_GROUPS.has(g.groupId) && cls.allThirdParty) return false;

    // 2) «Тяжёлый главный поток» при здоровом TBT противоречит вердикту («лёгкий
    //    JS»). Реальный виновник у таких сайтов — сторонние скрипты, не код владельца.
    if (MAIN_THREAD_GROUPS.has(g.groupId) && tbtGood) return false;

    // 3) На уже быстром/крепко собранном сайте не показываем проблемы без
    //    конкретного рычага у владельца (нет ни одного ЕГО файла) — это общий шум
    //    вроде «разорвите цепочку зависимостей» без единого адресуемого ресурса.
    if (siteIsGood && cls.firstParty.length === 0) return false;

    return true;
  });
}
