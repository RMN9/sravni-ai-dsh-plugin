// Подключение очистки контекста к сессии DSH 0.3 (`agent/pre-step`,
// поверхностные замены через `session.append`).
//
// Алгоритм живёт в `src/context-pruner.ts` (чистый, без DSH). Здесь — только
// чтение поверхностного среза, запись замен по протоколу 0.3 (теневой
// `compaction/prune` + `surfaceOp: replace`), режим по тарифам калькулятора
// (`src/compaction-policy.ts`) и детектор «вечной отладки».
//
// Замена `tool/result` меняет ТОЛЬКО `content` и сохраняет `data` целиком
// (`turn`, `step`, `error`, `meta`), `callId`, `isError`, `source` — это
// проверяет валидатор поверхности 0.3. Штатную обрезку «голова + маркер +
// хвост» (`dsh-compaction-tool-result-pruner`) не дублируем.
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-compaction'
import type {} from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-token-meter'
import { createUserMessage, freezeMessage } from '@deepseek-ai/dsh-llm'
import type { ContentBlock, ToolResultMessage } from '@deepseek-ai/dsh-llm'
import type { Session, SessionEvent, SessionSeq } from '@deepseek-ai/dsh-session'
import type { Prices } from './catalog.ts'
import type { PruneMode } from './compaction-policy.ts'
import { decidePruneMode, pruneThresholdTokens } from './compaction-policy.ts'
import { DEFAULT_PRUNE_OPTIONS, NO_OP_DIRECTIVE, planContextPruning } from './context-pruner.ts'
import type { PruneNode, PruneOptions, PrunePlan, PruneReplacement } from './context-pruner.ts'

/** Параметры очистки из конфига/настроек. */
export interface ContextPrunerConfig {
  /** Частота очистки: auto (по тарифу), batch, every-turn, off. */
  mode: 'auto' | PruneMode
  /** Сколько последних раундов не трогать. */
  protectedTurns: number
  /** Минимальная длина текста (code points), чтобы заменять. */
  minChars: number
  /** Сколько последних ошибок оставлять. */
  keepLastErrors: number
  /** Порог пакетной очистки: доля контекстного окна модели. */
  thresholdRatio: number
  /** Порог пакетной очистки: жёсткий предел токенов (0 — не используется). */
  thresholdTokens: number
  /** Детектор «вечной отладки»: сколько раундов подряд без правок. */
  noOpRounds: number
  /** Включён ли детектор. */
  noOpGuard: boolean
  /** Заготовка: резать большие одиночные выводы до головы и хвоста. */
  trimBigOutputs?: boolean
}

export const DEFAULT_CONTEXT_PRUNER_CONFIG: ContextPrunerConfig = {
  mode: 'auto',
  protectedTurns: DEFAULT_PRUNE_OPTIONS.protectedTurns,
  minChars: DEFAULT_PRUNE_OPTIONS.minChars,
  keepLastErrors: DEFAULT_PRUNE_OPTIONS.keepLastErrors,
  thresholdRatio: 0.7,
  thresholdTokens: 0,
  noOpRounds: DEFAULT_PRUNE_OPTIONS.noOpRounds,
  // Детектор «вечной отладки» выключен по умолчанию.
  noOpGuard: false,
}

/** Что нужно подвесить в `agent/pre-step` (данные о сессиях и ценах). */
export interface ContextPrunerDeps {
  config: () => ContextPrunerConfig
  /** Цены выбранного тарифа для маршрута модели (undefined — нет цены/агрегатора). */
  pricesOf: (provider: string | undefined, model: string | undefined) => Prices | undefined
  /** Контекстное окно модели из каталога (undefined — неизвестно). */
  contextWindowOf: (model: string | undefined) => number | undefined
  /** Текущий токен-метр (для оценки и пакетного порога). */
  tokenMeter: () => { measure(session: Session): { totalTokens: number } } | undefined
  /**
   * Наблюдалось ли в этой сессии чтение кэша (`cache_read > 0`) по usage API:
   * тогда при неизвестной цене `tok_cache` считаем, что кэш у модели есть, и
   * работаем пакетно (не сбрасываем прогретый префикс каждый ход).
   */
  cacheObserved?: (session: Session) => boolean
  /** Лог. */
  log: (message: string) => void
}

type Row = { seq: SessionSeq; event: SessionEvent }

/** Событие поверхности → узел алгоритма очистки. */
function nodeOf(row: Row): PruneNode {
  const event = row.event
  const base: PruneNode = { seq: Number(row.seq), type: event.type, time: event.time }
  if (event.type === 'tool/call') {
    const data = event.data as { turn?: number; step?: number; name?: string; arguments?: string; callId?: string }
    if (typeof data.turn === 'number') base.turn = data.turn
    if (typeof data.step === 'number') base.step = data.step
    base.name = data.name
    base.arguments = data.arguments
    base.callId = data.callId
  } else if (event.type === 'tool/result') {
    const data = event.data as {
      turn?: number
      step?: number
      message?: { content?: readonly { type?: string; text?: string }[]; toolCallId?: string; isError?: boolean }
    }
    if (typeof data.turn === 'number') base.turn = data.turn
    if (typeof data.step === 'number') base.step = data.step
    base.callId = data.message?.toolCallId
    base.message = data.message
  } else if (event.type === 'assistant/message') {
    // Раунд шага берём из assistant/message: у tool-пары turn/step один и тот же.
    const data = event.data as { turn?: number; step?: number }
    if (typeof data.turn === 'number') base.turn = data.turn
    if (typeof data.step === 'number') base.step = data.step
  }
  return base
}

/** Текущие узлы поверхности сессии в порядке модели. */
function surfaceRows(session: Session): Row[] {
  const rows: Row[] = []
  for (const seq of [...session.surface.nodes]) {
    // `eventAt` устарел, но это единственный синхронный доступ к событиям
    // поверхности для синхронной проверки в `agent/pre-step`.
    // oxlint-disable-next-line typescript/no-deprecated
    const event = session.eventAt(seq)
    if (event === undefined || event.seq !== seq) continue
    rows.push({ seq, event })
  }
  return rows
}

/**
 * Применить замену контента `tool/result` через протокол теневой цены:
 * `compaction/prune` (heuristic-токены заменяемого узла) + `replace` с
 * `sourceEventSeqs: [seq]` — соседние синхронные append'ы.
 */
function applyReplacement(ctx: Context, session: Session, row: Row, replacement: PruneReplacement): boolean {
  const event = row.event
  if (event.type !== 'tool/result') return false
  const original = session.deriveEventMessage(event) as ToolResultMessage | null
  if (original === null || original.role !== 'tool') return false
  const meter = ctx.get('tokenMeter')
  if (meter === undefined) return false
  const before = meter.estimateMessage(original)
  const content = replacement.content as readonly ContentBlock[]
  const message = freezeMessage<ToolResultMessage>({ ...original, content })
  session.append('compaction/prune', {
    shadowedRange: { start: row.seq, end: row.seq },
    shadowedSeqs: [row.seq],
    shadowedTokenCount: before,
  })
  session.append('tool/result', { ...event.data, message }, {
    surfaceOp: { op: 'replace', startSeq: row.seq, endSeq: row.seq },
    sourceEventSeqs: [row.seq],
  })
  return true
}

/** Оценка размера контекста без метра: грубый подсчёт символов / 4 по поверхности. */
function fallbackTokens(session: Session): number {
  let chars = 0
  for (const row of surfaceRows(session)) {
    const message = session.deriveEventMessage(row.event)
    if (message === null) continue
    for (const block of message.content) {
      if (block.type === 'text' && typeof block.text === 'string') chars += block.text.length
    }
  }
  return Math.ceil(chars / 4)
}

/**
 * Зарегистрировать очистку контекста на сессии агента.
 *
 * Режим выбирается по тарифам: `batch` — при наличии скидки на кэш и только
 * после превышения порога (доля окна/явный лимит токенов), `every-turn` — при
 * отсутствии скидки (или `tok_cache === null`) на каждом шаге. Так дорогой
 * прогретый префикс не сбрасывается на каждом шаге.
 *
 * @returns disposer: снять слушатели и сбросить состояние.
 */
export function attachContextPruner(ctx: Context, deps: ContextPrunerDeps): () => void {
  /** Раунды, для которых уже добавлена директива «вечной отладки». */
  const directiveRounds = new WeakMap<Session, string>()
  /** Сессии, где была применена наша замена и ещё не ушёл следующий запрос. */
  const prunedSinceRequest = new WeakSet<Session>()
  /** Сессии, где после нашей замены запрос упал с 400 — прюнер отключён. */
  const disabled = new WeakSet<Session>()

  const planFor = (session: Session, cfg: ContextPrunerConfig): { plan: PrunePlan; nodes: PruneNode[] } => {
    const nodes = surfaceRows(session).map(nodeOf)
    const options: PruneOptions = {
      ...DEFAULT_PRUNE_OPTIONS,
      protectedTurns: Math.max(0, Math.floor(cfg.protectedTurns)),
      keepLastErrors: Math.max(0, Math.floor(cfg.keepLastErrors)),
      minChars: Math.max(1, Math.floor(cfg.minChars)),
      noOpRounds: Math.max(1, Math.floor(cfg.noOpRounds)),
      trimBigOutputs: cfg.trimBigOutputs === true,
    }
    return { plan: planContextPruning(nodes, options), nodes }
  }

  const batchAllowed = (session: Session, cfg: ContextPrunerConfig, model: string | undefined): boolean => {
    const meter = deps.tokenMeter()
    const tokens = meter === undefined ? fallbackTokens(session) : meter.measure(session).totalTokens
    const threshold = pruneThresholdTokens(cfg, deps.contextWindowOf(model))
    return tokens >= threshold
  }

  const runFor = (session: Session, provider?: string, model?: string): { replacements: number; directive: boolean } => {
    // 400 после нашей замены: прюнер для этой сессии отключён до конца жизни
    // сессии (безопасный fallback — дальше работает штатный путь).
    if (disabled.has(session)) return { replacements: 0, directive: false }
    const cfg = deps.config()
    const { plan, nodes } = planFor(session, cfg)
    if (nodes.length === 0) return { replacements: 0, directive: false }
    const prices = deps.pricesOf(provider, model)
    const observed = deps.cacheObserved?.(session) === true
    const mode = decidePruneMode(cfg.mode === 'auto' ? null : cfg.mode, prices, observed)

    let replacements = 0
    if (mode !== 'off' && (mode !== 'batch' || batchAllowed(session, cfg, model))) {
      for (const replacement of plan.replacements) {
        const event = session.eventAt(replacement.seq as SessionSeq)
        if (event === undefined) continue
        try {
          if (applyReplacement(ctx, session, { seq: replacement.seq as SessionSeq, event }, replacement)) replacements += 1
        } catch (error) {
          deps.log(`очистка контекста: замена узла ${replacement.seq} пропущена: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
    }
    if (replacements > 0) prunedSinceRequest.add(session)

    // Детектор «вечной отладки»: директива уходит системным сообщением с
    // цитированием узлов раундов (видна модели на следующем шаге и остаётся
    // в журнале — инвариант «видимое моделью ⟺ в журнале»). Не чаще одного
    // раза на набор раундов.
    let directive = false
    if (cfg.noOpGuard && plan.directive.pleaseStop) {
      const key = plan.directive.rounds.join(',')
      if (directiveRounds.get(session) !== key) {
        try {
          const rounds = new Set(plan.directive.rounds)
          const sourceEventSeqs = nodes
            .filter(node => node.turn !== undefined && rounds.has(node.turn))
            .map(node => node.seq as SessionSeq)
          // `system/message` — событие поверхности, его источник обязан быть
          // `system-prompt`; инструкция «зафиксировать итог» уходит
          // пользовательским сообщением (так же, как ручные инструкции).
          const message = createUserMessage({
            content: [{ type: 'text', text: NO_OP_DIRECTIVE }],
            source: { kind: 'user' },
          })
          session.append('user/message', message, {
            surfaceOp: 'append',
            ...(sourceEventSeqs.length > 0 ? { sourceEventSeqs } : {}),
          })
          directiveRounds.set(session, key)
          directive = true
        } catch (error) {
          deps.log(`детектор вечной отладки: директива не добавлена: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
    }
    return { replacements, directive }
  }

  const off = ctx.on('agent/pre-step', async (payload, next) => {
    try {
      const agent = payload.agent as { session?: Session; options?: { provider?: string; model?: string } }
      const session = agent.session
      if (session !== undefined) {
        const provider = payload.modelSelection.provider ?? agent.options?.provider
        const model = payload.modelSelection.model ?? agent.options?.model
        const result = runFor(session, provider, model)
        if (result.replacements > 0 || result.directive) {
          deps.log(`очистка контекста (${deps.config().mode}, ${model ?? '?'}): замен ${result.replacements}`
            + (result.directive ? ', директива «вечной отладки» добавлена' : ''))
        }
      }
    } catch (error) {
      deps.log(`очистка контекста: пропуск: ${error instanceof Error ? error.message : String(error)}`)
    }
    return next()
  })

  /**
   * Защита от 400: если после нашей замены (`surfaceOp: replace`) модель
   * ответила ошибкой валидации 400 — прюнер для этой сессии отключается
   * (безопасный fallback: дальше работает штатный путь, сессия не ломается).
   * Слушаем waterfall `agent/request-error`: не перехватываем обработку, а
   * просто наблюдаем и передаём управление дальше.
   */
  const offRequestError = ctx.on('agent/request-error', async (payload, next) => {
    try {
      const session = (payload.agent as { session?: Session } | undefined)?.session
      const failure = payload.failure as { status?: number; code?: string; message?: string } | undefined
      if (session !== undefined && prunedSinceRequest.has(session) && failure?.status === 400) {
        if (!disabled.has(session)) {
          disabled.add(session)
          deps.log(`очистка контекста: запрос после замены вернул 400 (${failure.code ?? 'validation'}) — прюнер отключён для этой сессии`)
        }
      }
    } catch { /* наблюдатель не должен ломать обработку ошибки */ }
    return next()
  })

  return () => {
    // Слушатель возвращает свой disposer: эффект плагина снимает его при
    // выгрузке, а WeakMap-состояние исчезает по сборке мусора.
    off()
    offRequestError()
  }
}

/** Сколько code points убрано планом (цифра для отчёта/тестов). */
export function totalCharsRemoved(replacements: readonly { charsBefore: number; charsAfter: number }[]): number {
  return replacements.reduce((sum, item) => sum + Math.max(0, item.charsBefore - item.charsAfter), 0)
}
