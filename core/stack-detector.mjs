// stack-detector.mjs
//
// Детектор технологического стека по результату Lighthouse / PageSpeed Insights.
// Вход: объект lhr (Lighthouse Result) ЛИБО полный ответ PSI (тогда берём .lighthouseResult).
// Выход: { detectedStack: string[], stackConfidence: 'high'|'medium'|'low'|'none', details: [...] }
//
// Два источника сигнала, оба УЖЕ лежат в JSON аудита — лишних запросов не нужно:
//   1) lhr.stackPacks         — собственная детекция Lighthouse (сильный сигнал)
//   2) network-requests URLs  — фингерпринтинг по путям ресурсов
//
// Для self-hosted Lighthouse (через Puppeteer) у вас дополнительно есть заголовки ответа
// и HTML — туда подключается полный MIT-ruleset enthec/webappanalyzer (см. блок в конце).

import { partyOf } from './resources.mjs';

// ── Фингерпринты по URL/путям ресурсов ───────────────────────────────────────
// strong: true — паттерн уникален настолько, что одного совпадения достаточно для уверенности.
// firstPartyOnly: true — ПУТЬ-фингерпринт (напр. /wp-content/, /media/jui/): его наличие
//   говорит о стеке сайта ТОЛЬКО на своём домене. На чужом URL (хотлинк картинки с
//   внешнего WP-блога) это чужие ассеты, не стек этого сайта. Host-фингерпринты
//   (cdn.shopify.com, wixstatic.com) — наоборот, законно сторонние: это CDN платформы.
//   Родилось на калибровке Joomla (tf-russia.ru): сайт хотлинкал картинки с
//   news.tfw2005.com/wp-content/ → детектор ложно решал, что сайт на WordPress.
const URL_FINGERPRINTS = [
  { tech: 'WordPress',   category: 'CMS',       strong: true,  firstPartyOnly: true,  pattern: /\/wp-(content|includes|json)\// },
  { tech: 'WooCommerce', category: 'Ecommerce', strong: true,  firstPartyOnly: true,  pattern: /\/plugins\/woocommerce\// },
  { tech: 'Shopify',     category: 'Ecommerce', strong: true,  pattern: /cdn\.shopify\.com|\.myshopify\.com/ },
  { tech: 'Next.js',     category: 'Framework', strong: true,  firstPartyOnly: true,  pattern: /\/_next\/static\// },
  { tech: 'Nuxt',        category: 'Framework', strong: true,  firstPartyOnly: true,  pattern: /\/_nuxt\// },
  // Livewire/Flux — библиотеки только для Laravel; их присутствие = Laravel.
  { tech: 'Laravel',     category: 'Framework', strong: true,  firstPartyOnly: true,  pattern: /\/livewire(-[a-z0-9]+)?\/livewire(\.min)?\.js|\/flux\/flux(\.min)?\.js/ },
  { tech: 'Gatsby',      category: 'Framework', strong: false, firstPartyOnly: true,  pattern: /\/page-data\/|gatsby-/ },
  { tech: 'Wix',         category: 'CMS',       strong: true,  pattern: /static\.wixstatic\.com|\.wix\.com/ },
  { tech: 'Squarespace', category: 'CMS',       strong: true,  pattern: /sqspcdn\.com|squarespace-cdn\.com|(?:assets|static1?)\.squarespace\.com/ },
  { tech: 'Webflow',     category: 'CMS',       strong: true,  pattern: /assets\.website-files\.com|\.webflow\.io/ },
  { tech: 'Drupal',      category: 'CMS',       strong: false, firstPartyOnly: true,  pattern: /\/sites\/(default|all)\/files\// },
  { tech: 'Bitrix',      category: 'CMS',       strong: true,  firstPartyOnly: true,  pattern: /\/bitrix\// },
  { tech: 'Magento',     category: 'Ecommerce', strong: false, firstPartyOnly: true,  pattern: /\/static\/version\d+\/|\/mage\// },
  { tech: 'Joomla',      category: 'CMS',       strong: false, firstPartyOnly: true,  pattern: /\/media\/jui\/|\/components\/com_/ },
  { tech: 'Framer',      category: 'CMS',       strong: true,  pattern: /framerusercontent\.com/ },
  { tech: 'Cloudflare',  category: 'CDN',       strong: false, pattern: /cdnjs\.cloudflare\.com/ },
];

// Lighthouse зовёт свои stack-packs по id; нормализуем к человеческим названиям.
const STACKPACK_NAMES = {
  wordpress: 'WordPress', woocommerce: 'WooCommerce', drupal: 'Drupal',
  joomla: 'Joomla', magento: 'Magento', react: 'React', angular: 'Angular',
  'next.js': 'Next.js', nextjs: 'Next.js', wix: 'Wix', octobercms: 'OctoberCMS',
  amp: 'AMP', ezoic: 'Ezoic',
};

const CATEGORY_BY_TECH = Object.fromEntries(URL_FINGERPRINTS.map(f => [f.tech, f.category]));

// ── Основная функция ─────────────────────────────────────────────────────────
export function detectStack(input) {
  // Принимаем и сырой ответ PSI, и уже распакованный lhr.
  const lhr = input?.lighthouseResult ?? input ?? {};

  // tech -> Set сигналов, которыми он подтверждён ('stackPack' | 'url-strong' | 'url-weak')
  const hits = new Map();
  const add = (tech, signal) => {
    if (!tech) return;
    if (!hits.has(tech)) hits.set(tech, new Set());
    hits.get(tech).add(signal);
  };

  // 1) Собственная детекция Lighthouse
  for (const sp of lhr.stackPacks ?? []) {
    const name = STACKPACK_NAMES[String(sp.id).toLowerCase()] ?? sp.title ?? sp.id;
    add(name, 'stackPack');
  }

  // 2) Фингерпринтинг по URL сетевых запросов. Путь-фингерпринты (firstPartyOnly)
  // считаем только на СВОЁМ домене: чужой /wp-content/ (хотлинк) — не стек этого сайта.
  const pageUrl = lhr.finalUrl ?? lhr.requestedUrl ?? '';
  let pageHost = '';
  try { pageHost = new URL(pageUrl).hostname; } catch { /* нет домена страницы — не фильтруем */ }
  const requests = lhr.audits?.['network-requests']?.details?.items ?? [];
  for (const req of requests) {
    const url = req.url ?? '';
    // Если домен страницы известен — определяем принадлежность; иначе не ограничиваем.
    const firstParty = !pageHost || partyOf(url, pageUrl) === 'first';
    for (const fp of URL_FINGERPRINTS) {
      if (fp.firstPartyOnly && !firstParty) continue;
      if (fp.pattern.test(url)) add(fp.tech, fp.strong ? 'url-strong' : 'url-weak');
    }
  }

  // 3) (self-hosted) сюда подключается applyDeepFingerprints — см. конец файла.

  // ── Оценка уверенности по каждому tech ──────────────────────────────────────
  const details = [...hits.entries()].map(([tech, signals]) => ({
    tech,
    category: CATEGORY_BY_TECH[tech] ?? 'Detected by Lighthouse',
    confidence: scoreConfidence(signals),
    evidence: [...signals],
  }));

  // Сортируем: сначала самые уверенные, CMS/фреймворки приоритетнее CDN.
  const rank = { high: 3, medium: 2, low: 1 };
  details.sort((a, b) =>
    (rank[b.confidence] - rank[a.confidence]) ||
    ((b.category !== 'CDN') - (a.category !== 'CDN'))
  );

  // Общая уверенность = по самой сильной находке (это и есть "платформа сайта").
  const stackConfidence = details[0]?.confidence ?? 'none';

  return {
    detectedStack: details.map(d => d.tech),
    stackConfidence,
    details,
  };
}

function scoreConfidence(signals) {
  const strongUrl = signals.has('url-strong');
  const pack = signals.has('stackPack');
  const weakUrl = signals.has('url-weak');

  if (strongUrl && pack) return 'high';   // два независимых источника совпали
  if (strongUrl || pack) return 'medium'; // один надёжный сигнал
  if (weakUrl) return 'low';              // только неоднозначный намёк
  return 'low';
}

// ── Адаптер под фактшит для Claude API ───────────────────────────────────────
// Кладём в factsheet ровно то, что договаривались: пустой массив при низкой уверенности,
// чтобы модель ушла на общие рекомендации, а не выдумывала плагины.
export function stackForFactsheet(input) {
  const { detectedStack, stackConfidence, details } = detectStack(input);
  const trustworthy = details.filter(d => d.confidence !== 'low').map(d => d.tech);
  return {
    detectedStack: stackConfidence === 'low' ? [] : trustworthy,
    stackConfidence,
  };
}

// ── Демонстрация: node stack-detector.mjs ────────────────────────────────────
if (import.meta.url === `file://${process.argv[1]}`) {
  // Мини-мок в форме реального PSI JSON: WordPress + WooCommerce.
  const mockPsi = {
    lighthouseResult: {
      stackPacks: [{ id: 'wordpress', title: 'WordPress' }],
      audits: {
        'network-requests': {
          details: {
            items: [
              { url: 'https://shop.example.com/' },
              { url: 'https://shop.example.com/wp-content/themes/storefront/style.css' },
              { url: 'https://shop.example.com/wp-content/plugins/woocommerce/assets/css/woocommerce.css' },
              { url: 'https://shop.example.com/wp-includes/js/jquery/jquery.min.js' },
              { url: 'https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.0.0/css/all.min.css' },
            ],
          },
        },
      },
    },
  };

  console.log('Полная детекция:');
  console.dir(detectStack(mockPsi), { depth: null });
  console.log('\nЧто уходит в фактшит для Claude API:');
  console.dir(stackForFactsheet(mockPsi), { depth: null });
}
