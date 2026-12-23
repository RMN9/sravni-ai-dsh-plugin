// Наш детерминированный CompactionEngine (сжатие истории без вызова LLM).
//
// В 0.3 `ctx.compaction` — абстрактный сервис один на контекст; наш движок
// регистрируется ВМЕСТО `dsh-compaction-basic` в той же Cordis-группе
// `compaction` (в профиле строка `compaction-basic` выключается, строка
// `sravni-cheap-compaction` указывает на `@sravni-ai/dsh-plugin`).
//
// Склейка «старых» поверхностных узлов в одну сводку-заметку:
//   • границы — сбалансированные по парам tool-call/tool-result
//     (`toolPairingBalancedBefore/After` из `@deepseek-ai/dsh-compaction`);
//   • системный узел на позиции 0 не трогается (защита поверхности 0.3);
//   • журнал — источник правды: `compaction/start` → `compaction/summary` →
//     `user/message` с `surfaceOp:{op:'replace'}` → `compaction/end`, а
//     `shadowedTokenCount` — heuristic-токены сжимаемого диапазона;
//   • ошибки — fail-open: возвращаем `null`, ход не ломаем.
import { randomUUID } from 'node:crypto'
import { Context, Service } from '@deepseek-ai/cordis'
import { CompactionEngine, CompactionId, ManualCompactionError, compactCheckpointSource, toolPairingBalancedAfter, toolPairingBalancedBefore } from '@deepseek-ai/dsh-compaction'
import type { CompactionResult, CompactionTrigger } from '@deepseek-ai/dsh-compaction'
import type { CommandId } from '@deepseek-ai/dsh-commands/types'
import type { Session, SessionSeq } from '@deepseek-ai/dsh-session'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createUserMessage, freezeMessage } from '@deepseek-ai/dsh-llm'
import type { ContentBlock, UserMessage } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-token-meter'
import type { TokenMeasurement } from '@deepseek-ai/dsh-token-meter'
import { editedFilesInRange, hasOpenStep, safetyTailStart, SAFE_PROTECTED_TOOLS } from './compaction-safety.ts'
import { traceCompaction } from './compaction-trace.ts'
import type { SafetyNode } from './compaction-safety.ts'

const SUMMARY_PREAMBLE = 'Earlier conversation was compacted deterministically (no LLM summarization). '
  + 'The following positions were dropped from the model-visible history; continue from the latest messages.'

const SUMMARY_TAG_OPEN = '<compacted-history>'
const SUMMARY_TAG_CLOSE = '</compacted-history>'

/** Грубая оценка «полезной» сводки по истории (для подхода к порогу). */
function estimatedSummaryTokens(length: number): number {
  return 60 + Math.min(length, 40) * 10
}

/**
 * Открытый ход в журнале сессии (последний `turn/start` без `turn/end`).
 * Внутри открытого хода авто-компакт запрещён: `compaction/start` с
 * `turn: null` не совпадает с открытым ходом и ломает журнал при чтении
 * (`SessionFormatError`). Возвращает номер открытого хода или null.
 */
function openTurnOf(session: Session): number | null {
  const events = (session as unknown as { events?: readonly { type?: string; data?: { turn?: number } }[] }).events
  if (Array.isArray(events)) {
    for (let index = events.length - 1; index >= 0; index -= 1) {
      const type = events[index]?.type
      if (type === 'turn/end') return null
      if (type === 'turn/start') {
        const turn = events[index]?.data?.turn
        return typeof turn === 'number' ? turn : -1
      }
    }
    return null
  }
  // Fallback: служебный метод ядра, если коллекция событий недоступна.
  const seq = (session as unknown as { seq?: number }).seq
  if (typeof seq !== 'number') return null
  const reader = session as unknown as { eventAt?: (seq: SessionSeq) => { type?: string; data?: { turn?: number } } | undefined }
  if (typeof reader.eventAt !== 'function') return null
  for (let index = seq - 1; index >= 0; index -= 1) {
    // Вызываем как метод сессии: `eventAt` в рантайме обращается к `this.data`,
    // вызов отвязанной ссылкой (`const f = session.eventAt; f(seq)`) роняет
    // чтение с `Cannot read properties of undefined (reading 'data')`.
    const event = reader.eventAt.call(session, index as SessionSeq)
    if (event?.type === 'turn/end') return null
    if (event?.type === 'turn/start') return typeof event.data?.turn === 'number' ? event.data.turn : -1
  }
  return null
}

/** Маршрут из последнего заголовка запроса сессии (если есть). */
function headerRoute(session: Session): { provider: string; model: string } | undefined {
  const header = (session as unknown as { requestHeader?: () => { config?: { provider?: string; model?: string } } | undefined })
    .requestHeader?.()
  const config = header?.config
  if (config === undefined || config.provider === undefined || config.model === undefined) return undefined
  return { provider: config.provider, model: config.model }
}

/** Проверить диапазон поверхности: границы и баланс пар tool-call/tool-result. */
function validateRegion(session: Session, start: SessionSeq, end: SessionSeq): { startIdx: number; endIdx: number; shadowedSeqs: SessionSeq[] } {
  const nodes = session.surface.nodes
  const startIdx = nodes.indexOf(start)
  const endIdx = nodes.indexOf(end)
  if (startIdx === -1) throw new Error(`cheap-compaction: start seq ${start} not found in surface`)
  if (endIdx === -1) throw new Error(`cheap-compaction: end seq ${end} not found in surface`)
  if (startIdx > endIdx) throw new Error(`cheap-compaction: start seq ${start} is after end seq ${end}`)
  const head = session.eventAt(nodes[0]!)
  if (startIdx === 0 && head?.type === 'system/message') {
    throw new Error('cheap-compaction: the initial system message is protected and cannot be compacted')
  }
  if (!toolPairingBalancedBefore(session, nodes[startIdx]!)) {
    throw new Error(`cheap-compaction: start seq ${start} is not a tool-pairing balanced boundary`)
  }
  if (!toolPairingBalancedAfter(session, nodes[endIdx]!)) {
    throw new Error(`cheap-compaction: end seq ${end} is not a tool-pairing balanced boundary`)
  }
  return { startIdx, endIdx, shadowedSeqs: nodes.slice(startIdx, endIdx + 1) }
}

/**
 * Сформировать сводку-заметку по сжимаемым узлам (без LLM).
 * Модель видит в чекпоинте только факты: какие вызовы и ошибки были, без
 * контента результатов. Исходные события остаются в журнале для отладки.
 */
function summaryBlocks(session: Session, shadowedSeqs: readonly SessionSeq[]): ContentBlock[] {
  const lines: string[] = []
  let toolCalls = 0
  let toolResults = 0
  let toolErrors = 0
  for (const seq of shadowedSeqs) {
    const event = session.eventAt(seq)
    if (event === undefined) continue
    if (event.type === 'tool/call') {
      toolCalls += 1
      const data = event.data as { name?: string; turn?: number }
      if (data.name !== undefined) lines.push(`- [turn ${data.turn ?? '?'}] call ${data.name}`)
    } else if (event.type === 'tool/result') {
      toolResults += 1
      const data = event.data as { message?: { isError?: boolean } }
      if (data.message?.isError === true) toolErrors += 1
    }
  }
  // Изменённые файлы: модель не должна «забыть», что уже сделано (правки
  // остаются на диске, но их след в истории уходит в сводку).
  const nodes = safetyNodes(session)
  const startIdx = nodes.findIndex(node => node.seq === Number(shadowedSeqs[0]))
  const endIdx = nodes.findIndex(node => node.seq === Number(shadowedSeqs[shadowedSeqs.length - 1]))
  const edited = startIdx >= 0 && endIdx >= startIdx ? editedFilesInRange(nodes, startIdx, endIdx) : []
  const stats = `Compacted ${shadowedSeqs.length} history nodes: ${toolCalls} tool calls, ${toolResults} tool results`
    + `${toolErrors > 0 ? `, ${toolErrors} errors` : ''}.`
  const editedLine = edited.length === 0 ? [] : [`Files edited (already changed on disk):`, ...edited.map(path => `- ${path}`)]
  const body = [SUMMARY_PREAMBLE, '', SUMMARY_TAG_OPEN, stats, ...lines.slice(0, 40), ...editedLine, SUMMARY_TAG_CLOSE]
  return [{ type: 'text', text: body.join('\n') }]
}

/** Узлы поверхности для правил безопасности. */
function safetyNodes(session: Session): SafetyNode[] {
  return session.surface.nodes.map(seq => ({ seq: Number(seq), event: session.eventAt(seq) }))
}

/** Выбрать диапазон: сохранить хвост `retainTokens`, сдвинуть границы к балансу. */
export function selectCompactableRange(
  session: Session,
  measurement: TokenMeasurement,
  retainTokens: number,
): { start: SessionSeq; end: SessionSeq } | null {
  const priced = measurement.nodes
  const nodes = session.surface.nodes
  if (priced.length !== nodes.length || priced.some((node, index) => node.seq !== nodes[index])) return null
  if (priced.length === 0) return null
  const firstIdx = session.eventAt(nodes[0]!)?.type === 'system/message' ? 1 : 0
  let accumulated = 0
  let keepFromIdx = priced.length
  for (let index = priced.length - 1; index >= 0; index -= 1) {
    accumulated += priced[index]!.tokens
    keepFromIdx = index
    if (accumulated >= retainTokens) break
  }
  // Безопасность результата: не сжимаем последний шаг с инструментами,
  // недавние правки файлов и защищённые инструменты (todo/план/вопросы),
  // даже если они попали в «хвост по доле окна».
  keepFromIdx = safetyTailStart(safetyNodes(session), keepFromIdx)
  while (keepFromIdx > firstIdx && !toolPairingBalancedBefore(session, nodes[keepFromIdx]!)) keepFromIdx -= 1
  if (keepFromIdx <= firstIdx) return null
  return { start: nodes[firstIdx]!, end: nodes[keepFromIdx - 1]! }
}

/** Есть ли в поверхностном срезе вызовы инструментов (read/edit/write/bash и т.п.). */
function hasToolCallsInRange(session: Session, seqs: readonly SessionSeq[]): boolean {
  for (const seq of seqs) {
    const event = session.eventAt(seq)
    // В поверхности 0.3 вызовы инструмента лежат ВНУТРИ `assistant/message`
    // (блоки `type: 'tool-call'`); события `tool/call` на поверхность не
    // попадают (у них нет surfaceOp), поэтому проверять нужно по сообщению.
    if (event?.type === 'tool/call') return true
    if (event?.type !== 'assistant/message') continue
    const blocksOf = (message: unknown): readonly { type?: string }[] | undefined => {
      const content = (message as { content?: unknown } | null | undefined)?.content
      return Array.isArray(content) ? content as readonly { type?: string }[] : undefined
    }
    const direct = (event.data as { message?: unknown } | undefined)?.message
    if (blocksOf(direct)?.some(block => block?.type === 'tool-call') === true) return true
    try {
      const derived = session.deriveEventMessage(event) as unknown
      if (blocksOf(derived)?.some(block => block?.type === 'tool-call') === true) return true
    } catch { /* пропускаем узел */ }
  }
  return false
}

/**
 * Детерминированный CompactionEngine: заменяет сжатый диапазон одной
 * сводкой-заметкой. Никаких LLM-вызовов.
 */
export class CheapCompactionEngine extends CompactionEngine {
  static inject = ['llm', 'tokenMeter']

  /** Порог по давлению: доля окна (как в нашем конфиге пакетной очистки). */
  thresholdRatio = 0.15
  /** Жёсткий порог в токенах (`> 0` заменяет долю окна). */
  thresholdTokens = 0
  /** Режим срабатывания: auto — по порогу, manual — только `/compact`. */
  trigger: 'auto' | 'manual' = 'auto'
  /** Сохраняемый хвост: доля окна. */
  retainRatio = 0.05
  /** Защита от повторного входа: движок уже сжимает эту сессию. */
  private active = new WeakSet<Session>()

  override async compactIfNeeded(agent: Agent, trigger: CompactionTrigger, signal: AbortSignal): Promise<CompactionResult | null> {
    traceCompaction('compactIfNeeded: enter', { trigger, mode: this.trigger, thresholdRatio: this.thresholdRatio, thresholdTokens: this.thresholdTokens })
    // Режим «только по кнопке /compact»: автоматический порог не срабатывает.
    if (this.trigger === 'manual') { traceCompaction('compactIfNeeded: manual mode'); return null }
    // Порог 0 (ни в токенах, ни в доле окна): формально движок активен, но
    // без автоматического сжатия. Переполнение всё равно обрабатываем.
    if (trigger !== 'context-overflow' && this.thresholdTokens <= 0 && this.thresholdRatio <= 0) { traceCompaction('compactIfNeeded: thresholds off'); return null }
    if (signal.aborted) {
      traceCompaction('compactIfNeeded: signal aborted')
      this.ctx.logger.info(`cheap-compaction: ${trigger}: signal already aborted — skip`)
      return null
    }
    const meter = this.ctx.tokenMeter
    const measurement = meter.measure(agent.session)
    traceCompaction('compactIfNeeded: measured', { totalTokens: measurement.totalTokens, surfaceNodes: agent.session.surface.nodes.length })
    // ВАЛИДНОСТЬ ЖУРНАЛА (dsh 0.3.0-rc.4): авто-компакты из `agent/pre-step` и
    // `agent/request-error` попадают ВНУТРЬ открытого хода. `compaction/start`
    // пишется с `turn: null`, а валидатор ожидает `turn: null === openTurn`,
    // т.е. только строго между ходами → `SessionFormatError: compaction/start
    // does not match the open turn` и сессия читается «corrupt». Поэтому
    // внутри открытого хода compaction/start в журнал не пишем никогда.
    const openTurn = openTurnOf(agent.session)
    const agentStatus = (agent as unknown as { status?: string }).status
    if (openTurn !== null || agentStatus === 'running') {
      traceCompaction('compactIfNeeded: open turn — skip', { openTurn, agentStatus })
      this.ctx.logger.info(`cheap-compaction: ${trigger}: open turn ${openTurn ?? '?'} (status ${agentStatus ?? '?'}) — skipping auto compaction inside an open turn`)
      return null
    }
    // Авто-сжатие не делаем посреди открытого шага/хода: модель как раз
    // выполняет шаги и пишет данные, а сводка «сдвинула» бы её историю. При
    // переполнении (context-overflow) действуем — это последняя мера.
    if (trigger !== 'context-overflow' && hasOpenStep(safetyNodes(agent.session))) {
      traceCompaction('compactIfNeeded: hasOpenStep')
      this.ctx.logger.info('cheap-compaction: open step/turn detected — skipping auto compaction in the middle of work')
      return null
    }
    // Резолв окна: у живого маршрута агента (как у штатного движка), иначе
    // последний заголовок запроса / опции агента.
    const selection = agent.model?.current?.()
    const header = headerRoute(agent.session)
    const provider = selection?.provider ?? header?.provider ?? agent.options.provider ?? ''
    const model = selection?.model ?? header?.model ?? agent.options.model ?? ''
    let contextWindow: number | undefined
    try {
      const info = await this.ctx.llm.resolveModelInfo(provider, model, signal)
      contextWindow = info.context?.contextWindow
    } catch (error) {
      this.ctx.logger.info(`cheap-compaction: не удалось резолвить окно ${provider}/${model}: ${error instanceof Error ? error.message : String(error)}`)
    }
    if (contextWindow === undefined || !Number.isFinite(contextWindow) || contextWindow <= 0) {
      traceCompaction('compactIfNeeded: no contextWindow', { provider, model })
      throw new Error(`cheap-compaction: no context capacity for ${provider}/${model}`)
    }
    const threshold = trigger === 'context-overflow'
      ? 0
      : this.thresholdTokens > 0
        ? this.thresholdTokens
        : Math.floor(contextWindow * this.thresholdRatio)
    if (trigger !== 'context-overflow' && measurement.totalTokens < threshold) {
      traceCompaction('compactIfNeeded: below threshold', { totalTokens: measurement.totalTokens, threshold })
      this.ctx.logger.info(`cheap-compaction: below threshold (${measurement.totalTokens} < ${threshold}) — no compaction`)
      return null
    }
    traceCompaction('compactIfNeeded: over threshold', { totalTokens: measurement.totalTokens, threshold })
    this.ctx.logger.info(`cheap-compaction: over threshold (${measurement.totalTokens} >= ${threshold}), trying to compact`)
    const retainTokens = trigger === 'context-overflow' ? 0 : Math.floor(contextWindow * this.retainRatio)
    let range = selectCompactableRange(agent.session, measurement, retainTokens)
    traceCompaction('compactIfNeeded: range (tail)', { range: range === null ? null : [Number(range.start), Number(range.end)] })
    // Мало узлов на поверхности / хвост съел весь безопасный диапазон: в
    // авто-режиме повторяем без запаса хвоста (это последняя мера перед
    // переполнением), если порог серьёзно превышен.
    if (range === null && trigger !== 'context-overflow') {
      range = selectCompactableRange(agent.session, measurement, 0)
      if (range !== null) {
        this.ctx.logger.info('cheap-compaction: safe tail left no range — compacting up to the last balanced boundary')
      }
    }
    if (range === null) {
      traceCompaction('compactIfNeeded: no range')
      this.ctx.logger.info(`cheap-compaction: no safe range to compact (${measurement.totalTokens} tokens)`)
      return null
    }
    // Text-only session (no tool calls in the compactable history): our dry
    // template replaces the conversation with a note that says nothing about
    // what was said. In auto mode skip it — the stock compaction with the LLM
    // summarizer is the right tool for such conversations. На переполнении
    // сжимаем и текст: иначе контекст просто не поместится.
    const surface = agent.session.surface.nodes
    const startIdx = surface.indexOf(range.start)
    const endIdx = surface.indexOf(range.end)
    const inRange = startIdx >= 0 && endIdx >= startIdx ? surface.slice(startIdx, endIdx + 1) : surface
    if (trigger !== 'context-overflow' && !hasToolCallsInRange(agent.session, inRange)) {
      traceCompaction('compactIfNeeded: no tool calls in range')
      this.ctx.logger.info('cheap-compaction: no tool calls in compactable history — skipping auto compaction')
      return null
    }
    this.ctx.logger.info(`cheap-compaction: auto compaction (${trigger}) at ${measurement.totalTokens} tokens, threshold ${threshold}`)
    try {
      return await this.compactRegion(range.start, range.end, agent, signal)
    } catch (error) {
      // Не ломаем ход: ошибка компакта — лог и пропуск (повторим на следующем шаге).
      traceCompaction('compactIfNeeded: compactRegion error', { message: error instanceof Error ? error.message : String(error) })
      this.ctx.logger.warn(`cheap-compaction: auto compaction (${trigger}) failed: ${error instanceof Error ? error.message : String(error)}`)
      return null
    }
  }

  override async compactNow(agent: Agent, signal: AbortSignal, sourceCommandId?: CommandId): Promise<CompactionResult | null> {
    signal.throwIfAborted()
    try {
      return await agent.runMaintenance(async (agentSignal: AbortSignal) => {
        const operationSignal = AbortSignal.any([agentSignal, signal])
        operationSignal.throwIfAborted()
        const measurement = this.ctx.tokenMeter.measure(agent.session)
        const range = selectCompactableRange(agent.session, measurement, 0)
        if (range === null) return null
        return await this.compactRegion(range.start, range.end, agent, operationSignal, sourceCommandId)
      })
    } catch (error) {
      if (error instanceof ManualCompactionError) throw error
      throw new ManualCompactionError('busy', 'manual compaction requires an idle agent with no waking queued work', { cause: error })
    }
  }

  override async compactRegion(start: SessionSeq, end: SessionSeq, agent: Agent, signal?: AbortSignal, sourceCommandId?: CommandId): Promise<CompactionResult> {
    traceCompaction('compactRegion: enter', { start: Number(start), end: Number(end) })
    signal?.throwIfAborted()
    const session = agent.session
    if (this.active.has(session)) {
      throw new Error('cheap-compaction: compaction already active for this session')
    }
    this.active.add(session)
    try {
      const selection = validateRegion(session, start, end)
      const meter = this.ctx.tokenMeter
      const measurement = meter.measure(session)
      const blocks = summaryBlocks(session, selection.shadowedSeqs)
      const selected = measurement.nodes.slice(selection.startIdx, selection.endIdx + 1)
      const shadowedHeuristic = selected.reduce((sum, node) => sum + node.heuristicTokens, 0)
      // Сводка не больше исходного диапазона — иначе это не сжатие (fail-open).
      if (selected.length === 0 || estimatedSummaryTokens(selection.shadowedSeqs.length) >= shadowedHeuristic) {
        throw new Error(`cheap-compaction: summary would not shrink range ${start}-${end}`)
      }
      const compactionId = CompactionId(`cheap-${randomUUID()}`)
      // Владелец транзакции: `turn: null` допустим только без открытого хода
      // (между ходами / maintenance / `/compact`). Явный `compactRegion`
      // внутри хода получает owner = номер открытого хода, чтобы валидатор
      // `compaction/start.turn === openTurn` остался доволен.
      const openTurn = openTurnOf(session)
      // Валидатор журнала (v4) требует `compaction/start.turn === openTurn`
      // при открытом ходе. Если ход открыт, но его номер не прочитан
      // (openTurn === -1), запись с `turn: null` всё равно сломала бы журнал:
      // лучше отказаться от сжатия, чем писать несовпадающий owner.
      if (openTurn === -1) {
        throw new Error('cheap-compaction: refusing to write compaction/start — open turn number is unreadable')
      }
      const ownerTurn = openTurn
      if (ownerTurn === null) {
        const agentStatus = (agent as unknown as { status?: string }).status
        if (agentStatus === 'running') {
          throw new Error('cheap-compaction: refusing to write compaction/start while the turn is open')
        }
      }
      const lifecycle = { compactionId, ...(sourceCommandId === undefined ? {} : { sourceCommandId }), turn: ownerTurn }
      const startEvent = session.append('compaction/start', lifecycle)
      traceCompaction('compactRegion: appended summary', { shadowed: selection.shadowedSeqs.length, tokens: shadowedHeuristic })
      const updateEvent = session.append('compaction/summary', {
        compactionId,
        ...(sourceCommandId === undefined ? {} : { sourceCommandId }),
        summary: blocks,
        shadowedRange: { start, end },
        shadowedSeqs: [...selection.shadowedSeqs],
        shadowedTokenCount: shadowedHeuristic,
        provider: headerRoute(session)?.provider ?? agent.options.provider ?? 'cheap',
        model: headerRoute(session)?.model ?? agent.options.model ?? 'deterministic',
      })
      const checkpoint = createUserMessage({
        content: blocks,
        source: compactCheckpointSource(compactionId, sourceCommandId),
      })
      // Теневой прайс и замена — соседние append'ы (протокол 0.3): счётчики
      // контекста вычитают цену заменённого диапазона.
      const replacement = session.append('user/message', freezeMessage<UserMessage>(checkpoint), {
        surfaceOp: { op: 'replace', startSeq: start, endSeq: end },
        sourceEventSeqs: [startEvent.seq, updateEvent.seq, ...selection.shadowedSeqs],
      })
      void replacement
      const endEvent = session.append('compaction/end', {
        compactionId,
        ...(sourceCommandId === undefined ? {} : { sourceCommandId }),
        turn: ownerTurn,
      })
      return {
        compactionId,
        ...(sourceCommandId === undefined ? {} : { sourceCommandId }),
        startSeq: startEvent.seq,
        summarySeq: updateEvent.seq,
        endSeq: endEvent.seq,
        summary: blocks,
        shadowedRange: { start, end },
        shadowedSeqs: [...selection.shadowedSeqs],
        shadowedTokenCount: shadowedHeuristic,
      }
    } finally {
      this.active.delete(session)
    }
  }
}

export default CheapCompactionEngine
