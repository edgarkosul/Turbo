// core/cards.mjs
//
// Этап 2 — генерация карточек: проза от модели + числа от кода, сшивка по groupId.
// Кэш готовых текстов по «сигнатуре проблемы» (группа + диапазон экономии + стек),
// чтобы не гонять модель на одинаковых по сути проблемах разных сайтов.

import { SYSTEM_PROMPT, buildModelInput, PROMPT_VERSION } from './prompt.mjs';
import { classifyResources } from './resources.mjs';
import { callClaude } from './claude.mjs';

// Достаём JSON-массив из ответа модели: снимаем ```-заборы, берём [...].
export function parseCards(text) {
  const cleaned = String(text).replace(/```(?:json)?/gi, '');
  const m = cleaned.match(/\[[\s\S]*\]/);
  const cards = JSON.parse(m ? m[0] : cleaned);
  if (!Array.isArray(cards)) throw new Error('ожидал JSON-массив карточек');
  return cards;
}

// Диапазон экономии — грубые корзины, чтобы близкие по величине проблемы
// делили один кэш прозы.
function savingsBucket(ms) {
  if (!ms) return '0';
  if (ms < 500) return 's';
  if (ms < 2000) return 'm';
  if (ms < 5000) return 'l';
  return 'xl';
}

// Типы ресурсов входят в сигнатуру: проза для css-only ≠ проза для js —
// иначе кэш подсунул бы совет «defer скриптов» проблеме из одних стилей.
export function signatureFor(problem, stack = [], pageUrl = '') {
  const stackKey = [...stack].sort().join('+') || 'none';
  const { kinds, firstParty, thirdParty } = classifyResources(problem.topResources, pageUrl);
  const party = !firstParty.length && !thirdParty.length ? 'na'
    : !thirdParty.length ? 'own' : !firstParty.length ? 'ext' : 'mixed';
  const rkey = `${kinds.slice().sort().join('') || 'na'}.${party}`;
  // v<PROMPT_VERSION> — правки промпта инвалидируют кэш прозы.
  return `v${PROMPT_VERSION}|${problem.groupId}|${savingsBucket(problem.estimatedSavingsMs)}|${stackKey}|${rkey}`;
}

// Одна карточка: проза — от модели, ВСЕ числа/ресурсы — из фактшита.
export function stitchCard(prose, problem) {
  return {
    groupId: problem.groupId,
    title: prose?.title || problem.title,
    whatsWrong: prose?.whatsWrong ?? '',
    whyItMatters: prose?.whyItMatters ?? '',
    howToFix: Array.isArray(prose?.howToFix) ? prose.howToFix : [],
    diy: typeof prose?.diy === 'boolean' ? prose.diy : problem.effort === 'low',
    // ниже — только из кода, модель на это не влияет:
    estimatedSavingsMs: problem.estimatedSavingsMs,
    affectedMetrics: problem.affectedMetrics,
    isLcpRelated: problem.isLcpRelated,
    isQuickWin: problem.isQuickWin,
    effort: problem.effort,
    topResources: problem.topResources,
  };
}

// factsheet → карточки. opts.cache — Map сигнатура→проза (переиспользуется между
// сайтами/запусками). opts.call — инъекция клиента для тестов.
export async function generateCards(factsheet, opts = {}) {
  const cache = opts.cache ?? new Map();
  const call = opts.call ?? callClaude;
  const stack = factsheet.detectedStack ?? [];

  const proseByGroup = new Map();
  const need = [];
  for (const p of factsheet.problems) {
    const sig = signatureFor(p, stack, factsheet.url);
    if (cache.has(sig)) proseByGroup.set(p.groupId, cache.get(sig));
    else need.push(p);
  }

  let usage = null;
  if (need.length) {
    const input = buildModelInput(factsheet, need);
    const { text, usage: u } = await call({
      system: SYSTEM_PROMPT,
      user: JSON.stringify(input, null, 2),
      maxTokens: Math.min(600 + need.length * 320, 4096),
    });
    usage = u;
    const validIds = new Set(need.map((n) => n.groupId));
    for (const c of parseCards(text)) {
      if (!validIds.has(c.groupId)) continue; // отбрасываем выдуманные группы
      const prose = {
        title: c.title, whatsWrong: c.whatsWrong, whyItMatters: c.whyItMatters,
        howToFix: c.howToFix, diy: c.diy,
      };
      proseByGroup.set(c.groupId, prose);
      const p = need.find((n) => n.groupId === c.groupId);
      cache.set(signatureFor(p, stack, factsheet.url), prose);
    }
  }

  const cards = factsheet.problems.map((p) => stitchCard(proseByGroup.get(p.groupId), p));
  return { cards, usage, generated: need.length, reused: factsheet.problems.length - need.length };
}
