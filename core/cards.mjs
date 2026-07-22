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

// Санитайзер выдуманных чисел: модель периодически проскакивает мимо правила
// («на 20-40%», «за 30 минут», «в 2 раза») — вычищаем в коде как последний рубеж
// принципа «числа считает код». Заменяем на качественные слова / убираем.
export function stripFabricatedNumbers(s) {
  if (typeof s !== 'string') return s;
  return s
    .replace(/\s*на\s+\d+(?:[–—-]\d+)?\s*%/gi, ' заметно')       // «меньше на 20-40%» → «меньше заметно»
    .replace(/\d+(?:[–—-]\d+)?\s*%/g, 'заметно')                  // «20-40%» → «заметно»
    .replace(/(^|\s)во?\s+\d+(?:[–—-]\d+)?\s*раз[а-яё]*/gi, '$1заметно') // «в 2 раза» → «заметно»
    .replace(/\s*(?:за|примерно за|всего за)\s+\d+(?:[–—-]\d+)?\s*(?:минут|час|секунд|дн|недел)[а-яё]*/gi, '') // «за 30 минут» → ∅
    .replace(/\s+([,.:;])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();
}
const clean = (s) => stripFabricatedNumbers(s);

// Одна карточка: проза — от модели, ВСЕ числа/ресурсы — из фактшита.
export function stitchCard(prose, problem) {
  return {
    groupId: problem.groupId,
    title: clean(prose?.title) || problem.title,
    whatsWrong: clean(prose?.whatsWrong ?? ''),
    whyItMatters: clean(prose?.whyItMatters ?? ''),
    howToFix: Array.isArray(prose?.howToFix) ? prose.howToFix.map(clean) : [],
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
    let parsed;
    try {
      parsed = parseCards(text);
    } catch (e) {
      // Диагностика: сам JSON.parse показывает лишь ~30 символов превью. Модель
      // иногда отвечает разговорным текстом вместо строгого JSON-массива (нарушение
      // системного промпта) — печатаем в stderr начало реального ответа, чтобы понять
      // причину (не тот шлюз/модель? урезан system? рефьюз?), не трогая stdout-контракт.
      console.error(`\n⚠️  parseCards не смог разобрать ответ модели (${text.length} симв.). Начало ответа:\n${text.slice(0, 600)}\n`);
      throw e;
    }
    const validIds = new Set(need.map((n) => n.groupId));
    for (const c of parsed) {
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
