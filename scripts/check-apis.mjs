// scripts/check-apis.mjs
//
// Дымовой тест доступов (этап 0.3): оба API должны ответить на тестовый запрос.
// Запуск: npm run check:apis   (читает ключи из .env через --env-file)
//
// Зависимостей нет — только глобальный fetch (Node >= 20). SDK подключим,
// когда дойдём до реальной логики; для проверки ключей достаточно HTTP.

const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY;
const ANTHROPIC_MODEL = process.env.ANTHROPIC_MODEL ?? 'claude-haiku-4-5';
// Шлюз может быть нестандартным (совместимый прокси), поэтому берём базовый URL из окружения.
const ANTHROPIC_BASE_URL = (process.env.ANTHROPIC_BASE_URL ?? 'https://api.anthropic.com').replace(/\/$/, '');
const PAGESPEED_API_KEY = process.env.PAGESPEED_API_KEY;

let failed = false;
const ok = (name, msg) => console.log(`✅ ${name}: ${msg}`);
const bad = (name, msg) => { failed = true; console.error(`❌ ${name}: ${msg}`); };

async function checkAnthropic() {
  if (!ANTHROPIC_API_KEY) return bad('Anthropic', 'нет ANTHROPIC_API_KEY в .env');
  try {
    const res = await fetch(`${ANTHROPIC_BASE_URL}/v1/messages`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: ANTHROPIC_MODEL,
        max_tokens: 8,
        messages: [{ role: 'user', content: 'ping — ответь одним словом: pong' }],
      }),
    });
    const data = await res.json();
    if (!res.ok) return bad('Anthropic', `${res.status} ${data?.error?.message ?? JSON.stringify(data)}`);
    const text = data?.content?.find((b) => b.type === 'text')?.text?.trim();
    ok('Anthropic', `${ANTHROPIC_BASE_URL} → модель ${data.model} ответила «${text}»`);
  } catch (e) {
    bad('Anthropic', e.message);
  }
}

async function checkPageSpeed() {
  if (!PAGESPEED_API_KEY) return bad('PageSpeed', 'нет PAGESPEED_API_KEY в .env');
  const url = new URL('https://www.googleapis.com/pagespeedonline/v5/runPagespeed');
  url.searchParams.set('url', 'https://example.com');
  url.searchParams.set('strategy', 'mobile');
  url.searchParams.set('category', 'performance');
  url.searchParams.set('key', PAGESPEED_API_KEY);
  try {
    console.log('… PageSpeed: запускаю аудит example.com (это ~10–20 c)');
    const res = await fetch(url);
    const data = await res.json();
    if (!res.ok) return bad('PageSpeed', `${res.status} ${data?.error?.message ?? JSON.stringify(data)}`);
    const score = data?.lighthouseResult?.categories?.performance?.score;
    ok('PageSpeed', `аудит прошёл, performance score = ${score != null ? Math.round(score * 100) : '?'}`);
  } catch (e) {
    bad('PageSpeed', e.message);
  }
}

await Promise.all([checkAnthropic(), checkPageSpeed()]);
process.exit(failed ? 1 : 0);
