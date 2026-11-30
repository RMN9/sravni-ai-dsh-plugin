// Форматирование чисел для интерфейса. Свои копии, а не импорт из серверного
// каталога: браузерная сборка не должна тянуть node:fs и прочий серверный код.

/** 1234.56 → «1 234,6»: до одного знака после запятой, целая часть с пробелами. */
export function formatRub(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  const fixed = Math.round(value * 10) / 10
  return withGroups(fixed, 1)
}

/** Плашка расхода: два знака после запятой — «≈ 1,23 ₽». */
export function formatRub2(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  const fixed = Math.round(value * 100) / 100
  return withGroups(fixed, 2)
}

/**
 * Единый формат рублей для расхода (бейдж и поповер): копеечные суммы не
 * превращаются в «0,0 ₽» — меньше копейки показываются четырьмя знаками,
 * меньше рубля и остальное — двумя.
 */
export function formatRubSmart(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  if (value > 0 && value < 0.01) return withGroups(value, 4)
  return withGroups(value, 2)
}

function withGroups(value: number, digits: number): string {
  const text = value.toFixed(digits)
  const [int = '0', frac] = text.split('.')
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/gu, ' ')
  return frac === undefined ? grouped : `${grouped},${frac}`
}

/** Токены и прочие счётчики: «12 345». */
export function count(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  return String(Math.round(value)).replace(/\B(?=(\d{3})+(?!\d))/gu, ' ')
}

/** Доля в процентах: 0.42 → «42%», null → «—». */
export function percent(rate: number | null | undefined): string {
  return rate === null || rate === undefined || !Number.isFinite(rate) ? '—' : `${Math.round(rate * 100)}%`
}

/** Длина контекста: 200000 → «200K». */
export function contextLabel(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return ''
  if (tokens >= 1_000_000) return `${Math.round(tokens / 100_000) / 10}M`
  return `${Math.round(tokens / 1000)}K`
}
