// core/claude.mjs
//
// Тонкий клиент к Anthropic Messages API. Ходим через шлюз (ANTHROPIC_BASE_URL) —
// он нестандартный, поэтому raw fetch без SDK: так меньше зависимостей от фич,
// которые прокси может не поддерживать (см. DECISIONS.md § Ключи и лимиты).

const BASE = () => (process.env.ANTHROPIC_BASE_URL ?? 'https://api.anthropic.com').replace(/\/$/, '');
const KEY = () => process.env.ANTHROPIC_API_KEY;
const MODEL = () => process.env.ANTHROPIC_MODEL ?? 'claude-sonnet-4-6';

// Возвращает текст первого text-блока ответа. Бросает при ошибке/пустом ответе.
export async function callClaude({ system, user, maxTokens = 2200, model = MODEL(), timeoutMs = 120_000 }) {
  if (!KEY()) throw new Error('нет ANTHROPIC_API_KEY в окружении');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${BASE()}/v1/messages`, {
      method: 'POST',
      signal: ctrl.signal,
      headers: { 'content-type': 'application/json', 'x-api-key': KEY(), 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model, max_tokens: maxTokens, system, messages: [{ role: 'user', content: user }] }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(`${res.status} ${data?.error?.message ?? JSON.stringify(data).slice(0, 200)}`);
    const text = data?.content?.find((b) => b.type === 'text')?.text;
    if (!text) throw new Error('пустой ответ модели');
    return { text, usage: data.usage ?? null, model: data.model ?? model };
  } finally {
    clearTimeout(timer);
  }
}
