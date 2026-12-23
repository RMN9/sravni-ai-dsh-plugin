// Профиль маршрута агрегатора в форме, которую ест PiAiAdapter, и адаптер
// SravniAdapter с перехватом usage-чанков для счётчика расхода.
import { AsyncLocalStorage } from 'node:async_hooks'
import { LlmError, resolveRetryPolicy } from '@deepseek-ai/dsh-llm'
import type { FinishReason, GenerateOptions, LlmModelInfo, LlmResolvedModelInfo, PreparedAdapterCall, RetryPolicyConfig, StreamChunk } from '@deepseek-ai/dsh-llm'
import type { CredentialRef } from '@deepseek-ai/dsh-credentials'
import type { PiAiAdapterOptions, ResolvedPiAiProviderProfile } from '@deepseek-ai/dsh-llm-pi-ai'
import { PiAiAdapter } from '@deepseek-ai/dsh-llm-pi-ai'
import { googleGenerativeAIApi } from '@earendil-works/pi-ai/api/google-generative-ai.lazy'
import { googleProvider } from '@earendil-works/pi-ai/providers/google'
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy'
import type { Api, AuthContext, Credential, CredentialStore, Model, OpenAICompletionsCompat, Provider, ThinkingLevelMap } from '@earendil-works/pi-ai'
import { acceptsImage, formatRub, type AggId, type AggOffer, type PriceSource, type SravniModel } from './catalog.ts'
import { GOOGLE_API, GOOGLE_DEFAULT_BASE_URL, googleModelAlias } from './google.ts'

/**
 * Модели штатного провайдера google из pi-ai по чистому id.
 *
 * Прямой маршрут берёт из них то, что знает только pi-ai (поддержку
 * рассуждений, карту уровней, лимиты вложения), чтобы дескриптор совпадал со
 * встроенным google; имя, контекст и картинки остаются из google_models.json.
 */
const STOCK_GOOGLE_MODELS: ReadonlyMap<string, Model<Api>> = new Map(
  googleProvider().getModels().map(model => [model.id, model]),
)

export const FALLBACK_CONTEXT_WINDOW = 128_000
export const FALLBACK_MAX_TOKENS = 32_000

/** Человекочитаемое имя агрегатора в пикере. */
export const AGG_NAMES: Record<AggId, string> = {
  polza: 'Polza',
  routerai: 'RouterAI',
  google: 'Google AI',
}

/** Маршрут harness для агрегатора. */
export const routeOf = (agg: AggId): string => `sravni-${agg}`

/**
 * Chat Completions агрегаторов — диалект OpenRouter: `reasoning: { effort }`,
 * `max_tokens`, `provider: { order }` для выбора апстрима, без `store` и роли
 * `developer`.
 */
export function sravniCompat(): OpenAICompletionsCompat {
  return {
    supportsStore: false,
    supportsDeveloperRole: false,
    supportsReasoningEffort: true,
    supportsUsageInStreaming: true,
    maxTokensField: 'max_tokens',
    thinkingFormat: 'openrouter',
  }
}

/**
 * Сведения каталога о поддержке рассуждений конкретной моделью
 * (`reasoning_info` из catalog.json sravni-ai.ru).
 */
export interface ReasoningInfo {
  mandatory?: boolean
  can_disable?: boolean
  /** Минимально допустимый уровень: `none`, `minimal`, `low`, `medium`, `high`. */
  min_effort?: string
}

/** Разобрать `reasoning_info` каталога; null — сведений нет. */
export function reasoningInfoOf(model: SravniModel): ReasoningInfo | null {
  const raw = model.reasoning_info
  if (raw === null || typeof raw !== 'object') return null
  const info = raw as Record<string, unknown>
  return {
    mandatory: info['mandatory'] === true,
    can_disable: typeof info['can_disable'] === 'boolean' ? info['can_disable'] : undefined,
    min_effort: typeof info['min_effort'] === 'string' ? info['min_effort'] : undefined,
  }
}

/** Ступени усилия от выключенного к максимуму. */
export const EFFORT_ORDER = ['none', 'minimal', 'low', 'medium', 'high'] as const

/**
 * Привести выбранный уровень к поддерживаемому моделью.
 *
 * Меню усилия в нижней панели чата фиксированное (Default, Off, Minimal, Low,
 * Medium, High), а каталог сообщает минимум (`min_effort`) и можно ли вообще
 * выключить (`can_disable`). Модель со `min_effort: 'low'` (например,
 * `z-ai/glm-5.3-flash`) отклонит `reasoning: { effort: 'none' | 'minimal' }`
 * ошибкой 400 — выбранный уровень автоматически поднимается до минимума.
 */
export function clampEffort(level: string | undefined, info: ReasoningInfo | null): string | undefined {
  const minRaw = (info?.min_effort ?? 'none').toLowerCase()
  const minIndex = Math.max(0, EFFORT_ORDER.indexOf(minRaw === 'off' ? 'none' : minRaw as typeof EFFORT_ORDER[number]))
  const isOff = level === undefined || level === '' || level === 'off' || level === 'none'
  if (isOff) {
    // Выключение допустимо только когда апстрим разрешает (can_disable !== false
    // и минимум — `none`); иначе берём минимально допустимый уровень.
    const canDisable = info?.can_disable !== false && minIndex <= 0
    return canDisable ? undefined : EFFORT_ORDER[Math.max(minIndex, 1)] as string
  }
  if (minIndex <= 0) return level
  const index = EFFORT_ORDER.indexOf(level as typeof EFFORT_ORDER[number])
  if (index < 0) return level
  return index < minIndex ? EFFORT_ORDER[minIndex] as string : level
}

/**
 * Уровни рассуждений рассуждающей модели: `off` → `none` — явный режим
 * отключения, дальше ступени. Без `off` в карте пикер не предложил бы
 * выключение, а апстримы гибридных моделей думают по умолчанию.
 * `xhigh`/`max` не объявлены: агрегаторы их не документируют.
 */
function thinkingLevelMap(model: SravniModel): ThinkingLevelMap | undefined {
  if (!model.reasoning) return undefined
  const info = reasoningInfoOf(model)
  const off = clampEffort(undefined, info)
  return {
    off: off === undefined ? 'none' : off,
    minimal: clampEffort('minimal', info) ?? 'minimal',
    low: clampEffort('low', info) ?? 'low',
    medium: clampEffort('medium', info) ?? 'medium',
    high: clampEffort('high', info) ?? 'high',
  }
}

/**
 * Вендоры гибридных моделей, у которых апстрим проверяет не `reasoning`,
 * а объект `thinking` (`{ type: 'enabled' | 'disabled' }`).
 */
const THINKING_OBJECT_VENDORS: ReadonlySet<string> = new Set([
  'deepseek',
  'z-ai',
  'zhipu',
  'zhipuai',
  'glm',
  'qwen',
  'qwenlm',
  'alibaba',
  'tongyi',
])

/** Вендорский префикс идентификатора модели без маркера `~`. */
function vendorOf(modelId: string): string {
  const slug = modelId.replace(/^~/u, '').toLowerCase()
  const slash = slug.indexOf('/')
  return slash > 0 ? slug.slice(0, slash) : slug
}

/**
 * Каталожный (bare) id модели из id, которым оперирует Harness.
 *
 * Пикер Harness хранит «провайдер + принадлежащий провайдеру id модели»:
 * у наших маршрутов это `<provider>/<vendor>/<model>` (например
 * `sravni-polza/deepseek/deepseek-v4.1-flash-1214`). Каталог, настройки
 * пинов (`modelChoices`, `modelProviders`, `providerCaps`) и офферы
 * хранятся по bare-id (`deepseek/deepseek-v4.1-flash-1214`). Любой хук,
 * получающий `options.model`, обязан сначала привести его к каталожному
 * виду одним и тем же правилом, иначе офферы/цены/пины не находятся.
 */
export function catalogId(modelId: string): string {
  if (!modelId) return modelId
  const match = /^sravni-(?:polza|routerai|google)\//u.exec(modelId)
  return match ? modelId.slice(match[0].length) : modelId
}

/** Семейство модели: deepseek, glm, qwen, zhipu и их вендорские алиасы. */
export function usesThinkingObject(modelId: string): boolean {
  if (THINKING_OBJECT_VENDORS.has(vendorOf(modelId))) return true
  return /(?:^|[-/])(?:deepseek|glm|qwen|zhipu)/u.test(modelId.toLowerCase())
}

/**
 * Явный режим размышлений в теле запроса агрегатору.
 *
 * Агрегатор говорит на диалекте OpenRouter и понимает `reasoning: { effort }`,
 * но удаление поля означает «как настроен апстрим», а гибридные модели по
 * умолчанию думают. Поэтому выключение передаётся как
 * `reasoning: { effort: 'none', enabled: false }`, а семействам deepseek / glm /
 * qwen / zhipu — ещё и `thinking: { type: 'disabled' }`, потому что их апстрим
 * смотрит именно на этот объект.
 */
export function applyReasoning(
  payload: Record<string, unknown>,
  modelId: string,
  effort: string | undefined,
  info?: ReasoningInfo | null,
): Record<string, unknown> {
  const level = clampEffort(effort, info ?? null)
  const thinkingObject = usesThinkingObject(modelId)
  if (level === undefined) {
    payload['reasoning'] = { effort: 'none', enabled: false }
  } else {
    payload['reasoning'] = { effort: level, enabled: true }
  }
  if (thinkingObject) payload['thinking'] = { type: level === undefined ? 'disabled' : 'enabled' }
  else delete payload['thinking']
  return payload
}

/** «Anthropic: Claude Sonnet 5.5» → «Claude Sonnet 5.5». */
export function displayName(model: SravniModel): string {
  const short = model.name.replace(/^[^:]{1,40}:\s*/u, '').trim()
  return short.length > 0 ? short : model.id
}

/**
 * Дескриптор pi-ai для одной модели каталога на маршруте агрегатора.
 *
 * `rates` — цены фактически выбранного оффера/апстрима (₽ за 1М токенов),
 * совпадающие с теми, по которым `recordUsage` считает списание: тогда
 * поповер DSH и виджет расхода сходятся до копейки.
 */
export function toPiModel(
  model: SravniModel,
  offer: AggOffer,
  agg: AggId,
  baseURL: string,
  rates?: PriceSource,
  maxTokens: number = FALLBACK_MAX_TOKENS,
  allowImage: boolean = true,
): Model<Api> {
  const google = agg === 'google'
  const stock = google ? STOCK_GOOGLE_MODELS.get(googleModelAlias(model.id)) : undefined
  const levels = stock !== undefined ? stock.thinkingLevelMap : thinkingLevelMap(model)
  const contextWindow = model.context > 0 ? model.context : FALLBACK_CONTEXT_WINDOW
  const prices = rates ?? offer.prices
  // Штатный встроенный провайдер pi-ai google: чистый id Gemini
  // (`gemini-...`), его API и его стандартный baseUrl — без префикса каталога.
  const id = google ? googleModelAlias(model.id) : model.id
  return {
    // Контракт dsh-llm-pi-ai: в профиле провайдера модели лежат под
    // голым каталожным id (как в 1.0.3–1.0.6). Провайдеры sravni-polza и
    // sravni-routerai — разные экземпляры `Models`, так что одинаковые
    // id между ними не конфликтуют; пикер ищет модель по этому же id.
    id,
    name: displayName(model),
    api: google ? GOOGLE_API : 'openai-completions',
    // `Models` pi-ai ищет провайдера по `model.provider`, поэтому это всегда
    // ключ маршрута harness (`sravni-*`), а не встроенный id `google`.
    provider: routeOf(agg),
    baseUrl: google ? GOOGLE_DEFAULT_BASE_URL : baseURL,
    // `input` — единственный источник правды о приёме изображений: PiAiAdapter
    // отдаёт его в `inputModalities` (по нему UI гасит вложение картинки) и
    // отклоняет запрос с изображением (`UNSUPPORTED_CONTENT`), если `image` нет.
    input: allowImage && acceptsImage(model) ? ['text', 'image'] : ['text'],

    // pi-ai делит эти ставки на 1М токенов; единая валюта — рубли.
    cost: {
      input: prices.tok_in ?? 0,
      output: prices.tok_out ?? 0,
      cacheRead: prices.tok_cache ?? prices.tok_in ?? 0,
      cacheWrite: prices.tok_in ?? 0,
    },
    reasoning: stock !== undefined ? stock.reasoning : levels !== undefined,
    ...levels === undefined ? {} : { thinkingLevelMap: levels },
    contextWindow,
    // Каталог sravni-ai.ru не отдаёт максимум выхода модели, поэтому верхняя
    // граница одна на все модели и настраивается плагином: слишком большой
    // `max_tokens` апстрим может отвергнуть 400-й. Больше окна контекста она
    // не бывает.
    maxTokens: Math.min(maxTokens, contextWindow),
    // Google идёт через нативный Gemini API: его pi-ai адаптер переносит
    // thoughtSignature части functionCall в toolCall и возвращает её обратно.
    ...google ? {} : { compat: sravniCompat() },
    sravniAlias: offer.model_alias || model.id,
    // Лимиты вложения — как у штатной модели google из pi-ai.
    ...stock?.inputLimits === undefined ? {} : { inputLimits: stock.inputLimits },
  } as Model<Api>
}

/** Строка для пикера: минимальная цена за миллион токенов и окно контекста. */
export function describe(model: SravniModel, prices: PriceSource | undefined): string {
  const parts: string[] = []
  if (prices !== undefined && prices.tok_in !== null && prices.tok_out !== null) {
    parts.push(`${formatRub(prices.tok_in)} ₽ / ${formatRub(prices.tok_out)} ₽ за 1М`)
  }
  else if (prices !== undefined) {
    // Рублёвого тарифа нет (прямой маршрут Google AI): суммы в каталоге не
    // публикуются, оплата идёт по ключу Google, а не через агрегатор.
    parts.push('тариф не в рублях · Google AI Studio')
  }
  if (model.context > 0) parts.push(`${Math.round(model.context / 1000)}K контекст`)
  return parts.join(' · ')
}

/** Состояние одного вызова: усилие рассуждений и модель, пришедшие от harness. */
export interface CallState {
  effort: string | undefined
  modelId: string
  sessionId: string | undefined
  /** Исходные options — чтобы пометить, что этот запрос уходил с пином. */
  options?: GenerateOptions
}

const callState = new AsyncLocalStorage<CallState>()

export function currentCallState(): CallState | undefined {
  return callState.getStore()
}

/**
 * Токены рассуждений из сырого события провайдера.
 *
 * Для OpenAI-совместимых маршрутов `onProviderStreamEvent` получает сырые
 * SSE-чанки (`usage.completion_tokens_details.reasoning_tokens` и диалекты),
 * а не только события `done`/`error` pi-ai. `dsh-llm-pi-ai` при маппинге в
 * usage-чанк харнесса поле теряет, поэтому забираем его сами.
 * Возвращает только положительное число: 0 — «провайдер не сообщил».
 */
export function providerReasoningOf(event: unknown): number | undefined {
  if (event === null || typeof event !== 'object') return undefined
  const record = event as Record<string, unknown>
  const usages: unknown[] = []
  for (const source of [record, record['message'], record['error'], record['response']]) {
    if (source !== null && typeof source === 'object') {
      const usage = (source as Record<string, unknown>)['usage']
      if (usage !== null && typeof usage === 'object') usages.push(usage)
    }
  }
  const positive = (value: unknown): number | undefined =>
    typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
  for (const raw of usages) {
    const usage = raw as Record<string, unknown>
    const direct = positive(usage['reasoning'])
      ?? positive(usage['reasoning_tokens'])
      ?? positive(usage['reasoningTokens'])
      ?? positive(usage['reasoning_count'])
      ?? positive(usage['thinking'])
      ?? positive(usage['thoughtsTokenCount'])
    if (direct !== undefined) return direct
    for (const detailsKey of ['completion_tokens_details', 'output_tokens_details', 'completionTokensDetails', 'outputTokensDetails', 'details']) {
      const details = usage[detailsKey]
      if (details === null || typeof details !== 'object') continue
      const nested = details as Record<string, unknown>
      const fromDetails = positive(nested['reasoning_tokens'])
        ?? positive(nested['reasoningTokens'])
        ?? positive(nested['reasoning'])
        ?? positive(nested['thinking_tokens'])
      if (fromDetails !== undefined) return fromDetails
    }
  }
  return undefined
}

/** Учётки pi-ai этому маршруту не нужны: ключ приходит опцией запроса. */
class NoCredentials implements CredentialStore {
  read(): Promise<Credential | undefined> { return Promise.resolve(undefined) }
  list(): Promise<readonly []> { return Promise.resolve([]) }
  modify(_id: string, fn: (current: Credential | undefined) => Promise<Credential | undefined>): Promise<Credential | undefined> { return fn(undefined) }
  delete(): Promise<void> { return Promise.resolve() }
}

const NO_AMBIENT_AUTH: AuthContext = {
  env: () => Promise.resolve(undefined),
  fileExists: () => Promise.resolve(false),
}

export const SRAVNI_AUTH: PiAiAdapterOptions['auth'] = { credentials: new NoCredentials(), authContext: NO_AMBIENT_AUTH }

export interface SravniProfileInput {
  agg: AggId
  baseURL: string
  models: readonly Model<Api>[]
  keyRef: CredentialRef
  displayName: string
  retryPath?: string
  /**
   * Политика повторов своего маршрута: Google Free Tier повторяет 429 сам
   * (интервал + паузы `onRetry`), поэтому штатные повторы harness выключены.
   */
  retryPolicy?: RetryPolicyConfig
  /**
   * Пayload-хук плагина: подмена модели на alias агрегатора, выбор провайдера,
   * уровень рассуждений. Читает состояние вызова из AsyncLocalStorage.
   */
  onPayload: (state: CallState, payload: Record<string, unknown>, model: SravniModel) => Record<string, unknown>
  /** Тело запроса готово прямо перед отправкой: пины фиксируются здесь. */
  onRequest?: (state: CallState, payload: Record<string, unknown>) => void
  /** Потоковое событие шлюза как есть: `provider` в чанке (диалект OpenRouter). */
  observeChunk?: (state: CallState, event: unknown) => void
  /** Заголовки ответа шлюза: `x-generation-id` — ключ к деталям генерации. */
  observeResponse?: (state: CallState, headers: Record<string, string>) => void
  /**
   * Прямой маршрут Google: подготовка вызова (выждать интервал лимита
   * бесплатного уровня). Вызывается адаптером перед каждым HTTP-запросом.
   */
  beforeCall?: (options: GenerateOptions) => Promise<void> | void
  /**
   * Прямой маршрут Google: запрос отвергнут по лимиту (429). Хук возвращает
   * задержку повтора, мс; `undefined` — не повторять (лимит не старается).
   */
  onRetry?: (options: GenerateOptions, attempt: number, limit: { status: number; message: string; retryAfter: string | null }) => number
  /** Прямой маршрут Google: отказ по лимиту записан в журнал. */
  onRateLimitLogged?: (options: GenerateOptions, attempt: number, delayMs: number) => void
  catalogEntry: (id: string) => SravniModel | undefined
  /** Есть ли модель с таким bare-id в каталоге (для старых agent-default-model). */
  hasCatalogModel?: (id: string) => boolean
}

/** Лимит повторов, которые адаптер делает после 429 активного маршрута. */
export const RETRY_LIMIT = 2

/**
 * Канонический id модели в replay-состоянии finish-чанка прямого маршрута
 * Google. Внутри pi-ai модель идёт с чистым id (`gemini-...`), а harness в
 * истории сверяет `response.model` со `source.model` — каталожным id
 * (`google/...`), поэтому возвращаем его в историю.
 */
export function canonicalGoogleReplayChunk(value: StreamChunk): StreamChunk {
  if (value.type !== 'finish' || value.replayState === undefined) return value
  const response = value.replayState.response as { model?: unknown; responseModel?: unknown } | null | undefined
  if (response === null || response === undefined || typeof response.model !== 'string') return value
  const catalog = `google/${googleModelAlias(response.model)}`
  if (catalog === response.model) return value
  // `model` — каталожный id, на который harness сверяет историю; `responseModel`
  // — чистый id pi-ai, с которым ответ реально получен (в 0.3 это штатное
  // поле replay-ответа).
  return {
    ...value,
    replayState: { ...value.replayState, response: { ...response, model: catalog, responseModel: response.model } },
  }
}

/**
 * Страховка подписи вызовов Google: в истории `contents.parts` каждый
 * `functionCall` должен нести непустую `thoughtSignature`, иначе Gemini API
 * отвечает 400 `Function call is missing a thought_signature`. При дефолтном
 * Effort модель может не вернуть подпись на первом шаге, поэтому отсутствующую
 * (или пустую) подпись заменяем официальным маркером Google AI Studio
 * `skip_thought_signature_validator`.
 */
export function ensureGoogleThoughtSignatures(payload: unknown): void {
  const contents = (payload as { contents?: unknown } | null | undefined)?.contents
  if (!Array.isArray(contents)) return
  for (const content of contents) {
    const parts = (content as { parts?: unknown } | null | undefined)?.parts
    if (!Array.isArray(parts)) continue
    for (const part of parts) {
      if (part === null || typeof part !== 'object') continue
      const candidate = part as { functionCall?: unknown; thoughtSignature?: unknown; thought_signature?: unknown }
      if (candidate.functionCall === undefined || candidate.functionCall === null) continue
      if (typeof candidate.thought_signature === 'string' && candidate.thought_signature !== '') continue
      if (typeof candidate.thoughtSignature === 'string' && candidate.thoughtSignature !== '') continue
      candidate.thoughtSignature = 'skip_thought_signature_validator'
    }
  }
}

export function buildSravniProfile(input: SravniProfileInput): PiAiProfile {
  // Google идёт штатным встроенным API pi-ai (`google-generative-ai`),
  // агрегаторы — OpenAI-совместимым.
  const api = input.agg === 'google'
    ? googleGenerativeAIApi() as unknown as ReturnType<typeof openAICompletionsApi>
    : openAICompletionsApi()
  const models = [...input.models]
  const hasCatalogModel = input.hasCatalogModel ?? (id => input.catalogEntry(id) !== undefined)
  function withPayload<T extends { onPayload?: (payload: unknown, model: Model<Api>) => unknown }>(options?: T): T | undefined {
    const typed = options as { headers?: Record<string, string>; onResponse?: (response: unknown) => unknown } | undefined
    // Наблюдение за потоковыми событиями — единственный канал, через который
    // шлюз отдаёт поля, не попавшие в `AssistantMessage` (Polza пишет туда
    // `provider`); в протокол добавка не входит, она остаётся в SDK.
    const chainedStreamEvent = (options as { onProviderStreamEvent?: (event: unknown, model: Model<Api>) => unknown } | undefined)?.onProviderStreamEvent
    const patched = {
      ...options,
      onProviderStreamEvent: async (event: unknown, model: Model<Api>) => {
        await chainedStreamEvent?.(event, model)
        // Состояние вызова берём ВНУТРИ хука: `provider.stream()` вызывается
        // адаптером вне ALS-контекста, а сами события приходят уже во время
        // итерации (внутри `callState.run`). Захват снаружи давал `undefined`,
        // и `provider` из чанка (RouterAI/Polza) терялся.
        const call = currentCallState()
        if (call !== undefined) input.observeChunk?.(call, event)
      },
      // `x-generation-id` шлюз пишет в заголовки ответа, а pi-ai зовёт `onResponse`
      // только когда у ответа есть заголовки. Явный пустой объект заголовков
      // включает эту ветку у SDK (в Node без него ответ приходит без них), при этом
      // в протокол не добавляет ничего: ключей нет.
      headers: { ...typed?.headers },
      onResponse: async (response: unknown) => {
        await typed?.onResponse?.(response)
        const call = currentCallState()
        if (call === undefined) return
        const record = response as { headers?: unknown } | undefined
        input.observeResponse?.(
          call,
          (record?.headers !== null && typeof record?.headers === 'object' ? record.headers : {}) as Record<string, string>,
        )
      },
      onPayload: async (payload: unknown, model: Model<Api>) => {
        const original = (await options?.onPayload?.(payload, model)) ?? payload
        const entry = input.catalogEntry(model.id)
        const call = currentCallState()
        if (entry === undefined || call === undefined) return original
        const configured = input.onPayload(call, { ...original as Record<string, unknown> }, entry)
        // Хук чистый, поэтому тело запоминаем до отправки: streamSimple() pi-ai
        // переиспользует options на каждый шаг, по ссылке стоп-краны сверяют пины.
        if (input.onRequest !== undefined) input.onRequest(call, configured)
        return configured
      },
    }
    return patched as unknown as T
  }
  const piProvider: Provider<Api> = {
    // pi-ai `Models` индексирует провайдеров по id — он обязан совпадать с
    // ключом маршрута `routeOf(agg)`, по которому PiAiAdapter ищет профиль.
    id: routeOf(input.agg),
    name: input.displayName,
    baseUrl: input.agg === 'google' ? GOOGLE_DEFAULT_BASE_URL : input.baseURL,
    auth: {
      apiKey: {
        name: input.displayName,
        resolve: ({ credential }) => Promise.resolve({
          auth: credential?.key === undefined ? {} : { apiKey: credential.key },
          source: input.displayName,
        }),
      },
    } as Provider['auth'],
    getModels: () => models,
    stream: (model, context, options) => api.stream(model, context, {
      ...withPayload(options),
    }),
    streamSimple: (model, context, options) => api.streamSimple(model, context, {
      ...withPayload(options),
    }),
  } as Provider
  // Лимиты изображений на профиле (единые для всех маршрутов: sravni-polza,
  // sravni-routerai, sravni-google): requestImageMaxBytes — лимит одного
  // изображения, maxRequestImageBytes — общий бюджет на запрос, оба 20 МиБ.
  // requestImageBudgetCount: 1 — весь бюджет запроса отдаётся одной картинке,
  // иначе конвертер harness режет её на четверть запроса. В дескрипторе модели
  // лимит не передаётся: его держит профиль и сервис вложений.
  return {
    // requestImageMaxBytes — жёсткий лимит одного изображения в сырых байтах;
    // harness пересчитывает его в `maxImageBytes` профиля (Resolved).
    requestImageMaxBytes: 20 * 1024 * 1024,
    maxRequestImageBytes: 20 * 1024 * 1024,
    // Всё изображение на запрос — бюджет одной картинки: без этого конвертер
    // harness режет её на четверть запроса.
    requestImageBudgetCount: 1,
    provider: routeOf(input.agg),
    displayName: input.displayName,
    apiKeyEnv: input.keyRef,
    streamIdleTimeoutMs: 300_000,
    maxRequestImages: 50,
    imageOffloadCountQuantum: 10,
    requestImagePixelBudget: 2048 * 2048,
    retryPolicy: resolveRetryPolicy(input.retryPolicy, input.retryPath ?? `${routeOf(input.agg)}.retryPolicy`),
    piProvider: piProvider as never,
    modelErrors: new Map(),
    configuredMaxTokens: new Map(),
  }
}

/** Профиль маршрута после разрешения harness плюс исходный `requestImageMaxBytes` (он в Resolved не остаётся). */
export type PiAiProfile = ResolvedPiAiProviderProfile & { requestImageMaxBytes?: number }

/** Хуки адаптера: расход по usage-чанкам и фактический отказ в приёме картинки. */
export interface SravniAdapterHooks {
  usage: (options: GenerateOptions, chunk: StreamChunk) => void
  /**
   * Провайдер действительно пришёл в ответе: только такие детали генерации
   * имеют смысл спрашивать (иначе шлюз мог бы отдать ответ на чужой запрос).
   */
  generationAllowed?: (options: GenerateOptions) => boolean
  /**
   * Финальное решение о фактическом провайдере: возвращает `finish` вместо
   * успешного (`undefined` — оставить как есть). Здесь живёт «стоп-кран»:
   * блокировка сессии оформляется именно финальным чанком, чтобы не успеть
   * выдать потребителю успешный `usage`.
   */
  settle?: (options: GenerateOptions) => Promise<FinishReason | undefined> | FinishReason | undefined
  /** Провайдер из чанка SSE (диалект OpenRouter: `provider`/`provider_name`). */
  observeChunk?: (options: GenerateOptions, chunk: unknown) => void
  /** Провайдер или `id` генерации из заголовков ответа. */
  observeHeaders?: (options: GenerateOptions, headers: Record<string, string>) => void
  /**
   * Прямой маршрут Google: дождаться своей очереди у лимитера запросов
   * (`GoogleLimiter`). Возвращает undefined, если регулятор для этого маршрута
   * не нужен (платный уровень).
   */
  beforeCall?: (options: GenerateOptions) => Promise<void> | void
  /**
   * Прямой маршрут Google: обработка 429. Задержка уже выжата адаптером,
   * хук только помечает модель «горячей» (следующие запросы реже).
   */
  onRateLimit?: (options: GenerateOptions, error: unknown) => void
  /** Прямой маршрут Google: задержка перед повтором после 429, мс. */
  onRetry?: (options: GenerateOptions, attempt: number, limit: { status: number; message: string; retryAfter: string | null }) => number
  /** Прямой маршрут Google: запись о повторе (для журнала). */
  onRateLimitLogged?: (options: GenerateOptions, attempt: number, delayMs: number) => void
}


/**
 * Ответ 429 (исчерпан лимит запросов) в ошибке адаптера.
 *
 * PiAiAdapter оборачивает отказ провайдера в `LlmError` и сохраняет исходный
 * статус и тело в `cause`; статус 429 иногда теряется при проксировании, тогда
 * признаком остаётся `RESOURCE_EXHAUSTED` в тексте.
 * @returns статус и текст ошибки; undefined — это не лимит.
 */
export function rateLimitError(error: unknown): { status: number; message: string; retryAfter: string | null } | undefined {
  let current: unknown = error
  for (let depth = 0; depth < 6 && current !== null && current !== undefined; depth += 1) {
    const holder = current as { status?: unknown; statusCode?: unknown; message?: unknown; cause?: unknown; headers?: unknown }
    const message = typeof holder.message === 'string' ? holder.message : typeof current === 'string' ? current : ''
    const rawStatus = typeof holder.status === 'number' ? holder.status : typeof holder.statusCode === 'number' ? holder.statusCode : 0
    if (rawStatus === 429 || /RESOURCE_EXHAUSTED|rate limit/iu.test(message)) {
      return { status: rawStatus === 0 ? 429 : rawStatus, message, retryAfter: retryAfterOf(holder) }
    }
    current = holder.cause
  }
  return undefined
}

/** `Retry-After` из самого ответа или из заголовков, приложенных к отказу. */
function retryAfterOf(holder: { headers?: unknown }): string | null {
  const headers = holder.headers
  if (headers !== null && headers !== undefined) {
    if (typeof (headers as { get?: unknown }).get === 'function') {
      const value = (headers as { get: (name: string) => string | null }).get('retry-after')
      if (typeof value === 'string' && value.trim() !== '') return value
    }
    if (typeof headers === 'object') {
      const record = headers as Record<string, unknown>
      const value = record['retry-after'] ?? record['Retry-After']
      if (typeof value === 'string' && value.trim() !== '') return value
    }
  }
  return null
}

/** PiAiAdapter с описаниями моделей (цена, окно) в пикере и учётом расхода. */
export class SravniAdapter extends PiAiAdapter {
  constructor(
    options: ConstructorParameters<typeof PiAiAdapter>[0],
    private readonly hooks: SravniAdapterHooks,
    private readonly describeModel: (model: LlmModelInfo) => Partial<LlmModelInfo> | undefined,
    /** Маршрут Google: модели pi-ai идут с чистым id, harness — с id каталога. */
    private readonly googleRoute: string = routeOf('google'),
    /** Каталожные id нужны, чтобы принять старые bare-id из cordis.patch.yml. */
    private readonly hasCatalogModel: (id: string) => boolean = () => true,
  ) {
    super(options)
  }


  /**
   * Каталожный id модели Google ↔ чистый id pi-ai (`gemini-...`).
   *
   * Модель в pi-ai обязана иметь id, который Google SDK получит в теле запроса
   * (без префикса `google/`), а harness и настройки работают с id каталога.
   */
  private sdkModel(provider: string, model: string): string {
    if (provider === this.googleRoute) return googleModelAlias(model)
    const prefix = `${provider}/`
    return model.startsWith(prefix) ? model.slice(prefix.length) : model
  }

  private catalogModel(provider: string, model: string): string {
    if (provider === this.googleRoute) return `google/${googleModelAlias(model)}`
    // Контракт dsh-llm-pi-ai: id модели в профиле маршрута — голый каталожный
    // id (он служит ключом в Models этого провайдера и в пикере). Диаграмм
    // старых конфигов с префиксом `sravni-*/` нормализуем к тому же виду.
    const prefix = `${provider}/`
    return model.startsWith(prefix) ? model.slice(prefix.length) : model
  }

  private wrap(options: GenerateOptions, inner: () => AsyncIterable<StreamChunk>): AsyncIterable<StreamChunk> {
    const hooks = this.hooks
    const googleRoute = this.googleRoute
    const state: CallState = {
      effort: options.reasoningEffort as string | undefined,
      modelId: options.model,
      sessionId: options.sessionId as string | undefined,
      options,
    }
    return (async function* () {
      let iterator: AsyncIterator<StreamChunk> | undefined
      try {
        // Прямой маршрут Google: интервал между запросами выжидается ДО
        // открытия соединения, иначе лимит бесплатного уровня ловится уже
        // ответом 429.
        await callState.run(state, async () => { await hooks.beforeCall?.(options) })
        let source: AsyncIterator<StreamChunk> | undefined
        // Попытки на один вызов: лимит считается на запрос хода, а не на
        // соединение, и 429 с задержкой повторяется весь вызов целиком.
        let attempt = 0
        for (;;) {
          try {
            source ??= callState.run(state, () => inner()[Symbol.asyncIterator]())
            const { done, value } = await callState.run(state, () => source!.next())
            if (done) {
              iterator = undefined
              return
            }
            iterator = source
            if (value.type === 'usage') hooks.usage(options, value)
            if (value.type === 'finish' && value.reason.kind === 'stop') {
              // Стоп-кран решает ДО выдачи финального чанка: если провайдер нарушил
              // выбор, успешный `finish` подменяется ошибкой завершения — ход падает
              // целиком, а не «наполовину успешно».
              const verdict = await hooks.settle?.(options)
              if (verdict !== undefined) {
                yield { ...value, reason: verdict }
                return
              }
            }
            yield options.provider === googleRoute ? canonicalGoogleReplayChunk(value) : value
          } catch (error) {
            // Обычный сбой (сеть, 5xx, отказ фильтра) — наверх; 429 прямого
            // маршрута Google повторяется с задержкой (не больше RETRY_LIMIT
            // повторов на вызов).
            const limit = rateLimitError(error)
            if (limit === undefined || hooks.onRetry === undefined) throw error
            attempt += 1
            hooks.onRateLimit?.(options, error)
            if (attempt > RETRY_LIMIT) throw error
            const delay = hooks.onRetry(options, attempt, limit)
            hooks.onRateLimitLogged?.(options, attempt, delay)
            // Прерванный поток закрывается до повтора: новый вызов поднимает
            // соединение заново.
            const active = iterator
            iterator = undefined
            source = undefined
            if (active !== undefined) await callState.run(state, () => active.return?.())
            await callState.run(state, async () => { await hooks.beforeCall?.(options) })
            continue
          }
        }
      } catch (error) {
        // Отказ «фильтр по возможностям» — не сбой сети и не лимит: объясняем
        // причину и подсказываем, где это проверить своим ключом.
        throw error
      } finally {
        const active = iterator
        iterator = undefined
        if (active !== undefined) await callState.run(state, () => active.return?.())
      }
    })()
  }

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const mapped = { ...options, model: this.sdkModel(options.provider, options.model) }
    yield* this.wrap(options, () => super.stream(mapped))
  }

  override resolveModel(provider: string, model: string, signal?: AbortSignal): Promise<LlmResolvedModelInfo> {
    return super.resolveModel(provider, this.sdkModel(provider, model), signal).then(info => ({ ...info, id: model }))
  }

  /**
   * Подготовка вызова: дескриптор отдаём с каталожным id модели, поток
   * подменяем чистым id pi-ai. Уровни рассуждений адаптер 0.3 строит сам из
   * `reasoning`/карты уровней модели.
   */
  override async prepareCall(provider: string, model: string, signal?: AbortSignal): Promise<PreparedAdapterCall> {
    signal?.throwIfAborted()
    const sdk = this.sdkModel(provider, model)
    const prepared = await super.prepareCall(provider, sdk, signal)
    return {
      model: { ...prepared.model, id: model },
      stream: options => this.wrap(options, () => prepared.stream({ ...options, model: sdk })),
    }
  }

  override async listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    const models = await super.listModels(provider)
    return models.map(model => {
      const mapped = { ...model, id: this.catalogModel(provider, model.id) }
      return { ...mapped, ...this.describeModel(mapped) }
    })
  }
}
