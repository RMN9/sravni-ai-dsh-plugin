// Детали генерации шлюза: фактический апстрим и списание по `id` ответа.
//
// RouterAI: `GET {base}/generation?id=rai-…` (и `/generation/rai-…`) с ключом
// пользователя отдаёт
//   {"data":{"id":"rai-…","model":"…","provider":"relace",
//            "total_cost":0.0156,"usage":{…,"input_cached_tokens":N}}}
// — единственный доступный из Node источник факта: заголовок `x-generation-id`
// шлюз выпускает только браузеру (CORS `expose-headers`), а тело ответа поля
// `provider` не несёт.
//
// Осторожно: эндпоинт лимитирован (в замерах 12.12.2026 — ~0.7 запроса/с, ответ
// 429 при пачке). Поэтому: ретрай с паузами, и НИКОГДА не превращаем «не
// выяснили» (429/сеть/чужой id) в «нарушение» — иначе стоп-кран срабатывает на
// пустом месте.
import type { AggId } from './catalog.ts'
import type { ProviderPrices } from './guard.ts'

/** Факт генерации: кто обслужил запрос и сколько он стоил. */
export interface GenerationFacts {
  id: string
  model: string | null
  /** Имя апстрима как его пишет шлюз (`relace`, `byteplus`, `relace/priority`). */
  provider: string | null
  /** Списание в валюте агрегатора (у Polza/RouterAI — рубли). */
  cost: number | null
  promptTokens: number | null
  cachedTokens: number | null
  completionTokens: number | null
  at: number
}

const TIMEOUT_MS = 15_000

/** Доля цены кэша от цены входа, когда своего тарифа кэша нет (обычно 4–10×). */
const CACHE_FROM_INPUT = 0.075

/**
 * Цена по фактическому списанию (`total_cost` / токены запроса).
 *
 * Тариф priority-апстримов не публикуется отдельной строкой каталога, но есть
 * факт: детали генерации несут списание и токены. Сравнивая его с каталогом,
 * стоп-кран судит по деньгам, а не только по имени апстрима.
 * @returns ₽ за 1М входа/выхода; `null` — токенов нет, считать нечего.
 */
export function livePrices(facts: GenerationFacts): ProviderPrices | null {
  if (facts.cost === null) return null
  const prompt = (facts.promptTokens ?? 0)
  const output = facts.completionTokens ?? 0
  if (prompt <= 0 || output <= 0) return null
  // Стоимость ответа раскладывается по долям `agentCost` (10% вход, 85% кэш,
  // 5% выход — так считает сама сессия), поэтому сравнение идёт той же меркой,
  // что и тарифы каталога. Кэш не публикуется отдельно — берём долю входа.
  const perMillion = (facts.cost / (prompt + output)) * 1_000_000
  const tokIn = perMillion / (0.10 + 0.85 * CACHE_FROM_INPUT + 0.05)
  return { tok_in: tokIn, tok_out: tokIn, tok_cache: tokIn * CACHE_FROM_INPUT }
}

function num(value: unknown): number | null {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number.parseFloat(value) : Number.NaN
  return Number.isFinite(parsed) ? parsed : null
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null
}

/**
 * Разобрать ответ деталей генерации в обоих диалектах.
 *
 * Опорные поля (`provider`, `model`, токены) терпимы к оформлению: RouterAI
 * кладёт всё в `data`, Polza может вернуть плоский объект; вложенность
 * `usage`/`token_usage` пробуем по очереди.
 */
export function parseGeneration(id: string, body: unknown, at = Date.now()): GenerationFacts | null {
  const envelope = body !== null && typeof body === 'object' ? body as Record<string, unknown> : {}
  const data = envelope['data'] !== null && typeof envelope['data'] === 'object'
    ? envelope['data'] as Record<string, unknown>
    : envelope
  const usageRaw = data['usage'] ?? data['token_usage'] ?? data['usage_details']
  const usage = usageRaw !== null && typeof usageRaw === 'object' ? usageRaw as Record<string, unknown> : {}
  const promptDetails = usage['prompt_tokens_details'] !== null && typeof usage['prompt_tokens_details'] === 'object'
    ? usage['prompt_tokens_details'] as Record<string, unknown>
    : {}
  const provider = str(data['provider']) ?? str(data['provider_name']) ?? str(data['upstream_provider']) ?? str(data['router_account_name'])
  const cost = num(data['total_cost']) ?? num(data['cost']) ?? num(data['client_cost'])
  if (provider === null && cost === null && usageRaw === null) return null
  return {
    id: id,
    model: str(data['model']) ?? str(data['model_id']),
    provider,
    cost,
    promptTokens: num(usage['input_tokens']) ?? num(usage['prompt_tokens']),
    cachedTokens: num(usage['input_cached_tokens']) ?? num(usage['cached_tokens']) ?? num(promptDetails['cached_tokens']),
    completionTokens: num(usage['output_tokens']) ?? num(usage['completion_tokens']),
    at,
  }
}

/**
 * Запросить детали одной генерации.
 *
 * @returns факт; `undefined` — не выяснено (лимит частоты, сеть, чужой id);
 *   `null` — эндпоинта деталей у агрегатора нет (404).
 */
export async function fetchGeneration(options: {
  agg: AggId
  baseURL: string
  apiKey: string
  generationId: string
  fetchImpl?: typeof fetch
  timeoutMs?: number
}): Promise<GenerationFacts | undefined | null> {
  const fetchImpl = options.fetchImpl ?? fetch
  const base = options.baseURL.replace(/\/+$/u, '')
  const id = encodeURIComponent(options.generationId)
  const url = `${base}/generation?id=${id}`
  // Браузерный профиль: sravni-ai.ru блокирует дефолтный `user-agent`
  // Node/undici (см. `BROWSER_HEADERS` в catalog.ts).
  const browserUA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'
  const headers: Record<string, string> = {
    authorization: `Bearer ${options.apiKey}`,
    accept: 'application/json',
    'user-agent': browserUA,
  }
  // Две попытки максимум: детали нужны к концу шага, а не через полминуты.
  let delay = 300
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let response: Response
    try {
      response = await fetchImpl(url, { headers, signal: AbortSignal.timeout(options.timeoutMs ?? TIMEOUT_MS) })
    } catch {
      return undefined
    }
    if (response.status === 404) return null
    if (response.status === 429) {
      const retryAfter = Number.parseFloat(response.headers.get('retry-after') ?? '')
      const wait = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1_000 : delay
      await new Promise(resolve => setTimeout(resolve, Math.min(wait, 800)))
      delay *= 2
      continue
    }
    if (!response.ok) return undefined
    try {
      return parseGeneration(options.generationId, await response.json())
    } catch {
      return undefined
    }
  }
  return undefined
}

/** Детали в фоне: запрос начинается раньше, итог забираем на `finish`. */
export function settleGeneration(
  load: () => Promise<GenerationFacts | undefined | null>,
): Promise<GenerationFacts | undefined | null> {
  try {
    return load().catch(() => undefined)
  } catch {
    return Promise.resolve(undefined)
  }
}

/** Очередь опроса деталей: шлюз лимитирует частоту, параллельные запросы — в конец. */
const GENERATION_GAP_MS = 450
let lastGenerationAt = 0
let generationQueue = Promise.resolve()

/**
 * Детали генерации с ограничением частоты.
 *
 * Замеры 12.12.2026: пачка запросов к `/generation` даёт 429 (только браузерный
 * профиль спасает), поэтому запросы этого сеанса идут строго по одному с паузой.
 * Если лимит всё же сработал, `fetchGeneration` вернёт «не выяснено»: нарушением
 * это не считается.
 */
export function throttleGeneration<T>(task: () => Promise<T>): Promise<T> {
  const run = generationQueue.then(async () => {
    const wait = Math.max(0, lastGenerationAt + GENERATION_GAP_MS - Date.now())
    if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait))
    lastGenerationAt = Date.now()
    return task()
  })
  generationQueue = run.then(() => undefined, () => undefined)
  return run
}
