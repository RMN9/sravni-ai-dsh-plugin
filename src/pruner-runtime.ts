// Мост между основным плагином (`src/index.ts`) и отдельной записью нашего
// прюнера (`src/context-pruner-entry.ts`): вход прюнера живёт в cordis-группе
// `compaction`, но цены тарифа, окно контекста, токен-метр и наблюдение
// кэша — в основном плагине (каталог и журнал расхода).
//
// Общий модуль в одном бандле — это модульный синглтон: `apply` основного
// плагина кладёт сюда функции, а запись прюнера читает их лениво на каждом
// шаге (хуки готовы к моменту первого хода, потому что оба плагина уже
// загружены). Без основного плагина (отдельная запись) хуки пусты — прюнер
// работает с безопасными пустыми значениями.
import type { Session } from '@deepseek-ai/dsh-session'
import type { Prices } from './catalog.ts'

export interface PrunerRuntimeHooks {
  /** Цены выбранного тарифа для маршрута модели. */
  pricesOf: (provider: string | undefined, model: string | undefined) => Prices | undefined
  /** Контекстное окно модели из каталога. */
  contextWindowOf: (model: string | undefined) => number | undefined
  /** Токен-метр сессии: только `measure(session).totalTokens`. */
  tokenMeter: () => { measure(session: Session): { totalTokens: number } } | undefined
  /** Наблюдалось ли в этой сессии чтение кэша (`cache_read > 0`) по usage API. */
  cacheObserved: (session: Session) => boolean
}

let hooks: PrunerRuntimeHooks | undefined

/** Основной плагин публикует свои хуки (и снимает их при выгрузке). */
export function setPrunerRuntimeHooks(next: PrunerRuntimeHooks | undefined): void {
  hooks = next
}

/** Текущие хуки прюнера; без основного плагина — пустые значения. */
export function getPrunerRuntimeHooks(): PrunerRuntimeHooks {
  return hooks ?? {
    pricesOf: () => undefined,
    contextWindowOf: () => undefined,
    tokenMeter: () => undefined,
    cacheObserved: () => false,
  }
}
