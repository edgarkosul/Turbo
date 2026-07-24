// core/visual.test.mjs — визуальные дефекты: порог, попадание в отчёт, изоляция.
//
// Браузер здесь не нужен: замер (scripts/visual-probe.mjs) отделён от трактовки
// (core/visual.mjs) именно ради этого — правила про то, что считать дефектом,
// проверяются детерминированно.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { visualProblems, visualSignal, visualCardLines, needsVisualProbe, scrollAnimSelector, SCROLL_ANIM, OVERLAY_DELAY_MS } from './visual.mjs';
import { buildFactsheet, validateFactsheet } from './factsheet.mjs';
import { buildModelInput } from './prompt.mjs';

const FIX = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures');
const psi = (name) => JSON.parse(readFileSync(join(FIX, name), 'utf8'));

// Замер viewvision.ru круга 8: заставка снимается на 4644 мс при FCP 672.
const OVERLAY_PROBE = {
  url: 'https://viewvision.ru/', profile: 'mobile', throttled: true,
  fcpMs: 672,
  overlay: { tag: 'div', cls: 'preloader-wrap', z: '99999', goneAtMs: 4644 },
  stuck: [],
};

test('заставка сильно позже первой отрисовки — дефект', () => {
  const p = visualProblems(OVERLAY_PROBE);
  assert.equal(p.length, 1);
  assert.equal(p[0].id, 'visual-overlay-blocking');
  // Экономию не выдумываем: аудита нет, значит и savings нет.
  assert.deepEqual(p[0].metricSavings, {});
  assert.equal(p[0].numericValue, 3972);
});

test('заставка, мелькнувшая на мгновение, дефектом не считается', () => {
  const quick = { ...OVERLAY_PROBE, overlay: { ...OVERLAY_PROBE.overlay, goneAtMs: 672 + OVERLAY_DELAY_MS - 1 } };
  assert.deepEqual(visualProblems(quick), []);
});

test('заставка, не ушедшая за весь замер, — дефект независимо от порога', () => {
  const never = { ...OVERLAY_PROBE, overlay: { ...OVERLAY_PROBE.overlay, goneAtMs: null } };
  const p = visualProblems(never);
  assert.equal(p.length, 1);
  assert.equal(p[0].numericValue, null);
  assert.equal(visualSignal(never, 'overlay').neverGone, true);
});

test('непроявившиеся блоки — отдельный дефект', () => {
  const probe = { ...OVERLAY_PROBE, overlay: null, stuck: [{ cls: 'appointment', text: 'ЗАПИСЬ НА ПРИЕМ' }] };
  const p = visualProblems(probe);
  assert.equal(p.length, 1);
  assert.equal(p[0].id, 'visual-content-not-revealed');
});

test('нет замера или замер чист — ни одной проблемы', () => {
  assert.deepEqual(visualProblems(null), []);
  assert.deepEqual(visualProblems({ fcpMs: 500, overlay: null, stuck: [] }), []);
});

test('дефект из браузера доходит до фактшита и встаёт впереди оптимизаций', () => {
  const fs = buildFactsheet(psi('viewvision.ru.json'), { visual: OVERLAY_PROBE });
  assert.equal(validateFactsheet(fs).ok, true);
  assert.equal(fs.problems[0].groupId, 'overlay');
  // Влияние не «low» из-за нулевой экономии: посетитель смотрит на заставку
  // независимо от того, сколько миллисекунд насчитал Lighthouse.
  assert.equal(fs.problems[0].impactLevel, 'high');
  // Заголовок пишет код, не модель.
  assert.equal(fs.problems[0].owner, 'Вместо страницы посетитель видит заставку');
});

test('без замера фактшит прежний — сигнал ничего не ломает', () => {
  const withVisual = buildFactsheet(psi('viewvision.ru.json'), { visual: { fcpMs: 400, overlay: null, stuck: [] } });
  const without = buildFactsheet(psi('viewvision.ru.json'));
  assert.equal(without.visual, null);
  assert.deepEqual(
    withVisual.problems.map((p) => p.groupId),
    without.problems.map((p) => p.groupId),
  );
});

test('под карточкой — измеренные факты, и только своей', () => {
  const probe = { ...OVERLAY_PROBE, stuck: [{ cls: 'appointment', text: 'ЗАПИСЬ НА ПРИЕМ' }] };
  const [overlay] = visualCardLines(probe, 'overlay');
  // «В нашем браузере» обязательно: в том же отчёте стоит FCP от PageSpeed, и он
  // другой. Без пометки две цифры читались бы как противоречие.
  assert.match(overlay, /в нашем браузере/i);
  assert.match(overlay, /4644/);
  assert.match(visualCardLines(probe, 'hidden-content')[0], /ЗАПИСЬ НА ПРИЕМ/);
  assert.deepEqual(visualCardLines(probe, 'images'), []);
  assert.deepEqual(visualCardLines(null, 'overlay'), []);
});

// ── префильтр по HTML: поднимать ли дорогой браузер ──

test('заставка в имени класса → браузер нужен', () => {
  const g = needsVisualProbe('<html><body><div class="preloader-wrap"><span></span></div></body></html>');
  assert.equal(g.needed, true);
  assert.equal(g.splash, true);
});

test('скролл-анимация (data-aos) → браузер нужен', () => {
  const g = needsVisualProbe('<section data-aos="fade-up">Блок</section>');
  assert.equal(g.needed, true);
  assert.equal(g.anim, true);
});

test('скролл-анимация в классе (.wow) → браузер нужен', () => {
  assert.equal(needsVisualProbe('<div class="box wow fadeIn">…</div>').anim, true);
});

test('обычная страница без маркеров → браузер НЕ нужен', () => {
  const g = needsVisualProbe('<html><body><h1>Привет</h1><p>текст</p></body></html>');
  assert.equal(g.needed, false);
  assert.match(g.why, /не нужен/);
});

test('rel=preload НЕ считается заставкой — главная защита от ложной тревоги', () => {
  // Именно из-за <link rel="preload"> нельзя искать /preload/ по всему HTML:
  // такие теги есть почти на каждом сайте. Ищем только в значениях class/id.
  const g = needsVisualProbe('<head><link rel="preload" as="font" href="/f.woff2"><link rel="preloader"></head>');
  assert.equal(g.splash, false);
  assert.equal(g.needed, false);
});

test('data-src (ленивая картинка) НЕ путается с data-sr (анимация)', () => {
  assert.equal(needsVisualProbe('<img data-src="/a.jpg" src="/ph.gif">').anim, false);
});

test('нет HTML → браузер не нужен, но с явной причиной (не «дефектов нет»)', () => {
  const g = needsVisualProbe('');
  assert.equal(g.needed, false);
  assert.match(g.why, /нет HTML/);
  assert.equal(needsVisualProbe(null).needed, false);
});

test('префильтр и замер смотрят на ОДИН набор маркеров', () => {
  // Разъедутся — префильтр начнёт пропускать сайты, которые замер бы пометил.
  const sel = scrollAnimSelector();
  for (const a of SCROLL_ANIM.attrs) assert.ok(sel.includes(`[${a}]`), `селектор без [${a}]`);
  for (const c of SCROLL_ANIM.classes) assert.ok(sel.includes(`.${c}`), `селектор без .${c}`);
  // Каждый классовый маркер набора префильтр обязан ловить в class="…".
  for (const c of SCROLL_ANIM.classes)
    assert.equal(needsVisualProbe(`<div class="${c}">x</div>`).anim, true, `префильтр не ловит .${c}`);
});

test('в промпт уходит только качественный сигнал — без чисел и имён блоков', () => {
  const probe = { ...OVERLAY_PROBE, stuck: [{ cls: 'appointment', text: 'ЗАПИСЬ НА ПРИЕМ' }] };
  const fs = buildFactsheet(psi('viewvision.ru.json'), { visual: probe });
  const input = buildModelInput(fs);
  const json = JSON.stringify(input);

  assert.equal(json.includes('4644'), false, 'миллисекунды замера не должны идти в промпт');
  assert.equal(json.includes('preloader-wrap'), false, 'имя класса не должно идти в промпт');
  assert.equal(json.includes('ЗАПИСЬ НА ПРИЕМ'), false, 'текст блока не должен идти в промпт');

  // Сигнал при этом есть, и ровно у своей карточки.
  const overlay = input.problems.find((p) => p.groupId === 'overlay');
  assert.equal(overlay.visual.neverGone, false);
  assert.equal(input.problems.find((p) => p.groupId === 'hidden-content').visual.blocks, 'one');
  assert.equal(input.problems.find((p) => p.groupId === 'images')?.visual, undefined);
});
