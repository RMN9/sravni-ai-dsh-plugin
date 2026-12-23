// Чистый детерминированный алгоритм очистки контекста (без DSH и I/O).
//
// Работает на поверхностном срезе сессии 0.3: «узлы» — события поверхности
// (`tool/call`, `assistant/message`, `tool/result`, `user/message`, …).
// Модуль возвращает данные замен (какой узел заменить каким телом, какие
// события заменить теневой ценой), а запись в журнал через
// `session.append(… surfaceOp:{op:'replace'})` делает `src/context-pruner.ts`.
//
// Что делается:
// 1. Дедупликация повторных вызовов инструмента с теми же аргументами: из
//    одинаковых `tool/call` остаётся самый свежий, старые `tool/result`
//    заменяются коротким плейсхолдером (результат, а не вызов: пара
//    tool-call/tool-result и порядок сообщений не рвутся).
// 2. Очистка старых ошибок: у прошедших `tool/result` с `isError: true`
//    текст сворачивается в короткую заметку; последняя ошибка и последние N
//    раундов не трогаются.
// 3. Защита последних N раундов (`protectedTurns`).
// 4. Детектор «вечной отладки» (`noOpDirective`): если несколько раундов
//    подряд нет правок и все проверки прошли без ошибок — короткая директива
//    завершить работу.
// 5. Дедупликация по содержимому результата: если разные команды (`npm test`
//    и `npx vitest`) вернули тот же нормализованный текст, остаётся только
//    самый свежий экземпляр, а более ранние заменяются плейсхолдером.
// 6. Схлопывание повторов внутри одного вывода: подряд идущие одинаковые
//    многострочные блоки (например, тот же стек-трейс у 20 тестов)
//    сворачиваются в один экземпляр с пометкой `[... повторено ещё N раз ...]`.
//
// `protectedTools` (ask_user_question, todo_write, plan-mode и т.п.) не
// дедуплицируются и не очищаются.

/** Один узел поверхности в порядке модели. */
export interface PruneNode {
  seq: number
  type: string
  time?: number
  turn?: number
  step?: number
  /** Для `tool/call`: имя инструмента и сырые аргументы JSON. */
  name?: string
  arguments?: string
  callId?: string
  /** Для `tool/result`: идентификатор вызова, признак ошибки, блоки контента. */
  message?: ToolMessageLike
}

export interface ContentBlockLike {
  type?: string
  text?: string
}

export interface ToolMessageLike {
  content?: readonly ContentBlockLike[]
  toolCallId?: string
  isError?: boolean
}

/** Блок сообщения после замены: текст либо неизменённый не-текстовый блок. */
export type ReplacementBlock = { type: 'text'; text: string }

const DEDUP_PLACEHOLDER = '[identical call already returned a newer result; old output removed to save context]'
const SUPERSEDED_PLACEHOLDER = '[old tool output removed to save context; superseded by a later identical call]'
const CONTENT_DEDUP_PLACEHOLDER = '[identical output already appears later in the conversation; this earlier copy was removed to save context]'
const ERROR_PLACEHOLDER = '[tool error output removed to save context]'
const TRIM_PLACEHOLDER = '[... вывод сокращён: показаны начало и конец; полный вывод не сохраняется ...]'
export interface PruneOptions {
  /** Сколько последних ходов (раундов) не трогать: значение `turn` узлов. */
  protectedTurns: number
  /** Инструменты, которые нельзя дедуплицировать и очищать. */
  protectedTools: readonly string[]
  /** Сколько последних ошибок оставлять как есть. */
  keepLastErrors: number
  /** Минимальный размер текста (в code points), чтобы вообще заменять. */
  minChars: number
  /** Порог детектора «вечной отладки»: столько раундов подряд без правок. */
  noOpRounds: number
  /** Инструменты, которые считаются «проверкой/тестом». */
  checkTools: readonly string[]
  /** Инструменты, которые считаются «правкой». */
  editTools: readonly string[]
  /** Инструменты чтения файлов: раунд с чтением ранее не открытого файла — не «холостой». */
  readTools: readonly string[]
  /** Включена ли дедупликация по содержимому результата (разные команды, тот же текст). */
  contentDedup: boolean
  /** Минимальный размер нормализованного текста (code points) для дедупликации по содержимому. */
  contentDedupMinChars: number
  /** Включено ли схлопывание подряд идущих одинаковых многострочных блоков внутри вывода. */
  collapseRepeats: boolean
  /** Текст пометки о повторах: `{n}` — сколько раз блок повторён ещё (без первого). */
  repeatMarker: string
  /** Включена ли заготовка обрезки одного большого вывода (голова + хвост). */
  trimBigOutputs: boolean
  /** Порог размера одного вывода (code points), выше которого старым раундам режем хвост. */
  trimMinChars: number
  /** Сколько символов головы оставить при обрезке большого вывода. */
  trimHeadChars: number
  /** Сколько символов хвоста оставить при обрезке большого вывода. */
  trimTailChars: number
  /** Текст-маркер середины обрезанного вывода. */
  trimMarker: string
}

export const DEFAULT_PRUNE_OPTIONS: PruneOptions = {
  protectedTurns: 1,
  protectedTools: ['ask_user_question', 'todo_write', 'plan_enter', 'plan_exit', 'exit_plan_mode', 'skill', 'compress', 'batch', 'subagent', 'present'],
  keepLastErrors: 1,
  minChars: 120,
  noOpRounds: 3,
  checkTools: [
    'pwsh', 'bash', 'shell', 'terminal_send', 'terminal_read', 'grep', 'glob', 'read', 'lsp',
    'web_search', 'web_fetch', 'im_read', 'job_output', 'job_list', 'session_search',
    'session_event_search', 'session_event_read', 'session_trace', 'session_event_trace',
  ],
  editTools: ['edit', 'write', 'apply_patch', 'str_replace_editor'],
  readTools: ['read', 'grep', 'glob'],
  contentDedup: true,
  contentDedupMinChars: 200,
  collapseRepeats: true,
  repeatMarker: '[... повторено ещё {n} раз ...]',
  // Заготовка: по умолчанию выключена. Включается позже в UI/конфиге,
  // чтобы не менять поведение прюнера до отдельного релиза.
  trimBigOutputs: false,
  trimMinChars: 24_000,
  trimHeadChars: 8_000,
  trimTailChars: 8_000,
  trimMarker: TRIM_PLACEHOLDER,
}
/** Директива «вечной отладки»: короткая строка в системном сообщении. */
export const NO_OP_DIRECTIVE = '[sravni-ai pruner] Служебное сообщение модуля pruner, не от пользователя '
  + '(отдельного запроса нет). Последние раунды не меняли файлы, проверки прошли успешно. '
  + 'Заверши задачу: зафиксируй результат, дополнительные проверки не нужны.'

/** Стабильная сериализация JSON: ключи объектов отсортированы, undefined и пустые объекты опущены. */
function canonicalJson(value: unknown): string {
  if (value === null) return 'null'
  if (typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) {
    const items = value.filter(item => item !== undefined).map(item => canonicalJson(item))
    return `[${items.join(',')}]`
  }
  const record = value as Record<string, unknown>
  const keys = Object.keys(record).sort()
  const parts: string[] = []
  for (const key of keys) {
    const item = record[key]
    if (item === undefined) continue
    if (item !== null && typeof item === 'object' && !Array.isArray(item) && Object.keys(item).length === 0) continue
    parts.push(`${JSON.stringify(key)}:${canonicalJson(item)}`)
  }
  return `{${parts.join(',')}}`
}

/** Сигнатура вызова: имя инструмента + нормализованные аргументы. */
export function callSignature(name: string | undefined, rawArguments: string | undefined): string | null {
  if (typeof name !== 'string' || name === '') return null
  let parsed: unknown
  try {
    parsed = typeof rawArguments === 'string' && rawArguments.trim() !== '' ? JSON.parse(rawArguments) : {}
  } catch {
    parsed = typeof rawArguments === 'string' ? { raw: rawArguments } : {}
  }
  return `${name}\u0000${canonicalJson(parsed)}`
}

/** Текст блоков сообщения, склеенный в порядке контента. */
export function textOf(message: ToolMessageLike | undefined): string {
  const content = message?.content
  if (!Array.isArray(content)) return ''
  let out = ''
  for (const block of content) {
    if (block?.type === 'text' && typeof block.text === 'string') out += block.text
  }
  return out
}

/** Число Unicode code points (как считает штатный прунер). */
export function codePointLength(text: string): number {
  let count = 0
  for (const _ of text) count += 1
  return count
}

export interface PruneReplacement {
  /** Узел поверхности, который заменяется. */
  seq: number
  /** Идентификатор tool-вызова (для `tool/result` сохраняется). */
  callId?: string
  /** Новые блоки контента. */
  content: readonly ReplacementBlock[]
  kind: 'dedup' | 'content-dedup' | 'collapse' | 'error' | 'trim'
  /** Сколько code points до/после. */
  charsBefore: number
  charsAfter: number
}

export interface NoOpDirective {
  /** Решение: директива нужна. */
  pleaseStop: boolean
  /** Раунды (номера `turn`), попавшие в анализ. */
  rounds: number[]
  /** Последний раунд, в котором были правки (undefined — правок не было). */
  lastEditRound: number | undefined
  /** Раунды, в которых были ошибки проверок. */
  errorRounds: number[]
}

export interface PrunePlan {
  replacements: PruneReplacement[]
  directive: NoOpDirective
  /** Уникальные раунды среди узлов. */
  rounds: number[]
}

/** Есть ли в сообщении не-текстовые блоки: такие результаты не заменяем. */
function hasRichBlocks(message: ToolMessageLike | undefined): boolean {
  const content = message?.content
  if (!Array.isArray(content)) return false
  return content.some(block => block?.type !== 'text')
}

function roundOf(node: PruneNode): number | undefined {
  return typeof node.turn === 'number' ? node.turn : undefined
}

/**
 * Нормализация текста результата для сравнения «тот же вывод от другой
 * команды»: CRLF → LF, обрезка краевых пробелов, схлопывание длинных
 * пробельных серий. Номера в `npm test`/`npx vitest` и пути с другим
 * разделителем слэшей тоже приводятся к общему виду — именно из-за них один и
 * тот же стек-трейс выглядит «другим текстом» при разных командах.
 */
export function normalizeResultText(text: string): string {
  return text
    .replace(/\r\n?/gu, '\n')
    .replace(/[ \t]+/gu, ' ')
    .split('\n')
    .map(line => line.trim())
    .join('\n')
    .replace(/\n{2,}/gu, '\n')
    .trim()
    .replace(/\\/gu, '/')
}

/** Сигнатура содержимого результата: нормализованный текст либо `null`, если он слишком короткий. */
export function resultSignature(text: string, minChars: number): string | null {
  const normalized = normalizeResultText(text)
  return codePointLength(normalized) < minChars ? null : normalized
}

/**
 * Схлопнуть подряд идущие одинаковые многострочные блоки одного вывода.
 *
 * Повтор — это один и тот же многострочный фрагмент (≥ 2 строк), идущий подряд
 * с тем же блоком (например, одинаковый стек-трейс у 20 падений теста).
 * Первый экземпляр остаётся, остальные заменяются пометкой
 * `[... повторено ещё N раз ...]`. Блоком считаем всё, что идёт между
 * пустыми строками: именно так тестовые раннеры разделяют кейсы.
 *
 * @param text - исходный текст вывода.
 * @param marker - шаблон пометки (`{n}` — сколько повторов).
 * @returns новый текст или `null`, если повторяющихся блоков нет.
 */
export function collapseRepeatedBlocks(text: string, marker: string): string | null {
  if (text.trim() === '') return null
  const separator = /\n\s*\n/u
  const parts = text.split(separator)
  if (parts.length < 4) return null
  const changed: string[] = []
  let collapsed = false
  let index = 0
  while (index < parts.length) {
    const block = parts[index]!
    // Одиночные строки не блоки: это может быть просто пустая строка/разделитель.
    const blockLines = block.split('\n')
    if (blockLines.length < 2) {
      changed.push(block)
      index += 1
      continue
    }
    let repeats = 0
    while (index + 1 + repeats < parts.length && parts[index + 1 + repeats] === block) repeats += 1
    if (repeats === 0) {
      changed.push(block)
      index += 1
      continue
    }
    changed.push(block)
    changed.push(marker.replace(/\{n\}/gu, String(repeats)))
    collapsed = true
    index += 1 + repeats
  }
  return collapsed ? changed.join('\n\n') : null
}

/**
 * Обрезать один слишком длинный вывод: оставить голову и хвост с маркером
 * посередине. Ничего не дописываем на диск (заготовка): это чистая функция,
 * чтобы позже подключить сохранение полного текста в файл.
 */
export function trimBigOutput(text: string, opts: Pick<PruneOptions, 'trimMinChars' | 'trimHeadChars' | 'trimTailChars' | 'trimMarker'>): string | null {
  const before = codePointLength(text)
  if (before <= Math.max(0, Math.floor(opts.trimMinChars))) return null
  const head = Math.max(0, Math.floor(opts.trimHeadChars))
  const tail = Math.max(0, Math.floor(opts.trimTailChars))
  if (head + tail + opts.trimMarker.length + 16 >= before) return null
  const chars = [...text]
  return `${chars.slice(0, head).join('')}\n${opts.trimMarker}\n${chars.slice(-tail).join('')}`
}

/**
 * Построить план очистки по текущему поверхностному срезу.
 *
 * @param nodes - узлы поверхности в порядке модели (старые → новые).
 * @param options - пороги и защищённые списки.
 * @returns замены и решение детектора «вечной отладки».
 */
export function planContextPruning(nodes: readonly PruneNode[], options: PruneOptions = DEFAULT_PRUNE_OPTIONS): PrunePlan {
  const opts = { ...DEFAULT_PRUNE_OPTIONS, ...options }
  const protectedTools = new Set(opts.protectedTools)
  const rounds = uniqueSorted(nodes.map(roundOf).filter((turn): turn is number => turn !== undefined))
  // `protectedTurns` — число последних раундов, которые очистка не трогает.
  // `protectedTurns: 1` защищает последний раунд, `2` — последние два и т.д.;
  // `protectedTurns: 0` — не защищать ни одного. `firstFreshRound` — первый
  // «свежий» раунд; всё, что не раньше него, заменять нельзя.
  const firstFreshRound = opts.protectedTurns <= 0
    ? undefined
    : rounds.length > opts.protectedTurns
      ? rounds[rounds.length - opts.protectedTurns]!
      : rounds[0]!
  /** Узел в защищённом (свежем) раунде: его результаты не заменяем. */
  const isFreshRound = (node: PruneNode): boolean => {
    const turn = roundOf(node)
    if (turn === undefined || firstFreshRound === undefined) return false
    return turn >= firstFreshRound
  }

  // ---- 1. Дедупликация повторных вызовов инструмента ----
  /** Для каждой сигнатуры: индексы узлов `tool/call` в порядке поверхности. */
  const bySignature = new Map<string, number[]>()
  const callByCallId = new Map<string, { nodeIndex: number; name: string; signature: string | null }>()
  nodes.forEach((node, index) => {
    if (node.type !== 'tool/call') return
    const signature = callSignature(node.name, node.arguments)
    if (signature === null) return
    if (node.callId !== undefined) callByCallId.set(node.callId, { nodeIndex: index, name: node.name ?? '', signature })
    if (protectedTools.has(node.name ?? '')) return
    if (isFreshRound(node)) return
    const list = bySignature.get(signature) ?? []
    list.push(index)
    bySignature.set(signature, list)
  })

  /** Результаты, которые уходят в плейсхолдер: индекс узла результата → вид замены. */
  const dedupTargets = new Map<number, 'dedup' | 'superseded'>()
  for (const indices of bySignature.values()) {
    if (indices.length < 2) continue
    // Самый свежий результат остаётся; все более старые заменяются.
    const newest = indices[indices.length - 1]!
    for (const oldIndex of indices) {
      if (oldIndex === newest) continue
      const call = nodes[oldIndex]!
      if (call.callId === undefined) continue
      const resultIndex = nodes.findIndex(node => node.type === 'tool/result'
        && node.callId !== undefined && node.callId === call.callId)
      if (resultIndex < 0) continue
      dedupTargets.set(resultIndex, oldIndex === indices[indices.length - 2] ? 'superseded' : 'dedup')
    }
  }

  // ---- 2. Очистка старых ошибок ----
  const errorNodes = nodes
    .map((node, index) => ({ node, index }))
    .filter(({ node }) => node.type === 'tool/result' && node.message?.isError === true)
  // Последние ошибки (по `keepLastErrors`) не трогаем. `slice(-0)` в JS
  // возвращает весь массив — поэтому при нуле охраняемых ошибок набор пуст.
  const keepErrors = Math.max(0, Math.floor(opts.keepLastErrors))
  const keptErrors = new Set(
    keepErrors === 0 ? [] : errorNodes.slice(-keepErrors).map(entry => entry.index),
  )

  // ---- 3. Дедупликация по содержимому результата ----
  // Разные команды (npm test / npx vitest) могут вернуть тот же вывод: по
  // нормализованному тексту оставляем самый свежий экземпляр, более ранние
  // заменяем плейсхолдером. Защищённые инструменты и свежие раунды не
  // участвуют (как и в других стратегиях).
  const contentTargets = new Map<number, string>()
  if (opts.contentDedup) {
    const byContent = new Map<string, number[]>()
    for (let index = 0; index < nodes.length; index += 1) {
      const node = nodes[index]!
      if (node.type !== 'tool/result') continue
      if (isFreshRound(node)) continue
      const call = node.callId !== undefined ? callByCallId.get(node.callId) : undefined
      if (call !== undefined && protectedTools.has(call.name)) continue
      if (hasRichBlocks(node.message)) continue
      const signature = resultSignature(textOf(node.message), opts.contentDedupMinChars)
      if (signature === null) continue
      const list = byContent.get(signature) ?? []
      list.push(index)
      byContent.set(signature, list)
    }
    for (const indices of byContent.values()) {
      if (indices.length < 2) continue
      // Самый свежий экземпляр остаётся, более ранние — в плейсхолдер.
      for (const oldIndex of indices.slice(0, -1)) contentTargets.set(oldIndex, 'content-dedup')
    }
  }

  // ---- Сбор замен ----
  const replacements: PruneReplacement[] = []
  for (let index = 0; index < nodes.length; index += 1) {
    const node = nodes[index]!
    if (node.type !== 'tool/result') continue
    // Пара tool-call/tool-result: защищённый инструмент или свежий раунд не трогаем.
    const call = node.callId !== undefined ? callByCallId.get(node.callId) : undefined
    if (call !== undefined && protectedTools.has(call.name)) continue
    if (isFreshRound(node)) continue
    if (hasRichBlocks(node.message)) continue
    const before = codePointLength(textOf(node.message))
    if (before < opts.minChars) continue

    const dedupKind = dedupTargets.get(index)
    if (dedupKind !== undefined) {
      const text = dedupKind === 'superseded' ? SUPERSEDED_PLACEHOLDER : DEDUP_PLACEHOLDER
      replacements.push({
        seq: node.seq,
        ...(node.callId === undefined ? {} : { callId: node.callId }),
        content: [{ type: 'text', text }],
        kind: 'dedup',
        charsBefore: before,
        charsAfter: codePointLength(text),
      })
      continue
    }

    if (contentTargets.has(index)) {
      replacements.push({
        seq: node.seq,
        ...(node.callId === undefined ? {} : { callId: node.callId }),
        content: [{ type: 'text', text: CONTENT_DEDUP_PLACEHOLDER }],
        kind: 'content-dedup',
        charsBefore: before,
        charsAfter: codePointLength(CONTENT_DEDUP_PLACEHOLDER),
      })
      continue
    }

    if (opts.collapseRepeats && node.message?.isError !== true) {
      const collapsed = collapseRepeatedBlocks(textOf(node.message), opts.repeatMarker)
      if (collapsed !== null) {
        const after = codePointLength(collapsed)
        if (after < before) {
          replacements.push({
            seq: node.seq,
            ...(node.callId === undefined ? {} : { callId: node.callId }),
            content: [{ type: 'text', text: collapsed }],
            kind: 'collapse',
            charsBefore: before,
            charsAfter: after,
          })
          continue
        }
      }
    }

    if (node.message?.isError === true && !keptErrors.has(index)) {
      replacements.push({
        seq: node.seq,
        ...(node.callId === undefined ? {} : { callId: node.callId }),
        content: [{ type: 'text', text: ERROR_PLACEHOLDER }],
        kind: 'error',
        charsBefore: before,
        charsAfter: codePointLength(ERROR_PLACEHOLDER),
      })
      continue
    }

    // Заготовка: большой одиночный вывод из старых раундов режем до головы и
    // хвоста. Выключено по умолчанию (trimBigOutputs: false); включаем после
    // проверки на реальных сессиях и добавления сохранения полного текста.
    if (opts.trimBigOutputs) {
      const trimmed = trimBigOutput(textOf(node.message), opts)
      if (trimmed !== null) {
        const after = codePointLength(trimmed)
        if (after < before) {
          replacements.push({
            seq: node.seq,
            ...(node.callId === undefined ? {} : { callId: node.callId }),
            content: [{ type: 'text', text: trimmed }],
            kind: 'trim',
            charsBefore: before,
            charsAfter: after,
          })
        }
      }
    }
  }

  // Замены с тем же seq недопустимы: оставляем первую (порядок детерминирован).
  const seen = new Set<number>()
  const unique = replacements.filter(entry => {
    if (seen.has(entry.seq)) return false
    seen.add(entry.seq)
    return true
  })

  return { replacements: unique, directive: planNoOp(nodes, opts), rounds }
}

/** Экспорт внутренних порогов для диагностики/тестов. */
export const PLACEHOLDERS = {
  dedup: DEDUP_PLACEHOLDER,
  superseded: SUPERSEDED_PLACEHOLDER,
  contentDedup: CONTENT_DEDUP_PLACEHOLDER,
  error: ERROR_PLACEHOLDER,
} as const

/**
 * Наш ли это плейсхолдер/свёрнутый вывод (заменён нашим прюнером): по тексту
 * узнаём свои замены, чтобы не приписывать себе экономию штатного прунера.
 */
export function isOurPruneText(text: string): boolean {
  if (text === '') return false
  const values = Object.values(PLACEHOLDERS)
  if (values.some(value => text === value)) return true
  if (text.includes(TRIM_PLACEHOLDER)) return true
  return text.includes('[... повторено ещё ') && text.includes(' раз ...]')
}

function uniqueSorted(values: readonly number[]): number[] {
  return [...new Set(values)].sort((a, b) => a - b)
}

/**
 * Детектор «вечной отладки»: если за последние `noOpRounds` раундов подряд
 * не было правок (`edit/write`, …), а последние проверки/тесты завершились
 * без ошибок, — короткая директива зафиксировать итог и завершить работу.
 *
 * Ошибка «проверки» — `tool/result` с `isError: true` у инструмента из
 * `checkTools` (pwsh, bash, read, grep, …). Раунд — значение `turn` узлов:
 * у `tool/call` и `tool/result` оно совпадает с `turn` события.
 */
export function planNoOp(nodes: readonly PruneNode[], options: PruneOptions = DEFAULT_PRUNE_OPTIONS): NoOpDirective {
  const opts = { ...DEFAULT_PRUNE_OPTIONS, ...options }
  const editTools = new Set(opts.editTools)
  const checkTools = new Set(opts.checkTools)
  const readTools = new Set(opts.readTools)
  const rounds = uniqueSorted(nodes.map(roundOf).filter((turn): turn is number => turn !== undefined))
  const callInfo = new Map<string, { name: string; round: number | undefined; arguments?: string }>()
  for (const node of nodes) {
    if (node.type === 'tool/call' && node.callId !== undefined) {
      callInfo.set(node.callId, { name: node.name ?? '', round: roundOf(node), arguments: node.arguments })
    }
  }
  const editRounds = new Set<number>()
  const errorRounds = new Set<number>()
  // «Холостой» — только если раунд не правил файлы и не читал НОВЫЕ (ранее не
  // открытые в этой сессии) файлы. Чтение уже открытого файла (перечитать
  // после правки, посмотреть ещё раз) — не повод продолжать цикл.
  const seenFiles = new Set<string>()
  const newFileRounds = new Set<number>()
  for (const [callId, info] of callInfo) {
    if (info.round === undefined) continue
    if (editTools.has(info.name)) editRounds.add(info.round)
    if (readTools.has(info.name)) {
      for (const path of readPathsOf(info.arguments)) {
        if (!seenFiles.has(path)) {
          seenFiles.add(path)
          newFileRounds.add(info.round)
        }
      }
    }
    const result = nodes.find(node => node.type === 'tool/result' && node.callId === callId)
    if (checkTools.has(info.name) && result?.message?.isError === true) errorRounds.add(info.round)
  }
  const lastEditRound = editRounds.size > 0 ? Math.max(...editRounds) : undefined
  const need = Math.max(1, opts.noOpRounds)
  if (rounds.length < need) {
    return { pleaseStop: false, rounds, lastEditRound, errorRounds: [...errorRounds].sort((a, b) => a - b) }
  }
  const tail = rounds.slice(-need)
  const noEdits = tail.every(round => lastEditRound === undefined || round > lastEditRound)
  const noNewReads = tail.every(round => !newFileRounds.has(round))
  const noErrors = tail.every(round => !errorRounds.has(round))
  return {
    pleaseStop: noEdits && noNewReads && noErrors,
    rounds: tail,
    lastEditRound,
    errorRounds: [...errorRounds].sort((a, b) => a - b),
  }
}

/**
 * Пути файлов из аргументов инструмента чтения: поля `path`, `file_path`,
 * `filePath`, `file`, `paths`. Другие ключи (`offset`, `limit`, `pattern`…)
 * не считаются путями. Без распознаваемого пути возвращается пустой список:
 * такой вызов не делает раунд «холостым» безопасно (без ложного срабатывания
 * детектора).
 */
export function readPathsOf(rawArguments: string | undefined): string[] {
  if (typeof rawArguments !== 'string' || rawArguments.trim() === '') return []
  let parsed: unknown
  try {
    parsed = JSON.parse(rawArguments)
  } catch {
    return []
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return []
  const record = parsed as Record<string, unknown>
  const out: string[] = []
  for (const key of ['path', 'file_path', 'filePath', 'file']) {
    const value = record[key]
    if (typeof value === 'string' && value.trim() !== '') out.push(value.trim())
  }
  const list = record['paths']
  if (Array.isArray(list)) {
    for (const value of list) {
      if (typeof value === 'string' && value.trim() !== '') out.push(value.trim())
    }
  }
  return out
}
