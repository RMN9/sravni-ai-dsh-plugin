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

async function request<T>(path: string, body?: unknown): Promise<T> {
  // Адрес считается от document.baseURI: harness может быть открыт не из корня сайта.
  const response = await fetch(new URL(`api/sravni/${path}`, document.baseURI), body === undefined
    ? { headers: { accept: 'application/json' } }
    : { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json' }, body: JSON.stringify(body) })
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
  only152fz: boolean
  sideModel: string
  update: UpdateView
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

export type SpendView = SessionSpend & { cacheHitRate: number | null }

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

  /** Опции настроек: 152-ФЗ, служебная модель, переключатели и приоритет агрегаторов, набор моделей пикера. */
  setOptions = async (patch: {
    only152fz?: boolean
    sideModel?: string | null
    aggregators?: Partial<Record<AggId, boolean>>
    aggPriority?: readonly string[]
    crossAggFallback?: boolean
    enabledModels?: readonly string[]
  }): Promise<void> => {
    await request('state', patch)
    await this.pull()
    // Варианты выбора на сервере считаются по включённым агрегаторам и 152-ФЗ —
    // после таких опций каталог надо перечитать, а не ждать опрос состояния.
    if (patch.aggregators !== undefined || patch.only152fz !== undefined) await this.reloadCatalog()
  }

  /** Проверить ключ агрегатора; принятый ключ сервер сразу сохраняет в хранилище. */
  balanceCheck = async (agg: AggId, key: string): Promise<AggBalanceReply> => {
    const reply = await request<AggBalanceReply>('balance-check', { agg, key })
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
  catalog(): Promise<CatalogRow[]> {
    this.catalogRequest ??= request<{ models: CatalogRow[]; error?: string | null }>('catalog').then((reply) => {
      // Пустой каталог из-за недоступности sravni-ai.ru показываем как ошибку,
      // а не как «подходящих моделей нет».
      if (reply.error !== undefined && reply.error !== null && reply.error !== '') throw new Error(reply.error)
      return reply.models
    })
    this.catalogRequest.catch(() => { this.catalogRequest = undefined })
    return this.catalogRequest
  }

  /** Перечитать каталог: варианты выбора зависят от включённых агрегаторов и фильтра 152-ФЗ. */
  reloadCatalog(): Promise<CatalogRow[]> {
    this.catalogRequest = undefined
    return this.catalog()
  }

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
}

export function useRemote(remote: Remote): View {
  return useSyncExternalStore(remote.subscribe, remote.read)
}
