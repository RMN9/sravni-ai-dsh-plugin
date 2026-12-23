// Настройки плагина из UI: $DSH_HOME/sravni-ai/settings.json.
// Хранит выбранный вариант провайдера/агрегатора для каждой модели пикера.
import { readFile } from 'node:fs/promises'
import { writeFileAtomic } from './atomic.ts'
import { AGG_IDS, type AggId } from './catalog.ts'

/** Что известно о провайдере после единственной пользовательской проверки — пинга. */
export interface ProviderCaps {
  /** Пинговался ли провайдер после последней проверки (true — жив и ответил). */
  ping?: boolean
  /** Когда проверяли, мс. */
  at: number
}

export interface SravniPrefs {
  /** Выбор варианта на модель: `auto:agent`, `auto:chat` или `<agg>:<provider>`. */
  modelChoices: Record<string, string>
  /**
   * Ручной мультивыбор провайдеров на модель в порядке приоритета:
   * `<agg>:<provider>`; пусто или отсутствие ключа — режим «Авто».
   */
  modelProviders: Record<string, string[]>
  /**
   * Результаты пользовательских проверок провайдеров, ключ
   * `<agg>/<model>/<provider>`. Заполняется кнопкой «Проверить» в настройках:
   * возможности различаются по апстримам, и каталог их не сообщает.
   */
  providerCaps: Record<string, ProviderCaps>
  /** Служебная модель; null или 'auto' — авто-выбор, 'disabled' — не использовать. */
  sideModel: string | null
  /** Переключатели агрегаторов; отсутствующий ключ — берётся из конфига плагина. */
  aggregators: Partial<Record<AggId, boolean>>
  /** Приоритет агрегаторов: верхний — основной, ниже — резервные. */
  aggPriority: AggId[]
  /** Фолбек между агрегаторами при нулевом балансе; null — выключен. */
  crossAggFallback: boolean | null
  /**
   * Ценовой предохранитель: off — не вмешиваться, warn — предупреждать о
   * скачке тарифа, block — останавливать запрос до подтверждения повтором.
   */
  priceGuard: 'off' | 'warn' | 'block' | null
  /** Модели, включённые в пикер; пустой список — ни одна не выбрана. */
  enabledModels: string[]
  /**
   * Прямой маршрут Google AI работает на бесплатном уровне: действуют лимиты
   * запросов, поэтому плагин выдерживает интервал между запросами модели.
   * По умолчанию включено: ключ AI Studio чаще всего бесплатный, и без
   * лимитера первый же ход упирается в 429. Владелец платного биллинга
   * снимает галочку — тогда запросы идут без пауз.
   */
  googleFreeTier: boolean
  /**
   * Очистка контекста (дедупликация tool+args, старые ошибки): auto — по
   * тарифу (скидка на кэш → пакетно, иначе — каждый ход), batch, every-turn,
   * off. Null — как auto.
   */
  contextPrune: 'auto' | 'batch' | 'every-turn' | 'off' | null
  /** Сколько последних раундов очистка не трогает. Null — 1. */
  contextPruneProtectedTurns: number | null
  /** Прогрев кэша (Keep-Alive): off по умолчанию, dry — только запись решения, on — пинги. */
  keepAlive: 'off' | 'dry' | 'on' | null
  /** Сколько пингов Keep-Alive максимум за одну паузу. Null — 2. */
  keepAliveMaxPings: number | null
  /** Период пингов Keep-Alive (минуты), заодно оценка TTL кэша. Null — 5. */
  keepAliveIntervalMinutes: number | null
  /** Минимальная цена входа (₽/1М), ниже которой прогрев не включается. Null — 50. */
  keepAliveMinInputPriceRub: number | null
  /** Минимальный контекст (токенов), при котором пинг имеет смысл. Null — 30000. */
  keepAliveMinContextTokens: number | null
  /** Максимальная пауза (минуты): дольше — не греем. Null — 25. */
  keepAliveMaxPauseMinutes: number | null
  /**
   * Предохранитель одной проверки возможностей, ₽. Null — из конфига плагина
   * (`probeMaxTotalRub`). Нужен, чтобы проверить дорогую модель, где точечный
   * вызов дороже 1 ₽.
   */
  probeMaxTotalRub: number | null
  /** Порог цены входа (₽/1М) для проверки возможностей. Null — из конфига плагина. */
  probeMaxInputPriceRub: number | null
}

export const DEFAULT_CHOICE = 'auto:agent'
export const SIDE_DISABLED = 'disabled'

const DEFAULTS: SravniPrefs = {
  modelChoices: {}, modelProviders: {}, providerCaps: {}, sideModel: null,
  aggregators: {}, aggPriority: [], crossAggFallback: null, priceGuard: null, enabledModels: [],
  googleFreeTier: true,
  contextPrune: null, contextPruneProtectedTurns: null, keepAlive: null,
  keepAliveMaxPings: null, keepAliveIntervalMinutes: null,
  keepAliveMinInputPriceRub: null, keepAliveMinContextTokens: null, keepAliveMaxPauseMinutes: null,
  probeMaxTotalRub: null, probeMaxInputPriceRub: null,
}

function validChoice(value: string): string | null {
  if (value === 'auto:agent' || value === 'auto:chat') return value
  const sep = value.indexOf(':')
  if (sep <= 0) return null
  const agg = value.slice(0, sep)
  if (!(AGG_IDS as readonly string[]).includes(agg)) return null
  const provider = value.slice(sep + 1)
  return provider === '' ? null : value
}

export class PrefsStore {
  private value: SravniPrefs = { ...DEFAULTS }
  private pending = Promise.resolve()
  /** Файл настроек прочитан: пользователь уже сохранял раздел Sravni-AI. */
  private saved = false

  constructor(private readonly path: string) {}

  current(): SravniPrefs {
    return this.value
  }

  /**
   * Есть ли сохранённые настройки на диске.
   *
   * До первого сохранения источник выбора моделей — конфиг плагина
   * (`selectedModels`); после — только `settings.json`, где пустой список
   * означает «ни одна модель не отмечена».
   */
  persisted(): boolean {
    return this.saved
  }

  choiceOf(model: string): string {
    // Явного выбора для модели нет: «Авто (кэш)» — не «любой провайдер любой
    // модели с таким же именем». Модели различаются по id, а не по name.
    return this.value.modelChoices[model] ?? DEFAULT_CHOICE
  }

  /** Ручной список провайдеров модели в порядке приоритета; пусто — режим «Авто». */
  providersOf(model: string): string[] {
    return this.value.modelProviders[model] ?? []
  }

  /** Известные возможности провайдера по результатам проверки в настройках. */
  capsOf(agg: AggId, model: string): ReadonlyMap<string, ProviderCaps> | undefined {
    const prefix = `${agg}/${model}/`
    let out: Map<string, ProviderCaps> | undefined
    for (const [key, caps] of Object.entries(this.value.providerCaps)) {
      if (!key.startsWith(prefix)) continue
      out ??= new Map()
      out.set(key.slice(prefix.length), caps)
    }
    return out
  }

  /** Сохранить результат пинга провайдера (кнопка в настройках). */
  setCaps(agg: AggId, model: string, provider: string, caps: { ping?: boolean }): Promise<SravniPrefs> {
    return this.transact(current => {
      const key = `${agg}/${model}/${provider}`
      const previous = current.providerCaps[key]
      return {
        ...current,
        providerCaps: {
          ...current.providerCaps,
          [key]: {
            ping: caps.ping ?? previous?.ping,
            at: Date.now(),
          },
        },
      }
    })
  }

  /** Завершение текущей/последней загрузки: HTTP-обработчики ждут его перед чтением. */
  ready(): Promise<void> {
    return this.pending
  }

  load(): Promise<void> {
    this.pending = this.pending.then(async () => {
      try {
        const raw = JSON.parse(await readFile(this.path, 'utf8')) as object
        this.value = normalize({ ...DEFAULTS, ...raw })
        this.saved = true
      } catch { /* по умолчанию */ }
    })
    return this.pending
  }

  /** Опции из раздела настроек: служебная модель, переключатели и приоритет агрегаторов, набор моделей. */
  setOptions(patch: {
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
  }): Promise<SravniPrefs> {
    return this.transact(current => {
      const aggregators = { ...current.aggregators }
      for (const [agg, value] of Object.entries(patch.aggregators ?? {})) {
        if (typeof value === 'boolean') aggregators[agg as AggId] = value
      }
      return {
        modelChoices: current.modelChoices,
        modelProviders: current.modelProviders,
        providerCaps: current.providerCaps,
        sideModel: patch.sideModel !== undefined
          ? (patch.sideModel === null || patch.sideModel.trim() === '' || patch.sideModel === 'auto' ? null : patch.sideModel.trim())
          : current.sideModel,
        aggregators,
        aggPriority: patch.aggPriority === undefined
          ? current.aggPriority
          : [...new Set(patch.aggPriority.filter(agg => (AGG_IDS as readonly string[]).includes(agg)))] as AggId[],
        crossAggFallback: typeof patch.crossAggFallback === 'boolean' ? patch.crossAggFallback : current.crossAggFallback,
        priceGuard: patch.priceGuard === 'off' || patch.priceGuard === 'warn' || patch.priceGuard === 'block' ? patch.priceGuard : current.priceGuard,
        googleFreeTier: typeof patch.googleFreeTier === 'boolean' ? patch.googleFreeTier : current.googleFreeTier,
    contextPrune: patch.contextPrune === 'auto' || patch.contextPrune === 'batch' || patch.contextPrune === 'every-turn' || patch.contextPrune === 'off'
      ? patch.contextPrune
      : current.contextPrune,
    contextPruneProtectedTurns: typeof patch.contextPruneProtectedTurns === 'number' && Number.isFinite(patch.contextPruneProtectedTurns) && patch.contextPruneProtectedTurns >= 0
      ? Math.floor(patch.contextPruneProtectedTurns)
      : current.contextPruneProtectedTurns,
    keepAlive: patch.keepAlive === 'off' || patch.keepAlive === 'dry' || patch.keepAlive === 'on'
      ? patch.keepAlive
      : current.keepAlive,
    keepAliveMaxPings: patch.keepAliveMaxPings === undefined
      ? current.keepAliveMaxPings
      : (typeof patch.keepAliveMaxPings === 'number' && Number.isFinite(patch.keepAliveMaxPings) && patch.keepAliveMaxPings >= 0
        ? Math.floor(patch.keepAliveMaxPings)
        : null),
    keepAliveIntervalMinutes: patch.keepAliveIntervalMinutes === undefined
      ? current.keepAliveIntervalMinutes
      : (typeof patch.keepAliveIntervalMinutes === 'number' && Number.isFinite(patch.keepAliveIntervalMinutes) && patch.keepAliveIntervalMinutes > 0
        ? patch.keepAliveIntervalMinutes
        : null),
    keepAliveMinInputPriceRub: patch.keepAliveMinInputPriceRub === undefined
      ? current.keepAliveMinInputPriceRub
      : (typeof patch.keepAliveMinInputPriceRub === 'number' && Number.isFinite(patch.keepAliveMinInputPriceRub) && patch.keepAliveMinInputPriceRub >= 0
        ? patch.keepAliveMinInputPriceRub
        : null),
    keepAliveMinContextTokens: patch.keepAliveMinContextTokens === undefined
      ? current.keepAliveMinContextTokens
      : (typeof patch.keepAliveMinContextTokens === 'number' && Number.isFinite(patch.keepAliveMinContextTokens) && patch.keepAliveMinContextTokens >= 0
        ? Math.floor(patch.keepAliveMinContextTokens)
        : null),
    keepAliveMaxPauseMinutes: patch.keepAliveMaxPauseMinutes === undefined
      ? current.keepAliveMaxPauseMinutes
      : (typeof patch.keepAliveMaxPauseMinutes === 'number' && Number.isFinite(patch.keepAliveMaxPauseMinutes) && patch.keepAliveMaxPauseMinutes > 0
        ? patch.keepAliveMaxPauseMinutes
        : null),
    probeMaxTotalRub: patch.probeMaxTotalRub === undefined
      ? current.probeMaxTotalRub
      : (typeof patch.probeMaxTotalRub === 'number' && Number.isFinite(patch.probeMaxTotalRub) && patch.probeMaxTotalRub >= 0
        ? patch.probeMaxTotalRub
        : null),
    probeMaxInputPriceRub: patch.probeMaxInputPriceRub === undefined
      ? current.probeMaxInputPriceRub
      : (typeof patch.probeMaxInputPriceRub === 'number' && Number.isFinite(patch.probeMaxInputPriceRub) && patch.probeMaxInputPriceRub >= 0
        ? patch.probeMaxInputPriceRub
        : null),
        enabledModels: patch.enabledModels === undefined
          ? current.enabledModels
          : [...new Set(patch.enabledModels.filter(id => typeof id === 'string' && id !== ''))],
      }
    })
  }

  setChoice(model: string, choice: string | null): Promise<SravniPrefs> {
    return this.transact(current => {
      const modelChoices = { ...current.modelChoices }
      const valid = choice === null ? null : validChoice(choice)
      if (valid === null) delete modelChoices[model]
      else modelChoices[model] = valid
      return { ...current, modelChoices }
    })
  }

  /**
   * Мультивыбор провайдеров модели: список `<agg>:<provider>` в порядке
   * приоритета. Пустой список или null возвращает модель в режим «Авто».
   */
  setProviders(model: string, providers: readonly string[] | null): Promise<SravniPrefs> {
    return this.transact(current => {
      const modelProviders = { ...current.modelProviders }
      const list = providers === null ? [] : providers.flatMap(id => {
        const valid = validChoice(id)
        return valid === null || valid === 'auto:agent' || valid === 'auto:chat' ? [] : [valid]
      })
      const unique = [...new Set(list)]
      if (unique.length === 0) delete modelProviders[model]
      else modelProviders[model] = unique
      return { ...current, modelProviders }
    })
  }

  private transact(update: (current: SravniPrefs) => SravniPrefs): Promise<SravniPrefs> {
    const operation = this.pending.then(async () => {
      const next = update(this.value)
      await writeFileAtomic(this.path, `${JSON.stringify(next, null, 2)}\n`)
      this.value = next
      this.saved = true
      return next
    })
    this.pending = operation.then(() => {}, () => {})
    return operation
  }
}

function normalize(raw: Record<string, unknown>): SravniPrefs {
  const rawChoices = raw['modelChoices']
  const modelChoices = rawChoices !== null && typeof rawChoices === 'object'
    ? Object.fromEntries(Object.entries(rawChoices as Record<string, unknown>).flatMap(([model, value]) => {
      if (model === '') return []
      const valid = typeof value === 'string' ? validChoice(value) : null
      return valid === null ? [] : [[model, valid] as const]
    }))
    : {}
  const rawProviders = raw['modelProviders']
  const modelProviders = rawProviders !== null && typeof rawProviders === 'object'
    ? Object.fromEntries(Object.entries(rawProviders as Record<string, unknown>).flatMap(([model, value]) => {
      if (model === '' || !Array.isArray(value)) return []
      const list = [...new Set(value.flatMap(id => {
        const valid = typeof id === 'string' ? validChoice(id) : null
        return valid === null || valid === 'auto:agent' || valid === 'auto:chat' ? [] : [valid]
      }))]
      return list.length === 0 ? [] : [[model, list] as const]
    }))
    : {}
  const rawCaps = raw['providerCaps']
  const providerCaps = rawCaps !== null && typeof rawCaps === 'object'
    ? Object.fromEntries(Object.entries(rawCaps as Record<string, unknown>).flatMap(([key, value]) => {
      if (key === '' || value === null || typeof value !== 'object') return []
      const entry = value as Record<string, unknown>
      const at = typeof entry['at'] === 'number' && Number.isFinite(entry['at']) ? entry['at'] : 0
      const caps: ProviderCaps = {
        ...typeof entry['ping'] === 'boolean' ? { ping: entry['ping'] } : {},
        at,
      }
      return [[key, caps] as const]
    }))
    : {}
  const rawPriority = raw['aggPriority']
  return {
    modelChoices,
    modelProviders,
    providerCaps,
    sideModel: typeof raw['sideModel'] === 'string' && raw['sideModel'].trim() !== '' && raw['sideModel'] !== 'auto' ? raw['sideModel'].trim() : null,
    aggregators: Object.fromEntries(AGG_IDS.flatMap(agg => {
      const value = raw['aggregators'] !== null && typeof raw['aggregators'] === 'object'
        ? (raw['aggregators'] as Record<string, unknown>)[agg]
        : undefined
      return typeof value === 'boolean' ? [[agg, value] as const] : []
    })),
    aggPriority: Array.isArray(rawPriority)
      ? [...new Set(rawPriority.flatMap(agg => ((AGG_IDS as readonly string[]).includes(agg as string) ? [agg as AggId] : [])))]
      : [],
    crossAggFallback: typeof raw['crossAggFallback'] === 'boolean' ? raw['crossAggFallback'] : null,
    priceGuard: raw['priceGuard'] === 'off' || raw['priceGuard'] === 'warn' || raw['priceGuard'] === 'block' ? raw['priceGuard'] : null,
    // Отсутствие поля в файле — «как по умолчанию», а не «выключено»: настройки
    // старого формата не должны молча отключать лимитер бесплатного уровня.
    googleFreeTier: raw['googleFreeTier'] !== false,
    enabledModels: Array.isArray(raw['enabledModels'])
      ? [...new Set((raw['enabledModels'] as unknown[]).flatMap(id => (typeof id === 'string' && id !== '' ? [id] : [])))]
      : [],
    contextPrune: raw['contextPrune'] === 'batch' || raw['contextPrune'] === 'every-turn' || raw['contextPrune'] === 'off'
      ? raw['contextPrune']
      : null,
    contextPruneProtectedTurns: typeof raw['contextPruneProtectedTurns'] === 'number' && Number.isFinite(raw['contextPruneProtectedTurns'])
      && raw['contextPruneProtectedTurns'] >= 0
      ? Math.floor(raw['contextPruneProtectedTurns'])
      : null,
    keepAlive: raw['keepAlive'] === 'off' || raw['keepAlive'] === 'dry' || raw['keepAlive'] === 'on'
      ? raw['keepAlive']
      : null,
    keepAliveMaxPings: typeof raw['keepAliveMaxPings'] === 'number' && Number.isFinite(raw['keepAliveMaxPings'])
      && raw['keepAliveMaxPings'] >= 0
      ? Math.floor(raw['keepAliveMaxPings'])
      : null,
    keepAliveIntervalMinutes: typeof raw['keepAliveIntervalMinutes'] === 'number' && Number.isFinite(raw['keepAliveIntervalMinutes'])
      && raw['keepAliveIntervalMinutes'] > 0
      ? raw['keepAliveIntervalMinutes']
      : null,
    keepAliveMinInputPriceRub: typeof raw['keepAliveMinInputPriceRub'] === 'number' && Number.isFinite(raw['keepAliveMinInputPriceRub'])
      && raw['keepAliveMinInputPriceRub'] >= 0
      ? raw['keepAliveMinInputPriceRub']
      : null,
    keepAliveMinContextTokens: typeof raw['keepAliveMinContextTokens'] === 'number' && Number.isFinite(raw['keepAliveMinContextTokens'])
      && raw['keepAliveMinContextTokens'] >= 0
      ? Math.floor(raw['keepAliveMinContextTokens'])
      : null,
    keepAliveMaxPauseMinutes: typeof raw['keepAliveMaxPauseMinutes'] === 'number' && Number.isFinite(raw['keepAliveMaxPauseMinutes'])
      && raw['keepAliveMaxPauseMinutes'] > 0
      ? raw['keepAliveMaxPauseMinutes']
      : null,
    probeMaxTotalRub: typeof raw['probeMaxTotalRub'] === 'number' && Number.isFinite(raw['probeMaxTotalRub'])
      && raw['probeMaxTotalRub'] >= 0
      ? raw['probeMaxTotalRub']
      : null,
    probeMaxInputPriceRub: typeof raw['probeMaxInputPriceRub'] === 'number' && Number.isFinite(raw['probeMaxInputPriceRub'])
      && raw['probeMaxInputPriceRub'] >= 0
      ? raw['probeMaxInputPriceRub']
      : null,
  }
}

export type { AggId }
