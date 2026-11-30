// Расход в рублях по сессиям harness: токены каждого вызова маршрутов sravni ×
// цены офферов sravni-ai.ru для фактически использованного агрегатора/провайдера.
// Это оценка (биллинг агрегатора — в его кабинете). Хранится в $DSH_HOME/sravni-ai/spend.json.
import { readFile } from 'node:fs/promises'
import { writeFileAtomic } from './atomic.ts'

export interface TokenTotals {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  /** Скрытые размышления модели; в старых записях отсутствует. */
  reasoning?: number
}

export interface SessionSpend {
  rub: number
  calls: number
  tokens: TokenTotals
  /** Расход последнего вызова. */
  lastRub: number
  lastModel: string | null
  /** Вызовы без цены в офферах: их токены не оценены. */
  unpriced: number
  updatedAt: number
  /** Разбивка по моделям (ключ — модель каталога). */
  models?: Record<string, { calls: number; rub: number }>
}

/** Доля входа, прочитанного из кэша. */
export function cacheHitRate(tokens: TokenTotals): number | null {
  const prompt = tokens.input + tokens.cacheRead + tokens.cacheWrite
  return prompt === 0 ? null : tokens.cacheRead / prompt
}

export interface UsageLike {
  inputTokens?: number
  outputTokens?: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
  reasoningTokens?: number
}

export class SpendLedger {
  private sessions = new Map<string, SessionSpend>()
  private timer: ReturnType<typeof setTimeout> | undefined

  constructor(private readonly path: string, private readonly onError: (error: unknown) => void) {}

  async load(): Promise<void> {
    try {
      const raw = JSON.parse(await readFile(this.path, 'utf8')) as Record<string, SessionSpend>
      this.sessions = new Map(Object.entries(raw))
    } catch { /* пусто */ }
  }

  get(sessionId: string): SessionSpend | undefined {
    return this.sessions.get(sessionId)
  }

  /**
   * Один вызов: токены из usage-чанка × цены фактически использованного
   * агрегатора/провайдера. Если у цены нет кэша (`tok_cache == null`), чтение
   * из кэша считается по цене входа.
   */
  record(sessionId: string, modelId: string, prices: { tok_in: number | null; tok_out: number | null; tok_cache: number | null } | undefined, usage: UsageLike): void {
    const m = 1_000_000
    const rub = prices === undefined || prices.tok_in === null && prices.tok_out === null
      ? null
      : ((usage.inputTokens ?? 0) * (prices.tok_in ?? 0)
        + (usage.cacheReadTokens ?? 0) * (prices.tok_cache ?? prices.tok_in ?? 0)
        + (usage.cacheWriteTokens ?? 0) * (prices.tok_in ?? 0)
        + (usage.outputTokens ?? 0) * (prices.tok_out ?? 0)) / m
    const current = this.sessions.get(sessionId) ?? {
      rub: 0, calls: 0, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, lastRub: 0, lastModel: null, unpriced: 0, updatedAt: 0,
    }
    const next: SessionSpend = {
      rub: current.rub + (rub ?? 0),
      calls: current.calls + 1,
      tokens: {
        input: current.tokens.input + (usage.inputTokens ?? 0),
        output: current.tokens.output + (usage.outputTokens ?? 0),
        cacheRead: current.tokens.cacheRead + (usage.cacheReadTokens ?? 0),
        cacheWrite: current.tokens.cacheWrite + (usage.cacheWriteTokens ?? 0),
        reasoning: (current.tokens.reasoning ?? 0) + (usage.reasoningTokens ?? 0),
      },
      lastRub: rub ?? 0,
      lastModel: modelId,
      unpriced: current.unpriced + (rub === null ? 1 : 0),
      updatedAt: Date.now(),
      models: {
        ...current.models,
        [modelId]: { calls: (current.models?.[modelId]?.calls ?? 0) + 1, rub: (current.models?.[modelId]?.rub ?? 0) + (rub ?? 0) },
      },
    }
    this.sessions.delete(sessionId)
    this.sessions.set(sessionId, next)
    while (this.sessions.size > 500) this.sessions.delete(this.sessions.keys().next().value as string)
    this.scheduleSave()
  }

  private scheduleSave(): void {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => { void this.save() }, 2_000)
  }

  async save(): Promise<void> {
    clearTimeout(this.timer)
    try {
      await writeFileAtomic(this.path, JSON.stringify(Object.fromEntries(this.sessions)))
    } catch (error) {
      this.onError(error)
    }
  }
}
