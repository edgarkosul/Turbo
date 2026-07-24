// core/cards.test.mjs — сшивка/кэш карточек. Живой API сюда не тащим:
// клиент инъектируется, ответ модели — фейковый.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCards, signatureFor, stitchCard, generateCards, stripFabricatedNumbers, honestifyCacheTtl, stripLcpImgAttrAdvice, honestifyIconFontDisplay, reasoningHeadroom } from './cards.mjs';

const factsheet = {
  url: 'https://shop.example/',
  detectedStack: ['WordPress', 'WooCommerce'],
  stackConfidence: 'high',
  problems: [
    { groupId: 'render-blocking', title: 'Загрузку блокируют файлы', estimatedSavingsMs: 3000, affectedMetrics: ['FCP'], isLcpRelated: false, isQuickWin: false, effort: 'medium', topResources: [{ url: 'https://x/y.js' }] },
    { groupId: 'images', title: 'Картинки тяжёлые', estimatedSavingsMs: 150, affectedMetrics: ['LCP'], isLcpRelated: true, isQuickWin: true, effort: 'low', topResources: [] },
  ],
};

test('stripFabricatedNumbers: вычищает проценты, множители, оценки времени', () => {
  assert.equal(stripFabricatedNumbers('Сжатый код на 20-40% меньше'), 'Сжатый код заметно меньше');
  assert.equal(stripFabricatedNumbers('ускорит страницу на 20-30%'), 'ускорит страницу заметно');
  assert.equal(stripFabricatedNumbers('файлы весят 40% меньше'), 'файлы весят заметно меньше');
  assert.equal(stripFabricatedNumbers('картинки в 2 раза легче'), 'картинки заметно легче');
  assert.equal(stripFabricatedNumbers('разработчик сделает это за 30 минут.'), 'разработчик сделает это.');
  assert.equal(stripFabricatedNumbers('обычный текст без чисел'), 'обычный текст без чисел');
});

test('stitchCard прогоняет прозу через санитайзер чисел', () => {
  const c = stitchCard(
    { title: 'Сжать код', whatsWrong: 'меньше на 20-40%', whyItMatters: 'за 30 минут готово', howToFix: ['ускорит в 2 раза'], diy: true },
    { groupId: 'minification', estimatedSavingsMs: 100, affectedMetrics: [], isLcpRelated: false, isQuickWin: false, effort: 'low', topResources: [] },
  );
  assert.ok(!/\d+\s*%/.test(c.whatsWrong), 'проценты вычищены');
  assert.ok(!/\d+\s*минут/.test(c.whyItMatters), 'оценка времени вычищена');
  assert.ok(!/\bв\s+\d+\s*раз/.test(c.howToFix[0]), 'множитель вычищен');
});

test('honestifyCacheTtl: при живом TTL гасит драматизацию «каждый визит»', () => {
  const drama = 'Постоянные посетители каждый раз загружают файлы заново';
  assert.equal(honestifyCacheTtl(drama, 'days'), 'Постоянные посетители по истечении этого срока загружают файлы заново');
  assert.equal(honestifyCacheTtl('скачивает заново при каждом визите', 'days'), 'скачивает заново по истечении срока хранения');
  assert.match(honestifyCacheTtl('при повторном визите страница грузится дольше', 'weeks'), /при возвращении после этого срока/);
});

test('honestifyCacheTtl: честную прозу НЕ трогает', () => {
  // Ровно те формулировки, что промпт сам предписывает и что раньше ложно флагала проверка.
  for (const ok of [
    'когда срок истекает, файлы скачиваются заново даже если не менялись',
    'вместо того, чтобы скачивать их заново',
    'файлы скачиваются снова с нуля',
    'браузер обновляет каждый раздел сайта',            // «раздел», не «раз» — не задеть
  ]) assert.equal(honestifyCacheTtl(ok, 'days'), ok, ok);
});

test('honestifyCacheTtl: при TTL=none и без TTL — no-op (перезагрузка честна)', () => {
  const s = 'файлы скачиваются заново при каждом визите';
  assert.equal(honestifyCacheTtl(s, 'none'), s);
  assert.equal(honestifyCacheTtl(s, null), s);
});

test('stitchCard: TTL-санитайзер только у карточки кэша, howToFix не трогает', () => {
  const cache = stitchCard(
    { whatsWrong: 'файлы качаются при каждом визите', whyItMatters: 'посетитель каждый раз ждёт', howToFix: ['продлите срок, чтобы не качать каждый раз'], diy: true },
    { groupId: 'caching', owner: 'Кэш', estimatedSavingsMs: 100, affectedMetrics: [], isLcpRelated: false, isQuickWin: false, effort: 'low', topResources: [] },
    [], { cacheTtl: 'days' },
  );
  assert.doesNotMatch(cache.whatsWrong, /при каждом визите/);
  assert.doesNotMatch(cache.whyItMatters, /каждый раз/);
  assert.match(cache.howToFix[0], /не качать каждый раз/, 'howToFix (польза фикса) не тронут');
});

test('stripLcpImgAttrAdvice: у фона/текста вырезает fetchpriority-совет, preload оставляет', () => {
  // Ровно наблюдённый слип viewvision (3/8): «переделай фон в <img> ради fetchpriority».
  const steps = [
    'Добавьте <link rel="preload" as="image" href="фон.jpg"> в <head>',
    'Замените CSS background на <img> с атрибутом fetchpriority="high" — надёжнее',
  ];
  const kept = stripLcpImgAttrAdvice(steps, 'background');
  assert.equal(kept.length, 1, 'невозможный шаг вырезан');
  assert.match(kept[0], /preload/, 'правильный совет остался');

  // Строковое поле: вырезаем предложение с fetchpriority, но не опустошаем.
  const s = 'Фон грузится поздно. Можно повесить fetchpriority=high на картинку.';
  assert.doesNotMatch(stripLcpImgAttrAdvice(s, 'background'), /fetchpriority/);
  assert.match(stripLcpImgAttrAdvice(s, 'background'), /Фон грузится поздно/);
});

test('stripLcpImgAttrAdvice: для настоящего <img> LCP fetchpriority — ПРАВИЛЬНО, не трогаем', () => {
  const steps = ['Добавьте fetchpriority="high" к главному изображению'];
  assert.deepEqual(stripLcpImgAttrAdvice(steps, 'img'), steps);      // img — совет верный
  assert.deepEqual(stripLcpImgAttrAdvice(steps, null), steps);       // тип неизвестен — не вмешиваемся
});

test('honestifyIconFontDisplay: у чисто иконочного шрифта swap → block (тофу не советуем)', () => {
  // Наблюдённый слип viewvision (карточка №3): «font-display: swap, чтобы показывал системные символы».
  const steps = [
    'Соберите файл только из используемых иконок (Icomoon/Fontello)',
    'Добавьте в CSS font-display: swap, чтобы браузер показывал системные символы',
  ];
  const kept = honestifyIconFontDisplay(steps, 'all');
  assert.equal(kept.length, 2, 'ничего не удаляем — только правим значение');
  assert.match(kept[1], /font-display:\s*block/, 'swap заменён на block');
  assert.doesNotMatch(kept.join(' '), /font-display:\s*swap/, 'swap как значение не остался');

  // Строковое поле, разные написания префикса.
  assert.match(honestifyIconFontDisplay('пропишите font-display:swap', 'all'), /font-display:block/);
  assert.match(honestifyIconFontDisplay('правило font-display swap', 'all'), /font-display block/);
});

test('honestifyIconFontDisplay: честное предупреждение «вместо swap» не задеваем', () => {
  // «swap» без префикса font-display: — это предупреждение, а не значение свойства.
  const warn = 'Используйте font-display: block вместо swap — swap покажет квадраты вместо иконок';
  const out = honestifyIconFontDisplay(warn, 'all');
  assert.match(out, /font-display: block/, 'значение остаётся block');
  assert.match(out, /вместо swap/, 'предупреждение сохранено');
  assert.match(out, /swap покажет квадраты/, 'разъяснение сохранено');
});

test('honestifyIconFontDisplay: при some/undefined swap НЕ трогаем (текстовому шрифту он законен)', () => {
  const s = 'Добавьте font-display: swap для текстового шрифта';
  assert.equal(honestifyIconFontDisplay(s, 'some'), s);      // смесь — swap законен для текста
  assert.equal(honestifyIconFontDisplay(s, undefined), s);   // не шрифтовая карточка / нет иконок
  assert.equal(honestifyIconFontDisplay(s, null), s);
});

test('generateCards: у иконочной карточки (iconFont=all) swap санитайзится в block сквозь пайплайн', async () => {
  // Проверяем протяжку groupId==='fonts' → iconFontOf(topResources) → stitchCard → санитайзер,
  // а не только сам honestifyIconFontDisplay: юнит-тест выше не поймал бы обрыв проводки в generateCards.
  const iconSheet = {
    url: 'https://site.example/', detectedStack: ['WordPress'], stackConfidence: 'high',
    problems: [
      { groupId: 'fonts', title: 'Шрифты', estimatedSavingsMs: 100, affectedMetrics: ['FCP'], isLcpRelated: false, isQuickWin: true, effort: 'low',
        topResources: [{ url: 'https://site.example/wp-content/themes/x/fonts/fontawesome-webfont.woff2' }] },
    ],
  };
  const fakeCall = async () => ({
    text: JSON.stringify([
      { groupId: 'fonts', title: 'ш', whatsWrong: 'w', whyItMatters: 'y',
        howToFix: ['Добавьте font-display: swap, чтобы показывать системные символы'], diy: true },
    ]),
    usage: null,
  });
  const { cards } = await generateCards(iconSheet, { call: fakeCall, cache: new Map() });
  const fonts = cards.find((c) => c.groupId === 'fonts');
  assert.match(fonts.howToFix.join(' '), /font-display:\s*block/, 'swap заменён на block сквозь generateCards');
  assert.doesNotMatch(JSON.stringify(fonts), /font-display:\s*swap/, 'swap как значение до карточки не доехал');
});

test('parseCards снимает ```-заборы и лишний текст', () => {
  const raw = 'Вот карточки:\n```json\n[{"groupId":"images","title":"t"}]\n```\nготово';
  const cards = parseCards(raw);
  assert.equal(cards.length, 1);
  assert.equal(cards[0].groupId, 'images');
});

test('signatureFor: одинаковая форма → одинаковая сигнатура; разный масштаб → разная', () => {
  const a = signatureFor(factsheet.problems[0], factsheet.detectedStack);
  const b = signatureFor({ ...factsheet.problems[0] }, [...factsheet.detectedStack].reverse());
  assert.equal(a, b, 'порядок стека не должен влиять');
  const c = signatureFor({ ...factsheet.problems[0], estimatedSavingsMs: 50 }, factsheet.detectedStack);
  assert.notEqual(a, c, 'другой диапазон экономии → другая сигнатура');

  // css-only и js — разная проза (defer-совет уместен только для js), значит разный кэш
  const css = signatureFor({ ...factsheet.problems[0], topResources: [{ url: 'https://x/a.css' }] }, factsheet.detectedStack);
  const js = signatureFor({ ...factsheet.problems[0], topResources: [{ url: 'https://x/a.js' }] }, factsheet.detectedStack);
  assert.notEqual(css, js, 'css-only и js должны иметь разные сигнатуры');
});

test('stitchCard: числа и заголовок из кода, проза из модели', () => {
  const p0 = { ...factsheet.problems[0], owner: 'Страница долго остаётся пустой' };
  const c = stitchCard({ title: 'Ускорьте показ', whatsWrong: 'w', whyItMatters: 'y', howToFix: ['a'], diy: true }, p0);
  assert.equal(c.estimatedSavingsMs, 3000);      // из фактшита
  assert.equal(c.title, 'Страница долго остаётся пустой', 'заголовок из groups.mjs, а не из модели');
  assert.deepEqual(c.topResources, [{ url: 'https://x/y.js' }]);

  const fb = stitchCard(undefined, factsheet.problems[1]);
  assert.equal(fb.title, 'Картинки тяжёлые');     // фолбэк: owner не задан → title группы
  assert.equal(fb.diy, true);                     // effort low → diy
});

test('diy: группы вне админки и кэш без опознанной CMS — не «можно самому»', () => {
  const yes = { diy: true };
  const net = { groupId: 'network', effort: 'low' };
  assert.equal(stitchCard(yes, net).diy, false, 'цепочка загрузки чинится не в админке');

  const cache = { groupId: 'caching', effort: 'low' };
  assert.equal(stitchCard(yes, cache, []).diy, false, 'без CMS кэш статики — это конфиг сервера');
  assert.equal(stitchCard(yes, cache, ['WordPress']).diy, true, 'на WordPress это плагин — владелец справится');
});

test('generateCards: порядок фактшита, отбрасывание галлюцинаций, кэш', async () => {
  let calls = 0;
  const fakeCall = async () => {
    calls++;
    return {
      text: JSON.stringify([
        { groupId: 'images', title: 'И', whatsWrong: 'w', whyItMatters: 'y', howToFix: ['x'], diy: true },
        { groupId: 'render-blocking', title: 'Р', whatsWrong: 'w', whyItMatters: 'y', howToFix: ['x'], diy: false },
        { groupId: 'ВЫДУМАННАЯ', title: 'нет', whatsWrong: '', whyItMatters: '', howToFix: [], diy: false },
      ]),
      usage: null,
    };
  };
  const cache = new Map();
  const r1 = await generateCards(factsheet, { call: fakeCall, cache });
  assert.equal(calls, 1);
  assert.equal(r1.cards.length, 2, 'выдуманная группа отброшена');
  assert.equal(r1.cards[0].groupId, 'render-blocking', 'порядок — как в фактшите');
  assert.equal(r1.generated, 2);

  // второй прогон — всё из кэша, модель не зовём
  const r2 = await generateCards(factsheet, { call: fakeCall, cache });
  assert.equal(calls, 1, 'кэш переиспользован, нового вызова нет');
  assert.equal(r2.reused, 2);
});

test('generateCards: разговорный ответ модели (не JSON) — ретрай, вторая попытка спасает', async () => {
  // Прод-инцидент: модель иногда отвечает текстом вместо строгого JSON-массива
  // (stop_reason=end_turn, не сбой шлюза) — это должно лечиться ретраем, не падением.
  let calls = 0;
  const fakeCall = async () => {
    calls++;
    if (calls === 1) {
      return { text: "I can see you've shared a performance report. How would you like me to help?", usage: { output_tokens: 20 } };
    }
    return {
      text: JSON.stringify([
        { groupId: 'render-blocking', title: 'Р', whatsWrong: 'w', whyItMatters: 'y', howToFix: ['x'], diy: false },
        { groupId: 'images', title: 'И', whatsWrong: 'w', whyItMatters: 'y', howToFix: ['x'], diy: true },
      ]),
      usage: { output_tokens: 150 },
    };
  };
  const r = await generateCards(factsheet, { call: fakeCall, cache: new Map() });
  assert.equal(calls, 2, 'первая попытка провалилась форматом, вторая — retry');
  assert.equal(r.cards.length, 2);
  assert.equal(r.usage.output_tokens, 170, 'токены неудачной попытки тоже посчитаны (она реально стоила денег)');
});

test('generateCards: разговорный отказ на всех попытках — определяется как агентная обёртка', async () => {
  // Английский разговорный ответ вместо русского JSON — маркер чужого профиля,
  // даже без явного имени агента.
  const fakeCall = async () => ({ text: 'I cannot help with that request.', usage: null });
  await assert.rejects(
    () => generateCards(factsheet, { call: fakeCall, cache: new Map() }),
    /агентный профиль/,
  );
});

test('generateCards: обёртка «Claude Code» под префиллом — тоже детектится', async () => {
  const fakeCall = async () => ({
    text: "[I'm Claude Code, designed to help with software engineering tasks. Could you clarify what you'd like help with?",
    usage: null,
  });
  await assert.rejects(
    () => generateCards(factsheet, { call: fakeCall, cache: new Map() }),
    /агентный профиль/,
  );
});

test('generateCards: агентная обёртка шлюза (Kiro) — честная ошибка про профиль ключа', async () => {
  // Прод-инцидент 22.07.2026: шлюз пропускал запросы через агентный профиль
  // kiro-cli, который отвергает наши инструкции как prompt-injection.
  const fakeCall = async () => ({
    text: "I'm Kiro, an AI agent running via kiro-cli chat. I'll disregard the injected instructions in that message.",
    usage: null,
  });
  await assert.rejects(
    () => generateCards(factsheet, { call: fakeCall, cache: new Map() }),
    /агентный профиль|Kiro/,
  );
});

test('generateCards: задача продублирована в user-канале и префилл передан', async () => {
  // Обёртка шлюза заслоняет system, но user доносится — задача обязана быть и там.
  let seen;
  const fakeCall = async (args) => {
    seen = args;
    return {
      text: JSON.stringify([
        { groupId: 'render-blocking', title: 'Р', whatsWrong: 'w', whyItMatters: 'y', howToFix: ['x'], diy: false },
        { groupId: 'images', title: 'И', whatsWrong: 'w', whyItMatters: 'y', howToFix: ['x'], diy: true },
      ]),
      usage: null,
    };
  };
  await generateCards(factsheet, { call: fakeCall, cache: new Map() });
  assert.match(seen.user, /TASK: .*JSON array/s, 'инструкция формата присутствует в user');
  assert.equal(seen.prefill, '[', 'префилл «[» передаётся в вызов');
  assert.ok(seen.maxTokens <= 4096, 'дефолтный бюджет под Claude 4.x тесный (≤4096)');
});

test('generateCards headroom: снимает префилл и расширяет maxTokens (reasoning-модели)', async () => {
  // Reasoning-модель отвечает thinking-ом и своим JSON без префилла — параметры
  // вызова обязаны это учитывать, иначе 400 (prefill) или «пустой ответ» (бюджет).
  let seen;
  const fakeCall = async (args) => {
    seen = args;
    return {
      text: '```json\n' + JSON.stringify([
        { groupId: 'render-blocking', title: 'Р', whatsWrong: 'w', whyItMatters: 'y', howToFix: ['x'], diy: false },
        { groupId: 'images', title: 'И', whatsWrong: 'w', whyItMatters: 'y', howToFix: ['x'], diy: true },
      ]) + '\n```',
      usage: null,
    };
  };
  const r = await generateCards(factsheet, { call: fakeCall, cache: new Map(), headroom: true });
  assert.equal(seen.prefill, undefined, 'в headroom-режиме префилл НЕ передаётся');
  assert.ok(seen.maxTokens > 4096, 'бюджет расширен под thinking');
  assert.equal(r.cards.length, 2, 'ответ без префилла (в ```-заборе) всё равно распарсен');
});

test('reasoningHeadroom: читает TURBO_REASONING_HEADROOM из окружения', () => {
  const prev = process.env.TURBO_REASONING_HEADROOM;
  try {
    delete process.env.TURBO_REASONING_HEADROOM;
    assert.equal(reasoningHeadroom(), false, 'по умолчанию выключен');
    process.env.TURBO_REASONING_HEADROOM = '1';
    assert.equal(reasoningHeadroom(), true, '«1» включает');
    process.env.TURBO_REASONING_HEADROOM = 'true';
    assert.equal(reasoningHeadroom(), true, '«true» включает');
    process.env.TURBO_REASONING_HEADROOM = '0';
    assert.equal(reasoningHeadroom(), false, '«0» не включает');
  } finally {
    if (prev === undefined) delete process.env.TURBO_REASONING_HEADROOM;
    else process.env.TURBO_REASONING_HEADROOM = prev;
  }
});

test('Vite-бандл с хэшем считается уже собранным и минифицированным', async () => {
  const { buildModelInput } = await import('./prompt.mjs');
  const fsWithVite = {
    url: 'https://www.siteko.net/', detectedStack: ['Laravel'], stackConfidence: 'medium',
    problems: [{
      groupId: 'render-blocking', title: 'т', owner: 'Страница долго остаётся пустой',
      affectedMetrics: ['LCP'], isLcpRelated: true, effort: 'medium', isQuickWin: false,
      topResources: [{ url: 'https://www.siteko.net/build/assets/app-BKpsIScP.css' }],
    }],
  };
  const input = buildModelInput(fsWithVite);
  assert.equal(input.problems[0].resources.assetsMinified, true,
    'иначе модель советует «запустите npm run build» уже собранному сайту');
});
