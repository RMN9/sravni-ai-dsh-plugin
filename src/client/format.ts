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

/**
 * Стоимость ОДНОГО запроса: всегда три знака после запятой.
 *
 * Запрос стоит копейки, и два знака его искажают: 0,0365806 ₽ → «0,04» это
 * +9%, а 0,0051 ₽ → «0,01» это +96%. Третий знак — миллирубли — снимает
 * искажение до десятых долей процента и при этом ещё читается.
 * Стоимость сессии измеряется рублями, там третий знак был бы шумом: у неё
 * своя точность (`formatRubSession`).
 */
export function formatRubRequest(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  const abs = Math.abs(value)
  if (abs === 0) return '0'
  const normalized = abs < 0.0005 ? 0 : value
  return withGroups(normalized, 3).replace(/,0+$/u, '')
}

/**
 * Стоимость СЕССИИ: всегда два знака после запятой.
 *
 * Сессия — это уже рубли, где копейка и есть предел полезной точности:
 * «20,78 ₽». Хвостовые нули срезаются, иначе «ровно 20 ₽» читается как
 * «20,00» и похоже на сбой округления.
 */
export function formatRubSession(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  const abs = Math.abs(value)
  if (abs === 0) return '0'
  const normalized = abs < 0.005 ? 0 : value
  return withGroups(normalized, 2).replace(/,0+$/u, '')
}

/**
 * Деньги выровненной колонкой: два знака, у копеечных — три.
 *
 * Оставлено для строк, где величину заранее не знаешь: цена за 1М токенов
 * бывает и 0,4 ₽ и 390 ₽. Точность выбирается по величине — от 10 копеек два
 * знака, ниже три. Для строк «стоимость запроса» и «стоимость сессии» есть
 * свои функции: там точность задаёт смысл строки, а не её размер.
 */
export function formatRubFixed(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  const abs = Math.abs(value)
  if (abs === 0) return '0'
  const digits = abs >= 0.1 ? 2 : 3
  // −0 после округления — не «минус ноль»: знак берём только от суммы ≥ копейки.
  const normalized = abs < 0.0005 ? 0 : value
  return withGroups(normalized, digits).replace(/,0+$/u, '')
}

/**
 * Точное значение для подсказки: те же правила точности, что у
 * `formatRubAdaptive`, но для тултипа нужен явный знак «₽» без «≈».
 */
export function rubExact(value: number | null | undefined): string {
  const text = formatRubAdaptive(value)
  return text === '—' ? '—' : `${text} ₽`
}

/**
 * Деньги с адаптивной точностью: мелкие суммы не схлопываются в «0,0».
 *
 * Polza отдаёт стоимость запроса с точностью до 8 знаков (0,11334269 ₽).
 * Показывать её как «0,11» — не ошибка расчёта, но человек видит расхождение
 * с кабинетом, поэтому точность зависит от величины: меньше копейки — до 8
 * знаков, меньше рубля — до 6, дальше — до 2. Хвостовые нули убираются:
 * «0,15 ₽», «1,66 ₽», «0,00042391 ₽».
 */
export function formatRubAdaptive(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  const abs = Math.abs(value)
  const digits = abs === 0 ? 2 : abs < 0.01 ? 8 : abs < 1 ? 6 : 2
  const text = value.toFixed(digits)
  const [int = '0', frac] = text.split('.')
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/gu, ' ')
  if (frac === undefined) return grouped
  const trimmed = frac.replace(/0+$/u, '')
  return trimmed === '' ? grouped : `${grouped},${trimmed}`
}

/** Токены и прочие счётчики: «12 345». */
export function count(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  return String(Math.round(value)).replace(/\B(?=(\d{3})+(?!\d))/gu, ' ')
}

/** Компактный объём: 8 420 000 → «8,42M», 202 147 → «202K», 940 → «940». */
export function compactCount(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  const abs = Math.abs(value)
  if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(2).replace(/\./u, ',').replace(/0+$/u, '').replace(/,$/u, '')}M`
  if (abs >= 100_000) return `${Math.round(value / 1000)}K`
  if (abs >= 1000) return `${(value / 1000).toFixed(1).replace(/\./u, ',')}K`
  return String(Math.round(value))
}

/**
 * Объём сессии в токенах: «4,2M», «812K», «940».
 *
 * Отдельно от `compactCount`, потому что там «K» начинается с 100 000, а
 * сессия переваливает сотню тысяч почти сразу, и «202K» вместо «202 147»
 * читается легче. Хвостовые нули срезаются: «4,20M» выглядит как сбой.
 * Суффикс — латинский: «М» кириллицей неотличима от «M» на глаз, а рядом
 * стоит русское слово «токенов».
 */
export function tokenVolume(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value) || value <= 0) return '—'
  if (value >= 1_000_000) {
    return `${(value / 1_000_000).toFixed(2).replace(/\./u, ',').replace(/,?0+$/u, '')}M`
  }
  if (value >= 1000) return `${(value / 1000).toFixed(1).replace(/\./u, ',').replace(/,0$/u, '')}K`
  return String(Math.round(value))
}

/** Множитель роста: 48.3 → «48», 1.25 → «1,3». */
export function formatTimes(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '—'
  const rounded = value >= 100 ? Math.round(value) : Math.round(value * 10) / 10
  return String(rounded).replace('.', ',')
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
