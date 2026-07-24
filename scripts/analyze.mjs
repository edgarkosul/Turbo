// scripts/analyze.mjs
//
// Этап 1.7 — CLI-прогон: фикстура → читаемая таблица проблем по приоритету.
// Главная проверка этапа: пройтись глазами и спросить «согласен ли я как
// специалист с этим списком и порядком?». Расхождения → правки весов (1.4)
// и групп (1.3).
//
//   npm run analyze -- woocommerce.com          # по имени из fixtures/
//   npm run analyze -- fixtures/nextjs.org.json  # по пути
//   npm run analyze -- woocommerce.com --json    # сырой фактшит
//   npm run analyze -- viewvision.ru --visual    # + замер живым браузером (см. core/visual.mjs)

import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { buildFactsheet, validateFactsheet } from '../core/factsheet.mjs';
import { verdictBanner } from '../core/verdict.mjs';
import { applyCrawl } from '../core/crawl.mjs';
import { collectCrossPage } from './crawl-run.mjs';
import { fetchSlimPsi, fetchSlimPsiMedian, looksLikeUrl, normalizeUrl } from './psi.mjs';
import { visualReportLines } from '../core/visual.mjs';
import { visualForReport } from './visual-probe.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FIX = join(ROOT, 'fixtures');

const args = process.argv.slice(2);
const asJson = args.includes('--json');
const doCrawl = args.includes('--crawl');   // прогнать 2 доп. страницы: где ассеты грузятся зря
const fresh = args.includes('--fresh');     // игнорировать сохранённую фикстуру, мерить живьём
const doVisualForce = args.includes('--visual-force'); // поднять браузер минуя префильтр по HTML
const doVisual = args.includes('--visual') || doVisualForce; // + замер живым браузером: заставка, непроявившиеся блоки
const { runs, consumedIdx } = parseRuns(args); // --runs N: медиана N живых прогонов
const target = args.find((a, i) => !a.startsWith('--') && i !== consumedIdx);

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
  const candidates = [
    name,
    join(FIX, name),
    join(FIX, name.endsWith('.json') ? name : `${name}.json`),
  ];
  return candidates.find((p) => existsSync(p)) ?? null;
}

function listFixtures() {
  const files = readdirSync(FIX).filter((f) => f.endsWith('.json'));
  console.log('Доступные фикстуры:');
  for (const f of files) console.log('  •', f.replace(/\.json$/, ''));
  console.log('\nЗапуск: npm run analyze -- <имя>');
}

const CWV_LABEL = { lcp: 'LCP', fcp: 'FCP', cls: 'CLS', tbt: 'TBT', speedIndex: 'SI', tti: 'TTI' };

function printReport(fs) {
  console.log('\n' + '═'.repeat(64));
  console.log(fs.url ?? '(url неизвестен)');
  const stack = fs.detectedStack.length ? fs.detectedStack.join(', ') : '— не определён';
  console.log(`Стек: ${stack}  (уверенность: ${fs.stackConfidence})`);

  // Core Web Vitals (LAB, throttled mobile)
  const cwv = Object.entries(fs.coreWebVitals)
    .filter(([, v]) => v && v.display)
    .map(([k, v]) => `${CWV_LABEL[k] ?? k} ${v.display}${v.score != null ? ` (${Math.round(v.score * 100)})` : ''}`);
  console.log('Core Web Vitals (лаб): ' + (cwv.join('  ·  ') || '—'));
  console.log('─'.repeat(64));
  for (const line of verdictBanner(fs)) console.log(line);
  console.log('═'.repeat(64));

  // Замер браузера — отдельным блоком: это ДРУГОЙ источник, не PSI, и путать их
  // нельзя. Числа печатает код, ни одно из них в промпт не уходит.
  if (fs.visual) {
    console.log('\nВизуальная приёмка (наш браузер, Slow 4G + CPU ×4):');
    for (const line of visualReportLines(fs.visual)) console.log(`  ${line}`);
    console.log('─'.repeat(64));
  }

  if (!fs.problems.length) {
    console.log('\n✅ Провальных проблем нет — сайт можно честно похвалить.');
    return;
  }

  // Дев-инструмент для QA приоритета. «ранг» — внутренний относительный вес
  // (не «мс экономии»: см. prioritize.mjs). Владельцу это число не показываем.
  console.log(`\nПроблемы по приоритету (${fs.problems.length})  ·  «ранг» — внутр. вес, не wall-clock:\n`);
  fs.problems.forEach((p, i) => {
    const tags = [
      p.isLcpRelated ? 'LCP' : null,
      p.isQuickWin ? '⚡быстрая победа' : null,
    ].filter(Boolean).join('  ');
    const rank = p.estimatedSavingsMs ? `ранг ~${p.estimatedSavingsMs}  ·  ` : '';
    const metrics = p.affectedMetrics.length ? `{${p.affectedMetrics.join(',')}}` : '';
    console.log(`${String(i + 1).padStart(2)}. ${p.title}`);
    console.log(`    ${rank}усилия: ${p.effort}  ${metrics}  ${tags}`);
    if (p.topResources.length) {
      const r = p.topResources[0];
      let w = '';
      if (r.wastedBytes != null) w = `${Math.round(r.wastedBytes / 1024)} КБ лишних`;
      else if (r.wastedMs != null) w = `${Math.round(r.wastedMs)} мс`;
      else if (r.totalBytes != null) w = `${Math.round(r.totalBytes / 1024)} КБ`;
      console.log(`    напр.: ${r.url.slice(0, 72)}${w ? `  (${w})` : ''}`);
    }
  });
}

const relPath = (u) => { try { return new URL(u).pathname; } catch { return u; } };

// Кросс-страничный прогон: грузится ли ассет там, где он не нужен. 2 доп. PSI.
async function runCrawl(fs, homepagePsi) {
  const res = await collectCrossPage(fs.url, homepagePsi);
  if (!res) return;
  const { cross, pages } = res;

  console.log('\n' + '─'.repeat(64));
  console.log(`Кросс-страничный анализ (${pages.length} стр.): свои код/стили — на скольких страницах`);
  console.log('─'.repeat(64));
  for (const a of cross) {
    console.log(`  [${a.siteWide ? 'везде' : `${a.pages}/${a.total}`}] ${relPath(a.url).slice(0, 72)}`);
  }

  applyCrawl(fs, cross); // метит siteWide + собирает доп. кандидатов
  const confirmed = fs.problems.flatMap((p) => (p.topResources ?? []).filter((r) => r.siteWide).map((r) => relPath(r.url)));
  if (confirmed.length) {
    console.log('\n✅ Подтверждено — грузятся на всех страницах (кандидат на scope/lazy):');
    for (const c of [...new Set(confirmed)]) console.log(`   • ${c}`);
  }
  if (fs.crawl?.extraCandidates?.length) {
    console.log('\n➕ Ещё грузятся везде (не попали в проблемы, но нужны не на каждой странице):');
    for (const c of fs.crawl.extraCandidates) console.log(`   • ${c.name}  (${relPath(c.url)})`);
  }
}

async function loadPsi() {
  const fx = fresh ? null : resolveFixture(target);
  if (fx) {
    const when = statSync(fx).mtime.toISOString().slice(0, 16).replace('T', ' ');
    console.error(`⚠️  беру СОХРАНЁННУЮ фикстуру ${fx.split('/').pop()} (снимок от ${when}, НЕ живой сайт). Свежий замер: --fresh`);
    return JSON.parse(readFileSync(fx, 'utf8'));
  }
  if (target && looksLikeUrl(target)) {
    const url = normalizeUrl(target);
    try {
      if (runs > 1) {
        console.error(`… ${runs} прогона PSI для ${url}, берём медианный (гасим дисперсию)…`);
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
  if (target) console.error(`Не нашёл ни фикстуру, ни валидный URL: ${target}\n`);
  listFixtures();
  process.exit(target ? 1 : 0);
}

const visual = await visualForReport(psi, target, doVisual, { force: doVisualForce });
const fs = buildFactsheet(psi, { visual });

const { ok, errors } = validateFactsheet(fs);
if (!ok) console.error('⚠️  фактшит не прошёл валидацию:', errors.join('; '));

if (asJson) {
  console.log(JSON.stringify(fs, null, 2));
} else {
  printReport(fs);
}

if (doCrawl) {
  if (target && looksLikeUrl(target)) await runCrawl(fs, psi);
  else console.error('\n(--crawl работает только для живого URL, не для фикстуры)');
}
