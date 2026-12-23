// Чтение и запись секций сжатия/очистки в cordis.patch.yml профиля DSH.
//
// Требования к правке:
// - штатный YAML-диалект DSH (YAML 1.2 core + `!!js`-скаляры): читаем через
//   parseDocument с теми же customTags, пишем через document.toString() с
//   `!!js`-тегами (см. `yamlJsOptions`);
// - перед любой записью на диск сохраняем резервную копию
//   cordis.patch.yml.bak — это делают функции из `cordis-config-host.ts`,
//   а здесь только текст;
// - комментарии и `!!js`-выражения, не относящиеся к нашим секциям, остаются
//   нетронутыми: документ разбирается как yaml-документ и правится точечно
//   (`set`/`delete`), а не пересобирается из JS-значений;
// - опции плагинов обязаны проходить схемы DSH: `dsh-compaction-basic`
//   отвергает лишние ключи (validateKeys), а штатный прунер требует
//   `headChars + маркер + tailChars <= thresholdChars`.
//
// Файл не знает о Cordis и DSH-сервисах: это чистые функции над YAML-текстом,
// поэтому их можно проверять офлайн (`scripts/check-compaction-config.mjs`).
import { isMap, isScalar, isSeq, parseDocument } from 'yaml'
import type { Document, YAMLMap, YAMLSeq } from 'yaml'

/** Идентификаторы записей профиля. */
export const COMPACT_ROWS = {
  stock: { id: 'compaction-basic', name: '@deepseek-ai/dsh-compaction-basic' },
  ours: { id: 'sravni-cheap-compaction', name: '@sravni-ai/dsh-plugin/compaction' },
} as const

export const PRUNER_ROWS = {
  stock: { id: 'tool-result-pruner', name: '@deepseek-ai/dsh-compaction-tool-result-pruner' },
  ours: { id: 'context-pruner', name: '@sravni-ai/dsh-plugin/context-pruner' },
} as const

/** Поля записи компакта в профиле. */
export interface CompactPack {
  /** Движок: штатный (LLM-суммаризация) или наш (бесплатный, 0 токенов). */
  engine: 'stock' | 'cheap'
  /** Параметры штатного движка из `compaction-basic`. */
  stock: CompactStockConfig
  /** Порог нашего движка в токенах (0 — доля окна). */
  thresholdTokens: number
  /** Доля окна нашего движка: порог в токенах по умолчанию (0 — без сжатия). */
  thresholdRatio: number
  /** Режим срабатывания нашего движка. */
  trigger: 'auto' | 'manual'
}

/** Параметры `compaction-basic`: только ключи его схемы. */
export interface CompactStockConfig {
  thresholdRatio: number
  retainRatio: number
  headroomTokens: number
  compactionRetries: number
  auto: boolean
}

/** Поля записи прюнера в профиле. */
export interface PrunerPack {
  /** Движок: штатный (обрезка длинных выводов) или наш (повторы/ошибки/защита). */
  engine: 'stock' | 'ours'
  /** Параметры штатного прунера. */
  stock: PrunerStockConfig
  /** Наш прюнер: сколько последних раундов защищать. */
  protectedTurns: number
  /** Наш прюнер: детектор «вечной отладки». */
  noOpGuard: boolean
}

/** Параметры `dsh-compaction-tool-result-pruner`. */
export interface PrunerStockConfig {
  thresholdChars: number
  headChars: number
  tailChars: number
}

/** Правка опций из UI для секции «Компакт». */
export interface CompactPatch {
  engine?: 'stock' | 'cheap'
  stock?: Partial<CompactStockConfig>
  thresholdTokens?: number
  /** Доля окна нашего движка (0..1), 0 — без автоматического сжатия. */
  thresholdRatio?: number
  trigger?: 'auto' | 'manual'
}

/** Правка опций из UI для секции «Прюнер». */
export interface PrunerPatch {
  engine?: 'stock' | 'ours'
  stock?: Partial<PrunerStockConfig>
  protectedTurns?: number
  noOpGuard?: boolean
}

/** Что видно в YAML профиля для одной записи. */
export interface EngineState {
  present: boolean
  enabled: boolean
  config: Record<string, unknown>
}

export interface CompactState {
  enabled: boolean
  /** Выбранный движок; null — включены оба или ни одного. */
  engine: 'stock' | 'cheap' | null
  stock: CompactStockConfig
  thresholdTokens: number
  /** Доля окна нашего движка (по умолчанию 0.15). */
  thresholdRatio: number
  trigger: 'auto' | 'manual'
  /** Запись штатного движка в профиле. */
  stockRow: EngineState
  /** Запись нашего движка в профиле. */
  cheapRow: EngineState
}

export interface PrunerState {
  enabled: boolean
  engine: 'stock' | 'ours' | null
  stock: PrunerStockConfig
  protectedTurns: number
  noOpGuard: boolean
  stockRow: EngineState
  oursRow: EngineState
}

export const DEFAULT_COMPACT_STOCK: CompactStockConfig = {
  thresholdRatio: 0.8,
  retainRatio: 0.16,
  headroomTokens: 65_536,
  compactionRetries: 1,
  auto: true,
}

export const DEFAULT_COMPACT_CHEAP: { thresholdTokens: number; thresholdRatio: number; trigger: 'auto' | 'manual' } = {
  thresholdTokens: 0,
  thresholdRatio: 0.15,
  trigger: 'auto',
}

export const DEFAULT_PRUNER_STOCK: PrunerStockConfig = {
  thresholdChars: 8192,
  headChars: 4096,
  tailChars: 1024,
}

export const DEFAULT_PRUNER_OURS: { protectedTurns: number; noOpGuard: boolean } = {
  protectedTurns: 1,
  // Детектор «вечной отладки» по умолчанию выключен: его включают
  // галочкой «Отслеживать зацикленную отладку» в настройках.
  noOpGuard: false,
}

/** Маркер вырезанной середины штатного прунера. */
const PRUNE_MARKER = '\n\n[... tool result middle pruned ...]\n\n'
const PRUNE_MARKER_CODE_POINTS = Array.from(PRUNE_MARKER).length

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.min(max, Math.max(min, Math.floor(value)))
}

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0.5
  return Math.min(1, Math.max(0.01, value))
}

/**
 * Привести параметры штатного компакта к валидным значениям схемы
 * `dsh-compaction-basic`: доли в (0, 1], `retainRatio < thresholdRatio`,
 * целые headroom/retries.
 */
export function normalizeCompactStock(config: Partial<CompactStockConfig> | undefined): CompactStockConfig {
  const merged = { ...DEFAULT_COMPACT_STOCK, ...(config ?? {}) }
  const thresholdRatio = clampUnit(merged.thresholdRatio)
  // retainRatio обязан быть строго меньше thresholdRatio, иначе движок не стартует.
  const retainRatio = Math.min(clampUnit(merged.retainRatio), Math.max(0.01, thresholdRatio - 0.01))
  return {
    thresholdRatio,
    retainRatio,
    headroomTokens: clampInt(merged.headroomTokens, 0, 10_000_000),
    compactionRetries: clampInt(merged.compactionRetries, 0, 100),
    auto: merged.auto !== false,
  }
}

export function normalizePrunerStock(config: Partial<PrunerStockConfig> | undefined): PrunerStockConfig {
  const merged = { ...DEFAULT_PRUNER_STOCK, ...(config ?? {}) }
  const thresholdChars = clampInt(merged.thresholdChars, 1, 10_000_000)
  const headChars = clampInt(merged.headChars, 0, thresholdChars)
  const tailChars = clampInt(merged.tailChars, 0, thresholdChars)
  // head + маркер + tail <= threshold: иначе плагин падает при загрузке.
  let head = headChars
  let tail = tailChars
  if (head + PRUNE_MARKER_CODE_POINTS + tail > thresholdChars) {
    const room = Math.max(0, thresholdChars - PRUNE_MARKER_CODE_POINTS)
    head = Math.min(head, Math.floor(room * 0.8))
    tail = Math.min(tail, room - head)
  }
  return { thresholdChars, headChars: head, tailChars: tail }
}

/** Опции yaml в диалекте DSH (`!!js`-скаляр как объект `{ __jsExpr }`). */
const jsOptions: import('yaml').ParseOptions & import('yaml').DocumentOptions & import('yaml').SchemaOptions = {
  schema: 'core',
  customTags: [
    {
      tag: 'tag:yaml.org,2002:js',
      collection: undefined as never,
      resolve: (source: string) => ({ __jsExpr: source }),
      // Сериализация возвращает исходное выражение, а не "[object Object]".
      stringify: (item: { value: { __jsExpr: string } }) => item.value.__jsExpr,
    } as unknown as import('yaml').ScalarTag,
  ],
}

function parseDialect(text: string): Document.Parsed {
  return parseDocument(text, jsOptions)
}

function ensureSeq(document: Document.Parsed): void {
  if (isSeq(document.contents)) return
  if (document.contents === null) {
    document.contents = document.createNode([]) as never
    return
  }
  throw new Error('cordis.patch.yml: ожидался список записей (YAML sequence)')
}

/** Сериализовать документ в диалекте DSH (`!!js` остаётся текстом выражения). */
function dumpDialect(document: Document): string {
  const text = String(document)
  return text.endsWith('\n') ? text : `${text}\n`
}

function nodeToJs(node: unknown): unknown {
  if (isScalar(node)) return node.value
  if (isSeq(node)) return node.items.map(nodeToJs)
  if (isMap(node)) {
    const out: Record<string, unknown> = {}
    for (const pair of node.items) {
      const key = isScalar(pair.key) ? String(pair.key.value) : String(pair.key)
      out[key] = nodeToJs(pair.value)
    }
    return out
  }
  return undefined
}

interface FoundRow {
  parent: unknown
  node: unknown
  inGroup: boolean
}

/**
 * Найти запись по id в дереве записей профиля: корень, `insert`-списки,
 * группы (`config` при `group: true`/`cordis:group`) и `config.plugins`
 * пресетов (у пресета нет `group`, но его `plugins` — тоже список записей).
 */
function findRowPath(document: Document.Parsed, id: string): FoundRow | undefined {
  const walkList = (node: unknown, inGroup: boolean): FoundRow | undefined => {
    if (!isSeq(node)) return undefined
    for (const item of node.items) {
      if (!isMap(item)) continue
      if (item.get('id') === id) return { parent: node, node: item, inGroup }
      const config = item.get('config')
      const isGroup = item.get('group') === true || item.get('name') === 'cordis:group'
      const fromConfig = walkList(config, inGroup || isGroup)
      if (fromConfig !== undefined) return fromConfig
      if (isMap(config)) {
        // Пресет агента: список плагинов лежит в config.plugins.
        const fromPlugins = walkList(config.get('plugins'), true)
        if (fromPlugins !== undefined) return fromPlugins
      }
      const fromInsert = walkList(item.get('insert'), inGroup)
      if (fromInsert !== undefined) return fromInsert
    }
    return undefined
  }
  return walkList(document.contents, false)
}

/** YAML-узел в обычный JS-объект (`!!js` остаётся `{ __jsExpr }`). */
function rowJs(node: unknown): Record<string, unknown> {
  const value = nodeToJs(node)
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

function engineState(node: unknown): EngineState {
  if (node === undefined) return { present: false, enabled: false, config: {} }
  const js = rowJs(node)
  const config = js['config']
  const disabled = js['disabled']
  return {
    present: true,
    enabled: disabled !== true,
    config: config !== null && typeof config === 'object' && !Array.isArray(config)
      ? config as Record<string, unknown>
      : {},
  }
}

/** Прочитать состояние секции «Компакт» из текста `cordis.patch.yml`. */
export function readCompactState(text: string): CompactState {
  const document = parseDialect(text)
  const stock = engineState(findRowPath(document, COMPACT_ROWS.stock.id)?.node)
  const cheap = engineState(findRowPath(document, COMPACT_ROWS.ours.id)?.node)
  const stockConfig = normalizeCompactStock(stock.config as Partial<CompactStockConfig>)
  const thresholdTokens = typeof cheap.config['thresholdTokens'] === 'number'
    ? clampInt(cheap.config['thresholdTokens'], 0, 100_000_000)
    : DEFAULT_COMPACT_CHEAP.thresholdTokens
  // 0 — допустимое значение (без автоматического сжатия); отрицательные — 0.
  const cheapThresholdRatio = typeof cheap.config['thresholdRatio'] === 'number'
    ? Math.min(1, Math.max(0, cheap.config['thresholdRatio']))
    : DEFAULT_COMPACT_CHEAP.thresholdRatio
  const trigger = cheap.config['trigger'] === 'manual' ? 'manual' : 'auto'
  const engine: CompactState['engine'] = stock.enabled && !cheap.enabled
    ? 'stock'
    : cheap.enabled && !stock.enabled
      ? 'cheap'
      : null
  // Порог давления и «авто» общие для обоих движков (UI показывает одно поле
  // и один чекбокс). Показываем значение активного движка; если ни один не
  // включён — значение штатного (или наше, если штатной записи нет).
  const thresholdRatio = engine === 'cheap'
    ? cheapThresholdRatio
    : engine === 'stock'
      ? stockConfig.thresholdRatio
      : (stock.present ? stockConfig.thresholdRatio : cheapThresholdRatio)
  const auto = engine === 'cheap'
    ? trigger === 'auto'
    : engine === 'stock'
      ? stockConfig.auto
      : (stock.present ? stockConfig.auto : trigger === 'auto')
  return {
    enabled: stock.enabled || cheap.enabled,
    engine,
    stock: { ...stockConfig, thresholdRatio, auto },
    thresholdTokens,
    thresholdRatio,
    trigger: auto ? 'auto' : 'manual',
    stockRow: stock,
    cheapRow: cheap,
  }
}

/** Прочитать состояние секции «Прюнер» из текста `cordis.patch.yml`. */
export function readPrunerState(text: string): PrunerState {
  const document = parseDialect(text)
  const stock = engineState(findRowPath(document, PRUNER_ROWS.stock.id)?.node)
  const ours = engineState(findRowPath(document, PRUNER_ROWS.ours.id)?.node)
  const stockConfig = normalizePrunerStock(stock.config as Partial<PrunerStockConfig>)
  const protectedTurns = typeof ours.config['protectedTurns'] === 'number'
    ? clampInt(ours.config['protectedTurns'], 0, 100)
    : DEFAULT_PRUNER_OURS.protectedTurns
  const engine: PrunerState['engine'] = stock.enabled && !ours.enabled
    ? 'stock'
    : ours.enabled && !stock.enabled
      ? 'ours'
      : null
  return {
    enabled: stock.enabled || ours.enabled,
    engine,
    stock: stockConfig,
    protectedTurns,
    noOpGuard: ours.config['noOpGuard'] === true,
    stockRow: stock,
    oursRow: ours,
  }
}

/** Контейнер для новых записей секции: группа `compaction` (если есть) или корень. */
function insertionTarget(document: Document.Parsed): YAMLSeq {
  const walk = (node: unknown): YAMLSeq | undefined => {
    if (!isSeq(node)) return undefined
    for (const item of node.items) {
      if (!isMap(item)) continue
      const id = item.get('id')
      const config = item.get('config')
      if (id === 'compaction' && isSeq(config)) return config
      const inner = walk(config)
      if (inner !== undefined) return inner
      if (isMap(config)) {
        const fromPlugins = walk(config.get('plugins'))
        if (fromPlugins !== undefined) return fromPlugins
      }
      const fromInsert = walk(item.get('insert'))
      if (fromInsert !== undefined) return fromInsert
    }
    return undefined
  }
  const group = walk(document.contents)
  if (group !== undefined) return group
  ensureSeq(document)
  return document.contents as YAMLSeq
}

/** Создать map-узел записи (id, name, disabled, config). */
function makeRowNode(document: Document.Parsed, id: string, name: string, enabled: boolean, config: Record<string, unknown>): unknown {
  const node: Record<string, unknown> = { id, name }
  node['disabled'] = !enabled
  if (Object.keys(config).length > 0) node['config'] = config
  return document.createNode(node) as unknown
}

/** Запись по id; создать (если включена) или выключить, не теряя config. */
function setRowEnabled(document: Document.Parsed, id: string, name: string, enabled: boolean, config?: Record<string, unknown>): unknown {
  const found = findRowPath(document, id)
  if (found === undefined) {
    if (!enabled) return undefined
    const target = insertionTarget(document)
    const node = makeRowNode(document, id, name, true, config ?? {})
    target.items.push(node as never)
    return node
  }
  if (!isMap(found.node)) return undefined
  if (enabled) found.node.delete('disabled')
  else found.node.set('disabled', true)
  return found.node
}

/**
 * Дописать только отсутствующие ключи `config` (deep merge): существующие
 * значения пользователя (кастомные пороги и прочие поля) не перезаписываются.
 */
function fillRowConfigDefaults(document: Document.Parsed, node: unknown, patch: Record<string, unknown>): void {
  if (!isMap(node)) return
  let config = node.get('config')
  if (!isMap(config)) {
    config = document.createNode({}) as YAMLMap
    node.set('config', config as never)
  }
  mergeMapDefaults(document, config as YAMLMap, patch)
}

/** Принудительно записать перечисленные ключи `config` (явная правка тюнинга). */
function setRowConfig(document: Document.Parsed, node: unknown, patch: Record<string, unknown>): void {
  if (!isMap(node)) return
  let config = node.get('config')
  if (!isMap(config)) {
    config = document.createNode({}) as YAMLMap
    node.set('config', config as never)
  }
  const map = config as YAMLMap
  for (const [key, value] of Object.entries(patch)) {
    map.set(key, document.createNode(value) as never)
  }
}

/** Глубокое слияние дефолтов в YAML-узел: дописываем только то, чего нет. */
function mergeMapDefaults(document: Document.Parsed, map: YAMLMap, defaults: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(defaults)) {
    const existing = map.get(key)
    if (existing === undefined) {
      map.set(key, document.createNode(value) as never)
      continue
    }
    // Уже есть значение: не перезатираем. Для вложенных объектов докладываем
    // только отсутствующие вложенные ключи.
    if (isMap(existing) && value !== null && typeof value === 'object' && !Array.isArray(value)) {
      mergeMapDefaults(document, existing, value as Record<string, unknown>)
    }
  }
}

/**
 * Применить правку секции «Компакт» к тексту профиля.
 *
 * @returns новый текст YAML и признак изменения.
 */
export function applyCompactPatch(text: string, patch: CompactPatch): { text: string; changed: boolean } {
  const document = parseDialect(text)
  ensureSeq(document)
  const state = readCompactState(text)
  const hasStock = patch.stock !== undefined || patch.engine === 'stock'
  const hasCheap = patch.thresholdTokens !== undefined || patch.thresholdRatio !== undefined
    || patch.trigger !== undefined || patch.engine === 'cheap'
  // Явная правка тюнинга: валидируем итоговые значения схемами DSH (иначе
  // движок упадёт на загрузке: retainRatio >= thresholdRatio и т.п.). Пишем
  // только то, что изменилось, чтобы не трогать кастомные поля.
  const stockPatch = patch.stock === undefined ? undefined : normalizedStockWrite(state.stock, patch.stock)
  const cheapPatch = {
    ...(patch.thresholdTokens === undefined ? {} : { thresholdTokens: patch.thresholdTokens }),
    ...(patch.thresholdRatio === undefined ? {} : { thresholdRatio: patch.thresholdRatio }),
    ...(patch.trigger === undefined ? {} : { trigger: patch.trigger }),
  }
  // Порог давления (доля окна) и «авто» общие для обоих движков: правка
  // одного синхронизируется в оба места YAML, чтобы переключение способа
  // сжатия не заставляло настраивать всё заново.
  const stockRatio = patch.stock?.thresholdRatio
  const ratioValue = patch.thresholdRatio ?? stockRatio
  const autoValue = patch.trigger !== undefined
    ? patch.trigger === 'auto'
    : patch.stock?.auto

  if (patch.engine === 'stock') {
    const node = setRowEnabled(document, COMPACT_ROWS.stock.id, COMPACT_ROWS.stock.name, true)
    // Переключение/включение: дефолты докапливаются только в отсутствующие
    // ключи — кастомные пороги пользователя в YAML сохраняются.
    fillRowConfigDefaults(document, node, { ...state.stock })
    if (stockPatch !== undefined) setRowConfig(document, node, stockPatch)
    setRowEnabled(document, COMPACT_ROWS.ours.id, COMPACT_ROWS.ours.name, false)
    if (hasCheap) {
      setRowConfig(document, findRowPath(document, COMPACT_ROWS.ours.id)?.node, cheapPatch)
    }
  } else if (patch.engine === 'cheap') {
    const node = setRowEnabled(document, COMPACT_ROWS.ours.id, COMPACT_ROWS.ours.name, true)
    fillRowConfigDefaults(document, node, {
      thresholdTokens: state.thresholdTokens,
      thresholdRatio: state.thresholdRatio,
      trigger: state.trigger,
    })
    if (Object.keys(cheapPatch).length > 0) setRowConfig(document, node, cheapPatch)
    setRowEnabled(document, COMPACT_ROWS.stock.id, COMPACT_ROWS.stock.name, false)
    if (stockPatch !== undefined) {
      setRowConfig(document, findRowPath(document, COMPACT_ROWS.stock.id)?.node, stockPatch)
    }
  } else {
    // Правка параметров без переключения: обновляем переданные ключи,
    // остальные настройки движка не трогаем.
    if (hasStock && stockPatch !== undefined) {
      setRowConfig(document, findRowPath(document, COMPACT_ROWS.stock.id)?.node, stockPatch)
    }
    if (hasCheap && Object.keys(cheapPatch).length > 0) {
      setRowConfig(document, findRowPath(document, COMPACT_ROWS.ours.id)?.node, cheapPatch)
    }
  }
  // Синхронизация общих параметров в оба движка (только если запись есть).
  if (ratioValue !== undefined) {
    const stockNode = findRowPath(document, COMPACT_ROWS.stock.id)?.node
    const cheapNode = findRowPath(document, COMPACT_ROWS.ours.id)?.node
    if (ratioValue <= 0) {
      // 0%: наш движок понимает как «формально активен, без автоматического
      // сжатия». У штатного доля 0 невалидна по схеме (0, 1] — вместо доли
      // выключаем у него автоматическое сжатие, порог не трогаем.
      if (stockNode !== undefined && isMap(stockNode)) setRowConfig(document, stockNode, { auto: false })
    } else {
      const stockRatio = Math.min(0.99, Math.max(0.01, ratioValue))
      if (stockNode !== undefined && isMap(stockNode)) {
        setRowConfig(document, stockNode, normalizedStockWrite(state.stock, { thresholdRatio: stockRatio }))
      }
    }
    if (cheapNode !== undefined && isMap(cheapNode)) {
      setRowConfig(document, cheapNode, { thresholdRatio: Math.max(0, Math.min(1, ratioValue)) })
    }
  }
  if (autoValue !== undefined) {
    const stockNode = findRowPath(document, COMPACT_ROWS.stock.id)?.node
    if (stockNode !== undefined && isMap(stockNode)) setRowConfig(document, stockNode, { auto: autoValue })
    const cheapNode = findRowPath(document, COMPACT_ROWS.ours.id)?.node
    if (cheapNode !== undefined && isMap(cheapNode)) setRowConfig(document, cheapNode, { trigger: autoValue ? 'auto' : 'manual' })
  }

  const out = dumpDialect(document)
  return { text: out, changed: out !== text }
}

/**
 * Нормализовать явную правку штатного компакта: валидные по схеме значения
 * пишем только для изменённых/затронутых ключей (retainRatio может
 * поджаться вслед за thresholdRatio).
 */
function normalizedStockWrite(
  current: CompactStockConfig,
  patch: Partial<CompactStockConfig>,
): Partial<CompactStockConfig> {
  const normalized = normalizeCompactStock({ ...current, ...patch })
  const out: Partial<CompactStockConfig> = {}
  for (const key of Object.keys(patch) as (keyof CompactStockConfig)[]) {
    out[key] = normalized[key] as never
  }
  if (patch.thresholdRatio !== undefined && patch.retainRatio === undefined
    && normalized.retainRatio !== current.retainRatio) {
    out.retainRatio = normalized.retainRatio
  }
  return out
}

/**
 * Включить секцию «Компакт»: если в профиле уже есть настроенный движок,
 * включаем его; иначе — штатный с параметрами по умолчанию.
 */
export function enableCompact(text: string): { text: string; changed: boolean } {
  const state = readCompactState(text)
  if (state.enabled) return { text, changed: false }
  if (state.cheapRow.present && !state.stockRow.present) {
    return applyCompactPatch(text, { engine: 'cheap', thresholdTokens: state.thresholdTokens, thresholdRatio: state.thresholdRatio, trigger: state.trigger })
  }
  // Наш движок уже настроен (есть в профиле) — включаем его, а не штатный:
  // это то, что пользователь выбрал в прошлый раз. Штатный по умолчанию —
  // только если записей нет вовсе.
  if (state.cheapRow.present) {
    return applyCompactPatch(text, { engine: 'cheap', thresholdTokens: state.thresholdTokens, thresholdRatio: state.thresholdRatio, trigger: state.trigger })
  }
  return applyCompactPatch(text, { engine: 'stock', stock: state.stock })
}

/** Выключить оба движка секции «Компакт». */
export function disableCompact(text: string): { text: string; changed: boolean } {
  const document = parseDialect(text)
  ensureSeq(document)
  for (const row of [COMPACT_ROWS.stock, COMPACT_ROWS.ours]) {
    const found = findRowPath(document, row.id)
    if (found !== undefined && isMap(found.node)) found.node.set('disabled', true)
  }
  const out = dumpDialect(document)
  return { text: out, changed: out !== text }
}

/** Применить правку секции «Прюнер» к тексту профиля. */
export function applyPrunerPatch(text: string, patch: PrunerPatch): { text: string; changed: boolean } {
  const document = parseDialect(text)
  ensureSeq(document)
  const state = readPrunerState(text)
  const stockPatch = patch.stock === undefined ? undefined : normalizedPrunerWrite(state.stock, patch.stock)

  if (patch.engine === 'stock') {
    const node = setRowEnabled(document, PRUNER_ROWS.stock.id, PRUNER_ROWS.stock.name, true)
    // Deep merge: только отсутствующие ключи, кастомные пороги сохраняются.
    fillRowConfigDefaults(document, node, { ...state.stock })
    if (stockPatch !== undefined) setRowConfig(document, node, stockPatch)
    setRowEnabled(document, PRUNER_ROWS.ours.id, PRUNER_ROWS.ours.name, false)
    if (patch.protectedTurns !== undefined || patch.noOpGuard !== undefined) {
      setRowConfig(document, findRowPath(document, PRUNER_ROWS.ours.id)?.node, {
        ...(patch.protectedTurns === undefined ? {} : { protectedTurns: patch.protectedTurns }),
        ...(patch.noOpGuard === undefined ? {} : { noOpGuard: patch.noOpGuard }),
      })
    }
  } else if (patch.engine === 'ours') {
    const node = setRowEnabled(document, PRUNER_ROWS.ours.id, PRUNER_ROWS.ours.name, true)
    fillRowConfigDefaults(document, node, {
      protectedTurns: state.protectedTurns,
      noOpGuard: state.noOpGuard,
    })
    setRowConfig(document, node, {
      ...(patch.protectedTurns === undefined ? {} : { protectedTurns: patch.protectedTurns }),
      ...(patch.noOpGuard === undefined ? {} : { noOpGuard: patch.noOpGuard }),
    })
    setRowEnabled(document, PRUNER_ROWS.stock.id, PRUNER_ROWS.stock.name, false)
    if (stockPatch !== undefined) {
      setRowConfig(document, findRowPath(document, PRUNER_ROWS.stock.id)?.node, stockPatch)
    }
  } else {
    if (stockPatch !== undefined) {
      setRowConfig(document, findRowPath(document, PRUNER_ROWS.stock.id)?.node, stockPatch)
    }
    if (patch.protectedTurns !== undefined || patch.noOpGuard !== undefined) {
      setRowConfig(document, findRowPath(document, PRUNER_ROWS.ours.id)?.node, {
        ...(patch.protectedTurns === undefined ? {} : { protectedTurns: patch.protectedTurns }),
        ...(patch.noOpGuard === undefined ? {} : { noOpGuard: patch.noOpGuard }),
      })
    }
  }

  const out = dumpDialect(document)
  return { text: out, changed: out !== text }
}

/**
 * Нормализовать явную правку штатного прюнера: `headChars + маркер +
 * tailChars <= thresholdChars` — иначе плагин падает при загрузке. Пишем
 * только изменённые/поджатые ключи.
 */
function normalizedPrunerWrite(
  current: PrunerStockConfig,
  patch: Partial<PrunerStockConfig>,
): Partial<PrunerStockConfig> {
  const normalized = normalizePrunerStock({ ...current, ...patch })
  const out: Partial<PrunerStockConfig> = {}
  for (const key of Object.keys(patch) as (keyof PrunerStockConfig)[]) {
    out[key] = normalized[key] as never
  }
  for (const key of ['thresholdChars', 'headChars', 'tailChars'] as const) {
    if (patch[key] === undefined && normalized[key] !== current[key]) out[key] = normalized[key]
  }
  return out
}

/** Включить секцию «Прюнер»: уже настроенный движок или штатный с его схемой. */
export function enablePruner(text: string): { text: string; changed: boolean } {
  const state = readPrunerState(text)
  if (state.enabled) return { text, changed: false }
  // Наш прюнер уже настроен (запись есть) — включаем его: это прошлый выбор.
  if (state.oursRow.present) {
    return applyPrunerPatch(text, { engine: 'ours', protectedTurns: state.protectedTurns, noOpGuard: state.noOpGuard })
  }
  return applyPrunerPatch(text, { engine: 'stock', stock: state.stock })
}

/** Выключить оба движка секции «Прюнер». */
export function disablePruner(text: string): { text: string; changed: boolean } {
  const document = parseDialect(text)
  ensureSeq(document)
  for (const row of [PRUNER_ROWS.stock, PRUNER_ROWS.ours]) {
    const found = findRowPath(document, row.id)
    if (found !== undefined && isMap(found.node)) found.node.set('disabled', true)
  }
  const out = dumpDialect(document)
  return { text: out, changed: out !== text }
}
