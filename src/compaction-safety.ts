// Чистые правила «безопасности результата» для нашего компакта (без DSH):
// что нельзя уводить в сводку, чтобы не потерять важные шаги и не сломать кэш.
//
// 1. «Свежий» хвост: кроме доли окна (retainRatio) последний ход/шаг с
//    вызовами инструментов никогда не сжимается.
// 2. Шаги с правками файлов (edit/write/apply_patch) не сжимаются — по ним
//    модель понимает, что уже изменено.
// 3. Защищённые инструменты (todo/план/вопрос пользователю) не уходят в
//    сводку — их результат модель могла ещё не использовать.
// 4. Открытый шаг (step/start без step/end): авто-сжатие в его середине не
//    делаем; при переполнении (context-overflow) — можно, это последняя мера.
// 5. В сводке-заметке перечисляем изменённые файлы (по аргументам правок),
//    чтобы модель не «забыла», что уже сделано.
//
// Все функции получают узлы поверхности (seq + событие) — удобно тестировать
// без настоящей Session.

/** Минимальный вид события поверхности для правил безопасности. */
export interface SafetyEvent {
  seq: number
  type: string
  data?: unknown
}

export interface SafetyNode {
  seq: number
  event: SafetyEvent | undefined
}

/** Инструменты-правки: их шаги не сжимаем. */
export const SAFE_EDIT_TOOLS: readonly string[] = ['edit', 'write', 'apply_patch', 'str_replace_editor']

/** Защищённые инструменты: их вызовы не уходят в сводку. */
export const SAFE_PROTECTED_TOOLS: readonly string[] = ['todo_write', 'ask_user_question', 'plan_enter', 'plan_exit', 'exit_plan_mode', 'skill', 'present']

const EDIT_TOOL_SET = new Set(SAFE_EDIT_TOOLS)
const PROTECTED_TOOL_SET = new Set(SAFE_PROTECTED_TOOLS)

function callOf(node: SafetyNode): { name: string; arguments?: string; turn?: number } | undefined {
  if (node.event?.type !== 'tool/call') return undefined
  const data = node.event.data as { name?: string; arguments?: string; turn?: number } | undefined
  return { name: data?.name ?? '', arguments: data?.arguments, turn: data?.turn }
}

function focusOf(node: SafetyNode): { turn: number; step: number } | undefined {
  const data = node.event?.data as { turn?: number; step?: number } | undefined
  if (node.event?.type === 'tool/call' || node.event?.type === 'tool/result') {
    if (typeof data?.turn === 'number' && typeof data?.step === 'number') return { turn: data.turn, step: data.step }
  }
  return undefined
}

export interface RangeSafetyOptions {
  /** Защищённые инструменты (по умолчанию SAFE_PROTECTED_TOOLS). */
  protectedTools?: readonly string[]
  /** Инструменты-правки (по умолчанию SAFE_EDIT_TOOLS). */
  editTools?: readonly string[]
  /**
   * Сколько последних шагов (turn:step) защищать от сжатия по имени
   * инструмента (редактирование/защищённые). По умолчанию 5. Старые шаги
   * могли быть давно переработаны и их можно сжимать.
   */
  recentSteps?: number
}

/**
 * Начиная с какого (включительно) индекса поверхности нельзя сжимать:
 * хвост сохраняется целиком. Учитывает:
 * - последний шаг (turn:step) с вызовами инструментов — не сжимаем его и всё после;
 * - шаги с правкой файлов или защищённым инструментом среди последних
 *   `recentSteps` шагов — не сжимаем с самого раннего из них.
 *
 * @param nodes - все узлы поверхности (в порядке модели).
 * @param retainFromIndex - индекс, с которого уже сохраняем хвост по доле окна
 *   (retainRatio); функция может только увеличить его (сжать меньше).
 * @returns индекс первого неприкосновенного узла (0..nodes.length).
 */
export function safetyTailStart(nodes: readonly SafetyNode[], retainFromIndex: number, options: RangeSafetyOptions = {}): number {
  const editTools = new Set(options.editTools ?? SAFE_EDIT_TOOLS)
  const protectedTools = new Set(options.protectedTools ?? SAFE_PROTECTED_TOOLS)
  const recentSteps = Math.max(1, options.recentSteps ?? 5)
  // Начало каждого шага (turn:step) — первый его узел в поверхности.
  const stepFirstIndex = new Map<string, number>()
  let lastToolFocus: string | undefined
  const keepFocuses = new Set<string>()
  for (let index = 0; index < nodes.length; index += 1) {
    const node = nodes[index]!
    const focus = focusOf(node)
    const key = focus === undefined ? undefined : `${focus.turn}:${focus.step}`
    if (key !== undefined && !stepFirstIndex.has(key)) stepFirstIndex.set(key, index)
    const call = callOf(node)
    if (call === undefined || key === undefined) continue
    lastToolFocus = key
    if (editTools.has(call.name) || protectedTools.has(call.name)) keepFocuses.add(key)
  }
  // Защищаем по имени инструмента только недавние шаги (последние N).
  const allSteps = [...stepFirstIndex.keys()]
  const recent = new Set(allSteps.slice(-recentSteps))
  const keepRecent = new Set([...keepFocuses].filter(key => recent.has(key)))
  if (lastToolFocus !== undefined) keepRecent.add(lastToolFocus)
  let start = Math.max(0, Math.min(retainFromIndex, nodes.length))
  for (const key of keepRecent) {
    const first = stepFirstIndex.get(key)
    if (first !== undefined) start = Math.min(start, first)
  }
  return start
}

/**
 * Есть ли в узлах незавершённый шаг/ход (step/start без step/end или
 * turn/start без turn/end). В авто-режиме сжатие в такой момент пропускаем.
 */
export function hasOpenStep(nodes: readonly SafetyNode[]): boolean {
  let openStep: string | undefined
  let openTurn = false
  for (const node of nodes) {
    const event = node.event
    if (event === undefined) continue
    const data = event.data as { turn?: number; step?: number } | undefined
    if (event.type === 'turn/start') openTurn = true
    else if (event.type === 'turn/end') openTurn = false
    else if (event.type === 'step/start' && typeof data?.turn === 'number' && typeof data?.step === 'number') {
      openStep = `${data.turn}:${data.step}`
    } else if (event.type === 'step/end' && typeof data?.turn === 'number' && typeof data?.step === 'number') {
      if (openStep === `${data.turn}:${data.step}`) openStep = undefined
    }
  }
  return openStep !== undefined || openTurn
}

/** Пути файлов из аргументов инструмента-правки. */
export function editedPathsOf(name: string, rawArguments: string | undefined): string[] {
  if (!EDIT_TOOL_SET.has(name) || typeof rawArguments !== 'string' || rawArguments.trim() === '') return []
  let parsed: unknown
  try { parsed = JSON.parse(rawArguments) } catch { return [] }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return []
  const record = parsed as Record<string, unknown>
  const out: string[] = []
  for (const key of ['path', 'file_path', 'filePath', 'file', 'filename']) {
    const value = record[key]
    if (typeof value === 'string' && value.trim() !== '') out.push(value.trim())
  }
  if (Array.isArray(record['paths'])) {
    for (const value of record['paths']) if (typeof value === 'string' && value.trim() !== '') out.push(value.trim())
  }
  // apply_patch: путь(и) внутри текста патча (`*** Update File: …`).
  const patch = record['patch'] ?? record['input'] ?? record['text']
  if (typeof patch === 'string') {
    for (const line of patch.split(/\r?\n/gu)) {
      const match = /^\*\*\* (?:Update|Add|Delete|Move to|Edit) File:\s*(.+)\s*$/u.exec(line)
      if (match?.[1] !== undefined && match[1].trim() !== '') out.push(match[1].trim())
    }
  }
  return out
}

/** Уникальные пути правок из диапазона узлов (для сводки). */
export function editedFilesInRange(nodes: readonly SafetyNode[], startIndex: number, endIndex: number): string[] {
  const seen = new Set<string>()
  for (let index = startIndex; index <= endIndex && index < nodes.length; index += 1) {
    const node = nodes[index]!
    const call = callOf(node)
    if (call === undefined) continue
    for (const path of editedPathsOf(call.name, call.arguments)) seen.add(path)
  }
  return [...seen]
}
