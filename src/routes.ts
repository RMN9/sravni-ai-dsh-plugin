// HTTP API для клиентской части: /api/sravni/* как точные Fetch-маршруты ctx.connection
// (доверие Host/Origin и cookie-авторизацию владельца проверяет harness до нас).
import { AGG_IDS, chatCost, formatRub, trimSlash, variantsFor } from './catalog.ts'
import type { AggId, AggOffer, ModelVariant, Prices, SravniCatalogStore, SravniModel } from './catalog.ts'
import { displayName } from './provider.ts'
import { cacheHitRate } from './spend.ts'
import type { SessionSpend, SpendLedger } from './spend.ts'
import type { PrefsStore, SravniPrefs } from './prefs.ts'
import type { UpdateResult, UpdateStatus } from './update.ts'

export const API_PREFIX = '/api/sravni'
const MAX_BODY = 64 * 1024

export interface UpdateView {
  status: UpdateStatus
  /** Установленная версия плагина. */
  current: string
  /** Последняя доступная версия (только для status: available). */
  version: string | null
  /** Ссылка на страницу релиза (только для status: available). */
  url: string | null
  /** Пояснение для пользователя (ошибки сети и лимитов API). */
  message: string
}

export interface SravniRoute {
  path: string
  methods: ('GET' | 'POST')[]
  fetch: (request: Request) => Promise<Response>
}

export interface SravniApiDeps {
  catalog: SravniCatalogStore
  prefs: PrefsStore
  spend: SpendLedger
  only152fz: () => boolean
  sideModel: () => string
  /** Ключ каждого агрегатора из хранилища учётных данных; undefined — ключа нет. */
  currentKeys: () => Promise<Readonly<Record<AggId, string | undefined>>>
  /** Загрузка настроек из settings.json завершена (устраняет гонку на старте). */
  ready: () => Promise<void>
  /** Включён ли агрегатор в конфиге. */
  enabled: () => Readonly<Record<AggId, boolean>>
  baseURLs: () => Readonly<Record<AggId, string>>
  /** Настройки изменились: перечитать ключи и обновить список моделей в пикере. */
  onChanged?: () => void
  /** Записать принятый ключ в хранилище учётных данных harness (`ctx.credentials`). */
  saveKey: (agg: AggId, key: string) => Promise<void>
  /** Удалить ключ агрегатора из хранилища учётных данных. */
  forgetKey: (agg: AggId) => Promise<void>
  /** Снимок проверки обновлений (GitHub releases). */
  update: () => UpdateResult
  /** Перепроверить обновления (дедупликация одновременных проверок внутри). */
  checkUpdates: () => Promise<void>
  /** Установленная версия плагина (из package.json). */
  currentVersion: () => string
  log: (message: string) => void
}

export interface AggState {
  id: AggId
  name: string
  baseURL: string
  enabled: boolean
  /** Включён ли агрегатор в конфиге плагина (без учёта переключателя из UI). */
  configEnabled: boolean
  /** Переключатель агрегатора из UI; undefined — берётся configEnabled. */
  overridden: boolean
  keyPresent: boolean
  keyHint: string | null
  models: number
}

export interface CatalogRow {
  id: string
  name: string
  vendor: string
  context: number
  tools: boolean
  reasoning: boolean
  fz152: boolean
  /** Полные варианты выбора: авто-режимы и провайдеры с тарифами (клиент рисует выпадающий список). */
  variants: ModelVariant[]
  active: string
  /** Модель включена в пикер (пустой выбор в настройках — включены все). */
  enabled: boolean
}

/**
 * Одна цифра баланса агрегатора для компактной плашки в сайдбаре.
 *
 * `balanceRub` — в рублях, дробное число или null, если агрегатор не отдал
 * баланс. `ok` — агрегатор принял ключ и ответил: плашка показывает «—»
 * вместо суммы, когда сам ключ в порядке, но кошелька в ответе нет.
 */
export interface AggBalanceBrief {
  agg: AggId
  name: string
  ok: boolean
  balanceRub: number | null
}

export interface AggBalance {
  agg: AggId
  balance: { amount: number | null; available: number | null } | null
  key: { label: string | null; limit: number | null; remaining: number | null; reset: string | null; usageDaily: number | null; usageMonthly: number | null } | null
  /** 401/403 — ключ отклонён. */
  revoked: boolean
  /** Ключ принят агрегатором: есть данные аккаунта или `GET /models` ответил 200. */
  ok: boolean
  /** Чем именно подтверждён ключ: данными аккаунта или списком моделей. */
  verifiedBy: 'balance' | 'key' | 'models' | null
  errors: string[]
}

function num(value: unknown): number | null {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number.parseFloat(value) : Number.NaN
  return Number.isFinite(parsed) ? parsed : null
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null
}

function keyHint(key: string): string {
  return key.length <= 12 ? '••••' : `${key.slice(0, 4)}••••${key.slice(-4)}`
}

/**
 * Один маршрут на один точный pathname.
 *
 * Harness хранит точные Fetch-маршруты в Map по `route.path` и на повторную
 * регистрацию того же пути бросает `connection: exact Fetch route "…" is already
 * registered`; ошибка внутри `scope.effect` уносит и уже зарегистрированные
 * маршруты — клиент получает 404 на всё. Поэтому GET и POST одного пути
 * объединяются здесь в один маршрут с набором методов и диспетчеризацией по
 * `request.method` (так же, как `/api/polza/model-providers` у эталона Polza).
 */
export function mergeRoutes(routes: readonly SravniRoute[]): SravniRoute[] {
  const byPath = new Map<string, SravniRoute[]>()
  for (const route of routes) byPath.set(route.path, [...byPath.get(route.path) ?? [], route])
  return [...byPath].map(([path, group]) => {
    if (group.length === 1) return group[0] as SravniRoute
    const methods = [...new Set(group.flatMap(route => route.methods))]
    return {
      path,
      methods,
      fetch: async (request) => {
        const method = request.method.toUpperCase() as SravniRoute['methods'][number]
        const matched = group.find(route => route.methods.includes(method))
        // Harness проверяет метод до вызова, поэтому ветка — только страховка.
        return matched === undefined
          ? Response.json({ error: `Метод ${method} не поддерживается` }, { status: 405, headers: { 'cache-control': 'no-store' } })
          : matched.fetch(request)
      },
    }
  })
}

/**
 * Корень аккаунт-API агрегатора.
 *
 * Наш `baseURL` — это OpenAI-совместимый корень инференса (`…/api/v1`), а
 * эталон Polza держит в конфиге `…/api` и сам добавляет `/v1` для инференса.
 * Поэтому хвост версии отрезается: аккаунт живёт уровнем выше.
 */
function apiRoot(baseURL: string): string {
  return trimSlash(baseURL).replace(/\/v\d+$/u, '')
}

/**
 * Точные эндпоинты аккаунта, перенесённые из эталонов один-в-один:
 * - Polza (`account.ts`): `GET {root}/v2/balance` — кошелёк, `GET {root}/v1/key` — лимит ключа;
 * - RouterAI (`account.ts`): `GET {base}/credits` — баланс, `GET {base}/key` — ключ
 *   (у RouterAI `/v1` уже входит в base, отрезать его нельзя).
 */
export function accountUrls(agg: AggId, baseURL: string): string[] {
  const base = trimSlash(baseURL)
  if (agg === 'polza') {
    const root = apiRoot(base)
    return [`${root}/v2/balance`, `${root}/v1/key`]
  }
  return [`${base}/credits`, `${base}/key`]
}

/** `GET {base}/models` — 200 подтверждает ключ, когда данных аккаунта нет. */
export function modelsUrl(baseURL: string): string {
  return `${trimSlash(baseURL)}/models`
}

/**
 * Где список моделей защищён ключом и потому годится как подтверждение.
 *
 * Каталоги Polza и RouterAI публичные — `/v1/models` отдаёт 200 даже с мусорным
 * ключом, поэтому подтверждать ключ ими нельзя: иначе в хранилище попадёт
 * заведомо нерабочий ключ.
 */
const MODELS_CONFIRMS_KEY: Record<AggId, boolean> = { polza: false, routerai: false }

/** Подписи агрегаторов в интерфейсе: раздел настроек и плашка баланса пишут их одинаково. */
export const AGG_NAMES: Readonly<Record<AggId, string>> = { polza: 'Polza', routerai: 'RouterAI' }

/**
 * Сколько живёт результат проверки баланса. Плашка в сайдбаре обновляется
 * после каждого ответа в чате и по клику, поэтому сам HTTP-запрос к
 * агрегатору кэшируется: частые перерисовки не превращаются в шквал вызовов
 * аккаунт-API (у агрегаторов есть собственные лимиты).
 */
export const BALANCE_CACHE_MS = 60_000

const authHeaders = (apiKey: string) => ({ authorization: `Bearer ${apiKey}`, accept: 'application/json' })

/** Короткая подпись эндпоинта для сообщений: `/api/v2/balance`. */
function urlLabel(url: string): string {
  try {
    return new URL(url).pathname
  } catch {
    return url
  }
}

/** Проверка баланса и лимита ключа агрегатора без авторизации в ЛК. */
export async function fetchAggBalance(agg: AggId, baseURL: string, apiKey: string): Promise<AggBalance> {
  const errors: string[] = []
  let revoked = false
  let balance: AggBalance['balance'] = null
  let key: AggBalance['key'] = null
  await Promise.all(accountUrls(agg, baseURL).map(async (url) => {
    try {
      const response = await fetch(url, {
        headers: authHeaders(apiKey),
        signal: AbortSignal.timeout(12_000),
      })
      if (response.status === 401 || response.status === 403) revoked = true
      if (!response.ok) {
        errors.push(`${urlLabel(url)}: HTTP ${response.status}`)
        return
      }
      const body: unknown = await response.json().catch(() => null)
      const data = body !== null && typeof body === 'object'
        ? (body as Record<string, unknown>)['data'] ?? body
        : {}
      const raw = data !== null && typeof data === 'object' ? data as Record<string, unknown> : {}
      const amount = num(raw['amount']) ?? num(raw['credits']) ?? num(raw['total_credits']) ?? num(raw['total_grants'])
      const available = num(raw['available'])
      if (balance === null && (amount !== null || available !== null)) balance = { amount, available }
      const limit = num(raw['limit']) ?? num(raw['hard_limit_usd'])
      const remaining = num(raw['limit_remaining']) ?? num(raw['remaining'])
      const usageDaily = num(raw['usage_daily']) ?? num(raw['usage'])
      const usageMonthly = num(raw['usage_monthly'])
      // Polza называет ключ `label`, RouterAI — `name`.
      const label = str(raw['label']) ?? str(raw['name'])
      if (key === null && (limit !== null || remaining !== null || usageDaily !== null || label !== null)) {
        key = {
          label,
          limit,
          remaining,
          reset: str(raw['limit_reset']) ?? str(raw['reset']),
          usageDaily,
          usageMonthly,
        }
      }
    } catch (error) {
      errors.push(`${urlLabel(url)}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }))

  if (revoked) return { agg, ok: false, balance, key, revoked: true, verifiedBy: null, errors }

  let verifiedBy: AggBalance['verifiedBy'] = balance !== null ? 'balance' : key !== null ? 'key' : null
  // Публичные каталоги Polza/RouterAI ключ списком моделей не подтверждают:
  // там 200 ничего не доказывает.
  if (verifiedBy === null && MODELS_CONFIRMS_KEY[agg]) {
    const url = modelsUrl(baseURL)
    try {
      const response = await fetch(url, { headers: authHeaders(apiKey), signal: AbortSignal.timeout(12_000) })
      if (response.ok) verifiedBy = 'models'
      else {
        if (response.status === 401 || response.status === 403) revoked = true
        errors.push(`${urlLabel(url)}: HTTP ${response.status}`)
      }
    } catch (error) {
      errors.push(`${urlLabel(url)}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  return { agg, ok: verifiedBy !== null, balance, key, revoked, verifiedBy, errors }
}

export class SravniApi {
  constructor(private readonly deps: SravniApiDeps) {}

  /** Последний известный баланс каждого агрегатора и время проверки (см. `BALANCE_CACHE_MS`). */
  private readonly balances = new Map<AggId, { at: number; entry: AggBalanceBrief }>()
  /** Проверки в полёте: одновременные запросы делят одно обращение к агрегатору. */
  private readonly balanceChecks = new Map<AggId, Promise<AggBalanceBrief>>()

  /**
   * Балансы активных агрегаторов: включён и есть сохранённый ключ.
   *
   * Значения берутся из кэша, если он моложе `BALANCE_CACHE_MS`, иначе
   * запрашиваются тем же `fetchAggBalance`, что и `POST /balance-check`.
   * Недоступность одного агрегатора не ломает ответ: у него `ok: false`.
   * @param force - перепроверить вопреки кэшу (клик по плашке).
   */
  async balancesOf(force = false): Promise<AggBalanceBrief[]> {
    const { active, keys } = await this.activeAggs()
    const baseURLs = this.deps.baseURLs()
    const now = Date.now()
    const entries: AggBalanceBrief[] = []
    for (const agg of AGG_IDS) {
      const key = keys[agg]
      if (!active[agg] || key === undefined) {
        this.balances.delete(agg)
        continue
      }
      const cached = this.balances.get(agg)
      if (!force && cached !== undefined && now - cached.at < BALANCE_CACHE_MS) {
        entries.push(cached.entry)
        continue
      }
      entries.push(await this.balanceOf(agg, baseURLs[agg], key))
    }
    return entries
  }

  /**
   * Известен ли агрегатору нулевой/отрицательный баланс по последней проверке
   * (кэш аккаунт-API): сигнал для прозрачного фолбека на следующий агрегатор.
   */
  zeroBalance(agg: AggId): boolean {
    const cached = this.balances.get(agg)
    return cached !== undefined && cached.entry.ok && cached.entry.balanceRub !== null && cached.entry.balanceRub <= 0
  }

  /** Одна проверка баланса агрегатора с дедупликацией одновременных обращений. */
  private balanceOf(agg: AggId, baseURL: string, key: string): Promise<AggBalanceBrief> {
    const pending = this.balanceChecks.get(agg)
    if (pending !== undefined) return pending
    const check = fetchAggBalance(agg, baseURL, key).then(
      (result) => {
        const entry: AggBalanceBrief = {
          agg,
          name: AGG_NAMES[agg],
          ok: result.ok,
          balanceRub: result.balance === null ? null : result.balance.amount ?? result.balance.available,
        }
        this.balances.set(agg, { at: Date.now(), entry })
        return entry
      },
      (error: unknown) => {
        // Сетевой сбой — не факт о балансе: кэш не трогаем, плашке отдаём сбой.
        this.deps.log(`баланс ${agg}: ${error instanceof Error ? error.message : String(error)}`)
        return { agg, name: AGG_NAMES[agg], ok: false, balanceRub: null } satisfies AggBalanceBrief
      },
    ).finally(() => { this.balanceChecks.delete(agg) })
    this.balanceChecks.set(agg, check)
    return check
  }

  private async activeAggs(): Promise<{ active: Readonly<Record<AggId, boolean>>; keys: Readonly<Record<AggId, string | undefined>> }> {
    const keys = await this.deps.currentKeys()
    const enabled = this.enabledAggs()
    const active = Object.fromEntries(AGG_IDS.map(agg => [agg, enabled[agg] && keys[agg] !== undefined])) as Record<AggId, boolean>
    return { active, keys }
  }

  /** Агрегаторы, включённые в конфиге (без учёта ключа). */
  private enabledAggs(): Record<AggId, boolean> {
    return { ...this.deps.enabled() }
  }

  /** Офферы модели, видимые при текущих настройках (активный агрегатор, 152-ФЗ). */
  private async visibleOffers(modelId: string): Promise<{ offers: readonly AggOffer[]; active: Readonly<Record<AggId, boolean>> }> {
    const { active } = await this.activeAggs()
    const only152fz = this.deps.only152fz()
    const offers = this.deps.catalog.offersOf(modelId).filter(offer => {
      if (!active[offer.agg as AggId]) return false
      return only152fz ? offer.fz152 : true
    })
    return { offers, active }
  }

  /** Минимальные цены модели по всем видимым офферам. */
  private async bestPrices(model: SravniModel): Promise<Prices | undefined> {
    const { offers } = await this.visibleOffers(model.id)
    let best: Prices | undefined
    let bestCost = Number.POSITIVE_INFINITY
    for (const offer of offers) {
      const cost = chatCost(offer.prices)
      if (cost < bestCost) {
        best = offer.prices
        bestCost = cost
      }
    }
    return best
  }

  async state(): Promise<{ aggregators: AggState[]; prefs: SravniPrefs; only152fz: boolean; sideModel: string; update: UpdateView }> {
    await this.deps.ready()
    const { active, keys } = await this.activeAggs()
    const baseURLs = this.deps.baseURLs()
    const prefAggs = this.deps.prefs.current().aggregators
    // Агрегатор, убранный из выгрузки sravni-ai.ru (нет ни одного оффера в
    // актуальном каталоге), автоматически скрывается из раздела настроек.
    const inCatalog = (agg: AggId): boolean => this.deps.catalog.current()
      .some(model => this.deps.catalog.offersOf(model.id).some(offer => offer.agg === agg))
    const aggregators: AggState[] = AGG_IDS.filter(inCatalog).map(agg => ({
      id: agg,
      name: AGG_NAMES[agg],
      baseURL: baseURLs[agg],
      enabled: active[agg],
      configEnabled: this.enabledAggs()[agg],
      overridden: typeof prefAggs[agg] === 'boolean',
      keyPresent: keys[agg] !== undefined,
      keyHint: keys[agg] === undefined ? null : keyHint(keys[agg] as string),
      models: this.deps.catalog.current().filter(model => model.category === 'text'
        && this.deps.catalog.offersOf(model.id).some(offer => offer.agg === agg && (!this.deps.only152fz() || offer.fz152))).length,
    }))
    const update = this.deps.update()
    return {
      aggregators,
      prefs: this.deps.prefs.current(),
      only152fz: this.deps.only152fz(),
      sideModel: this.deps.sideModel(),
      update: {
        status: update.status,
        current: this.deps.currentVersion(),
        version: 'version' in update ? update.version : null,
        url: 'url' in update ? update.url : null,
        message: update.message,
      },
    }
  }

  async catalogRows(): Promise<CatalogRow[]> {
    await this.deps.ready()
    await this.deps.catalog.refresh()
    const { active } = await this.activeAggs()
    const only152fz = this.deps.only152fz()
    const selected = this.deps.prefs.current().enabledModels
    return this.deps.catalog.current().filter(model => model.category === 'text').map(model => {
      const variants = variantsFor(model.id, this.deps.catalog.offersOf(model.id), active, only152fz)
      const chosen = this.deps.prefs.choiceOf(model.id)
      return {
        id: model.id,
        name: displayName(model),
        vendor: model.vendor,
        context: model.context,
        tools: model.tools,
        reasoning: model.reasoning,
        fz152: variants.length > 0 && this.deps.catalog.offersOf(model.id).every(offer => offer.fz152),
        variants,
        active: variants.some(variant => variant.id === chosen) ? chosen : variants[0]?.id ?? '',
        enabled: selected.includes(model.id),
      }
    }).filter(row => row.variants.length > 0)
  }

  /** Статус каталога: дата последнего удачного обновления и последняя ошибка. */
  catalogStatus(): { fetchedAt: string | null; error: string | null } {
    const at = this.deps.catalog.revision()
    return {
      fetchedAt: at > 0 ? new Date(at).toISOString() : null,
      error: this.deps.catalog.error(),
    }
  }

  spendOf(sessionId: string): (SessionSpend & { cacheHitRate: number | null }) | null {
    const spend = this.deps.spend.get(sessionId)
    return spend === undefined ? null : { ...spend, cacheHitRate: cacheHitRate(spend.tokens) }
  }

  routes(): SravniRoute[] {
    const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } })
    const guard = (fn: (request: Request) => Promise<Response>) => async (request: Request) => {
      try { return await fn(request) } catch (error) { return json({ error: error instanceof Error ? error.message : String(error) }, 400) }
    }
    const body = async (request: Request): Promise<Record<string, unknown>> => {
      const text = await request.text()
      if (text.length > MAX_BODY) throw new Error('тело запроса слишком большое')
      return text.length === 0 ? {} : JSON.parse(text) as Record<string, unknown>
    }

    /** POST /state: выбор варианта модели или опции раздела настроек. */
    const saveState = async (request: Request): Promise<Response> => {
      const raw = await body(request)
      const model = typeof raw['model'] === 'string' ? raw['model'] : ''
      const choice = typeof raw['choice'] === 'string' ? raw['choice'] : null
      // Мультивыбор провайдеров модели: список `<agg>:<provider>` (пустой — «Авто»).
      if (Array.isArray(raw['providers']) && model !== '') {
        const providers = (raw['providers'] as unknown[]).flatMap(id => (typeof id === 'string' ? [id] : []))
        const prefs = await this.deps.prefs.setProviders(model, providers)
        this.deps.onChanged?.()
        return json({ prefs })
      }
      if (model !== '') {
        if (choice !== null && choice !== 'auto:agent' && choice !== 'auto:chat' && !/^(polza|routerai):.+$/u.test(choice)) {
          return json({ error: 'Неизвестный вариант выбора' }, 400)
        }
        const prefs = await this.deps.prefs.setChoice(model, choice)
        this.deps.onChanged?.()
        return json({ prefs })
      }
      // Опции раздела настроек: 152-ФЗ, служебная модель, переключатели и
      // приоритет агрегаторов, фолбек при нулевом балансе, набор моделей.
      const patch: {
        only152fz?: boolean
        sideModel?: string | null
        aggregators?: Partial<Record<AggId, boolean>>
        aggPriority?: string[]
        crossAggFallback?: boolean
        enabledModels?: string[]
      } = {}
      if (typeof raw['only152fz'] === 'boolean') patch.only152fz = raw['only152fz']
      if (typeof raw['sideModel'] === 'string' || raw['sideModel'] === null) patch.sideModel = raw['sideModel'] as string | null
      if (typeof raw['crossAggFallback'] === 'boolean') patch.crossAggFallback = raw['crossAggFallback']
      if (Array.isArray(raw['aggPriority'])) {
        patch.aggPriority = (raw['aggPriority'] as unknown[]).flatMap(agg => (typeof agg === 'string' ? [agg] : []))
      }
      if (raw['aggregators'] !== null && typeof raw['aggregators'] === 'object') {
        const rawAggs = raw['aggregators'] as Record<string, unknown>
        const entries = AGG_IDS.flatMap(agg => (typeof rawAggs[agg] === 'boolean' ? [[agg, rawAggs[agg] as boolean] as const] : []))
        if (entries.length > 0) patch.aggregators = Object.fromEntries(entries)
      }
      if (Array.isArray(raw['enabledModels'])) {
        patch.enabledModels = (raw['enabledModels'] as unknown[]).flatMap(id => (typeof id === 'string' && id !== '' ? [id] : []))
      }
      if (Object.keys(patch).length === 0) return json({ error: 'Ожидался выбор модели или опция настроек' }, 400)
      const prefs = await this.deps.prefs.setOptions(patch)
      this.deps.onChanged?.()
      return json({ prefs })
    }

    return mergeRoutes([
      { path: `${API_PREFIX}/state`, methods: ['GET', 'POST'], fetch: guard(async request => (
        request.method === 'POST' ? saveState(request) : json(await this.state())
      )) },
      { path: `${API_PREFIX}/spend`, methods: ['GET'], fetch: guard(async request => json({ spend: this.spendOf(new URL(request.url).searchParams.get('session') ?? '') })) },
      // Компактная плашка баланса в сайдбаре: только активные агрегаторы с
      // сохранённым ключом. `?refresh=1` — клик по плашке вопреки кэшу.
      { path: `${API_PREFIX}/balances`, methods: ['GET'], fetch: guard(async request => {
        const force = new URL(request.url).searchParams.get('refresh') === '1'
        return json({ balances: await this.balancesOf(force) })
      }) },
      { path: `${API_PREFIX}/catalog`, methods: ['GET'], fetch: guard(async () => {
        const models = await this.catalogRows()
        const error = models.length === 0 ? this.deps.catalog.error() : null
        return json({ models, error })
      }) },
      // Статус каталога: дата последнего обновления и ошибка — для строки рядом с кнопкой.
      { path: `${API_PREFIX}/catalog-status`, methods: ['GET'], fetch: guard(async () => json(this.catalogStatus())) },
      // Форс-обновление каталога с sravni-ai.ru: игнорирует TTL кэша и ждёт сеть.
      { path: `${API_PREFIX}/catalog-refresh`, methods: ['POST'], fetch: guard(async () => {
        await this.deps.catalog.refresh(true)
        return json(this.catalogStatus())
      }) },
      // Проверка обновлений: последний релиз GitHub.
      { path: `${API_PREFIX}/updates-check`, methods: ['POST'], fetch: guard(async () => {
        await this.deps.checkUpdates()
        const update = this.deps.update()
        return json({
          status: update.status,
          version: 'version' in update ? update.version : null,
          url: 'url' in update ? update.url : null,
          message: update.message,
        })
      }) },
      { path: `${API_PREFIX}/balance-check`, methods: ['POST'], fetch: guard(async request => {
        const raw = await body(request)
        const agg = typeof raw['agg'] === 'string' && (AGG_IDS as readonly string[]).includes(raw['agg']) ? raw['agg'] as AggId : null
        const key = typeof raw['key'] === 'string' ? raw['key'].trim() : ''
        if (agg === null) return json({ error: 'Ожидался агрегатор polza или routerai' }, 400)
        if (key === '') return json({ error: 'Ожидался непустой ключ' }, 400)
        const baseURL = this.deps.baseURLs()[agg]
        const result = await fetchAggBalance(agg, baseURL, key)
        // Ключ принят (есть баланс/лимит либо 200 от /models) — сразу пишем его
        // в хранилище учётных данных harness, как это делают Polza и RouterAI.
        let saved = false
        let saveError: string | null = null
        if (result.ok) {
          try {
            await this.deps.saveKey(agg, key)
            saved = true
            // Принятый ключ — сигнал включить агрегатор, если пользователь не
            // выключал его сам: по умолчанию до ключа агрегатор выключен.
            await this.deps.prefs.setOptions({ aggregators: { [agg]: true } })
            this.deps.onChanged?.()
          } catch (error) {
            saveError = error instanceof Error ? error.message : String(error)
          }
        }
        const verdict = result.verifiedBy === null ? 'не принят' : `принят (${result.verifiedBy})`
        this.deps.log(`ключ ${agg}: ${verdict}${saved ? ', сохранён' : ''}${saveError === null ? '' : `, не сохранён: ${saveError}`}`
          + (result.errors.length === 0 ? '' : ` · ${result.errors.join('; ')}`))
        return json({
          agg,
          ok: result.ok,
          revoked: result.revoked,
          verifiedBy: result.verifiedBy,
          saved,
          saveError,
          balance: result.balance === null ? null
            : { amount: result.balance.amount, available: result.balance.available, amountRub: result.balance.amount === null ? null : formatRub(result.balance.amount) },
          key: result.key === null ? null
            : { ...result.key, limitRub: result.key.limit === null ? null : formatRub(result.key.limit), remainingRub: result.key.remaining === null ? null : formatRub(result.key.remaining) },
          errors: result.errors,
        })
      }) },
      { path: `${API_PREFIX}/key-remove`, methods: ['POST'], fetch: guard(async request => {
        const raw = await body(request)
        const agg = typeof raw['agg'] === 'string' && (AGG_IDS as readonly string[]).includes(raw['agg']) ? raw['agg'] as AggId : null
        if (agg === null) return json({ error: 'Ожидался агрегатор polza или routerai' }, 400)
        await this.deps.forgetKey(agg)
        this.deps.log(`ключ ${agg}: удалён из хранилища учётных данных`)
        return json({ agg, ok: true })
      }) },
    ])
  }
}
