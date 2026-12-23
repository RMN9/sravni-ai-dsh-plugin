/**
 * Sravni-AI — агрегаторы моделей (Polza, RouterAI) как провайдеры DeepSeek Harness.
 *
 * Плагин регистрирует маршруты агрегаторов (PiAiAdapter с OpenAI-совместимым API),
 * каталог и офферы sravni-ai.ru, раздел в настройках и команду /sravni.
 *
 * ```yaml
 * - id: llm-sravni-ai
 *   name: '@sravni-ai/dsh-plugin'
 *   config:
 *     maxOutputTokens: 16000
 * ```
 *
 * @module @sravni-ai/dsh-plugin
 */
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/cordis-plugin-loader'
import type {} from '@deepseek-ai/dsh-credentials'
import type {} from '@deepseek-ai/dsh-attachment'
import type {} from '@deepseek-ai/dsh-fs'
import type {} from '@deepseek-ai/dsh-settings'
import type {} from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-session'
import type { Session } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-token-meter'
import type {} from '@deepseek-ai/dsh-compaction'
import { LlmError, resolveImageAttachmentAccess } from '@deepseek-ai/dsh-llm'
import type { FinishReason, GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import type { AttachmentStore } from '@deepseek-ai/dsh-attachment'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import type { CredentialRef } from '@deepseek-ai/dsh-credentials'
import { launchEnvironmentOf } from '@deepseek-ai/dsh-launch-environment'
import type { ResolvedPiAiProviderProfile } from '@deepseek-ai/dsh-llm-pi-ai'
import type { Api, Model } from '@earendil-works/pi-ai'
import { agentCost, chatCost, formatRub, parseVariantId, trimSlash, AGG_IDS, AGG_NAMES } from './catalog.ts'
import type { AggId, AggOffer, Prices, SravniModel } from './catalog.ts'
import { SravniCatalogStore } from './catalog.ts'
import { CATALOG_URL, CREDENTIAL_REFS, Config as ConfigSchema, GOOGLE_MODELS_URL, OFFERS_URL, resolveConfig } from './config.ts'
import { GoogleLimiter } from './throttle.ts'
import { googleModelAlias, googleModelsList, GOOGLE_DEFAULT_BASE_URL, GOOGLE_FALLBACK_MODELS } from './google.ts'
import type { SravniConfig } from './config.ts'
import { PrefsStore } from './prefs.ts'
import { usableApiKey } from './apikey.ts'
import { applyReasoning, catalogId, providerReasoningOf, reasoningInfoOf, SravniAdapter, buildSravniProfile, describe, ensureGoogleThoughtSignatures, routeOf, SRAVNI_AUTH, toPiModel } from './provider.ts'
import type { CallState } from './provider.ts'
import { SpendLedger } from './spend.ts'
import { compactSaving, prunerSaving } from './savings.ts'
import { BillingFacts } from './billing.ts'
import { fetchGeneration, livePrices, throttleGeneration } from './generation.ts'
import type { GenerationFacts } from './generation.ts'
import { blockApplies, blockConfirmed, evaluateProvider, followUpPin, GUARD_ERROR_CODE, guardAction, guardReason, priceRatio, providerKey, providerName, providerPrice, sanitizePoison, stepRub } from './guard.ts'
import type { ActualProvider, GuardAction, PinExpectation, SessionBlock } from './guard.ts'
import { SravniApi } from './routes.ts'
import { checkRelease, currentVersion } from './update.ts'
import type { UpdateResult } from './update.ts'
import { attachKeepAlive } from './keep-alive.ts'
import type { KeepAliveConfig } from './keep-alive.ts'
import { CheapCompactionEngine } from './cheap-compaction.ts'
import { applyCompactConfig, applyPrunerConfig, profilePatchPath, readConfigView } from './cordis-config-host.ts'
import { isOurPruneText, textOf } from './context-pruner.ts'
import { setPrunerRuntimeHooks } from './pruner-runtime.ts'

export const name = 'llm-sravni-ai'
export const inject = ['llm']

export interface ConfigType extends SravniConfig {}

// Cordis берёт схему конфигурации из экспорта `Config` (или `schema`) самого
// модуля плагина: только тогда он валидирует patch-конфиг и подставляет дефолты
// до вызова apply. Без этого экспорта apply получал `undefined`.
export const Config = ConfigSchema
export const schema = ConfigSchema
export type { SravniConfig }

const LOG = '[dsh-plugin-sravni-ai]'

// Чистые правила стоп-крана живут в `guard.ts`; они не зависят от harness, поэтому
// их можно проверять без DSH (`scripts/check-provider-guard.mjs`).
export { evaluateProvider, providerKey, providerPrice } from './guard.ts'
// Прямой маршрут Google AI — тот же агрегаторный механизм: модели берутся из
// google_models.json (его пишет sync_google_models.py), цены нулевые (рублёвого
// тарифа нет), лимитер запросов вынесен в отдельный модуль и проверяется без DSH.
export { googleModelAlias, googleModelEntry, googleOffer, googleCatalogModel, googleModelsList, parseGoogleModels, GOOGLE_FALLBACK_MODELS } from './google.ts'
export { googleBackoffMs, googleGapMs, GoogleLimiter, isFreeTierLimit, isRateLimitError, retryAfterMs } from './throttle.ts'
// Детерминированная очистка контекста, её политика и наш CompactionEngine:
// проверяются офлайн (`scripts/check-context-pruner.mjs`).
export { cacheDiscount, decidePruneMode, keepAliveAllowed, keepAliveIntervals, pruneThresholdTokens } from './compaction-policy.ts'
export { callSignature, codePointLength, DEFAULT_PRUNE_OPTIONS, NO_OP_DIRECTIVE, planContextPruning, planNoOp, textOf } from './context-pruner.ts'
export { CheapCompactionEngine } from './cheap-compaction.ts'

export function dshHome(): string {
  return process.env['DSH_HOME'] ?? join(homedir(), '.dsh')
}

/** Подпись группы в пикере моделей: оператор первым — «Polza · Sravni-AI». */
const groupTitle = (agg: AggId): string => `${AGG_NAMES[agg]} · Sravni-AI`



export function apply(ctx: Context, rawConfig?: Partial<SravniConfig>): void {
  // Пустой конфиг на первом запуске: дефолты схемы подставляются здесь же,
  // чтобы обращение к config.catalogUrl не падало на undefined.
  const config = resolveConfig(rawConfig)
  const home = join(dshHome(), 'sravni-ai')
  const baseURLs = (): Readonly<Record<AggId, string>> => ({
    polza: trimSlash(config.aggregators.polza?.baseURL ?? 'https://api.polza.ai/api/v1'),
    routerai: trimSlash(config.aggregators.routerai?.baseURL ?? 'https://routerai.ru/api/v1'),
    // Штатный baseUrl встроенного провайдера google из pi-ai; URL не подменяем.
    google: GOOGLE_DEFAULT_BASE_URL,
  })
  const enabled = (): Readonly<Record<AggId, boolean>> => {
    // Переключатель агрегатора из раздела настроек сильнее конфига.
    const toggles = prefs?.current().aggregators ?? {}
    return {
      polza: toggles.polza ?? config.aggregators.polza?.enabled !== false,
      routerai: toggles.routerai ?? config.aggregators.routerai?.enabled !== false,
      google: toggles.google ?? config.aggregators.google?.enabled !== false,
    }
  }
  const keyRefOf = (agg: AggId): CredentialRef => credentialRef(config.aggregators[agg]?.apiKeyEnv.get() ?? CREDENTIAL_REFS[agg])
  const sideModel = (): string => prefs?.current().sideModel ?? config.sideModel.get() ?? 'auto'
  /**
   * Отмеченные для пикера модели.
   *
   * До первого сохранения `settings.json` набор берётся из конфига плагина
   * (`selectedModels`) — иначе свежая установка давала пустой пикер. После
   * сохранения настроек источник — только `settings.json`: пустой список там
   * означает «ни одна модель не отмечена» (кнопка «Снять все»).
   */
  const enabledModels = (): readonly string[] =>
    prefs.persisted() ? prefs.current().enabledModels : config.selectedModels.get()


  let revision = 0
  /**
   * Лимитер прямого маршрута Google AI.
   *
   * Живёт на процесс и общий для всех сессий: лимит бесплатного уровня
   * считается по ключу, а не по сессии, и два параллельных хода не должны
   * снова упираться в 429. Без `googleFreeTier` (платный уровень) не
   * используется — там лимитов запросов нет.
   */
  const googleLimiter = new GoogleLimiter()
  /**
   * Список моделей Google AI Studio (google_models.json): когда его загружали.
   *
   * Файл пишется sync_google_models.py раз в сутки, поэтому опрашивать его на
   * каждом стуке незачем — кэш на 30 минут. До первой загрузки (или если сеть
   * недоступна) действует запасной список GOOGLE_FALLBACK_MODELS.
   */
  let googleModelsAt = 0
  const GOOGLE_MODELS_TTL_MS = 30 * 60_000
  // Событие адресное (провайдерный маршрут), поэтому эмитится по каждому
  // маршруту: иначе список моделей второго агрегатора оставался устаревшим.
  //
  // С harness 0.2.3 `ctx.emit()` сначала вызывает ВСЕ слушатели, а потом
  // бросает их синхронные ошибки как AggregateError. Без перехвата падение
  // чужого слушателя уносило бы второй emit и вызывающий код (загрузку
  // каталога, сохранение ключа), поэтому ошибки только логируются.
  const modelsUpdated = () => {
    revision++
    for (const agg of AGG_IDS) {
      try {
        ctx.emit('llm/models-updated', routeOf(agg))
      } catch (error) {
        ctx.logger.warn(`${LOG} llm/models-updated(${routeOf(agg)}): %s`, error instanceof Error ? error.message : String(error))
      }
    }
  }

  /** Каталожный id модели по id, который pi-ai отдаёт адаптеру. */
  const catalogModelOf = (provider: string, model: string): string => {
    if (provider === routeOf('google')) return `google/${googleModelAlias(model)}`
    for (const agg of AGG_IDS) {
      if (agg === 'google') continue
      const prefix = `${routeOf(agg)}/`
      if (provider !== routeOf(agg)) continue
      // pi-ai id модели теперь включает маршрут, но в сохранённых
      // agent-default-model / subagent-model-selection-settings из
      // cordis.patch.yml остались старые bare-id. Принимаем оба вида,
      // иначе пикер пишет "has no configured model ...".
      if (model.startsWith(prefix)) return model.slice(prefix.length)
      if (catalog.has(model)) return model
    }
    return model
  }

  // Необязательные сервисы: доступны плагину только через ctx.inject, без него ctx.get() пуст.
  const services: { credentials?: Context['credentials']; attachments?: Context['attachments']; fs?: Context['fs'] } = {}
  for (const service of ['credentials', 'attachments', 'fs'] as const) {
    ctx.inject([service], (child) => {
      child.effect(() => {
        ;(services as Record<string, unknown>)[service] = child.get(service)
        // Сервис credentials внедряется позже плагина: перечитать ключи сразу,
        // а не на первом действии пользователя (иначе пикер оставался пустым).
        if (service === 'credentials') void refreshKeys()
        return () => { delete services[service] }
      })
    })
  }

  const catalog = new SravniCatalogStore({
    catalogUrl: config.catalogUrl || CATALOG_URL,
    offersUrl: config.offersUrl || OFFERS_URL,
    cachePath: join(home, 'catalog-cache.json'),
    ttlMs: Math.max(1, config.catalogTtlMinutes) * 60_000,
    onChange: () => { modelsUpdated() },
    onError: (error) => { ctx.logger.warn(`${LOG} каталог: %s`, error instanceof Error ? error.message : String(error)) },
  })
  const prefs = new PrefsStore(join(home, 'settings.json'))
  void prefs.load().then(() => { catalog.setGoogleFreeTier(prefs.current().googleFreeTier); modelsUpdated() })
  const spend = new SpendLedger(join(home, 'spend.json'), (error) => { ctx.logger.warn(`${LOG} расход: %s`, String(error)) })
  // Фактические цены из истории генераций Polza: каталог обновляется раз в
  // несколько часов, а скачок тарифа виден только в списаниях.
  const billing = new BillingFacts({
    baseURLs,
    log: (message) => { ctx.logger.info(`${LOG} %s`, message) },
  })

  /** Синхронный снимок ключей агрегаторов; обновляется в фоне. */
  const keysSnapshot: Record<AggId, string | undefined> = { polza: undefined, routerai: undefined, google: undefined }
  /**
   * Ключ на момент первого запроса хода.
   *
   * Harness резолвит ключ в самом начале хода (`prepareCall`), а смена уровня
   * рассуждений на лету делает новый вызов посреди уже идущего хода. Если ключ
   * не попал в снимок на холодном старте (сервис credentials внедряется позже
   * плагина), такой запрос падал с `MISSING_CREDENTIAL`, хотя ключ на диске есть
   * и первый запрос хода ушёл нормально. Здесь — последний ключ, который плагин
   * уже отдал успешно: в пределах хода падение до «ключ не сохранён» не доходит.
   */
  const keysUsed: Record<AggId, string | undefined> = { polza: undefined, routerai: undefined, google: undefined }

  // ─── Стоп-кран фактического провайдера ────────────────────────────────────
  //
  // `pins` привязан к `options` запроса ТОЛЬКО на время одного вызова: pi-ai
  // переиспользует те же `options` на каждом шаге хода (и даже в соседней ветке),
  // поэтому ключ сессии/хода здесь не годится — порядок окон скользит.
  /** Как ушёл запрос и что от него ждём (пишется в `onPayload`, до отправки). */
  const pins = new WeakMap<object, PinExpectation>()
  /** Фактический провайдер этого вызова: чанк SSE / заголовки ответа. */
  const actuals = new WeakMap<object, ActualProvider>()
  /** `id` генерации из заголовков ответа (когда `onResponse` их отдал). */
  const headerGenerations = new WeakMap<object, string>()
  /**
   * Токены рассуждений из сырого события pi-ai: dsh-llm-pi-ai складывает
   * `usage.reasoning` в `output` и в usage-чанк харнесса его не переносит,
   * поэтому берём его сами в `observeChunk` до маппинга.
   */
  const rawReasoningTokens = new WeakMap<object, number>()
  /** Запросу доверяем: шлюз действительно отдал запрос в апстрим. */
  const routed = new WeakSet<object>()
  /** Детали генерации уже запрошены — второй раз не платим временем пользователя. */
  const generationAsked = new WeakSet<object>()
  /** Ошибка стоп-крана в этом вызове: повторно не оформляем. */
  const stopped = new WeakSet<object>()
  /**
   * Заблокированные сессии: запись сторожит **ход**, в котором случилась подмена.
   *
   * Снимается на каждом `turn/start` (новый ход — чистая доска для пользователя,
   * который уже прочитал стоп-кран) и подстраховывается сроком `blockApplies`.
   * Опираться на `agent/turn-stopping` нельзя: harness вызывает его только при
   * нормальном завершении хода, а блокировка ставится как раз на ошибке — этот
   * обработчик не срабатывал никогда (см. `blockIfBlocked`).
   */
  const sessionBlocks = new Map<string, SessionBlock>()
  /** Текущий ход сессии: `turn/start` объявляет его до первого запроса. */
  const sessionTurns = new Map<string, number>()
  /**
   * Токены последнего завершённого шага — по объекту запроса.
   *
   * `usage`-чанк приходит до `settle`, а стоп-крану нужно решить: подмена на этом
   * шаге копеечная или нет (см. `stepRub` в `guard.ts`). WeakMap по объекту
   * запроса, потому что `settle` вызывается отдельно и токенов не видит.
   */
  const usedTokens = new WeakMap<object, { tokIn?: number; tokOut?: number; tokCache?: number }>()
  const pinOf = (options: object | undefined): PinExpectation | undefined =>
    options === undefined ? undefined : pins.get(options)

  const currentKeys = async (): Promise<Readonly<Record<AggId, string | undefined>>> => {
    const credentials = services.credentials
    const out: Record<AggId, string | undefined> = { polza: undefined, routerai: undefined, google: undefined }
    for (const agg of AGG_IDS) {
      if (!enabled()[agg]) continue
      const ref = keyRefOf(agg)
      const value = credentials !== undefined
        ? (await credentials.resolve(ref))?.value
        : launchEnvironmentOf(ctx).get(ref)?.value
      out[agg] = value === undefined || value.length === 0 ? undefined : usableApiKey(value, ref)
    }
    return out
  }

  /**
   * Сверка моделей Google AI по ключу (фоном; ошибка оставляет фильтр каталога).
   * Пустой ключ — снять сверку: без ключа список моделей строится по каталогу.
   */
  /**
   * Загрузить список моделей Google AI Studio (google_models.json).
   *
   * Прямой маршрут Google строится строго по этому файлу; до загрузки (или
   * если сети нет) действует запасной список. Файл — публичный, ключ для его
   * чтения не нужен: ключ нужен только на сами запросы к Google.
   */
  const refreshGoogleModels = async (): Promise<void> => {
    if (googleModelsAt !== 0 && Date.now() - googleModelsAt < GOOGLE_MODELS_TTL_MS) return
    const list = await googleModelsList(config.googleModelsUrl || GOOGLE_MODELS_URL)
    if (list === undefined) return
    googleModelsAt = Date.now()
    catalog.setGoogleModels(list)
  }

  const refreshKeys = async (): Promise<void> => {
    try {
      const resolved = await currentKeys()
      let changed = false
      for (const agg of AGG_IDS) {
        if (keysSnapshot[agg] !== resolved[agg]) {
          keysSnapshot[agg] = resolved[agg]
          changed = true
        }
      }
      // Ключ есть — подтянуть фактические цены (бесплатное чтение истории).
      if (resolved.polza !== undefined) billing.refresh('polza', resolved.polza)
      // Ключ Google AI — сверить список моделей по ключу: доступны не все
      // модели каталога, и недоступная в пикер попадать не должна.
      void refreshGoogleModels()
      if (changed) modelsUpdated()
    } catch (error) {
      ctx.logger.warn(`${LOG} ключи: %s`, error instanceof Error ? error.message : String(error))
    }
  }

  const isActive = (agg: AggId): boolean => enabled()[agg] && keysSnapshot[agg] !== undefined

  /** Лучший провайдер агрегатора для модели по целевой цене (`agent` — weighted
   * с кэшем, `chat` — без кэша); undefined — подходящих провайдеров нет.
   * @param allow - фильтр по известным возможностям (например, `tools`).
   */
  const bestProvider = (agg: AggId, modelId: string, kind: 'agent' | 'chat', allow: (name: string) => boolean = () => true): string | undefined => {
    const cost = kind === 'agent' ? agentCost : chatCost
    let best: string | undefined
    let bestValue = Number.POSITIVE_INFINITY
    for (const offer of visibleOffers(modelId)) {
      if (offer.agg !== agg) continue
      for (const provider of offer.providers) {
        if (!allow(provider.name)) continue
        const value = cost(provider.prices)
        if (value < bestValue) {
          best = provider.name
          bestValue = value
        }
      }
    }
    return best
  }

  /** Хранилище учётных данных harness — единственный путь записи ключей из UI. */
  const keyVault = () => {
    const service = services.credentials
    if (service === undefined) {
      throw new Error('в этой сборке DeepSeek Harness нет хранилища учётных данных — ключ сохранить некуда')
    }
    return service
  }

  /** Сохранить принятый ключ агрегатора и сразу обновить пикер моделей. */
  const saveKey = async (agg: AggId, key: string): Promise<void> => {
    await keyVault().set(keyRefOf(agg), key)
    await refreshKeys()
    modelsUpdated()
  }

  /** Удалить ключ агрегатора из хранилища. */
  const forgetKey = async (agg: AggId): Promise<void> => {
    await keyVault().unset(keyRefOf(agg))
    await refreshKeys()
    modelsUpdated()
  }

  /**
   * Офферы модели, видимые при текущих настройках: включённый агрегатор.
   *
   * Только включённость агрегатора, без требования ключа: на холодном старте
   * ключи разрешаются асинхронно (сервис credentials внедряется позже плагина),
   * и если гейтить список моделей по ключу, пикер сессии до первого действия
   * пользователя оставался без вариантов провайдеров (как Polza и RouterAI,
   * модели показываются сразу, а ключ проверяется при запросе).
   */
  const visibleOffers = (modelId: string): readonly AggOffer[] =>
    catalog.offersOf(modelId).filter(offer => enabled()[offer.agg as AggId])

  /**
   * Выбор провайдера модели, который действительно возможен для её оффера.
   *
   * DSH показывает в пикере `name` модели, а identities у модели — `id`.
   * У разных моделей каталога имена могут совпадать (`DeepSeek V4.1 Flash
   * 1214` у `...-flash` и `...-flash-1214`), и сохранённый выбор одной из
   * них иначе применяется к другой: в сессии появляется «чужой» агрегатор.
   * Проверяем, что `<agg>:<provider>` есть именно в оффере этой модели.
   */
  const ownedChoice = (agg: AggId, modelId: string, offer: AggOffer): string | undefined => {
    for (const id of prefs.providersOf(modelId)) {
      const parsed = parseVariantId(id)
      if (parsed.agg !== agg || parsed.provider === null) continue
      if (offer.providers.some(entry => entry.name === parsed.provider)) return id
    }
    const choice = prefs.choiceOf(modelId)
    const parsed = parseVariantId(choice)
    if (parsed.agg === agg && parsed.provider !== null
      && offer.providers.some(entry => entry.name === parsed.provider)) return choice
    return undefined
  }

  /**
   * Фактически используемый оффер агрегатора/апстрима по выбору пикера.
   * Один источник истины и для тела запроса (alias + provider order),
   * и для тарифов `toPiModel().cost`, и для `recordUsage`.
   */
  const selectedOffer = (agg: AggId, modelId: string): AggOffer | undefined => {
    const offer = catalog.offersOf(modelId).find(entry => entry.agg === agg)
    if (offer === undefined) return undefined
    // Ручной мультивыбор провайдеров: цены считаются по первому (приоритетному).
    const owner = ownedChoice(agg, modelId, offer)
    if (owner !== undefined) {
      const variant = parseVariantId(owner)
      const provider = offer.providers.find(entry => entry.name === variant.provider)
      if (provider !== undefined) return { ...offer, prices: provider.prices }
    }
    return offer
  }

  /** Цены фактически используемого агрегатора/провайдера по выбору пикера. */
  const priceSource = (agg: AggId, modelId: string): Prices | undefined => selectedOffer(agg, modelId)?.prices

  /**
   * Модель разрешена на маршруте агрегатора только если у неё есть оффер
   * этого агрегатора И выбор пользователя относится именно к нему.
   *
   * Пикер DSH показывает модель во ВСЕХ провайдерских группах, куда плагин
   * её зарегистрировал. Если пользователь отметил `polza:featherless/fp8`,
   * а модель с тем же id есть и у RouterAI, она не должна появляться в
   * группе RouterAI: это выглядело бы как выбор провайдера, которого
   * пользователь не делал.
   */
  const modelAllowedOn = (agg: AggId, modelId: string): boolean => {
    const offers = catalog.offersOf(modelId).filter(offer => offer.agg === agg)
    if (offers.length === 0) return false
    // Авто-режим не привязан к агрегатору: модель остаётся доступной везде,
    // где есть оффер. Ручной выбор — только на том агрегаторе, для которого
    // выбранный провайдер реально есть в оффере.
    for (const id of prefs.providersOf(modelId)) {
      const parsed = parseVariantId(id)
      if (parsed.agg === null || parsed.provider === null) continue
      if (offers.some(offer => offer.providers.some(provider => provider.name === parsed.provider))) return parsed.agg === agg
    }
    const choice = parseVariantId(prefs.choiceOf(modelId))
    if (choice.agg === null || choice.provider === null) return true
    return offers.some(offer => offer.providers.some(provider => provider.name === choice.provider)) && choice.agg === agg
  }

  /**
   * Подпись фактического апстрима для калькулятора расхода.
   *
   * Шлюз называет апстрим по-своему: RouterAI отвечает `provider: "Relace"`,
   * Polza — `"Sail Research"`, а в каталоге те же апстримы записаны вариантами
   * (`relace/priority`, `sail-research/fp4/us`). Сначала ищем точное имя в
   * оффере, затем — вариант из пина (он называет тариф точнее шлюза), и только
   * потом показываем имя как есть. На выходе — каталожное написание
   * (`relace/priority`), его же видят шаги хода и плашка расхода.
   * Расшифровки тира здесь нет намеренно: `priority` — это режим, `fp4` —
   * квантование, `us-east-1` — регион, и пересказ выдаёт одно за другое
   * («wafer/mxfp4/us» → «Wafer (Us)»: регион встал на место тарифа).
   */
  const actualProviderLabel = (options: GenerateOptions, agg: AggId, name: string): string => {
    const model = catalogId(options.model)
    const offer = visibleOffers(model).find(entry => entry.agg === agg)
      ?? catalog.offersOf(model).find(entry => entry.agg === agg)
    const exact = providerName(offer, name)
    const pin = pins.get(options)
    // Шлюз часто называет только бренд («Relace», «Sail Research»), а пин —
    // конкретный тариф (`relace/priority`, `sail-research/fp4/us`): уточняем
    // бренд пином. Если же шлюз назвал вариант с тарифным суффиксом, это и есть
    // факт — он важнее пина.
    const pinned = pin !== undefined && providerKey(pin.primary) === providerKey(name) ? pin.primary : undefined
    const exactPrecise = exact !== undefined && exact.includes('/')
    const label = exactPrecise ? exact : pinned ?? exact ?? name
    // Возвращаем каталожное написание как есть. Разложение на бейджи
    // (`doubleword/fp4/us` → «Doubleword (FP4 · US)») — приём сайта; здесь его
    // нет, а пересказ строки каталога врёт на незнакомых суффиксах.
    return label
  }

  const activeAggs = (): Record<AggId, boolean> =>
    Object.fromEntries(AGG_IDS.map(agg => [agg, isActive(agg)])) as Record<AggId, boolean>

  /**
   * Хуки лимита запросов прямого маршрута Google AI.
   *
   * Бесплатный уровень (`googleFreeTier`) ограничен RPM: перед каждым
   * запросом выдерживается интервал модели, а после 429 запрос повторяется с
   * задержкой (экспонента или `Retry-After`). Платный уровень лимитов не
   * знает — хуки не подключаются, и запросы идут без пауз.
   */
  const googleHooks = () => ({
    beforeCall: async (options: GenerateOptions): Promise<void> => {
      if (!prefs.current().googleFreeTier) return
      // У бесплатного уровня лимит свой у модели (google_models.json): пауза
      // между запросами считается от её rpm, а не от класса модели.
      const model = catalogId(options.model)
      await googleLimiter.acquire(model, catalog.googleEntry(model)?.rpm)
    },
    onRetry: (options: GenerateOptions, attempt: number, limit: { status: number; message: string; retryAfter: string | null }): number => {
      const delay = googleLimiter.retryDelayMs(attempt, limit.retryAfter)
      // Отказ по лимиту помечает модель «горячей»: следующий интервал будет
      // вдвое длиннее, чтобы тот же ключ не снова упёрся в ту же стену.
      googleLimiter.markHot(options.model)
      return delay
    },
    onRateLimitLogged: (options: GenerateOptions, attempt: number, delayMs: number): void => {
      ctx.logger.warn(`${LOG} Google AI: ${catalogId(options.model)} — лимит запросов (попытка ${attempt}), повтор через ${Math.round(delayMs / 100) / 10} с`)
    },
  })

  const profiles = (): ReadonlyMap<string, ResolvedPiAiProviderProfile> => {
    // В отпечаток входит ВСЁ, что влияет на состав списка моделей и на цены в
    // нём: ревизия каталога, наличие ключей, выбор провайдеров/вариантов,
    // отмеченные модели и переключатели агрегаторов. Иначе
    // смена тумблера возвращала закешированную карту профилей (в пикере
    // оставались модели выключенного агрегатора).
    const stamp = [
      revision,
      Object.values(keysSnapshot).map(key => key === undefined ? '-' : 'x').join(''),
      JSON.stringify(prefs.current().modelChoices),
      JSON.stringify(prefs.current().modelProviders),
      enabledModels().join(','),
      JSON.stringify(enabled()),
      prefs.current().googleFreeTier ? 'free' : 'paid',
    ].join('|')
    if (memo?.stamp === stamp) return memo.map
    const selected = enabledModels()
    const map = new Map<string, ResolvedPiAiProviderProfile>()
    for (const agg of AGG_IDS) {
      const routeModels: Model<Api>[] = []
      for (const model of catalog.current()) {
        if (model.category !== 'text') continue
        // В пикер идут только модели, отмеченные в настройках.
        if (!selected.includes(model.id)) continue
        const offers = visibleOffers(model.id).filter(offer => offer.agg === agg)
        if (offers.length === 0 || !modelAllowedOn(agg, model.id)) continue
        const offer = selectedOffer(agg, model.id) ?? offers[0] as AggOffer
        routeModels.push(toPiModel(model, offer, agg, baseURLs()[agg], offer.prices, config.maxOutputTokens, model.in_mod.includes('image')))
      }
      map.set(routeOf(agg), buildSravniProfile({
        agg,
        baseURL: baseURLs()[agg],
        models: routeModels,
        keyRef: keyRefOf(agg),
        displayName: groupTitle(agg),
        retryPath: `${name}.retryPolicy`,
        // Google Free Tier: 429 повторяет сам адаптер (интервал + паузы onRetry),
        // поэтому штатные повторы harness выключены — иначе один лимит давал бы
        // до (5+2) лишних запросов подряд.
        ...agg === 'google' && prefs.current().googleFreeTier ? { retryPolicy: { mode: 'normal', maxRetries: 0 } } : {},
        // Модель google уходит в pi-ai с чистым id (`gemini-...`), а каталог
        // хранит её как `google/<slug>`: ищем и так, и по алиасу.
        catalogEntry: id => catalog.get(catalogModelOf(routeOf(agg), id)) ?? catalog.get(`google/${googleModelAlias(id)}`),
        hasCatalogModel: id => catalog.has(catalogModelOf(routeOf(agg), id)) || catalog.has(id),
        onPayload: (state, payload, entry) => onPayload(agg, state, payload, entry),
        // Хуки профиля — единственный канал, через который шлюз отдаёт поля,
        // не попавшие в `AssistantMessage` (RouterAI/Polza пишут `provider` в
        // каждый SSE-чанк). Без них фактический апстрим был известен только
        // стоп-крану по деталям генерации, а плашка расхода его не видела.
        observeChunk: (state, event) => {
          const options = state.options
          // Сырое событие pi-ai несёт `usage.reasoning` (из
          // completion_tokens_details.reasoning_tokens), который адаптер
          // теряет при маппинге в usage-чанк харнесса.
          if (options !== undefined) {
            const reasoning = providerReasoningOf(event)
            if (reasoning !== undefined) rawReasoningTokens.set(options, reasoning)
          }
          if (options === undefined || actuals.has(options)) return
          const actual = chunkProvider(event)
          if (actual !== undefined) actuals.set(options, { name: actual, source: 'chunk' })
        },
        observeResponse: (state, headers) => {
          const options = state.options
          if (options === undefined) return
          const generationId = headerGeneration(headers)
          if (generationId !== undefined) headerGenerations.set(options, generationId)
          if (actuals.has(options)) return
          const lowered: Record<string, string> = {}
          for (const [key, value] of Object.entries(headers)) lowered[key.toLowerCase()] = String(value)
          const actual = lowered['x-provider'] ?? lowered['x-openrouter-provider']
          if (actual !== undefined && actual.trim() !== '') actuals.set(options, { name: actual.trim(), source: 'header' })
        },
        // Прямой маршрут Google: интервал между запросами и повтор после 429.
        // Хуки `beforeCall`/`onRetry` подняты в адаптер; у агрегаторов их нет.
        ...agg === 'google' ? googleHooks() : {},
      }))
    }
    memo = { stamp, map }
    return map
  }
  let memo: { stamp: string; map: ReadonlyMap<string, ResolvedPiAiProviderProfile> } | undefined

  /**
   * Ценовой предохранитель.
   *
   * Режим задаётся в настройках (`priceGuard`): `warn` — только предупредить о
   * скачке тарифа, `block` — остановить запрос до подтверждения повтором и
   * передать агрегатору `provider.max_price` с потолком (каталожная цена ×
   * допуск), чтобы маршрутизация не ушла на подорожавший апстрим даже при
   * устаревшем каталоге. Фактическая цена берётся из истории генераций Polza
   * (`BillingFacts`), а не из каталога.
   */
  const priceBypass = new Map<string, number>()
  const applyPriceGuard = (agg: AggId, model: string, payload: Record<string, unknown>, offer: AggOffer): void => {
    // Прямой маршрут Google: рублёвого тарифа и апстримов нет, сверять нечего.
    if (agg === 'google') return
    const mode = prefs.current().priceGuard ?? 'off'
    if (mode === 'off') return
    const provider = payload['provider'] as { order?: string[] } | undefined
    const primary = provider?.order?.[0]
    const prices = primary === undefined
      ? offer.prices
      : offer.providers.find(item => item.name === primary)?.prices ?? offer.prices
    const live = primary === undefined ? undefined : billing.priceOf(agg, model, primary)
    const jump = live !== undefined && live.input !== null && prices.tok_in !== null && prices.tok_in > 0
      ? ((live.input - prices.tok_in) / prices.tok_in) * 100
      : null
    if (jump !== null && jump >= config.priceGuardTolerancePercent) {
      const message = `${model}: тариф провайдера ${primary} вырос на +${Math.round(jump)}% `
        + `(${formatRub(prices.tok_in ?? 0)} → ${formatRub(live?.input ?? 0)} ₽ за 1М входа)`
      if (mode === 'warn') {
        ctx.logger.warn(`${LOG} ${message} — режим «предупреждать»`)
        return
      }
      const key = `${agg}/${model}`
      if (Date.now() >= (priceBypass.get(key) ?? 0)) {
        priceBypass.set(key, Date.now() + 120_000)
        throw new LlmError(`${message}. Отправка остановлена ценовым предохранителем: `
          + 'нажмите «Отправить» ещё раз в течение двух минут, чтобы согласиться с новым тарифом, '
          + 'или выберите другого провайдера в настройках Sravni-AI.', 'INVALID_REQUEST')
      }
      ctx.logger.warn(`${LOG} ${message} — повтор подтверждён пользователем`)
    }
    if (mode !== 'block' || agg !== 'polza') return
    // Потолок на стороне агрегатора: реальную цену он проверяет при маршрутизации.
    const factor = 1 + config.priceGuardTolerancePercent / 100
    const maxPrice: Record<string, number> = {}
    if (prices.tok_in !== null) maxPrice['prompt'] = Math.round(prices.tok_in * factor * 100) / 100
    if (prices.tok_out !== null) maxPrice['completion'] = Math.round(prices.tok_out * factor * 100) / 100
    if (Object.keys(maxPrice).length === 0) return
    const existing = payload['provider'] !== null && typeof payload['provider'] === 'object'
      ? payload['provider'] as Record<string, unknown>
      : {}
    payload['provider'] = { ...existing, max_price: maxPrice }
  }

  /**
   * Обезвредить исходящие сообщения до отправки.
   *
   * Шлюз RouterAI отвечает `400 Invalid request` на историю, в которой есть
   * символы токенизатора (`U+FF5C`, `U+2581`) — они приходят из JSON-ответов
   * HuggingFace с `tokenizer_config`/`chat_template_jinja`. Символы заменяются
   * на их escape-запись (`\uFF5C`), поэтому текст остаётся читаемым.
   *
   * @param payload - тело запроса; поле `messages` переписывается на месте.
   */
  const sanitizeOutgoing = (payload: Record<string, unknown>): void => {
    const messages = payload['messages']
    const { value, replaced } = sanitizePoison(messages)
    if (replaced === 0) return
    payload['messages'] = value
    // Один раз на вызов, а не на каждое сообщение: иначе лог зашумится.
    ctx.logger?.warn?.(`sravni-ai: обезврежено ${replaced} символов токенизатора в запросе (шлюз отвечает на них 400)`)
  }

  /**
   * Payload-хук: alias агрегатора, провайдер, уровень рассуждений.
   *
   * Уровень выключенного режима не удаляет `reasoning` из тела: без явного
   * флага гибридные апстримы включают размышления по умолчанию, поэтому
   * выключение передаётся флагом (см. `applyReasoning`).
   */
  const onPayload = (agg: AggId, state: CallState, payload: Record<string, unknown>, entry: SravniModel): Record<string, unknown> => {
    // Сессия заблокирована стоп-краном: дальше не тратим ни рубля. Проверяется здесь,
    // а не только по `finish`, потому что между шагами цикла нет нашего кода: если
    // ход продолжается (повтор/кросс-фолбэк), следующий HTTP-запрос гасится на входе.
    blockIfBlocked(state.sessionId)
    // Обезвреживаем содержимое, на которое шлюз отвечает `400 Invalid request`.
    //
    // Реальный случай (`session-857f1d69`): `web_fetch` на HuggingFace притащил
    // в историю `tokenizer_config` модели, а с ним — символы токенизатора
    // (`U+FF5C`, `U+2581`). После этого ЛЮБОЙ запрос с этой историей падал с
    // 400 и `inputTokens: 0` — отказ до инференса. Сессия становилась нерабочей
    // навсегда, а «продолжай» лишь повторяло ошибку.
    //
    // Правка идёт по копии: `payload.messages` — единственное, что уходит в сеть.
    // Тело запроса переписывается по ссылке (адаптер читает его после хука),
    // поэтому подменяем поле целиком.
    // Google идёт штатным SDK протоколом без ручной сборки тела (URL, модель
    // и чанки остаются за pi-ai): здесь только наблюдение и страховка подписи
    // вызовов в истории (иначе второй шаг с инструментом падает с 400).
    if (agg === 'google') {
      ensureGoogleThoughtSignatures(payload)
      return payload
    }
    sanitizeOutgoing(payload)
    const offer = visibleOffers(entry.id).find(entry2 => entry2.agg === agg) ?? catalog.offersOf(entry.id).find(entry2 => entry2.agg === agg)
    if (offer === undefined) return payload
    payload['model'] = offer.model_alias === '' ? entry.id : offer.model_alias
    if (entry.reasoning) {
      // Каталог сообщает поддерживаемые уровни (min_effort, can_disable):
      // выключение/minimal у модели вроде z-ai/glm-5.3-flash поднимается до low.
      applyReasoning(payload, entry.id, state.effort, reasoningInfoOf(entry))
    } else {
      delete payload['reasoning']
      delete payload['thinking']
    }
    /**
     * Запоминаем, как запрос ушёл в сеть: стоп-кран сверяет ответ именно с этим.
     * `clientPin` — пин поставил плагин (выбор пользователя, «Авто», картинка).
     * Запрос, ушедший без `provider`, контролю не подлежит: шлюзу доверяем.
     * @param names - значения `order` в том порядке, в котором они ушли.
     * @param noFallback - запрещён ли выход за пределы `order`.
     * @param fromAuto - это «Авто»/«Авто (кэш)»: выбранного пользователем
     *   провайдера нет, основной определён по цене — апстрим может смениться, если он
     *   не дороже.
     */
    const recordPin = (names: readonly string[], noFallback: boolean, fromAuto: boolean): void => {
      if (state.options === undefined) return
      const primary = names[0] ?? ''
      const prices = primary === '' ? undefined : providerPrice(offer, primary)
      pins.set(state.options, {
        agg,
        model: entry.id,
        noFallback,
        order: [...names],
        expected: [...names],
        clientPin: true,
        primary,
        auto: fromAuto,
        priceBase: prices === undefined ? null : { tok_in: prices.tok_in, tok_out: prices.tok_out, tok_cache: prices.tok_cache },
        at: Date.now(),
      })
    }
    const parsed = parseVariantId(ownedChoice(agg, entry.id, offer) ?? '')
    /**
     * Ручной выбор модели (конкретный провайдер) важнее всех возможностей:
     * providerCaps — это только результат справочной проверки, она не
     * должна переключать пин, снимать его или переводить запрос в авто-режим.
     * Без ручного выбора остаётся обычная логика Auto / Auto (cache).
     */
    const manual = !(parsed.auto !== null || parsed.provider === null)
      && (prefs.providersOf(entry.id).length > 0 || (parsed.agg === agg && parsed.provider !== null))
    const providerExists = (name: string): boolean => offer.providers.some(provider => provider.name === name)
    // `providerCaps` намеренно не участвует в формировании `provider.order`:
    // проверка возможностей — справочная диагностика и не может нарушать
    // ручной приоритет или принудительно переключать апстрим. Даже картинка
    // больше не является отдельным маршрутом: выбранный провайдер сохраняется.
    // Мультивыбор провайдеров: чипы приоритета из настроек.
    const chosen: string[] = []
    for (const id of prefs.providersOf(entry.id)) {
      const variant = parseVariantId(id)
      if (variant.provider === null || variant.agg !== agg) continue
      const provider = offer.providers.find(entry2 => entry2.name === variant.provider)
      if (provider === undefined) continue
      if (!providerExists(provider.name)) continue
      if (!chosen.includes(provider.name)) chosen.push(provider.name)
    }
    if (chosen.length === 0 && parsed.provider !== null && parsed.agg === agg) {
      // Наследие одиночного выбора (старые настройки): как список из одного.
      const provider = offer.providers.find(entry2 => entry2.name === parsed.provider)
      if (provider !== undefined && providerExists(provider.name)) chosen.push(parsed.provider)
    }
    if (chosen.length === 0) {
      // Авто/Авто (кэш): пинуем лучший провайдер агрегатора по целевой цене
      // (кэш — weighted agentCost, чат — chatCost), фолбэк запрещён: смена
      // апстрима — событие, а не фон (иначе тихо уезжает тариф, см. AGENT.md).
      // Иначе GLM 5.3 Flash в Polza шёл на дефолтного провайдера с дорогим
      // кэшем, хотя внутри агрегатора кэш дешевле в 4 раза.
      const choice = parseVariantId(ownedChoice(agg, entry.id, offer) ?? '')
      const kind = choice.auto === 'agent' ? 'agent'
        : choice.auto === 'chat' ? 'chat'
        : parsed.provider === null ? 'agent'
        : null
      const pin = kind === null ? undefined : bestProvider(agg, entry.id, kind, providerExists)
      if (pin === undefined) delete payload['provider']
      else {
    payload['provider'] = { order: [pin], allow_fallbacks: false }
        // «Авто»/«Авто (кэш)»: провайдер выбран по цене — основной на ход.
        recordPin([pin], true, true)
      }
    } else {
      // Порядок фолбека — по возрастанию цены: от дешёвого к дорогому.
      const orderCost = (name: string): number =>
        chatCost(offer.providers.find(entry2 => entry2.name === name)?.prices ?? offer.prices)
      chosen.sort((a, b) => orderCost(a) - orderCost(b))
      // 1 провайдер — фолбек запрещён; 2+ — фолбек строго в пределах выбранных,
      // от дешёвого к дорогому.
      payload['provider'] = { order: chosen, allow_fallbacks: false }
      recordPin(chosen, true, !manual)
    }
    applyPriceGuard(agg, entry.id, payload, offer)
    return payload
  }

  // ─── Стоп-кран: фактический провайдер ─────────────────────────────────────

  /**
   * Сессия заблокирована стоп-краном: новый HTTP-запрос этого хода не уходит.
   *
   * Блокировка ходовая, а не пожизненная: устаревшая запись (прошлый ход или
   * истёкший срок) снимается и запрос пропускается. Иначе одна подмена делала бы
   * сессию нерабочей навсегда — harness закрывает ход ошибкой, а единственный
   * обработчик снятия (`agent/turn-stopping`) на ошибочном ходу не вызывается.
   */
  const blockIfBlocked = (sessionId: string | undefined): void => {
    if (sessionId === undefined) return
    const block = sessionBlocks.get(sessionId)
    if (block === undefined) return
    const turn = sessionTurns.get(sessionId)
    if (!blockApplies(block, turn)) {
      // Запись из прошлого хода (или просроченная): она своё уже отработала.
      sessionBlocks.delete(sessionId)
      return
    }
    // Человек нажал «Продолжить»: запрос пропускаем на фактическом провайдере.
    // Проверка идёт по поколению — повторная подмена в этом же ходе поставит
    // новый блок и снова остановит работу.
    if (blockConfirmed(block, turn)) return
    throw new LlmError(block.message, GUARD_ERROR_CODE)
  }

  /**
   * Снять остановку по решению человека.
   *
   * Вызывается из `POST /api/sravni/guard/continue` (кнопки в поповере
   * калькулятора). Три действия:
   *
   *  • `continue` — пропустить следующий вызов и работать дальше;
   *  • `retry` — то же, но с явным намерением вернуться к выбранному провайдеру:
   *    следующий запрос уйдёт с исходным пином (он ставится заново в `onPayload`
   *    из настроек), и повторная подмена снова остановит работу;
   *  • `dismiss` — просто снять остановку, ничего не меняя.
   *
   * Во всех случаях растёт `confirmations`: это открывает ровно один вызов.
   * Повторная подмена в том же ходе ставит новый блок с нулевым поколением, и
   * работа снова останавливается — иначе одно нажатие тихо разрешило бы тратить
   * до конца хода.
   *
   * @returns что сделано, либо `null` — если снимать нечего.
   */
  const confirmBlock = (sessionId: string, action: GuardAction): { kind: SessionBlock['kind']; action: GuardAction } | null => {
    const block = sessionBlocks.get(sessionId)
    if (block === undefined) return null
    const turn = sessionTurns.get(sessionId)
    if (!blockApplies(block, turn)) {
      // Остановка из прошлого хода: снимать нечего, запись уже не сторожит.
      sessionBlocks.delete(sessionId)
      return null
    }
    // `retry` отличается от `continue` только намерением: пин следующего вызова
    // всё равно собирается заново в `onPayload` (WeakMap по объекту запроса,
    // снаружи недоступен), поэтому здесь достаточно отличать их в логе.
    const confirmations = (block.confirmations ?? 0) + 1
    sessionBlocks.set(sessionId, { ...block, confirmations, at: Date.now() })
    ctx.logger?.warn?.(`${LOG} остановка снята (${action}) для ${sessionId}: ${block.reason?.actual ?? block.actual}`)
    return { kind: block.kind, action }
  }

  /**
   * Фактический провайдер из чанка SSE.
   *
   * Polza кладёт `provider`/`provider_name`/`x_provider` в чанки (диалект
   * OpenRouter); RouterAI — нет, у него факт добывается из деталей генерации.
   */
  const chunkProvider = (chunk: unknown): string | undefined => {
    if (chunk === null || typeof chunk !== 'object') return undefined
    const record = chunk as Record<string, unknown>
    for (const field of ['provider', 'provider_name', 'x_provider', 'upstream_provider']) {
      const value = record[field]
      if (typeof value === 'string' && value.trim() !== '') return value.trim()
      if (value !== null && typeof value === 'object') {
        const nested = (value as Record<string, unknown>)['name']
        if (typeof nested === 'string' && nested.trim() !== '') return nested.trim()
      }
    }
    return undefined
  }

  /** `id` генерации из заголовков ответа: `x-generation-id` (RouterAI). */
  const headerGeneration = (headers: Record<string, string>): string | undefined => {
    const lowered: Record<string, string> = {}
    for (const [name, value] of Object.entries(headers)) lowered[name.toLowerCase()] = String(value)
    return lowered['x-generation-id'] ?? lowered['x-generation'] ?? undefined
  }

  /**
   * Кто реально ответил.
   *
   * Сначала то, что пришло в ответе (чанк SSE, заголовки). Иначе — детали
   * генерации по её `id`: это единственный факт у RouterAI (см. `generation.ts`).
   * Второй путь опрашиваем один раз на вызов и только для запросов с клиентским
   * пином: лишние обращения к лимитированному эндпоинту не нужны, а «не выяснено»
   * нарушением не считается.
   */
  const resolveActual = async (options: GenerateOptions): Promise<ActualProvider | undefined> => {
    const known = actuals.get(options)
    if (known !== undefined && known.name !== '') return known
    const agg = AGG_IDS.find(id => routeOf(id) === options.provider)
    if (agg === undefined) return undefined
    const pin = pins.get(options)
    if (pin === undefined || !pin.clientPin) return undefined
    const generationId = headerGenerations.get(options)
    if (generationId === undefined || generationAsked.has(options)) return undefined
    generationAsked.add(options)
    const apiKey = keysSnapshot[agg]
    if (apiKey === undefined) return undefined
    const facts = await throttleGeneration(() => fetchGeneration({ agg, baseURL: baseURLs()[agg], apiKey, generationId }))
    // Факт по деньгам: даже если имя апстрима пришло другим написанием, списание
    // сверяется с тарифом-базой пина — так «подмена» видна и по цене.
    const live = facts === undefined || facts === null ? null : livePrices(facts)
    pins.set(options, { ...pin, priceLive: live })
    if (facts === undefined || facts === null || facts.provider === null) return undefined
    const actual: ActualProvider = { name: facts.provider, source: 'generation', generationId }
    actuals.set(options, actual)
    // Детали генерации приходят после usage-чанка: уточняем провайдера шага,
    // чтобы плашка расхода показывала фактический апстрим и для RouterAI.
    if (options.sessionId !== undefined) {
      spend.noteProvider(String(options.sessionId), actualProviderLabel(options, agg, facts.provider), agg, catalogId(options.model))
    }
    return actual
  }

  /**
   * Финальное решение шага: очередь чанков дошла до `finish`.
   *
   * Возвращает `finish`-ошибку, если провайдер нарушил выбор — тогда потребитель
   * не увидит успешное завершение, а текст стоп-крана и запись о блокировке
   * сессии уходят в лог и в плашку расхода (`/api/sravni/spend`).
   */
  const settleProvider = async (options: GenerateOptions): Promise<FinishReason | undefined> => {
    if (stopped.has(options)) return undefined
    const agg = AGG_IDS.find(id => routeOf(id) === options.provider)
    // Прямой маршрут Google: апстримов внутри нет, подменять нечего — стоп-кран
    // здесь не работает.
    if (agg === 'google') return undefined
    const pin = pins.get(options)
    if (agg === undefined || pin === undefined) return undefined
    blockIfBlocked(options.sessionId as string | undefined)
    const actual = await resolveActual(options)
    const offer = visibleOffers(pin.model).find(entry => entry.agg === agg)
      ?? catalog.offersOf(pin.model).find(entry => entry.agg === agg)
    // Токены шага (из usage-чанка): от их объёма зависит, стопарить подмену или
    // пропустить как копеечную — обрывать работу агента из-за 0,02 ₽ не за чем.
    const used = usedTokens.get(options)
    const verdict = evaluateProvider(pin, actual, offer, stepRub(pin.priceBase, used?.tokIn, used?.tokOut, used?.tokCache), config.cheapStepRub)
    if (verdict.kind === 'ok') {
      // Факт подтверждён: следующий вызов закрепляет имя так, как его пишет шлюз.
      if (actual !== undefined && options.sessionId !== undefined) pins.set(options, followUpPin(pin, actual.name, offer))
      return undefined
    }
    stopped.add(options)
    if (verdict.kind === 'notice') {
      // Пометку мало писать в лог: пользователь лог не читает, а подмена на
      // копеечном шаге — это то, что он должен увидеть. Кладём в плашку расхода
      // тем же `sessionBlocks`, но с нулём подтверждений: работа НЕ прервана,
      // запись нужна только чтобы показать «было / стало».
      ctx.logger.warn(`${LOG} ${verdict.message}`)
      const sid = options.sessionId === undefined ? undefined : String(options.sessionId)
      if (sid !== undefined) {
        sessionBlocks.set(sid, {
          sessionId: sid,
          at: Date.now(),
          agg,
          model: pin.model,
          actual: verdict.actual,
          expected: verdict.expected,
          message: verdict.message,
          kind: 'notice',
          turn: sessionTurns.get(sid),
          confirmations: 0,
          reason: guardReason(pin, verdict.actual, 'notice', priceRatio(pin, verdict.actual, offer)),
        })
      }
      return undefined
    }
    const sessionId = options.sessionId === undefined ? undefined : String(options.sessionId)
    if (sessionId !== undefined) {
      // Новая остановка в этом ходе: поколение подтверждений начинается с нуля,
      // иначе нажатие «Продолжить» на прошлой подмене открыло бы и эту.
      sessionBlocks.set(sessionId, {
        sessionId,
        at: Date.now(),
        agg,
        model: pin.model,
        actual: verdict.actual,
        expected: verdict.expected,
        message: verdict.message,
        kind: verdict.kind,
        turn: sessionTurns.get(sessionId),
        confirmations: 0,
        reason: guardReason(pin, verdict.actual, verdict.kind, priceRatio(pin, verdict.actual, offer)),
      })
    }
    if (verdict.kind === 'hold') {
      // Основной отвалился, отвечал разрешённый другой: работаем только после
      // подтверждения пользователя — дальше молча тратить нельзя.
      ctx.logger.warn(`${LOG} ${verdict.message}`)
      return { kind: 'error', failure: { message: verdict.message, code: GUARD_ERROR_CODE } }
    }
    ctx.logger.error(`${LOG} ${verdict.message}`)
    return { kind: 'error', failure: { message: verdict.message, code: GUARD_ERROR_CODE } }
  }

  const adapter = new SravniAdapter({
    profiles,
    resolveApiKey: async (provider) => {
      const agg = (AGG_IDS.find(agg => routeOf(agg) === provider) ?? 'polza') as AggId
      let key = keysSnapshot[agg]
      if (key === undefined) {
        // Снимок мог не успеть за ключом: читаем источник напрямую, до полного
        // отказа. Смена уровня рассуждений посреди хода — именно этот случай,
        // хоть ключ и был, и он уже работал в этом же ходе.
        try {
          const ref = keyRefOf(agg)
          const fresh = services.credentials !== undefined
            ? (await services.credentials.resolve(ref))?.value
            : launchEnvironmentOf(ctx).get(ref)?.value
          if (fresh !== undefined && fresh.length > 0) {
            key = usableApiKey(fresh, ref)
            keysSnapshot[agg] = key
          }
        } catch { /* ниже: отказ с понятным текстом */ }
      }
      if (key === undefined) key = keysUsed[agg]
      if (key !== undefined) {
        keysUsed[agg] = key
        return key
      }
      throw new LlmError(
        `${AGG_NAMES[agg]}: нет ключа ${config.aggregators[agg]?.apiKeyEnv.get() ?? CREDENTIAL_REFS[agg]}. Сохраните ключ в хранилище учётных данных harness.`,
        'MISSING_CREDENTIAL',
      )
    },
    auth: SRAVNI_AUTH,
    resolveAttachments: () => services.attachments,
    // Путь к выгруженному вложению в мире исполнения инструментов: без него
    // offloaded-изображения уходят модели как текст без ссылки на файл.
    resolveImageAccess: (attachments, ref) => resolveImageAttachmentAccess(
      attachments,
      // Метод сверяется с версией harness: если сервис его не отдаёт, вложение
      // уходит как обычный текстовый плейсхолдер вместо падения на TypeError.
      hostPath => services.fs?.processPathFromHostPath?.(hostPath),
      ref,
    ),
    onReplayDegrade: ({ model, reason }) => {
      ctx.logger.warn(`${LOG} история ${model}: replay недоступен, отправляю нейтральный контент (${reason})`)
    },
  }, {
    usage: (options: GenerateOptions, chunk: StreamChunk) => {
      if (chunk.type !== 'usage' || options.sessionId === undefined) return
      const agg = AGG_IDS.find(id => routeOf(id) === options.provider)
      const model = catalogId(options.model)
      const prices = agg === undefined ? undefined : priceSource(agg, model)
      const actual = actuals.get(options)?.name
      const provider = agg === undefined || actual === undefined ? undefined : actualProviderLabel(options, agg, actual)
      // dsh-llm-pi-ai теряет `usage.reasoning` при маппинге; забираем его из
      // сырого события pi-ai (сохранено в observeChunk по этому же options).
      const chunkUsage = chunk.usage as { reasoningTokens?: number } | undefined
      const reasoning = rawReasoningTokens.get(options)
      const enriched = chunkUsage !== undefined && chunkUsage.reasoningTokens === undefined && reasoning !== undefined
        ? { ...chunkUsage, reasoningTokens: reasoning }
        : chunkUsage
      spend.record(String(options.sessionId), model, prices, enriched as never, agg, provider)
      // Токены шага — для решения «копеечная подмена или нет» в `settleProvider`.
      // Расход запоминаем по объекту запроса: `settle` вызывается отдельно и
      // токенов не видит, а от их объёма зависит, стопарить подмену или нет.
      // Имена полей берём из SDK (`TokenUsage`), а не из ответа провайдера:
      // харнесс переименовывает `uncachedInputTokens` → `inputTokens`, а кэш
      // отдаёт как `cacheReadTokens`. Поля `cachedInputTokens` НЕ существует ни
      // в SDK, ни в ответе апстрима — чтение его давало вечный `undefined`,
      // из-за чего `stepRub` не учитывал кэш (86% счёта!) и занижал шаг в 7 раз,
      // а стоп-кран пропускал дорогую подмену как «копеечную».
      const usage = chunk.usage as { inputTokens?: number; outputTokens?: number; cacheReadTokens?: number } | undefined
      usedTokens.set(options, {
        tokIn: typeof usage?.inputTokens === 'number' ? usage.inputTokens : undefined,
        tokOut: typeof usage?.outputTokens === 'number' ? usage.outputTokens : undefined,
        tokCache: typeof usage?.cacheReadTokens === 'number' ? usage.cacheReadTokens : undefined,
      })
    },
    // ── стоп-кран: смотреть фактического провайдера после каждого ответа ──
    settle: (options: GenerateOptions) => settleProvider(options),
    observeChunk: (options: GenerateOptions, chunk: unknown) => {
      if (actuals.has(options)) return
      const name = chunkProvider(chunk)
      if (name !== undefined) actuals.set(options, { name, source: 'chunk' })
    },
    observeHeaders: (options: GenerateOptions, headers: Record<string, string>) => {
      const generationId = headerGeneration(headers)
      if (generationId !== undefined) headerGenerations.set(options, generationId)
      const lowered: Record<string, string> = {}
      for (const [key, value] of Object.entries(headers)) lowered[key.toLowerCase()] = String(value)
      const name = lowered['x-provider'] ?? lowered['x-openrouter-provider'] ?? undefined
      if (name !== undefined && name.trim() !== '') actuals.set(options, { name: name.trim(), source: 'header' })
    },
  }, (model) => {
    const entry = catalog.get(model.id) ?? catalog.get(catalogModelOf('sravni-polza', model.id)) ?? catalog.get(catalogModelOf('sravni-routerai', model.id))
    if (entry === undefined) return undefined
    const description = describe(entry, bestPricesSync(entry))
    return description === '' ? undefined : { description }
  }, routeOf('google'), (id: string) => catalog.has(catalogModelOf('sravni-polza', id)) || catalog.has(catalogModelOf('sravni-routerai', id)))

  const bestPricesSync = (entry: SravniModel): Prices | undefined => {
    let best: Prices | undefined
    let bestCost = Number.POSITIVE_INFINITY
    for (const offer of visibleOffers(entry.id)) {
      const cost = chatCost(offer.prices)
      if (cost < bestCost) {
        best = offer.prices
        bestCost = cost
      }
    }
    return best
  }

  const ROUTES = AGG_IDS.map(routeOf)
  ctx.llm.registerAdapter(ROUTES, adapter)
  ctx.llm.registerConfigurableProviders(AGG_IDS.map(agg => ({
    provider: routeOf(agg),
    displayName: groupTitle(agg),
    settingsNs: ctx.fiber.entry?.options.id ?? name,
    settingsPath: [],
  })))
  ctx.inject(['settings'], (scope) => {
    scope.effect(() => scope.settings.configure({ auto: false }, ctx.fiber))
  })

  ctx.on('loader/volatile-update', () => { modelsUpdated() })
  // Ключ сохранили или удалили вне плагина (файл учёток) — пикер перечитает список.
  ctx.on('credentials/reference-updated', () => { void refreshKeys() })

  /** Цена текущего тарифа сессии: по маршруту из события или по последнему вызову. */
  const savingsPricesOf = (sessionId: string, provider?: string, model?: string): Prices | undefined => {
    if (provider !== undefined && model !== undefined) {
      const agg = AGG_IDS.find(id => routeOf(id) === provider)
      const prices = agg === undefined ? undefined : priceSource(agg, model)
      if (prices !== undefined) return prices
    }
    const last = spend.get(sessionId)
    if (last?.lastAgg !== undefined && last.lastModel !== null) {
      return priceSource(last.lastAgg as AggId, last.lastModel)
    }
    return undefined
  }

  /**
   * Токены, скрытые нашим прюнером плейсхолдерами в текущем окне: сумма
   * разниц «оригинал − плейсхолдер» по `tool/result`-узлам поверхности,
   * которые являются `surfaceOp: replace` с источником `[seq]` (наш формат).
   */
  const activePrunedTokens = (session: unknown): number => {
    const s = session as Session | undefined
    if (s === undefined || typeof s.eventAt !== 'function') return 0
    const meter = ctx.get('tokenMeter') as unknown as { estimateMessage: (message: unknown) => number } | undefined
    if (meter === undefined) return 0
    let hidden = 0
    let nodes: readonly number[]
    try {
      nodes = s.surface.nodes
    } catch { return 0 }
    for (const seq of nodes) {
      // oxlint-disable-next-line typescript/no-deprecated
      const event = s.eventAt(seq as never)
      if (event === undefined || event.type !== 'tool/result') continue
      const op = (event as unknown as { surfaceOp?: { op?: string } }).surfaceOp
      if (op?.op !== 'replace') continue
      const sources = (event as unknown as { sourceEventSeqs?: readonly number[] }).sourceEventSeqs
      if (sources === undefined || sources.length !== 1) continue
      // oxlint-disable-next-line typescript/no-deprecated
      const original = s.eventAt(sources[0] as never)
      if (original === undefined) continue
      try {
        const before = s.deriveEventMessage(original)
        const after = s.deriveEventMessage(event)
        if (before === null || after === null) continue
        // Только наш прюнер: штатный прунер тоже заменяет `tool/result`, но
        // его текст — head+marker+tail, к экономии custom-pruner не относится.
        if (!isOurPruneText(textOf(after as never))) continue
        hidden += Math.max(0, meter.estimateMessage(before) - meter.estimateMessage(after))
      } catch { /* пропускаем узел */ }
    }
    return hidden
  }
  // Наблюдаем жизненный цикл хода по журналу сессии: `turn/start` объявляет
  // новый ход, `turn/end` закрывает текущий.
  //
  // Только на эти события и можно опираться. Обработчик `agent/turn-stopping`
  // для снятия блокировки не годится: harness вызывает его лишь при нормальном
  // завершении хода, а стоп-кран останавливает ход ошибкой — то есть ровно тогда,
  // когда блокировка и ставится. Она не снималась никогда, и сессия оставалась
  // мёртвой (любой следующий вызов падал на `blockIfBlocked`).
  //
  // Здесь же считаем «Экономию» модулей сжатия/очистки:
  // - `compaction/summary` с compactionId `cheap-…` — наше сжатие: к
  //   сэкономленным токенам +tokensBefore + 1500, к сумме — стоимость
  //   предотвращённого вызова по текущему тарифу;
  // - на `turn/end` и после каждого шага (`step/end`) — объём токенов,
  //   скрытых нашим прюнером плейсхолдерами в текущем окне, и их стоимость по
  //   эффективной ставке входа. Считаем прирост (последний видимый итог),
  //   а не каждое повторение — иначе счётчик рос бы на каждом шаге.
  /** Последний учтённый объём скрытых прюнером токенов по сессиям. */
  const prunerSeen = new Map<string, number>()
  ;(ctx.on as unknown as (
    event: string,
    listener: (session: { header?: { id?: unknown }; surface?: { nodes?: readonly unknown[] }; eventAt?: (seq: unknown) => unknown }, event: { type?: string; data?: Record<string, unknown> }) => void,
  ) => void)('session/event', (session, event) => {
    const s = session as { id?: unknown; header?: { id?: unknown } } | undefined
    const raw = s?.id ?? s?.header?.id
    const sessionId = raw === undefined || raw === null ? undefined : String(raw)
    if (sessionId === undefined) return
    if (event.type === 'compaction/summary') {
      const data = event.data ?? {}
      const compactionId = typeof data['compactionId'] === 'string' ? data['compactionId'] : ''
      // Наш CompactionEngine помечает свои компакты `cheap-<uuid>`; штатный
      // (`compaction-basic`) — своим префиксом. Считаем только свои.
      if (compactionId.startsWith('cheap-')) {
        const tokensBefore = typeof data['shadowedTokenCount'] === 'number' ? data['shadowedTokenCount'] : 0
        const provider = typeof data['provider'] === 'string' ? data['provider'] : undefined
        const model = typeof data['model'] === 'string' ? data['model'] : undefined
        const prices = savingsPricesOf(sessionId, provider, model)
        const saving = compactSaving(tokensBefore, prices)
        spend.addCompactSaving(sessionId, saving.tokens, saving.rub)
      }
      return
    }
    if (event.type === 'turn/end' || event.type === 'step/end') {
      // Экономия прюнера: скрытые плейсхолдерами токены текущего окна;
      // в счётчик идёт только прирост с прошлого раза.
      if (event.type === 'turn/end') sessionBlocks.delete(sessionId)
      const hidden = activePrunedTokens(session)
      let previous = prunerSeen.get(sessionId)
      if (previous === undefined) {
        // База сравнения после загрузки ledger-а (перезапуска): счётчики
        // компакта и прюнера живут в SpendLedger, а здесь — только «дельты»
        // между замерами. Первый замер берёт сохранённый объём в качестве
        // базы, чтобы не добавить его повторно.
        const existing = spend.get(sessionId)?.savings?.prunerTokens ?? 0
        previous = existing > 0 ? hidden : 0
      }
      if (hidden > previous) {
        const prices = savingsPricesOf(sessionId)
        const saving = prunerSaving(hidden - previous, prices)
        spend.addPrunerSaving(sessionId, saving.tokens, saving.rub)
        prunerSeen.set(sessionId, hidden)
      }
      return
    }
    if (event.type !== 'turn/start') return
    const turn = event.data?.['turn']
    if (typeof turn !== 'number') return
    sessionTurns.set(sessionId, turn)
    sessionBlocks.delete(sessionId)
  })

  ctx.effect(() => {
    // До первого успешного чтения google_models.json прямой маршрут идёт по
    // запасному списку: без него пикер был бы пуст, пока файл не загрузится.
    catalog.setGoogleModels(GOOGLE_FALLBACK_MODELS)
    catalog.setGoogleFreeTier(prefs.current().googleFreeTier)
    void catalog.start()
    void refreshGoogleModels()
    void refreshKeys()
    // Ключи на холодном старте часто пусты: сервис credentials ещё не внедрён.
    // Короткий ретрай-цикл, пока ключ не появится или не выйдет таймаут.
    let attempts = 0
    const retry = setInterval(() => {
      attempts += 1
      void refreshKeys()
      const haveKey = AGG_IDS.some(agg => keysSnapshot[agg] !== undefined)
      if (haveKey || attempts >= 30) clearInterval(retry)
    }, 2_000)
    const timer = setInterval(() => {
      void catalog.refresh()
      void refreshGoogleModels()
      void refreshKeys()
    }, 5 * 60_000)
    return () => {
      clearInterval(timer)
      clearInterval(retry)
    }
  }, 'sravni-ai: catalog')

  ctx.effect(() => { void spend.load(); return () => { void spend.save() } }, 'sravni-ai: spend ledger')

  // Служебные вызовы (заголовок сессии, сжатие контекста) — самая дешёвая
  // текстовая модель с кэшем среди активных агрегаторов при sideModel: auto.
  const redirected = new WeakSet<object>()
  const cheapestCached = (): { agg: AggId; model: SravniModel } | undefined => {
    let best: { agg: AggId; model: SravniModel; cost: number } | undefined
    for (const model of catalog.current()) {
      if (model.category !== 'text') continue
      for (const offer of visibleOffers(model.id)) {
        // Без ключа служебный запрос упадёт MISSING_CREDENTIAL: служебная
        // модель выбирается только среди активных агрегаторов.
        if (!isActive(offer.agg as AggId)) continue
        if (offer.prices.tok_cache === null) continue
        const cost = agentCost(offer.prices)
        if (best === undefined || cost < best.cost) best = { agg: offer.agg as AggId, model, cost }
      }
    }
    return best === undefined ? undefined : { agg: best.agg, model: best.model }
  }
  const cheapestForModel = (modelId: string): { agg: AggId; model: SravniModel } | undefined => {
    const entry = catalog.get(modelId)
    // Служебные вызовы (заголовок сессии, сжатие) — только текстовые модели:
    // image/audio/embeddings на этом маршруте дают 400 от агрегатора.
    if (entry === undefined || entry.category !== 'text') return undefined
    const offers = visibleOffers(modelId).filter(offer => isActive(offer.agg as AggId))
    if (offers.length === 0) return undefined
    let best: AggOffer | undefined
    let bestCost = Number.POSITIVE_INFINITY
    for (const offer of offers) {
      const cost = chatCost(offer.prices)
      if (cost < bestCost) {
        best = offer
        bestCost = cost
      }
    }
    return { agg: best!.agg as AggId, model: entry }
  }
  ctx.on('llm/stream', (options, next) => {
    const purpose = (options as { purpose?: string }).purpose
    if (purpose !== 'session-title' && purpose !== 'compaction') return next()
    if (redirected.has(options)) return next()
    const side = sideModel()
    // 'disabled' — служебная модель отключена: harness использует встроенную.
    if (side === 'disabled') return next()
    const target = side === 'auto' ? cheapestCached() : cheapestForModel(side)
    if (target === undefined) return next()
    const { reasoningEffort: _effort, ...rest } = options
    const copy = { ...rest, provider: routeOf(target.agg), model: target.model.id } as typeof options
    redirected.add(copy)
    return ctx.llm.stream(copy)
  })

  // Проверка обновлений: последний релиз GitHub. Автопроверка на старте и раз в
  // 12 часов; установка не автоматическая — UI открывает страницу релиза.
  let update: UpdateResult = { status: 'idle', message: '' }
  const updateController = new AbortController()
  let updatePending: Promise<void> | undefined
  const checkUpdates = async (): Promise<void> => {
    if (updatePending !== undefined) return updatePending
    if (update.status === 'checking') return
    update = { status: 'checking', message: '' }
    updatePending = checkRelease(updateController.signal)
      .then(result => { update = result })
      .catch(() => { update = { status: 'error', message: 'Не удалось проверить обновления' } })
      .finally(() => { updatePending = undefined })
    await updatePending
  }
  ctx.effect(() => {
    void checkUpdates()
    const timer = setInterval(() => { void checkUpdates() }, 12 * 3_600_000)
    return () => {
      clearInterval(timer)
      updateController.abort()
    }
  }, 'sravni-ai: update check')

  const api = new SravniApi({
    catalog,
    prefs,
    spend,
    sideModel,
    currentKeys,
    ready: () => prefs.ready(),
    enabled,
    enabledModels,
    probeMaxInputPriceRub: config.probeMaxInputPriceRub,
    probeMaxTotalRub: config.probeMaxTotalRub,
    billing,
    priceGuardTolerancePercent: config.priceGuardTolerancePercent,
    // Порог копеечности виден клиенту: поповер расхода объясняет, почему
    // подмена не остановила работу, и на какую сумму он настроен.
    cheapStepRub: config.cheapStepRub,
    baseURLs,
    saveKey,
    forgetKey,
    onChanged: () => {
      // Тумблер «Free Tier» фильтрует модели прямого маршрута Google: список
      // офферов в каталоге пересобирается по нему до чтения моделей.
      catalog.setGoogleFreeTier(prefs.current().googleFreeTier)
      void refreshKeys(); modelsUpdated()
    },
    // Секции «Компакт» и «Прюнер» читаются и правятся в cordis.patch.yml
    // профиля: от него зависит, какой движок сжатия и очистки реально загружен.
    compactionConfig: () => readConfigView(profilePatchPath(ctx)),
    applyCompactConfig: (patch, deps: { log: (message: string) => void }) => applyCompactConfig(ctx, patch, deps),
    applyPrunerConfig: (patch, deps: { log: (message: string) => void }) => applyPrunerConfig(ctx, patch, deps),
    update: () => update,
    checkUpdates,
    sessionBlock: (sessionId: string) => sessionBlocks.get(sessionId),
    confirmBlock,
    currentVersion,
    // Починка сессий: корень `~/.dsh/sessions`, активные сессии (их файлы
    // трогать нельзя) и куда класть бэкапы удалённых.
    dshHome: dshHome(),
    activeSessions: () => {
      const active = new Set<string>()
      try {
        for (const session of ctx.sessions?.list() ?? []) active.add(String(session.id))
      } catch {
        // сервис сессий ещё не внедрён — активных не знаем, ремонт проверит файл
      }
      return active
    },
    backupsRoot: join(dshHome(), 'session-backups'),
    log: (message) => { ctx.logger.warn(`${LOG} ${message}`) },
  })

  // Фолбек между агрегаторами при нулевом балансе (опция выключена по умолчанию).
  const crossFallback = (): boolean => prefs?.current().crossAggFallback === true
  /** Порядок агрегаторов по пользовательскому приоритету: верхний — основной. */
  const priorityOrder = (): readonly AggId[] => {
    const pref = prefs.current().aggPriority
    return [...AGG_IDS].sort((a, b) => {
      const ia = pref.indexOf(a) === -1 ? pref.length : pref.indexOf(a)
      const ib = pref.indexOf(b) === -1 ? pref.length : pref.indexOf(b)
      return ia - ib
    })
  }
  /** Ошибка нехватки баланса: 402, insufficient balance, кредиты, квота. */
  const isBalanceError = (error: unknown): boolean =>
    error instanceof Error && /402|insufficient|balance|баланс|кредит|квот|quota/iu.test(error.message)
  /** Следующий активный агрегатор с ключом, положительным балансом и этой моделью. */
  const nextAgg = (modelId: string, current: AggId): AggId | undefined => {
    for (const agg of priorityOrder()) {
      if (agg === current || !isActive(agg)) continue
      // Прямой маршрут Google: баланса и рублёвых цен у него нет, предохранитель
      // переноса (`fallbackBlocked`) считать не по чему — в фолбеке не участвует
      // ни как цель, ни как источник.
      if (agg === 'google') continue
      if (!visibleOffers(modelId).some(offer => offer.agg === agg)) continue
      if (api.zeroBalance(agg)) continue
      return agg
    }
    return undefined
  }
  const failoverSeen = new WeakSet<object>()
  const promptTokensEstimate = (options: GenerateOptions): number => {
    try { return JSON.stringify(options.messages ?? []).length / 4 } catch { return Number.POSITIVE_INFINITY }
  }
  /**
   * Оценка переноса запроса на другой агрегатор.
   *
   * Кэш промпта у другого агрегатора/апстрима холодный: весь контекст
   * оплачивается по полной цене входа (у нас в замерах кэш-хит на «своём»
   * агрегаторе был 99,96%, то есть разница в десятки раз).
   */
  const fallbackEstimate = (options: GenerateOptions, target: AggId): { tokens: number; rub: number } => {
    const tokens = promptTokensEstimate(options)
    const prices = priceSource(target, catalogId(options.model))
    const outTokens = options.maxTokens ?? 1_024
    const rub = ((prices?.tok_in ?? 0) * tokens + (prices?.tok_out ?? 0) * outTokens) / 1_000_000
    return { tokens, rub }
  }
  /** Причина не переносить запрос (лимиты) либо null. */
  const fallbackBlocked = (options: GenerateOptions, target: AggId): string | null => {
    const { tokens, rub } = fallbackEstimate(options, target)
    if (tokens > config.fallbackMaxPromptTokens) {
      return `промпт ≈${Math.round(tokens)} токенов больше лимита ${config.fallbackMaxPromptTokens}`
    }
    if (rub > config.fallbackMaxCostRub) {
      return `перенос ≈${formatRub(rub)} ₽ (кэш холодный) дороже лимита ${formatRub(config.fallbackMaxCostRub)} ₽`
    }
    return null
  }
  ctx.on('llm/stream', (options, next) => {
    const current = AGG_IDS.find(agg => routeOf(agg) === options.provider)
    if (current === undefined || current === 'google' || failoverSeen.has(options) || !crossFallback()) return next()
    const alt = nextAgg(catalogId(options.model), current)
    if (alt === undefined) return next()
    const blocked = fallbackBlocked(options, alt)
    // Баланс основного агрегатора заведомо нулевой — сразу уходим к резервному.
    if (api.zeroBalance(current)) {
      if (blocked !== null) {
        ctx.logger.warn(`${LOG} ${AGG_NAMES[current]} → ${AGG_NAMES[alt]}: фолбек отменён (${blocked})`)
        throw new LlmError(
          `${AGG_NAMES[current]}: баланс исчерпан, фолбек на ${AGG_NAMES[alt]} отменён предохранителем — ${blocked}. `
          + 'Поднимите fallbackMaxPromptTokens / fallbackMaxCostRub в конфиге плагина или начните новую сессию.',
          'INVALID_CONFIG',
        )
      }
      const copy = { ...options, provider: routeOf(alt) } as typeof options
      failoverSeen.add(copy)
      return ctx.llm.stream(copy)
    }
    // Сначала основной агрегатор с его внутренним фолбеком; при ошибке нехватки
    // баланса прозрачно повторяем на следующем по приоритету. Расход при этом
    // считается по тарифу агрегатора, который реально выполнил запрос.
    return (async function* () {
      try {
        for await (const chunk of await next()) yield chunk
      } catch (error) {
        if (!isBalanceError(error)) throw error
        const again = nextAgg(catalogId(options.model), current)
        if (again === undefined) throw error
        const stop = fallbackBlocked(options, again)
        if (stop !== null) {
          ctx.logger.warn(`${LOG} ${AGG_NAMES[current]} → ${AGG_NAMES[again]}: фолбек отменён (${stop})`)
          throw new LlmError(
            `${AGG_NAMES[current]}: нет баланса, фолбек на ${AGG_NAMES[again]} отменён предохранителем — ${stop}. `
            + 'Поднимите fallbackMaxPromptTokens / fallbackMaxCostRub в конфиге плагина или начните новую сессию.',
            'INVALID_CONFIG',
            { cause: error },
          )
        }
        ctx.logger.warn(`${LOG} ${AGG_NAMES[current]}: нет баланса — фолбек на ${AGG_NAMES[again]}`)
        const copy = { ...options, provider: routeOf(again) } as typeof options
        failoverSeen.add(copy)
        for await (const chunk of ctx.llm.stream(copy)) yield chunk
      }
    })()
  })

  ctx.inject(['connection'], (scope) => {
    // Регистрация синхронная и при старте: маршруты не ждут ни сеть, ни каталог,
    // ни необязательные сервисы. Один путь — один register (harness бросает на дубль).
    for (const route of api.routes()) {
      scope.effect(() => {
        try {
          return scope.connection.fetch.register({ ...route, requestBody: 'buffered' })
        } catch (error) {
          ctx.logger.error(`${LOG} маршрут ${route.path}: %s`, error instanceof Error ? error.message : String(error))
          return () => {}
        }
      }, `sravni-ai: ${route.path} ${route.methods.join('/')}`)
    }
  })

  ctx.logger.info(`${LOG} маршруты агрегаторов: ${AGG_IDS.map(agg => `${routeOf(agg)} (${enabled()[agg] ? 'вкл' : 'выкл'})`).join(', ')}`)

  // ─── Прогрев кэша (Keep-Alive) ───────────────────────────────────────────────
  // Включается переключателем в настройках Sravni-AI (`settings.keepAlive`).
  // Наш прюнер контекста живёт отдельной записью профиля
  // (`@sravni-ai/dsh-plugin/context-pruner`, см. `src/context-pruner-entry.ts`):
  // её наличие/`disabled` в `cordis.patch.yml` — переключатель движка «Штатный / Наш».
  const keepAliveConfig = (): KeepAliveConfig => {
    const p = prefs.current()
    return {
      mode: p.keepAlive ?? 'off',
      minInputPriceRub: p.keepAliveMinInputPriceRub ?? 50,
      minContextTokens: p.keepAliveMinContextTokens ?? 30_000,
      minIntervalMinutes: p.keepAliveIntervalMinutes ?? 5,
      maxPauseMinutes: p.keepAliveMaxPauseMinutes ?? 25,
      maxPingsPerPause: p.keepAliveMaxPings ?? 2,
    }
  }
  /** Запросы-пинги Keep-Alive: их не видят остальные `llm/stream`-хуки плагина. */
  const keepAlivePings = new WeakSet<object>()
  const keepAlivePrices = (provider: string | undefined, model: string | undefined): Prices | undefined => {
    if (provider === undefined || model === undefined) return undefined
    const agg = AGG_IDS.find(id => routeOf(id) === provider)
    return agg === undefined ? undefined : priceSource(agg, catalogModelOf(provider, model))
  }
  // Отдельная запись прюнера (`@sravni-ai/dsh-plugin/context-pruner`) живёт в
  // cordis-группе `compaction`; цены тарифа, окно модели, токен-метр и
  // наблюдение кэша — здесь, в основном плагине. Публикуем их через модуль
  // `pruner-runtime` (общий синглтон бандла).
  setPrunerRuntimeHooks({
    pricesOf: (provider, model) => keepAlivePrices(provider, model),
    contextWindowOf: (model) => {
      if (model === undefined) return undefined
      // id модели на этом уровне приходит и в маршрутном (`sravni-polza/...`),
      // и в каталожном (`tencent/...`) виде — ищем оба, иначе прюнер не
      // видит окно контекста и считает порог по запасному значению.
      const entry = catalog.get(model)
        ?? catalog.get(catalogModelOf('sravni-polza', model))
        ?? catalog.get(catalogModelOf('sravni-routerai', model))
        ?? catalog.get(`google/${googleModelAlias(model)}`)
      return entry?.context !== undefined && entry.context > 0 ? entry.context : undefined
    },
    tokenMeter: () => {
      const meter = ctx.get('tokenMeter') as unknown as { measure(session: never): { totalTokens: number } } | undefined
      return meter === undefined ? undefined : { measure: session => meter.measure(session as never) }
    },
    cacheObserved: (session) => {
      const raw = (session as unknown as { header?: { id?: unknown } })?.header?.id
      if (raw === undefined || raw === null) return false
      const tokens = spend.get(String(raw))?.tokens
      return tokens !== undefined && tokens.cacheRead > 0
    },
  })
  const disposeKeepAlive = attachKeepAlive(ctx, {
    config: keepAliveConfig,
    pricesOf: (provider, model) => keepAlivePrices(provider, model),
    blocked: (sessionId) => {
      const block = sessionBlocks.get(sessionId)
      return block !== undefined && blockApplies(block, sessionTurns.get(sessionId))
    },
    markPing: (options) => { keepAlivePings.add(options) },
    isPing: (options) => keepAlivePings.has(options as object),
    log: (message) => { ctx.logger.info(`${LOG} ${message}`) },
  })
  ctx.effect(() => () => {
    disposeKeepAlive()
  }, 'sravni-ai: keep-alive')
  ctx.effect(() => () => { setPrunerRuntimeHooks(undefined) }, 'sravni-ai: pruner hooks')
}
