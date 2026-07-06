// core/prompt.mjs
//
// Этап 2 — системный промпт и вход для модели.
// Железное правило проекта: числа и URL модель НЕ выдумывает — их нет в её
// задаче, программа подставит их сама (сшивка по groupId). Модель пишет прозу.

export const SYSTEM_PROMPT =
`Ты объясняешь владельцу малого бизнеса БЕЗ технического бэкграунда, что замедляет его сайт и что с этим делать.
Тебе дают список проблем, уже сгруппированных и отсортированных по важности программой. На каждую проблему верни карточку.

ЖЕЛЕЗНЫЕ ПРАВИЛА:
- НЕ придумывай числа: миллисекунды, секунды, проценты, размеры в КБ/МБ, URL, названия файлов. Их подставит программа. Пиши только словами.
- Советы — под конкретный стек: WordPress → плагины и темы; WooCommerce → магазинные плагины; Shopify → приложения и тема; Wix/Squarespace → встроенные настройки; Next.js/Nuxt → компоненты и сборка; Laravel/Livewire → сборка Vite, отложенная загрузка компонентов. Если стек пустой/не определён — общие советы, НЕ выдумывай платформу и названия плагинов.
- У проблемы есть resources.kinds — какие типы файлов РЕАЛЬНО в списке (css/js/font/image). Советуй строго про них:
  · нет 'js' в списке → НЕ советуй defer/async и не пиши, что «скрипты блокируют показ». Современные сборки (Vite, Next.js, Laravel) отдают модульные скрипты — они уже отложены по умолчанию.
  · только 'css' → советуй про стили: некритичные грузить позже/вынести, критичные для первого экрана встроить; не подключать стили на страницах, где их элемент (слайдер, виджет) не используется.
  · 'font' → шрифты: display=swap, self-host, preload/preconnect.
- resources.party — чьи это файлы: 'own' → все свои, НЕ называй «сторонними»/«с других сайтов»; 'external' → все с внешних сервисов, так и говори; 'mixed' → БОЛЬШИНСТВО свои плюс есть внешний сервис (напр. шрифты/аналитика) — формулируй «в основном стили/скрипты самого сайта, плюс внешний сервис», не приписывай всё внешним; 'unknown' → не строй догадок о происхождении.
- Тон простой и дружелюбный, без жаргона. Нужен технический термин — коротко поясни в скобках.
- diy: true, если владелец реально может сделать сам (поставить плагин, включить настройку); false, если нужен разработчик.
- Не обещай конкретную экономию времени — говори качественно («станет заметно быстрее»).

Верни СТРОГО JSON-массив, без пояснений и без текста вокруг. Каждый элемент строго такой формы:
{"groupId":"<из входа, не менять>","title":"<короткий заголовок-выгода>","whatsWrong":"<1-2 предложения простыми словами>","whyItMatters":"<1-2 предложения про бизнес: скорость, отказы, покупатели>","howToFix":["<конкретный шаг>","<шаг>"],"diy":true|false}`;

// Тип ресурса — качественный сигнал (css/js/font/…), не число: заземляет прозу,
// чтобы модель не советовала «defer скриптов» там, где в списке одни стили.
const KIND_BY_EXT = {
  css: 'css', js: 'js', mjs: 'js',
  woff: 'font', woff2: 'font', ttf: 'font', otf: 'font', eot: 'font',
  png: 'image', jpg: 'image', jpeg: 'image', webp: 'image', avif: 'image', gif: 'image', svg: 'image',
};

export function describeResources(topResources = [], pageUrl = '') {
  let pageHost = '';
  try { pageHost = new URL(pageUrl).hostname.replace(/^www\./, ''); } catch {}
  const kinds = new Set();
  let own = 0, ext = 0;
  for (const r of topResources) {
    let u;
    try { u = new URL(r.url); } catch { continue; }
    const dot = (u.pathname.match(/\.([a-z0-9]+)$/i)?.[1] || '').toLowerCase();
    if (KIND_BY_EXT[dot]) kinds.add(KIND_BY_EXT[dot]);
    else if (/fonts\.googleapis\.com/.test(u.hostname)) kinds.add('css'); // Google Fonts CSS без расширения
    const host = u.hostname.replace(/^www\./, '');
    if (!pageHost) continue;
    if (host === pageHost) own++; else ext++;
  }
  // party: чьи файлы преобладают — чтобы модель не называла свои файлы «сторонними».
  let party = 'unknown';
  if (own || ext) party = ext === 0 ? 'own' : own === 0 ? 'external' : 'mixed';
  return { kinds: [...kinds], party };
}

// Вход для модели: только качественные сигналы, без чисел и URL — чтобы
// нечего было «переписать» в цифру.
export function buildModelInput(factsheet, problems = factsheet.problems) {
  return {
    url: factsheet.url,
    stack: factsheet.detectedStack,
    stackConfidence: factsheet.stackConfidence,
    problems: problems.map((p) => ({
      groupId: p.groupId,
      problem: p.title,
      affectedMetrics: p.affectedMetrics,
      isLcpRelated: p.isLcpRelated,
      effort: p.effort,
      quickWin: p.isQuickWin,
      resources: describeResources(p.topResources, factsheet.url),
    })),
  };
}
