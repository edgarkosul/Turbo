// core/crawl.test.mjs — чистая логика кросс-страничного сигнала.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractLinks, pickCrawlTargets, firstPartyAssets, crossPageAssets, assetName, lazyLoadCandidates, applyCrawl } from './crawl.mjs';

const html = `
  <a href="/">Главная</a>
  <a href="/catalog/drills">Каталог</a>
  <a href="/product/123">Товар</a>
  <a href="/catalog/saws">Ещё каталог</a>
  <a href="https://vk.com/kraton">Внешняя</a>
  <a href="/files/manual.pdf">PDF</a>
  <a href="#top">Якорь</a>
  <a href="mailto:x@y.ru">Почта</a>
`;

test('extractLinks: только свои страницы, без ассетов/якорей/внешних', () => {
  const links = extractLinks(html, 'https://kratonshop.ru/');
  assert.ok(links.includes('https://kratonshop.ru/catalog/drills'));
  assert.ok(links.includes('https://kratonshop.ru/product/123'));
  assert.ok(!links.some((l) => l.includes('vk.com')), 'внешняя ссылка просочилась');
  assert.ok(!links.some((l) => l.includes('.pdf')), 'ассет просочился');
  assert.ok(!links.includes('https://kratonshop.ru/'), 'сама главная не в списке');
});

test('pickCrawlTargets: разные по первому сегменту пути', () => {
  const links = extractLinks(html, 'https://kratonshop.ru/');
  const picked = pickCrawlTargets(links, 2);
  assert.equal(picked.length, 2);
  const segs = picked.map((u) => new URL(u).pathname.split('/').filter(Boolean)[0]);
  assert.notEqual(segs[0], segs[1], 'ожидал разные разделы, а не два из каталога');
});

test('firstPartyAssets: только свои css/js из сетевых запросов', () => {
  const psi = { lighthouseResult: { audits: { 'network-requests': { details: { items: [
    { url: 'https://kratonshop.ru/build/app.js' },
    { url: 'https://kratonshop.ru/build/swiper.js?v=1' },
    { url: 'https://mc.yandex.ru/metrika/tag.js' }, // чужой → вон
    { url: 'https://kratonshop.ru/storage/pic.jpg' }, // не код/стиль → вон
  ] } } } } };
  const assets = firstPartyAssets(psi, 'https://kratonshop.ru/');
  assert.ok(assets.has('https://kratonshop.ru/build/app.js'));
  assert.ok(assets.has('https://kratonshop.ru/build/swiper.js'), 'query отброшен, ассет учтён');
  assert.ok(!assets.has('https://mc.yandex.ru/metrika/tag.js'));
  assert.equal(assets.size, 2);
});

test('crossPageAssets: siteWide только когда ассет на всех страницах (>1)', () => {
  const pages = [
    { url: 'a', assets: new Set(['app.js', 'swiper.js']) },
    { url: 'b', assets: new Set(['app.js', 'swiper.js']) },
    { url: 'c', assets: new Set(['app.js']) }, // тут слайдера нет
  ];
  const cross = crossPageAssets(pages);
  const app = cross.find((c) => c.url === 'app.js');
  const sw = cross.find((c) => c.url === 'swiper.js');
  assert.equal(app.siteWide, true, 'app.js на всех → siteWide');
  assert.equal(sw.siteWide, false, 'swiper.js не на всех → не siteWide');
  assert.equal(sw.pages, 2);
});

test('assetName: имя библиотеки из хешированного файла', () => {
  const n = (u) => assetName(`https://k.ru/build/assets/${u}`);
  assert.equal(n('swiper-W_Bt8lbQ.js'), 'swiper');
  assert.equal(n('nouislider--DU6hECO.js'), 'nouislider');
  assert.equal(n('app-gJPKupgU.js'), 'app');
  assert.equal(assetName('https://k.ru/flux/flux.min.js'), 'flux');
});

test('lazyLoadCandidates: siteWide vendor-либы без ядра и рантайма', () => {
  const cross = [
    { url: 'https://k.ru/build/app-gJPKupgU.js', siteWide: true },       // ядро → нет
    { url: 'https://k.ru/build/livewire-Bu5ndfGx.js', siteWide: true },  // рантайм → нет
    { url: 'https://k.ru/build/swiper-W_Bt8lbQ.js', siteWide: true },     // либа → да
    { url: 'https://k.ru/build/tippy-CnBRltuW.js', siteWide: true },      // либа → да
    { url: 'https://k.ru/build/nouislider--x.js', siteWide: false },      // не везде → нет
  ];
  const names = lazyLoadCandidates(cross).map((c) => c.name);
  assert.deepEqual(names, ['swiper', 'tippy']);
});

test('lazyLoadCandidates: код ядра WordPress (wp-includes) — не кандидат', () => {
  const cross = [
    { url: 'https://wp.ru/wp-includes/blocks/navigation/view.min.js', siteWide: true }, // core → нет
    { url: 'https://wp.ru/wp-content/plugins/slider/swiper.min.js', siteWide: true },    // плагин-либа → да
  ];
  const names = lazyLoadCandidates(cross).map((c) => c.name);
  assert.deepEqual(names, ['swiper'], 'view.min.js из wp-includes отброшен как ядро');
});

test('applyCrawl: метит siteWide в карточках, доп. кандидаты без флаг-ассетов', () => {
  const fs = { problems: [
    { groupId: 'unused-code', topResources: [{ url: 'https://k.ru/build/swiper-W_Bt8lbQ.js' }] },
  ] };
  const cross = [
    { url: 'https://k.ru/build/swiper-W_Bt8lbQ.js', siteWide: true },  // во флаг-проблеме
    { url: 'https://k.ru/build/tippy-CnBRltuW.js', siteWide: true },   // доп. кандидат
    { url: 'https://k.ru/build/app-gJPKupgU.js', siteWide: true },     // ядро → нет
  ];
  applyCrawl(fs, cross);
  assert.equal(fs.problems[0].topResources[0].siteWide, true, 'swiper помечен siteWide');
  assert.deepEqual(fs.crawl.extraCandidates.map((c) => c.name), ['tippy'], 'tippy — доп., swiper исключён (уже в карточке)');
});
