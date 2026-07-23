// scripts/visual-probe.mjs
//
// Замер в реальном браузере — ловит то, чего PSI не видит ПО УСТРОЙСТВУ. Два
// класса дефектов, оба поймали нас на калибровке viewvision.ru:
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
// Здесь ТОЛЬКО замер: что считать дефектом, решает core/visual.mjs (чистая логика,
// тестируется без браузера). CLI — scripts/visual-check.mjs.

import { createRequire } from 'node:module';
import { looksLikeUrl, normalizeUrl } from './psi.mjs';

const require = createRequire(import.meta.url);

// Браузера в зависимостях turbo нет: боевой прогон обходится PSI, а puppeteer тянет
// за собой сотню мегабайт Chromium. Поэтому ищем уже установленный и честно
// сообщаем, если его нет, — молча пропустить замер значит соврать «дефектов нет».
export function loadPuppeteer() {
  const candidates = [process.env.PUPPETEER_MODULE, 'puppeteer', '/home/edgar/dev/siteko/node_modules/puppeteer'];
  for (const c of candidates.filter(Boolean)) {
    try { return require(c); } catch { /* следующий кандидат */ }
  }
  throw new Error('puppeteer не найден. Укажи путь: PUPPETEER_MODULE=/путь/к/node_modules/puppeteer');
}

// Профиль мобильного троттлинга — тот же, что у measure-local.mjs (Lighthouse
// mobile): один профиль на все наши браузерные замеры, иначе цифры несравнимы.
const MOBILE = { width: 412, height: 823, isMobile: true };
const DESKTOP = { width: 1920, height: 1080 };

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

// Ищем ТОЛЬКО блоки со скролл-анимацией. Первая версия смотрела на любой
// opacity:0 и выдала 21 ложное срабатывание: выпадающие подменю скрыты законно,
// они ждут наведения, а не прокрутки. Признак анимации — это то, что мы умеем
// отличать наверняка; всё прочее было бы гаданием.
const FIND_STUCK = () => {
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
};

// Возвращает замер: { url, profile, fcpMs, overlay, stuck }.
// overlay — null либо { tag, cls, z, goneAtMs } (goneAtMs === null: так и не ушла).
export async function probeVisual(url, { desktop = false, throttle = true } = {}) {
  const puppeteer = loadPuppeteer();
  const viewport = desktop ? DESKTOP : MOBILE;
  const browser = await puppeteer.launch({ headless: 'new', args: ['--no-sandbox', '--disable-gpu'] });

  try {
    // Проход 1 — заставка, ПОД троттлингом: на быстром канале она успевает уйти,
    // и дефект не воспроизводится.
    const page = await browser.newPage();
    const client = await page.createCDPSession();
    await client.send('Network.enable');
    await client.send('Network.setCacheDisabled', { cacheDisabled: true });
    if (throttle) {
      await client.send('Network.emulateNetworkConditions', {
        offline: false, latency: 150,
        downloadThroughput: (1638.4 * 1024) / 8, uploadThroughput: (750 * 1024) / 8,
      });
      await client.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    }
    await page.setViewport(viewport);
    await page.evaluateOnNewDocument(WATCH);
    await page.goto(url, { waitUntil: 'load', timeout: 120000 });
    await new Promise((r) => setTimeout(r, 1500));
    const v = await page.evaluate(() => ({ ...window.__v }));

    // Проход 2 — прокрутка, БЕЗ троттлинга и новой страницей. Замерено: под
    // троттлингом дефект МАСКИРУЕТСЯ (window.load наступает поздно, и анимация
    // успевает пересчитать смещения сама), а на обычной скорости воспроизводится
    // стабильно — 5 прогонов из 5.
    const page2 = await browser.newPage();
    await page2.setViewport(viewport);
    await page2.goto(url, { waitUntil: 'networkidle2', timeout: 90000 });
    await new Promise((r) => setTimeout(r, 2000));

    const height = await page2.evaluate(() => document.documentElement.scrollHeight);
    for (let y = 0; y < height + 800; y += 400) {
      await page2.evaluate((yy) => window.scrollTo(0, yy), y);
      await new Promise((r) => setTimeout(r, 100));
    }
    await new Promise((r) => setTimeout(r, 1200));
    const stuck = await page2.evaluate(FIND_STUCK);

    return {
      url,
      profile: desktop ? 'desktop' : 'mobile',
      throttled: throttle,
      fcpMs: v.fcp || 0,
      overlay: v.overlaySeen ? { ...v.overlayInfo, goneAtMs: v.overlayGone } : null,
      stuck,
    };
  } finally {
    await browser.close();
  }
}

// Обёртка для отчётных CLI (analyze/cards): замер по флагу --visual, по адресу,
// до которого реально добрался PSI (finalUrl), — иначе замерили бы не ту страницу,
// что анализируем. Сознательно НЕ роняет прогон: браузера в зависимостях turbo
// нет, и его отсутствие не повод терять весь отчёт. Но и молчать нельзя —
// «дефектов не найдено» и «мы не смотрели» это разные вещи, поэтому неудача
// всегда проговаривается вслух.
export async function visualForReport(psi, target, enabled) {
  if (!enabled) return null;
  const at = psi?.lighthouseResult?.finalUrl
    ?? (target && looksLikeUrl(target) ? normalizeUrl(target) : null);
  if (!at) {
    console.error('⚠️  --visual: не из чего взять адрес страницы, замер пропущен');
    return null;
  }
  console.error(`… визуальный замер в браузере для ${at} (~1 мин: два прохода)…`);
  try {
    return await probeVisual(at);
  } catch (e) {
    console.error(`⚠️  визуальный замер не состоялся: ${e.message}`);
    return null;
  }
}
