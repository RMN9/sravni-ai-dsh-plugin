// Расчёт «Экономии» от наших модулей сжатия/очистки (страница настроек и
// поповер калькулятора). Чистые формулы без DSH и I/O: пригодны для
// серверной/клиентской части и офлайн-проверок.
//
// Что считается:
// - custom-compact (наш `sravni-cheap-compaction`): при каждом срабатывании
//   сжатия прибавляем `tokensBefore + 1500` к сэкономленным токенам, а к
//   сумме — стоимость предотвращённого вызова по текущему тарифу модели:
//   `tokensBefore` по эффективной ставке входа (с учётом кэша) + `1500` по
//   `tok_out`.
// - custom-pruner (наш `context-pruner`): на каждом ходе прибавляем объём
//   токенов, скрытых плейсхолдерами в текущем окне (`activePrunedTokens`), к
//   счётчику, а к сумме — их стоимость по текущей эффективной ставке входа.
// - Итого — сумма обоих счётчиков за сессию.
import type { Prices } from './catalog.ts'

/** Сколько токенов «стоит» один предотвращённый вызов (в ответ модели). */
export const COMPACT_SAVED_OUTPUT_TOKENS = 1500

/** Эффективная ставка входного токена (₽ за 1M): кэш дешевле входа → кэш, иначе вход. */
export function effectiveInputRate(prices: Prices | undefined | null): number | null {
  if (prices === undefined || prices === null) return null
  const input = prices.tok_in
  if (typeof input !== 'number' || !Number.isFinite(input) || input < 0) return null
  const cache = prices.tok_cache
  const hasDiscount = typeof cache === 'number' && Number.isFinite(cache) && cache >= 0 && cache < input
  return hasDiscount ? cache : input
}

/**
 * Сэкономленное одним срабатыванием нашего компакта.
 *
 * @param tokensBefore - токены сжатого диапазона (до сжатия).
 * @param prices - текущий тариф модели.
 * @returns токены (tokensBefore + 1500) и рубли — стоимость предотвращённого
 * вызова: tokensBefore × эффективная ставка входа + 1500 × tok_out.
 */
export function compactSaving(
  tokensBefore: number,
  prices: Prices | undefined | null,
): { tokens: number; rub: number } {
  const tokens = Math.max(0, tokensBefore) + COMPACT_SAVED_OUTPUT_TOKENS
  const inputRate = effectiveInputRate(prices)
  const outputRate = prices !== undefined && prices !== null && typeof prices.tok_out === 'number' && Number.isFinite(prices.tok_out)
    ? prices.tok_out
    : null
  const rub = inputRate === null && outputRate === null
    ? 0
    : (Math.max(0, tokensBefore) * (inputRate ?? 0) + COMPACT_SAVED_OUTPUT_TOKENS * (outputRate ?? 0)) / 1_000_000
  return { tokens, rub }
}

/**
 * Сэкономленное одним ходом нашего прюнера: токены, скрытые плейсхолдерами
 * в текущем окне, и их стоимость по эффективной ставке входа.
 */
export function prunerSaving(
  activePrunedTokens: number,
  prices: Prices | undefined | null,
): { tokens: number; rub: number } {
  const tokens = Math.max(0, activePrunedTokens)
  const rate = effectiveInputRate(prices)
  return { tokens, rub: rate === null ? 0 : (tokens * rate) / 1_000_000 }
}
