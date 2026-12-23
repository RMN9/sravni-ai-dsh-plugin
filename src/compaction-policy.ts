// Политика очистки по тарифам калькулятора (цены офферов sravni-ai.ru).
//
// Режим выбирается здесь, а не списком имён моделей: у дорогих моделей с
// дешёвым кэшем очистка сбрасывает прогретый префикс, поэтому её делают
// пакетом по жёсткому порогу; без скидки на кэш префикс не жалко — можно
// чистить каждый ход. Модуль чистый (без DSH), пригоден для серверной и
// клиентской части и для автономных проверок.
import type { Prices } from './catalog.ts'

/** Как часто чистить контекст. */
export type PruneMode =
  /** `tok_cache < tok_in`: кэш дешёвый только при попадании — чистим пакетно. */
  | 'batch'
  /** Нет скидки на кэш (или цен нет): сброс префикса почти ничего не стоит — каждый ход. */
  | 'every-turn'
  /** Очистка выключена. */
  | 'off'

export interface PrunePolicyInput {
  mode?: PruneMode | 'auto' | null
  /** Доля окна модели, при которой включается пакетная очистка (0 < x ≤ 1). */
  thresholdRatio: number
  /** Если в каталоге есть проценты контекста — предел токенов (при 0 не используется). */
  thresholdTokens: number
}

/**
 * Есть ли у тарифа скидка на чтение кэша: кэш дешевле обычного входа.
 * `tok_cache === null` и некорректные цены скидкой не считаются.
 *
 * @param cacheObserved - в сессии API уже вернул `cache_read > 0`, а цену
 * `tok_cache` каталог не знает: кэш у модели реально есть (это факт из
 * ответа), поэтому считаем режим пакетным (не сбрасываем кэш каждый ход).
 */
export function cacheDiscount(prices: Prices | undefined | null, cacheObserved = false): boolean {
  if (prices === undefined || prices === null) return cacheObserved
  const cached = prices.tok_cache
  const full = prices.tok_in
  if (typeof cached !== 'number' || typeof full !== 'number') return cacheObserved
  if (!Number.isFinite(cached) || !Number.isFinite(full)) return cacheObserved
  return full > 0 && cached >= 0 && cached < full
}

/**
 * Режим очистки: явный выбор пользователя сильнее авто-режима.
 * Авто-режим: тариф с дешёвым кэшем → пакетно, иначе → каждый ход.
 * Факт «кэш в ответе есть, а цены нет» (`cacheObserved`) тоже ведёт к пакету.
 */
export function decidePruneMode(
  choice: PruneMode | 'auto' | null | undefined,
  prices: Prices | undefined | null,
  cacheObserved = false,
): PruneMode {
  if (choice === 'off' || choice === 'batch' || choice === 'every-turn') return choice
  return cacheDiscount(prices, cacheObserved) ? 'batch' : 'every-turn'
}

/**
 * Порог пакетной очистки в токенах.
 *
 * Из `context` (окно модели из каталога), `thresholdRatio` и
 * `thresholdTokens`: берётся меньшее из доли окна и явного предела, но не
 * меньше `minTokens` (чтобы очистка не срабатывала на маленькой истории).
 */
export function pruneThresholdTokens(input: PrunePolicyInput, contextWindow: number | undefined | null): number {
  const ratioBound = typeof contextWindow === 'number' && Number.isFinite(contextWindow) && contextWindow > 0
    ? Math.floor(contextWindow * input.thresholdRatio)
    : Number.POSITIVE_INFINITY
  const explicitBound = input.thresholdTokens > 0 ? input.thresholdTokens : Number.POSITIVE_INFINITY
  const bound = Math.min(ratioBound, explicitBound)
  return Number.isFinite(bound) ? Math.max(1, bound) : 64_000
}

export interface KeepAlivePolicyInput {
  /** Включён ли прогрев. */
  enabled: boolean
  /** Минимальная цена входа (₽ за 1М), при которой прогрев разрешён. */
  minInputPriceRub: number
  /** Минимальный контекст (токенов), при котором прогрев имеет смысл. */
  minContextTokens: number
  /** Таймаут кэша: этот интервал обновляет кэш после паузы. */
  minIntervalMinutes: number
  /** Максимальная пауза, после которой прогрев считается бессмысленным. */
  maxPauseMinutes: number
}

export interface KeepAliveDecision {
  allowed: boolean
  reason: string
}

/**
 * Разрешает ли политика прогрев для выбранного тарифа и объёма контекста.
 *
 * Дорогие модели отбираются ценой входа: `tok_in >= minInputPriceRub`, при этом
 * нужна скидка на кэш и фактически использованный кэш (иначе греть нечего).
 * Бесплатные и «флэшевые» тарифы отсекаются без списка имён. Google (нет
 * рублёвых цен) и тарифы с `tok_cache === null` не проходят.
 */
export function keepAliveAllowed(
  policy: KeepAlivePolicyInput,
  prices: Prices | undefined | null,
  contextTokens: number | undefined | null,
): KeepAliveDecision {
  if (!policy.enabled) return { allowed: false, reason: 'выключен' }
  if (prices === undefined || prices === null) return { allowed: false, reason: 'нет тарифа' }
  const input = prices.tok_in
  if (typeof input !== 'number' || !Number.isFinite(input) || input <= 0) return { allowed: false, reason: 'нет цены входа' }
  if (input < policy.minInputPriceRub) return { allowed: false, reason: 'дешёвый вход' }
  if (!cacheDiscount(prices)) return { allowed: false, reason: 'нет скидки на кэш' }
  if (typeof contextTokens !== 'number' || !Number.isFinite(contextTokens) || contextTokens < policy.minContextTokens) {
    return { allowed: false, reason: 'малый контекст' }
  }
  return { allowed: true, reason: '' }
}

/**
 * План пингов на паузу: сколько раз и через какие интервалы.
 *
 * Учёт TTL кэша у провайдеров в каталоге нет — таблица в плане остаётся
 * только предложением. Без TTL каждый пинг оплачивает весь контекст по цене
 * кэша, поэтому по умолчанию интервал большой и один: `minIntervalMinutes` —
 * расчётный TTL, `pingCount` — сколько обновлений за паузу. Требуется
 * `pingEveryMinutes < maxPauseMinutes`.
 */
export function keepAliveIntervals(
  minIntervalMinutes: number,
  maxPauseMinutes: number,
): { pingEveryMinutes: number; pingCount: number } | null {
  if (!(minIntervalMinutes > 0) || !Number.isFinite(minIntervalMinutes)) return null
  if (!(maxPauseMinutes > 0) || !Number.isFinite(maxPauseMinutes)) return null
  if (minIntervalMinutes >= maxPauseMinutes) return null
  return { pingEveryMinutes: minIntervalMinutes, pingCount: Math.max(1, Math.floor(maxPauseMinutes / minIntervalMinutes)) }
}
