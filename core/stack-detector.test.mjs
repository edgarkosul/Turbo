// core/stack-detector.test.mjs
// Запуск: npm test  (node --test)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectStack, stackForFactsheet } from './stack-detector.mjs';

const mockPsi = {
  lighthouseResult: {
    stackPacks: [{ id: 'wordpress', title: 'WordPress' }],
    audits: {
      'network-requests': {
        details: {
          items: [
            { url: 'https://shop.example.com/wp-content/plugins/woocommerce/assets/css/woocommerce.css' },
            { url: 'https://shop.example.com/wp-includes/js/jquery/jquery.min.js' },
          ],
        },
      },
    },
  },
};

test('detectStack: WordPress подтверждён двумя источниками → high', () => {
  const { detectedStack, stackConfidence } = detectStack(mockPsi);
  assert.ok(detectedStack.includes('WordPress'));
  assert.ok(detectedStack.includes('WooCommerce'));
  assert.equal(stackConfidence, 'high');
});

test('stackForFactsheet: при уверенном определении стек не пустой', () => {
  const fs = stackForFactsheet(mockPsi);
  assert.equal(fs.stackConfidence, 'high');
  assert.ok(fs.detectedStack.includes('WordPress'));
});

test('detectStack: Livewire (рандомный префикс) → Laravel, strong', () => {
  const psi = { lighthouseResult: { audits: { 'network-requests': { details: { items: [
    { url: 'https://www.siteko.net/livewire-b190c3ff/livewire.min.js?id=ab6b028c' },
    { url: 'https://www.siteko.net/flux/flux.min.js?id=497da1a7' },
  ] } } } } };
  const { detectedStack, stackConfidence } = detectStack(psi);
  assert.ok(detectedStack.includes('Laravel'));
  assert.equal(stackConfidence, 'medium'); // один надёжный сигнал (url-strong)
});

test('detectStack: пустой вход не падает', () => {
  const { detectedStack, stackConfidence } = detectStack({});
  assert.deepEqual(detectedStack, []);
  assert.equal(stackConfidence, 'none');
});

test('detectStack: чужой /wp-content/ (хотлинк картинки) НЕ делает сайт WordPress', () => {
  // Реальный кейс tf-russia.ru: Joomla-сайт хотлинкает картинки с внешнего WP-блога.
  const psi = { lighthouseResult: { finalUrl: 'https://tf-russia.ru/', audits: { 'network-requests': { details: { items: [
    { url: 'https://tf-russia.ru/' },
    { url: 'https://tf-russia.ru/media/jui/js/jquery.min.js' },
    { url: 'https://tf-russia.ru/components/com_content/x.css' },
    { url: 'http://news.tfw2005.com/wp-content/uploads/sites/10/2018/02/x.jpg' },
  ] } } } } };
  const { detectedStack } = detectStack(psi);
  assert.ok(detectedStack.includes('Joomla'), 'свой /media/jui/ → Joomla');
  assert.ok(!detectedStack.includes('WordPress'), 'чужой /wp-content/ игнорируется');
});

test('detectStack: host-фингерпринт (Shopify CDN) считается и как сторонний', () => {
  // cdn.shopify.com всегда «сторонний» по домену, но это CDN платформы — валидный сигнал.
  const psi = { lighthouseResult: { finalUrl: 'https://brand.example/', audits: { 'network-requests': { details: { items: [
    { url: 'https://brand.example/' },
    { url: 'https://cdn.shopify.com/s/files/1/x/theme.js' },
  ] } } } } };
  const { detectedStack } = detectStack(psi);
  assert.ok(detectedStack.includes('Shopify'), 'host-фингерпринт не ограничен first-party');
});
