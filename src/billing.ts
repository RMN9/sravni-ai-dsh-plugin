// Фактические цены апстримов из истории генераций Polza.
//
// Каталог sravni-ai.ru обновляется раз в несколько часов, поэтому «внезапный»
// рост тарифа у провайдера (+100% и больше) можно не увидеть до следующего
// обновления. У Polza есть read-only эндпоинт истории генераций, где по каждому
// запросу приходят фактические списания и состав цены:
//
//   GET {base}/history/generations?limit=20&sortBy=createdAt&sortOrder=desc
//   → items[]: { model, provider, cost, usage, costLines[] }
//   costLines[]: { kind: 'prompt'|'completion'|…, unit, quantity, clientRub }
//
// Из строк `costLines` получаем фактические ₽ за 1М токенов в разрезе
// «модель + провайдер» и сравниваем с каталогом. Запрос бесплатный, ключ тот
// же, что у маршрута.
import type { AggId } from './catalog.ts'

/** Фактическая цена провайдера за 1М токенов, ₽. */
export interface LivePrice {
  input: number | null
  output: number | null
  /** Когда получено, мс. */
  at: number
}

/** Расхождение фактической цены с каталогом — сигнал пользователю. */
export interface PriceAlert {
  agg: AggId
  model: string
  provider: string
  /** Цена из каталога, ₽/1М. */
  catalogIn: number | null
  catalogOut: number | null
  /** Фактическая цена, ₽/1М. */
  liveIn: number | null
  liveOut: number | null
  /** Рост входа в процентах (каталог → факт); null — нечего сравнивать. */
  jumpPercent: number | null
  at: number
}

/** Последняя генерация по факту Polza: то же, что видно в кабинете. */
export interface LastGeneration {
  /** Идентификатор генерации: по нему коррекция расхода применяется один раз. */
  id: string | null
  model: string
  provider: string | null
  /** Вход всего (включая кэш). */
  promptTokens: number | null
  /** Из входа — прочитано из кэша. */
  cachedTokens: number | null
  completionTokens: number | null
  /** Из выхода — рассуждения. */
  reasoningTokens: number | null
  costRub: number | null
  /** Состав цены: вид строки и рубли. */
  lines: { kind: string; rub: number | null }[]
  at: number
}

const DEFAULT_TTL_MS = 2 * 60_000
const FETCH_TIMEOUT_MS = 15_000

function num(value: unknown): number | null {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number.parseFloat(value) : Number.NaN
  return Number.isFinite(parsed) ? parsed : null
}

/** Одна генерация из истории: цена и состав запроса. */
interface HistoryItem {
  id: string | null
  model: string
  provider: string | null
  cost: number | null
  promptTokens: number | null
  cachedTokens: number | null
  completionTokens: number | null
  reasoningTokens: number | null
  lines: { kind: string; quantity: number | null; rub: number | null }[]
}

function parseHistory(body: unknown): HistoryItem[] {
  const items = (body as { items?: unknown; data?: unknown } | null)?.items
    ?? (body as { data?: unknown } | null)?.data
  if (!Array.isArray(items)) return []
  return items.flatMap((raw: unknown) => {
    if (raw === null || typeof raw !== 'object') return []
    const entry = raw as Record<string, unknown>
    const model = typeof entry['model'] === 'string' ? entry['model'] : ''
    if (model === '') return []
    const lines = Array.isArray(entry['costLines'])
      ? (entry['costLines'] as unknown[]).flatMap((line: unknown) => {
        if (line === null || typeof line !== 'object') return []
        const item = line as Record<string, unknown>
        const kind = typeof item['kind'] === 'string' ? item['kind'] : ''
        if (kind === '') return []
        return [{ kind, quantity: num(item['quantity']), rub: num(item['clientRub']) }]
      })
      : []
    const usage = entry['usage'] !== null && typeof entry['usage'] === 'object'
      ? entry['usage'] as Record<string, unknown>
      : {}
    const promptDetails = usage['prompt_tokens_details'] !== null && typeof usage['prompt_tokens_details'] === 'object'
      ? usage['prompt_tokens_details'] as Record<string, unknown>
      : {}
    const completionDetails = usage['completion_tokens_details'] !== null && typeof usage['completion_tokens_details'] === 'object'
      ? usage['completion_tokens_details'] as Record<string, unknown>
      : {}
    // Рассуждения встречаются и плоским полем, и в разных диалектах usage.
    const reasoningTokens = num(usage['reasoning_tokens']) ?? num(completionDetails['reasoning_tokens'])
      ?? num(usage['reasoningTokens']) ?? num(usage['reasoning']) ?? num(usage['thinking'])
      ?? num(usage['thoughtsTokenCount'])
    return [{
      id: typeof entry['id'] === 'string' ? entry['id'] : null,
      model,
      provider: typeof entry['provider'] === 'string' ? entry['provider'] : null,
      cost: num(entry['cost']),
      promptTokens: num(usage['prompt_tokens']),
      cachedTokens: num(promptDetails['cached_tokens']),
      completionTokens: num(usage['completion_tokens']),
      reasoningTokens,
      lines,
    }]
  })
}

export class BillingFacts {
  private readonly prices = new Map<string, LivePrice>()
  private readonly lastGenerations = new Map<AggId, LastGeneration>()
  private readonly pending = new Set<AggId>()
  private readonly lastFetch = new Map<AggId, number>()
  private readonly ttlMs: number
  private readonly now: () => number

  constructor(private readonly options: {
    baseURLs: () => Readonly<Record<AggId, string>>
    log?: (message: string) => void
    ttlMs?: number
    now?: () => number
    fetchImpl?: typeof fetch
  }) {
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS
    this.now = options.now ?? Date.now
  }

  /** Фактическая цена провайдера, если она свежая. */
  priceOf(agg: AggId, model: string, provider: string): LivePrice | undefined {
    const price = this.prices.get(`${agg}/${model}/${provider}`)
    if (price === undefined) return undefined
    return this.now() - price.at > this.ttlMs ? undefined : price
  }

  /** Последняя генерация по факту агрегатора (что показывает кабинет). */
  lastOf(agg: AggId): LastGeneration | undefined {
    return this.lastGenerations.get(agg)
  }

  /** Устарело ли знание по агрегатору (чтобы не дёргать историю на каждый ход). */
  stale(agg: AggId): boolean {
    const at = this.lastFetch.get(agg)
    return at === undefined || this.now() - at > this.ttlMs
  }

  /**
   * Обновить фактические цены из истории генераций (только Polza: у RouterAI
   * такой истории нет). Никогда не бросает: это подсказка, а не условие работы.
   */
  refresh(agg: AggId, apiKey: string): void {
    if (agg !== 'polza') return
    if (this.pending.has(agg) || !this.stale(agg)) return
    this.pending.add(agg)
    const base = this.options.baseURLs()[agg].replace(/\/+$/u, '')
    const url = `${base}/history/generations?limit=20&sortBy=createdAt&sortOrder=desc&requestType=chat`
    const fetchImpl = this.options.fetchImpl ?? fetch
    void fetchImpl(url, {
      headers: { authorization: `Bearer ${apiKey}`, accept: 'application/json' },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    }).then(async response => {
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const items = parseHistory(await response.json())
      // Последняя генерация — для показа «как в кабинете»: размер запроса, кэш,
      // рассуждения и фактическая цена.
      const newest = items[0]
      if (newest !== undefined) {
        this.lastGenerations.set(agg, {
          id: newest.id,
          model: newest.model,
          provider: newest.provider,
          promptTokens: newest.promptTokens,
          cachedTokens: newest.cachedTokens,
          completionTokens: newest.completionTokens,
          reasoningTokens: newest.reasoningTokens,
          costRub: newest.cost,
          lines: newest.lines.map(line => ({ kind: line.kind, rub: line.rub })),
          at: this.now(),
        })
      }
      for (const item of items) {
        if (item.provider === null) continue
        const promptLine = item.lines.find(line => line.kind === 'prompt')
        const completionLine = item.lines.find(line => line.kind === 'completion')
        const input = promptLine?.quantity !== null && promptLine?.quantity !== undefined && promptLine.quantity > 0 && promptLine.rub !== null
          ? (promptLine.rub / promptLine.quantity) * 1_000_000
          : null
        const output = completionLine?.quantity !== null && completionLine?.quantity !== undefined && completionLine.quantity > 0 && completionLine.rub !== null
          ? (completionLine.rub / completionLine.quantity) * 1_000_000
          : null
        if (input === null && output === null) continue
        this.prices.set(`${agg}/${item.model}/${item.provider}`, { input, output, at: this.now() })
      }
      this.lastFetch.set(agg, this.now())
    }).catch((error: unknown) => {
      this.options.log?.(`история генераций ${agg}: ${error instanceof Error ? error.message : String(error)}`)
      // Повторим не раньше TTL, но не долбим на каждом запросе.
      this.lastFetch.set(agg, this.now())
    }).finally(() => { this.pending.delete(agg) })
  }

  /**
   * Сравнить фактические цены с каталогом и вернуть только заметные скачки.
   * @param catalog - функция цены каталога для пары модель/провайдер.
   * @param thresholdPercent - порог роста входа, с которого сигналим.
   */
  alerts(
    agg: AggId,
    catalog: (model: string, provider: string) => { input: number | null; output: number | null } | undefined,
    thresholdPercent: number,
  ): PriceAlert[] {
    const out: PriceAlert[] = []
    for (const [key, live] of this.prices) {
      const [aggId, model, provider] = key.split('/')
      if (aggId !== agg || model === undefined || provider === undefined) continue
      const known = catalog(model, provider)
      if (known === undefined) continue
      const jump = known.input !== null && known.input > 0 && live.input !== null
        ? ((live.input - known.input) / known.input) * 100
        : null
      if (jump === null || jump < thresholdPercent) continue
      out.push({
        agg,
        model,
        provider,
        catalogIn: known.input,
        catalogOut: known.output,
        liveIn: live.input,
        liveOut: live.output,
        jumpPercent: jump,
        at: live.at,
      })
    }
    return out.sort((a, b) => (b.jumpPercent ?? 0) - (a.jumpPercent ?? 0))
  }
}
