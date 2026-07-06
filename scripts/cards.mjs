// scripts/cards.mjs
//
// Этап 2 — CLI генерации карточек: фикстура → фактшит → карточки (проза + числа).
// Кэш прозы по сигнатуре в .cache/cards.json (переживает запуски, экономит вызовы).
//
//   npm run cards -- woocommerce.com          # читаемые карточки
//   npm run cards -- nextjs.org --json        # карточки в JSON
//   npm run cards -- woocommerce.com --no-cache
//
// Требует ключи в окружении — запускать через --env-file=.env (см. package.json).

import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { buildFactsheet } from '../core/factsheet.mjs';
import { generateCards } from '../core/cards.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FIX = join(ROOT, 'fixtures');
const CACHE_DIR = join(ROOT, '.cache');
const CACHE_FILE = join(CACHE_DIR, 'cards.json');

const args = process.argv.slice(2);
const asJson = args.includes('--json');
const noCache = args.includes('--no-cache');
const target = args.find((a) => !a.startsWith('--'));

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
  mkdirSync(CACHE_DIR, { recursive: true });
  writeFileSync(CACHE_FILE, JSON.stringify(Object.fromEntries(cache), null, 2));
}

function printCards(fs, cards) {
  console.log('\n' + '═'.repeat(64));
  console.log(fs.url ?? '(url неизвестен)');
  console.log(`Стек: ${fs.detectedStack.join(', ') || '— не определён'}  ·  Оценка кода — числа ниже посчитаны, не выдуманы`);
  console.log('═'.repeat(64));
  if (!cards.length) { console.log('\n✅ Провальных проблем нет — сайт можно честно похвалить.'); return; }
  cards.forEach((c, i) => {
    const tags = [c.isQuickWin ? '⚡быстрая победа' : null, c.isLcpRelated ? 'LCP' : null, c.diy ? 'сам' : 'нужен разработчик'].filter(Boolean).join('  ·  ');
    const ms = c.estimatedSavingsMs ? `≈${c.estimatedSavingsMs} мс` : '—';
    console.log(`\n${i + 1}. ${c.title}   (${tags})`);
    console.log(`   Что не так: ${c.whatsWrong}`);
    console.log(`   Почему важно: ${c.whyItMatters}`);
    if (c.howToFix.length) {
      console.log('   Как починить:');
      for (const step of c.howToFix) console.log(`     • ${step}`);
    }
    console.log(`   Оценка ускорения: ${ms}${c.affectedMetrics.length ? `  {${c.affectedMetrics.join(',')}}` : ''}`);
  });
}

const path = resolveFixture(target);
if (!path) {
  console.error(target ? `Не нашёл фикстуру: ${target}\n` : 'Укажи фикстуру.\n');
  console.log('Доступные:', readdirSync(FIX).filter((f) => f.endsWith('.json')).map((f) => f.replace(/\.json$/, '')).join(', '));
  process.exit(target ? 1 : 0);
}

const fs = buildFactsheet(JSON.parse(readFileSync(path, 'utf8')));
if (!fs.problems.length) { printCards(fs, []); process.exit(0); }

const cache = loadCache();
console.error(`… генерирую карточки (${fs.problems.length} проблем; из кэша возьмётся сколько сможет)…`);
const { cards, usage, generated, reused } = await generateCards(fs, { cache });
saveCache(cache);
console.error(`готово: сгенерено ${generated}, из кэша ${reused}${usage ? `, токенов out ${usage.output_tokens}` : ''}`);

if (asJson) console.log(JSON.stringify(cards, null, 2));
else printCards(fs, cards);
