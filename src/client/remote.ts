// Связь браузерной части с серверной (/api/sravni/…). Дисциплина RouterAI:
// сервер опрашивается редко, в скрытой вкладке опрос замирает.
// Всё, что берётся из серверных модулей, — только типы (`import type`):
// значения оттуда в браузерную сборку тянуть нельзя (там node:fs).
import { useSyncExternalStore } from 'react'
import type { AggId, ModelVariant, Prices } from '../catalog.ts'
import type { AggState, CatalogRow, UpdateView } from '../routes.ts'
import type { SravniPrefs } from '../prefs.ts'
import type { SessionSpend } from '../spend.ts'

export type { AggId, ModelVariant, Prices, AggState, CatalogRow, UpdateView, SravniPrefs, SessionSpend }

async function request<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  // Адрес считается от document.baseURI: harness может быть открыт не из корня сайта.
  const response = await fetch(new URL(`api/sravni/${path}`, document.baseURI), body === undefined
    ? { headers: { accept: 'application/json' }, signal }
    : { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json' }, body: JSON.stringify(body), signal })
  const payload = await response.json().catch(() => null) as (T & { error?: string }) | null
  if (!response.ok || payload === null) throw new Error(payload?.error ?? `Сервер ответил ${response.status}`)
  return payload
}

export interface AggBalanceReply {
  agg: AggId
  ok: boolean
  revoked: boolean
  /** Чем подтверждён ключ: данными аккаунта или `GET /models`. */
  verifiedBy: 'balance' | 'key' | 'models' | null
  /** Ключ записан в хранилище учётных данных harness. */
  saved: boolean
  /** Причина, по которой проверенный ключ не удалось сохранить. */
  saveError: string | null
  balance: { amount: number | null; available: number | null; amountRub: string | null } | null
  key: {
    label: string | null
    limit: number | null
    remaining: number | null
    reset: string | null
    usageDaily: number | null
    usageMonthly: number | null
    limitRub: string | null
    remainingRub: string | null
  } | null
  errors: string[]
}

export interface StateView {
  aggregators: AggState[]
  prefs: SravniPrefs
  sideModel: string
  /** Действующие предохранители проверки возможностей (prefs или конфиг плагина). */
  probeLimits: { totalRub: number; maxInputPriceRub: number }
  update: UpdateView
  /** Секции «Компакт» и «Прюнер» из cordis.patch.yml профиля (сервер). */
  compaction?: CompactionConfigView
}

/** Секции сжатия/очистки в cordis.patch.yml профиля (серверный контракт). */
export interface CompactionConfigView {
  compact: CompactConfigView
  pruner: PrunerConfigView
}

export interface CompactConfigView {
  enabled: boolean
  engine: 'stock' | 'cheap' | null
  stock: {
    thresholdRatio: number
    retainRatio: number
    headroomTokens: number
    compactionRetries: number
    auto: boolean
  }
  thresholdTokens: number
  /** Доля окна нашего движка (0 — без автоматического сжатия). */
  thresholdRatio: number
  trigger: 'auto' | 'manual'
  stockRow: { present: boolean; enabled: boolean }
  cheapRow: { present: boolean; enabled: boolean }
}

export interface PrunerConfigView {
  enabled: boolean
  engine: 'stock' | 'ours' | null
  stock: { thresholdChars: number; headChars: number; tailChars: number }
  protectedTurns: number
  noOpGuard: boolean
  stockRow: { present: boolean; enabled: boolean }
  oursRow: { present: boolean; enabled: boolean }
}

/** Ответ правки секции cordis.patch.yml. */
export interface CompactionConfigReply {
  view: CompactionConfigView
  /** true — YAML изменён, но для применения нужен перезапуск DSH. */
  restart: boolean
  changed: boolean
  backup: string | null
}

/**
 * Баланс одного активного агрегатора для плашки в сайдбаре (`GET /balances`).
 * `balanceRub` — null, если агрегатор не отдал баланс или ключ не принят.
 */
export interface AggBalanceBrief {
  agg: AggId
  name: string
  ok: boolean
  balanceRub: number | null
  /** Прямой маршрут Google: бесплатный уровень (есть лимиты запросов). */
  freeTier?: boolean
}

export interface BalancesView {
  balances: AggBalanceBrief[]
}

/** Статус каталога: когда последний раз удалось обновиться с sravni-ai.ru. */
export interface CatalogStatus {
  fetchedAt: string | null
  error: string | null
}

export interface View {
  state: StateView | null
  /** Ошибка последнего обращения к серверу. */
  failure: string | null
}

/** Одна сессия Harness в разделе «Починка сессий» (серверный контракт). */
export interface SessionDiagnosisView {
  /** Абсолютный путь к `session.v4.jsonl.zstd`. */
  path: string
  /** Имя каталога сессии: `session-<uuid>`. */
  sessionId: string
  status: 'ok' | 'damaged' | 'unreadable'
  cwd: string | null
  title: string | null
  frames: number
  events: number
  lastSeq: number
  suggestedDropFromSeq: number | null
  reason: string | null
  bytes: number
  modifiedAt: number | null
  /** Сессия сейчас открыта в рантайме: файл трогать нельзя. */
  active?: boolean
}

export interface SessionsView {
  root: string
  sessions: SessionDiagnosisView[]
}

export interface SessionRepairView {
  path: string
  backup: string
  eventsBefore: number
  eventsAfter: number
  dropFromSeq: number | null
  bytes: number
  healthy: boolean
  reason: string | null
  diagnosis: SessionDiagnosisView
}

export interface SessionDeleteView {
  path: string
  backup: string
  removed: boolean
  bytes: number
}

/** Заметное расхождение фактической цены Polza с каталогом. */
export interface PriceAlertView {
  provider: string
  model: string
  catalogIn: number | null
  liveIn: number | null
  jumpPercent: number | null
}

/** Последняя генерация по факту Polza: те же цифры, что в кабинете. */
export interface LastGenerationView {
  model: string
  provider: string | null
  promptTokens: number | null
  cachedTokens: number | null
  completionTokens: number | null
  reasoningTokens: number | null
  costRub: number | null
}

export type SpendView = SessionSpend & {
  cacheHitRate: number | null
  priceAlerts?: PriceAlertView[]
  fact?: LastGenerationView | null
  /**
   * Стоп-кран: шлюз выполнил запрос не тем провайдером, что выбран.
   *
   * `stop`/`hold` — работа прервана, в поповере есть кнопка «Продолжить».
   * `notice` — подмена на копеечном шаге: только пометка, работа не прерывалась.
   * Гаснет на следующем ходе пользователя.
   */
  guard?: {
    message: string
    actual: string
    expected: string
    at: number
    kind: 'stop' | 'hold' | 'notice'
    /** Причина остановки в разобранном виде — раскладывается по строкам поповера. */
    reason?: { actual: string; expected: string; ratio: number | null; kind: string }
    /** Сколько раз остановку снимали кнопкой: `>0` — следующий вызов уже пропущен. */
    confirmations?: number
  } | null
  /** Сводка текущего хода (вызовы модели на одно сообщение). */
  turn?: {
    calls: number
    rub: number
    inputStart: number
    inputLast: number
    rubs: number[]
    lastRub: number
    prevRub: number | null
  }
  /** Активны ли наши движки сжатия/очистки (для прочерка «Экономии»). */
  savingsActive?: { compact: boolean; pruner: boolean }
}

/** Результат одной микропроверки провайдера (пробный запрос за доли копейки). */
export interface ProbeOutcomeView {
  variant: string
  feature: 'ping'
  supported: boolean | null
  status: number
  detail: string
  costRub: number
  /** Фактические токены, если провайдер их вернул. */
  tokens?: { input: number; output: number }
}

export interface ProbeReply {
  results: ProbeOutcomeView[]
  skipped: { variant: string; reason: string }[]
  costRub: number
}

const IDLE_REFRESH_MS = 45_000
const FAILURE_REFRESH_MS = 10_000
const HIDDEN_CHECK_MS = 5_000
/** Тихий опрос балансов: сервер и сам кэширует их на 60 секунд. */
const BALANCE_POLL_MS = 60_000
const BALANCE_HIDDEN_CHECK_MS = 10_000
/** Не чаще одного запроса балансов в 5 секунд: ответы в чате могут идти подряд. */
const BALANCE_MIN_GAP_MS = 5_000

/** Состояние плагина в этой вкладке. Опрашивает сервер редко; в скрытой вкладке ждёт видимости. */
export class Remote {
  private view: View = { state: null, failure: null }
  private readonly subscribers = new Set<() => void>()
  private timer: ReturnType<typeof setTimeout> | undefined
  private catalogRequest: Promise<CatalogRow[]> | undefined
  private stopped = false

  /** Балансы активных агрегаторов: общий источник для плашки в сайдбаре. */
  private balances: readonly AggBalanceBrief[] | null = null
  private balancesBusy = false
  private balanceWatchers = 0
  private balanceTimer: ReturnType<typeof setTimeout> | undefined
  private balanceLoad: Promise<void> | undefined
  private balanceLoadedAt = 0
  private readonly balanceListeners = new Set<() => void>()

  readonly read = (): View => this.view

  readonly subscribe = (subscriber: () => void): (() => void) => {
    this.subscribers.add(subscriber)
    return () => { this.subscribers.delete(subscriber) }
  }

  /** Запустить опрос; возвращает остановку. */
  run(): () => void {
    void this.pull()
    return () => {
      this.stopped = true
      clearTimeout(this.timer)
    }
  }

  async pull(): Promise<void> {
    clearTimeout(this.timer)
    // В скрытой вкладке сервер не дёргаем: ждём, пока её снова покажут.
    if (document.hidden) {
      this.schedule(HIDDEN_CHECK_MS)
      return
    }
    try {
      this.publish({ state: await request<StateView>('state'), failure: null })
    } catch (error) {
      this.publish({ ...this.view, failure: error instanceof Error ? error.message : String(error) })
    }
    this.schedule(this.view.failure === null ? IDLE_REFRESH_MS : FAILURE_REFRESH_MS)
  }

  private schedule(delayMs: number): void {
    if (this.stopped) return
    this.timer = setTimeout(() => { void this.pull() }, delayMs)
  }

  private publish(view: View): void {
    this.view = view
    for (const subscriber of this.subscribers) subscriber()
  }

  // --- Балансы активных агрегаторов ---------------------------------------

  /** Последние известные балансы; null — ещё не получены. */
  readonly readBalances = (): readonly AggBalanceBrief[] | null => this.balances

  readonly subscribeBalances = (listener: () => void): (() => void) => {
    this.balanceListeners.add(listener)
    return () => { this.balanceListeners.delete(listener) }
  }

  private publishBalances(next: readonly AggBalanceBrief[] | null, busy: boolean): void {
    const changed = this.balances !== next || this.balancesBusy !== busy
    this.balances = next
    this.balancesBusy = busy
    if (changed) for (const listener of this.balanceListeners) listener()
  }

  /**
   * Подписаться на балансы и включить тихий опрос для всех, кто их показывает.
   * Подписки живут на уровне плагина: плашка в сайдбаре и раздел настроек
   * читают один и тот же источник, а опрос один на вкладку.
   * @param onChange - новые балансы.
   * @param onBusy - идёт запрос (для `aria-busy`).
   * @returns остановка подписки; последняя подписка выключает опрос.
   */
  watchBalances(onChange: (balances: readonly AggBalanceBrief[]) => void, onBusy: (busy: boolean) => void): () => void {
    const sync = (): void => {
      const value = this.balances
      if (value !== null) onChange(value)
      onBusy(this.balancesBusy)
    }
    this.balanceWatchers += 1
    this.balanceListeners.add(sync)
    sync()
    if (this.balanceWatchers === 1) this.startBalancePolling()
    let active = true
    return () => {
      if (!active) return
      active = false
      this.balanceListeners.delete(sync)
      this.balanceWatchers -= 1
      if (this.balanceWatchers === 0) this.stopBalancePolling()
    }
  }

  private startBalancePolling(): void {
    this.refreshBalances(false)
    const tick = (): void => {
      clearTimeout(this.balanceTimer)
      // Скрытая вкладка сервер не беспокоит: только редкая проверка видимости.
      if (document.hidden) {
        this.balanceTimer = setTimeout(tick, BALANCE_HIDDEN_CHECK_MS)
        return
      }
      this.refreshBalances(false)
      this.balanceTimer = setTimeout(tick, BALANCE_POLL_MS)
    }
    this.balanceTimer = setTimeout(tick, BALANCE_POLL_MS)
    // Вкладку показали снова — сразу свежие цифры, не дожидаясь такта.
    document.addEventListener('visibilitychange', this.onBalanceVisibility)
  }

  private stopBalancePolling(): void {
    clearTimeout(this.balanceTimer)
    this.balanceTimer = undefined
    document.removeEventListener('visibilitychange', this.onBalanceVisibility)
  }

  private readonly onBalanceVisibility = (): void => {
    if (document.hidden || this.balanceWatchers === 0) return
    clearTimeout(this.balanceTimer)
    this.refreshBalances(false)
    this.balanceTimer = setTimeout(() => {
      if (this.balanceWatchers > 0) this.onBalanceVisibility()
    }, BALANCE_POLL_MS)
  }

  /**
   * Перечитать балансы.
   * @param force - перепроверить вопреки кэшу сервера (клик по плашке).
   *   Без `force` частые обращения склеиваются: текущий запрос или свежие
   *   данные отдаются сразу, не доходя до агрегаторов.
   */
  refreshBalances(force = false): Promise<void> {
    if (this.stopped) return Promise.resolve()
    if (!force && this.balanceLoad !== undefined) return this.balanceLoad
    if (!force && this.balances !== null && Date.now() - this.balanceLoadedAt < BALANCE_MIN_GAP_MS) {
      return Promise.resolve()
    }
    this.publishBalances(this.balances, true)
    const load = this.balances_(force).finally(() => {
      if (this.balanceLoad === load) this.balanceLoad = undefined
      this.publishBalances(this.balances, false)
    })
    this.balanceLoad = load
    return load
  }

  private async balances_(force: boolean): Promise<void> {
    try {
      this.balances = await this.balancesOf(force)
      this.balanceLoadedAt = Date.now()
    } catch { /* сеть — оставляем последние известные цифры */ }
  }

  /**
   * Ответ в чате закончился (сессия перешла из «работает» в «готова»):
   * расход агрегаторов изменил баланс — плашка его перечитывает.
   * @param listener - вызывается после завершения ответа.
   * @returns отписка.
   */
  onTurnComplete(listener: () => void): () => void {
    this.turnListeners.add(listener)
    return () => { this.turnListeners.delete(listener) }
  }

  private readonly turnListeners = new Set<() => void>()

  /** Уведомить, что ответ в чате завершён (вызывает отслеживание сессий в index.tsx). */
  notifyTurnComplete(): void {
    for (const listener of this.turnListeners) listener()
  }

  /** Вариант выбора провайдера/агрегатора на модель: `auto:agent`, `auto:chat`, `<agg>:<provider>` или null. */
  setChoice = async (model: string, choice: string | null): Promise<void> => {
    await request('state', { model, choice })
    await this.pull()
  }

  /**
   * Мультивыбор провайдеров модели в порядке приоритета (пустой список — «Авто»).
   */
  setProviders = async (model: string, providers: readonly string[]): Promise<void> => {
    await request('state', { model, providers })
    await this.pull()
  }

  /** Опции настроек: служебная модель, переключатели и приоритет агрегаторов, набор моделей пикера. */
  setOptions = async (patch: {
    sideModel?: string | null
    aggregators?: Partial<Record<AggId, boolean>>
    aggPriority?: readonly string[]
    crossAggFallback?: boolean
    priceGuard?: 'off' | 'warn' | 'block'
    enabledModels?: readonly string[]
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
  }): Promise<void> => {
    await request('state', patch)
    await this.pull()
    // Варианты выбора на сервере считаются по включённым агрегаторам —
    // после таких опций каталог надо перечитать, а не ждать опрос состояния.
    if (patch.aggregators !== undefined) await this.reloadCatalog()
  }

  /**
   * Изменить секцию «Компакт» или «Прюнер» в cordis.patch.yml профиля.
   *
   * Сервер сам сохраняет `.bak` и перезагружает профиль; `restart: true` в
   * ответе означает, что смена применится только после перезапуска DSH.
   */
  setCompactionConfig = async (
    section: 'compact' | 'pruner',
    options: Record<string, unknown>,
  ): Promise<CompactionConfigReply> => {
    const reply = await request<CompactionConfigReply>('compaction-config', { section, options })
    await this.pull()
    return reply
  }

  /** Проверить ключ агрегатора; принятый ключ сервер сразу сохраняет в хранилище. */
  balanceCheck = async (agg: AggId, key: string): Promise<AggBalanceReply> => {    const reply = await request<AggBalanceReply>('balance-check', { agg, key })
    // Ключ записан — перечитываем состояние и каталог: варианты провайдеров
    // появляются только у агрегаторов с сохранённым ключом.
    if (reply.saved) {
      await this.pull()
      await this.reloadCatalog()
    }
    return reply
  }

  /** Удалить сохранённый ключ агрегатора из хранилища учётных данных. */
  async removeKey(agg: AggId): Promise<void> {
    await request('key-remove', { agg })
    await this.pull()
    await this.reloadCatalog()
  }

  /** Каталог запрашивается один раз за жизнь вкладки. */
  catalog(): Promise<CatalogRow[]> {    this.catalogRequest ??= request<{ models: CatalogRow[]; error?: string | null }>('catalog').then((reply) => {
      // Пустой каталог из-за недоступности sravni-ai.ru показываем как ошибку,
      // а не как «подходящих моделей нет».
      if (reply.error !== undefined && reply.error !== null && reply.error !== '') throw new Error(reply.error)
      return reply.models
    })
    this.catalogRequest.catch(() => { this.catalogRequest = undefined })
    return this.catalogRequest
  }

  /** Перечитать каталог: варианты выбора зависят от включённых агрегаторов. */
  reloadCatalog(): Promise<CatalogRow[]> {
    this.catalogRequest = undefined
    return this.catalog()
  }

  /**
   * Проверить возможности выбранных провайдеров модели пробными запросами.
   *
   * Это единственный способ узнать правду: каталог sravni-ai.ru per-provider
   * возможностей не отдаёт, карта Polza для изображений врёт, а фильтр Polza
   * снимает провайдера уже в момент запроса. Каждый запрос — десятки токенов,
   * то есть доли копейки; вызывается только по явному подтверждению
   * пользователя в настройках.
   */
  probeModel = async (model: string, _features?: readonly ('ping')[], signal?: AbortSignal): Promise<ProbeReply> =>
    request<ProbeReply>('probe', { model, features: ['ping'] }, signal)

  /** Пакетный пинг всех провайдеров одной модели (`agg` — только одного агрегатора). */
  probePingModel = async (model: string, agg?: AggId | null, signal?: AbortSignal): Promise<{
    results: { model: string; variant: string; agg: AggId; provider: string; ok: boolean; status: number; detail: string; costRub: number }[]
    skipped: { model: string; variant: string; reason: string }[]
    costRub: number
  }> => request('probe-ping-model', agg === undefined || agg === null ? { model } : { model, agg }, signal)

  /** Дата последнего обновления каталога и ошибка (если сеть не ответила). */
  catalogStatus = async (): Promise<CatalogStatus> => request<CatalogStatus>('catalog-status')

  /**
   * Проверить обновления (последний релиз GitHub).
   * Сервер дедуплицирует одновременные проверки и сам кэширует результат.
   */
  checkUpdates = async (): Promise<UpdateView> => {
    const reply = await request<{ status: UpdateView['status']; version: string | null; url: string | null; message: string }>('updates-check', {})
    return { status: reply.status, current: this.view.state?.update.current ?? '', version: reply.version, url: reply.url, message: reply.message }
  }

  /**
   * Форс-обновление каталога с sravni-ai.ru (игнорирует TTL кэша сервера).
   * Возвращает новый статус: дату обновления или ошибку сети.
   */
  refreshCatalog = async (): Promise<CatalogStatus> => request<CatalogStatus>('catalog-refresh', {})

  /** Расход сессии: null — вызовов моделей ещё не было. */
  async spendOf(sessionId: string): Promise<SpendView | null> {
    const reply = await request<{ spend: SpendView | null }>(`spend?session=${encodeURIComponent(sessionId)}`)
    return reply.spend
  }

  /**
   * Сбросить накопленные показания калькулятора текущей сессии.
   * История разговора и файлы Harness не затрагиваются.
   */
  async resetSpend(sessionId: string): Promise<void> {
    await request<{ ok: boolean }>('spend/reset', { session: sessionId })
  }

  /**
   * Снять остановку стоп-крана по решению человека.
   *
   * `continue` открывает ровно один следующий вызов: если шлюз снова подменит
   * провайдера, остановка сработает заново. `confirmed: false` — снимать было
   * нечего (остановки нет или она из прошлого хода); это не ошибка.
   */
  async confirmGuard(sessionId: string, action: 'continue' | 'retry' | 'dismiss' = 'continue'): Promise<boolean> {
    const reply = await request<{ confirmed: boolean }>('guard/continue', { session: sessionId, action })
    return reply.confirmed
  }

  /**
   * Балансы активных агрегаторов (только включённые и с сохранённым ключом).
   *
   * Сервер сам кэширует обращения к агрегаторам на 60 секунд, поэтому частые
   * вызовы — после ответа в чате или по клику — не превращаются в шквал
   * запросов к аккаунт-API. `force` перепроверяет баланс вопреки кэшу.
   */
  async balancesOf(force = false): Promise<AggBalanceBrief[]> {
    const reply = await request<BalancesView>(`balances${force ? '?refresh=1' : ''}`)
    return reply.balances
  }

  /** Сессии Harness с диагнозом: что сломалось и с какого seq откатывать. */
  async damagedSessions(query = ''): Promise<SessionsView> {
    return request<SessionsView>(`sessions.damaged${query.trim() === '' ? '' : `?q=${encodeURIComponent(query.trim())}`}`)
  }

  /** Откат хвоста сессии до `dropFromSeq` (сервер хранит бэкап и пересобирает файл). */
  async repairSession(path: string, dropFromSeq: number | null = null): Promise<SessionRepairView> {
    return request<SessionRepairView>('sessions.repair', { path, dropFromSeq })
  }

  /** Удалить сессию (с бэкапом вне каталога сессий). */
  async deleteSession(path: string): Promise<SessionDeleteView> {
    return request<SessionDeleteView>('sessions.delete', { path })
  }
}

export function useRemote(remote: Remote): View {
  return useSyncExternalStore(remote.subscribe, remote.read)
}
