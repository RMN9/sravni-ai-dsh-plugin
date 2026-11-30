// Счётчик расхода в нижней панели разговора (conversation.composer.dock):
// компактная плашка «≈ X,XX ₽», по наведению или нажатию — подробности.
// Опрос только в видимой вкладке: в фоновой сервер не дёргаем (дисциплина RouterAI).
import { useEffect, useRef, useState } from 'react'
import { count, formatRubSmart, percent } from './format.ts'
import { SravniMark } from './parts.tsx'
import type { Remote, SpendView } from './remote.ts'
import type { Translate } from './texts.ts'

const POLL_MS = 4_000
const HIDDEN_RECHECK_MS = 6_000
/** С какого объёма подсказка о низком попадании в кэш становится уместной. */
const BIG_CONTEXT_TOKENS = 50_000
const LOW_CACHE_RATE = 0.5

function isLowCache(spend: SpendView): boolean {
  const prompt = spend.tokens.input + spend.tokens.cacheRead + spend.tokens.cacheWrite
  return prompt >= BIG_CONTEXT_TOKENS && spend.cacheHitRate !== null && spend.cacheHitRate < LOW_CACHE_RATE
}

export function SessionCost({ t, remote, sessionId }: { t: Translate; remote: Remote; sessionId?: string }) {
  const [spend, setSpend] = useState<SpendView | null>(null)
  const [clicked, setClicked] = useState(false)
  const [hovered, setHovered] = useState(false)
  const anchor = useRef<HTMLSpanElement>(null)
  const open = clicked || hovered

  useEffect(() => {
    setSpend(null)
    if (sessionId === undefined) return
    let alive = true
    let timer: ReturnType<typeof setTimeout> | undefined
    let lastCalls = 0
    const tick = async () => {
      // Скрытая вкладка сервер не беспокоит: только редкая проверка видимости.
      if (document.hidden) {
        if (alive) timer = setTimeout(() => { void tick() }, HIDDEN_RECHECK_MS)
        return
      }
      try {
        const next = await remote.spendOf(sessionId)
        if (alive) {
          setSpend(next)
          // Вызовов стало больше — в чате завершился ответ модели: уведомляем
          // плашку баланса в сайдбаре, что деньги списаны и цифру пора
          // перечитать.
          const calls = next?.calls ?? 0
          if (calls > lastCalls) remote.notifyTurnComplete()
          lastCalls = calls
        }
      } catch { /* сеть — попробуем позже */ }
      if (alive) timer = setTimeout(() => { void tick() }, POLL_MS)
    }
    void tick()
    // Вкладку показали снова — сразу свежие цифры, не дожидаясь такта.
    const visible = () => { if (!document.hidden) { clearTimeout(timer); void tick() } }
    document.addEventListener('visibilitychange', visible)
    return () => {
      alive = false
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', visible)
    }
  }, [sessionId, remote])

  // Подробности закрываются нажатием мимо и клавишей Escape.
  useEffect(() => {
    if (!open) return
    const outside = (event: PointerEvent) => {
      if (anchor.current?.contains(event.target as Node)) return
      setClicked(false)
      setHovered(false)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      setClicked(false)
      setHovered(false)
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [open])

  if (spend === null || spend.calls === 0) return null
  const models = Object.entries(spend.models ?? {}).sort(([, a], [, b]) => b.rub - a.rub)
  const low = isLowCache(spend)

  return (
    <span className={`sr-cost${low ? ' sr-warn' : ''}`} ref={anchor} data-sravni="session-cost"
      onPointerEnter={() => { setHovered(true) }}
      onPointerLeave={() => { setHovered(false) }}>
      <button type="button" aria-expanded={open} title={t('costTitle')}
        onClick={() => { setClicked(value => !value) }}>
        <SravniMark size={13} />
        ≈ {formatRubSmart(spend.rub)} ₽
      </button>
      {open ? (
        <div className="sr-sheet" role="dialog" aria-label={t('costTitle')}>
          <dl>
            <dt>{t('costTitle')}</dt><dd>≈ {formatRubSmart(spend.rub)} ₽</dd>
            <dt>{t('costLast')}</dt><dd>{formatRubSmart(spend.lastRub)} ₽</dd>
            <dt>{t('costCache')}</dt><dd>{percent(spend.cacheHitRate)}</dd>
            <dt>{t('costCalls')}</dt><dd>{count(spend.calls)}</dd>
            <dt>{t('costInput')}</dt><dd>{count(spend.tokens.input)}</dd>
            <dt>{t('costCacheRW')}</dt><dd>{count(spend.tokens.cacheRead)} / {count(spend.tokens.cacheWrite)}</dd>
            <dt>{t('costOutput')}</dt><dd>{count(spend.tokens.output)}</dd>
            {(spend.tokens.reasoning ?? 0) > 0 ? (
              <>
                <dt>{t('costReasoning')}</dt><dd>{count(spend.tokens.reasoning)}</dd>
              </>
            ) : null}
          </dl>
          {models.length === 0 ? null : (
            <ul>
              <li><span className="sr-faint">{t('costModels')}</span></li>
              {models.map(([model, share]) => (
                <li key={model}>
                  <span className="sr-clip">{model}</span>
                  <span>{share.calls}×</span>
                  <b>{formatRubSmart(share.rub)} ₽</b>
                </li>
              ))}
            </ul>
          )}
          {spend.unpriced > 0 ? <span className="sr-caution">{t('costUnpriced', { count: spend.unpriced })}</span> : null}
          {low ? <span className="sr-caution">{t('costLowCache')}</span> : null}
          <span className="sr-faint">{t('costNote')}</span>
        </div>
      ) : null}
    </span>
  )
}
