// Плашка баланса активных сервисов внизу левого сайдбара
// (sidebar.footer.action): «[иконка] 16,80 ₽ · [иконка] 0 ₽» — только активные
// агрегаторы с ключами, без общей подписи «Sravni-AI».
//
// Показывается, только если есть включённый агрегатор с сохранённым ключом.
// Обновляется после завершения ответа в чате, раз в минуту, пока вкладка
// видима, и по клику — с перепроверкой вопреки кэшу сервера. Состояние плашки
// общее для всех мест (в сайдбаре и в разделе настроек): подписки живут на
// уровне плагина, а не компонента.
import { useEffect, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { formatRubSmart } from './format.ts'
import { AggIcon } from './parts.tsx'
import type { AggBalanceBrief, Remote } from './remote.ts'
import type { Translate } from './texts.ts'

/** Тихий опрос: сервер и сам кэширует балансы на 60 секунд. */
const POLL_MS = 60_000
const HIDDEN_RECHECK_MS = 10_000
/** Не чаще одного запроса в 5 секунд: ответы в чате могут идти подряд. */
const MIN_REFRESH_GAP_MS = 5_000
/** Иконки сервисов не сжимаются flex-контейнером и не мылятся. */
const ICON_STYLE: CSSProperties = { width: 14, height: 14, flexShrink: 0 }

/**
 * Баланс в одну строку: «26,6 ₽», «—» — агрегатор не отдал цифру.
 *
 * У прямого маршрута Google рублёвого баланса нет вовсе (оплата по ключу
 * Google): вместо прочерка показываем режим ключа — «бесплатный уровень»
 * или «по ключу» (см. `freeTier` в `AggBalanceBrief`).
 */
function amount(entry: AggBalanceBrief): string {
  if (entry.agg === 'google') return entry.freeTier === true ? 'бесплатный уровень' : 'по ключу Google'
  return entry.balanceRub === null ? '—' : `${formatRubSmart(entry.balanceRub)} ₽`
}

function label(entry: AggBalanceBrief): string {
  return `${entry.name} ${amount(entry)}`
}

/** Компактно: «17,34 ₽» без дробной части (для строки из нескольких балансов). */
function shortAmount(entry: AggBalanceBrief): string {
  if (entry.agg === 'google') return 'AI Studio'
  return entry.balanceRub === null ? '—' : `${compact(entry.balanceRub)} ₽`
}

/** До двух знаков, целые — без копеек: 17.34 → «17,34», 0 → «0». */
function compact(value: number): string {
  const fixed = Math.round(value * 100) / 100
  return fixed.toFixed(2).replace(/\.00$/u, '').replace('.', ',')
}

/** Итоговая сумма для узкого рейка: известные балансы складываются, «—» — как 0. */
function totalAmount(entries: readonly AggBalanceBrief[]): string {
  const total = entries.reduce((sum, entry) => sum + (entry.balanceRub ?? 0), 0)
  return `${compact(total)} ₽`
}

export function BalanceChip({ t, remote, wide }: {
  t: Translate
  remote: Remote
  /** Широкий сайдбар: иконки сервисов и суммы; в рейке — иконка и итог. Полная расшифровка — в title. */
  wide: boolean
}) {
  const [balances, setBalances] = useState<readonly AggBalanceBrief[] | null>(null)
  const [busy, setBusy] = useState(false)
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    const dispose = remote.watchBalances((next) => {
      if (alive.current) setBalances(next)
    }, (active) => {
      if (alive.current) setBusy(active)
    })
    return () => {
      alive.current = false
      dispose()
    }
  }, [remote])

  // Нет ни одного активного агрегатора с ключом — плашку не показываем.
  if (balances === null || balances.length === 0) return null

  const title = balances.map(label).join(' · ')
  const broken = balances.some(entry => !entry.ok)

  return (
    <button
      type="button"
      className={`sr-balance${wide ? '' : ' sr-narrow'}${broken ? ' sr-warn' : ''}`}
      data-sravni="balance-chip"
      title={`${t('balanceTitle')}: ${title}`}
      aria-label={`${t('balanceTitle')}: ${title}`}
      aria-busy={busy}
      onClick={() => {
        // Клик обновляет баланс с перепроверкой вопреки кэшу сервера
        // (и заодно кэшу самого клиента), как это сделано у плагина Polza.
        void remote.refreshBalances(true)
      }}
    >
      {wide ? (
        balances.map((entry, index) => (
          <span className="sr-balance-item" key={entry.agg}>
            {index > 0 ? <span className="sr-faint">·</span> : null}
            <AggIcon agg={entry.agg} size={14} style={ICON_STYLE} />
            <b>{shortAmount(entry)}</b>
          </span>
        ))
      ) : (
        <>
          <AggIcon agg={balances[0]?.agg ?? 'polza'} size={14} style={ICON_STYLE} />
          <b>{totalAmount(balances)}</b>
        </>
      )}
    </button>
  )
}
