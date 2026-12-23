// Раздел «Sravni-AI» в настройках harness: сервисы и ключи с приоритетом, опции
// со служебной моделью сжатия, выбор моделей, мультивыбор провайдеров и справка
// по учёту расходов. Всё сохраняется в POST /api/sravni/state.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { ReactNode } from 'react'
import type { AggId } from '../catalog.ts'
import { formatRub, formatRubAdaptive } from './format.ts'
import type { CSSProperties } from 'react'
import { AggIcon, SravniMark, StatusMark } from './parts.tsx'
import { useRemote } from './remote.ts'
import type { AggBalanceReply, CatalogRow, CatalogStatus, CompactionConfigView, ModelVariant, Prices, Remote, SessionDiagnosisView, StateView, UpdateView } from './remote.ts'
import type { Translate } from './texts.ts'

/** Полный UUID сессии в человеческом виде: `session-…` лежит в имени каталога. */
function sessionUuid(sessionId: string): string {
  return sessionId.replace(/^session-/u, '')
}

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

/**
 * Блок настроек: заголовок-кнопка сворачивает содержимое. Состояние
 * запоминается в localStorage (переживает перезапуск harness), но по
 * умолчанию все блоки свёрнуты — длинная страница не заставляет крутить
 * колесо до нужного раздела.
 */
const COLLAPSED_STORAGE_KEY = 'sravni.collapsedPanels.v1'

function readCollapsedPanels(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(COLLAPSED_STORAGE_KEY)
    if (raw === null) return {}
    const parsed = JSON.parse(raw) as unknown
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return Object.fromEntries(Object.entries(parsed as Record<string, unknown>)
      .flatMap(([key, value]) => (typeof value === 'boolean' ? [[key, value] as const] : [])))
  } catch {
    return {}
  }
}

function writeCollapsedPanels(value: Record<string, boolean>): void {
  try { localStorage.setItem(COLLAPSED_STORAGE_KEY, JSON.stringify(value)) } catch { /* приватный режим: не страшно */ }
}

function Panel({ title, hint, id, children }: { title: string; hint?: string; id?: string; children: ReactNode }) {
  const [collapsed, setCollapsed] = useState<boolean>(() => {
    const saved = id === undefined ? undefined : readCollapsedPanels()[id]
    // По умолчанию свёрнуто: пользователь сам раскрывает то, что нужно, и
    // выбор запоминается. Без id (блоки-переходы) — раскрыто как раньше.
    return saved ?? true
  })
  const toggle = () => {
    const next = !collapsed
    setCollapsed(next)
    if (id === undefined) return
    const all = readCollapsedPanels()
    all[id] = next
    writeCollapsedPanels(all)
  }
  const open = id === undefined || !collapsed
  return (
    <section className={`sr-panel${id === undefined ? '' : ' sr-panel-collapsible'}${open ? '' : ' sr-panel-closed'}`}>
      <h3>
        {id === undefined ? title : (
          <button type="button" className="sr-panel-toggle" aria-expanded={open} data-sravni="panel-toggle"
              title={open ? 'Свернуть' : 'Развернуть'} onClick={toggle}>
            {title}
            <span className="sr-panel-caret" aria-hidden="true">{open ? '▾' : '▸'}</span>
          </button>
        )}
      </h3>
      {open ? (
        <>
          {hint === undefined ? null : <p className="sr-note">{hint}</p>}
          {children}
        </>
      ) : null}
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
    <Panel title={t('aggTitle')} hint={t('aggHint')} id="aggregators">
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
            {agg.id === 'google' ? <p className="sr-note">{t('aggGoogleHint')}</p> : null}
            <div className="sr-line">
              <input className="sr-input sr-fill" type="password" autoComplete="off" spellCheck={false}
                placeholder={agg.id === 'google' ? t('aggGoogleKeyHolder') : t('aggKeyHolder')}
                aria-label={`${agg.name}: ${agg.id === 'google' ? t('aggGoogleKeyHolder') : t('aggKeyHolder')}`}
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
            {agg.id === 'google'
              ? (
                <>
                  <p className="sr-note">{t('aggGoogleNet')}</p>
                  <label className="sr-line" style={{ cursor: 'pointer' }}>
                    <input className="sr-check" type="checkbox" checked={state.prefs.googleFreeTier}
                      aria-label={t('aggGoogleFreeTier')} disabled={action.busy}
                      onChange={(event) => {
                        const value = event.target.checked
                        action.run(() => remote.setOptions({ googleFreeTier: value }))
                      }} />
                    <b>{t('aggGoogleFreeTier')}</b>
                  </label>
                  <p className="sr-note">{t('aggGoogleFreeTierHint')}</p>
                </>
              )
              : null}
          </div>
        )
      })}
      <p className="sr-note">{t('aggHintExtra')}</p>
      {action.error === null ? null : <p className="sr-alert">{action.error}</p>}
    </Panel>
  )
}

/** Сколько моделей показываем в списке служебной модели. */
const SIDE_MODEL_TOP = 10

/**
 * Цена входа и кэша для сортировки служебной модели.
 *
 * Служебные вызовы (заголовок сессии, сжатие) почти целиком читают контекст
 * из кэша, поэтому порядок — по цене входа, при равенстве — по цене кэша;
 * писать «сначала дешёвый вход/кэш» иначе значит врать. Модели без цены
 * входа в конце (их нельзя сравнить), бесценные варианты — в конец.
 */
function sidePriceOf(row: CatalogRow): { entry: number; cache: number; priced: boolean } {
  let entry = Number.POSITIVE_INFINITY
  let cache = Number.POSITIVE_INFINITY
  let priced = false
  for (const variant of row.variants) {
    const value = variant.prices.tok_in
    if (value === null) continue
    priced = true
    const cacheValue = variant.prices.tok_cache ?? value
    if (value < entry || (value === entry && cacheValue < cache)) {
      entry = value
      cache = cacheValue
    }
  }
  return { entry, cache, priced }
}

/**
 * Список «Служебная модель»: топ-10 самых дешёвых текстовых моделей.
 *
 * Текущий выбор обязан остаться в списке, даже если модель не попала в
 * топ-10 (иначе `<select>` показал бы чужую модель, а сохранение молча
 * перезаписало бы выбор). Такая модель идёт первой и помечается флагом.
 */
function sideModelList(catalog: CatalogRow[], current: string): { rows: CatalogRow[]; pinned: boolean } {
  const sorted = [...catalog].sort((a, b) => {
    const left = sidePriceOf(a)
    const right = sidePriceOf(b)
    if (left.priced !== right.priced) return left.priced ? -1 : 1
    if (left.entry !== right.entry) return left.entry - right.entry
    if (left.cache !== right.cache) return left.cache - right.cache
    return a.name.localeCompare(b.name, 'ru')
  })
  const top = sorted.slice(0, SIDE_MODEL_TOP)
  const chosen = current === '' || current === 'auto' || current === 'disabled'
    ? undefined
    : catalog.find(row => row.id === current)
  if (chosen === undefined || top.some(row => row.id === chosen.id)) return { rows: top, pinned: false }
  return { rows: [chosen, ...top], pinned: true }
}

function Options({ t, remote, state }: Shared & { state: StateView }) {
  const action = useAction()
  return (
    <Panel title={t('optionsTitle')} id="options">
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
        <span>{t('priceGuardTitle')}</span>
        <select className="sr-choice" data-sravni="price-guard" value={state.prefs.priceGuard ?? 'off'} disabled={action.busy}
          onChange={(event) => {
            const value = event.target.value as 'off' | 'warn' | 'block'
            action.run(() => remote.setOptions({ priceGuard: value }))
          }}>
          <option value="off">{t('priceGuardOff')}</option>
          <option value="warn">{t('priceGuardWarn')}</option>
          <option value="block">{t('priceGuardBlock')}</option>
        </select>
        <span className="sr-note">{t('priceGuardHint')}</span>
      </label>
      <label style={{ display: 'grid', gap: 6 }}>
        <span>{t('keepAliveTitle')}</span>
        <label className="sr-line" style={{ cursor: 'pointer' }}>
          <input className="sr-check" type="checkbox" checked={(state.prefs.keepAlive ?? 'off') === 'on'}
            disabled={action.busy} data-sravni="keep-alive-toggle"
            onChange={(event) => {
              action.run(() => remote.setOptions({ keepAlive: event.target.checked ? 'on' : 'off' }))
            }} />
          <span className="sr-fill">
            {t('keepAliveSwitch')}
            <br />
            <span className="sr-faint">{t('keepAliveSwitchHint')}</span>
          </span>
        </label>
        {(state.prefs.keepAlive ?? 'off') === 'on' ? (
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <NumberField label={t('keepAlivePingsLabel')}
              value={state.prefs.keepAliveMaxPings ?? 2} min={0} max={20}
              disabled={action.busy} data-sravni="keep-alive-max-pings"
              onCommit={(value) => { action.run(() => remote.setOptions({ keepAliveMaxPings: value })) }} />
            <NumberField label={t('keepAliveIntervalLabel')}
              value={state.prefs.keepAliveIntervalMinutes ?? 5} min={1} max={60}
              disabled={action.busy} data-sravni="keep-alive-interval-minutes"
              onCommit={(value) => { action.run(() => remote.setOptions({ keepAliveIntervalMinutes: value })) }} />
            <NumberField label={t('keepAliveMinInputPriceLabel')}
              value={state.prefs.keepAliveMinInputPriceRub ?? 50} min={0} max={10_000}
              disabled={action.busy} data-sravni="keep-alive-min-input-price"
              onCommit={(value) => { action.run(() => remote.setOptions({ keepAliveMinInputPriceRub: value })) }} />
            <NumberField label={t('keepAliveMinContextLabel')}
              value={state.prefs.keepAliveMinContextTokens ?? 30_000} min={0} max={10_000_000} step={1000}
              disabled={action.busy} data-sravni="keep-alive-min-context"
              onCommit={(value) => { action.run(() => remote.setOptions({ keepAliveMinContextTokens: value })) }} />
            <NumberField label={t('keepAliveMaxPauseLabel')}
              value={state.prefs.keepAliveMaxPauseMinutes ?? 25} min={1} max={240}
              disabled={action.busy} data-sravni="keep-alive-max-pause"
              onCommit={(value) => { action.run(() => remote.setOptions({ keepAliveMaxPauseMinutes: value })) }} />
          </div>
        ) : null}
      </label>
      {action.error === null ? null : <p className="sr-alert">{action.error}</p>}
    </Panel>
  )
}

/** Раскрывающийся блок «Расширенные настройки» — простые поля по умолчанию скрыты. */
function Advanced({ t, children }: { t: Translate; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <div style={{ display: 'grid', gap: 8 }}>
      <button type="button" className="sr-btn sr-small" aria-expanded={open}
        data-sravni="advanced-toggle"
        onClick={() => { setOpen(value => !value) }}>
        {t('advancedSettings')} {open ? '▴' : '▾'}
      </button>
      {open ? <div style={{ display: 'grid', gap: 8 }}>{children}</div> : null}
    </div>
  )
}

/** Числовое поле тюнинга: сохраняет значение по Enter/уходу фокуса. */
function NumberField({ label, value, min, max, step = 1, onCommit, disabled, ...rest }: {
  label: string
  value: number
  min: number
  max: number
  step?: number
  onCommit: (value: number) => void
  disabled?: boolean
  'data-sravni'?: string
}) {
  const [draft, setDraft] = useState(String(value))
  useEffect(() => { setDraft(String(value)) }, [value])
  const commit = () => {
    const parsed = Number.parseFloat(draft.replace(',', '.'))
    if (!Number.isFinite(parsed)) { setDraft(String(value)); return }
    const next = Math.min(max, Math.max(min, step === 1 ? Math.round(parsed) : parsed))
    if (next !== value) onCommit(next)
    else setDraft(String(value))
  }
  return (
    <label style={{ display: 'grid', gap: 4 }}>
      <span className="sr-faint">{label}</span>
      <input className="sr-input" type="number" value={draft} min={min} max={max} step={step}
        disabled={disabled} aria-label={label} {...rest}
        onChange={(event) => { setDraft(event.target.value) }}
        onBlur={commit}
        onKeyDown={(event) => { if (event.key === 'Enter') commit() }} />
    </label>
  )
}

/**
 * Секции «Компакт» и «Прюнер» (правятся в cordis.patch.yml профиля).
 *
 * Единая схема для обоих блоков: главный чекбокс → выбор движка → тюнинг
 * выбранного движка. Показ опций зависит от реального состояния YAML: если
 * записей нет или они выключены, чекбокс снят и настройки скрыты. Главный
 * чекбокс и переключатель движка пишут YAML с резервной копией и, при
 * необходимости, предупреждают о перезапуске DSH.
 */
/**
 * Служебная модель (внутри секции «Модуль compaction»): harness использует
 * её для служебных вызовов — штатного сжатия (сеть для суммаризации) и
 * заголовков сессий. Выбор хранится в settings.json (как и раньше).
 */
function SideModelSelect({ t, remote, state, catalog, disabled }: Shared & { state: StateView; catalog: CatalogRow[] | null; disabled: boolean }) {
  const action = useAction()
  const side = useMemo(() => sideModelList(catalog ?? [], state.sideModel), [catalog, state.sideModel])
  const models = side.rows
  const known = state.sideModel === 'auto' || models.some(row => row.id === state.sideModel)
  return (
    <label style={{ display: 'grid', gap: 6 }}>
      <span>{t('sideModel')}</span>
      <select className="sr-choice" data-sravni="side-model" value={state.sideModel} disabled={disabled || action.busy}
        onChange={(event) => { const value = event.target.value; action.run(() => remote.setOptions({ sideModel: value === 'auto' ? null : value })) }}>
        {/*
          «Встроенная» — это внутреннее значение `disabled` (в этом режиме
          мидлварь `llm/stream` не перехватывает служебные вызовы, и harness
          берёт свою модель). Значение в settings.json не меняем — меняем
          только подпись, иначе сломаются сохранения и чтение старых файлов.
        */}
        <option value="disabled">{t('sideDisabled')}</option>
        <option value="auto">{t('sideAuto')}</option>
        {known || state.sideModel === 'auto' || state.sideModel === 'disabled'
          ? null
          : <option value={state.sideModel}>{`${t('sideExternal')}: ${state.sideModel}`}</option>}
        {models.length === 0 ? null : (
          <optgroup label={t('sideExternal')}>
            {models.map(row => {
              const best = sidePriceOf(row)
              const price = best.priced
                ? ` · ${formatRub(best.entry)} ₽ / кэш ${best.cache === Number.POSITIVE_INFINITY ? '—' : formatRub(best.cache)} ₽`
                : ''
              return (
                <option key={row.id} value={row.id} title={row.id}>
                  {side.pinned && row.id === state.sideModel ? `${t('sideCurrentKept')} · ` : ''}
                  {row.vendor === '' ? row.name : `${row.vendor}: ${row.name}`}
                  {price}
                </option>
              )
            })}
          </optgroup>
        )}
      </select>
      <span className="sr-note">{t('sideModelHint')}</span>
      <span className="sr-faint">{t('sideCheapest')}</span>
    </label>
  )
}

function Compaction({ t, remote, state, catalog }: Shared & { state: StateView; catalog: CatalogRow[] | null }) {
  const view: CompactionConfigView | undefined = state.compaction
  const action = useAction()
  const [notice, setNotice] = useState<{ kind: 'ok' | 'warn' | 'alert'; text: string } | null>(null)

  /** Правка секции cordis.patch.yml; показывает итог и предупреждение о перезапуске. */
  const apply = (section: 'compact' | 'pruner', options: Record<string, unknown>) => {
    setNotice(null)
    action.run(async () => {
      const reply = await remote.setCompactionConfig(section, options)
      const backup = reply.backup ?? t('configBackupUnknown')
      if (!reply.changed) setNotice({ kind: 'warn', text: t('configNoChange') })
      else if (reply.restart) setNotice({ kind: 'warn', text: t('configSavedRestart', { backup }) })
      else setNotice({ kind: 'ok', text: t('configSaved', { backup }) })
    })
  }

  if (view === undefined) {
    return (
      <Panel title={t('compactTitle')} id="compact">
        <p className="sr-note">{t('configUnavailable')}</p>
      </Panel>
    )
  }
  const compact = view.compact
  const pruner = view.pruner
  const busy = action.busy
  const compactEngine = compact.engine ?? (compact.cheapRow.enabled ? 'cheap' : 'stock')
  const prunerEngine = pruner.engine ?? (pruner.oursRow.enabled ? 'ours' : 'stock')
  // Доли в YAML храним как 0..1, в UI показываем в процентах целым числом.
  const asPercent = (fraction: number) => Math.round(fraction * 100)
  const fromPercent = (percent: number) => Math.round(percent) / 100

  return (
    <>
      <Panel title={t('compactTitle')} hint={t('compactEnableHint')} id="compact">
        <label className="sr-line" style={{ cursor: 'pointer' }}>
          <input className="sr-check" type="checkbox" checked={compact.enabled} disabled={busy}
            data-sravni="compact-enable"
            onChange={(event) => { apply('compact', { on: event.target.checked }) }} />
          <b>{t('compactEnabledLabel')}</b>
        </label>
        {compact.enabled ? (
          <>
            <div style={{ display: 'grid', gap: 6 }}>
              <span>{t('compactEngine')}</span>
              <div className="sr-line" role="radiogroup" aria-label={t('compactEngine')}>
                <button type="button" className={`sr-chip${compactEngine === 'stock' ? ' sr-chip-on' : ''}`}
                  role="radio" aria-checked={compactEngine === 'stock'} disabled={busy}
                  data-sravni="compact-engine-stock"
                  onClick={() => { apply('compact', { engine: 'stock', stock: compact.stock }) }}>
                  {t('compactEngineStock')}
                </button>
                <button type="button" className={`sr-chip${compactEngine === 'cheap' ? ' sr-chip-on' : ''}`}
                  role="radio" aria-checked={compactEngine === 'cheap'} disabled={busy}
                  data-sravni="compact-engine-cheap"
                  onClick={() => {
                    apply('compact', {
                      engine: 'cheap',
                      thresholdTokens: compact.thresholdTokens,
                      thresholdRatio: compact.thresholdRatio,
                      trigger: compact.trigger,
                    })
                  }}>
                  {t('compactEngineCheap')}
                </button>
              </div>
            </div>
            {compactEngine === 'stock' ? (
              <>
                <p className="sr-note">{t('compactStockHint')}</p>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 8 }}>
                  <NumberField label={t('compactStockThreshold')} value={asPercent(compact.stock.thresholdRatio)}
                    min={1} max={99} step={1} disabled={busy}
                    onCommit={(value) => { apply('compact', { stock: { ...compact.stock, thresholdRatio: fromPercent(value) } }) }} />
                </div>
                <p className="sr-faint">{t('compactThresholdHint')}</p>
                <Advanced t={t}>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 8 }}>
                    <NumberField label={t('compactStockRetain')} value={asPercent(compact.stock.retainRatio)}
                      min={1} max={98} step={1} disabled={busy}
                      onCommit={(value) => { apply('compact', { stock: { ...compact.stock, retainRatio: fromPercent(value) } }) }} />
                    <NumberField label={t('compactStockHeadroom')} value={compact.stock.headroomTokens}
                      min={0} max={1_000_000} step={1024} disabled={busy}
                      onCommit={(value) => { apply('compact', { stock: { ...compact.stock, headroomTokens: value } }) }} />
                    <NumberField label={t('compactStockRetries')} value={compact.stock.compactionRetries}
                      min={0} max={10} disabled={busy}
                      onCommit={(value) => { apply('compact', { stock: { ...compact.stock, compactionRetries: value } }) }} />
                  </div>
                </Advanced>
              </>
            ) : (
              <>
                <p className="sr-note">{t('compactCheapHint')}</p>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 8 }}>
                  <NumberField label={t('compactStockThreshold')} value={asPercent(compact.thresholdRatio)}
                    min={0} max={99} step={1} disabled={busy}
                    onCommit={(value) => { apply('compact', { thresholdRatio: fromPercent(value) }) }} />
                </div>
                <p className="sr-faint">{t('compactThresholdHint')}</p>
              </>
            )}
            {/* «Автоматическое сжатие» общее для обоих способов: у служебного это
                auto, у нашего — trigger (auto/manual). Значение синхронизируется
                в оба места YAML, чтобы переключение способа ничего не сбрасывало. */}
            <label className="sr-line" style={{ cursor: 'pointer' }}>
              <input className="sr-check" type="checkbox" checked={compact.trigger === 'auto'} disabled={busy}
                data-sravni="compact-trigger"
                onChange={(event) => { apply('compact', { trigger: event.target.checked ? 'auto' : 'manual' }) }} />
              <span className="sr-fill">
                {t('compactAutoCompress')}
                <br />
                <span className="sr-faint">{t('compactAutoCompressHint')}</span>
              </span>
            </label>
            {/* «Служебную модель» выбираем только для служебного сжатия: harness
                вызывает её сеть для суммаризации. Наш «Модификация» ничего не
                вызывает — сжатие детерминированное, поэтому выбор не нужен. */}
            {compactEngine === 'stock'
              ? <SideModelSelect t={t} remote={remote} state={state} catalog={catalog} disabled={busy} />
              : null}
          </>
        ) : null}
      </Panel>
      <Panel title={t('prunerTitle')} hint={t('prunerEnableHint')} id="pruner">
        <label className="sr-line" style={{ cursor: 'pointer' }}>
          <input className="sr-check" type="checkbox" checked={pruner.enabled} disabled={busy}
            data-sravni="pruner-enable"
            onChange={(event) => { apply('pruner', { on: event.target.checked }) }} />
          <b>{t('prunerEnabledLabel')}</b>
        </label>
        {pruner.enabled ? (
          <>
            <div style={{ display: 'grid', gap: 6 }}>
              <span>{t('prunerEngine')}</span>
              <div className="sr-line" role="radiogroup" aria-label={t('prunerEngine')}>
                <button type="button" className={`sr-chip${prunerEngine === 'stock' ? ' sr-chip-on' : ''}`}
                  role="radio" aria-checked={prunerEngine === 'stock'} disabled={busy}
                  data-sravni="pruner-engine-stock"
                  onClick={() => { apply('pruner', { engine: 'stock', stock: pruner.stock }) }}>
                  {t('prunerEngineStock')}
                </button>
                <button type="button" className={`sr-chip${prunerEngine === 'ours' ? ' sr-chip-on' : ''}`}
                  role="radio" aria-checked={prunerEngine === 'ours'} disabled={busy}
                  data-sravni="pruner-engine-ours"
                  onClick={() => { apply('pruner', { engine: 'ours', protectedTurns: pruner.protectedTurns, noOpGuard: pruner.noOpGuard }) }}>
                  {t('prunerEngineOurs')}
                </button>
              </div>
            </div>
            {prunerEngine === 'stock' ? (
              <>
                <p className="sr-note">{t('prunerStockHint')}</p>
                <Advanced t={t}>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 8 }}>
                    <NumberField label={t('prunerThreshold')} value={pruner.stock.thresholdChars}
                      min={1} max={10_000_000} step={1024} disabled={busy}
                      onCommit={(value) => { apply('pruner', { stock: { ...pruner.stock, thresholdChars: value } }) }} />
                    <NumberField label={t('prunerHead')} value={pruner.stock.headChars}
                      min={0} max={10_000_000} step={256} disabled={busy}
                      onCommit={(value) => { apply('pruner', { stock: { ...pruner.stock, headChars: value } }) }} />
                    <NumberField label={t('prunerTail')} value={pruner.stock.tailChars}
                      min={0} max={10_000_000} step={256} disabled={busy}
                      onCommit={(value) => { apply('pruner', { stock: { ...pruner.stock, tailChars: value } }) }} />
                  </div>
                </Advanced>
              </>
            ) : (
              <>
                <p className="sr-note">{t('prunerOursHint')}</p>
                <Advanced t={t}>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 8 }}>
                    <NumberField label={t('prunerProtectedTurns')} value={pruner.protectedTurns}
                      min={0} max={100} disabled={busy}
                      onCommit={(value) => { apply('pruner', { protectedTurns: value }) }} />
                  </div>
                </Advanced>
                <label className="sr-line" style={{ cursor: 'pointer' }}>
                  <input className="sr-check" type="checkbox" checked={pruner.noOpGuard} disabled={busy}
                    data-sravni="pruner-noop-guard"
                    onChange={(event) => { apply('pruner', { noOpGuard: event.target.checked }) }} />
                  <span className="sr-fill">
                    {t('prunerNoOpGuard')}
                    <br />
                    <span className="sr-faint">{t('prunerNoOpGuardHint')}</span>
                  </span>
                </label>
              </>
            )}
          </>
        ) : null}
      </Panel>
      {notice === null ? null : (
        <p className={notice.kind === 'ok' ? 'sr-ok' : notice.kind === 'warn' ? 'sr-caution' : 'sr-alert'} data-sravni="config-notice">
          {notice.text}
        </p>
      )}
      {action.error === null ? null : <p className="sr-alert">{action.error}</p>}
    </>
  )
}

/** Название агрегатора в интерфейсе (клиентская копия без серверных импортов). */
const AGG_TITLES: Record<string, string> = { polza: 'Polza', routerai: 'RouterAI', google: 'Google AI' }

/** Чипы фильтра по источнику в списке моделей: «Все» и по одному агрегатору. */
const SOURCE_CHIPS: readonly { id: 'all' | AggId; key: 'modelsSourceAll' | 'modelsSourcePolza' | 'modelsSourceRouterai' | 'modelsSourceGoogle' }[] = [
  { id: 'all', key: 'modelsSourceAll' },
  { id: 'polza', key: 'modelsSourcePolza' },
  { id: 'routerai', key: 'modelsSourceRouterai' },
  { id: 'google', key: 'modelsSourceGoogle' },
]

/** Стоимость 1М токенов чат-запроса: копия chatCost из каталога без node-импортов. */
function chatCostClient(p: Pick<Prices, 'tok_in' | 'tok_out'>): number {
  return 0.75 * (p.tok_in ?? 0) + 0.25 * (p.tok_out ?? 0)
}

/**
 * Оценка стоимости пинг-проверки: те же пессимистичные цифры, что и в
 * серверном `probeCostEstimate` (`src/probe.ts`).
 */
function probeCostClient(p: Prices): number {
  const input = p.tok_in ?? 100
  const output = p.tok_out ?? 100
  return (16 * input + 4 * output) / 1_000_000
}

/** Короткая ставка: «вход / выход», ₽ за 1М токенов. */
function shortPrice(p: Prices): string {
  // Рублёвого тарифа нет вовсе (прямой маршрут Google AI): прочерки читались бы
  // как «нет данных», поэтому строка говорит, что тариф не в рублях.
  if (p.tok_in === null && p.tok_out === null && p.tok_cache === null) return 'не в рублях'
  const rub = (value: number | null) => value === null ? '—' : `${formatRub(value)} ₽`
  return `${rub(p.tok_in)} / ${rub(p.tok_out)}`
}

/** Полный тариф: «вход / кэш / выход», ₽ за 1М токенов. */
function fullPrice(p: Prices): string {
  if (p.tok_in === null && p.tok_out === null && p.tok_cache === null) return 'тариф не в рублях · Google AI Studio'
  const rub = (value: number | null) => value === null ? '—' : `${formatRub(value)} ₽`
  let out = `${rub(p.tok_in)} / кэш ${rub(p.tok_cache)} / ${rub(p.tok_out)}`
  // Медиа-сверхнадбавка: за картинку/секунду и «минимум за запрос» платят
  // независимо от числа токенов, поэтому её нельзя прятать за «вход / выход».
  if (p.min !== null && p.min !== undefined) out += ` · от ${rub(p.min)} за запрос`
  if (p.img !== null && p.img !== undefined) out += ` · ${rub(p.img)} за картинку`
  if (p.sec !== null && p.sec !== undefined) out += ` · ${rub(p.sec)} за секунду`
  return out
}

/**
 * Тариф провайдера для строки списка.
 *
 * Каталог sravni-ai.ru отдаёт часть апстримов с пустыми ценами (`tok_in: null`)
 * — это провайдер, которого агрегатор сейчас не тарифицирует (нет ставки в его
 * прайсе). Раньше это рисовалось прочерками «— / кэш — / —» и читалось как
 * «нет данных»; теперь строка говорит словами, что именно не выяснено.
 */
function providerPrice(t: Translate, p: Prices): string {
  // Прямой маршрут Google: цен нет вовсе — не «нет данных», а «не в рублях».
  if (p.tok_in === null && p.tok_out === null && p.tok_cache === null) return t('providerNoPrice')
  return p.tok_in === null || p.tok_out === null ? t('providerNoPrice') : fullPrice(p)
}

function ModelRow({ t, remote, row, checked, providers, googleFreeTier, googleFilter, maxInputPriceRub, onToggle, onProbeDone }: {
  t: Translate
  remote: Remote
  row: CatalogRow
  checked: boolean
  /** Отмеченные вручную провайдеры; пусто — режим «Авто» или «Авто (кэш)». */
  providers: readonly string[]
  /** Включён ли бесплатный уровень Google AI Studio (плашка «Free Tier»). */
  googleFreeTier: boolean
  /** Активен фильтр «Google AI»: селект провайдеров у таких строк не рисуем. */
  googleFilter: boolean
  /** Лимит цены входа для проверки (₽/1М): дороже — сервер проверку пропускает. */
  maxInputPriceRub: number
  onToggle: (id: string, enabled: boolean) => void
  /** Перечитать каталог после проверки (в нём возвращаются статусы провайдеров). */
  onProbeDone: () => Promise<unknown>
}) {
  const action = useAction()
  const [choice, setChoice] = useState(row.active)
  useEffect(() => { setChoice(row.active) }, [row.active])
  const [open, setOpen] = useState(false)
  const [probing, setProbing] = useState(false)
  const [probeError, setProbeError] = useState<string | null>(null)
  /** Precondition/status info while a probe runs: current provider/feature. */
  const [probeStatus, setProbeStatus] = useState<string | null>(null)
  const [probeReply, setProbeReply] = useState<{ costRub: number; tokens: number; skipped: { variant: string; reason: string }[] } | null>(null)
  const probeAbort = useRef<AbortController | null>(null)
  /** Пакетный пинг всех провайдеров этой модели. */
  const [pinging, setPinging] = useState(false)
  const [pingNote, setPingNote] = useState<string | null>(null)
  /** Подробный результат пакетного пинга: кто ответил, кто молчит, кто пропущен. */
  const [pingResults, setPingResults] = useState<{
    alive: { variant: string; detail: string; costRub: number }[]
    dead: { variant: string; detail: string; costRub: number }[]
    skipped: { variant: string; reason: string }[]
    costRub: number
  } | null>(null)
  /**
   * Для пакетного пинга: какой агрегатор пинговать. `all` — провайдеры
   * обоих агрегаторов; `polza`/`routerai` — только выбранный.
   */
  const [pingAgg, setPingAgg] = useState<'all' | AggId>('all')
  /** Агрегаторы, у которых есть провайдеры у этой модели (для выбора пинга). */
  const pingAggs = useMemo(() => {
    const set = new Set<AggId>()
    for (const variant of row.variants) {
      if (variant.agg === null || variant.agg === 'google' || variant.provider === null) continue
      set.add(variant.agg)
    }
    return [...set]
  }, [row.variants])
  /** Итоговый агрегатор пинга из явного выбора пользователя. */
  const pingTarget: AggId | null = pingAgg === 'all' ? null : pingAgg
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
  // Модель идёт только прямым маршрутом Google (агрегаторы её не знают): выбор
  // «Авто/Авто (кэш)/провайдер» здесь пустой — вместо дропдауна плашка.
  // При активном фильтре «Google AI» плашка выводится и у всякой строки с
  // Google-вариантом: у Google-моделей в списке селект провайдеров не нужен.
  const googleOnly = useMemo(() => row.variants.length > 0 && row.variants.every(variant => variant.agg === 'google')
    || (googleFilter && row.variants.some(variant => variant.agg === 'google')), [row.variants, googleFilter])
  const selected = useMemo(() => new Set(providers), [providers])
  const manual = providers.length > 0
  const chosen = useMemo(() => offers.filter(variant => selected.has(variant.id)), [offers, selected])
  // Проверять можно только провайдеров с ценой за токены: без неё стоимость
  // запроса не посчитать. Медиа-тариф (`min`/`img`/`sec`) проверяется только
  // пингом: остальное стоит как полноценный запрос.
  const priced = useMemo(() => chosen.filter(variant => variant.prices.tok_in !== null && variant.prices.tok_out !== null), [chosen])
  /**
   * Провайдеры, которые сервер возьмёт в проверку, и отдельно те, что дороже
   * лимита цены входа: такие отбрасываются молча (со строкой «Пропущено»),
   * их нельзя показывать в числе запросов и в оценке стоимости.
   */
  const checkable = useMemo(() => priced.filter(variant => variant.prices.tok_in !== null && variant.prices.tok_in <= maxInputPriceRub), [priced, maxInputPriceRub])
  const tooExpensive = useMemo(() => priced.filter(variant => variant.prices.tok_in !== null && variant.prices.tok_in > maxInputPriceRub), [priced, maxInputPriceRub])
  const mediaPriced = (p: Prices) => p.img !== null || p.sec !== null || p.min !== null
  const pingOnly = ['ping'] as const
  const probeFloor = (p: Prices) => Math.max(p.min ?? 0, p.img ?? 0, p.sec ?? 0)
  /**
   * Каждая галочка — отдельный запрос. Медиа-тариф (`min`/`img`/`sec`) не
   * режет проверки, а честно добавляет свою «пол» к каждой: за запрос платят
   * минимум, а за картинку/секунду — сверху.
   */
  const probeEstimate = useMemo(() => checkable.reduce((sum, variant) => {
    const p = variant.prices
    const floor = mediaPriced(p) ? probeFloor(p) : 0
    return sum + probeCostClient(p) + floor
  }, 0), [checkable])
  /** Сколько пинг-запросов уйдёт: по одному на проверяемого провайдера. */
  const probeCount = checkable.length
  const unchecked = chosen.some(variant => row.caps[variant.id] === undefined)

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

  /**
   * Отправить микропроверки. Оценка (токены × тариф) видна рядом с чекбоксами,
   * запросы идут только по отмеченным провайдерам, которые не дороже лимита
   * проверки; сервер дополнительно не выходит за предохранитель.
   */
  const runProbe = async () => {
    const controller = new AbortController()
    probeAbort.current = controller
    setProbing(true)
    setProbeError(null)
    setProbeReply(null)
    setProbeStatus(checkable.length === 0 ? null : `проверяю ${checkable.map(variant => variant.id).join(', ')}`)
    try {
      const reply = await remote.probeModel(row.id, pingOnly, controller.signal)
      const tokens = reply.results.reduce((sum, result) => sum + (result.tokens?.input ?? 0) + (result.tokens?.output ?? 0), 0)
      setProbeReply({ costRub: reply.costRub, tokens, skipped: reply.skipped })
      await onProbeDone()
    } catch (problem) {
      if (controller.signal.aborted) setProbeError('проверка отменена')
      else setProbeError(problem instanceof Error ? problem.message : String(problem))
    } finally {
      if (probeAbort.current === controller) probeAbort.current = null
      setProbing(false)
      setProbeStatus(null)
    }
  }

  /**
   * Пакетный пинг всех провайдеров этой модели (с учётом чипа агрегатора).
   * Одна проверка `ping` на провайдера, результат сохраняется в caps и
   * остаётся видимым в списке (✓/✗ «пинг»).
   */
  const pingAllProviders = async () => {
    const controller = new AbortController()
    probeAbort.current = controller
    setPinging(true)
    setPingNote(null)
    setPingResults(null)
    setProbeError(null)
    try {
      const reply = await remote.probePingModel(row.id, pingTarget, controller.signal)
      const alive = reply.results.filter(item => item.ok)
      const dead = reply.results.filter(item => !item.ok)
      setPingNote(t('batchPingDone', { alive: alive.length, total: reply.results.length, skipped: reply.skipped.length, cost: formatRubAdaptive(reply.costRub) }))
      setPingResults({
        alive: alive.map(item => ({ variant: item.variant, detail: item.detail, costRub: item.costRub })),
        dead: dead.map(item => ({ variant: item.variant, detail: item.detail, costRub: item.costRub })),
        skipped: reply.skipped.map(item => ({ variant: item.variant, reason: item.reason })),
        costRub: reply.costRub,
      })
      await onProbeDone()
    } catch (problem) {
      if (controller.signal.aborted) setProbeError('проверка отменена')
      else setProbeError(problem instanceof Error ? problem.message : String(problem))
    } finally {
      if (probeAbort.current === controller) probeAbort.current = null
      setPinging(false)
    }
  }

  // Подпись кнопки дропдауна: текущий выбор.
  let buttonLabel: string
  if (!manual) buttonLabel = choice === 'auto:agent' ? 'Авто (кэш)' : 'Авто'
  else if (chosen.length === 1) buttonLabel = `${chosen[0]!.name} · ${shortPrice(chosen[0]!.prices)}`
  else if (chosen.length === 0) {
    // Отмеченные провайдеры пропали из каталога (агрегатор выключен, модель
    // ушла из выдачи): Math.min() по пустому списку давал «от Infinity ₽».
    buttonLabel = 'Авто'
  } else {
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
          {row.vision ? <span className="sr-tag">{t('modelVision')}</span> : null}
          {row.tools ? <span className="sr-tag">{t('modelTools')}</span> : <span className="sr-tag sr-tag-warn">{t('modelNoTools')}</span>}
        </div>
        {googleOnly ? (
          <span className="sr-tag sr-tag-google" title={t('googleOnlyHint')}>
            {googleFreeTier ? t('googleOnlyFree') : t('googleOnly')}
          </span>
        ) : (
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
                    <span className="sr-faint sr-dd-price">
                      {providerPrice(t, variant.prices)}
                    </span>
                  </button>
                )
              })}
            </div>,
            document.body,
          ) : null}
        </div>
        )}
        {chosen.length === 0 ? null : (
          <div className="sr-line" style={{ flexWrap: 'wrap', gap: 6 }}>
            {chosen.map(variant => {
              const known = row.caps[variant.id]
              return (
                <span key={variant.id} className="sr-tag"
                  title={known?.ping === undefined ? t('probePingMaybe') : `${t('probePing')} ${known.ping ? t('probePingYes') : t('probePingNo')}`}>
                  {variant.name}
                  {known?.ping === undefined ? null : (
                    <span className="sr-cap">
                      {t('probePing')}
                    <StatusMark kind={known.ping ? 'yes' : 'no'}
                        title={`${t('probePing')} ${known.ping ? t('probePingYes') : t('probePingNo')}`} />
                    </span>
                  )}
                </span>
              )
            })}
            {!row.probeable ? (
              <span className="sr-faint">{row.probeBlocked ?? t('probeNotChecked')}</span>
            ) : pinging ? (
              <>
                <span className="sr-faint">{t('batchPingRunning')}</span>
                <button type="button" className="sr-btn" onClick={() => { probeAbort.current?.abort() }}>{t('probeCancel')}</button>
              </>
            ) : probing ? (
              <>
                <span className="sr-faint">{t('probeRunning')}{probeStatus === null ? '' : ` · ${probeStatus}`}</span>
                <button type="button" className="sr-btn" onClick={() => { probeAbort.current?.abort() }}>{t('probeCancel')}</button>
              </>
            ) : (
              <>
                <span className="sr-faint">{t('probePing')} — {t('probePingHint')}</span>
                <span className="sr-caution">{t('probeWarn', { count: probeCount, cost: formatRubAdaptive(probeEstimate) })}</span>
                {tooExpensive.length === 0 ? null : (
                  <span className="sr-faint">{t('probeSkipped', { list: tooExpensive.map(variant => `${variant.id}: ${t('probeTooExpensive', { price: formatRub(variant.prices.tok_in ?? 0), limit: formatRub(maxInputPriceRub) })}`).join('; ') })}</span>
                )}
                <button type="button" className="sr-btn sr-primary" disabled={checkable.length === 0}
                  title={checkable.length === 0 ? t('probeNotChecked') : t('probeWarn', { count: probeCount, cost: formatRubAdaptive(probeEstimate) })}
                  onClick={() => { void runProbe() }}>
                  {t('probeSend')}
                </button>
                <button type="button" className="sr-btn" data-sravni="batch-ping-model"
                  title={t('batchPingHint')}
                  onClick={() => { void pingAllProviders() }}>
                  {t('batchPing')}
                </button>
                {pingAggs.length > 0 ? (
                  <span className="sr-check-group" data-sravni="batch-ping-agg">
                    <label className="sr-check-label" title={t('batchPingAggHint')}>
                      {t('batchPingAgg')}
                      <select className="sr-input" value={pingAgg ?? 'all'}
                        onChange={event => { setPingAgg(event.target.value === 'all' ? 'all' : event.target.value as AggId) }}>
                        <option value="all">{t('batchPingAggAll')}</option>
                        {pingAggs.map(agg => <option key={agg} value={agg}>{agg}</option>)}
                      </select>
                    </label>
                  </span>
                ) : null}
              </>
            )}
          </div>
        )}
        {unchecked && chosen.length > 0 && row.probeable && !probing ? <span className="sr-note">{t('probeNotChecked')}</span> : null}
        {pingNote === null ? null : <span className="sr-ok">{pingNote}</span>}
        {pingResults === null ? null : (
          <div className="sr-ping-results" data-sravni="batch-ping-results">
            {pingResults.alive.length > 0 ? (
              <div className="sr-ping-line">
                <span className="sr-ok">{t('batchPingAlive')}:</span>
                <span>{pingResults.alive.map(item => item.variant).join(', ')}</span>
              </div>
            ) : null}
            {pingResults.dead.length > 0 ? (
              <div className="sr-ping-line">
                <span className="sr-alert">{t('batchPingDead')}:</span>
                <span>{pingResults.dead.map(item => item.variant).join(', ')}</span>
              </div>
            ) : null}
            {pingResults.skipped.length > 0 ? (
              <div className="sr-ping-line">
                <span className="sr-faint">{t('batchPingSkippedLabel')}:</span>
                <span>{pingResults.skipped.map(item => `${item.variant} (${item.reason})`).join('; ')}</span>
              </div>
            ) : null}
            {pingResults.alive.length + pingResults.dead.length > 0 ? (
              <details className="sr-ping-details">
                <summary className="sr-faint">{t('batchPingDetails')}</summary>
                <ul className="sr-ping-list">
                  {pingResults.alive.map(item => (
                    <li key={`alive:${item.variant}`} className="sr-faint">
                      <span className="sr-ok">✓</span> {item.variant} — {item.detail}
                    </li>
                  ))}
                  {pingResults.dead.map(item => (
                    <li key={`dead:${item.variant}`} className="sr-faint">
                      <span className="sr-alert">✗</span> {item.variant} — {item.detail}
                    </li>
                  ))}
                  {pingResults.skipped.map(item => (
                    <li key={`skip:${item.variant}`} className="sr-faint">
                      — {item.variant} — {item.reason}
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
          </div>
        )}
        {probeReply === null ? null : (
          <span className="sr-faint">
            {t('probeDone', { cost: formatRubAdaptive(probeReply.costRub) })}
            {probeReply.tokens === 0 ? '' : ` · ${t('probeTokens', { count: probeReply.tokens })}`}
            {probeReply.skipped.length === 0 ? '' : ` · ${t('probeSkipped', { list: probeReply.skipped.map(item => `${item.variant}: ${item.reason}`).join('; ') })}`}
          </span>
        )}
        {probeError === null ? null : <span className="sr-alert">{probeError}</span>}
        {action.error === null ? null : <span className="sr-alert">{action.error}</span>}
      </div>
    </div>
  )
}

function Models({ t, remote, state, catalog, catalogFailure, catalogStatus, onRefresh, onProbeDone }: Shared & { state: StateView; catalog: CatalogRow[] | null; catalogFailure: string | null; catalogStatus: CatalogStatus | null; onRefresh: () => Promise<unknown>; onProbeDone: () => Promise<unknown> }) {
  const [query, setQuery] = useState('')
  const [onlyMarked, setOnlyMarked] = useState(false)
  /** Фильтр по источнику: `all` — все, либо один агрегатор. */
  const [source, setSource] = useState<'all' | AggId>('all')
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
    // Источник: строка попадает в чип, если у неё есть вариант этого агрегатора.
    // Для «Google AI» это ровно модели из google_models.json (freeTier-фильтр
    // решает сервер, поэтому список сам сужается до 8 или остаётся полным 27-м).
    if (source !== 'all') rows = rows.filter(row => row.variants.some(variant => variant.agg === source))
    if (onlyMarked) rows = rows.filter(row => chosen.has(row.id))
    return rows
  }, [all, query, onlyMarked, chosen, source])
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
    <Panel title={t('modelsTitle')} hint={t('modelsHint')} id="models">
      {/* Параметры проверки возможностей: раньше 1 ₽ предохранителя был
          жёстко в конфиге, и проверка дорогой модели сразу отсекалась.
          Значения из настроек сильнее конфига плагина; пусто — действует конфиг. */}
      <div className="sr-line" data-sravni="probe-limits">
        <span className="sr-faint">{t('probeLimitsTitle')}</span>
        <NumberField label={t('probeLimitsTotal')} value={state.probeLimits.totalRub}
          min={0} max={100_000} step={0.5} disabled={action.busy}
          onCommit={(value) => { action.run(() => remote.setOptions({ probeMaxTotalRub: value })) }} />
        <NumberField label={t('probeLimitsInputPrice')} value={state.probeLimits.maxInputPriceRub}
          min={0} max={100_000} step={10} disabled={action.busy}
          onCommit={(value) => { action.run(() => remote.setOptions({ probeMaxInputPriceRub: value })) }} />
        <span className="sr-note sr-fill">{t('probeLimitsTotalHint')} {t('probeLimitsInputPriceHint')}</span>
      </div>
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
      {/* Фильтр по источнику: «Все» или один агрегатор. Чип «Google AI» оставляет
          только модели из google_models.json (8 бесплатных при включённом
          Free Tier, все 27 при снятом) — модели Polza и RouterAI не попадают. */}
      <div className="sr-line sr-chips" role="group" aria-label={t('modelsSourceLabel')} data-sravni="source-filter">
        {SOURCE_CHIPS.map(chip => (
          <button type="button" key={chip.id}
            className={`sr-chip${source === chip.id ? ' sr-chip-on' : ''}`}
            aria-pressed={source === chip.id}
            data-sravni={`source-${chip.id}`}
            onClick={() => { setSource(chip.id) }}>
            {chip.id === 'all' ? null : <AggIcon agg={chip.id} size={12} />}
            <span className="sr-chip-name">{t(chip.key)}</span>
          </button>
        ))}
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
            providers={state.prefs.modelProviders[row.id] ?? []} googleFreeTier={state.prefs.googleFreeTier}
            googleFilter={source === 'google'}
            maxInputPriceRub={state.probeLimits.maxInputPriceRub}
            onToggle={toggle} onProbeDone={onProbeDone} />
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
    <Panel title={t('updateTitle')} hint={t('updateHint')} id="updates">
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

/**
 * Раздел «Починка сессий»: список файлов `~/.dsh/sessions/…/session.v4.jsonl.zstd`
 * с диагнозом. В карточке — полный UUID (с копированием), декодированный cwd,
 * заголовок, дата изменения и статус; у повреждённой — кнопка отката хвоста.
 *
 * Поиск — по UUID (полному или части, например `696b3b`), а также по cwd и
 * заголовку: фильтр на стороне клиента, чтобы не дёргать диск на каждый символ.
 */
function SessionsRepair({ t, remote }: Shared) {
  const [sessions, setSessions] = useState<readonly SessionDiagnosisView[] | null>(null)
  const [root, setRoot] = useState<string>('')
  const [query, setQuery] = useState('')
  const [failure, setFailure] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [repairing, setRepairing] = useState<string | null>(null)

  const load = useCallback(() => {
    setBusy(true)
    setFailure(null)
    remote.damagedSessions()
      .then((reply) => { setSessions(reply.sessions); setRoot(reply.root); setFailure(null) })
      .catch((problem: unknown) => { setFailure(problem instanceof Error ? problem.message : String(problem)) })
      .finally(() => { setBusy(false) })
  }, [remote])

  useEffect(() => { load() }, [load])

  const needle = query.trim().toLowerCase()
  const visible = useMemo(() => {
    if (sessions === null) return null
    if (needle === '') return sessions
    return sessions.filter(item => `${item.sessionId} ${item.cwd ?? ''} ${item.title ?? ''}`.toLowerCase().includes(needle))
  }, [sessions, needle])

  const copyUuid = (id: string) => {
    const text = sessionUuid(id)
    void navigator.clipboard?.writeText(text).then(
      () => { setCopiedId(id); setNote(null); setTimeout(() => { setCopiedId((current) => (current === id ? null : current)) }, 1600) },
      () => { setNote(`Не удалось скопировать ${text}`) },
    )
  }

  const repair = (item: SessionDiagnosisView) => {
    const seq = item.suggestedDropFromSeq
    const id = sessionUuid(item.sessionId)
    const message = seq === null ? `Откатить сессию ${id}?` : t('sessionsRepairConfirm', { id, seq })
    if (!window.confirm(message)) return
    setRepairing(item.path)
    setFailure(null)
    remote.repairSession(item.path, seq)
      .then((result) => {
        setNote(`${t('sessionsRepairDone', { before: result.eventsBefore, after: result.eventsAfter, backup: result.backup })} ${result.healthy ? t('sessionsRepairHealthy') : ''}`.trim())
        load()
      })
      .catch((problem: unknown) => { setFailure(problem instanceof Error ? problem.message : String(problem)) })
      .finally(() => { setRepairing(null) })
  }

  const remove = (item: SessionDiagnosisView) => {
    const id = sessionUuid(item.sessionId)
    if (!window.confirm(t('sessionsDeleteConfirm', { id, backup: 'session-backups' }))) return
    setBusy(true)
    remote.deleteSession(item.path)
      .then((result) => { setNote(t('sessionsDeleteDone', { backup: result.backup })); load() })
      .catch((problem: unknown) => { setFailure(problem instanceof Error ? problem.message : String(problem)) })
      .finally(() => { setBusy(false) })
  }

  const dateOf = (epochMs: number | null): string => {
    if (epochMs === null) return '—'
    try {
      return new Date(epochMs).toLocaleString()
    } catch {
      return String(epochMs)
    }
  }

  return (
    <Panel title={t('sessionsTitle')} hint={t('sessionsHint')} id="sessions">
      <div className="sr-sessions" data-sravni="sessions">
        <div className="sr-sessions-bar">
          <input
            type="search"
            className="sr-input sr-fill"
            data-sravni="sessions-search"
            aria-label={t('sessionsSearch')}
            placeholder={t('sessionsSearchPlaceholder')}
            value={query}
            onChange={(event) => { setQuery(event.target.value) }}
          />
          <button type="button" className="sr-btn" data-sravni="sessions-refresh" disabled={busy}
            onClick={() => { load() }}>
            {t('sessionsRefresh')}
          </button>
        </div>
        {root === '' ? null : <p className="sr-faint">{t('sessionsRoot', { root })}</p>}
        {note === null ? null : <p className="sr-ok">{note}</p>}
        {failure === null ? null : <p className="sr-alert">{failure}</p>}
        {visible === null
          ? <p className="sr-note">{busy ? t('sessionsLoading') : '…'}</p>
          : visible.length === 0
            ? <p className="sr-note">{needle === '' ? t('sessionsEmpty') : t('sessionsEmptySearch')}</p>
            : (
              <div className="sr-sessions-list">
                {visible.map((item) => {
                  const damaged = item.status !== 'ok'
                  const liveOnly = item.active === true && item.status === 'damaged' && item.reason === 'файл обрывается внутри открытого хода/шага'
                  const badgeClass = item.status === 'ok'
                    ? 'sr-session-badge-ok'
                    : item.status === 'damaged' ? 'sr-session-badge-damaged' : 'sr-session-badge-unreadable'
                  const label = item.status === 'ok'
                    ? t('sessionsOk')
                    : item.status === 'damaged' ? t('sessionsDamaged') : t('sessionsUnreadable')
                  return (
                    <article key={item.path} className={`sr-session${damaged && !liveOnly ? ' sr-session-damaged' : ''}`}
                      data-sravni="session-card" data-session-id={item.sessionId}>
                      <div className="sr-session-head">
                        <span className="sr-session-id" title={t('sessionsCopyHint')}>{item.sessionId}</span>
                        <span className="sr-session-actions">
                          {liveOnly
                            ? <span className="sr-session-badge sr-session-badge-active">{t('sessionsActive')}</span>
                            : <span className={`sr-session-badge ${badgeClass}`}>{label}</span>}
                          {item.active === true && !liveOnly ? <span className="sr-session-badge sr-session-badge-active">{t('sessionsActive')}</span> : null}
                          <button type="button" className="sr-btn" data-sravni="session-copy"
                            title={t('sessionsCopyHint')}
                            onClick={() => { copyUuid(item.sessionId) }}>
                            {copiedId === item.sessionId ? t('sessionsCopied') : t('sessionsCopy')}
                          </button>
                        </span>
                      </div>
                      <div className="sr-session-meta">
                        <div>
                          <span className="sr-session-label">{t('sessionsCwd')}: </span>
                          <span title={item.cwd ?? ''}>{item.cwd ?? '—'}</span>
                        </div>
                        <div>
                          <span className="sr-session-label">{t('sessionsTitleLabel')}: </span>
                          <span title={item.title ?? ''}>{item.title ?? t('sessionsNoTitle')}</span>
                        </div>
                        <div>
                          <span className="sr-session-label">{t('sessionsModified')}: </span>
                          <span title={dateOf(item.modifiedAt)}>{dateOf(item.modifiedAt)}</span>
                          <span className="sr-faint"> · {t('sessionsEvents', { count: item.events })}</span>
                        </div>
                      </div>
                      {item.reason === null ? null : <p className="sr-caution">{t('sessionsReason', { reason: item.reason })}</p>}
                      {damaged && !liveOnly ? (
                        <div className="sr-session-actions">
                          {item.suggestedDropFromSeq === null ? null
                            : <span className="sr-faint">{t('sessionsDropAt', { seq: item.suggestedDropFromSeq })}</span>}
                          <button type="button" className="sr-btn sr-primary" data-sravni="session-repair"
                            disabled={repairing !== null || busy || item.active === true}
                            title={item.active === true ? t('sessionsBlockedActive') : undefined}
                            onClick={() => { repair(item) }}>
                            {repairing === item.path ? t('sessionsRepairBusy') : t('sessionsRepair')}
                          </button>
                          <button type="button" className="sr-btn" data-sravni="session-delete"
                            disabled={busy || item.active === true}
                            title={item.active === true ? t('sessionsBlockedActive') : undefined}
                            onClick={() => { remove(item) }}>
                            {t('sessionsDelete')}
                          </button>
                        </div>
                      ) : null}
                    </article>
                  )
                })}
              </div>
            )}
      </div>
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

  // Каталог перечитывается, когда меняются включённые агрегаторы:
  // варианты выбора на сервере считаются по ним. Первый запуск пропускается —
  // каталог уже запрошен выше.
  const signature = state === null ? '' : `${state.prefs.enabledModels.join(',')}|${JSON.stringify(state.prefs.aggregators)}|${state.prefs.googleFreeTier ? 'free' : 'paid'}`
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
          <Options t={t} remote={remote} state={state} />
          <Compaction t={t} remote={remote} state={state} catalog={catalog} />
          <Models t={t} remote={remote} state={state} catalog={catalog} catalogFailure={catalogFailure} catalogStatus={catalogStatus} onRefresh={refreshCatalog} onProbeDone={loadCatalog} />
          <Panel title={t('billingTitle')} id="billing">
            <p className="sr-note">{t('billingBody')}</p>
          </Panel>
          <SessionsRepair t={t} remote={remote} />
          <Updates t={t} remote={remote} state={state} />
        </>
      )}
    </div>
  )
}
