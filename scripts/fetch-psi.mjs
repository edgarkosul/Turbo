// scripts/fetch-psi.mjs
//
// Этап 1.1 — сборщик фикстур. URL → PageSpeed Insights API (performance, mobile)
// → fixtures/<домен>.json (полный ответ PSI, чтобы дальше гонять анализ по нему,
// не тратя квоту и время на повторные аудиты).
//
// Запуск:
//   npm run fetch-psi                 # весь список из scripts/corpus.txt
//   npm run fetch-psi -- <url> [url]  # только указанные URL
//   npm run fetch-psi -- --force      # перекачать даже то, что уже собрано
//
// По умолчанию уже собранные фикстуры пропускаются — сбор резюмируемый.

import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { detectStack } from '../core/stack-detector.mjs';
import { slimPsi } from './slim-psi.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const FIXTURES_DIR = join(ROOT, 'fixtures');
const CORPUS_FILE = join(HERE, 'corpus.txt');

const API_KEY = process.env.PAGESPEED_API_KEY;
// Один аудит PSI бывает долгим (тяжёлые сайты — CNN и т.п.). По умолчанию 90 c,
// для медленных можно поднять: PSI_TIMEOUT_MS=180000 npm run fetch-psi -- <url>
const REQUEST_TIMEOUT_MS = Number(process.env.PSI_TIMEOUT_MS ?? 90_000);

const args = process.argv.slice(2);
const force = args.includes('--force');
const full = args.includes('--full'); // по умолчанию сохраняем ужатую фикстуру
const urlArgs = args.filter((a) => !a.startsWith('--'));

function corpusUrls() {
  return readFileSync(CORPUS_FILE, 'utf8')
    .split('\n')
    .map((l) => l.replace(/#.*$/, '').trim())
    .filter(Boolean);
}

// stackoverflow.com/foo → stackoverflow.com.json; www. отбрасываем.
function fixtureNameFor(url) {
  const host = new URL(url).hostname.replace(/^www\./, '');
  return `${host}.json`;
}

async function fetchPsi(url) {
  const api = new URL('https://www.googleapis.com/pagespeedonline/v5/runPagespeed');
  api.searchParams.set('url', url);
  api.searchParams.set('strategy', 'mobile');
  api.searchParams.set('category', 'performance');
  if (API_KEY) api.searchParams.set('key', API_KEY);

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(api, { signal: ctrl.signal });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(`${res.status} ${data?.error?.message ?? JSON.stringify(data)}`);
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  if (!API_KEY) {
    console.error('❌ Нет PAGESPEED_API_KEY в .env');
    process.exit(1);
  }
  mkdirSync(FIXTURES_DIR, { recursive: true });

  const urls = urlArgs.length ? urlArgs : corpusUrls();
  console.log(`Собираю ${urls.length} сайт(ов) → fixtures/  (force=${force})\n`);

  let saved = 0, skipped = 0, failed = 0;

  for (const url of urls) {
    let name;
    try {
      name = fixtureNameFor(url);
    } catch {
      console.error(`❌ ${url}: не URL, пропускаю`);
      failed++;
      continue;
    }
    const dest = join(FIXTURES_DIR, name);

    if (!force && existsSync(dest)) {
      console.log(`⏭  ${name} — уже есть`);
      skipped++;
      continue;
    }

    process.stdout.write(`… ${url}  `);
    try {
      const data = await fetchPsi(url);
      writeFileSync(dest, JSON.stringify(full ? data : slimPsi(data), null, 2));
      // Быстрая проверка на глаз: стек + оценка.
      const { detectedStack, stackConfidence } = detectStack(data);
      const score = data?.lighthouseResult?.categories?.performance?.score;
      const perf = score != null ? Math.round(score * 100) : '?';
      const stack = detectedStack.length ? detectedStack.join(', ') : '—';
      console.log(`→ ${name}  [perf ${perf}] [стек: ${stack} / ${stackConfidence}]`);
      saved++;
    } catch (e) {
      console.log(`✗ ${e.message}`);
      failed++;
    }
  }

  console.log(`\nИтог: сохранено ${saved}, пропущено ${skipped}, ошибок ${failed}.`);
  if (failed) process.exit(1);
}

await main();
