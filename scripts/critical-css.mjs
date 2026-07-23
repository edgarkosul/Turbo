// scripts/critical-css.mjs
//
// Извлечение критического CSS: правила, нужные первому экрану, чтобы встроить их
// в <head> и снять рендер-блокировку с основной таблицы стилей.
//
//   node scripts/critical-css.mjs <url> [файл.css] [--width 412] [--height 823]
//   node scripts/critical-css.mjs <url> critical.css --check   # предполёт
//
// --check рендерит страницу, ГАСИТ все её таблицы стилей и оставляет только
// извлечённый CSS, затем делает скриншот <файл>.check.png. Так видно, как первый
// экран выглядит до прихода основного CSS. Проверять ОБЯЗАТЕЛЬНО: неполный
// критический CSS ломает вёрстку у живых посетителей, а на финальном скриншоте
// (после загрузки всего) поломка не видна вообще.
//
// Две ловушки, на которых этот скрипт уже обжёгся на viewvision.ru:
//
// 1. CSS.startRuleUsageTracking + срезы по смещениям НЕ РАБОТАЮТ. Для правила
//    внутри @media Chrome отдаёт диапазон, покрывающий только УСЛОВИЕ
//    («only screen and (max-width:1199px){»), без слова @media и без содержимого.
//    Склейка таких срезов даёт несбалансированный CSS; браузер отбрасывает всё
//    после первого битого правила. На живом сайте это дало голый HTML.
//    Поэтому берём rule.cssText через CSSOM — правило всегда целое и валидное.
//
// 0. Снимать критический CSS нужно с сайта, где он ЕЩЁ НЕ встроен. Если инлайн
//    уже стоит, он сам себя посчитает второй раз: на viewvision.ru повторный
//    прогон дал 220 КБ вместо 110. Перед пересбором временно выключай инлайн
//    (в Autoptimize — «Inline and Defer CSS») либо снимай с копии без него.
//
// 2. Фильтр «только то, что видно в первом экране» выглядит экономнее, но ломает
//    вёрстку: правила, которые ПРЯЧУТ элементы (display:none у мобильного меню),
//    матчат как раз невидимое. Выкинув их, получаем развёрнутое меню и наехавший
//    текст. Поэтому берём правило, если селектор матчит ЛЮБОЙ элемент документа.

import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';

const require = createRequire(import.meta.url);

const args = process.argv.slice(2);
const flag = (name, def = null) => {
  const i = args.indexOf(name);
  return i >= 0 ? (args[i + 1] ?? true) : def;
};
const positional = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1]?.startsWith('--') && !['--check'].includes(args[i - 1])));
const url = positional[0];
const out = positional[1] || 'critical.css';
const width = Number(flag('--width', 412));
const height = Number(flag('--height', 823));
const doCheck = args.includes('--check');

if (!url) {
  console.error('Укажи URL: node scripts/critical-css.mjs https://example.com critical.css --check');
  process.exit(1);
}

function loadPuppeteer() {
  for (const c of [process.env.PUPPETEER_MODULE, 'puppeteer', '/home/edgar/dev/siteko/node_modules/puppeteer'].filter(Boolean)) {
    try { return require(c); } catch { /* следующий кандидат */ }
  }
  console.error('puppeteer не найден. Укажи путь: PUPPETEER_MODULE=/путь/к/node_modules/puppeteer');
  process.exit(1);
}

// Выполняется В СТРАНИЦЕ. Обходим CSSOM и собираем правила целиком.
const COLLECT = () => {
  const out = [];
  let seen = 0;

  const matchesAnything = (selectorText) => {
    for (const raw of selectorText.split(',')) {
      // Псевдоклассы состояния и псевдоэлементы для проверки убираем: :hover не
      // воспроизвести, а ::before живёт на том же элементе, что и сам селектор.
      const sel = raw.replace(/::?[a-z-]+(\([^)]*\))?/gi, (m) =>
        (/^::?(before|after|hover|focus|focus-within|focus-visible|active|visited|first-line|first-letter|placeholder|selection|marker|target)/i.test(m) ? '' : m)).trim();
      if (!sel) continue;
      try { if (document.querySelector(sel)) return true; } catch { /* селектор не разбирается */ }
    }
    return false;
  };

  const walk = (rules, wrap) => {
    for (const rule of rules) {
      if (rule.type === CSSRule.STYLE_RULE) {
        seen++;
        if (matchesAnything(rule.selectorText)) out.push(wrap ? `${wrap}{${rule.cssText}}` : rule.cssText);
      } else if (rule.type === CSSRule.MEDIA_RULE) {
        // Внутрь заходим только у условий, подходящих под текущий вьюпорт.
        if (matchMedia(rule.conditionText).matches) walk(rule.cssRules, `@media ${rule.conditionText}`);
      } else if (rule.type === CSSRule.SUPPORTS_RULE) {
        walk(rule.cssRules, `@supports ${rule.conditionText}`);
      } else if (rule.type === CSSRule.FONT_FACE_RULE || rule.type === CSSRule.KEYFRAMES_RULE) {
        out.push(rule.cssText);   // селектора нет — берём как есть
      }
    }
  };

  let full = 0;
  for (const sheet of document.styleSheets) {
    try {
      walk(sheet.cssRules, null);
      for (const r of sheet.cssRules) full += (r.cssText || '').length;
    } catch { /* чужая таблица без CORS — не прочитать */ }
  }
  return { css: out.join('\n'), kept: out.length, seen, full };
};

const puppeteer = loadPuppeteer();
const browser = await puppeteer.launch({ headless: 'new', args: ['--no-sandbox', '--disable-gpu'] });
try {
  const page = await browser.newPage();
  await page.setViewport({ width, height, deviceScaleFactor: 1.75, isMobile: true });
  await page.goto(url, { waitUntil: 'networkidle2', timeout: 90000 });
  await new Promise((r) => setTimeout(r, 2500));

  const res = await page.evaluate(COLLECT);
  writeFileSync(out, res.css);

  let depth = 0;
  for (const c of res.css) { if (c === '{') depth++; else if (c === '}') depth--; }

  console.log(`правил оставлено: ${res.kept} из ${res.seen} стилевых`);
  console.log(`критический CSS: ${Math.round(res.css.length / 1024)} КБ из ${Math.round(res.full / 1024)} КБ полного (${(100 * res.css.length / res.full).toFixed(1)}%)`);
  console.log(`@media сохранено: ${(res.css.match(/@media/g) || []).length}`);
  console.log(`баланс скобок: ${depth}${depth === 0 ? ' (корректно)' : ' ⚠️  CSS БИТЫЙ, не выкладывать'}`);
  console.log(`сохранено: ${out}`);

  if (doCheck) {
    const shot = `${out}.check.png`;
    const parsed = await page.evaluate((critical) => {
      for (const s of document.styleSheets) { try { s.disabled = true; } catch { /* нельзя — и не надо */ } }
      document.querySelectorAll('style,link[rel=stylesheet]').forEach((n) => n.remove());
      const el = document.createElement('style');
      el.textContent = critical;
      document.head.appendChild(el);
      return el.sheet ? el.sheet.cssRules.length : -1;
    }, res.css);
    await new Promise((r) => setTimeout(r, 500));
    await page.screenshot({ path: shot });
    const lost = res.kept - parsed;
    console.log(`\nпредполёт: браузер разобрал ${parsed} правил из ${res.kept}${lost > 0 ? ` — ПОТЕРЯНО ${lost}, CSS невалиден` : ''}`);
    console.log(`скриншот первого экрана без основного CSS: ${shot} — посмотри глазами, прежде чем выкладывать`);
  }
} finally {
  await browser.close();
}
