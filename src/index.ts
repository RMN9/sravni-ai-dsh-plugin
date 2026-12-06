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
 *     only152fz: true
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
import { assertUsableApiKey, LlmError } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import type { CredentialRef } from '@deepseek-ai/dsh-credentials'
import { launchEnvironmentOf } from '@deepseek-ai/dsh-launch-environment'
import type { ResolvedPiAiProviderProfile } from '@deepseek-ai/dsh-llm-pi-ai'
import type { Api, Model } from '@earendil-works/pi-ai'
import { agentCost, chatCost, parseVariantId, trimSlash, AGG_IDS } from './catalog.ts'
import type { AggId, AggOffer, Prices, SravniModel } from './catalog.ts'
import { SravniCatalogStore } from './catalog.ts'
import { CATALOG_URL, CREDENTIAL_REFS, Config as ConfigSchema, OFFERS_URL, resolveConfig } from './config.ts'
import type { SravniConfig } from './config.ts'
import { PrefsStore } from './prefs.ts'
import { applyReasoning, reasoningInfoOf, SravniAdapter, buildSravniProfile, describe, routeOf, SRAVNI_AUTH, toPiModel } from './provider.ts'
import { SpendLedger } from './spend.ts'
import { SravniApi } from './routes.ts'
import { checkRelease, currentVersion } from './update.ts'
import type { UpdateResult } from './update.ts'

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

export function dshHome(): string {
  return process.env['DSH_HOME'] ?? join(homedir(), '.dsh')
}

const AGG_NAMES: Record<AggId, string> = { polza: 'Polza', routerai: 'RouterAI' }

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
  })
  const enabled = (): Readonly<Record<AggId, boolean>> => {
    // Переключатель агрегатора из раздела настроек сильнее конфига.
    const toggles = prefs?.current().aggregators ?? {}
    return {
      polza: toggles.polza ?? config.aggregators.polza?.enabled !== false,
      routerai: toggles.routerai ?? config.aggregators.routerai?.enabled !== false,
    }
  }
  const keyRefOf = (agg: AggId): CredentialRef => credentialRef(config.aggregators[agg]?.apiKeyEnv.get() ?? CREDENTIAL_REFS[agg])
  const only152fz = (): boolean => prefs?.current().only152fz ?? config.only152fz === true
  const sideModel = (): string => prefs?.current().sideModel ?? config.sideModel.get() ?? 'auto'


  let revision = 0
  const modelsUpdated = () => { revision++; ctx.emit('llm/models-updated', routeOf('polza')) }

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
    ttlMs: 30 * 60_000,
    onChange: () => { modelsUpdated() },
    onError: (error) => { ctx.logger.warn(`${LOG} каталог: %s`, error instanceof Error ? error.message : String(error)) },
  })
  const prefs = new PrefsStore(join(home, 'settings.json'))
  void prefs.load().then(() => { modelsUpdated() })
  const spend = new SpendLedger(join(home, 'spend.json'), (error) => { ctx.logger.warn(`${LOG} расход: %s`, String(error)) })

  /** Синхронный снимок ключей агрегаторов; обновляется в фоне. */
  const keysSnapshot: Record<AggId, string | undefined> = { polza: undefined, routerai: undefined }

  const currentKeys = async (): Promise<Readonly<Record<AggId, string | undefined>>> => {
    const credentials = services.credentials
    const out: Record<AggId, string | undefined> = { polza: undefined, routerai: undefined }
    for (const agg of AGG_IDS) {
      if (!enabled()[agg]) continue
      const ref = keyRefOf(agg)
      const value = credentials !== undefined
        ? (await credentials.resolve(ref))?.value
        : launchEnvironmentOf(ctx).get(ref)?.value
      out[agg] = value === undefined || value.length === 0 ? undefined : assertUsableApiKey(value, 'dsh-plugin-sravni-ai', ref)
    }
    return out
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
      if (changed) modelsUpdated()
    } catch (error) {
      ctx.logger.warn(`${LOG} ключи: %s`, error instanceof Error ? error.message : String(error))
    }
  }

  const isActive = (agg: AggId): boolean => enabled()[agg] && keysSnapshot[agg] !== undefined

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
   * Офферы модели, видимые при текущих настройках: включённый агрегатор и 152-ФЗ.
   *
   * Только включённость агрегатора, без требования ключа: на холодном старте
   * ключи разрешаются асинхронно (сервис credentials внедряется позже плагина),
   * и если гейтить список моделей по ключу, пикер сессии до первого действия
   * пользователя оставался без вариантов провайдеров (как Polza и RouterAI,
   * модели показываются сразу, а ключ проверяется при запросе).
   */
  const visibleOffers = (modelId: string): readonly AggOffer[] =>
    catalog.offersOf(modelId).filter(offer => enabled()[offer.agg as AggId] && (!only152fz() || offer.fz152))

  /**
   * Фактически используемый оффер агрегатора/апстрима по выбору пикера.
   * Один источник истины и для тела запроса (alias + provider order),
   * и для тарифов `toPiModel().cost`, и для `recordUsage`.
   */
  const selectedOffer = (agg: AggId, modelId: string): AggOffer | undefined => {
    const offer = catalog.offersOf(modelId).find(entry => entry.agg === agg)
    if (offer === undefined) return undefined
    // Ручной мультивыбор провайдеров: цены считаются по первому (приоритетному).
    for (const id of prefs.providersOf(modelId)) {
      const parsed = parseVariantId(id)
      if (parsed.provider === null || parsed.agg !== agg) continue
      const provider = offer.providers.find(entry => entry.name === parsed.provider)
      if (provider !== undefined && (!only152fz() || provider.fz152)) return { ...offer, prices: provider.prices }
    }
    const parsed = parseVariantId(prefs.choiceOf(modelId))
    if (parsed.provider !== null && parsed.agg === agg) {
      const provider = offer.providers.find(entry => entry.name === parsed.provider)
      if (provider !== undefined && (!only152fz() || provider.fz152)) return { ...offer, prices: provider.prices }
    }
    return offer
  }

  /** Цены фактически используемого агрегатора/провайдера по выбору пикера. */
  const priceSource = (agg: AggId, modelId: string): Prices | undefined => selectedOffer(agg, modelId)?.prices

  const activeAggs = (): Record<AggId, boolean> =>
    Object.fromEntries(AGG_IDS.map(agg => [agg, isActive(agg)])) as Record<AggId, boolean>

  const profiles = (): ReadonlyMap<string, ResolvedPiAiProviderProfile> => {
    const stamp = `${revision}:${Object.values(keysSnapshot).map(key => key === undefined ? '-' : 'x').join('')}:${JSON.stringify(prefs.current().modelChoices)}:${JSON.stringify(prefs.current().modelProviders)}:${prefs.current().enabledModels.join(',')}`
    if (memo?.stamp === stamp) return memo.map
    const selected = prefs.current().enabledModels
    const map = new Map<string, ResolvedPiAiProviderProfile>()
    for (const agg of AGG_IDS) {
      const routeModels: Model<Api>[] = []
      for (const model of catalog.current()) {
        if (model.category !== 'text') continue
        // В пикер идут только модели, отмеченные в настройках.
        if (!selected.includes(model.id)) continue
        const offers = visibleOffers(model.id).filter(offer => offer.agg === agg)
        if (offers.length === 0) continue
        const offer = selectedOffer(agg, model.id) ?? offers[0] as AggOffer
        routeModels.push(toPiModel(model, offer, agg, baseURLs()[agg], offer.prices))
      }
      map.set(routeOf(agg), buildSravniProfile({
        agg,
        baseURL: baseURLs()[agg],
        models: routeModels,
        keyRef: keyRefOf(agg),
        displayName: groupTitle(agg),
        retryPath: `${name}.retryPolicy`,
        catalogEntry: id => catalog.get(id),
        onPayload: (state, payload, entry) => onPayload(agg, state, payload, entry),
      }))
    }
    memo = { stamp, map }
    return map
  }
  let memo: { stamp: string; map: ReadonlyMap<string, ResolvedPiAiProviderProfile> } | undefined

  /**
   * Payload-хук: alias агрегатора, провайдер, уровень рассуждений.
   *
   * Уровень выключенного режима не удаляет `reasoning` из тела: без явного
   * флага гибридные апстримы включают размышления по умолчанию, поэтому
   * выключение передаётся флагом (см. `applyReasoning`).
   */
  const onPayload = (agg: AggId, state: { effort: string | undefined; modelId: string }, payload: Record<string, unknown>, entry: SravniModel): Record<string, unknown> => {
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
    const parsed = parseVariantId(prefs.choiceOf(entry.id))
    // Мультивыбор провайдеров: чипы приоритета из настроек.
    const chosen: string[] = []
    for (const id of prefs.providersOf(entry.id)) {
      const variant = parseVariantId(id)
      if (variant.provider === null || variant.agg !== agg) continue
      const provider = offer.providers.find(entry2 => entry2.name === variant.provider)
      if (provider === undefined || (only152fz() && !provider.fz152)) continue
      if (!chosen.includes(provider.name)) chosen.push(provider.name)
    }
    if (chosen.length === 0 && parsed.provider !== null && parsed.agg === agg) {
      // Наследие одиночного выбора (старые настройки): как список из одного.
      const provider = offer.providers.find(entry2 => entry2.name === parsed.provider)
      if (provider !== undefined && (!only152fz() || provider.fz152)) chosen.push(parsed.provider)
    }
    if (chosen.length === 0) {
      // Авто/Авто (кэш): автоматический подбор и фолбек разрешены.
      delete payload['provider']
    } else {
      // Порядок фолбека — по возрастанию цены: от дешёвого к дорогому.
      const providerCost = (name: string): number =>
        chatCost(offer.providers.find(entry2 => entry2.name === name)?.prices ?? offer.prices)
      chosen.sort((a, b) => providerCost(a) - providerCost(b))
      // 1 провайдер — фолбек запрещён; 2+ — фолбек строго в пределах выбранных,
      // от дешёвого к дорогому.
      payload['provider'] = { order: chosen, allow_fallbacks: false }
    }
    return payload
  }

  const adapter = new SravniAdapter({
    profiles,
    resolveApiKey: async (provider) => {
      const agg = (AGG_IDS.find(agg => routeOf(agg) === provider) ?? 'polza') as AggId
      const key = keysSnapshot[agg]
      if (key !== undefined) return key
      throw new LlmError(
        `${AGG_NAMES[agg]}: нет ключа ${config.aggregators[agg]?.apiKeyEnv.get() ?? CREDENTIAL_REFS[agg]}. Сохраните ключ в хранилище учётных данных harness.`,
        'MISSING_CREDENTIAL',
      )
    },
    auth: SRAVNI_AUTH,
    resolveAttachments: () => services.attachments,
    resolveImageAccess: () => undefined,
    onReplayDegrade: ({ model, reason }) => {
      ctx.logger.warn(`${LOG} история ${model}: replay недоступен, отправляю нейтральный контент (${reason})`)
    },
  }, {
    usage: (options: GenerateOptions, chunk: StreamChunk) => {
      if (chunk.type !== 'usage' || options.sessionId === undefined) return
      const agg = AGG_IDS.find(id => routeOf(id) === options.provider)
      const prices = agg === undefined ? undefined : priceSource(agg, options.model)
      spend.record(String(options.sessionId), options.model, prices, chunk.usage)
    },
  }, (model) => {
    const entry = catalog.get(model.id)
    if (entry === undefined) return undefined
    const description = describe(entry, bestPricesSync(entry))
    return description === '' ? undefined : { description }
  })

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

  ctx.effect(() => {
    void catalog.start()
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
        if (offer.prices.tok_cache === null) continue
        const cost = agentCost(offer.prices)
        if (best === undefined || cost < best.cost) best = { agg: offer.agg as AggId, model, cost }
      }
    }
    return best === undefined ? undefined : { agg: best.agg, model: best.model }
  }
  const cheapestForModel = (modelId: string): { agg: AggId; model: SravniModel } | undefined => {
    const entry = catalog.get(modelId)
    if (entry === undefined) return undefined
    const offers = visibleOffers(modelId)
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
    only152fz,
    sideModel,
    currentKeys,
    ready: () => prefs.ready(),
    enabled,
    baseURLs,
    saveKey,
    forgetKey,
    onChanged: () => { void refreshKeys(); modelsUpdated() },
    update: () => update,
    checkUpdates,
    currentVersion,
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
      if (!visibleOffers(modelId).some(offer => offer.agg === agg)) continue
      if (api.zeroBalance(agg)) continue
      return agg
    }
    return undefined
  }
  const failoverSeen = new WeakSet<object>()
  ctx.on('llm/stream', (options, next) => {
    const current = AGG_IDS.find(agg => routeOf(agg) === options.provider)
    if (current === undefined || failoverSeen.has(options) || !crossFallback()) return next()
    const alt = nextAgg(options.model, current)
    if (alt === undefined) return next()
    // Баланс основного агрегатора заведомо нулевой — сразу уходим к резервному.
    if (api.zeroBalance(current)) {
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
        const again = nextAgg(options.model, current)
        if (again === undefined) throw error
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
}
