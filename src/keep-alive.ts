// Прогрев кэша (Keep-Alive): держит прогретый префикс провайдера тёплым,
// пока модель ждёт ответа пользователя. Выключен по умолчанию.
//
// Взвод — по `session/event` → `turn/end` (переживает ошибочные и отменённые
// ходы; `agent/turn-stopping` в таких ходах не вызывается). Пинг — тот же
// запрос, что ушёл в последнем ходу сессии, через `ctx.llm.stream` с
// `maxTokens: 1` и пометкой WeakSet (остальные `llm/stream`-слушатели плагина
// пинг не видят). Остановка: `agent/pre-step` (новый ход), `session/disposed`,
// исчерпание `maxPauseMinutes`, выключенный режим, стоп-кран.
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-session'
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import type { Session } from '@deepseek-ai/dsh-session'
import type { Prices } from './catalog.ts'
import type { KeepAlivePolicyInput } from './compaction-policy.ts'
import { keepAliveAllowed, keepAliveIntervals } from './compaction-policy.ts'

/** Режим прогрева кэша. */
export type KeepAliveMode = 'off' | 'dry' | 'on'

export interface KeepAliveConfig {
  mode: KeepAliveMode | null
  /** Минимальная цена входа (₽/1М), ниже которой прогрев не включается. */
  minInputPriceRub: number
  /** Минимальный контекст (токенов), при котором пинг имеет смысл. */
  minContextTokens: number
  /** Интервал пингов (минуты): заодно оценка TTL кэша. */
  minIntervalMinutes: number
  /** Максимальная пауза (минуты): дольше — не греем. */
  maxPauseMinutes: number
  /** Сколько пингов максимум за одну паузу (после `turn/end`). */
  maxPingsPerPause: number
}

export const DEFAULT_KEEP_ALIVE_CONFIG: KeepAliveConfig = {
  mode: 'off',
  minInputPriceRub: 50,
  minContextTokens: 30_000,
  minIntervalMinutes: 5,
  maxPauseMinutes: 25,
  maxPingsPerPause: 2,
}

/**
 * Сколько пингов максимум за одну паузу (после `turn/end`). TTL кэша
 * провайдеры не сообщают, поэтому даже «свежий» кэш может промахнуться и
 * оплатить весь контекст; пара пингов покрывает короткие паузы, дальше
 * дешевле дождаться пользователя.
 */
export const MAX_PINGS_PER_PAUSE = DEFAULT_KEEP_ALIVE_CONFIG.maxPingsPerPause

export interface KeepAliveDeps {
  config: () => KeepAliveConfig
  /** Тарифы выбранного провайдера (по actual provider из запроса). */
  pricesOf: (provider: string, model: string) => Prices | undefined
  /** Сессия заблокирована стоп-краном. */
  blocked: (sessionId: string) => boolean
  /** Пометить объект запроса как пинг (его пропускают наши `llm/stream`-хуки). */
  markPing: (options: GenerateOptions) => void
  /** Проверить, что запрос — пинг. */
  isPing: (options: unknown) => boolean
  /** Лог. */
  log: (message: string) => void
}

/** `usage` последнего ответа сессии: полный вход и прочитанный кэш. */
interface UsageSample {
  inputTokens?: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
}

interface SessionState {
  request?: GenerateOptions
  contextTokens?: number
  lastTurnEndAt?: number
  timer?: ReturnType<typeof setTimeout>
  timerAt?: number
  pingCount: number
  controller?: AbortController
  pinging: boolean
}

function sessionIdOf(session: unknown): string {
  const candidate = session as {
    id?: unknown
    header?: { id?: unknown }
    headerId?: unknown
    sessionId?: unknown
  } | null | undefined
  const raw = candidate?.id ?? candidate?.header?.id ?? candidate?.headerId ?? candidate?.sessionId
  return raw === undefined || raw === null ? '' : String(raw)
}

function policyOf(cfg: KeepAliveConfig): KeepAlivePolicyInput {
  return {
    enabled: cfg.mode === 'on' || cfg.mode === 'dry',
    minInputPriceRub: cfg.minInputPriceRub,
    minContextTokens: cfg.minContextTokens,
    minIntervalMinutes: cfg.minIntervalMinutes,
    maxPauseMinutes: cfg.maxPauseMinutes,
  }
}

/**
 * Установить прогрев кэша на контекст плагина.
 *
 * @returns disposer: снять таймеры и очистить состояние.
 */
export function attachKeepAlive(ctx: Context, deps: KeepAliveDeps): () => void {
  const states = new Map<string, SessionState>()
  const stateOf = (id: string): SessionState => {
    let state = states.get(id)
    if (state === undefined) {
      state = { pingCount: 0, pinging: false }
      states.set(id, state)
    }
    return state
  }
  const clearTimer = (state: SessionState): void => {
    if (state.timer !== undefined) {
      clearTimeout(state.timer)
      state.timer = undefined
      state.timerAt = undefined
    }
  }
  const abortPing = (state: SessionState): void => {
    state.controller?.abort()
    state.controller = undefined
    state.pinging = false
  }

  /** Один пинг: тот же запрос, `maxTokens: 1`, свой AbortController. */
  const ping = async (sessionId: string): Promise<void> => {
    const state = states.get(sessionId)
    if (state === undefined || state.request === undefined || state.pinging) return
    const cfg = deps.config()
    if (cfg.mode === 'off') return
    const request = state.request
    // TTL кэша провайдеры не сообщают: после `minIntervalMinutes` при знании,
    // что кэш живой, пинг всё равно может промахнуться (TTL у части моделей
    // всего 5 минут) и оплатить весь контекст. Греем не больше пары раз за
    // паузу — дальше дешевле дождаться естественного ответа пользователя.
    if (state.pingCount >= cfg.maxPingsPerPause) return
    const prices = deps.pricesOf(request.provider, request.model)
    if (!keepAliveAllowed(policyOf(cfg), prices, state.contextTokens).allowed) return
    if (deps.blocked(sessionId)) return
    if (state.lastTurnEndAt !== undefined && Date.now() - state.lastTurnEndAt > cfg.maxPauseMinutes * 60_000) return

    // `dry`: только записываем решение, ничего не отправляем.
    if (cfg.mode === 'dry') {
      state.pingCount += 1
      deps.log(`прогрев кэша (dry): ${request.provider}/${request.model}, контекст ≈${state.contextTokens ?? 0} токенов`)
      return
    }

    const controller = new AbortController()
    state.controller = controller
    state.pinging = true
    try {
      const pingOptions = { ...request, maxTokens: 1, signal: controller.signal } as GenerateOptions
      deps.markPing(pingOptions)
      let usage: UsageSample | undefined
      for await (const chunk of ctx.llm.stream(pingOptions) as AsyncIterable<StreamChunk>) {
        if (chunk.type === 'usage') usage = chunk.usage as UsageSample
      }
      state.pingCount += 1
      // Признак попадания: кэш прочитан и почти весь контекст пришёл из кэша.
      const read = usage?.cacheReadTokens ?? 0
      const hit = state.contextTokens !== undefined && read > 0 && (state.contextTokens - read) <= 20_000
      deps.log(`прогрев кэша: ${request.provider}/${request.model}, контекст ≈${state.contextTokens ?? 0}, `
        + `кэш прочитан ${read}${hit ? ' (попадание)' : ''}`)
    } catch (error) {
      deps.log(`прогрев кэша: пинг не удался (${error instanceof Error ? error.message : String(error)})`)
    } finally {
      if (state.controller === controller) {
        state.controller = undefined
        state.pinging = false
      }
    }
  }

  /** Пересчитать условия и (пере)взвести `unref`-таймер. */
  const arm = (sessionId: string): void => {
    const state = states.get(sessionId)
    if (state === undefined || state.request === undefined || state.pinging) return
    const cfg = deps.config()
    const request = state.request
    if (state.pingCount >= cfg.maxPingsPerPause) {
      clearTimer(state)
      return
    }
    const prices = deps.pricesOf(request.provider, request.model)
    if (!keepAliveAllowed(policyOf(cfg), prices, state.contextTokens).allowed) {
      clearTimer(state)
      return
    }
    const intervals = keepAliveIntervals(cfg.minIntervalMinutes, cfg.maxPauseMinutes)
    if (intervals === null) {
      clearTimer(state)
      return
    }
    if (state.lastTurnEndAt !== undefined && Date.now() - state.lastTurnEndAt >= cfg.maxPauseMinutes * 60_000) {
      clearTimer(state)
      return
    }
    if (state.timer !== undefined) return
    const delay = intervals.pingEveryMinutes * 60_000
    state.timerAt = Date.now() + delay
    state.timer = setTimeout(() => {
      state.timer = undefined
      state.timerAt = undefined
      void ping(sessionId)
      // После пинга — следующий интервал, если пауза ещё идёт.
      arm(sessionId)
    }, delay)
    // Не держим процесс живым: таймер без `.unref()` мешает выходу harness.
    ;(state.timer as { unref?: () => void }).unref?.()
  }

  // ---- События ----

  /** Ходовой запрос (не пинг, не служебный): запомнить по ссылке + usage из потока. */
  const offStream = ctx.on('llm/stream', (options, next) => {
    if (deps.isPing(options) || options.sessionId === undefined || (options as { purpose?: unknown }).purpose !== undefined) {
      return next()
    }
    const state = stateOf(String(options.sessionId))
    state.request = options
    return (async function* () {
      for await (const chunk of await next()) {
        if (chunk.type === 'usage') {
          const usage = chunk.usage as UsageSample
          const total = (usage.inputTokens ?? 0) + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0)
          if (total > 0) state.contextTokens = total
        }
        yield chunk
      }
    })()
  })

  /** Конец хода — взвод таймера (переживает ошибочные и отменённые ходы). */
  const offSessionEvent = ctx.on('session/event', (session, event) => {
    if (event.type !== 'turn/end') return
    const id = sessionIdOf(session)
    if (id === '') return
    const state = stateOf(id)
    state.lastTurnEndAt = Date.now()
    state.pingCount = 0
    arm(id)
  })

  /** Новый шаг — снять таймер и отменить текущий пинг. */
  const offPreStep = ctx.on('agent/pre-step', async (payload, next) => {
    try {
      const id = sessionIdOf((payload.agent as { session?: Session }).session)
      const state = states.get(id)
      if (state !== undefined) {
        clearTimer(state)
        abortPing(state)
        state.lastTurnEndAt = undefined
      }
    } catch { /* не ломаем ход */ }
    return next()
  })

  /** Сессия освобождена — снять таймер и состояние. */
  const offDisposed = ctx.on('session/disposed', (session) => {
    const id = sessionIdOf(session)
    const state = states.get(id)
    if (state !== undefined) {
      clearTimer(state)
      abortPing(state)
      states.delete(id)
    }
  })

  return () => {
    offStream()
    offSessionEvent()
    offPreStep()
    offDisposed()
    for (const state of states.values()) {
      clearTimer(state)
      abortPing(state)
    }
    states.clear()
  }
}

export { sessionIdOf }
