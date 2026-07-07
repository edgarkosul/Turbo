// scripts/crawl-run.mjs
//
// Сбор кросс-страничного сигнала (I/O): HTML главной → внутренние ссылки → PSI по
// 2 разным страницам → сетевые запросы по страницам. Чистую логику диффа держим
// в core/crawl.mjs, здесь только fetch/PSI. Используют и analyze, и cards.

import { extractLinks, pickCrawlTargets, firstPartyAssets, crossPageAssets } from '../core/crawl.mjs';
import { fetchSlimPsi } from './psi.mjs';

const UA = 'Mozilla/5.0 (compatible; TurboAudit/0.1; +https://turbo.siteko.net)';
const log = (m) => process.stderr.write(m + '\n');

// homeUrl — финальный URL главной; homePsi — уже полученная PSI-выдача главной
// (не гоняем её второй раз). Возвращает { cross, pages } либо null, если не вышло.
export async function collectCrossPage(homeUrl, homePsi, { targets: n = 2 } = {}) {
  log(`\n… краулинг: беру ссылки с ${homeUrl}, прогоняю ещё ${n} стр. (по ~10–40 c)…`);
  let html;
  try { html = await (await fetch(homeUrl, { headers: { 'User-Agent': UA } })).text(); }
  catch (e) { log(`  ⚠️  не смог получить HTML главной: ${e.message}`); return null; }

  const targets = pickCrawlTargets(extractLinks(html, homeUrl), n);
  if (!targets.length) { log('  ⚠️  внутренних ссылок не нашёл — краулинг пропущен.'); return null; }

  const pages = [{ url: homeUrl, assets: firstPartyAssets(homePsi, homeUrl) }];
  for (const t of targets) {
    try { pages.push({ url: t, assets: firstPartyAssets(await fetchSlimPsi(t), t) }); log(`  ✓ ${t}`); }
    catch (e) { log(`  ✗ ${t}: ${e.message}`); }
  }
  if (pages.length < 2) { log('  ⚠️  мало страниц удалось прогнать — краулинг пропущен.'); return null; }

  return { cross: crossPageAssets(pages), pages };
}
