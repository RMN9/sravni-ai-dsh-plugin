// Счётчик расхода в нижней панели разговора (conversation.composer.dock):
// компактная плашка «≈ X,XX ₽», по наведению или нажатию — подробности.
// Опрос только в видимой вкладке: в фоновой сервер не дёргаем (дисциплина RouterAI).
//
// Вёрстка поповера: строгая сетка «подпись | цифры». Ширина панели зафиксирована
// в CSS (--sr-sheet-w), подпись обрезается «…», цифры не переносятся и
// выравниваются по правому краю моноширинными цифрами, поэтому появление
// условного блока стоп-крана не сдвигает колонку значений.
//
// Содержимое — только тарификация: объёмы токенов по статьям и итоговые рубли.
// Справочный слой (прогнозы стоимости шага, спарклайн, рост контекста, доли)
// удалён: он занимал место в узкой панели, а проверить эти числа человек не мог.
import { useEffect, useRef, useState } from 'react'
import { count, formatRub2, formatRubFixed, formatRubRequest, formatRubSession, percent, rubExact, tokenVolume } from './format.ts'
import { SravniMark } from './parts.tsx'
import type { Remote, SpendView } from './remote.ts'
import type { Translate } from './texts.ts'

const POLL_MS = 3_000
const HIDDEN_RECHECK_MS = 6_000
/**
 * Дорогой следующий шаг: при попадании в кэш ~99% даже большой контекст стоит
 * копейки, поэтому сигналим только о реальных деньгах, а не о размере истории.
 */
const EXPENSIVE_STEP_RUB = 1

/** Сумма в поповере и на плашке: два знака, у копеечных — три (см. format.ts). */
function rub(value: number | null | undefined): string {
  return formatRubFixed(value)
}

/** Подпись строки: длинное имя модели/провайдера обрезается в CSS, но не в тултипе. */
function Row({ label, hint, value, title, tone, extra, wide }: {
  label: string
  hint?: string | undefined
  value: string
  title?: string | undefined
  tone?: 'money' | 'good' | 'warn' | 'miss' | undefined
  extra?: string | undefined
  /** Длинное значение: разрешить перенос вместо выдавливания подписи. */
  wide?: boolean | undefined
}) {
  return (
    <>
      <dt title={hint ?? label}>{label}</dt>
      <dd className={`${tone === undefined ? '' : `sr-${tone}`}${wide === true ? ' sr-wide' : ''}`.trim() || undefined}
        title={title ?? value}>
        {value}
        {extra === undefined ? null : <span className="sr-faint"> {extra}</span>}
      </dd>
    </>
  )
}

export function SessionCost({ t, remote, sessionId }: { t: Translate; remote: Remote; sessionId?: string }) {
  const [spend, setSpend] = useState<SpendView | null>(null)
  const [clicked, setClicked] = useState(false)
  const [hovered, setHovered] = useState(false)
  // Идёт снятие остановки или сброс показаний: кнопка занята — второй клик не шлём.
  const [busy, setBusy] = useState(false)
  const anchor = useRef<HTMLSpanElement>(null)
  /** Перезапуск опроса и сброс счётчика вызовов после ручного обнуления. */
  const resetTick = useRef<(() => void) | undefined>(undefined)
  const open = clicked || hovered

  /**
   * «Продолжить»: снять остановку и дать следующему вызову уйти.
   *
   * Причину человек уже прочитал в поповере, поэтому после снятия опрос
   * перечитает расход — плашка вернётся к обычному виду без кнопки. Смену
   * провайдера и прочие решения он принимает дальше сам.
   */
  const resume = async (): Promise<void> => {
    if (sessionId === undefined || busy) return
    setBusy(true)
    try {
      await remote.confirmGuard(sessionId, 'continue')
      setSpend(await remote.spendOf(sessionId))
    } catch { /* сеть — состояние перечитает плановый опрос */ } finally {
      setBusy(false)
    }
  }

  /**
   * «Сбросить показания»: обнуляем накопленный расход текущей сессии.
   * Сессия одна на несколько дней и агентов, поэтому это ручной учётный
   * период, а не автоматика по смене id. История разговора не трогается.
   */
  const reset = async (): Promise<void> => {
    if (sessionId === undefined || busy) return
    setBusy(true)
    try {
      await remote.resetSpend(sessionId)
      setSpend(null)
      // Накопленный calls обнулился: дальше сравнение с прежним числом
      // подавило бы уведомление баланса и перерисовку после первого вызова.
      resetTick.current?.()
    } catch { /* сеть — плановый опрос перечитает прежние цифры */ } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    setSpend(null)
    if (sessionId === undefined) return
    let alive = true
    let timer: ReturnType<typeof setTimeout> | undefined
    let lastCalls = 0
    const tick = async () => {
      // Каждый тик — один таймер: снимаем предыдущий, иначе мгновенное
      // обновление после ответа складывалось бы с плановым.
      if (alive) clearTimeout(timer)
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
    resetTick.current = () => { lastCalls = 0; void tick() }
    // Вкладку показали снова — сразу свежие цифры, не дожидаясь такта.
    const visible = () => { if (!document.hidden) { clearTimeout(timer); void tick() } }
    document.addEventListener('visibilitychange', visible)
    // Ответ завершён — обновляем сразу, не ждём планового опроса.
    const stopTurn = remote.onTurnComplete(() => { if (!document.hidden) void tick() })
    return () => {
      alive = false
      resetTick.current = undefined
      clearTimeout(timer)
      stopTurn()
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
  // Последний запрос: предпочитаем факт Polza (там точное списание), иначе наш
  // расчёт по токенам.
  const fact = spend.fact
  const fromFact = fact !== null && fact !== undefined && fact.promptTokens !== null
  const lastCost = fromFact ? (fact.costRub ?? spend.lastRub) : (spend.last?.rub ?? spend.lastRub)
  // Токены последнего запроса: из факта Polza, иначе из нашего счётчика.
  // `вход` — именно НЕкэшированный остаток, а не весь промпт: харнесс сам
  // складывает статьи в `contextTokens` для своей всплывашки («Messages ~68,2K»),
  // и полный промпт был бы третьим числом той же величины. А 904 — отдельная
  // статья счёта, по которой тарифицируется запрос.
  const lastIn = fromFact
    ? Math.max(0, (fact.promptTokens ?? 0) - (fact.cachedTokens ?? 0))
    : (spend.last?.input ?? 0)
  const lastCacheRead = fromFact ? (fact.cachedTokens ?? 0) : (spend.last?.cacheRead ?? 0)
  const lastOut = fromFact ? (fact.completionTokens ?? 0) : (spend.last?.output ?? 0)
  // Рассуждения — прочерк, а не «0»: в старых записях поля нет вовсе, и ноль
  // читался бы как «модель не думала». Внутри `output` они уже сидят.
  const lastReasoning = fromFact
    ? fact.reasoningTokens
    : (spend.last?.reasoningReported === true ? spend.last.reasoning : null)
  // Кэш-хит последнего запроса: та же формула, что у харнесса в доке
  // (cacheRead ÷ contextTokens), но по НАШЕМУ запросу, а не по текущему окну.
  const lastHit = lastCacheRead + lastIn > 0 ? lastCacheRead / (lastCacheRead + lastIn) : null
  // Объём сессии: все статьи всех вызовов. Считается из накопленных итогов,
  // а не из `last` — иначе это был бы объём одного запроса.
  const sessionTokens = spend.tokens.input + spend.tokens.cacheRead
    + spend.tokens.cacheWrite + spend.tokens.output
  // Строки «сэкономлено на кэше» здесь БОЛЬШЕ НЕТ, и это осознанно. Прежняя
  // формула делила цену одного множества токенов на другое:
  //   tokenRub = lastCost / lastInput — средняя цена токена по ВСЕМУ запросу,
  //                                     где 86% стоимости это кэш;
  //   saved = cacheRead × tokenRub × (1 − cacheShare) / cacheShare
  // `cacheRead` (77 568) в `lastInput` (904) не входит вовсе — числитель и
  // знаменатель из разных множеств. Число выглядело как деньги, но не
  // соответствовало ни одной наблюдаемой величине, и показывалось зелёным как
  // выгода. Кэш стоит реальных денег (у Polza цена кэша в скобках), поэтому
  // «экономия» вводила в заблуждение. Показываем только факты: объём
  // прочитанного из кэша и уплаченную за него сумму.
  // Справочный слой (ход, спарклайн, рост контекста, прогноз следующего шага)
  // удалён целиком: поповер показывает тарификацию — сколько токенов прошло и
  // сколько это стоило. Прогнозы и производные показатели только засоряли
  // узкую панель, а проверить их человек не мог.
  // Стоп-кран: шлюз выполнил запрос не тем провайдером, что выбран. Показываем
  // до конца хода-нарушителя (снимает сервер на `agent/turn-stopping`), и всегда
  // оранжевым — это не цифра, это остановка расхода.
  const guard = spend.guard ?? null
  // Оранжевым плашка становится по деньгам: дорогой шаг или промах кэша на
  // большом входе. Это не справка, а сигнал «смотри, здесь расход вырос».
  // Оранжевым плашка становится по деньгам: дорогой последний запрос. Кэш-хит
  // и размер контекста отсюда убраны — их считает и показывает харнесс.
  const nextStepRub = spend.lastRub ?? lastCost
  const contextWarn = nextStepRub >= EXPENSIVE_STEP_RUB

  return (
    <span className={`sr-cost${contextWarn || guard !== null ? ' sr-warn' : ''}`} ref={anchor} data-sravni="session-cost"
      onPointerEnter={() => { setHovered(true) }}
      onPointerLeave={() => { setHovered(false) }}>
      <button type="button" aria-expanded={open}
        title={guard === null
          ? `${t('costTitle')}: ≈ ${rub(spend.rub)} ₽`
            + (spend.last === undefined ? '' : ` · ${t('costLast')}: ≈ ${rub(lastCost)} ₽`)
          : guard.message}
        onClick={() => { setClicked(value => !value) }}>
        <SravniMark size={13} />
        ≈ {rub(spend.rub)} ₽
        {/* Стоп-кран виден сразу на плашке: значок и подпись, не только в поповере. */}
        {guard === null ? null : (
          <span className="sr-stop">
            {t(guard.kind === 'hold' ? 'costGuardHoldShort' : guard.kind === 'notice' ? 'costGuardNoticeShort' : 'costGuardStopShort')}
          </span>
        )}
      </button>
      {open ? (
        <div className="sr-sheet" role="dialog" aria-label={t('costTitle')}>
          <dl>
            {/* Стоп-кран первым: это причина, по которой всё остановилось.
                Причина показывается ВСЕГДА и целиком: без неё кнопка
                «Продолжить» превращается в «жми наугад». */}
            {guard === null ? null : (
              <>
                <dt className="sr-sheet-title" title={guard.message}>
                  {t(guard.kind === 'hold' ? 'costGuardHold' : guard.kind === 'notice' ? 'costGuardNotice' : 'costGuardStop')}
                </dt>
                {/* Названо только то, что случилось: провайдер подменён. Раньше
                    здесь были ещё «факт ← выбрано» и «дороже в N×», но выбор
                    человека и кратность удорожания — подробности, по которым
                    ничего не решается: подмену надо просто увидеть. Кто именно
                    и насколько дороже, видно в строке «провайдер» ниже. */}
                <Row label={t('costGuardWho')} tone="warn" wide
                  value={guard.reason === undefined ? guard.actual : guard.reason.actual}
                  title={guard.message} />
                {/* Кнопка одна и та же для stop и hold: остановка — пауза до
                    решения человека, а не приговор сессии. После продолжения он
                    сам решает — сменить провайдера в настройках или подождать.
                    На `notice` кнопки НЕТ: работа шла своим ходом, прерывать
                    нечего — «Продолжить» там означало бы продолжить то, что и
                    так не останавливалось. */}
                {guard.kind === 'notice' ? (
                  <dt className="sr-faint sr-guard-note">{t('costGuardNoticeAfter')}</dt>
                ) : (
                  <>
                    <dd className="sr-guard-act">
                      {busy ? (
                        <span className="sr-faint">{t('costGuardSending')}</span>
                      ) : (
                        <button type="button" className="sr-guard-go"
                          title={t('costGuardGoHint')}
                          onClick={() => { void resume() }}>
                          {t('costGuardGo')}
                        </button>
                      )}
                    </dd>
                    <dt className="sr-faint sr-guard-note">{t('costGuardAfter')}</dt>
                  </>
                )}
              </>
            )}
            {/* Узкий поповер: заголовки групп на всю ширину, короткие подписи. */}
            <dt className="sr-sheet-title">{t('costLastFactTitle')}</dt>
            {/* Агрегатор — часть имени тарифа, а не украшение. Плагин
                мультиагрегаторный, и 367 провайдеров из 395 общих стоят у Polza
                и RouterAI ПО-РАЗНОМУ (до 1,46×): один `digitalocean` — это
                23,63 ₽ у Polza и 29,58 ₽ у RouterAI. Без этой строки подпись
                провайдера неоднозначна.
                Имя показывается как есть, без «очеловечивания»: хвост тарифа
                (`/priority`, `/fp4/us`, `/us-east-1`) — это точная запись
                каталога, а любая попытка его переписать угадывает смысл
                (`mxfp4` → «Mxfp4», `us/fast` → «Us (Fast)») и врёт. */}
            {spend.lastAgg === undefined ? null : (
              <Row label={t('costTurnAgg')} value={spend.lastAgg}
                title={`${t('costTurnAgg')}: ${spend.lastAgg}`} />
            )}
            {/* Фактический апстрим последнего запроса: агрегатор называет его в
                ответе (RouterAI — «Relace», Polza — «Sail Research»), плагин
                приводит к имени тарифа каталога.
                При подмене провайдера строка скрыта: его уже показал стоп-кран
                сверху, а третье повторение одного имени распирало узкий поповер. */}
            {spend.lastProvider === undefined || guard !== null ? null : (
              <Row label={t('costTurnProvider')} value={spend.lastProvider}
                title={`${t('costTurnProvider')}: ${spend.lastProvider}`} />
            )}
            {/* Только рубли. Токены, кэш-хит, разбивка промпта и рассуждения —
                всё это харнесс уже показывает сам, причём с формулой в
                подсказке (`column.cache.title`: «cache read ÷ (input + cache
                read + cache write): the share of the prompt served from
                cache»). Второе такое же число в одной панели только заставляет
                сомневаться, какому верить, и распирает узкий поповер.
                Наше уникальное — цена: харнесс не знает тарифов и не считает
                рубли вообще (символа «₽» в его бандле нет). */}
            {/* Токены последнего запроса. Харнесс их СЧИТАЕТ внутри
                (`contextTokens`, `cacheReadTokens`), но на экран не выводит:
                в доке видны только `Cache hit 97%`, `387 tok/s` и заполнение
                окна — а статьи счёта, по которым тарифицирует агрегатор, не
                показаны нигде. Ключи `message.turnUsage.*` в его словарях
                переведены на 20 языков, но панели, где они всплывают, в коде
                нет: `turnUsage.title` — 0 вхождений после словарей.
                `вход` — некэшированный остаток, `выход` — ответ модели. */}
            <Row label={t('costRowInput')} value={count(lastIn)}
              title={`${t('costRowInput')}: ${count(lastIn)}`} />
            <Row label={t('costRowCacheRead')} value={count(lastCacheRead)}
              title={`${t('costRowCacheRead')}: ${count(lastCacheRead)}`} />
            <Row label={t('costRowOutput')} value={count(lastOut)}
              title={`${t('costRowOutput')}: ${count(lastOut)}`} />
            {/* Прочерк, а не 0: `reasoningTokens` необязателен, и ноль читался
                бы как «модель не думала». Внутри `output` они уже учтены. */}
            <Row label={t('costRowReasoning')} value={lastReasoning == null ? '—' : count(lastReasoning)}
              title={lastReasoning == null
                ? `${t('costRowReasoning')}: —`
                : `${t('costRowReasoning')}: ${count(lastReasoning)}`} />
            {/* Кэш-хит — по формуле харнесса, но по нашему запросу: он считает
                свою долю от ТЕКУЩЕГО окна, мы — от оплаченного промпта. */}
            <Row label={t('costRowCacheHit')} value={percent(lastHit)}
              title={`${t('costRowCacheHit')}: ${percent(lastHit)}`} />
            <Row label={t('costLastRow')} value={`≈ ${formatRubRequest(lastCost)} ₽`} tone="money"
              title={`${t('costLastRow')}: ≈ ${rubExact(lastCost)}`} />
            {/* Вторая группа: итоги за всю сессию. Водопад читается сверху
                вниз — сначала «кто и как» (агрегатор, провайдер), затем «этот
                запрос», затем «всё вместе». */}
            <dt className="sr-sheet-title">{t('costSessionTitle')}</dt>
            {/* Число вызовов — единственная величина сессии, которую не
                вывести из других строк: объём и стоимость накоплены, но
                сколько раз модель спросили, видно только здесь. Раньше это
                число жило в подсказке к стоимости сессии, где его никто не
                читал. */}
            <Row label={t('costSessionCallsRow')} value={count(spend.calls)}
              title={`${t('costSessionCallsRow')}: ${count(spend.calls)}`} />
            {/* Объём сессии — сумма всех статей за все вызовы. Харнесс его не
                показывает вовсе: `sessionUsage` в бандле 0 вхождений, все
                агрегаты у него по шагу, а в доке — проценты и `tok/s`. */}
            <Row label={t('costSessionVolume')}
              value={`${tokenVolume(sessionTokens)} ${t('costVolumeUnit')}`}
              title={`${t('costSessionVolume')}: ${count(sessionTokens)} ${t('costVolumeUnit')}`} />
            <Row label={t('costSessionRow')} value={`≈ ${formatRubSession(spend.rub)} ₽`} tone="money"
              title={`${t('costSessionRow')}: ≈ ${rubExact(spend.rub)} · ${t('costSessionCalls', { calls: count(spend.calls) })}`} />
            {/* Ручной сброс учётного периода: сессия живёт днями, к ней
                подключаются разные агенты, а автоматического обнуления нет. */}
            <dd className="sr-guard-act">
              {busy ? (
                <span className="sr-faint">{t('costResetSending')}</span>
              ) : (
                <button type="button" className="sr-reset-go"
                  title={t('costResetHint')}
                  onClick={() => { void reset() }}>
                  {t('costReset')}
                </button>
              )}
            </dd>
            <dt className="sr-sheet-title">{t('costSavingsTitle')}</dt>
            {/* Экономия наших модулей сжатия/очистки: custom-compact (наш
                компакт вместо штатного) и custom-pruner (наш прюнер).
                Прочерк — если модуль в профиле не активен. */}
            {(() => {
              const s = spend.savings ?? { compactTokens: 0, compactRub: 0, prunerTokens: 0, prunerRub: 0 }
              const active = spend.savingsActive ?? { compact: false, pruner: false }
              const savingsRow = (label: string, tokens: number, rubValue: number, on: boolean, hint: string) => (
                <Row label={label} tone={on && tokens > 0 ? 'good' : undefined}
                  value={on
                    ? `${tokenVolume(tokens)} ${t('costVolumeUnit')} · ≈ ${formatRub2(rubValue)} ₽`
                    : '—'}
                  title={`${label}: ${on ? `${count(tokens)} ${t('costVolumeUnit')} · ≈ ${rubExact(rubValue)}` : t('costSavingsInactive')} · ${hint}`} />
              )
              return (
                <>
                  {savingsRow(t('costSavingsCompact'), s.compactTokens, s.compactRub, active.compact, t('costSavingsCompactHint'))}
                  {savingsRow(t('costSavingsPruner'), s.prunerTokens, s.prunerRub, active.pruner, t('costSavingsPrunerHint'))}
                  <Row label={t('costSavingsTotal')} value={`${tokenVolume(s.compactTokens + s.prunerTokens)} ${t('costVolumeUnit')} · ≈ ${formatRub2(s.compactRub + s.prunerRub)} ₽`}
                    tone="good"
                    title={`${t('costSavingsTotal')}: ${count(s.compactTokens + s.prunerTokens)} ${t('costVolumeUnit')} · ≈ ${rubExact(s.compactRub + s.prunerRub)}`} />
                </>
              )
            })()}
          </dl>
          {(spend.priceAlerts ?? []).map(alert => (
            <span className="sr-caution" key={`${alert.provider}/${alert.model}`}
              title={`${alert.model} · ${alert.provider}`}>
              {t('costPriceJump', {
                provider: alert.provider,
                jump: Math.round(alert.jumpPercent ?? 0),
                from: rub(alert.catalogIn ?? 0),
                to: rub(alert.liveIn ?? 0),
              })}
            </span>
          ))}
          {/* Напоминания «пора жать компакт» здесь НЕТ и не будет: размер
              контекста и его заполнение показывает сам харнесс — процентами
              в доке (`10%`) и разбивкой во всплывашке (`~103K / 1M`,
              `Messages ~68,2K`). Второй такой же сигнал в узкой панели только
              спорил бы с ним. Плашка остаётся оранжевой по деньгам: дорогой
              запрос или подмена провайдера. */}
        </div>
      ) : null}
    </span>
  )
}
