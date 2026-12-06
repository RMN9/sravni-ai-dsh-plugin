// Раздел «Sravni-AI» в настройках harness: сервисы и ключи с приоритетом, опции
// со служебной моделью сжатия, выбор моделей, мультивыбор провайдеров и справка
// по учёту расходов. Всё сохраняется в POST /api/sravni/state.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { ReactNode } from 'react'
import type { AggId } from '../catalog.ts'
import { formatRub } from './format.ts'
import type { CSSProperties } from 'react'
import { AggIcon, SravniMark } from './parts.tsx'
import { useRemote } from './remote.ts'
import type { AggBalanceReply, CatalogRow, CatalogStatus, ModelVariant, Prices, Remote, StateView, UpdateView } from './remote.ts'
import type { Translate } from './texts.ts'

interface Shared {
  t: Translate
  remote: Remote
}

/** Выполнить действие и показать его ошибку рядом, а не потерять в консоли. */
function useAction(): { busy: boolean; error: string | null; run: (action: () => Promise<unknown>) => void } {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const run = (action: () => Promise<unknown>) => {
    setBusy(true)
    setError(null)
    action()
      .catch((problem: unknown) => { setError(problem instanceof Error ? problem.message : String(problem)) })
      .finally(() => { setBusy(false) })
  }
  return { busy, error, run }
}

function Panel({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="sr-panel">
      <h3>{title}</h3>
      {hint === undefined ? null : <p className="sr-note">{hint}</p>}
      {children}
    </section>
  )
}

/** Компактный вывод остатка баланса и лимита ключа после проверки. */
function BalanceLine({ t, reply }: { t: Translate; reply: AggBalanceReply }) {
  if (reply.revoked) return <p className="sr-alert">{t('aggRevoked')}</p>
  const balance = reply.balance
  const key = reply.key
  // Ключ подтверждён только списком моделей: цифр баланса агрегатор не отдал.
  if (reply.ok && balance === null && key === null) return <p className="sr-note">{t('aggModelsOk')}</p>
  if (!reply.ok && balance === null && key === null) {
    return (
      <p className="sr-caution">
        {t('aggFail')}
        {reply.errors.length === 0 ? null : <span className="sr-faint"> {reply.errors.join(' · ')}</span>}
      </p>
    )
  }
  return (
    <div className="sr-agg-figs">
      <span>
        {t('aggBalance')}: <b>{balance?.amountRub ?? (balance?.available === null || balance?.available === undefined ? '—' : `${formatRub(balance.available)} ₽`)}</b>
        {balance?.available === null || balance?.available === undefined ? null
          : <span className="sr-faint"> · {t('aggAvailable', { amount: `${formatRub(balance.available)} ₽` })}</span>}
      </span>
      <span>
        {t('aggKeyLimit')}: <b>{key?.limitRub ?? (key?.limit === null || key?.limit === undefined ? '∞' : `${formatRub(key.limit)} ₽`)}</b>
        {key?.remainingRub === null || key?.remainingRub === undefined ? null
          : <span className="sr-faint"> · {t('aggKeyLimitOf', { amount: `${key.remainingRub} ₽` })}</span>}
      </span>
      {key?.usageDaily === null || key?.usageDaily === undefined ? null
        : <span className="sr-faint">{t('aggKeyUsage', { amount: `${formatRub(key.usageDaily)} ₽` })}</span>}
    </div>
  )
}

function Aggregators({ t, remote, state }: Shared & { state: StateView }) {
  const [keys, setKeys] = useState<Record<string, string>>({})
  const [replies, setReplies] = useState<Record<string, AggBalanceReply>>({})
  const [checking, setChecking] = useState<string | null>(null)
  const [removing, setRemoving] = useState<string | null>(null)
  const action = useAction()

  const toggle = (agg: AggId, enabled: boolean) => {
    action.run(() => remote.setOptions({ aggregators: { [agg]: enabled } }))
  }
  /** «Проверить и сохранить»: проверка и запись ключа в хранилище — одной кнопкой. */
  const check = (agg: AggId) => {
    const key = (keys[agg] ?? '').trim()
    if (key === '') return
    setChecking(agg)
    remote.balanceCheck(agg, key).then(
      (reply) => {
        setReplies(current => ({ ...current, [agg]: reply }))
        // Сохранённый ключ в поле больше не нужен — он уже в хранилище.
        if (reply.saved) setKeys(current => ({ ...current, [agg]: '' }))
      },
      (problem: unknown) => {
        setReplies(current => ({
          ...current,
          [agg]: {
            agg, ok: false, revoked: false, verifiedBy: null, saved: false, saveError: null,
            balance: null, key: null,
            errors: [problem instanceof Error ? problem.message : String(problem)],
          },
        }))
      },
    ).finally(() => { setChecking(null) })
  }
  const remove = (agg: AggId) => {
    setRemoving(agg)
    remote.removeKey(agg).then(
      () => {
        setKeys(current => ({ ...current, [agg]: '' }))
        setReplies(current => {
          const next = { ...current }
          delete next[agg]
          return next
        })
      },
      (problem: unknown) => { setReplies(current => ({ ...current, [agg]: {
        agg, ok: false, revoked: false, verifiedBy: null, saved: false, saveError: null,
        balance: null, key: null,
        errors: [problem instanceof Error ? problem.message : String(problem)],
      } })) },
    ).finally(() => { setRemoving(null) })
  }

  const priority = state.prefs.aggPriority.length > 0
    ? state.prefs.aggPriority
    : state.aggregators.map(agg => agg.id)
  const ordered = useMemo(() => {
    const rank = new Map(priority.map((agg, index) => [agg, index]))
    return [...state.aggregators].sort((a, b) => (rank.get(a.id) ?? a.id.length) - (rank.get(b.id) ?? b.id.length))
  }, [state.aggregators, priority.join(',')])
  const move = (agg: AggId, delta: -1 | 1) => {
    const list = ordered.map(entry => entry.id)
    const index = list.indexOf(agg)
    const target = index + delta
    if (index < 0 || target < 0 || target >= list.length) return
    ;[list[index], list[target]] = [list[target] as AggId, list[index] as AggId]
    action.run(() => remote.setOptions({ aggPriority: list }))
  }

  return (
    <Panel title={t('aggTitle')} hint={t('aggHint')}>
      {ordered.map((agg, index) => {
        const checked = state.prefs.aggregators[agg.id] ?? agg.configEnabled
        const reply = replies[agg.id]
        const busy = action.busy || checking === agg.id || removing === agg.id
        return (
          <div className="sr-agg" key={agg.id} data-sravni={agg.id}>
            <div className="sr-agg-head">
              <AggIcon agg={agg.id} size={14} />
              <label className="sr-line" style={{ cursor: 'pointer' }}>
                <input className="sr-check" type="checkbox" checked={checked} aria-label={`${agg.name}: ${t('aggEnabled')}`}
                  disabled={action.busy}
                  onChange={(event) => { toggle(agg.id, event.target.checked) }} />
                <b>{agg.name}</b>
              </label>
              <span className="sr-faint sr-clip">{agg.baseURL}</span>
              <span className="sr-agg-tools">
                <button type="button" className="sr-btn sr-btn-prio" disabled={busy || index === 0}
                  title={t('aggUp')} aria-label={`${agg.name}: ${t('aggUp')}`} data-sravni="agg-up"
                  onClick={() => { move(agg.id, -1) }}>↑</button>
                <button type="button" className="sr-btn sr-btn-prio" disabled={busy || index === ordered.length - 1}
                  title={t('aggDown')} aria-label={`${agg.name}: ${t('aggDown')}`} data-sravni="agg-down"
                  onClick={() => { move(agg.id, 1) }}>↓</button>
              </span>
              <span className="sr-faint" style={{ marginLeft: 'auto' }}>
                {agg.keyPresent ? `${t('aggKeyPresent')} ${agg.keyHint ?? '••••'}` : t('aggKeyMissing')}
                {' · '}
                {agg.models === 0 ? t('aggNoModels') : `${agg.models}`}
              </span>
            </div>
            <div className="sr-line">
              <input className="sr-input sr-fill" type="password" autoComplete="off" spellCheck={false}
                placeholder={t('aggKeyHolder')} aria-label={`${agg.name}: ${t('aggKeyHolder')}`}
                value={keys[agg.id] ?? ''}
                onChange={(event) => { const value = event.target.value; setKeys(current => ({ ...current, [agg.id]: value })) }}
                onKeyDown={(event) => { if (event.key === 'Enter') check(agg.id) }} />
              <button type="button" className="sr-btn sr-primary" disabled={busy || (keys[agg.id] ?? '').trim() === ''}
                onClick={() => { check(agg.id) }}>
                {checking === agg.id ? t('aggChecking') : t('aggCheck')}
              </button>
              {agg.keyPresent
                ? (
                  <button type="button" className="sr-btn" disabled={busy} data-sravni="key-remove"
                    onClick={() => { remove(agg.id) }}>
                    {removing === agg.id ? t('aggRemoving') : t('aggRemove')}
                  </button>
                )
                : null}
            </div>
            {reply === undefined ? null : <BalanceLine t={t} reply={reply} />}
            {reply?.saved === true ? <p className="sr-ok">{t('aggSaved')}</p> : null}
            {reply?.saveError === null || reply?.saveError === undefined ? null : <p className="sr-alert">{reply.saveError}</p>}
          </div>
        )
      })}
      <p className="sr-note">{t('aggHintExtra')}</p>
      {action.error === null ? null : <p className="sr-alert">{action.error}</p>}
    </Panel>
  )
}

function Options({ t, remote, state, catalog }: Shared & { state: StateView; catalog: CatalogRow[] | null }) {
  const action = useAction()
  const models = useMemo(() => [...(catalog ?? [])].sort((a, b) => a.name.localeCompare(b.name, 'ru')), [catalog])
  const known = state.sideModel === 'auto' || models.some(row => row.id === state.sideModel)
  return (
    <Panel title={t('optionsTitle')}>
      <label className="sr-line" style={{ cursor: 'pointer' }}>
        <input className="sr-check" type="checkbox" checked={state.only152fz} disabled={action.busy}
          data-sravni="only152fz"
          onChange={(event) => { const value = event.target.checked; action.run(() => remote.setOptions({ only152fz: value })) }} />
        <span className="sr-fill">
          {t('only152fz')}
          <br />
          <span className="sr-faint">{t('only152fzHint')}</span>
        </span>
      </label>
      <label className="sr-line" style={{ cursor: 'pointer' }}>
        <input className="sr-check" type="checkbox" checked={state.prefs.crossAggFallback === true} disabled={action.busy}
          data-sravni="cross-agg-fallback"
          onChange={(event) => { const value = event.target.checked; action.run(() => remote.setOptions({ crossAggFallback: value })) }} />
        <span className="sr-fill">
          {t('crossFallback')}
          <br />
          <span className="sr-faint">{t('crossFallbackHint')}</span>
        </span>
      </label>
      <label style={{ display: 'grid', gap: 6 }}>
        <span>{t('sideModel')}</span>
        <select className="sr-choice" data-sravni="side-model" value={state.sideModel} disabled={action.busy}
          onChange={(event) => { const value = event.target.value; action.run(() => remote.setOptions({ sideModel: value === 'auto' ? null : value })) }}>
          <option value="auto">{t('sideAuto')}</option>
          <option value="disabled">{t('sideDisabled')}</option>
          {known || state.sideModel === 'auto' ? null : <option value={state.sideModel}>{state.sideModel}</option>}
          {models.map(row => (
            <option key={row.id} value={row.id}>
              {row.vendor === '' ? row.name : `${row.vendor}: ${row.name}`}
              {row.variants[0] === undefined ? '' : ` · ${row.variants[0].label}`}
            </option>
          ))}
        </select>
        <span className="sr-note">{t('sideModelHint')}</span>
      </label>
      {action.error === null ? null : <p className="sr-alert">{action.error}</p>}
    </Panel>
  )
}

/** Название агрегатора в интерфейсе (клиентская копия без серверных импортов). */
const AGG_TITLES: Record<string, string> = { polza: 'Polza', routerai: 'RouterAI' }

/** Стоимость 1М токенов чат-запроса: копия chatCost из каталога без node-импортов. */
function chatCostClient(p: Pick<Prices, 'tok_in' | 'tok_out'>): number {
  return 0.75 * (p.tok_in ?? 0) + 0.25 * (p.tok_out ?? 0)
}

/** Короткая ставка: «вход / выход», ₽ за 1М токенов. */
function shortPrice(p: Prices): string {
  const rub = (value: number | null) => value === null ? '—' : `${formatRub(value)} ₽`
  return `${rub(p.tok_in)} / ${rub(p.tok_out)}`
}

/** Полный тариф: «вход / кэш / выход», ₽ за 1М токенов. */
function fullPrice(p: Prices): string {
  const rub = (value: number | null) => value === null ? '—' : `${formatRub(value)} ₽`
  return `${rub(p.tok_in)} / кэш ${rub(p.tok_cache)} / ${rub(p.tok_out)}`
}

function ModelRow({ t, remote, row, checked, providers, onToggle }: {
  t: Translate
  remote: Remote
  row: CatalogRow
  checked: boolean
  /** Отмеченные вручную провайдеры; пусто — режим «Авто» или «Авто (кэш)». */
  providers: readonly string[]
  onToggle: (id: string, enabled: boolean) => void
}) {
  const action = useAction()
  const [choice, setChoice] = useState(row.active)
  useEffect(() => { setChoice(row.active) }, [row.active])
  const [open, setOpen] = useState(false)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const buttonRef = useRef<HTMLButtonElement | null>(null)
  /** Координаты меню у кнопки: рендерим в body с position:fixed, чтобы список
   * тарифов не обрезался контейнером «Только отмеченные» с его overflow. */
  const [pos, setPos] = useState<{ top: number; left: number; maxHeight: number; above: boolean } | null>(null)
  const place = useCallback(() => {
    const button = buttonRef.current
    if (button === null) return
    const rect = button.getBoundingClientRect()
    const width = Math.max(rect.width, 460)
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 12))
    const below = window.innerHeight - rect.bottom
    if (below >= 220 || rect.top < 260) {
      setPos({ top: rect.bottom + 4, left, maxHeight: below - 16, above: false })
    } else {
      setPos({ top: Math.max(8, rect.top - 4), left, maxHeight: rect.top - 16, above: true })
    }
  }, [])
  useEffect(() => {
    if (!open) { setPos(null); return }
    place()
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node
      if (menuRef.current !== null && !menuRef.current.contains(target) && buttonRef.current?.contains(target) !== true) setOpen(false)
    }
    // Прокрутка или изменение окна закрывают меню: позиция fixed устаревает.
    // Но прокрутка внутри самого меню (колесо или его полоса) — нормальная
    // работа списка: её не закрываем, иначе меню исчезало при первом же скролле.
    const close = (event: Event) => {
      if (event.target instanceof Node && menuRef.current?.contains(event.target)) return
      setOpen(false)
    }
    window.addEventListener('mousedown', onDown)
    window.addEventListener('scroll', close, true)
    window.addEventListener('resize', close)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('scroll', close, true)
      window.removeEventListener('resize', close)
    }
  }, [open, place])

  const autos = useMemo(() => row.variants.filter(variant => variant.auto), [row.variants])
  const offers = useMemo(() => row.variants.filter(variant => !variant.auto), [row.variants])
  const selected = useMemo(() => new Set(providers), [providers])
  const manual = providers.length > 0
  const chosen = useMemo(() => offers.filter(variant => selected.has(variant.id)), [offers, selected])

  /** Выпадающий список: авто-режимы сбрасывают ручные отметки. */
  const pickAuto = (id: string) => {
    setChoice(id)
    setOpen(false)
    action.run(async () => {
      if (manual) await remote.setProviders(row.id, [])
      await remote.setChoice(row.id, id)
    })
  }

  /** Клик по чекбоксу провайдера: отметить или снять; пустой список — назад к «Авто». */
  const toggleProvider = (id: string) => {
    const next = selected.has(id) ? providers.filter(item => item !== id) : [...providers, id]
    action.run(async () => {
      await remote.setProviders(row.id, next)
      if (next.length === 0 && row.active !== '') await remote.setChoice(row.id, null)
    })
  }

  // Подпись кнопки дропдауна: текущий выбор.
  let buttonLabel: string
  if (!manual) buttonLabel = choice === 'auto:agent' ? 'Авто (кэш)' : 'Авто'
  else if (chosen.length === 1) buttonLabel = `${chosen[0]!.name} · ${shortPrice(chosen[0]!.prices)}`
  else {
    const min = Math.min(...chosen.map(variant => chatCostClient(variant.prices)))
    buttonLabel = `Выбрано: ${chosen.length} (от ${formatRub(min)} ₽)`
  }

  return (
    <div className="sr-row sr-model">
      <input className="sr-check" type="checkbox" checked={checked} aria-label={row.name}
        onChange={(event) => { onToggle(row.id, event.target.checked) }} />
      <div className="sr-model-body">
        <span className="sr-clip">{row.vendor === '' ? row.name : `${row.vendor}: ${row.name}`}</span>
        <span className="sr-faint sr-mono sr-clip">{row.id}</span>
        <div className="sr-tags">
          {row.reasoning ? <span className="sr-tag">{t('modelReasoning')}</span> : null}
          {row.tools ? <span className="sr-tag">{t('modelTools')}</span> : <span className="sr-tag sr-tag-warn">{t('modelNoTools')}</span>}
          {row.fz152 ? <span className="sr-tag sr-tag-fz">152-ФЗ</span> : null}
        </div>
        <div className="sr-dd">
          <button type="button" ref={buttonRef} className="sr-dd-btn" data-sravni="provider-dd"
            aria-haspopup="listbox" aria-expanded={open} aria-label={`${row.name}: ${t('variantLabel')}`}
            disabled={action.busy || row.variants.length === 0}
            onClick={() => { setOpen(value => !value) }}>
            <span className="sr-dd-label">{buttonLabel}</span>
            <span className="sr-dd-caret" aria-hidden="true">▾</span>
          </button>
          {open && pos !== null ? createPortal(
            <div className="sr-dd-menu" ref={menuRef} role="listbox" aria-label={t('providersLabel')}
              style={{
                position: 'fixed',
                // Портал в body — вне оверлея настроек harness, иначе окно
                // настроек (высокий z-index) перекрывает меню.
                zIndex: 100000,
                top: pos.above ? undefined : pos.top,
                bottom: pos.above ? window.innerHeight - pos.top : undefined,
                left: pos.left,
                width: 'max-content',
                maxWidth: 'calc(100vw - 24px)',
                maxHeight: Math.max(120, pos.maxHeight),
                overflowY: 'auto',
              }}>
              {autos.map(variant => {
                const active = !manual && choice === variant.id
                return (
                  <button type="button" key={variant.id} className={`sr-dd-row${active ? ' sr-dd-row-on' : ''}`}
                    role="option" aria-selected={active} title={variant.label}
                    onClick={() => { pickAuto(variant.id) }}>
                    <span className={`sr-dd-dot${active ? ' sr-dd-dot-on' : ''}`} aria-hidden="true" />
                    <span className="sr-dd-name">{variant.name}</span>
                    <span className="sr-faint sr-dd-price">{variant.id === 'auto:agent' ? fullPrice(variant.prices) : shortPrice(variant.prices)}</span>
                  </button>
                )
              })}
              <div className="sr-dd-sep" aria-hidden="true" />
              {offers.map(variant => {
                const on = selected.has(variant.id)
                return (
                  <button type="button" key={variant.id} className={`sr-dd-row${on ? ' sr-dd-row-on' : ''}`}
                    role="option" aria-selected={on} disabled={action.busy}
                    onClick={() => { toggleProvider(variant.id) }}>
                    <input className="sr-check" type="checkbox" checked={on} tabIndex={-1} readOnly aria-hidden="true" />
                    <span className="sr-dd-name">
                      {variant.name}
                      <span className="sr-faint"> · {AGG_TITLES[variant.agg ?? ''] ?? variant.agg}</span>
                      {variant.agg === undefined || variant.agg === null ? null : (
                        <AggIcon agg={variant.agg} size={12}
                          style={{ display: 'inline-block', verticalAlign: '-2px', marginLeft: 4 } as CSSProperties} />
                      )}
                    </span>
                    <span className="sr-faint sr-dd-price">{fullPrice(variant.prices)}</span>
                  </button>
                )
              })}
            </div>,
            document.body,
          ) : null}
        </div>
        {action.error === null ? null : <span className="sr-alert">{action.error}</span>}
      </div>
    </div>
  )
}

function Models({ t, remote, state, catalog, catalogFailure, catalogStatus, onRefresh }: Shared & { state: StateView; catalog: CatalogRow[] | null; catalogFailure: string | null; catalogStatus: CatalogStatus | null; onRefresh: () => Promise<unknown> }) {
  const [query, setQuery] = useState('')
  const [onlyMarked, setOnlyMarked] = useState(false)
  const [draft, setDraft] = useState<string[] | null>(null)
  const action = useAction()
  // Кулдаун после обновления: нельзя долбить кнопку «со скоростью света».
  const [cooling, setCooling] = useState(false)
  const coolTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => { if (coolTimer.current !== null) clearTimeout(coolTimer.current) }, [])

  const refresh = () => {
    if (cooling) return
    action.run(async () => {
      await onRefresh()
      setCooling(true)
      if (coolTimer.current !== null) clearTimeout(coolTimer.current)
      coolTimer.current = setTimeout(() => { setCooling(false); coolTimer.current = null }, 15_000)
    })
  }

  const all = useMemo(() => catalog ?? [], [catalog])
  // Пустой выбор на сервере означает «не отмечено ничего»: галочки ставит сам
  // пользователь; черновик материализует это в список.
  const effective = useMemo(() => draft ?? state.prefs.enabledModels, [draft, state.prefs.enabledModels])
  const chosen = useMemo(() => new Set(effective), [effective])

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    let rows = needle === ''
      ? all
      : all.filter(row => `${row.id} ${row.name} ${row.vendor}`.toLowerCase().includes(needle))
    if (onlyMarked) rows = rows.filter(row => chosen.has(row.id))
    return rows
  }, [all, query, onlyMarked, chosen])
  const visible = filtered.slice(0, 200)

  const toggle = (id: string, enabled: boolean) => {
    const next = enabled
      ? (chosen.has(id) ? [...effective] : [...effective, id])
      : effective.filter(item => item !== id)
    setDraft(next)
    action.run(() => remote.setOptions({ enabledModels: next }))
  }

  const clearAll = () => {
    if (chosen.size === 0) return
    setDraft([])
    action.run(() => remote.setOptions({ enabledModels: [] }))
  }

  return (
    <Panel title={t('modelsTitle')} hint={t('modelsHint')}>
      <div className="sr-line">
        <input className="sr-input sr-fill" placeholder={t('modelsSearch')} aria-label={t('modelsSearch')}
          value={query} onChange={(event) => { setQuery(event.target.value) }} />
        <span className="sr-faint">
          {catalog === null ? t('modelsLoading') : t('modelsShown', { shown: visible.length, total: filtered.length })}
        </span>
        <label className="sr-line" style={{ cursor: 'pointer' }}>
          <input className="sr-check" type="checkbox" checked={onlyMarked} aria-label={t('modelsOnlyMarked')}
            data-sravni="only-marked"
            onChange={(event) => { setOnlyMarked(event.target.checked) }} />
          <span className="sr-faint">{t('modelsOnlyMarked')}</span>
        </label>
        {chosen.size === 0 ? null : (
          <button type="button" className="sr-btn" data-sravni="models-clear" disabled={action.busy}
            onClick={() => { clearAll() }}>
            {t('modelsClearAll')}
          </button>
        )}
        <button type="button" className="sr-btn" data-sravni="catalog-refresh"
          disabled={action.busy || cooling}
          title={cooling ? t('modelsRefreshCooldown') : t('modelsRefreshHint')}
          onClick={() => { refresh() }}>
          {action.busy ? t('modelsRefreshing') : t('modelsRefresh')}
        </button>
      </div>
      {/* Статус каталога: когда последний раз удалось обновиться с sravni-ai.ru. */}
      {catalogStatus?.error ? <p className="sr-alert">{t('modelsError')}: {catalogStatus.error}</p>
        : catalogStatus?.fetchedAt ? <p className="sr-note">{t('catalogUpdatedAt', { at: new Date(catalogStatus.fetchedAt).toLocaleString('ru-RU') })}</p>
        : null}
      {action.error === null ? null : <p className="sr-alert">{action.error}</p>}
      {catalogFailure === null ? null : <p className="sr-alert">{catalogFailure}</p>}
      {catalog !== null && filtered.length === 0 ? <p className="sr-note">{t('modelsEmpty')}</p> : null}
      <div className="sr-rows sr-tall" data-sravni="models">
        {visible.map(row => (
          <ModelRow key={row.id} t={t} remote={remote} row={row} checked={chosen.has(row.id)}
            providers={state.prefs.modelProviders[row.id] ?? []} onToggle={toggle} />
        ))}
      </div>
    </Panel>
  )
}

function Updates({ t, remote, state }: Shared & { state: StateView }) {
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<UpdateView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const status = busy ? ({ status: 'checking' } as UpdateView) : result ?? state.update
  const open = (url: string) => { window.open(url, '_blank', 'noopener,noreferrer') }
  return (
    <Panel title={t('updateTitle')} hint={t('updateHint')}>
      <div className="sr-line" data-sravni="updates">
        <span className="sr-faint">{t('updateCurrentVersion', { current: state.update.current })}</span>
        <button type="button" className="sr-btn" data-sravni="updates-check" disabled={busy}
          onClick={() => {
            setBusy(true)
            setError(null)
            remote.checkUpdates().then(setResult, (problem: unknown) => { setError(problem instanceof Error ? problem.message : String(problem)) }).finally(() => { setBusy(false) })
          }}>
          {busy ? t('updateChecking') : t('updateCheck')}
        </button>
        {status.status === 'available' && status.url !== null ? (
          <button type="button" className="sr-btn sr-primary" data-sravni="update-open"
            title={t('updateOpenHint')} aria-label={`${t('updateOpen', { version: status.version ?? '' })}. ${t('updateOpenHint')}`}
            onClick={() => { open(status.url as string) }}>
            {t('updateOpen', { version: status.version ?? '' })}
          </button>
        ) : null}
      </div>
      {status.status === 'current' ? <p className="sr-ok">{t('update_current', { current: status.current })}</p> : null}
      {status.status === 'available' ? <p className="sr-ok">{t('update_available', { version: status.version ?? '', current: status.current })}</p> : null}
      {status.status === 'error' ? <p className="sr-alert">{t('update_error', { message: status.message })}</p> : null}
      {error === null ? null : <p className="sr-alert">{error}</p>}
    </Panel>
  )
}

export function SettingsPage({ t, remote }: Shared) {
  const { state, failure } = useRemote(remote)
  const [catalog, setCatalog] = useState<CatalogRow[] | null>(null)
  const [catalogFailure, setCatalogFailure] = useState<string | null>(null)
  const [catalogStatus, setCatalogStatus] = useState<CatalogStatus | null>(null)

  /** Дата последнего обновления каталога и ошибка — для строки у кнопки. */
  useEffect(() => {
    void remote.catalogStatus().then(setCatalogStatus, () => { /* сервер ещё поднимается — покажем при следующем обновлении */ })
  }, [remote])

  /** Загрузить каталог заново: успех — строки, ошибка — текст для блока «Модели». */
  const loadCatalog = useCallback(() => {
    return remote.reloadCatalog().then(
      (rows) => { setCatalog(rows); setCatalogFailure(null) },
      (problem: unknown) => { setCatalogFailure(problem instanceof Error ? problem.message : String(problem)) },
    )
  }, [remote])

  /** Обновить каталог с sravni-ai.ru: форс-запрос, затем перечитать строки и статус. */
  const refreshCatalog = useCallback(() => {
    return remote.refreshCatalog().then(next => {
      setCatalogStatus(next)
      return loadCatalog().then(() => next)
    })
  }, [remote, loadCatalog])

  useEffect(() => {
    void loadCatalog()
  }, [loadCatalog])

  // Каталог перечитывается, когда меняются включённые агрегаторы или фильтр 152-ФЗ:
  // варианты выбора на сервере считаются по ним. Первый запуск пропускается —
  // каталог уже запрошен выше.
  const signature = state === null ? '' : `${state.prefs.enabledModels.join(',')}|${state.only152fz}|${JSON.stringify(state.prefs.aggregators)}`
  const seenSignature = useRef<string | null>(null)
  useEffect(() => {
    if (signature === '') return
    if (seenSignature.current === null) { seenSignature.current = signature; return }
    if (seenSignature.current === signature) return
    seenSignature.current = signature
    void loadCatalog()
  }, [loadCatalog, signature])

  return (
    <div className="sr-page">
      <header className="sr-head">
        <SravniMark size={40} />
        <h2>{t('heading')}</h2>
        <p>{t('lead')}</p>
      </header>
      {failure === null ? null : <p className="sr-alert">{failure}</p>}
      {state === null ? null : (
        <>
          <Aggregators t={t} remote={remote} state={state} />
          <Options t={t} remote={remote} state={state} catalog={catalog} />
          <Models t={t} remote={remote} state={state} catalog={catalog} catalogFailure={catalogFailure} catalogStatus={catalogStatus} onRefresh={refreshCatalog} />
          <Panel title={t('billingTitle')}>
            <p className="sr-note">{t('billingBody')}</p>
          </Panel>
          <Updates t={t} remote={remote} state={state} />
        </>
      )}
    </div>
  )
}
