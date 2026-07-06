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
import { fetchSlimPsi, looksLikeUrl, normalizeUrl } from './psi.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FIX = join(ROOT, 'fixtures');

const args = process.argv.slice(2);
const asJson = args.includes('--json');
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

  // Числа-«эффект» показываем только при наличии полевых данных: без реальных
  // пользователей lab-«potential savings» не соответствует никакому факту.
  const showMs = !!fs.field;
  console.log(`\nПроблемы по приоритету (${fs.problems.length}):\n`);
  fs.problems.forEach((p, i) => {
    const tags = [
      p.isLcpRelated ? 'LCP' : null,
      p.isQuickWin ? '⚡быстрая победа' : null,
    ].filter(Boolean).join('  ');
    const effort = `усилия: ${p.effort}`;
    const ms = showMs && p.estimatedSavingsMs ? `эффект ~${p.estimatedSavingsMs} мс  ·  ` : '';
    const metrics = p.affectedMetrics.length ? `{${p.affectedMetrics.join(',')}}` : '';
    console.log(`${String(i + 1).padStart(2)}. ${p.title}`);
    console.log(`    ${ms}${effort}  ${metrics}  ${tags}`);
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
