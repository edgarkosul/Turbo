// scripts/psi.mjs
// Один вызов PageSpeed Insights (performance, mobile). Общий для fetch-psi,
// analyze и cards, чтобы live-запрос был в одном месте.

import { slimPsi } from './slim-psi.mjs';
import { pickMedianRun } from '../core/median.mjs';

export async function fetchPsi(url, {
  apiKey = process.env.PAGESPEED_API_KEY,
  timeoutMs = Number(process.env.PSI_TIMEOUT_MS ?? 90_000),
  strategy = 'mobile',
} = {}) {
  const api = new URL('https://www.googleapis.com/pagespeedonline/v5/runPagespeed');
  api.searchParams.set('url', url);
  api.searchParams.set('strategy', strategy);
  api.searchParams.set('category', 'performance');
  if (apiKey) api.searchParams.set('key', apiKey);

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(api, { signal: ctrl.signal });
    const data = await res.json();
    if (!res.ok) throw new Error(`${res.status} ${data?.error?.message ?? JSON.stringify(data)}`);
    return data;
  } finally {
    clearTimeout(timer);
  }
}

// Похоже на URL/домен? (для CLI: отличить «woocommerce.com» от имени фикстуры
// решает вызывающий — сначала ищем фикстуру, потом это).
export function looksLikeUrl(s) {
  return /^https?:\/\//i.test(s) || /^[\w-]+(\.[\w-]+)+/.test(s);
}
export function normalizeUrl(s) {
  return /^https?:\/\//i.test(s) ? s : `https://${s}`;
}

// Живой аудит + ужатие (как сохраняем в фикстуры).
export async function fetchSlimPsi(url, opts) {
  return slimPsi(await fetchPsi(url, opts));
}

// N живых прогонов → медианный по общему скору (гасит дисперсию одиночного прогона).
// Прогоны последовательные — бережём квоту/не ловим rate-limit. onProgress(i, n).
export async function fetchSlimPsiMedian(url, { runs = 3, onProgress, ...opts } = {}) {
  const results = [];
  for (let i = 0; i < runs; i++) {
    onProgress?.(i, runs);
    results.push(await fetchSlimPsi(url, opts));
  }
  return pickMedianRun(results); // { median, scores, medianScore }
}
