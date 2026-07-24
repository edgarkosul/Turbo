// core/resources.test.mjs — свой/чужой ресурс + типы файлов.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { regDomain, partyOf, classifyResources } from './resources.mjs';

test('regDomain: eTLD+1, включая двухуровневые TLD', () => {
  assert.equal(regDomain('mc.yandex.ru'), 'yandex.ru');
  assert.equal(regDomain('kratonshop.ru'), 'kratonshop.ru');
  assert.equal(regDomain('cdn.shop.co.uk'), 'shop.co.uk');
  assert.equal(regDomain('fonts.googleapis.com'), 'googleapis.com');
});

test('partyOf: свой домен/поддомен → first, чужой → third', () => {
  const page = 'https://kratonshop.ru/';
  assert.equal(partyOf('https://kratonshop.ru/build/app.js', page), 'first');
  assert.equal(partyOf('https://cdn.kratonshop.ru/x.css', page), 'first');
  assert.equal(partyOf('https://mc.yandex.ru/metrika/tag.js', page), 'third');
  assert.equal(partyOf('https://pic.rtbcdn.ru/1.jpg', page), 'third');
});

test('classifyResources: типы + свои/чужие; аналитика Яндекса → всё стороннее', () => {
  const page = 'https://kratonshop.ru/';
  const caching = classifyResources([
    { url: 'https://mc.yandex.ru/metrika/tag.js' },
    { url: 'https://mc.yandex.com/metrika/tag_ec.js' },
  ], page);
  assert.equal(caching.allThirdParty, true, 'кэш-проблема из одних чужих файлов');
  assert.deepEqual(caching.firstParty, []);
  assert.ok(caching.thirdParty.includes('mc.yandex.ru'));
  // thirdParty — хосты (внутренняя логика/тесты), services — опознанные имена для модели.
  assert.ok(caching.services.includes('Яндекс.Метрика'), 'сервис опознан по имени');

  const render = classifyResources([
    { url: 'https://kratonshop.ru/build/app.css' },
    { url: 'https://fonts.googleapis.com/css2?family=X' },
  ], page);
  assert.deepEqual(render.kinds, ['css']);
  assert.equal(render.allThirdParty, false, 'свой CSS есть → не всё стороннее');
  assert.equal(render.firstParty.length, 1);
  assert.equal(render.external, true, 'Google Fonts — внешний');
});

test('knownServiceOf: reCAPTCHA опознаётся по URL, безликий CDN — нет', async () => {
  const { knownServiceOf } = await import('./resources.mjs');
  // Именно этот случай сломал карточку viewvision: gstatic-хост безлик, а имя в пути.
  assert.match(knownServiceOf('https://www.gstatic.com/recaptcha/releases/ABC/recaptcha__en.js'), /reCAPTCHA/);
  assert.match(knownServiceOf('https://www.google.com/recaptcha/api.js'), /reCAPTCHA/);
  assert.match(knownServiceOf('https://maps.googleapis.com/maps/api/js'), /Google Maps/);
  assert.match(knownServiceOf('https://mc.yandex.ru/metrika/tag.js'), /Метрика/);
  // Неизвестный сторонний хост сервисом не притворяем.
  assert.equal(knownServiceOf('https://cdn.example.com/lib.js'), null);
  // reCAPTCHA попадает в services карточки, а thirdParty остаётся хостом.
  const { classifyResources } = await import('./resources.mjs');
  const c = classifyResources([{ url: 'https://www.gstatic.com/recaptcha/releases/X/recaptcha__en.js' }], 'https://site.ru/');
  assert.ok(c.services.some((s) => /reCAPTCHA/.test(s)), 'services называет виджет');
  assert.ok(c.thirdParty.includes('www.gstatic.com'), 'thirdParty остаётся хостом');
});

test('undisplayableFormat: только форматы, про которые знаем точно', async () => {
  const { undisplayableFormat } = await import('./resources.mjs');
  assert.equal(undisplayableFormat('https://a.ru/pics/01KRS.heic'), 'heic');
  assert.equal(undisplayableFormat('https://a.ru/scan.TIF'), 'tiff', 'регистр и синоним tif→tiff');
  assert.equal(undisplayableFormat('https://a.ru/x.jxl?v=2'), 'jxl', 'query не мешает');
  // Массовые форматы браузер рисует — обвинять их нельзя.
  for (const u of ['https://a.ru/x.webp', 'https://a.ru/x.png', 'https://a.ru/x.avif', 'https://a.ru/x.svg']) {
    assert.equal(undisplayableFormat(u), null, u);
  }
  assert.equal(undisplayableFormat('https://a.ru/heic-guide.html'), null, 'формат в ИМЕНИ, а не расширении');
});
