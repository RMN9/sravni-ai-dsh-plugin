// Авто-триггеры нашего CompactionEngine: то, что делает штатный движок
// (`dsh-compaction-basic`) в своих слушателях. Без них `compactIfNeeded`
// никто не вызывает: порог сам по себе не срабатывает.
//
// Слушатели:
//  - `agent/pre-step` — компакт здесь не запускаем: шаг уже внутри открытого
//    хода, а `compaction/start` с `turn: null` валидатор журнала отвергает
//    (`compaction/start does not match the open turn`). Просто пропускаем шаг.
//  - `agent/request-error` — ошибка окна `CONTEXT_WINDOW_EXCEEDED` приходит
//    внутри открытого хода; сжатие откладывается до закрытия хода (`turn/end`).
//  - `session/event` → `turn/end` — безопасная точка: ход закрыт, после
//    закрытия запускаем `compactIfNeeded(agent, 'pressure', signal)` через
//    `agent.runMaintenance(...)`, чтобы не занять фазу следующего хода.
//
// Всё делается строго «между ходами», чтобы журнал сессии оставался валидным
// при чтении (формат V4 проверяет владельца `compaction/start` по открытому
// ходу), но с нашими правилами хвоста (5%, защита последних шагов/правок/
// защищённых инструментов).
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type { CompactionResult } from '@deepseek-ai/dsh-compaction'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Session } from '@deepseek-ai/dsh-session'
import type { CheapCompactionEngine } from './cheap-compaction.ts'
import { traceCompaction } from './compaction-trace.ts'

/** Код ошибки провайдера «вход не помещается в окно модели». */
const CONTEXT_WINDOW_EXCEEDED = 'CONTEXT_WINDOW_EXCEEDED'

export interface CompactionTriggerDeps {
  /** Наш движок (уже зарегистрирован как `ctx.compaction`). */
  engine: CheapCompactionEngine
  /** Лог. */
  log: (message: string) => void
}

interface PreStepPayload {
  agent: Agent
  signal: AbortSignal
  modelSelection?: { provider?: string; model?: string }
}

interface RequestErrorPayload {
  agent: Agent
  failure?: { code?: string; message?: string }
  signal: AbortSignal
}

function sessionOf(agent: Agent): Session | undefined {
  return (agent as unknown as { session?: Session }).session
}

function logResult(log: (message: string) => void, agent: Agent, result: CompactionResult | null, trigger: string): void {
  if (result === null) return
  log(`compaction (${trigger}): shadowed ${result.shadowedSeqs.length} nodes`
    + ` (seqs ${result.shadowedRange.start}-${result.shadowedRange.end}, ~${result.shadowedTokenCount} tokens)`
    + ` · ${sessionOf(agent)?.id ?? '?'}`)
}

/**
 * Подключить авто-триггеры к нашему движку.
 * @returns disposer: снять слушатели.
 */
export function attachCompactionTriggers(ctx: Context, deps: CompactionTriggerDeps): () => void {
  const { engine, log } = deps
  /** Счётчик retry после переполнения окна (оставлен для совместимости; сейчас не используется). */
  void 0

  const offPreStep = ctx.on('agent/pre-step', async (payload: PreStepPayload, next) => {
    const signal = payload.signal
    traceCompaction('pre-step: enter', { aborted: signal.aborted, hasAgent: payload.agent !== undefined })
    if (signal.aborted) return next()
    // `agent/pre-step` выполняется уже ВНУТРИ открытого хода: писать сюда
    // `compaction/start` с `turn: null` нельзя — журнал отвергается
    // валидатором (`compaction/start does not match the open turn`). Поэтому
    // на pre-step авто-компакт не запускаем; срабатывание — по `turn/end`
    // (см. ниже), когда ход уже закрыт.
    traceCompaction('pre-step: skipped (open turn)')
    return next()
  })

  const offRequestError = ctx.on('agent/request-error', async (payload: RequestErrorPayload, next) => {
    const signal = payload.signal
    if (signal.aborted) return next()
    if (payload.failure?.code !== CONTEXT_WINDOW_EXCEEDED) return next()
    // Ошибка переполнения окна приходит внутри открытого хода (шаг уже
    // начат, `step/start` в журнале есть). Сжать и здесь нельзя: это сломало
    // бы журнал (`compaction/start does not match the open turn`). Пробрасываем
    // ошибку дальше; ход закроется `turn/end`, а сжатие сделает idle-триггер.
    traceCompaction('request-error: overflow inside open turn — defer to idle compaction')
    return next()
  })

  // Безопасная точка авто-компакта: после закрытия хода (`turn/end`) — ход
  // уже не открыт, `compaction/start` с `turn: null` валиден («строго между
  // ходами»). Статус агента поэтому не проверяем: сразу после `turn/end`
  // драйвер ещё успевает стать `running` на следующем шаге и на
  // `agent/status` надеяться нельзя. `runMaintenance` захватывает фазу
  // синхронно: если следующий ход/задача уже заняли её — пропускаем до
  // следующего `turn/end`.

  const scheduleIdlePressureCompaction = (agent: Agent): void => {
    traceCompaction('turn-end: schedule auto compaction')
    void (async () => {
      try {
        const runtime = agent as unknown as {
          whenIdle: () => Promise<void>
          runMaintenance: <T>(task: (signal: AbortSignal) => Promise<T>) => Promise<T>
        }
        // `turn/end` приходит, когда драйвер хода ещё не завершился: сразу
        // `runMaintenance` бросает «already has active work». Дожидаемся
        // настоящей паузы агента (драйвер завершился) и только тогда
        // захватываем фазу maintenance.
        await runtime.whenIdle()
        const result = await runtime
          .runMaintenance(async (maintenanceSignal) => engine.compactIfNeeded(agent, 'pressure', maintenanceSignal))
        if (result !== null) logResult(log, agent, result, 'idle pressure')
      } catch (error) {
        // Ход или maintenance уже заняли фазу — пропускаем до следующего turn/end.
        traceCompaction('turn-end: compaction skipped', {
          message: error instanceof Error ? error.message : String(error),
          stack: error instanceof Error ? error.stack?.split('\n').slice(0, 6).join(' | ') : undefined,
        })
        if (error instanceof Error && error.message.includes('already has active work')) return
        log(`compaction (turn-end pressure) failed: ${error instanceof Error ? error.message : String(error)}`)
      }
    })()
  }

  /** Агент по сессии, чтобы запустить maintenance из `turn/end`. */
  const agentsBySession = new WeakMap<object, Agent>()
  const offStatusAgent = ctx.on('agent/status', ({ agent }) => {
    agentsBySession.set(agent.session as unknown as object, agent)
  })

  const offSessionEvent = ctx.on('session/event', (session, event) => {
    if (event.type !== 'turn/end') return
    const agent = agentsBySession.get(session as unknown as object)
    if (agent === undefined) return
    scheduleIdlePressureCompaction(agent)
  })

  return () => {
    offPreStep()
    offRequestError()
    offStatusAgent()
    offSessionEvent()
  }
}
