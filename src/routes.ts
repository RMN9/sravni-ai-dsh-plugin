// HTTP API для клиентской части: /api/sravni/* как точные Fetch-маршруты ctx.connection
// (доверие Host/Origin и cookie-авторизацию владельца проверяет harness до нас).
import { acceptsImage, AGG_IDS, AGG_NAMES, chatCost, formatRub, parseVariantId, probeFloorRub, tokenBilled, trimSlash, variantsFor } from './catalog.ts'
import type { AggId, AggOffer, ModelVariant, Prices, SravniCatalogStore, SravniModel } from './catalog.ts'
import { displayName } from './provider.ts'
import { guardAction, providerName } from './guard.ts'
import type { GuardAction, GuardReason } from './guard.ts'
import { parseProbeFeatures, probeCostEstimate, probeProvider, PROBE_FEATURES } from './probe.ts'
import type { ProbeFeature } from './probe.ts'
import { deleteSessionArtifact, diagnoseAllSessions, diagnoseSessionFile, repairSessionFile, sessionsRoot } from './session-repair.ts'
import type { DeleteResult, RepairResult, SessionDiagnosis } from './session-repair.ts'
import { cacheHitRate } from './spend.ts'
import type { SessionSpend, SpendLedger, TurnSummary } from './spend.ts'
import type { PrefsStore, SravniPrefs } from './prefs.ts'
import type { UpdateResult, UpdateStatus } from './update.ts'
import type { CompactionConfigView, CompactConfigPatch, PrunerConfigPatch, CordisConfigHostDeps } from './cordis-config-host.ts'
import type { BillingFacts, LastGeneration, PriceAlert } from './billing.ts'

export const API_PREFIX = '/api/sravni'
const MAX_BODY = 64 * 1024

/** Жёсткие пути в одну точку: без импорта `node:path` в браузерных сборках. */
const pathResolve = (target: string): string => {
  // На Windows нормализуем обратные слеши и раскрываем относительный путь
  // от рабочего каталога; на POSIX — просто абсолютный путь.
  const normalized = target.replace(/\\/gu, '/')
  if (/^[A-Za-z]:\//u.test(normalized) || normalized.startsWith('/')) return normalized
  return `${(process.cwd()).replace(/\\/gu, '/')}/${normalized}`
}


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
  sideModel: () => string
  /** Ключ каждого агрегатора из хранилища учётных данных; undefined — ключа нет. */
  currentKeys: () => Promise<Readonly<Record<AggId, string | undefined>>>
  /** Загрузка настроек из settings.json завершена (устраняет гонку на старте). */
  ready: () => Promise<void>
  /** Включён ли агрегатор в конфиге. */
  enabled: () => Readonly<Record<AggId, boolean>>
  /** Модели, отмеченные для пикера (см. `PrefsStore` и `config.selectedModels`). */
  enabledModels: () => readonly string[]
  /**
   * Верхняя цена за 1М входных токенов, при которой провайдер ещё проверяется
   * пробным запросом. Дороже — проверку пропускаем, чтобы не тратить деньги.
   */
  probeMaxInputPriceRub: number
  /**
   * Предохранитель одной проверки: если расчётная стоимость всех пробных
   * запросов выше этой суммы (₽), они не отправляются.
   */
  probeMaxTotalRub: number
  /** Фактические цены из истории генераций и порог предупреждения о скачке. */
  billing: BillingFacts
  /** Блокировка сессии стоп-краном (фактический провайдер не тот, что выбран). */
  sessionBlock?: (sessionId: string) => {
    message: string
    actual: string
      expected: string
      at: number
      /** `notice` — работа не прервана: показываем подмену, но не блокируем. */
      kind: 'stop' | 'hold' | 'notice'
      /** Причина остановки в разобранном виде — её показывает поповер калькулятора. */
      reason?: GuardReason
    /** Сколько раз остановку снимали кнопкой: `>0` — следующий вызов пропущен. */
    confirmations?: number
  } | undefined
  /**
   * Снять остановку по решению человека (кнопка «Продолжить» в поповере).
   *
   * Возвращает, что было снято, либо `null` — если снимать нечего (остановки нет
   * или она относится к прошлому ходу).
   */
    confirmBlock?: (sessionId: string, action: GuardAction) => { kind: 'stop' | 'hold' | 'notice'; action: GuardAction } | null
    priceGuardTolerancePercent: number
    /**
     * Порог копеечности стоп-крана, ₽. Показывается в поповере расхода, чтобы
     * было понятно, почему подмена не остановила работу. `0` — останавливать всегда.
     */
    cheapStepRub?: number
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
  /** Снимок секций сжатия/очистки из cordis.patch.yml профиля (для раздела настроек). */
  compactionConfig?: () => Promise<CompactionConfigView>
  /** Применить правку секции «Компакт» к cordis.patch.yml. */
  applyCompactConfig?: (patch: CompactConfigPatch, deps: CordisConfigHostDeps) => Promise<{ view: CompactionConfigView; restart: boolean; changed: boolean; backup: string | null }>
  /** Применить правку секции «Прюнер» к cordis.patch.yml. */
  applyPrunerConfig?: (patch: PrunerConfigPatch, deps: CordisConfigHostDeps) => Promise<{ view: CompactionConfigView; restart: boolean; changed: boolean; backup: string | null }>
  /** Домашний каталог DSH (`~/.dsh`): под ним лежит `sessions/`. */
  dshHome?: string
  /** Открытые/активные сейчас сессии: их файлы трогать нельзя (ремонт и удаление). */
  activeSessions?: () => ReadonlySet<string>
  /** Куда класть бэкапы при удалении сессий (вне `sessions/`). */
  backupsRoot?: string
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
  /** Модель принимает изображения на вход (`in_mod` каталога) — можно вкладывать скриншоты. */
  vision: boolean
  /**
   * Можно ли проверять возможности модели пробным запросом. Запрещено для
   * генеративных медиа и любой нетокенной тарификации: пробный вызов там стоит
   * как полноценный (за изображение/секунду/запрос).
   */
  probeable: boolean
  /** Почему проверка недоступна (для подсказки в интерфейсе). */
  probeBlocked: string | null
  /** Модальности модели: какие возможности имеет смысл проверять. */
  hasImage: boolean
  hasAudio: boolean
  hasVideo: boolean
  /** Полные варианты выбора: авто-режимы и провайдеры с тарифами (клиент рисует выпадающий список). */
  variants: ModelVariant[]
  /**
   * Результаты пользовательских проверок провайдеров, ключ — `id` варианта
   * (`<agg>:<provider>`). Показывают, что апстрим реально принимает `tools` и
   * изображения; заполняется кнопкой «Проверить» в настройках.
   */
  caps: Record<string, { ping?: boolean; at: number }>
  active: string
  /**
   * Модель включена в пикер. Пустой список в настройках означает «ни одна не
   * отмечена»; до первого сохранения настроек набор берётся из конфига.
   */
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
  /**
   * Прямой маршрут Google AI: оплата идёт по ключу Google, рубли не
   * считаются. Поле есть только у него и сообщает режим ключа — бесплатный
   * уровень (лимиты запросов) или платный.
   */
  freeTier?: boolean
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
 * Можно ли проверять модель пробным запросом.
 *
 * Запрет для всего, что тарифицируется не за токены или отдаёт не 100% текст:
 * генеративные медиа, аудио/видео и per-request модели берут деньги за
 * результат/запрос независимо от объёма, поэтому тестовый вызов стоил бы
 * полных денег и ничего не сказал бы о приёме инструментов или картинок.
 * @param model - модель каталога.
 * @param offer - оффер агрегатора, по которому смотрим маршрут и тариф.
 */
export function probeGate(model: SravniModel, offer: AggOffer | undefined): { probeable: boolean; probeBlocked: string | null } {
  if (model.category !== 'text') {
    return { probeable: false, probeBlocked: `категория «${model.category}»: медиа тарифицируется за результат — пробный запрос стоит как полноценный` }
  }
  const out = model.out_mod.filter(item => item !== '')
  if (out.length > 0 && (out.length !== 1 || out[0] !== 'text')) {
    return { probeable: false, probeBlocked: `на выходе ${out.join('/')}: медиа тарифицируется за результат — пробный запрос стоит как полноценный` }
  }
  if (offer !== undefined && offer.api_route !== '' && !/\/chat\/completions$/u.test(offer.api_route)) {
    return { probeable: false, probeBlocked: `маршрут ${offer.api_route}: не чат-запрос` }
  }
  if (offer !== undefined && (offer.prices.tok_in === null || offer.prices.tok_out === null)) {
    return { probeable: false, probeBlocked: 'в каталоге нет цены за токены — стоимость проверки не посчитать' }
  }
  return { probeable: true, probeBlocked: null }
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
 * Точные эндпоинты аккаунта (устаревший `/v1/balance` у Polza больше не используется):
 * - Polza: `GET {root}/v2/balance` — кошелёк, `GET {root}/v1/key` — лимит ключа;
 * - RouterAI (`account.ts`): `GET {base}/credits` — баланс, `GET {base}/key` — ключ
 *   (у RouterAI `/v1` уже входит в base, отрезать его нельзя).
 */
export function accountUrls(agg: AggId, baseURL: string): string[] {
  const base = trimSlash(baseURL)
  // У Google AI Studio нет аккаунт-API: баланс не отдаётся, ключ
  // подтверждается только списком моделей (см. `MODELS_CONFIRMS_KEY`).
  if (agg === 'google') return []
  if (agg === 'polza') {
    const root = apiRoot(base)
    return [`${root}/v2/balance`, `${root}/v1/key`]
  }
  return [`${base}/credits`, `${base}/key`]
}

/**
 * Какой из `accountUrls` — балансовый. Деньги берём ТОЛЬКО отсюда: второй
 * эндпоинт (/v1/key у Polza, /key у RouterAI) про ключ и может вернуть свои
 * `amount`/`available` (лимит/остаток). Раньше гонка `Promise.all` + Condition
 * `if (balance === null)` позволяла быстрому ключевому ответу подсунуть эти
 * цифры в плашку — баланс «отставал» от кабинета и занижался.
 */
function balanceUrl(agg: AggId, baseURL: string): string {
  return accountUrls(agg, baseURL)[0] ?? ''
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
const MODELS_CONFIRMS_KEY: Record<AggId, boolean> = { polza: false, routerai: false, google: true }

/** Подписи агрегаторов в интерфейсе: единый источник — каталог. */
export { AGG_NAMES } from './catalog.ts'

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
      // Только балансовый эндпоинт задаёт деньги; если он упал — прочерк,
      // а не число из ответа про ключ.
      if (url === balanceUrl(agg, baseURL) && (amount !== null || available !== null)) balance = { amount, available }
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
      // Нативный Gemini API принимает API-key в x-goog-api-key; OpenAI-совместимый
      // шлюз принимал Bearer. OAuth-токены в плагин не попадают — только ключи AI Studio.
      const headers = agg === 'google' ? { ...authHeaders(apiKey), 'x-goog-api-key': apiKey } : authHeaders(apiKey)
      const response = await fetch(url, { headers, signal: AbortSignal.timeout(12_000) })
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
      // У прямого маршрута Google рублёвого баланса нет: в плашку он попадает
      // только как «ключ есть» — без суммы и без запроса в сеть.
      if (agg === 'google') {
        entries.push({ agg, name: AGG_NAMES[agg], ok: true, balanceRub: null, freeTier: this.deps.prefs.current().googleFreeTier })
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

  /** Офферы модели, видимые при текущих настройках (активный агрегатор). */
  private async visibleOffers(modelId: string): Promise<{ offers: readonly AggOffer[]; active: Readonly<Record<AggId, boolean>> }> {
    const { active } = await this.activeAggs()
    const offers = this.deps.catalog.offersOf(modelId).filter(offer => active[offer.agg as AggId] === true)
    return { offers, active }
  }

  /**
   * Выбор провайдера, который действительно относится к этой модели.
   *
   * У разных `id` каталога бывает одинаковое имя (`DeepSeek V4.1 Flash
   * 1214`), поэтому сохранённый `<agg>:<provider>` другой модели нельзя
   * показывать как активный выбор здесь: в сессии он выглядит как чужой
   * агрегатор, которого пользователь не выбирал.
   */
  private ownedChoice(id: string, offer: AggOffer | undefined): string {
    if (offer === undefined) return ''
    for (const variant of this.deps.prefs.providersOf(id)) {
      const parsed = parseVariantId(variant)
      if (parsed.agg !== offer.agg || parsed.provider === null) continue
      if (offer.providers.some(provider => provider.name === parsed.provider)) return variant
    }
    const parsed = parseVariantId(this.deps.prefs.choiceOf(id))
    if (parsed.agg === offer.agg && parsed.provider !== null
      && offer.providers.some(provider => provider.name === parsed.provider)) return this.deps.prefs.choiceOf(id)
    return offer.agg === 'google' ? `google:${offer.providers[0]?.name ?? ''}` : ''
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

  async state(): Promise<{
    aggregators: AggState[]
    prefs: SravniPrefs
    sideModel: string
    /** Действующие предохранители проверки возможностей (prefs или конфиг плагина). */
    probeLimits: { totalRub: number; maxInputPriceRub: number }
    update: UpdateView
  }> {
    await this.deps.ready()
    const { active, keys } = await this.activeAggs()
    const baseURLs = this.deps.baseURLs()
    const prefAggs = this.deps.prefs.current().aggregators
    // Агрегатор, убранный из выгрузки sravni-ai.ru (нет ни одного оффера в
    // актуальном каталоге), автоматически скрывается из раздела настроек.
    const inCatalog = (agg: AggId): boolean => this.deps.catalog.current()
      .some(model => this.deps.catalog.offersOf(model.id).some(offer => offer.agg === agg))
    // Прямой маршрут Google AI не зависит от выгрузки офферов: его офферы
    // строятся из каталога моделей, поэтому он виден всегда.
    const aggregators: AggState[] = AGG_IDS.filter(agg => agg === 'google' || inCatalog(agg)).map(agg => ({
      id: agg,
      name: AGG_NAMES[agg],
      baseURL: baseURLs[agg],
      enabled: active[agg],
      configEnabled: this.enabledAggs()[agg],
      overridden: typeof prefAggs[agg] === 'boolean',
      keyPresent: keys[agg] !== undefined,
      keyHint: keys[agg] === undefined ? null : keyHint(keys[agg] as string),
      models: this.deps.catalog.current().filter(model => model.category === 'text'
        && this.deps.catalog.offersOf(model.id).some(offer => offer.agg === agg)).length,
    }))
    const update = this.deps.update()
    return {
      aggregators,
      prefs: this.deps.prefs.current(),
      sideModel: this.deps.sideModel(),
      probeLimits: this.probeLimits(),
      ...this.deps.compactionConfig === undefined ? {} : { compaction: await this.deps.compactionConfig() },
      update: {
        status: update.status,
        current: this.deps.currentVersion(),
        version: 'version' in update ? update.version : null,
        url: 'url' in update ? update.url : null,
        message: update.message,
      },
    }
  }

  /** Действующие предохранители проверки: значение из настроек сильнее конфига плагина. */
  private probeLimits(): { totalRub: number; maxInputPriceRub: number } {
    const prefs = this.deps.prefs.current()
    return {
      totalRub: prefs.probeMaxTotalRub ?? this.deps.probeMaxTotalRub,
      maxInputPriceRub: prefs.probeMaxInputPriceRub ?? this.deps.probeMaxInputPriceRub,
    }
  }

  async catalogRows(): Promise<CatalogRow[]> {
    await this.deps.ready()
    await this.deps.catalog.refresh()
    // Только включённость агрегатора, без требования ключа — так же, как в
    // списке моделей для пикера сессии (0.3.0): ключ проверяется при запросе,
    // а модели и тарифы видны сразу после включения агрегатора.
    const active = { ...this.deps.enabled() }
    const selected = this.deps.enabledModels()
    return this.deps.catalog.current().filter(model => model.category === 'text').map(model => {
      const modelOffers = this.deps.catalog.offersOf(model.id)
      const variants = variantsFor(model.id, modelOffers, active)
      // Владельца проверяем по офферу, для которого вариант реально существует:
      // иначе чужая запись с другим `id`, но тем же отображаемым именем
      // останется «активной» и покажется в сессии как выбор другого агрегатора.
      const savedChoice = this.deps.prefs.choiceOf(model.id)
      const savedVariant = variants.find(variant => variant.id === savedChoice)
      const chosen = this.ownedChoice(model.id, modelOffers.find(offer => offer.agg === savedVariant?.agg)
        ?? modelOffers.find(offer => offer.agg !== 'google'))
      const caps: CatalogRow['caps'] = {}
      for (const variant of variants) {
        if (variant.provider === null || variant.agg === null) continue
        const known = this.deps.prefs.capsOf(variant.agg, model.id)?.get(variant.provider)
        if (known !== undefined) caps[variant.id] = known
      }
      // Проверки инструментов удалены: метка «инструменты» только из каталога.
      const tools = model.tools
      return {
        id: model.id,
        name: displayName(model),
        vendor: model.vendor,
        context: model.context,
        tools,
        reasoning: model.reasoning,
        vision: acceptsImage(model),
        hasImage: model.in_mod.includes('image'),
        hasAudio: model.in_mod.includes('audio'),
        hasVideo: model.in_mod.includes('video'),
        ...probeGate(model, this.deps.catalog.offersOf(model.id).find(offer => offer.agg !== 'google')),
        variants,
        caps,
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

  spendOf(sessionId: string, savingsActive?: { compact: boolean; pruner: boolean }): (SessionSpend & {
    cacheHitRate: number | null
    priceAlerts: PriceAlert[]
    fact: LastGeneration | null
    /** Сессия заблокирована стоп-краном: фактический провайдер не тот, что выбран. */
      guard: { message: string; actual: string; expected: string; at: number; kind: 'stop' | 'hold' | 'notice' } | null
    turn: TurnSummary
    /** Активны ли наши движки сжатия/очистки (для прочерка в поповере). */
    savingsActive: { compact: boolean; pruner: boolean }
  }) | null {
    const spend = this.deps.spend.get(sessionId)
    if (spend === undefined) return null
    // «Факт» берём из истории Polza и показываем только когда последний запрос
    // сессии действительно шёл через Polza и по той же модели: история
    // аккаунт-широкая, а в сессии мог быть другой агрегатор (RouterAI) или
    // другая модель — иначе чужие цифры выглядят как свои.
    const fact = this.deps.billing.lastOf('polza') ?? null
    // «Факт» показываем только когда он про тот же запрос: та же модель, тот же
    // агрегатор и время генерации рядом с нашим последним вызовом. История
    // аккаунт-широкая, поэтому без окна по времени можно показать чужой запрос.
    const own = fact !== null
      && spend.lastAgg === 'polza'
      && fact.model === spend.lastModel
      && spend.last !== undefined
      && Math.abs(spend.last.at - fact.at) <= 180_000
      ? fact
      : null
    // Факт есть — заменяем им оценку последнего вызова: агрегатор мог уйти на
    // другой апстрим внутри себя (фолбек) или посчитать кэш иначе.
    if (own !== null && own.costRub !== null && own.id !== null && own.at !== undefined) {
      // Тариф в каталоге называется иначе, чем апстрим в истории Polza
      // (`sail-research/fp4/us` против `sail-research`): приводим к подписи
      // каталога, иначе смена написания выглядела бы переключением провайдера.
      //
      // Имя НЕ «очеловечивается» (`humanizeProvider`): хвост тарифа — это
      // точная запись каталога (`/priority`, `/fp4/us`, `/us-east-1`), а его
      // пересказ угадывает смысл и врёт: `mxfp4` → «Mxfp4», `us/fast` →
      // «Us (Fast)», `fp8/us-east-1` → «Fp8 (Us East 1)». Расшифровку тира
      // пользователь смотрит в глоссарии на сайте, а не здесь.
      const offer = this.deps.catalog.offersOf(own.model).find(item => item.agg === 'polza')
      const providerLabel = own.provider === null ? null : providerName(offer, own.provider) ?? own.provider
      this.deps.spend.applyFact(sessionId, {
        id: own.id,
        costRub: own.costRub,
        at: own.at,
        model: own.model,
        agg: 'polza',
        provider: providerLabel,
      })
    }
    const corrected = this.deps.spend.get(sessionId) ?? spend
    return {
      ...corrected,
      cacheHitRate: cacheHitRate(corrected.tokens),
      priceAlerts: this.priceAlerts(corrected),
      fact: own,
      // Стоп-кран: сессия заблокирована не тем поставщиком — показываем всегда,
      // пока пользователь не начнёт новый ход (время записи в UI не истекает).
      guard: this.deps.sessionBlock?.(sessionId) ?? null,
      turn: this.deps.spend.turnSummary(sessionId),
      savingsActive: savingsActive ?? { compact: false, pruner: false },
    }
  }

  /**
   * Заметные расхождения фактической цены Polza с каталогом.
   *
   * Скачок тарифа у провайдера ловится по истории генераций (`costLines`), а не
   * по каталогу: каталог обновляется раз в несколько часов, а списание — факт.
   * Показываем только по моделям этой сессии (если список моделей известен).
   */
  private priceAlerts(spend: SessionSpend): PriceAlert[] {
    const catalog = (model: string, provider: string): { input: number | null; output: number | null } | undefined => {
      const offer = this.deps.catalog.offersOf(model).find(item => item.agg === 'polza')
      const found = offer?.providers.find(item => item.name === provider)
      const prices = found?.prices ?? offer?.prices
      return prices === undefined ? undefined : { input: prices.tok_in, output: prices.tok_out }
    }
    const alerts = this.deps.billing.alerts('polza', catalog, this.deps.priceGuardTolerancePercent)
    const models = spend.models === undefined ? undefined : new Set(Object.keys(spend.models))
    return models === undefined ? alerts : alerts.filter(alert => models.has(alert.model))
  }

  /**
   * Проверить возможности выбранных провайдеров модели пробными запросами.
   *
   * Запускается кнопкой в настройках (и сразу после выбора провайдеров):
   * возможности различаются по апстримам, каталог их не сообщает, а карта
   * агрегатора для изображений бывает недостоверной. Проверка стоит доли
   * копейки, поэтому ограничение — только «не дороже `probeMaxInputPriceRub`
   * за 1М входных токенов».
   * @param modelId - модель каталога.
   * @param features - что проверять; по умолчанию пинг, инструменты и изображения.
   * @returns результаты по каждому провайдеру и список пропущенных (дорогих/без ключа).
   */
  async probeModel(modelId: string, _features: readonly ProbeFeature[] = PROBE_FEATURES, options: { signal?: AbortSignal } = {}): Promise<{
    results: { variant: string; feature: ProbeFeature; supported: boolean | null; status: number; detail: string; costRub: number; tokens?: { input: number; output: number } }[]
    skipped: { variant: string; reason: string }[]
    costRub: number
  }> {
    await this.deps.ready()
    const entry = this.deps.catalog.get(modelId)
    if (entry === undefined) throw new Error(`Модель ${modelId} не найдена в каталоге`)
    // Генеративные медиа (image/video/audio) и любая нетокенная тарификация
    // оплачиваются за результат: пробный вызов стоил бы полных денег и ничего
    // не сказал бы про инструменты или приём картинок на входе.
    const gate = probeGate(entry, this.deps.catalog.offersOf(modelId).find(offer => offer.agg !== 'google'))
    if (!gate.probeable) {
      throw new Error(`Проверка недоступна: ${gate.probeBlocked ?? 'тариф не за токены'}`)
    }
    const keys = await this.deps.currentKeys()
    const baseURLs = this.deps.baseURLs()

    // Что проверяем: отмеченные провайдеры модели, а если ничего не отмечено —
    // двух самых дешёвых из включённых агрегаторов (чтобы кнопка работала и до выбора).
    const targets: { agg: AggId; provider: string }[] = []
    for (const id of this.deps.prefs.providersOf(modelId)) {
      const parsed = parseVariantId(id)
      if (parsed.agg !== null && parsed.provider !== null && parsed.agg !== 'google') {
        targets.push({ agg: parsed.agg, provider: parsed.provider })
      }
    }
    if (targets.length === 0) {
      const enabled = this.deps.enabled()
      const cheap = this.deps.catalog.offersOf(modelId)
        // Прямой маршрут Google не проверяется: апстримов у него нет, а тариф
        // не рублёвый — пробный запрос здесь ничего не измеряет.
        .filter(offer => offer.agg !== 'google' && enabled[offer.agg as AggId])
        .flatMap(offer => offer.providers.map(provider => ({ agg: offer.agg as AggId, provider: provider.name, cost: chatCost(provider.prices) })))
        .sort((a, b) => a.cost - b.cost)
        .slice(0, 2)
      for (const item of cheap) targets.push({ agg: item.agg, provider: item.provider })
    }

    const results: { variant: string; feature: ProbeFeature; supported: boolean | null; status: number; detail: string; costRub: number; tokens?: { input: number; output: number } }[] = []
    const skipped: { variant: string; reason: string }[] = []
    let costRub = 0
    let plannedCost = 0
    for (const target of targets) {
      const variant = `${target.agg}:${target.provider}`
      const key = keys[target.agg]
      if (key === undefined) {
        skipped.push({ variant, reason: `нет ключа ${AGG_NAMES[target.agg]}` })
        continue
      }
      const offer = this.deps.catalog.offersOf(modelId).find(item => item.agg === target.agg)
      const provider = offer?.providers.find(item => item.name === target.provider)
      const prices = provider?.prices ?? offer?.prices ?? { tok_in: null, tok_out: null, tok_cache: null }
      // Нужна цена за токены: без неё стоимость проверки не посчитать.
      if (prices.tok_in === null || prices.tok_out === null) {
        skipped.push({ variant, reason: 'в каталоге нет цены за токены — стоимость проверки не посчитать' })
        continue
      }
      const limits = this.probeLimits()
      if (prices.tok_in > limits.maxInputPriceRub) {
        skipped.push({ variant, reason: `дороже лимита проверки (${formatRub(prices.tok_in)} ₽ / 1М)` })
        continue
      }
      const floor = probeFloorRub(prices)
      const estimate = probeCostEstimate(prices, 'ping') + (floor > 0 ? floor : 0)
      if (plannedCost + estimate > limits.totalRub) {
        skipped.push({ variant, reason: `предохранитель ${formatRub(limits.totalRub)} ₽` })
        continue
      }
      plannedCost += estimate
      // В сеть уходит alias оффера (если он задан), а не id каталога: ту же
      // подмену делает `onPayload` для обычных запросов, и проверка обязана
      // говорить про ту модель, которую реально увидит агрегатор.
      const model = offer?.model_alias === undefined || offer.model_alias === '' ? modelId : offer.model_alias
      const outcome = await probeProvider({
        agg: target.agg,
        baseURL: baseURLs[target.agg],
        apiKey: key,
        model,
        provider: target.provider,
        feature: 'ping',
        prices,
        signal: options.signal,
      })
      costRub += outcome.costRub
      if (outcome.status !== 0) {
        await this.deps.prefs.setCaps(target.agg, modelId, target.provider, { ping: outcome.supported === true })
      }
      results.push({
        variant,
        feature: 'ping',
        supported: outcome.supported,
        status: outcome.status,
        detail: outcome.detail,
        costRub: outcome.costRub,
        ...outcome.tokens === undefined ? {} : { tokens: outcome.tokens },
      })
    }
    this.deps.log(`проверка провайдеров ${modelId}: ${results.length} запросов, ≈ ${formatRub(costRub)} ₽`
      + (skipped.length === 0 ? '' : `; пропущено: ${skipped.map(item => `${item.variant} (${item.reason})`).join(', ')}`))
    return { results, skipped, costRub }
  }

  /**
   * Пакетный пинг всех провайдеров **одной модели** (опционально одного
   * агрегатора — чип в списке): одна дешёвая проверка `ping` на каждого
   * провайдера модели. Результат пишется в `providerCaps.ping`, поэтому в
   * списке видно, кто ответил, а кто молчит.
   */
  async probePingModel(modelId: string, options: { agg?: AggId | null; signal?: AbortSignal } = {}): Promise<{
    results: { model: string; variant: string; agg: AggId; provider: string; ok: boolean; status: number; detail: string; costRub: number }[]
    skipped: { model: string; variant: string; reason: string }[]
    costRub: number
  }> {
    await this.deps.ready()
    const entry = this.deps.catalog.get(modelId)
    if (entry === undefined) throw new Error(`Модель ${modelId} не найдена в каталоге`)
    const keys = await this.deps.currentKeys()
    const baseURLs = this.deps.baseURLs()
    const enabled = this.deps.enabled()
    const limits = this.probeLimits()
    const results: { model: string; variant: string; agg: AggId; provider: string; ok: boolean; status: number; detail: string; costRub: number }[] = []
    const skipped: { model: string; variant: string; reason: string }[] = []
    let costRub = 0
    let plannedCost = 0
    for (const offer of this.deps.catalog.offersOf(modelId)) {
      if (offer.agg === 'google') continue
      if (options.agg !== undefined && options.agg !== null && offer.agg !== options.agg) continue
      if (!enabled[offer.agg as AggId]) continue
      for (const provider of offer.providers) {
        const variant = `${offer.agg}:${provider.name}`
        const key = keys[offer.agg as AggId]
        if (key === undefined) {
          skipped.push({ model: modelId, variant, reason: `нет ключа ${AGG_NAMES[offer.agg as AggId]}` })
          continue
        }
        const prices = provider.prices
        if (prices.tok_in === null || prices.tok_out === null) {
          skipped.push({ model: modelId, variant, reason: 'в каталоге нет цены за токены' })
          continue
        }
        const estimate = probeCostEstimate(prices, 'ping')
        if (plannedCost + estimate > limits.totalRub) {
          skipped.push({ model: modelId, variant, reason: `предохранитель ${formatRub(limits.totalRub)} ₽` })
          continue
        }
        plannedCost += estimate
        const model = offer.model_alias === undefined || offer.model_alias === '' ? modelId : offer.model_alias
        const outcome = await probeProvider({
          agg: offer.agg as AggId,
          baseURL: baseURLs[offer.agg as AggId],
          apiKey: key,
          model,
          provider: provider.name,
          feature: 'ping',
          prices,
          signal: options.signal,
        })
        costRub += outcome.costRub
        if (outcome.status !== 0) {
          await this.deps.prefs.setCaps(offer.agg as AggId, modelId, provider.name, { ping: outcome.supported === true })
        }
        results.push({
          model: modelId,
          variant,
          agg: offer.agg as AggId,
          provider: provider.name,
          ok: outcome.supported === true,
          status: outcome.status,
          detail: outcome.detail,
          costRub: outcome.costRub,
        })
      }
    }
    this.deps.log(`пакетный пинг ${modelId}${options.agg === undefined || options.agg === null ? '' : ` (${options.agg})`}: ${results.length} провайдеров, ≈ ${formatRub(costRub)} ₽`
      + (skipped.length === 0 ? '' : `; пропущено: ${skipped.length}`))
    return { results, skipped, costRub }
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
        if (choice !== null && choice !== 'auto:agent' && choice !== 'auto:chat'
          && !new RegExp(`^(?:${AGG_IDS.join('|')}):.+$`, 'u').test(choice)) {
          return json({ error: 'Неизвестный вариант выбора' }, 400)
        }
        const prefs = await this.deps.prefs.setChoice(model, choice)
        this.deps.onChanged?.()
        return json({ prefs })
      }
      // Опции раздела настроек: служебная модель, переключатели и
      // приоритет агрегаторов, фолбек при нулевом балансе, набор моделей.
      const patch: {
        sideModel?: string | null
        aggregators?: Partial<Record<AggId, boolean>>
        aggPriority?: string[]
        crossAggFallback?: boolean
        priceGuard?: 'off' | 'warn' | 'block'
        enabledModels?: string[]
        googleFreeTier?: boolean
        contextPrune?: 'auto' | 'batch' | 'every-turn' | 'off'
        contextPruneProtectedTurns?: number
        keepAlive?: 'off' | 'dry' | 'on'
        keepAliveMaxPings?: number | null
        keepAliveIntervalMinutes?: number | null
        keepAliveMinInputPriceRub?: number | null
        keepAliveMinContextTokens?: number | null
        keepAliveMaxPauseMinutes?: number | null
        probeMaxTotalRub?: number | null
        probeMaxInputPriceRub?: number | null
      } = {}
      if (typeof raw['sideModel'] === 'string' || raw['sideModel'] === null) patch.sideModel = raw['sideModel'] as string | null
      if (typeof raw['crossAggFallback'] === 'boolean') patch.crossAggFallback = raw['crossAggFallback']
      if (typeof raw['googleFreeTier'] === 'boolean') patch.googleFreeTier = raw['googleFreeTier']
      if (raw['priceGuard'] === 'off' || raw['priceGuard'] === 'warn' || raw['priceGuard'] === 'block') patch.priceGuard = raw['priceGuard']
      if (raw['contextPrune'] === 'auto' || raw['contextPrune'] === 'batch' || raw['contextPrune'] === 'every-turn' || raw['contextPrune'] === 'off') patch.contextPrune = raw['contextPrune']
      if (typeof raw['contextPruneProtectedTurns'] === 'number') patch.contextPruneProtectedTurns = raw['contextPruneProtectedTurns']
      if (raw['keepAlive'] === 'off' || raw['keepAlive'] === 'dry' || raw['keepAlive'] === 'on') patch.keepAlive = raw['keepAlive']
      if (typeof raw['keepAliveMaxPings'] === 'number' || raw['keepAliveMaxPings'] === null) patch.keepAliveMaxPings = raw['keepAliveMaxPings'] as number | null
      if (typeof raw['keepAliveIntervalMinutes'] === 'number' || raw['keepAliveIntervalMinutes'] === null) patch.keepAliveIntervalMinutes = raw['keepAliveIntervalMinutes'] as number | null
      if (typeof raw['keepAliveMinInputPriceRub'] === 'number' || raw['keepAliveMinInputPriceRub'] === null) patch.keepAliveMinInputPriceRub = raw['keepAliveMinInputPriceRub'] as number | null
      if (typeof raw['keepAliveMinContextTokens'] === 'number' || raw['keepAliveMinContextTokens'] === null) patch.keepAliveMinContextTokens = raw['keepAliveMinContextTokens'] as number | null
      if (typeof raw['keepAliveMaxPauseMinutes'] === 'number' || raw['keepAliveMaxPauseMinutes'] === null) patch.keepAliveMaxPauseMinutes = raw['keepAliveMaxPauseMinutes'] as number | null
      if (typeof raw['probeMaxTotalRub'] === 'number' || raw['probeMaxTotalRub'] === null) patch.probeMaxTotalRub = raw['probeMaxTotalRub'] as number | null
      if (typeof raw['probeMaxInputPriceRub'] === 'number' || raw['probeMaxInputPriceRub'] === null) patch.probeMaxInputPriceRub = raw['probeMaxInputPriceRub'] as number | null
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
      { path: `${API_PREFIX}/spend`, methods: ['GET'], fetch: guard(async request => {
        // История генераций: фактические цены для сигнала о скачке тарифа.
        const keys = await this.deps.currentKeys()
        if (keys.polza !== undefined) this.deps.billing.refresh('polza', keys.polza)
        const sessionId = new URL(request.url).searchParams.get('session') ?? ''
        let active = { compact: false, pruner: false }
        if (this.deps.compactionConfig !== undefined) {
          try {
            const view = await this.deps.compactionConfig()
            active = {
              compact: view.compact.enabled && view.compact.engine === 'cheap',
              pruner: view.pruner.enabled && view.pruner.engine === 'ours',
            }
          } catch { /* секция недоступна — считаем неактивной */ }
        }
        return json({ spend: this.spendOf(sessionId, active) })
      }) },
      // Ручной сброс накопленных показаний калькулятора: одна и та же сессия
      // живёт несколько дней и к ней подключаются разные агенты, поэтому
      // «вчерашние» rub/calls/tokens надо обнулять по решению человека.
      // История разговора и файлы Harness не затрагиваются.
      { path: `${API_PREFIX}/spend/reset`, methods: ['POST'], fetch: guard(async request => {
        const raw = await body(request)
        const sessionId = typeof raw['session'] === 'string' ? raw['session'] : ''
        if (sessionId === '') return json({ error: 'Не указана сессия' }, 400)
        this.deps.spend.reset(sessionId)
        return json({ ok: true })
      }) },
      // Снятие остановки стоп-крана по решению человека: кнопка «Продолжить» в
      // поповере калькулятора. Тело: `{ session, action }`, где `action` —
      // `continue` | `retry` | `dismiss`. Открывает ровно один следующий вызов:
      // повторная подмена в том же ходе остановит работу снова.
      { path: `${API_PREFIX}/guard/continue`, methods: ['POST'], fetch: guard(async request => {
        const raw = await body(request)
        const sessionId = typeof raw['session'] === 'string' ? raw['session'] : ''
        if (sessionId === '') return json({ error: 'Не указана сессия' }, 400)
        const action = guardAction(raw['action'] === undefined ? 'continue' : raw['action'])
        if (action === null) return json({ error: 'Неизвестное действие' }, 400)
        const confirm = this.deps.confirmBlock
        if (confirm === undefined) return json({ error: 'Стоп-кран недоступен' }, 503)
        const done = confirm(sessionId, action)
        // `null` — снимать нечего: остановки нет или она из прошлого хода. Это не
        // ошибка: клиент просто перерисует плашку без кнопки.
        return json({ confirmed: done !== null, kind: done?.kind ?? null })
      }) },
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
        if (agg === null) return json({ error: 'Ожидался агрегатор polza, routerai или google' }, 400)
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
      // Проверка возможностей провайдеров пробными запросами (доли копейки).
      // Запускается кнопкой в настройках и сразу после выбора провайдеров.
      { path: `${API_PREFIX}/probe`, methods: ['POST'], fetch: guard(async request => {
        const raw = await body(request)
        const model = typeof raw['model'] === 'string' ? raw['model'] : ''
        if (model === '') return json({ error: 'Ожидалась модель каталога' }, 400)
        const features = parseProbeFeatures(raw['features'])
        return json(await this.probeModel(model, features as ProbeFeature[], { signal: request.signal }))
      }) },
      // Пакетный пинг провайдеров одной модели (чип агрегатора — только его).
      { path: `${API_PREFIX}/probe-ping-model`, methods: ['POST'], fetch: guard(async request => {
        const raw = await body(request)
        const model = typeof raw['model'] === 'string' ? raw['model'] : ''
        if (model === '') return json({ error: 'Ожидалась модель каталога' }, 400)
        const agg = typeof raw['agg'] === 'string' && (AGG_IDS as readonly string[]).includes(raw['agg']) ? raw['agg'] as AggId : null
        return json(await this.probePingModel(model, { agg, signal: request.signal }))
      }) },
      { path: `${API_PREFIX}/key-remove`, methods: ['POST'], fetch: guard(async request => {
        const raw = await body(request)
        const agg = typeof raw['agg'] === 'string' && (AGG_IDS as readonly string[]).includes(raw['agg']) ? raw['agg'] as AggId : null
        if (agg === null) return json({ error: 'Ожидался агрегатор polza, routerai или google' }, 400)
        await this.deps.forgetKey(agg)
        this.deps.log(`ключ ${agg}: удалён из хранилища учётных данных`)
        return json({ agg, ok: true })
      }) },
      // Секции «Компакт» и «Прюнер» из cordis.patch.yml профиля: выбор движка
      // и тюнинг переписывают YAML с резервной копией и живой перезагрузкой.
      { path: `${API_PREFIX}/compaction-config`, methods: ['POST'], fetch: guard(async request => {
        const raw = await body(request)
        const deps: CordisConfigHostDeps = { log: (message) => { this.deps.log(message) } }
        const section = raw['section'] === 'pruner' ? 'pruner' : raw['section'] === 'compact' ? 'compact' : null
        if (section === null) return json({ error: 'Ожидалась секция compact или pruner' }, 400)
        const options = raw['options'] !== null && typeof raw['options'] === 'object' ? raw['options'] as Record<string, unknown> : {}
        if (section === 'compact') {
          const apply = this.deps.applyCompactConfig
          if (apply === undefined) return json({ error: 'Секция недоступна: нет доступа к cordis.patch.yml профиля' }, 503)
          const patch: CompactConfigPatch = {
            ...typeof options['on'] === 'boolean' ? { on: options['on'] } : {},
            ...options['engine'] === 'stock' || options['engine'] === 'cheap' ? { engine: options['engine'] } : {},
            ...options['trigger'] === 'auto' || options['trigger'] === 'manual' ? { trigger: options['trigger'] } : {},
            ...typeof options['thresholdTokens'] === 'number' ? { thresholdTokens: options['thresholdTokens'] } : {},
            ...typeof options['thresholdRatio'] === 'number' ? { thresholdRatio: options['thresholdRatio'] } : {},
            ...options['stock'] !== null && typeof options['stock'] === 'object' ? { stock: options['stock'] as CompactConfigPatch['stock'] } : {},
          }
          return json(await apply(patch, deps))
        }
        const apply = this.deps.applyPrunerConfig
        if (apply === undefined) return json({ error: 'Секция недоступна: нет доступа к cordis.patch.yml профиля' }, 503)
        const patch: PrunerConfigPatch = {
          ...typeof options['on'] === 'boolean' ? { on: options['on'] } : {},
          ...options['engine'] === 'stock' || options['engine'] === 'ours' ? { engine: options['engine'] } : {},
          ...typeof options['protectedTurns'] === 'number' ? { protectedTurns: options['protectedTurns'] } : {},
          ...typeof options['noOpGuard'] === 'boolean' ? { noOpGuard: options['noOpGuard'] } : {},
          ...options['stock'] !== null && typeof options['stock'] === 'object' ? { stock: options['stock'] as PrunerConfigPatch['stock'] } : {},
        }
        return json(await apply(patch, deps))
      }) },

      // --- Починка сессий -------------------------------------------------
      // Файлы `~/.dsh/sessions/.../session.v4.jsonl.zstd`: диагностика (что
      // сломалось и с какого seq откатывать), ремонт (откат хвоста) и
      // удаление. Ремонт и удаление не трогают активную сессию.
      { path: `${API_PREFIX}/sessions.damaged`, methods: ['GET'], fetch: guard(async request => {
        const root = this.sessionRoot()
        if (root === null) return json({ error: 'Каталог сессий недоступен: не передан путь к домашнему каталогу DSH' }, 503)
        const query = typeof request.url === 'string' ? request.url : ''
        const search = (new URL(query, 'http://localhost')).searchParams.get('q')?.trim().toLowerCase() ?? ''
        const active = this.deps.activeSessions?.() ?? new Set<string>()
        const all = await diagnoseAllSessions(root, {
          active: id => active.has(id) || active.has(id.replace(/^session-/, '')),
        })
        const listed: SessionDiagnosis[] = search === ''
          ? all
          : all.filter(item => item.sessionId.toLowerCase().includes(search)
            || (item.header?.id !== undefined && String(item.header.id).toLowerCase().includes(search))
            || (item.cwd !== null && item.cwd.toLowerCase().includes(search))
            || (item.title !== null && item.title.toLowerCase().includes(search)))
        return json({
          root,
          sessions: listed.map(item => ({ ...item, active: active.has(item.sessionId), activeExact: active.has(item.sessionId.replace(/^session-/, '')) })),
        })
      }) },
      { path: `${API_PREFIX}/sessions.repair`, methods: ['POST'], fetch: guard(async request => {
        const raw = await body(request)
        const target = this.resolveSessionPath(raw['path'])
        if (target === null) return json({ error: 'Ожидался путь к файлу сессии (…/session-…/session.v4.jsonl.zstd)' }, 400)
        const active = this.deps.activeSessions?.() ?? new Set<string>()
        if (active.has(target.sessionId) || active.has(target.sessionId.replace(/^session-/, ''))) {
          return json({ error: 'Сессия сейчас активна: сначала закройте её, затем чините' }, 409)
        }
        const dropFromSeq = typeof raw['dropFromSeq'] === 'number' && Number.isSafeInteger(raw['dropFromSeq']) ? raw['dropFromSeq'] : null
        const force = raw['force'] === true
        const result: RepairResult = await repairSessionFile(target.file, { dropFromSeq, force })
        const diagnosis = await diagnoseSessionFile(target.file)
        this.deps.log(`сессия ${target.sessionId}: откат до seq ${String(result.dropFromSeq ?? '—')} `
          + `(событий ${result.eventsBefore} → ${result.eventsAfter}); бэкап ${result.backup}`)
        return json({ ...result, diagnosis })
      }) },
      { path: `${API_PREFIX}/sessions.delete`, methods: ['POST'], fetch: guard(async request => {
        const raw = await body(request)
        const target = this.resolveSessionPath(raw['path'])
        if (target === null) return json({ error: 'Ожидался путь к файлу сессии (…/session-…/session.v4.jsonl.zstd)' }, 400)
        const active = this.deps.activeSessions?.() ?? new Set<string>()
        if (active.has(target.sessionId) || active.has(target.sessionId.replace(/^session-/, ''))) {
          return json({ error: 'Сессия сейчас активна: сначала закройте её, затем удаляйте' }, 409)
        }
        const backupRoot = this.deps.backupsRoot ?? this.backupsRoot()
        const result: DeleteResult = await deleteSessionArtifact(target.file, backupRoot)
        this.deps.log(`сессия ${target.sessionId}: удалена (бэкап ${result.backup}, ${result.bytes} байт)`)
        return json(result)
      }) },
    ])
  }

  /** Корень `~/.dsh/sessions`. */
  private sessionRoot(): string | null {
    const home = this.deps.dshHome
    return typeof home === 'string' && home !== '' ? pathResolve(`${home}/sessions`) : null
  }

  /** Куда класть бэкапы удалённых сессий: рядом с `sessions`, но вне его. */
  private backupsRoot(): string {
    const home = this.deps.dshHome
    if (typeof home === 'string' && home !== '') return pathResolve(`${home}/session-backups`)
    return pathResolve(`${process.cwd()}/dsh-session-backups`)
  }

  /**
   * Проверить присланный `path`: только файл `session.v4.jsonl.zstd`, строго
   * внутри корня сессий (никаких `..`, чужих дисков и посторонних файлов).
   */
  private resolveSessionPath(raw: unknown): { file: string; sessionId: string } | null {
    if (typeof raw !== 'string' || raw === '') return null
    const root = this.sessionRoot()
    if (root === null) return null
    const file = pathResolve(raw)
    if (!file.toLowerCase().endsWith(`/session.v4.jsonl.zstd`)) return null
    if (!file.toLowerCase().startsWith(`${root.toLowerCase()}/`)) return null
    const parts = file.slice(root.length + 1).split('/')
    // `<project>/<session>/session.v4.jsonl.zstd` — ровно три элемента.
    if (parts.length !== 3) return null
    const sessionId = parts[1] ?? ''
    if (sessionId === '' || sessionId === '.' || sessionId === '..') return null
    return { file, sessionId }
  }
}
