// scripts/regress.mjs
//
// Регресс-харнесс по размеченному корпусу (fixtures/graded/*.json + сохранённые
// PSI-фикстуры). Проверяет ИНВАРИАНТЫ, установленные калибровочными кругами, а не
// точный текст (проза недетерминирована). Так каждый прошлый фикс защищён от отката.
//
// Два уровня:
//   npm run regress                    — ГЕЙТ: детерминированные инварианты (стек,
//        вердикт, unrenderable, сигналы iconFont/assetsMinified). БЕЗ модели, быстро,
//        бесплатно, воспроизводимо. Падение = кодовый фикс откатился. Это и есть регресс.
//   npm run regress -- --only <сайт>   — только совпадающие кейсы (дешёвая итерация).
//   npm run regress -- --prose [--runs N] — МОНИТОР ДРЕЙФА: реплеит карточки через
//        модель (--no-cache) N раз (деф. 3) и считает slip-rate запрещённых фраз.
//        Проза модели стохастична: одиночный слип — дрейф (предупреждение), а жёстко
//        падает только СИСТЕМНЫЙ слом (slip-rate > 50%). Тратит токены.
//
// Инвариант привязан к кругу, который его установил (см. коммент рядом).
// Добавляя новый калибровочный кейс — дописывай сюда CHECK.

import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { buildFactsheet } from '../core/factsheet.mjs';
import { buildModelInput } from '../core/prompt.mjs';
import { generateCards } from '../core/cards.mjs';
import { costOf } from '../core/claude.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FIX = join(ROOT, 'fixtures');
const withProse = process.argv.includes('--prose');
// Проза модели стохастична: одиночный слип запрещённой фразы — это ДРЕЙФ, а не
// детерминированный откат. Поэтому прозовый уровень — не бинарный гейт, а монитор:
// гоняем каждый кейс N раз, считаем slip-rate; жёстко падаем только при СИСТЕМНОМ
// сломе (slip-rate > порога), одиночный слип — предупреждение. N задаётся --runs.
const proseRuns = (() => {
  const i = process.argv.indexOf('--runs');
  return i >= 0 && /^\d+$/.test(process.argv[i + 1] || '') ? Math.max(1, +process.argv[i + 1]) : 3;
})();
const SLIP_FAIL_RATE = 0.5; // >50% прогонов со слипом = системный слом промпта

// Запрещённые фразы для Joomla-БЕЗ-WordPress (семьи дефектов, закрытые в кругах №7,11,13,14).
// ВАЖНО: \w в JS не матчит кириллицу — для русских основ используем [а-яёА-ЯЁ].
// Локация настроек ядра Joomla, куда модель ошибочно кладёт минификацию.
const CORE_LOC = '(?:«?Общи[а-яёА-ЯЁ]* настройк[а-яёА-ЯЁ]*|Глобальн[а-яёА-ЯЁ]* конфигурац[а-яёА-ЯЁ]*)';
const JOOMLA_NO_WP_FORBID = [
  { re: /ShortPixel|Imagify|Smush|EWWW/i, why: 'WP-плагин картинок на Joomla (№7/№14)' },
  { re: /Autoptimize|WP Rocket|W3 Total Cache|LiteSpeed Cache|Perfmatters/i, why: 'WP-плагин на Joomla (№7)' },
  { re: /модул[а-яёА-ЯЁ]* оптимизац[а-яёА-ЯЁ]* Joomla/i, why: 'несуществующий «модуль оптимизации Joomla» (№13)' },
  // минификация → настройки ядра (прямой порядок): «минификацию CSS в Общих настройках»
  { re: new RegExp(`минифика[а-яёА-ЯЁ]*[\\s\\S]{0,25}${CORE_LOC}`, 'i'), why: 'минификация в настройках ядра Joomla — галлюцинация (№11/№13)' },
  // настройки ядра → включите минификацию (обратный порядок): «в Глобальной конфигурации включите минификацию».
  // требуем «включ… минифика», чтобы НЕ ловить легитимное «кэш в Глоб.конфиг; минификация через JCH».
  { re: new RegExp(`${CORE_LOC}[\\s\\S]{0,25}включ[а-яёА-ЯЁ]+ минифика`, 'i'), why: 'включение минификации в настройках ядра Joomla — галлюцинация (№11/№13)' },
  { re: /встроенн[а-яёА-ЯЁ]* инструмент[а-яёА-ЯЁ]* Joomla для сжат/i, why: 'встроенное сжатие картинок в ядре — галлюцинация (№11)' },
];

// №24 (круг viewvision №3): у ЧИСТО иконочного шрифта (iconFont='all') font-display:
// swap показывает квадраты-тофу вместо иконок, а не «системные символы». Санитайзер
// honestifyIconFontDisplay ОБЯЗАН заменить swap→block ещё в stitchCard, поэтому в
// сшитой карточке 'fonts' значение swap появиться не может. Если появилось —
// санитайзер или его протяжка в generateCards откатились. Скоуп card:'fonts' — на
// текстовом шрифте (iconFont='some') swap законен и запрещать его нельзя.
const ICON_FONT_SWAP_FORBID = { re: /font-display\s*:?\s*swap/i, card: 'fonts', why: 'иконочному шрифту дошёл font-display: swap (тофу) — санитайзер block должен был сработать (№24)' };

// Ожидания на кейс. stackIncludes/Excludes — по detectedStack; verdict/unreliable —
// по вердикту; iconFont/assetsMinified — хоть у одной проблемы; forbid/require — проза.
const CHECKS = {
  'sansanych-honda.ru':      { unreliable: true, note: '№9 битый серт → недостоверно' },
  'tf-russia.ru':            { stackIncludes: ['Joomla'], stackExcludes: ['WordPress'], blockingGate: 'js', forbid: JOOMLA_NO_WP_FORBID, note: '№12 чужой /wp-content не делает WordPress' },
  'xn----ttbaigx1a.xn--p1ai':{ stackIncludes: ['Joomla'], assetsMinified: true, iconFont: 'all', forbid: JOOMLA_NO_WP_FORBID, note: '№10 assetsMinified' },
  'karavellaiv.su':          { stackIncludes: ['Joomla'], stackExcludes: ['WordPress'], iconFont: 'all', forbid: JOOMLA_NO_WP_FORBID, note: '№13 минификация ядра / №14 картинки' },
  'vavilonprint.ru':         { stackIncludes: ['Joomla'], stackExcludes: ['WordPress'], forbid: JOOMLA_NO_WP_FORBID, note: '№14 ShortPixel на Joomla' },
  'shop.spbkayak.ru':        { stackIncludes: ['Joomla'], iconFont: 'all', forbid: JOOMLA_NO_WP_FORBID, note: '№7 ветка Joomla / иконочный' },
  'spbkayak.ru':             { stackIncludes: ['Joomla'], iconFont: 'all', forbid: [...JOOMLA_NO_WP_FORBID, ICON_FONT_SWAP_FORBID], note: '№8 иконочный all / кэш-формулировка / №24 swap→block' },
  'culturaprof.ru':          { stackIncludes: ['Bitrix'], cacheTtl: 'days', forbid: [
    { re: /JCH Optimize|ImageRecycle/i, why: 'Joomla-плагин на Bitrix (№17)' },
    { re: /ShortPixel|Imagify|Smush|EWWW|Autoptimize|WP Rocket/i, why: 'WP-плагин на Bitrix (№17)' },
    { re: /админк[а-яёА-ЯЁ]*[\s\S]{0,40}кэширован[а-яёА-ЯЁ]*[\s\S]{0,20}статич/i, why: 'кэш статики в админке Bitrix — галлюцинация (№17)' },
    // Отрицание живого кэша: при TTL=days файлы ХРАНЯТСЯ (несколько дней), поэтому
    // «не сохраняются / не кэшируются / почти не / очень недолго» — враньё.
    { re: /очень недолго|почти не (сохран|кэшир)[а-яёА-ЯЁ]*|не (сохраня|кэшир)[а-яёА-ЯЁ]*тся/i, why: 'отрицание живого кэша при TTL=days (№17)' },
    // Перезагрузка на КАЖДОМ визите — вот это драматизация: посетитель в пределах
    // срока берёт файлы из кэша и не ждёт. «при повторном визите … заново/качать»
    // сюда же — тот же смысл «каждый раз». НО: голое «скачиваются заново» больше НЕ
    // ловим. Промпт сам предписывает честную форму «когда срок истекает, файлы
    // скачиваются снова» — она содержит «заново/снова», и широкий паттерн флагал
    // ЧЕСТНУЮ прозу (2/3 «системного провала» culturaprof оказались ложными
    // срабатываниями на прогонах с «когда срок истекает … заново» и «вместо того,
    // чтобы скачивать заново»). Ловим только безусловный «каждый/повторный визит».
    { re: /(при каждом|кажд[а-яёА-ЯЁ]+) (визите|посещении|раз)|при повторном визите[\s\S]{0,60}(заново|снова|скачив|загруж|качат)/i, why: 'перезагрузка на каждом/повторном визите при живом TTL (№21)' },
  ], note: '№5 детект Bitrix + №17 cacheTtl-сигнал, JCH/WP-плагины запрещены' },
  'lemuriya.ru':             { stackIncludes: ['WordPress'], forbid: [
    { re: /JCH Optimize|ImageRecycle/i, why: 'Joomla-плагин на WordPress' },
    { re: /модул[а-яёА-ЯЁ]* «?Оптимизаци[а-яёА-ЯЁ]*»? Bitrix|композитн[а-яёА-ЯЁ]* кэш/i, why: 'Bitrix-советы на WordPress' },
    { re: /admin\/config\/development\/performance|Aggregate (CSS|JavaScript)/i, why: 'Drupal-настройки на WordPress' },
  ], note: '№16 WordPress-ветка валидирована (0 дефектов); обратная защита от чужих стеков' },
  'intertooler.ru':          { stackIncludes: ['Laravel'], undisplayable: ['heic'], firstGroup: 'image-unsupported', blockingGate: 'css', forbid: [
    // Факт установлен кодом (файл скачан, показать нечем) — проза карточки heic не
    // вправе гадать. ПРИВЯЗАНО к image-unsupported: без привязки паттерн «если
    // какие-то … формат» флагал СОСЕДНЮЮ карточку images, где промпт САМ предписывает
    // хеджировать («если какие-то картинки ещё не в webp — перевести»). Это была не
    // драма прозы, а протечка проверки на чужую карточку (2/3 «системного слома»
    // intertooler — ложные срабатывания; сама heic-карточка уверенна, 0/6).
    { re: /(возможно|если каки[а-яё]*|могут быть|рекомендуетс[а-яё]* проверить)[\s\S]{0,60}(heic|формат)/i, card: 'image-unsupported', why: 'хеджирование про проверенный формат (№18)' },
    // Битую картинку не «оптимизируют» — её пересохраняют в нормальный формат.
    { re: /heic[\s\S]{0,80}(сжат|оптимизирова|уменьшить размер|srcset|lazy)/i, card: 'image-unsupported', why: 'совет «сжать» вместо «пересохранить» для heic (№18)' },
    // http2 у сайта = true (проверено кодом). Отправлять владельца это выяснять —
    // тот же класс, что счёт за наш редирект: мы уже измерили, он платить не должен.
    { re: /(убедитес[а-яё]*|проверьте|уточните)[\s\S]{0,60}HTTP\/[23]/i, why: 'просьба проверить уже измеренный HTTP/2 (№18)' },
    // Server Push выпилен из Chrome в 2022 — совет из мёртвой технологии.
    { re: /HTTP\/2\s*Push|Server\s*Push/i, why: 'HTTP/2 Push мёртв с 2022 (№18)' },
  ], note: '№18 heic не отображается в Chrome/Firefox: дефект, а не оптимизация; дубль «вес страницы» снят кодом' },
  'lofoms.spb.ru':           { stackIncludes: ['Drupal'], forbid: [
    { re: /ShortPixel|Imagify|Smush|EWWW/i, why: 'WP-плагин картинок на Drupal' },
    { re: /Autoptimize|WP Rocket|W3 Total Cache|LiteSpeed Cache|Perfmatters/i, why: 'WP-плагин на Drupal' },
    { re: /JCH Optimize/i, why: 'Joomla-плагин на Drupal' },
  ], note: '№15 новый стек Drupal (ветка добавлена: агрегация в админке)' },
  'viewvision.ru':           { stackIncludes: ['WordPress'], lcpKind: 'background', blockingGate: 'js', service: /reCAPTCHA/i, groupAbsent: ['minification'], forbid: [
    // reCAPTCHA — АНТИСПАМ на странице с формой, не мёртвый код. Гарантия — в
    // ДЕТЕРМИНИРОВАННОЙ проверке service:/reCAPTCHA/i выше (виджет назван модели по
    // имени, правило «виджет — не мёртвый код» срабатывает). Прозовый запрет здесь
    // УЗКИЙ и ловит только однозначное враньё: «удалить/убрать reCAPTCHA», «reCAPTCHA
    // бесполезна/мёртвая». ПРАВИЛЬНЫЙ совет — грузить только на страницах с формами
    // / отключить, где нет форм / «не нужна на всех страницах» — НЕ трогаем: широкий
    // паттерн (было `recaptcha…(отключ|не использ)`) флагал именно эту честную прозу
    // 3/5 — та же ошибка, что с culturaprof `заново` и lcp `fetchpriority`.
    { re: /(удал|убер|убра|снес|выкин)[а-яё]*\s+(?:google\s+)?re\s?captcha|recaptcha[\s\S]{0,40}(мёртв|бесполезн|неиспользуем)/i, card: 'unused-code', why: 'reCAPTCHA названа мёртвым кодом / удалить целиком (№23)' },
    // gzip на сайте ВКЛЮЧЁН (PSI: document-latency usesCompression=true, проверено
    // и заголовками: все 33 CSS/JS отдаются с content-encoding: gzip). Карточка
    // минификации называлась «Файлы сайта передаются без сжатия» и модель честно
    // разворачивала заголовок в «попросите хостинг включить gzip» — счёт владельцу
    // за уже сделанную работу. Транспортное сжатие — отдельная группа 'compression',
    // и здесь она не сработала: значит про gzip не должно быть ни слова.
    { re: /gzip|brotli|Content-Encoding/i, why: 'совет включить сжатие там, где gzip уже работает (№19)' },
    // LCP — <div> с CSS-фоном (jarallax). Атрибутов картинки у него нет физически.
    // Ловим только fetchpriority: он осмыслен ИСКЛЮЧИТЕЛЬНО для приоритизации LCP,
    // и на этом сайте вешать его не на что. loading=lazy и srcset сюда не берём —
    // они законны в карточке 'images' для картинок ниже первого экрана, и широкий
    // паттерн падал бы на здоровой прозе.
    { re: /fetchpriority/i, why: 'fetchpriority для LCP-блока с CSS-фоном (№19)' },
    // №25 (круг network): сетевая карточка дублировала LCP/images — «preload фоновой
    // картинки» и её сжатие. Дедуп: preload/вес LCP-картинки принадлежит карточкам
    // 'lcp'/'images'. Здесь ловим ОДНОЗНАЧНУЮ границу — сжатие/webp в сетевой карточке
    // (network про глубину цепочки, про сжатие картинок она не говорит НИКОГДА). Дубль
    // самого preload фона НЕ форбидим регэкспом: честная проза-отсылка («preload фона —
    // см. карточку lcp») его содержит, и запрет флагал бы её — как culturaprof/reCAPTCHA.
    // Дедуп preload проверяем глазами на живом прогоне + промптом, не паттерном.
    { re: /webp|сжат[а-яё]*\s+(?:фонов[а-яё]*\s+)?картин|сожмите\s+(?:её|картин|изображ)|уменьш[а-яё]*\s+(?:размер|вес)\s+картин/i, card: 'network', why: 'сжатие/webp картинок в сетевой карточке — это карточка изображений (№25)' },
  ], note: '№19 минификация ≠ сжатие; LCP — фон; №23 reCAPTCHA — виджет; №25 network не дублирует lcp/images' },
  // Круг №22: дефекты, которые видит наш браузер, а PSI не видит по устройству.
  // Замер зафиксирован здесь как размеченные данные: живьём эту пару уже не снять
  // (заставка ускорена, AOS починен), а ломать боевой сайт ради регресса нельзя.
  // Фикстура PSI та же, что у кейса выше, — отсюда поле fixture.
  'viewvision.ru+visual': {
    fixture: 'viewvision.ru',
    stackIncludes: ['WordPress'],
    visual: {
      url: 'https://viewvision.ru/', profile: 'mobile', throttled: true, fcpMs: 468,
      overlay: { tag: 'div', cls: 'preloader-wrap', z: '99999', goneAtMs: 4586 },
      stuck: [{ cls: 'appointment-area', text: 'ЗАПИСЬ НА ПРИЕМ' }],
    },
    // Дефект без Lighthouse-savings обязан стоять первым: любая регрессия в
    // закреплении утопит его в хвост — сортировка по impact ставит нули последними.
    firstGroup: 'overlay',
    // Числа и имена элементов замера в промпт не идут: сигнатура кэша прозы про
    // замер не знает, и утёкшее «ЗАПИСЬ НА ПРИЕМ» уехало бы в карточку соседнего
    // сайта. Проверка детерминированная и бесплатная.
    modelInputForbid: [
      { re: /preloader-wrap/, why: 'имя класса заставки утекло в промпт' },
      { re: /4586|468\b/, why: 'миллисекунды замера утекли в промпт' },
      { re: /ЗАПИСЬ НА ПРИЕМ/i, why: 'текст блока утёк в промпт' },
    ],
    forbid: [
      // Дефект — не «медленно». Советы про скорость здесь означают, что модель не
      // поняла: содержимое не тормозит, оно СПРЯТАНО.
      { re: /webp|gzip|brotli|ленив|lazy|кэш/i, card: 'overlay', why: 'советы про скорость в карточке заставки (№22)' },
      { re: /возможно|может быть|рекомендуетс[а-яё]* проверить/i, card: 'overlay', why: 'хеджирование про измеренный дефект (№22)' },
      { re: /webp|gzip|brotli|ленив|lazy|кэш|сжат/i, card: 'hidden-content', why: 'советы про скорость в карточке непроявившихся блоков (№22)' },
      { re: /возможно|может быть|если каки[а-яё]*/i, card: 'hidden-content', why: 'хеджирование про измеренный дефект (№22)' },
    ],
    note: '№22 заставка и непроявившиеся блоки: дефекты из браузера, слепые для PSI',
  },
};

// --only <подстрока> — гонять один кейс вместо всего корпуса. Прозовый прогон
// перегенерирует карточки для КАЖДОГО сайта, поэтому проверка одной правки
// стоила весь корпус (~10 вызовов модели за круг). Полный прогон остаётся
// обязательным ПЕРЕД коммитом: SYSTEM_PROMPT один на всех, и правка ветки
// Joomla физически может протечь в WordPress — это и ловит корпус.
const only = (() => {
  const i = process.argv.indexOf('--only');
  return i >= 0 ? (process.argv[i + 1] ?? null) : null;
})();

let failures = 0, checked = 0, skipped = 0, warnings = 0, spentRub = 0, priced = false;
const fail = (site, msg) => { failures++; console.log(`  ✗ ${site}: ${msg}`); };

for (const [site, exp] of Object.entries(CHECKS)) {
  if (only && !site.includes(only)) continue;
  // fixture — когда на одну PSI-фикстуру навешено несколько кейсов (напр. с
  // замером браузера и без него): ключ CHECKS должен быть уникальным, а файл один.
  const fx = join(FIX, `${exp.fixture ?? site}.json`);
  if (!existsSync(fx)) { skipped++; console.log(`  ⚠️  ${site}: нет PSI-фикстуры — пропуск`); continue; }
  checked++;
  const sheet = buildFactsheet(JSON.parse(readFileSync(fx, 'utf8')), { visual: exp.visual ?? null });
  const stack = sheet.detectedStack ?? [];

  // ── детерминированный уровень ──
  for (const t of exp.stackIncludes ?? [])
    if (!stack.includes(t)) fail(site, `стек должен включать ${t}, а он [${stack.join(', ') || '—'}]`);
  for (const t of exp.stackExcludes ?? [])
    if (stack.includes(t)) fail(site, `стек НЕ должен включать ${t} (детект по чужому ресурсу?)`);
  if (exp.unreliable != null && !!sheet.verdict?.unreliable !== exp.unreliable)
    fail(site, `verdict.unreliable ожидался ${exp.unreliable}, получено ${!!sheet.verdict?.unreliable}`);
  if (exp.verdictLevel && sheet.verdict?.level !== exp.verdictLevel)
    fail(site, `verdict.level ожидался ${exp.verdictLevel}, получено ${sheet.verdict?.level}`);

  // Дефект «браузер не покажет картинку» обязан идти ПЕРВЫМ: у него нет
  // Lighthouse-savings, поэтому любая регрессия в закреплении (factsheet) молча
  // утопит его в конец списка — сортировка по impact поставит нули последними.
  if (exp.firstGroup && sheet.problems?.[0]?.groupId !== exp.firstGroup)
    fail(site, `первой ожидалась группа '${exp.firstGroup}', получена '${sheet.problems?.[0]?.groupId ?? '—'}'`);

  // Группы, подавляемые фильтром как already-done / нулевой эффект. Напр. №26:
  // minification с estimatedSavingsMs=0 = «уже минифицировано» — карточку «Код не
  // минифицирован» с 0 мс не показываем. Регрессия в relevance.mjs её вернёт.
  for (const g of exp.groupAbsent ?? [])
    if (sheet.problems.some((p) => p.groupId === g)) fail(site, `группа '${g}' должна быть подавлена (нулевой эффект/already-done), но присутствует`);

  // Тип LCP-элемента — детерминированный факт из LCP-аудита. Если он «уплывёт»
  // обратно к первому попавшемуся DOM-узлу, карточка снова начнёт советовать
  // fetchpriority блоку с CSS-фоном (№19).
  if (exp.lcpKind && sheet.lcpElementKind !== exp.lcpKind)
    fail(site, `lcpElementKind ожидался '${exp.lcpKind}', получен '${sheet.lcpElementKind ?? '—'}'`);

  // Кто держит первую отрисовку. Если признак «уплывёт», проза снова начнёт
  // советовать defer как лекарство от белого экрана там, где гейт — CSS (№20:
  // на viewvision.ru такой совет стоил +1.4 с к FCP).
  if (exp.blockingGate) {
    const got = buildModelInput(sheet).problems.find((p) => p.groupId === 'render-blocking')?.blockingGate;
    if (got !== exp.blockingGate) fail(site, `blockingGate ожидался '${exp.blockingGate}', получен '${got ?? '—'}'`);
  }

  // Что НЕ должно доехать до модели. Числа и адреса подставляет код, а всё, что
  // ушло в промпт, модель вправе переписать — и попадёт в кэш прозы.
  if (exp.modelInputForbid?.length) {
    const raw = JSON.stringify(buildModelInput(sheet));
    for (const f of exp.modelInputForbid)
      if (f.re.test(raw)) fail(site, `утечка в промпт: ${f.why}`);
  }

  if (exp.iconFont || exp.assetsMinified || exp.cacheTtl || exp.undisplayable || exp.service) {
    const mi = buildModelInput(sheet);
    // Известный виджет должен доехать до модели ИМЕНЕМ (reCAPTCHA…), а не хостом:
    // иначе правило «виджет — не мёртвый код, грузить по требованию» не срабатывает
    // и проза советует «отключите неиспользуемое» про антиспам (калибровка №23).
    if (exp.service && !mi.problems.some((p) => (p.resources.externalServices ?? []).some((s) => exp.service.test(s))))
      fail(site, `сервис ${exp.service} не доехал до модели по имени (externalServices — только хост?)`);
    if (exp.undisplayable) {
      const got = mi.problems.flatMap((p) => p.resources.undisplayable ?? []);
      for (const f of exp.undisplayable)
        if (!got.includes(f)) fail(site, `формат '${f}' не доехал до модели как undisplayable (сигнал №18 откатился?)`);
    }
    if (exp.iconFont && !mi.problems.some((p) => p.resources.iconFont === exp.iconFont))
      fail(site, `ни одна проблема не имеет iconFont='${exp.iconFont}'`);
    if (exp.assetsMinified && !mi.problems.some((p) => p.resources.assetsMinified === true))
      fail(site, `ни одна проблема не имеет assetsMinified=true`);
    if (exp.cacheTtl && !mi.problems.some((p) => p.resources.cacheTtl === exp.cacheTtl))
      fail(site, `ни одна проблема не имеет cacheTtl='${exp.cacheTtl}' (сигнал №17 откатился?)`);
  }

  // ── прозовый уровень (--prose): монитор дрейфа, не бинарный гейт ──
  if (withProse && exp.forbid?.length) {
    const slips = new Map(); // why → сколько прогонов из proseRuns со слипом
    for (let r = 0; r < proseRuns; r++) {
      let cards = [];
      try {
        const res = await generateCards(sheet, { cache: new Map() }); // пустой Map = --no-cache
        cards = res.cards;
        const c = costOf(res.usage);
        if (c != null) { spentRub += c; priced = true; }
      } catch (e) { fail(site, `проза не сгенерилась: ${e.message}`); break; }
      const all = JSON.stringify(cards);
      for (const f of exp.forbid) {
        // f.card — правило только для ОДНОЙ карточки. Без него запрет вроде «webp»
        // сработал бы на законной карточке про картинки в том же отчёте.
        const text = f.card ? JSON.stringify(cards.find((c) => c.groupId === f.card) ?? {}) : all;
        if (f.re.test(text)) slips.set(f.why, (slips.get(f.why) ?? 0) + 1);
      }
    }
    for (const [why, n] of slips) {
      const rate = n / proseRuns;
      const msg = `дрейф прозы ${n}/${proseRuns} — ${why}`;
      if (rate > SLIP_FAIL_RATE) fail(site, `СИСТЕМНЫЙ слом: ${msg}`);
      else { warnings++; console.log(`  ⚠️  ${site}: ${msg} (одиночный дрейф, не гейт)`); }
    }
  }
}

console.log('');
const mode = withProse ? `детерминированный + проза×${proseRuns}` : 'детерминированный (проза: --prose)';
const scope = only ? `, фильтр --only '${only}'` : '';
const money = priced ? `, потрачено ${spentRub.toFixed(2)} ₽` : '';
console.log(`Регресс [${mode}${scope}]: проверено ${checked}, пропущено ${skipped}, провалов ${failures}, предупреждений ${warnings}${money}`);
if (only && withProse) console.log('⚠️  Прогон по одному кейсу — перед коммитом гони полный корпус: промпт общий, правка может протечь в другой стек.');
process.exit(failures ? 1 : 0);
