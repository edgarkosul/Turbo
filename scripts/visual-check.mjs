// scripts/visual-check.mjs
//
// Визуальная приёмка в реальном браузере — обязательный шаг 4.5 калибровки
// (CALIBRATION.md). Что именно ищем и почему этого не видно из PSI — в шапке
// scripts/visual-probe.mjs; что считается дефектом — в core/visual.mjs.
//
//   npm run visual -- <url> [--desktop] [--no-throttle]
//
// Выход — факты, а не оценки: когда открылось содержимое и что осталось невидимым.
// Тот же замер умеет подмешиваться в отчёт: npm run analyze -- <url> --visual.

import { probeVisual } from './visual-probe.mjs';
import { visualProblems, visualReportLines } from '../core/visual.mjs';

const args = process.argv.slice(2);
const url = args.find((a) => !a.startsWith('--'));
const desktop = args.includes('--desktop');
const throttle = !args.includes('--no-throttle');

if (!url) {
  console.error('Укажи URL: node scripts/visual-check.mjs https://example.com [--desktop]');
  process.exit(1);
}

let probe;
try {
  probe = await probeVisual(url, { desktop, throttle });
} catch (e) {
  console.error(`❌ ${e.message}`);
  process.exit(1);
}

const found = visualProblems(probe);

console.log(`\n${url}  (${desktop ? 'десктоп 1920' : 'мобильный 412'}${throttle ? ', Slow 4G + CPU ×4' : ', без троттлинга'})`);
console.log('─'.repeat(64));
for (const line of visualReportLines(probe)) console.log(`  ${line}`);

console.log('');
if (found.length) {
  // Порог и трактовка — не здесь: их держит core/visual.mjs, тот же код, что решает
  // судьбу карточки в отчёте. Иначе приёмка и отчёт разошлись бы в оценках.
  for (const p of found) console.log(`  ⚠️  ${p.title}`);
  console.log('\n  Эти же находки попадут в отчёт: npm run analyze -- <url> --visual');
} else {
  console.log('  ✅ визуальных дефектов не найдено');
}
console.log('');
