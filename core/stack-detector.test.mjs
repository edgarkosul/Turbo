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

test('detectStack: пустой вход не падает', () => {
  const { detectedStack, stackConfidence } = detectStack({});
  assert.deepEqual(detectedStack, []);
  assert.equal(stackConfidence, 'none');
});
