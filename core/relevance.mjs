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
import { DEFECT_GROUPS } from './groups.mjs';

// Невыполнимо по целиком чужим ресурсам: настроить чужой сервер/заголовки
// (caching/server-response) ИЛИ минифицировать чужой файл (Google Fonts CSS уже
// минифицирован Google — карточка «сжать» была ложным срабатыванием).
const THIRD_PARTY_UNFIXABLE = new Set(['caching', 'server-response', 'minification']);
// Диагностики главного потока: их метрика-исход — TBT. Если TBT в норме, это шум.
const MAIN_THREAD_GROUPS = new Set(['main-thread', 'interactivity']);
// Стабильность вёрстки: метрика-исход — CLS. Если CLS в норме, «контент прыгает» —
// это аудит-РИСК (unsized-images), а не наблюдаемая проблема; противоречит вердикту.
const LAYOUT_GROUPS = new Set(['layout-stability']);

const WEBP_RE = /\.(webp|avif)(\?|$)/i;          // фолбэк по имени, если нет mimeType
const MODERN_IMG_MIME = /image\/(webp|avif)/i;   // факт из ответа сервера — надёжнее имени
const MIN_IMAGE_WASTE = 8 * 1024; // < 8 КБ экономии — картинка практически оптимальна

// Рантайм фреймворка/UI-кита: один и тот же бандл переиспользуется при навигации
// и кэшируется, поэтому «не исполнен на этой странице» ≠ «мёртвый код». Его нельзя
// «резать» — прячем из unused-code, оставляя только page-specific библиотеки
// (слайдер, редактор карт), которые и есть реальный кандидат на ленивую загрузку.
const FRAMEWORK_RUNTIME_RE = /\/(livewire|flux|alpinejs|alpine|turbo|htmx|jquery)[.\-]|\/bitrix\/js\/|\/kernel_|\/core[._]min|\/core\.js/i;

// Убираем из картиночной проблемы уже оптимизированные ресурсы. ВАЖНО: «уже webp» ≠
// «уже оптимизирована» — оверсайз-webp (картинка 1184×864 в блоке 120px) всё ещё
// реальный рычаг (ресайз/srcset). Поэтому приоритет у экономии, а не у формата.
function pruneImages(topResources = []) {
  return topResources.filter((r) => {
    // Есть данные об экономии → они решают: значимая (оверсайз/сжатие) → оставляем,
    // даже если формат уже современный; мизерная → уже оптимальна, убираем.
    if (r.wastedBytes != null) return r.wastedBytes >= MIN_IMAGE_WASTE;
    // Нет данных об экономии → судим по формату: webp/avif считаем оптимизированной.
    if (r.mimeType) return !MODERN_IMG_MIME.test(r.mimeType);
    return !WEBP_RE.test(r.url);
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
// Все ресурсы проблемы — картинки? Тогда «вес страницы» рассказывает ровно ту же
// историю, что и карточка про картинки, только другим аудитом Lighthouse.
function onlyImages(topResources = [], url) {
  if (!topResources.length) return false;
  const kinds = classifyResources(topResources, url).kinds;
  return kinds.length === 1 && kinds[0] === 'image';
}

// Второй проход: убираем карточку, которая ничего не добавляет к уже показанной.
// Считаем ПОСЛЕ основного фильтра — иначе, если карточку про картинки отсеет
// правило релевантности, мы потеряем и вес страницы, и картинки разом.
function dropDuplicateAdvice(kept, url) {
  const hasImageCard = kept.some((g) => g.groupId === 'images' || g.groupId === 'image-unsupported');
  return kept.filter((g) => {
    // «Страница весит много», где весь вес — картинки, при уже показанной
    // карточке про картинки: владелец читает два раза подряд «переведите в webp,
    // сделайте srcset» и не понимает, чем второй совет отличается от первого.
    // Реальный рычаг один, значит и карточка должна быть одна.
    if (g.groupId === 'page-weight' && hasImageCard && onlyImages(g.topResources, url)) return false;
    return true;
  });
}

export function filterActionableProblems(ranked, { url, coreWebVitals, verdict, measurement } = {}) {
  return dropDuplicateAdvice(actionableOnly(ranked, { url, coreWebVitals, verdict, measurement }), url);
}

function actionableOnly(ranked, { url, coreWebVitals, verdict, measurement } = {}) {
  const tbtGood = (coreWebVitals?.tbt?.score ?? 0) >= 0.9;
  const clsGood = (coreWebVitals?.cls?.score ?? 0) >= 0.9;
  // «Уже хороший» = высокий скор (fast/solid), а не просто аккуратные внутренности:
  // на 60/100 с медленным LCP проблемы реальны, их не глушим как на 90+.
  const siteIsGood = isGoodSite(verdict);

  return ranked.filter((g) => {
    const cls = classifyResources(g.topResources, url);

    // 0а) ДЕФЕКТЫ — не «оптимизации»: формат, который браузер не покажет; заставка
    //     поверх страницы; блоки, не проявившиеся при прокрутке. Lighthouse-savings
    //     у них нет (аудита не существует), поэтому правила 3–4 ниже сочли бы их
    //     байтовой придиркой и убрали с быстрого сайта. Но на быстром сайте
    //     содержимое ровно так же не видно — глушить нельзя. Правило 3 вдобавок
    //     срезало бы их за пустой topResources: у дефекта из браузера файла-виновника
    //     нет вовсе, виновник — поведение страницы.
    if (DEFECT_GROUPS.has(g.groupId)) return true;

    // 0) Переадресация, которую создал САМ ЗАМЕР: в форму вписали siteko.net, сайт
    //    канонизирует на www.siteko.net — Lighthouse честно посчитал этот хоп, но
    //    посетитель из поиска по каноническому адресу его не платит. Ставить это
    //    первой рекомендацией (да ещё под видом «сервер отвечает медленно») —
    //    выставлять владельцу счёт за наш способ проверки. Факт не теряем: он
    //    уходит в measurement и показывается как примечание к замеру.
    if (g.groupId === 'redirects' && measurement?.redirectArtifact) return false;

    // 1) Задачи, невыполнимые по целиком сторонним файлам: настроить чужой сервер
    //    (кэш Яндекс.Метрики) ИЛИ сжать чужой уже-минифицированный CSS (Google Fonts).
    if (THIRD_PARTY_UNFIXABLE.has(g.groupId) && cls.allThirdParty) return false;

    // 2) «Тяжёлый главный поток» при здоровом TBT противоречит вердикту («лёгкий
    //    JS»). Реальный виновник у таких сайтов — сторонние скрипты, не код владельца.
    if (MAIN_THREAD_GROUPS.has(g.groupId) && tbtGood) return false;

    // 2б) «Контент прыгает» при здоровом CLS — тот же самообман: аудит-риск подан
    //     как наблюдаемая проблема, хотя измеренная стабильность в норме.
    if (LAYOUT_GROUPS.has(g.groupId) && clsGood) return false;

    // 3) На уже быстром/крепко собранном сайте не показываем проблемы без
    //    конкретного рычага у владельца (нет ни одного ЕГО файла) — это общий шум
    //    вроде «разорвите цепочку зависимостей» без единого адресуемого ресурса.
    if (siteIsGood && cls.firstParty.length === 0) return false;

    // 3в) Минификация без экономии времени = «уже минифицировано», класс already-done
    //     (как webp/http2). Показывать «Код не минифицирован» при 0 мс — ЛОЖНЫЙ
    //     заголовок и карточка «делать нечего»: viewvision — агрегаты минифицированы
    //     Autoptimize, аудит придрался к крохотному инлайновому wpcf7-блоку (0 мс,
    //     0 метрик). Ценность минификации — САМА экономия, 0 = делать нечего, поэтому
    //     глушим на ЛЮБОМ сайте (в отличие от картинок ниже, где байты реальны). Проза
    //     тут ещё и дрейфит: то честное «делать нечего», то ложный пивот в defer.
    if (g.groupId === 'minification' && (g.estimatedSavingsMs ?? 0) === 0) return false;

    // 4) На уже хорошем сайте проблема без ИЗМЕРИМОГО влияния на скорость
    //    (Lighthouse savings = 0 по всем метрикам) — байтовая придирка, не рычаг.
    //    Напр. image-delivery на ретина-миниатюрах: score 0.5, а metricSavings
    //    LCP/FCP = 0 (аудит игнорит DPR). На медленном сайте оставляем — там байты важны.
    if (siteIsGood && (g.estimatedSavingsMs ?? 0) === 0 && (g.affectedMetrics?.length ?? 0) === 0) return false;

    return true;
  });
}
