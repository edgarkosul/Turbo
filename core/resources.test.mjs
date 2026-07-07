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

  const render = classifyResources([
    { url: 'https://kratonshop.ru/build/app.css' },
    { url: 'https://fonts.googleapis.com/css2?family=X' },
  ], page);
  assert.deepEqual(render.kinds, ['css']);
  assert.equal(render.allThirdParty, false, 'свой CSS есть → не всё стороннее');
  assert.equal(render.firstParty.length, 1);
  assert.equal(render.external, true, 'Google Fonts — внешний');
});
