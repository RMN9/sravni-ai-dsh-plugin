// Настройки плагина из UI: $DSH_HOME/sravni-ai/settings.json.
// Хранит выбранный вариант провайдера/агрегатора для каждой модели пикера.
import { readFile } from 'node:fs/promises'
import { writeFileAtomic } from './atomic.ts'
import { AGG_IDS, type AggId } from './catalog.ts'

export interface SravniPrefs {
  /** Выбор варианта на модель: `auto:agent`, `auto:chat` или `<agg>:<provider>`. */
  modelChoices: Record<string, string>
  /**
   * Ручной мультивыбор провайдеров на модель в порядке приоритета:
   * `<agg>:<provider>`; пусто или отсутствие ключа — режим «Авто».
   */
  modelProviders: Record<string, string[]>
  /** Только 152-ФЗ; null — берётся из конфига плагина. */
  only152fz: boolean | null
  /** Служебная модель; null или 'auto' — авто-выбор, 'disabled' — не использовать. */
  sideModel: string | null
  /** Переключатели агрегаторов; отсутствующий ключ — берётся из конфига плагина. */
  aggregators: Partial<Record<AggId, boolean>>
  /** Приоритет агрегаторов: верхний — основной, ниже — резервные. */
  aggPriority: AggId[]
  /** Фолбек между агрегаторами при нулевом балансе; null — выключен. */
  crossAggFallback: boolean | null
  /** Модели, включённые в пикер; пустой список — ни одна не выбрана. */
  enabledModels: string[]
}

export const DEFAULT_CHOICE = 'auto:agent'
export const SIDE_DISABLED = 'disabled'

const DEFAULTS: SravniPrefs = {
  modelChoices: {}, modelProviders: {}, only152fz: null, sideModel: null,
  aggregators: {}, aggPriority: [], crossAggFallback: null, enabledModels: [],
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

  constructor(private readonly path: string) {}

  current(): SravniPrefs {
    return this.value
  }

  choiceOf(model: string): string {
    return this.value.modelChoices[model] ?? DEFAULT_CHOICE
  }

  /** Ручной список провайдеров модели в порядке приоритета; пусто — режим «Авто». */
  providersOf(model: string): string[] {
    return this.value.modelProviders[model] ?? []
  }

  /** Завершение текущей/последней загрузки: HTTP-обработчики ждут его перед чтением. */
  ready(): Promise<void> {
    return this.pending
  }

  load(): Promise<void> {
    this.pending = this.pending.then(async () => {
      try {
        this.value = normalize({ ...DEFAULTS, ...JSON.parse(await readFile(this.path, 'utf8')) as object })
      } catch { /* по умолчанию */ }
    })
    return this.pending
  }

  /** Опции из раздела настроек: 152-ФЗ, служебная модель, переключатели и приоритет агрегаторов, набор моделей. */
  setOptions(patch: {
    only152fz?: boolean
    sideModel?: string | null
    aggregators?: Partial<Record<AggId, boolean>>
    aggPriority?: readonly string[]
    crossAggFallback?: boolean
    enabledModels?: readonly string[]
  }): Promise<SravniPrefs> {
    return this.transact(current => {
      const aggregators = { ...current.aggregators }
      for (const [agg, value] of Object.entries(patch.aggregators ?? {})) {
        if (typeof value === 'boolean') aggregators[agg as AggId] = value
      }
      return {
        modelChoices: current.modelChoices,
        modelProviders: current.modelProviders,
        only152fz: typeof patch.only152fz === 'boolean' ? patch.only152fz : current.only152fz,
        sideModel: patch.sideModel !== undefined
          ? (patch.sideModel === null || patch.sideModel.trim() === '' || patch.sideModel === 'auto' ? null : patch.sideModel.trim())
          : current.sideModel,
        aggregators,
        aggPriority: patch.aggPriority === undefined
          ? current.aggPriority
          : [...new Set(patch.aggPriority.filter(agg => (AGG_IDS as readonly string[]).includes(agg)))] as AggId[],
        crossAggFallback: typeof patch.crossAggFallback === 'boolean' ? patch.crossAggFallback : current.crossAggFallback,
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
  const rawPriority = raw['aggPriority']
  return {
    modelChoices,
    modelProviders,
    only152fz: typeof raw['only152fz'] === 'boolean' ? raw['only152fz'] : null,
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
    enabledModels: Array.isArray(raw['enabledModels'])
      ? [...new Set((raw['enabledModels'] as unknown[]).flatMap(id => (typeof id === 'string' && id !== '' ? [id] : [])))]
      : [],
  }
}

export type { AggId }
