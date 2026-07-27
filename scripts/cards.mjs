// scripts/cards.mjs
//
// Этап 2 — CLI генерации карточек: фикстура → фактшит → карточки (проза + числа).
// Кэш прозы по сигнатуре в .cache/cards.json (переживает запуски, экономит вызовы).
//
//   npm run cards -- woocommerce.com          # читаемые карточки
//   npm run cards -- nextjs.org --json        # карточки в JSON
//   npm run cards -- woocommerce.com --no-cache
//   npm run cards -- viewvision.ru --visual   # + дефекты, которых PSI не видит
//
// Требует ключи в окружении — запускать через --env-file=.env (см. package.json).

import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { buildFactsheet } from '../core/factsheet.mjs';
import { generateCards } from '../core/cards.mjs';
import { costOf } from '../core/claude.mjs';
import { verdictBanner, isGoodSite, buildHeadline, ruDisplay, METRIC_RU } from '../core/verdict.mjs';
import { THEMES } from '../core/groups.mjs';
import { partyOf } from '../core/resources.mjs';
import { applyCrawl } from '../core/crawl.mjs';
import { collectCrossPage } from './crawl-run.mjs';
import { fetchSlimPsi, fetchSlimPsiMedian, looksLikeUrl, normalizeUrl } from './psi.mjs';
import { visualForReport } from './visual-probe.mjs';
import { visualCardLines } from '../core/visual.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FIX = join(ROOT, 'fixtures');
// Кэш по умолчанию — в репо (dev); TURBO_CACHE_DIR переопределяет. На проде это
// обязано быть writable-место ВНЕ релиза (releases/* принадлежат deploy, CLI идёт
// под www-data, да и кэш в релизе умирал бы с каждым деплоем): shared/cache.
const CACHE_DIR = process.env.TURBO_CACHE_DIR || join(ROOT, '.cache');
const CACHE_FILE = join(CACHE_DIR, 'cards.json');

const args = process.argv.slice(2);
const asJson = args.includes('--json');
const noCache = args.includes('--no-cache');
const doCrawl = args.includes('--crawl');   // +2 PSI: подтвердить глобальные ассеты по страницам
const doVisualForce = args.includes('--visual-force'); // поднять браузер минуя префильтр по HTML
const doVisual = args.includes('--visual') || doVisualForce; // + замер живым браузером: заставка, непроявившиеся блоки
const fresh = args.includes('--fresh');     // игнорировать сохранённую фикстуру, мерить живьём
const { runs, consumedIdx } = parseRuns(args); // --runs N: медиана N живых прогонов (гасит дисперсию)
const target = args.find((a, i) => !a.startsWith('--') && i !== consumedIdx);

// --runs=N или --runs N; без значения — 3. Возвращает consumedIdx, чтобы значение
// не приняли за target.
function parseRuns(a) {
  const eq = a.find((x) => x.startsWith('--runs='));
  if (eq) return { runs: Math.max(1, parseInt(eq.split('=')[1], 10) || 1), consumedIdx: -1 };
  const i = a.indexOf('--runs');
  if (i < 0) return { runs: 1, consumedIdx: -1 };
  if (a[i + 1] && /^\d+$/.test(a[i + 1])) return { runs: Math.max(1, parseInt(a[i + 1], 10)), consumedIdx: i + 1 };
  return { runs: 3, consumedIdx: -1 };
}

function resolveFixture(name) {
  if (!name) return null;
  for (const p of [name, join(FIX, name), join(FIX, name.endsWith('.json') ? name : `${name}.json`)])
    if (existsSync(p)) return p;
  return null;
}

function loadCache() {
  if (noCache || !existsSync(CACHE_FILE)) return new Map();
  try { return new Map(Object.entries(JSON.parse(readFileSync(CACHE_FILE, 'utf8')))); }
  catch { return new Map(); }
}
function saveCache(cache) {
  if (noCache) return;
  // Кэш — оптимизация: сбой записи (EACCES на проде и т.п.) не должен ронять
  // УДАВШИЙСЯ прогон — карточки уже сгенерированы и должны дойти до пользователя.
  try {
    mkdirSync(CACHE_DIR, { recursive: true });
    writeFileSync(CACHE_FILE, JSON.stringify(Object.fromEntries(cache), null, 2));
  } catch (e) {
    console.error(`⚠️  Кэш прозы не сохранён (${e.code ?? e.message}): ${CACHE_FILE} — прогон не пострадал, но повторные запуски будут звать модель заново. Задайте TURBO_CACHE_DIR с правом записи.`);
  }
}

// URL виновника компактно: хост + имя файла (без длинного пути и хэшей — но имя целиком).
function shortResource(u) {
  try {
    const { hostname, pathname } = new URL(u);
    const host = hostname.replace(/^www\./, '');
    const file = pathname.split('/').filter(Boolean).pop() || '/';
    return file === '/' ? host : `${host}/…/${file}`;
  } catch { return u.slice(0, 60); }
}

// Состояние метрики из ИЗМЕРЕННЫХ данных (не выдуманная дельта). LCP→lcp и т.п.
const CWV_KEY = { LCP: 'lcp', FCP: 'fcp', TBT: 'tbt', CLS: 'cls', INP: 'inp' };
function ratingWord(score) {
  if (score == null) return '';
  if (score >= 0.9) return 'хорошо';
  if (score >= 0.5) return 'средне';
  return 'плохо';
}
// Формулировка для владельца: сначала смысл по-русски, аббревиатура — вторым.
// «Появление основного содержимого (LCP): 7,8 с — плохо».
function metricStanding(fs, metric) {
  const v = fs.coreWebVitals?.[CWV_KEY[metric] ?? '']; // измеренное значение (лаб)
  if (!v || !v.display) return null;
  const word = ratingWord(v.score);
  const name = METRIC_RU[metric] ?? metric;
  return `${name} (${metric}): ${ruDisplay(v.display)}${word ? ` — ${word}` : ''}`;
}

// Аварийный вывод без прозы (шлюз недоступен): вердикт + факты по проблемам.
function printReportFallback(fs) {
  console.log('\n' + '═'.repeat(64));
  console.log(fs.url ?? '(url неизвестен)');
  console.log(`Стек: ${fs.detectedStack.join(', ') || '— не определён'}`);
  console.log('─'.repeat(64));
  for (const line of verdictBanner(fs)) console.log(line);
  console.log('═'.repeat(64));
  fs.problems.forEach((p, i) => {
    const standing = p.affectedMetrics.map((m) => metricStanding(fs, m)).filter(Boolean);
    console.log(`\n${i + 1}. ${p.title}  ·  усилия: ${p.effort}`);
    if (p.topResources?.length) {
      const files = p.topResources.slice(0, 4).map((r) =>
        partyOf(r.url, fs.url) === 'third' ? `${shortResource(r.url)} (сторонний)` : shortResource(r.url));
      console.log(`   Какие файлы: ${files.join(', ')}`);
    }
    if (standing.length) console.log(`   Влияет на: ${standing.join(', ')}`);
  });
}

function printCards(fs, cards) {
  console.log('\n' + '═'.repeat(64));
  console.log(fs.url ?? '(url неизвестен)');
  console.log(`Стек: ${fs.detectedStack.join(', ') || '— не определён'}`);
  console.log('─'.repeat(64));
  for (const line of verdictBanner(fs)) console.log(line);
  console.log('═'.repeat(64));
  if (!cards.length) {
    // При недостоверном измерении шапка уже предупредила — не хвалим пустую заглушку.
    if (!fs.verdict?.unreliable) console.log('\n✅ Провальных проблем нет — сайт можно честно похвалить.');
    return;
  }
  if (isGoodSite(fs.verdict)) {
    console.log('\nНиже — куда можно ещё выжать на медленном мобильном (не срочно):');
  }
  cards.forEach((c, i) => {
    const tags = [c.isQuickWin ? '⚡быстрая победа' : null, c.isLcpRelated ? 'LCP' : null, c.diy ? 'сам' : 'нужен разработчик'].filter(Boolean).join('  ·  ');
    console.log(`\n${i + 1}. ${c.title}   (${tags})`);
    console.log(`   Что не так: ${c.whatsWrong}`);
    console.log(`   Почему важно: ${c.whyItMatters}`);
    if (c.howToFix.length) {
      console.log('   Как починить:');
      for (const step of c.howToFix) console.log(`     • ${step}`);
    }
    if (c.topResources?.length) {
      const files = c.topResources.slice(0, 4).map((r) => {
        const s = shortResource(r.url);
        return partyOf(r.url, fs.url) === 'third' ? `${s} (сторонний)` : s;
      });
      console.log(`   Какие файлы: ${files.join(', ')}`);
    }
    // Дефекты из живого браузера: у них нет файла-виновника, зато есть измеренные
    // числа. Печатает их КОД — в промпт они не уходят.
    for (const line of visualCardLines(fs.visual, c.groupId)) console.log(`   ${line}`);
    // Кросс-страничный факт (только с --crawl): ассет грузится на всех проверенных
    // страницах, даже там, где его виджета нет → подтверждённый рычаг scope/lazy.
    const confirmed = (c.topResources ?? []).filter((r) => r.siteWide).map((r) => shortResource(r.url));
    if (confirmed.length) {
      console.log(`   ✅ Подтверждено краулингом: ${confirmed.join(', ')} грузятся на всех страницах — можно грузить точечно.`);
    }
    // НЕ показываем вымышленную «экономию X мс» (см. prioritize.mjs): вместо этого —
    // измеренное состояние затронутых метрик. Это реальные числа, а не дельта-обещание.
    const standing = c.affectedMetrics.map((m) => metricStanding(fs, m)).filter(Boolean);
    if (standing.length) console.log(`   Влияет на: ${standing.join(', ')}`);
    else if (c.affectedMetrics.length) console.log(`   Влияет на: ${c.affectedMetrics.join(', ')}`);
  });

  if (fs.crawl?.extraCandidates?.length) {
    console.log('\n➕ Ещё библиотеки грузятся на всех страницах, хотя нужны не везде (кандидаты на точечную загрузку):');
    console.log(`   ${fs.crawl.extraCandidates.map((c) => c.name).join(', ')}`);
  }
}

// Полный машиночитаемый отчёт для веб-UI (turbo.siteko.net): вердикт + шапка +
// измеренные метрики + карточки. Это КОНТРАКТ с Laravel-джобой RunTurboAnalysis —
// меняешь форму, меняй и потребителя. Числа здесь уже посчитаны кодом (см.
// философию проекта), прозе добавлять нечего.
// run — итог генерации прозы: { usage, generated, reused }. Пустой объект значит
// «платных вызовов не было» (сайт без проблем): именно 0 ₽, а не «неизвестно».
function buildJsonReport(fs, cards, run = {}) {
  return {
    contractVersion: 1,
    url: fs.url,
    stack: fs.detectedStack,
    stackConfidence: fs.stackConfidence,
    performanceScore: fs.performanceScore,
    verdict: fs.verdict,
    // Шапка первого экрана: диагноз + последствие для посетителя. UI показывает
    // её вместо методики — методика уходит в пояснение «как проходит проверка».
    headline: buildHeadline(fs, cards.length),
    banner: verdictBanner(fs),
    themes: THEMES,
    coreWebVitals: fs.coreWebVitals,
    field: fs.field,
    cards: cards.map((c) => ({
      ...c,
      topResources: (c.topResources ?? []).map((r) => ({
        url: r.url,
        short: shortResource(r.url),
        siteWide: r.siteWide === true,
        third: partyOf(r.url, fs.url) === 'third',
      })),
      standing: c.affectedMetrics.map((m) => metricStanding(fs, m)).filter(Boolean),
      // Измеренные факты дефектов из браузера — там, где topResources пуст по
      // построению. Массив строк, готовых к показу; пуст у обычных карточек.
      measured: visualCardLines(fs.visual, c.groupId),
    })),
    crawlExtras: fs.crawl?.extraCandidates?.map((c) => c.name) ?? [],
    // Расход прогона. До сих пор цена уходила только в stderr-итог, то есть
    // терялась: потребитель (Laravel) хранит отчёт, но не знает, сколько он стоил.
    // costRub — рубли всего прогона, null ТОЛЬКО когда вызовы были, а шлюз цену не
    // отдал (честное «неизвестно»); 0 — когда платить было не за что.
    usage: run.usage ?? null,
    costRub: run.usage ? costOf(run.usage) : 0,
    cardsGenerated: run.generated ?? 0,
    cardsReused: run.reused ?? 0,
    generatedAt: new Date().toISOString(),
  };
}

// Фикстура есть — читаем её (но громко предупреждаем: это НЕ живой сайт); нет или
// --fresh — гоним PSI вживую. Футган цикла «оптимизировал → перегнал»: сохранённая
// фикстура молча отдавала до-деплойный снимок.
async function loadPsi() {
  const fx = fresh ? null : resolveFixture(target);
  if (fx) {
    const when = statSync(fx).mtime.toISOString().slice(0, 16).replace('T', ' ');
    console.error(`⚠️  беру СОХРАНЁННУЮ фикстуру ${fx.split('/').pop()} (снимок от ${when}, НЕ живой сайт).`);
    console.error(`    Для свежего замера: npm run cards -- ${target} --fresh`);
    return JSON.parse(readFileSync(fx, 'utf8'));
  }
  if (target && looksLikeUrl(target)) {
    const url = normalizeUrl(target);
    try {
      if (runs > 1) {
        console.error(`… ${runs} прогона PSI для ${url} и берём медианный (гасим дисперсию, ~${runs}×10–40 c)…`);
        const { median, scores, medianScore } = await fetchSlimPsiMedian(url, {
          runs, onProgress: (i, n) => console.error(`  прогон ${i + 1}/${n}…`),
        });
        console.error(`  скоры прогонов: ${scores.join(' / ')} → медиана ${medianScore}`);
        return median;
      }
      console.error(`… запускаю PSI вживую для ${url} (~10–40 c)…`);
      return await fetchSlimPsi(url);
    } catch (e) { console.error(`❌ PSI не смог: ${e.message}`); process.exit(1); }
  }
  return null;
}

const psi = await loadPsi();
if (!psi) {
  console.error(target ? `Не нашёл ни фикстуру, ни валидный URL: ${target}\n` : 'Укажи сайт или URL.\n');
  console.log('Фикстуры:', readdirSync(FIX).filter((f) => f.endsWith('.json')).map((f) => f.replace(/\.json$/, '')).join(', '));
  process.exit(target ? 1 : 0);
}

// Дефекты, которых PSI не видит (заставка поверх страницы, непроявившиеся блоки).
// По флагу: замер стоит минуту и требует браузера, поэтому не по умолчанию.
const visual = await visualForReport(psi, target, doVisual, { force: doVisualForce });
const fs = buildFactsheet(psi, { visual });

// Опциональный кросс-страничный сигнал: метит siteWide-ассеты и доп. кандидатов.
if (doCrawl) {
  if (target && looksLikeUrl(target)) {
    const res = await collectCrossPage(fs.url, psi);
    if (res) applyCrawl(fs, res.cross);
  } else console.error('(--crawl работает только для живого URL, не для фикстуры)');
}

if (!fs.problems.length) {
  if (asJson) console.log(JSON.stringify(buildJsonReport(fs, []), null, 2));
  else printCards(fs, []);
  process.exit(0);
}

const cache = loadCache();
console.error(`… генерирую карточки (${fs.problems.length} проблем; из кэша возьмётся сколько сможет)…`);
let result;
try {
  result = await generateCards(fs, { cache });
} catch (e) {
  console.error(`\n❌ Не удалось сгенерировать прозу: ${e.message}`);
  console.error('Это сбой Anthropic-шлюза, не данных. Приоритеты и метрики ниже посчитаны — повторите позже для текста.\n');
  printReportFallback(fs);
  process.exit(2);
}
saveCache(cache);
// Цена прогона в строке итога: расход должен быть виден сразу, а не постфактум
// по балансу шлюза (разбор от 23.07 — калибровка съедала баланс незаметно).
const cost = costOf(result.usage);
console.error(`готово: сгенерено ${result.generated}, из кэша ${result.reused}${result.usage ? `, токенов out ${result.usage.output_tokens}` : ''}${cost != null ? `, ${cost.toFixed(2)} ₽` : ''}`);

if (asJson) console.log(JSON.stringify(buildJsonReport(fs, result.cards, result), null, 2));
else printCards(fs, result.cards);
