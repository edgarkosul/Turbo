// core/cards.mjs
//
// Этап 2 — генерация карточек: проза от модели + числа от кода, сшивка по groupId.
// Кэш готовых текстов по «сигнатуре проблемы» (группа + диапазон экономии + стек),
// чтобы не гонять модель на одинаковых по сути проблемах разных сайтов.

import { SYSTEM_PROMPT, buildModelInput, PROMPT_VERSION, iconFont as iconFontOf } from './prompt.mjs';
import { classifyResources, cacheTtlOf } from './resources.mjs';
import { callClaude } from './claude.mjs';

// Reasoning-модели (deepseek v4 и пр.) устроены иначе, чем Claude 4.x, под который
// калиброван пайплайн: (1) они тратят выходные токены на блок «thinking», и при
// тесном maxTokens не успевают выдать текст карточек → claude.mjs бросает «пустой
// ответ модели»; (2) они НЕ принимают assistant-prefill (как и поколение Claude 5:
// 400 «does not support assistant message prefill»). Флаг TURBO_REASONING_HEADROOM
// переключает генерацию под них: снимает префилл «[» и даёт бюджету место под
// thinking. Дефолт (флаг снят) — прежнее поведение под Claude 4.x бит-в-бит
// (префилл «[», maxTokens ≤ 4096), чтобы боевой Haiku ничего не заметил.
export function reasoningHeadroom() {
  const v = process.env.TURBO_REASONING_HEADROOM;
  return v === '1' || v === 'true' || v === 'yes' || v === 'on';
}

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
// Складывает токены по всем попыткам (успешным и неудачным по формату) — все
// они реально стоят денег, отчёт токенов должен это честно отражать.
function mergeUsage(a, b) {
  if (!a) return b ?? null;
  if (!b) return a;
  const out = { ...a };
  for (const k of Object.keys(b)) out[k] = (out[k] ?? 0) + (typeof b[k] === 'number' ? b[k] : 0);
  return out;
}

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

// Санитайзер TTL-честности. При ЖИВОМ кэше (TTL не 'none') нельзя писать, что файлы
// качаются «каждый раз / при каждом / при повторном визите» — посетитель, вернувшийся
// В ПРЕДЕЛАХ срока, берёт их из кэша и не ждёт; перезагрузка только ПОСЛЕ истечения.
// Промпт это запрещает предельно подробно и всё равно игнорируется ~в половине
// прогонов (culturaprof, замерено 4/8) — поэтому честность обеспечивает КОД, как со
// стрип-числами. При TTL='none' перезагрузка на каждом визите — правда, не трогаем.
// Работает только по карточке кэша и только над whatsWrong/whyItMatters, где живёт
// драматизация ПРОБЛЕМЫ; howToFix не трогаем — там «чтобы не качать каждый раз»
// это честное описание ПОЛЬЗЫ фикса, и подмена исказила бы смысл.
const CACHE_LIVE = new Set(['hours', 'days', 'weeks']);
export function honestifyCacheTtl(s, cacheTtl) {
  if (typeof s !== 'string' || !CACHE_LIVE.has(cacheTtl)) return s;
  // ВАЖНО: \w и \b в JS НЕ матчат кириллицу — используем классы [а-яё] (с флагом i
  // они же ловят верхний регистр). Границы слова задаём явными lookaround.
  return s
    .replace(/при\s+кажд[а-яё]*\s+(?:новом\s+)?(?:визите|посещении)/gi, 'по истечении срока хранения')
    .replace(/при\s+повторн[а-яё]*\s+(?:визите|посещении)/gi, 'при возвращении после этого срока')
    // «каждый раз», но НЕ «не каждый раз» (там смысл обратный — не трогаем).
    .replace(/(?<!не\s)кажд[а-яё]*\s+раз(?![а-яё])/gi, 'по истечении этого срока')
    .replace(/\s+([,.:;])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

// Группы, где починка физически живёт вне админки CMS: конфиг веб-сервера,
// панель хостинга, код шаблона. Здесь «можно самому» — обещание, которое владелец
// не выполнит, чем бы модель ни ответила.
const NEVER_DIY = new Set(['server-response', 'network']);

// «Можно самому» = владелец действительно доводит до конца сам. Модель знает стек
// и решает по существу, но код страхует два случая: группы вне админки в принципе
// и кэш статики без опознанной CMS (тогда это .htaccess/nginx, а не галочка).
export function isDiy(prose, problem, stack = []) {
  const model = typeof prose?.diy === 'boolean' ? prose.diy : problem.effort === 'low';
  if (!model) return false;
  if (NEVER_DIY.has(problem.groupId)) return false;
  if (problem.groupId === 'caching' && !stack.length) return false;
  return true;
}

// Санитайзер невозможного совета на карточке lcp. У фонового (CSS background) и
// текстового LCP атрибутов картинки нет ФИЗИЧЕСКИ: fetchpriority/loading=lazy/srcset
// к ним не прикрутить, а совет «переделай фон в <img>, чтобы повесить fetchpriority»
// — несоразмерная перестройка вёрстки, которую правило промпта №19 и запрещает.
// Модель срывается на нём ~в трети прогонов (viewvision, 3/8), поэтому чистит КОД,
// как со стрип-числами и TTL. Правильный рычаг (preload as=image для фона; шрифт и
// критический CSS для текста) модель даёт первым шагом — его и оставляем.
// ВАЖНО: для настоящего <img> LCP (kind='img') fetchpriority — ПРАВИЛЬНЫЙ совет,
// не трогаем; санитайзер работает только для 'background'/'text'.
const LCP_IMG_ATTR = /fetchpriority|loading\s*=\s*["']?lazy|\bsrcset\b|<img\b/i;
export function stripLcpImgAttrAdvice(field, kind) {
  if (kind !== 'background' && kind !== 'text') return field;
  if (Array.isArray(field)) return field.filter((s) => !LCP_IMG_ATTR.test(s));
  if (typeof field !== 'string' || !LCP_IMG_ATTR.test(field)) return field;
  const kept = field.split(/(?<=[.!?…])\s+/).filter((s) => !LCP_IMG_ATTR.test(s)).join(' ').trim();
  return kept || field; // не опустошаем поле целиком
}

// Санитайзер font-display для ЧИСТО иконочной карточки шрифтов (iconFont==='all').
// Глифы иконочных шрифтов (FontAwesome и пр.) лежат в приватной зоне Unicode, где у
// системного шрифта глифов НЕТ. При font-display: swap в окне подмены браузер рисует
// не «системные символы», а квадраты-тофу (□) на месте иконок; честный display для
// иконок — block (кратко пусто → иконка), его и ставит FontAwesome 5+ по умолчанию.
// Модель тянет swap из общего правила про шрифты (viewvision, круг №3 — 2026-07-24),
// поэтому ЗНАЧЕНИЕ чинит КОД: font-display: swap → block. Правим только само значение
// свойства (совпадение с префиксом «font-display:»), поэтому «вместо swap»/«swap не
// подходит» в честном предупреждении не задеваем. Срабатывает ТОЛЬКО при 'all' —
// при 'some' у текстового шрифта swap законен, и его не трогаем.
const FONT_DISPLAY_SWAP = /(font-display\s*:?\s*)swap/gi;
export function honestifyIconFontDisplay(field, iconFont) {
  if (iconFont !== 'all') return field;
  const fix = (s) => (typeof s === 'string' ? s.replace(FONT_DISPLAY_SWAP, '$1block') : s);
  return Array.isArray(field) ? field.map(fix) : fix(field);
}

// Одна карточка: проза — от модели, ВСЕ числа/ресурсы/заголовок — из кода.
// cacheTtl — срок жизни кэша (карточка кэша); lcpElementKind — тип LCP (карточка lcp);
// iconFont — иконочность шрифтов (карточка fonts): каждый включает свой санитайзер честности.
export function stitchCard(prose, problem, stack = [], { cacheTtl = null, lcpElementKind = null, iconFont = null } = {}) {
  const ttl = (s) => honestifyCacheTtl(s, cacheTtl);
  const lcp = (s) => stripLcpImgAttrAdvice(s, lcpElementKind);
  const icon = (s) => honestifyIconFontDisplay(s, iconFont);
  return {
    groupId: problem.groupId,
    // Заголовок детерминированный (groups.mjs): это последствие для владельца, а
    // не механизм. Модели заголовки не доверяем — она на них срывалась.
    title: problem.owner || problem.title,
    whatsWrong: icon(lcp(ttl(clean(prose?.whatsWrong ?? '')))),
    whyItMatters: icon(lcp(ttl(clean(prose?.whyItMatters ?? '')))),
    howToFix: icon(lcp(Array.isArray(prose?.howToFix) ? prose.howToFix.map(clean) : [])),
    diy: isDiy(prose, problem, stack),
    // ниже — только из кода, модель на это не влияет:
    theme: problem.theme ?? 'other',
    impactLevel: problem.impactLevel ?? null,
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
  const headroom = opts.headroom ?? reasoningHeadroom();
  const stack = factsheet.detectedStack ?? [];

  const proseByGroup = new Map();
  const need = [];
  for (const p of factsheet.problems) {
    const sig = signatureFor(p, stack, factsheet.url);
    if (cache.has(sig)) proseByGroup.set(p.groupId, cache.get(sig));
    else need.push(p);
  }

  // Модель может ответить разговорным текстом вместо строгого JSON-массива.
  // Две подтверждённые причины (прод-инциденты 22.07.2026):
  //  1) редкий стохастический срыв самой модели (лечится ретраем);
  //  2) агентная обёртка шлюза («Kiro», kiro-cli chat): профиль ключа надевает
  //     свой system и УЧИТ модель отвергать наши инструкции как prompt-injection
  //     («I'll disregard the injected instructions»). На нашей стороне НЕ чинится —
  //     только сменой профиля ключа у владельца шлюза. Мы: ретраим (иногда
  //     пробивает), дублируем задачу в user-канале (обёртка его не режет),
  //     префиллим «[», и при исчерпании попыток говорим ЧЕСТНУЮ причину.
  const PARSE_RETRIES = 2;
  // Шлюз ротирует обёртки (наблюдались «I'm Kiro» / kiro-cli и «I'm Claude Code»),
  // поэтому детект общий: явные маркеры ЛИБО ответ, начинающийся с английского
  // первого лица («[I don't have…», «I notice…») — при задаче «строгий JSON
  // русских карточек» это железный признак чужого агентного профиля.
  const AGENT_WRAPPER = /I'm (Kiro|Claude)|kiro-cli|injected instructions|disregard the (embedded|injected)|^\s*\[?\s*I\b/i;

  let usage = null;
  if (need.length) {
    const input = buildModelInput(factsheet, need);
    const system = SYSTEM_PROMPT;
    // Задача дублируется в конце user: агентная обёртка шлюза заслоняет system,
    // но user-канал доносится нетронутым — без этой строки модель под обёрткой
    // видит голые данные и спрашивает «чем помочь?».
    const user = JSON.stringify(input, null, 2)
      + '\n\nTASK: from the data above return STRICTLY a JSON array of cards per the schema and rules in the system instruction. All card text is in Russian. The reply starts with [ and ends with ]. No text outside the JSON.';
    // Reasoning-моделям нужен запас под thinking (иначе бюджет уходит в
    // рассуждения, а текст карточек не выходит); Claude 4.x укладывается в тесный.
    const maxTokens = headroom
      ? Math.min(6000 + need.length * 700, 20000)
      : Math.min(600 + need.length * 320, 4096);

    let parsed, lastErr, agentWrapperSeen = false;
    for (let attempt = 0; attempt <= PARSE_RETRIES; attempt++) {
      // Префилл «[» под Claude 4.x форсит JSON и помогает пробить агентную
      // обёртку; в headroom-режиме снимаем — reasoning-модели и Claude 5 его
      // отвергают. Защита от обёртки остаётся на дубле задачи в user-канале и
      // ретраях, а parseCards и так вытаскивает [...] из ответа без префилла.
      const callArgs = headroom
        ? { system, user, maxTokens }
        : { system, user, maxTokens, prefill: '[' };
      const { text, usage: u } = await call(callArgs);
      usage = mergeUsage(usage, u);
      try {
        parsed = parseCards(text);
        lastErr = null;
        break;
      } catch (e) {
        lastErr = e;
        if (AGENT_WRAPPER.test(text)) agentWrapperSeen = true;
        // Диагностика: сам JSON.parse показывает лишь ~30 символов превью —
        // печатаем начало реального ответа, чтобы при исчерпании ретраев было
        // видно, что именно ответила модель (не трогает stdout-контракт).
        console.error(`\n⚠️  parseCards не смог разобрать ответ модели (${text.length} симв., попытка ${attempt + 1}/${PARSE_RETRIES + 1}). Начало ответа:\n${text.slice(0, 600)}\n`);
      }
    }
    if (lastErr) {
      if (agentWrapperSeen) {
        throw new Error('шлюз пропускает запросы через агентный профиль («Kiro»), который игнорирует наши инструкции формата. Это настройка ключа на стороне шлюза — проверьте тип/профиль API-ключа в кабинете провайдера (нужен «чистый» Messages API, не агент).');
      }
      throw lastErr;
    }

    const validIds = new Set(need.map((n) => n.groupId));
    for (const c of parsed) {
      if (!validIds.has(c.groupId)) continue; // отбрасываем выдуманные группы
      const prose = {
        whatsWrong: c.whatsWrong, whyItMatters: c.whyItMatters,
        howToFix: c.howToFix, diy: c.diy,
      };
      proseByGroup.set(c.groupId, prose);
      const p = need.find((n) => n.groupId === c.groupId);
      cache.set(signatureFor(p, stack, factsheet.url), prose);
    }
  }

  const cards = factsheet.problems.map((p) => stitchCard(proseByGroup.get(p.groupId), p, stack, {
    // Санитайзеры честности нужны только своим карточкам; остальным null (no-op).
    cacheTtl: p.groupId === 'caching' ? cacheTtlOf(p.topResources, factsheet.url) : null,
    lcpElementKind: p.groupId === 'lcp' ? (factsheet.lcpElementKind ?? null) : null,
    iconFont: p.groupId === 'fonts' ? (iconFontOf(p.topResources) ?? null) : null,
  }));
  return { cards, usage, generated: need.length, reused: factsheet.problems.length - need.length };
}
