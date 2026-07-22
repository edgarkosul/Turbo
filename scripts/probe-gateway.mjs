// scripts/probe-gateway.mjs
//
// Диагностика шлюза: проверяем, доносит ли он наш system-промпт до модели и
// пробивает ли assistant-префилл чужую агентную обёртку.
//
// Контекст (прод-инцидент 2026-07-22): на части запросов шлюз отвечал от имени
// агента «Kiro» — разговорной прозой вместо строгого JSON, как будто наш system
// заслонён чужим агентным промптом. Маршрутизация вероятностная: тот же вход,
// тот же ключ — иногда JSON, иногда «I'm Kiro…».
//
//   node --env-file=.env scripts/probe-gateway.mjs            # 4 прогона без префилла
//   node --env-file=.env scripts/probe-gateway.mjs --prefill  # 4 прогона с префиллом «[»
//   node --env-file=.env scripts/probe-gateway.mjs --runs 8
//
// Печатает классификацию каждого ответа: JSON / AGENT (разговорный) / OTHER.

import { callClaude } from '../core/claude.mjs';

const args = process.argv.slice(2);
const withPrefill = args.includes('--prefill');
const runsIdx = args.indexOf('--runs');
const runs = runsIdx >= 0 && /^\d+$/.test(args[runsIdx + 1] || '') ? +args[runsIdx + 1] : 4;

// Минимальный вход, воспроизводящий прод-триггер: короткий фактшит с 1 проблемой.
// Англ. как в боевом промпте (v15+): дешевле и репрезентативнее для probe.
const system = 'You return STRICTLY a JSON array, no explanations. Each element: {"groupId":"<from input>","title":"<string, in Russian>"}. No text outside the JSON.';
const user = JSON.stringify({
  url: 'https://www.siteko.net/',
  stack: ['Laravel'],
  problems: [{ groupId: 'render-blocking', problem: 'Загрузку блокируют CSS/JS', affectedMetrics: ['FCP', 'LCP'] }],
}, null, 2);

let json = 0, agent = 0, other = 0;
for (let i = 1; i <= runs; i++) {
  try {
    const { text } = await callClaude({
      system, user, maxTokens: 300,
      ...(withPrefill ? { prefill: '[' } : {}),
    });
    const t = text.trim();
    let kind;
    // ```json-забор — тоже валидный ответ: parseCards в проде его снимает.
    if (/^(\[|```)/.test(t)) { kind = 'JSON ✅'; json++; }
    else if (/\bI can see\b|\bI'm \w+\b|How would you like|What would you like/i.test(t)) { kind = 'AGENT ❌'; agent++; }
    else { kind = 'OTHER ⚠️'; other++; }
    console.log(`#${i} ${kind}  |  ${t.slice(0, 100).replace(/\n/g, ' ')}`);
  } catch (e) {
    other++;
    console.log(`#${i} ERROR: ${e.message}`);
  }
}
console.log(`\nИтого (prefill=${withPrefill ? 'да' : 'нет'}): JSON=${json} AGENT=${agent} OTHER=${other} из ${runs}`);
