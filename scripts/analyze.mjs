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

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { buildFactsheet, validateFactsheet } from '../core/factsheet.mjs';
import { verdictBanner } from '../core/verdict.mjs';
import { extractLinks, pickCrawlTargets, firstPartyAssets, crossPageAssets } from '../core/crawl.mjs';
import { partyOf } from '../core/resources.mjs';
import { fetchSlimPsi, looksLikeUrl, normalizeUrl } from './psi.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FIX = join(ROOT, 'fixtures');

const args = process.argv.slice(2);
const asJson = args.includes('--json');
const doCrawl = args.includes('--crawl');   // прогнать 2 доп. страницы: где ассеты грузятся зря
const target = args.find((a) => !a.startsWith('--'));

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

const UA = 'Mozilla/5.0 (compatible; TurboAudit/0.1; +https://turbo.siteko.net)';

// Кросс-страничный прогон: грузится ли ассет там, где он не нужен. 2 доп. PSI.
async function runCrawl(fs, homepagePsi) {
  const home = fs.url;
  console.error(`\n… краулинг: беру ссылки с ${home} и прогоняю ещё 2 страницы (по ~10–40 c)…`);
  let html;
  try { html = await (await fetch(home, { headers: { 'User-Agent': UA } })).text(); }
  catch (e) { console.error(`  ⚠️  не смог получить HTML главной: ${e.message}`); return; }

  const targets = pickCrawlTargets(extractLinks(html, home), 2);
  if (!targets.length) { console.error('  ⚠️  внутренних ссылок не нашёл — краулинг пропущен.'); return; }

  const pages = [{ url: home, assets: firstPartyAssets(homepagePsi, home) }];
  for (const t of targets) {
    try {
      const psi = await fetchSlimPsi(t);
      pages.push({ url: t, assets: firstPartyAssets(psi, t) });
      console.error(`  ✓ ${t}`);
    } catch (e) { console.error(`  ✗ ${t}: ${e.message}`); }
  }
  if (pages.length < 2) { console.error('  ⚠️  мало страниц удалось прогнать — вывод пропущен.'); return; }

  const cross = crossPageAssets(pages);
  const path = (u) => { try { return new URL(u).pathname; } catch { return u; } };

  console.log('\n' + '─'.repeat(64));
  console.log(`Кросс-страничный анализ (${pages.length} стр.): свои код/стили — на скольких страницах`);
  console.log('─'.repeat(64));
  for (const a of cross) {
    const tag = a.siteWide ? 'везде' : `${a.pages}/${a.total}`;
    console.log(`  [${tag}] ${path(a.url).slice(0, 72)}`);
  }

  // Сверка с флаг-проблемами: свой ассет из карточки, что грузится ВЕЗДЕ →
  // подтверждённый глобальный рычаг (scope/lazy), даже без исходников.
  const siteWide = new Set(cross.filter((a) => a.siteWide).map((a) => a.url.split('?')[0]));
  const confirmed = [];
  for (const p of fs.problems) {
    for (const r of p.topResources ?? []) {
      const base = r.url.split('?')[0];
      if (partyOf(r.url, home) === 'first' && siteWide.has(base)) confirmed.push(path(base));
    }
  }
  if (confirmed.length) {
    console.log('\n✅ Подтверждено краулингом — грузятся на всех страницах (кандидат на scope/lazy):');
    for (const c of [...new Set(confirmed)]) console.log(`   • ${c}`);
  }
}

async function loadPsi() {
  const fx = resolveFixture(target);
  if (fx) return JSON.parse(readFileSync(fx, 'utf8'));
  if (target && looksLikeUrl(target)) {
    const url = normalizeUrl(target);
    console.error(`… нет фикстуры — запускаю PSI вживую для ${url} (~10–40 c)…`);
    try { return await fetchSlimPsi(url); }
    catch (e) { console.error(`❌ PSI не смог: ${e.message}`); process.exit(1); }
  }
  return null;
}

const psi = await loadPsi();
if (!psi) {
  if (target) console.error(`Не нашёл ни фикстуру, ни валидный URL: ${target}\n`);
  listFixtures();
  process.exit(target ? 1 : 0);
}

const fs = buildFactsheet(psi);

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
