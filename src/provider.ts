// Профиль маршрута агрегатора в форме, которую ест PiAiAdapter, и адаптер
// SravniAdapter с перехватом usage-чанков для счётчика расхода.
import { AsyncLocalStorage } from 'node:async_hooks'
import { resolveRetryPolicy } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, LlmModelInfo, PreparedAdapterCall, StreamChunk } from '@deepseek-ai/dsh-llm'
import type { CredentialRef } from '@deepseek-ai/dsh-credentials'
import type { PiAiAdapterOptions, ResolvedPiAiProviderProfile } from '@deepseek-ai/dsh-llm-pi-ai'
import { PiAiAdapter } from '@deepseek-ai/dsh-llm-pi-ai'
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy'
import type { Api, AuthContext, Credential, CredentialStore, Model, OpenAICompletionsCompat, Provider, ThinkingLevelMap } from '@earendil-works/pi-ai'
import { formatRub, type AggId, type AggOffer, type PriceSource, type SravniModel } from './catalog.ts'

export const FALLBACK_CONTEXT_WINDOW = 128_000
export const FALLBACK_MAX_TOKENS = 32_000

/** Человекочитаемое имя агрегатора в пикере. */
export const AGG_NAMES: Record<AggId, string> = {
  polza: 'Polza',
  routerai: 'RouterAI',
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
export function toPiModel(model: SravniModel, offer: AggOffer, agg: AggId, baseURL: string, rates?: PriceSource): Model<Api> {
  const levels = thinkingLevelMap(model)
  const contextWindow = model.context > 0 ? model.context : FALLBACK_CONTEXT_WINDOW
  const prices = rates ?? offer.prices
  return {
    id: model.id,
    name: displayName(model),
    api: 'openai-completions',
    provider: routeOf(agg),
    baseUrl: baseURL,
    input: ['text'],
    // pi-ai делит эти ставки на 1М токенов; единая валюта — рубли.
    cost: {
      input: prices.tok_in ?? 0,
      output: prices.tok_out ?? 0,
      cacheRead: prices.tok_cache ?? prices.tok_in ?? 0,
      cacheWrite: prices.tok_in ?? 0,
    },
    reasoning: levels !== undefined,
    ...levels === undefined ? {} : { thinkingLevelMap: levels },
    contextWindow,
    maxTokens: FALLBACK_MAX_TOKENS,
    compat: sravniCompat(),
    sravniAlias: offer.model_alias || model.id,
  } as Model<Api>
}

/** Строка для пикера: минимальная цена за миллион токенов и окно контекста. */
export function describe(model: SravniModel, prices: PriceSource | undefined): string {
  const parts: string[] = []
  if (prices !== undefined && prices.tok_in !== null && prices.tok_out !== null) {
    parts.push(`${formatRub(prices.tok_in)} ₽ / ${formatRub(prices.tok_out)} ₽ за 1М`)
  }
  if (model.context > 0) parts.push(`${Math.round(model.context / 1000)}K контекст`)
  return parts.join(' · ')
}

/** Состояние одного вызова: усилие рассуждений и модель, пришедшие от harness. */
interface CallState {
  effort: string | undefined
  modelId: string
  sessionId: string | undefined
}

const callState = new AsyncLocalStorage<CallState>()

export function currentCallState(): CallState | undefined {
  return callState.getStore()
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
   * Пayload-хук плагина: подмена модели на alias агрегатора, выбор провайдера,
   * уровень рассуждений. Читает состояние вызова из AsyncLocalStorage.
   */
  onPayload: (state: CallState, payload: Record<string, unknown>, model: SravniModel) => Record<string, unknown>
  catalogEntry: (id: string) => SravniModel | undefined
}

export function buildSravniProfile(input: SravniProfileInput): ResolvedPiAiProviderProfile {
  const api = openAICompletionsApi()
  const models = [...input.models]
  function withPayload<T extends { onPayload?: (payload: unknown, model: Model<Api>) => unknown }>(options?: T): T | undefined {
    return {
      ...options,
      onPayload: async (payload: unknown, model: Model<Api>) => {
        const original = (await options?.onPayload?.(payload, model)) ?? payload
        const entry = input.catalogEntry(model.id)
        const state = currentCallState()
        if (entry === undefined || state === undefined) return original
        return input.onPayload(state, { ...original as Record<string, unknown> }, entry)
      },
    } as T
  }
  const piProvider = {
    id: routeOf(input.agg),
    name: input.displayName,
    baseUrl: input.baseURL,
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
  return {
    provider: routeOf(input.agg),
    displayName: input.displayName,
    apiKeyEnv: input.keyRef,
    streamIdleTimeoutMs: 300_000,
    maxRequestImageBytes: 20 * 1024 * 1024,
    maxRequestImages: 50,
    imageOffloadCountQuantum: 10,
    requestImagePixelBudget: 2048 * 2048,
    requestImageMaxBytes: 1024 * 1024,
    retryPolicy: resolveRetryPolicy(undefined, input.retryPath ?? `${routeOf(input.agg)}.retryPolicy`),
    piProvider,
    modelErrors: new Map(),
    configuredMaxTokens: new Map(),
  }
}

/** Хуки адаптера: расход по usage-чанкам. */
export interface SravniAdapterHooks {
  usage: (options: GenerateOptions, chunk: StreamChunk) => void
}

/** PiAiAdapter с описаниями моделей (цена, окно) в пикере и учётом расхода. */
export class SravniAdapter extends PiAiAdapter {
  constructor(
    options: ConstructorParameters<typeof PiAiAdapter>[0],
    private readonly hooks: SravniAdapterHooks,
    private readonly describeModel: (model: LlmModelInfo) => Partial<LlmModelInfo> | undefined,
  ) {
    super(options)
  }

  private wrap(options: GenerateOptions, inner: () => AsyncIterable<StreamChunk>): AsyncIterable<StreamChunk> {
    const hooks = this.hooks
    const state: CallState = { effort: options.reasoningEffort as string | undefined, modelId: options.model, sessionId: options.sessionId as string | undefined }
    return (async function* () {
      const source = callState.run(state, () => inner()[Symbol.asyncIterator]())
      let iterator: AsyncIterator<StreamChunk> | undefined
      try {
        while (true) {
          const { done, value } = await callState.run(state, () => source.next())
          if (done) {
            iterator = undefined
            return
          }
          iterator = source
          if (value.type === 'usage') hooks.usage(options, value)
          yield value
        }
      } finally {
        const active = iterator
        iterator = undefined
        if (active !== undefined) await callState.run(state, () => active.return?.())
      }
    })()
  }

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    yield* this.wrap(options, () => super.stream(options))
  }

  override async prepareCall(provider: string, model: string, signal?: AbortSignal): Promise<PreparedAdapterCall> {
    signal?.throwIfAborted()
    const prepared = await super.prepareCall(provider, model, signal)
    return { model: prepared.model, stream: options => this.wrap(options, () => prepared.stream(options)) }
  }

  override async listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    const models = await super.listModels(provider)
    return models.map(model => ({ ...model, ...this.describeModel(model) }))
  }
}
