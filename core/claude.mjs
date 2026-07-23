// core/claude.mjs
//
// Тонкий клиент к Anthropic Messages API. Ходим через шлюз (ANTHROPIC_BASE_URL) —
// он нестандартный, поэтому raw fetch без SDK: так меньше зависимостей от фич,
// которые прокси может не поддерживать (см. DECISIONS.md § Ключи и лимиты).

const BASE = () => (process.env.ANTHROPIC_BASE_URL ?? 'https://api.anthropic.com').replace(/\/$/, '');
const KEY = () => process.env.ANTHROPIC_API_KEY;
const MODEL = () => process.env.ANTHROPIC_MODEL ?? 'claude-sonnet-4-6';

// Одна попытка запроса. Бросает при ошибке/пустом ответе; помечает,
// стоит ли повторять (5xx, таймаут, сетевой сбой — шлюз нестандартный и флапает).
async function attempt({ system, user, maxTokens, model, timeoutMs, prefill }) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    // Диагностика (stderr, не секрет): база шлюза + модель + факт наличия/длина
    // system. Родилось на прод-инциденте — модель отвечала разговорно, будто
    // system-поле не дошло; нужно видеть, ЧЕМ реально шлём запрос, не раскрывая ключ.
    console.error(`… Anthropic: base=${BASE()} model=${model} systemLen=${system?.length ?? 0}${prefill ? ` prefill=${JSON.stringify(prefill)}` : ''}`);
    // prefill — начало ответа ЗА модель (assistant-префилл Anthropic API): модель
    // продолжает с этого текста, разговорный зачин («I'm Kiro…») физически
    // невозможен. Введён против агентной обёртки шлюза (2026-07-22), которая
    // вероятностно заслоняла наш system своим и ломала строгий JSON-формат.
    const messages = [{ role: 'user', content: user }];
    if (prefill) messages.push({ role: 'assistant', content: prefill });
    const res = await fetch(`${BASE()}/v1/messages`, {
      method: 'POST',
      signal: ctrl.signal,
      // Оба заголовка авторизации сразу: Anthropic и большинство шлюзов читают
      // x-api-key, aitunnel.ru — только Authorization: Bearer. Лишний заголовок
      // каждая сторона молча игнорирует, зато клиент работает с любым шлюзом.
      headers: {
        'content-type': 'application/json',
        'x-api-key': KEY(),
        'authorization': `Bearer ${KEY()}`,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({ model, max_tokens: maxTokens, system, messages }),
    });
    const data = await res.json();
    if (!res.ok) {
      const err = new Error(`${res.status} ${data?.error?.message ?? JSON.stringify(data).slice(0, 200)}`);
      err.retryable = res.status >= 500 || res.status === 429;
      throw err;
    }
    let text = data?.content?.find((b) => b.type === 'text')?.text;
    if (!text) throw new Error('пустой ответ модели');
    // Префилл — часть ответа, но API его не повторяет: приклеиваем обратно,
    // чтобы вызывающий код видел цельный текст. НЕ приклеиваем, если модель
    // проигнорировала префилл и выдала самостоятельный полный ответ (начинается
    // с «[» или ```-забора) — иначе получится «[```json[…]» и парсер сломается
    // на валидном по сути ответе.
    const startsFresh = /^\s*(\[|```)/.test(text);
    if (prefill && !startsFresh) text = prefill + text;
    // model в ответе — реальная модель, которая ответила (шлюз мог подменить).
    console.error(`… Anthropic ответил: model=${data.model ?? '?'} stop_reason=${data.stop_reason ?? '?'}`);
    return { text, usage: data.usage ?? null, model: data.model ?? model };
  } catch (e) {
    // AbortError (таймаут) и сетевые сбои fetch — тоже повторяемы.
    if (e.name === 'AbortError' || e.name === 'TypeError') e.retryable = true;
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

// Возвращает текст первого text-блока ответа. Ретраит флапающий шлюз (5xx/429/
// таймаут/сеть) с нарастающей паузой, прежде чем сдаться.
export async function callClaude({ system, user, maxTokens = 2200, model = MODEL(), timeoutMs = 120_000, retries = 2, prefill }) {
  if (!KEY()) throw new Error('нет ANTHROPIC_API_KEY в окружении');
  let last;
  // Считаем СДЕЛАННЫЕ попытки, а не разрешённые: неретраибельный сбой (пустой
  // ответ, 4xx) выходит из цикла сразу, и рапорт «после 3 попыток» уводил
  // диагностику в сторону флапающего шлюза — хотя шлюз ответил один раз.
  let tries = 0;
  for (let i = 0; i <= retries; i++) {
    try {
      tries++;
      return await attempt({ system, user, maxTokens, model, timeoutMs, prefill });
    } catch (e) {
      last = e;
      if (!e.retryable || i === retries) break;
      await new Promise((r) => setTimeout(r, 1500 * (i + 1)));
    }
  }
  const plural = tries === 1 ? 'попытки' : 'попыток';
  throw new Error(`Anthropic-шлюз не ответил после ${tries} ${plural}: ${last?.message ?? last}`);
}
