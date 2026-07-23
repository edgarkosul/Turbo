// scripts/visual-check.mjs
//
// Визуальная приёмка в реальном браузере — ловит то, чего PSI не видит ПО
// УСТРОЙСТВУ. Два класса дефектов, оба поймали нас на калибровке viewvision.ru:
//
// 1. ЗАСТАВКА, ПРИБИТАЯ К ЗАГРУЗКЕ. Тема закрывает страницу полноэкранным
//    оверлеем (preloader) и снимает его по window.load, то есть после ВСЕХ
//    картинок. Посетитель на мобильном интернете смотрит на спиннер десять
//    секунд, а PSI показывает «среднюю скорость».
//    Почему PSI это не поймает: её троттлинг СИМУЛИРУЕМЫЙ — метрики моделируются,
//    а сам браузер грузит страницу на полной скорости. window.load наступает
//    быстро, оверлей уходит рано, и в плёнке PSI его уже нет (проверено: кадр на
//    1527 мс показывает контент даже когда прелоадер намеренно возвращён).
//    Метрики тоже молчат: FCP и LCP считают ОТРИСОВКУ, а перекрытие чужим
//    элементом сверху их не волнует. Признак «LCP == FCP» не годится — он есть у
//    21 сайта из 26 в корпусе.
//
// 2. СОДЕРЖИМОЕ, КОТОРОЕ НЕ ПРОЯВЛЯЕТСЯ ПРИ ПРОКРУТКЕ. Скролл-анимации (AOS и
//    подобные) держат блоки на opacity:0 до попадания во вьюпорт. Если их кэш
//    смещений устарел (типовой случай: скрипты с defer выполняются до загрузки
//    картинок, потом документ подрастает), блок не проявляется никогда — на его
//    месте пустота. Дефект живёт НИЖЕ СГИБА, поэтому проверка первого экрана его
//    не видит: у нас он прожил целый круг незамеченным.
//
//   npm run visual -- <url> [--desktop] [--no-throttle]
//
// Выход — факты, а не оценки: когда открылось содержимое и что осталось невидимым.

import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

const args = process.argv.slice(2);
const url = args.find((a) => !a.startsWith('--'));
const desktop = args.includes('--desktop');
const noThrottle = args.includes('--no-throttle');

if (!url) {
  console.error('Укажи URL: node scripts/visual-check.mjs https://example.com [--desktop]');
  process.exit(1);
}

function loadPuppeteer() {
  for (const c of [process.env.PUPPETEER_MODULE, 'puppeteer', '/home/edgar/dev/siteko/node_modules/puppeteer'].filter(Boolean)) {
    try { return require(c); } catch { /* следующий кандидат */ }
  }
  console.error('puppeteer не найден. Укажи путь: PUPPETEER_MODULE=/путь/к/node_modules/puppeteer');
  process.exit(1);
}

// Ставится ДО загрузки документа: следит, когда исчезает последний элемент,
// закрывающий собой вьюпорт, и фиксирует FCP.
const WATCH = () => {
  window.__v = { fcp: 0, overlayGone: null, overlaySeen: false, overlayInfo: null };

  new PerformanceObserver((l) => l.getEntries().forEach((e) => {
    if (e.name === 'first-contentful-paint') window.__v.fcp = e.startTime;
  })).observe({ type: 'paint', buffered: true });

  // Оверлей = видимый элемент, накрывающий почти весь вьюпорт и непрозрачный.
  // Ищем среди всех элементов, а не по имени класса: preloader зовут как угодно.
  const coveringElement = () => {
    for (const el of document.body ? document.body.querySelectorAll('*') : []) {
      const s = getComputedStyle(el);
      if (s.display === 'none' || s.visibility === 'hidden' || s.opacity === '0') continue;
      if (s.position !== 'fixed' && s.position !== 'absolute') continue;
      const r = el.getBoundingClientRect();
      if (r.width < innerWidth * 0.9 || r.height < innerHeight * 0.9) continue;
      if (r.top > 1 || r.left > 1) continue;
      const bg = s.backgroundColor || '';
      const opaque = bg && !/rgba\(0,\s*0,\s*0,\s*0\)|transparent/.test(bg);
      if (!opaque) continue;
      return { tag: el.tagName.toLowerCase(), cls: (el.className || '').toString().slice(0, 60), z: s.zIndex };
    }
    return null;
  };

  const tick = () => {
    const el = coveringElement();
    if (el) {
      window.__v.overlaySeen = true;
      window.__v.overlayInfo = el;
    } else if (window.__v.overlaySeen && window.__v.overlayGone == null) {
      window.__v.overlayGone = performance.now();
      return;                      // дальше следить незачем
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
};

const puppeteer = loadPuppeteer();
const browser = await puppeteer.launch({ headless: 'new', args: ['--no-sandbox', '--disable-gpu'] });
try {
  const page = await browser.newPage();
  const client = await page.createCDPSession();
  await client.send('Network.enable');
  await client.send('Network.setCacheDisabled', { cacheDisabled: true });
  if (!noThrottle) {
    await client.send('Network.emulateNetworkConditions', {
      offline: false, latency: 150,
      downloadThroughput: (1638.4 * 1024) / 8, uploadThroughput: (750 * 1024) / 8,
    });
    await client.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  }
  await page.setViewport(desktop ? { width: 1920, height: 1080 } : { width: 412, height: 823, isMobile: true });

  await page.evaluateOnNewDocument(WATCH);
  await page.goto(url, { waitUntil: 'load', timeout: 120000 });
  await new Promise((r) => setTimeout(r, 1500));

  const v = await page.evaluate(() => ({ ...window.__v, load: performance.now() }));

  console.log(`\n${url}  (${desktop ? 'десктоп 1920' : 'мобильный 412'}${noThrottle ? ', без троттлинга' : ', Slow 4G + CPU ×4'})`);
  console.log('─'.repeat(64));
  console.log(`  первая отрисовка (FCP):     ${Math.round(v.fcp)} мс`);
  if (v.overlaySeen) {
    const gone = v.overlayGone == null ? null : Math.round(v.overlayGone);
    console.log(`  ⚠️  ЗАСТАВКА поверх страницы: <${v.overlayInfo.tag} class="${v.overlayInfo.cls}"> z-index ${v.overlayInfo.z}`);
    console.log(`      содержимое открылось:    ${gone == null ? 'ТАК И НЕ ОТКРЫЛОСЬ за время замера' : gone + ' мс'}`);
    if (gone != null) {
      console.log(`      посетитель ждал на ${Math.round(gone - v.fcp)} мс дольше, чем показывает FCP`);
    }
  } else {
    console.log('  заставки поверх страницы нет — FCP отражает реальное появление содержимого');
  }

  // Прокрутка — ОТДЕЛЬНЫМ проходом и БЕЗ троттлинга. Замерено: под троттлингом
  // дефект маскируется (window.load наступает поздно, и анимация успевает
  // пересчитать смещения сама), а на обычной скорости воспроизводится стабильно —
  // 5 прогонов из 5. Поэтому первый проход меряет заставку под троттлингом,
  // второй ищет непроявившееся на нормальной скорости.
  const page2 = await browser.newPage();
  await page2.setViewport(desktop ? { width: 1920, height: 1080 } : { width: 412, height: 823, isMobile: true });
  await page2.goto(url, { waitUntil: 'networkidle2', timeout: 90000 });
  await new Promise((r) => setTimeout(r, 2000));

  const height = await page2.evaluate(() => document.documentElement.scrollHeight);
  for (let y = 0; y < height + 800; y += 400) {
    await page2.evaluate((yy) => window.scrollTo(0, yy), y);
    await new Promise((r) => setTimeout(r, 100));
  }
  await new Promise((r) => setTimeout(r, 1200));

  const stuck = await page2.evaluate(() => {
    // Ищем ТОЛЬКО блоки со скролл-анимацией. Первая версия смотрела на любой
    // opacity:0 и выдала 21 ложное срабатывание: выпадающие подменю скрыты
    // законно, они ждут наведения, а не прокрутки. Признак анимации — это то,
    // что мы умеем отличать наверняка; всё прочее было бы гаданием.
    const MARKERS = '[data-aos], .wow, [data-animate], [data-sr], .animate-on-scroll, .reveal, .sr-only-anim';
    const out = [];
    for (const el of document.querySelectorAll(MARKERS)) {
      const s = getComputedStyle(el);
      if (s.opacity !== '0' && s.visibility !== 'hidden') continue;
      const r = el.getBoundingClientRect();
      if (r.width < 80 || r.height < 40) continue;
      const text = (el.textContent || '').trim().replace(/\s+/g, ' ');
      out.push({
        cls: (el.className || '').toString().slice(0, 50),
        text: text.slice(0, 55) || '(без текста)',
      });
    }
    return out;
  });

  console.log('');
  if (stuck.length) {
    console.log(`  ⚠️  НЕ ПРОЯВИЛОСЬ при прокрутке: ${stuck.length} блок(ов) — на их месте пустое место`);
    for (const s of stuck.slice(0, 6)) console.log(`      «${s.text}»  (${s.cls})`);
    console.log('      Типовая причина: скролл-анимация с устаревшим кэшем смещений.');
  } else {
    console.log('  всё содержимое проявляется при прокрутке');
  }
  console.log('');
} finally {
  await browser.close();
}
