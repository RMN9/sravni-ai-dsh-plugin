// Жёсткий клиентский контроль фактического апстрима («стоп-кран»).
//
// Агрегатор (Polza/RouterAI, диалект OpenRouter) может проигнорировать
// `provider: { order, allow_fallbacks: false }` и выполнить запрос через другого
// провайдера — часто дороже и без единого уведомления в UI. Тариф подмены виден
// в калькуляторе только постфактум, поэтому здесь:
//
//   1. `onPayload` запоминает пин запроса по `options` (что разрешено, кто
//      основной по цене, какой тариф у пина);
//   2. фактический провайдер берётся из ответа: `provider` в чанке SSE, либо
//      `id` генерации (`rai-…` из `replayState`/заголовка) → `GET {base}/generation?id=`
//      (RouterAI отдаёт `provider: "relace"`, Polza — `relace/priority`; у одного
//      бренда свой тариф, поэтому сравнение идёт по бренду — `providerKey`);
//   3. решение (после нормализации имени):
//      • выбрано ровно 1 провайдер: `actual ≠ P1` → блокировка сессии;
//      • выбрано 2+: вне списка → блокировка; из списка, но не P1 → «hold»
//        (ход остановлен, ждём подтверждения, что основной отвалился);
//      • «Авто»/«Авто (кэш)»: первый провайдер по цене закреплён на сессию; другой
//        апстрим — алерт, а если он дороже базы или цены у него нет — блокировка;
//      • пин по требованию шлюза (картинка, `allow_fallbacks: true`): только стоп
//        на резкое подорожание.
//
// Ограничение, зашитое в дизайн: полученный (и оплаченный) ответ контроль уже не
// отменяет. Защита от растраты — отказ в последующих вызовах петли.
import type { AggId, AggOffer, Prices } from './catalog.ts'
import { agentCost } from './catalog.ts'

/** Сравнимое имя апстрима: строчными, без пробелов и тарифного суффикса. */
export function providerKey(name: string): string {
  const raw = (typeof name === 'string' ? name : '').trim().toLowerCase().replace(/[\s_]+/gu, '-')
  // `relace/priority`, `relace priority`, `relace-priority` — один тариф одного
  // апстрима: шлюз отдаёт его одним написанием, каталог — другим.
  return raw.split(/[/-]/u)[0] ?? ''
}

/** Тариф провайдера в тех же ₽ за 1М (для сравнения «дороже/дешевле»). */
export type ProviderPrices = Pick<Prices, 'tok_in' | 'tok_out' | 'tok_cache'>

/** Цена, по которой решаем «дороже»: агентская (кэш весит больше всего). */
export function providerCost(prices: ProviderPrices): number {
  return agentCost({ ...prices, img: null, sec: null, min: null })
}

/** Цена апстрима по офферу модели: точное имя важнее бренда (`relace/priority`). */
export function providerPrice(offer: AggOffer | undefined, provider: string): ProviderPrices | undefined {
  if (offer === undefined) return undefined
  const wanted = provider.trim().toLowerCase()
  const exact = offer.providers.find(entry => entry.name.toLowerCase() === wanted)
  const chosen = exact ?? offer.providers
    .filter(entry => providerKey(entry.name) === providerKey(provider))
    .sort((a, b) => providerCost(a.prices) - providerCost(b.prices))[0]
  if (chosen === undefined) return undefined
  return { tok_in: chosen.prices.tok_in, tok_out: chosen.prices.tok_out, tok_cache: chosen.prices.tok_cache }
}

/**
 * Имя тарифа каталога для апстрима в том написании, каким его назвал шлюз.
 *
 * RouterAI отвечает `provider: "Relace"`, Polza — `"Sail Research"`, а в офферах
 * каталога те же апстримы записаны вариантами (`relace/priority`,
 * `sail-research/fp4/us`): точное имя важнее бренда, бренд — фолбек. Нужно для
 * плашки расхода: там показывается фактический провайдер последнего запроса.
 */
export function providerName(offer: AggOffer | undefined, provider: string): string | undefined {
  if (offer === undefined) return undefined
  const wanted = provider.trim().toLowerCase()
  const exact = offer.providers.find(entry => entry.name.toLowerCase() === wanted)
  if (exact !== undefined) return exact.name
  const brand = providerKey(provider)
  return offer.providers
    .filter(entry => providerKey(entry.name) === brand)
    .sort((a, b) => providerCost(a.prices) - providerCost(b.prices))[0]?.name
}

/** Все бренды оффера: `relace/priority` → `relace`. */
export function offerBrands(offer: AggOffer | undefined): string[] {
  return [...new Set((offer?.providers ?? []).map(entry => providerKey(entry.name)).filter(name => name !== ''))]
}

/** Как запрос ушёл в сеть и что мы ждём от ответа. */
export interface PinExpectation {
  agg: AggId
  model: string
  /** Запрос ушёл с `provider: { order, allow_fallbacks: false }`. */
  noFallback: boolean
  /** Значения `order` из тела запроса (как отправили). */
  order: readonly string[]
  /** Разрешённые бренды (человеческая запись). */
  expected: readonly string[]
  /**
   * Пин проставил клиент (`onPayload`), а не шлюз. Запрос без клиентского пина
   * (изображение, «авто-повтор без закрепления») контролем не накрывается.
   */
  clientPin: boolean
  /** Основной провайдер: запись в `order` (у «Авто» — первый по цене). */
  primary: string
  /** Запрос сделан в авто-режиме (`auto:agent` / `auto:chat`). */
  auto: boolean
  /** Тариф-база пина: с ним сравнивается «резко дороже». */
  priceBase: ProviderPrices | null
  /**
   * Фактическая цена по деталям генерации (₽ за 1М): если шлюз отдал списание
   * заметно дороже базы, стоп-кран не ждёт, пока имя апстрима назовут другим
   * написанием, — судит по деньгам.
   */
  priceLive?: ProviderPrices | null
  at: number
}

/** Что удалось узнать о фактическом провайдере после ответа. */
export interface ActualProvider {
  name: string
  /** Откуда факт: чанк SSE, заголовок ответа или детали генерации. */
  source: 'chunk' | 'header' | 'generation'
  generationId?: string
}

export type GuardVerdict =
  /** Всё в порядке. */
  | { kind: 'ok' }
  /** Факт отличается, но работа продолжается: только показать. */
  | { kind: 'notice'; actual: string; expected: string; message: string }
  /** Основной отвалился, отвечал разрешённый другой: ход остановлен до подтверждения. */
  | { kind: 'hold'; actual: string; expected: string; message: string }
  /** Фатально: сессия блокируется, текущий шаг падает. */
  | { kind: 'stop'; actual: string; expected: string; message: string }

/** Предел «резко дороже» для пина клиента: по тарифу-базе пина. */
export const HIGH_PRICE_RATIO = 2

/**
 * Хвост любых сообщений: что случилось и что делать.
 *
 * Раньше здесь стояло «остальные вызовы сессии заблокированы до новой сессии».
 * Это было верно для первой версии стоп-крана, где блокировка не снималась
 * никогда, но стало прямой ложью: блокировка ходовая, а сама остановка —
 * пауза до решения человека (`SessionBlock.paused`), не приговор сессии.
 */
const tail = (model: string): string =>
  `Модель ${model}. Шаг прерван — деньги за него уже списаны. `
  + 'Нажмите «Продолжить», чтобы запрос отработал, и решите: сменить провайдера в настройках, подождать или не тратить.'

/**
 * Текст остановки для человека: что случилось, чем грозит, что нажать.
 *
 * `notice` используется в двух случаях: подмена дешевле или равна, и подмена на
 * копеечном шаге. Разница важна — во втором случае апстрим может быть дороже,
 * но трата слишком мала, чтобы обрывать работу агента.
 */
export function message(verdict: 'notice' | 'hold' | 'stop', exp: PinExpectation, actual: string, ratio = 0): string {
  if (verdict === 'notice') {
    return ratio > 1
      ? `[ВНИМАНИЕ] Запрос обработал «${actual}» вместо «${exp.primary}» по более дорогому тарифу, но шаг копеечный: работу не останавливаем.`
      : `[ВНИМАНИЕ] Запрос обработал «${actual}» вместо «${exp.primary}» (дешевле или та же цена — работа продолжаем).`
  }
  if (verdict === 'hold') {
    return `[ОСТАНОВЛЕНО] Основной провайдер «${exp.primary}» не ответил — запрос обработал «${actual}» из разрешённого списка. ${tail(exp.model)}`
  }
  if (ratio > HIGH_PRICE_RATIO) {
    return `[ОСТАНОВЛЕНО] Запрос выполнен через «${actual}», а выбран был «${exp.primary}»: тариф дороже порога. ${tail(exp.model)}`
  }
  return exp.expected.length <= 1
    ? `[ОСТАНОВЛЕНО] Шлюз принудительно переключил провайдера на «${actual}» вместо выбранного «${exp.primary}» (запрет фоллбэка нарушен). ${tail(exp.model)}`
    : `[ОСТАНОВЛЕНО] Шлюз подключил неразрешённого провайдера «${actual}» (разрешены только: ${exp.expected.join(', ')}). ${tail(exp.model)}`
}

/** Порог «копеечного» шага по умолчанию, ₽: подмену дешевле этого не стопарим. */
export const CHEAP_STEP_RUB = 0.5

/**
 * Шаг дешевле порога — тормозить из-за него не стоит: считаем трату копеечной.
 *
 * Порог настраивается (`cheapStepRub`): `0` возвращает жёсткое поведение —
 * останавливать на любой подмене. `undefined` в значении шага (нет данных о
 * расходе) трактуется как «не копеечный»: без основания не рискуем.
 */
export function cheapStep(rub: number | undefined, limit = CHEAP_STEP_RUB): boolean {
  return rub !== undefined && rub >= 0 && rub < limit
}

/**
 * Стоимость одного шага по фактическому расходу, ₽.
 *
 * Нужна, чтобы решить «стопарить или пропустить»: подмена на копеечном запросе
 * не стоит того, чтобы обрывать работу агента. Сравниваем по тарифу-базе пина —
 * по тому, что запрос стоил бы без подмены: это честная оценка «копеечности».
 */
export function stepRub(prices: ProviderPrices | null, tokIn: number | undefined, tokOut: number | undefined, tokCache: number | undefined): number | undefined {
  if (prices === null) return undefined
  const input = (tokIn ?? 0) * (prices.tok_in ?? 0)
  const output = (tokOut ?? 0) * (prices.tok_out ?? 0)
  const cache = (tokCache ?? 0) * (prices.tok_cache ?? 0)
  const total = (input + output + cache) / 1_000_000
  return total > 0 ? total : undefined
}

/** Отношение цены фактического апстрима к тарифу-базе пина; `undefined` — нет данных. */
export function priceRatio(exp: PinExpectation, actual: string, offer: AggOffer | undefined): number | undefined {
  const now = providerPrice(offer, actual) ?? exp.priceLive ?? undefined
  const base = exp.priceBase
  if (now === undefined || base === null) return undefined
  // «Дороже» в агентском режиме — это в первую очередь вход и кэш, поэтому
  // сравниваем обе составляющие и берём худшую: смена на апстрим с дорогим
  // кэшем при дешёвом входе — тот самый «тихий» фоллбэк, который не видно в UI.
  const ratioOf = (a: number | null, b: number | null): number | undefined =>
    a === null || b === null || b <= 0 ? undefined : a / b
  const input = ratioOf(now.tok_in, base.tok_in)
  const cache = ratioOf(now.tok_cache, base.tok_cache)
  const ratios = [input, cache].filter((value): value is number => value !== undefined)
  if (ratios.length === 0) {
    const baseCost = providerCost(base)
    return baseCost > 0 ? providerCost(now) / baseCost : 1
  }
  return Math.max(...ratios)
}

/**
 * Решение по факту ответа.
 *
 * Правила (после нормализации имени, `providerKey`):
 *  1. выбран один провайдер — работает только он, любая подмена = стоп сессии;
 *  2. выбрано несколько — фолбэк только внутри списка: на «третьего» = стоп,
 *     на разрешённого другого = стоп до подтверждения (основной отвалился);
 *  3. «Авто»/«Авто (кэш)» — клиент закрепляет первый по цене провайдера: смена
 *     на дорогого = стоп, на сопоставимого/дешевле = уведомление;
 *  4. пин по требованию шлюза (картинка, `allow_fallbacks: true`): только стоп на
 *     резкое подорожание.
 *
 * @param exp - как ушёл запрос; `undefined` — запрос без ограничений (шлюз сам).
 * @param actual - провайдер, пришедший в ответе.
 * @param offer - оффер модели каталога: цены известных провайдеров.
 */
export function evaluateProvider(
  exp: PinExpectation | undefined,
  actual: ActualProvider | undefined,
  offer: AggOffer | undefined,
  /** Стоимость шага по тарифу-базе, ₽: копеечные подмены не стопарим. */
  rub?: number | undefined,
  /** Порог копеечности, ₽ (`cheapStepRub` из настроек). */
  cheapLimit?: number,
): GuardVerdict {
  if (actual === undefined || exp === undefined) return { kind: 'ok' }
  const brand = providerKey(actual.name)
  if (brand === '' || exp.primary === '') return { kind: 'ok' }
  if (brand === providerKey(exp.primary)) return { kind: 'ok' }
  // Запрос без клиентского пина (изображение, «без закрепления»): шлюзу доверяем.
  if (!exp.clientPin) return { kind: 'ok' }

  if (exp.auto) {
    // Авто: основной — первый по цене. Дорогой апстрим останавливает всё; без
    // цены (нет в каталоге) тоже стоп: проверить нечем, значит не рискуем.
    const ratio = priceRatio(exp, actual.name, offer)
    if (ratio === undefined || ratio > 1) {
      // Копеечный шаг не тормозим: подмена на 0,02 ₽ не стоит сорванной работы.
      if (cheapStep(rub, cheapLimit)) {
        return { kind: 'notice', actual: actual.name, expected: exp.primary, message: message('notice', exp, actual.name, ratio ?? 0) }
      }
      return { kind: 'stop', actual: actual.name, expected: exp.primary, message: message('stop', exp, actual.name, ratio ?? 0) }
    }
    return { kind: 'notice', actual: actual.name, expected: exp.primary, message: message('notice', exp, actual.name, ratio) }
  }

  const allowed = exp.expected.map(providerKey).filter(name => name !== '')
  const inList = allowed.includes(brand)
  if (exp.noFallback) {
    // Пользователь назвал провайдера(ей) явно и фолбэк запрещён.
    //
    // Единственное исключение — копеечный шаг: если по тарифу-базе он стоит
    // меньше половины рубля, подмена не оправдывает обрыв работы агента. Такой
    // шаг пропускаем с пометкой в плашке, а на длинных цепочках рассуждений
    // решение остаётся за пользователем (он видит пометку и решает сам).
    const soft = cheapStep(rub, cheapLimit)
    const softNotice = (): GuardVerdict => ({
      kind: 'notice',
      actual: actual.name,
      expected: exp.primary,
      message: message('notice', exp, actual.name, priceRatio(exp, actual.name, offer) ?? 0),
    })
    if (!inList) {
      return soft
        ? softNotice()
        : { kind: 'stop', actual: actual.name, expected: exp.primary, message: message('stop', exp, actual.name) }
    }
    if (exp.expected.length <= 1) {
      // Один провайдер: любое отличие — подмена, даже если это его тарифный брат.
      return soft
        ? softNotice()
        : { kind: 'stop', actual: actual.name, expected: exp.primary, message: message('stop', exp, actual.name) }
    }
    return soft
      ? softNotice()
      : { kind: 'hold', actual: actual.name, expected: exp.primary, message: message('hold', exp, actual.name) }
  }

  // Пин выставил шлюз (картинка): караем только резкое подорожание.
  const ratio = priceRatio(exp, actual.name, offer)
  if (ratio !== undefined && ratio > HIGH_PRICE_RATIO) {
    return { kind: 'stop', actual: actual.name, expected: exp.primary, message: message('stop', exp, actual.name, ratio) }
  }
  return inList
    ? { kind: 'hold', actual: actual.name, expected: exp.primary, message: message('hold', exp, actual.name) }
    : { kind: 'notice', actual: actual.name, expected: exp.primary, message: message('notice', exp, actual.name) }
}

/**
 * Пин следующего вызова хода после подтверждённого ответа.
 *
 * Шлюз возвращает своё имя апстрима (`relace`, если мы писали `relace/priority`),
 * поэтому следующий вызов пинится на **фактическое** имя: иначе сравнение шло бы
 * между разными написаниями одного провайдера, а тариф — по его офферу.
 */
export function followUpPin(exp: PinExpectation, actual: string, offer: AggOffer | undefined): PinExpectation {
  return {
    ...exp,
    expected: [actual],
    order: [actual],
    primary: actual,
    at: Date.now(),
    priceBase: providerPrice(offer, actual) ?? exp.priceBase,
  }
}

/**
 * Подпись тарифа для лога и плашки: имя каталога как есть.
 *
 * Раньше здесь стоял `humanizeProvider` («Relace (Priority)»), но это давало
 * ВТОРОЙ формат того же имени: в поповере — «Relace/priority», в логе и
 * стоп-кране — «Relace (Priority)». Одно и то же называлось по-разному, и
 * сравнить строки глазами было нельзя. Теперь формат один — каталожный.
 * Расшифровка тира живёт в глоссарии на сайте, а не в интерфейсе.
 */
export function providerLabel(name: string): string {
  return name
}

/** Запись о блокировке сессии: текст для UI, время и участники. */
export interface SessionBlock {
  sessionId: string
  at: number
  agg: AggId
  model: string
  actual: string
  expected: string
  message: string
  /**
   * Род записи. `notice` — работа НЕ прервана: показываем факт подмены, но
   * ничего не блокируем и «Продолжить» не предлагаем (продолжать нечего).
   */
  kind: 'stop' | 'hold' | 'notice'
  /**
   * Ход, в котором выставлена блокировка.
   *
   * Блокировка сторожит **ход**, а не сессию: подмена провайдера отменяет
   * конкретную цепочку вызовов, но не право пользователя начать следующий ход
   * (он уже знает из плашки, что шлюз подменил апстрим). `undefined` — ход не
   * определён (запрос шёл вне хода): тогда блокировка снимается только явно.
   */
  turn?: number
  /**
   * Остановка ждёт решения человека: «Продолжить» снимает её и пропускает
   * следующий вызов на фактическом провайдере.
   *
   * Проверка идёт по **поколению** блока: подтверждение поднимает счётчик, и
   * повторная подмена в том же ходе ставит новый блок, который снова требует
   * решения. Без этого одно нажатие кнопки открывало бы ход целиком.
   */
  confirmations?: number
  /**
   * Причина остановки для человека: что произошло, чем это грозит, что делать.
   * Тот же текст уходит в `LlmError.message`, в лог и в поповер калькулятора.
   */
  reason?: GuardReason
}

/**
 * Разбор причины остановки на части — для показа в поповере калькулятора.
 *
 * Поповер узкий, поэтому длинную строку `message` в нём показывать нельзя:
 * нужны отдельные поля, которые UI разложит по строкам сетки.
 */
export interface GuardReason {
  /** Что случилось: «Запрос выполнил «BytePlus»». */
  actual: string
  /** Что было выбрано: «relace/priority». */
  expected: string
  /** Во сколько раз дороже, если известно. */
  ratio: number | null
  /** Короткая суть: «Подмена провайдера», «Резкое подорожание». */
  kind: string
}

/**
 * Сколько живёт блокировка, если ход так и не закрылся.
 *
 * Страховка от единственной точки снятия: `turn/end` пишет harness всегда, но
 * если запись ошибки не состоится, блокировка иначе осталась бы навсегда и
 * сессия стала бы нерабочей. По истечении срока вызовы снова разрешены — риск
 * ограничен одним ходом, а не всей сессией.
 */
export const BLOCK_TTL_MS = 5 * 60_000

/** Блокировка ещё сторожит этот ход? */
export function blockApplies(
  block: SessionBlock | undefined,
  turn: number | undefined,
  now = Date.now(),
): block is SessionBlock {
  if (block === undefined) return false
  // `notice` — только пометка в плашке. Работа не прерывалась, блокировать нечего:
  // иначе копеечная подмена остановила бы следующий же вызов.
  if (block.kind === 'notice') return false
  // Ход известен у обоих — сверяем ходы: запись прошлого хода не сторожит новый.
  if (turn !== undefined && block.turn !== undefined) return block.turn === turn
  return now - block.at < BLOCK_TTL_MS
}

/**
 * Блокировка снята человеком: её поколение подтверждено и нового блока в этом
 * ходе не появилось.
 *
 * Сравнивается не «есть ли блок», а сколько раз его подтверждали: так нажатие
 * «Продолжить» открывает ровно один следующий вызов, а не весь ход. Если шлюз
 * снова подменит провайдера, `setBlock` зафиксирует новое поколение и остановка
 * сработает заново — иначе одно нажатие тихо разрешило бы тратить дальше.
 */
export function blockConfirmed(block: SessionBlock | undefined, turn: number | undefined, now = Date.now()): boolean {
  if (!blockApplies(block, turn, now)) return false
  return (block.confirmations ?? 0) > 0
}

/** Короткая причина для поповера: что произошло и насколько дороже. */
export function guardReason(exp: PinExpectation, actual: string, kind: SessionBlock['kind'], ratio: number | undefined): GuardReason {
  return {
    actual,
    expected: exp.primary,
    ratio: ratio === undefined || ratio <= 1 ? null : ratio,
    kind: kind === 'hold' ? 'Основной провайдер не ответил'
      : kind === 'notice' ? 'Подмена на копеечном шаге'
      : 'Подмена провайдера',
  }
}

/**
 * Код ошибки стоп-крана: `INVALID_CONFIG` — не retryable, поэтому
 * `dsh-agent-recovery` не отправит заблокированный шаг заново.
 *
 * Это **пауза**, а не отказ: пользователь снимает её кнопкой «Продолжить» в
 * поповере калькулятора (`POST /api/sravni/guard/continue`), и следующий вызов
 * уходит на фактическом провайдере. Код намеренно не retryable — иначе цикл
 * агента сам повторил бы оплаченный шаг и потратил деньги дважды.
 */
export const GUARD_ERROR_CODE = 'INVALID_CONFIG'

/** Действия кнопок остановки: что делать с паузой. */
export type GuardAction = 'continue' | 'retry' | 'dismiss'

/** Разбор `action` из тела запроса подтверждения. */
export function guardAction(raw: unknown): GuardAction | null {
  return raw === 'continue' || raw === 'retry' || raw === 'dismiss' ? raw : null
}

/**
 * Токеновые и служебные символы, которые ломают провайдера или валидатор
 * сессии при попадании в историю:
 *
 * - `U+FF5C` и `U+2581` — реальный случай (`session-857f1d69`): `web_fetch`
 *   на HuggingFace притащил `tokenizer_config` и `chat_template_jinja` модели
 *   с разделителями спецтокенов; шлюз RouterAI отвечал `400 Invalid request`
 *   на любую историю с ними, и сессия становилась нерабочей;
 * - служебные маркеры `<|...|>` (begin/end-of-sequence, FIM, im_start и т.п.) —
 *   их отдаёт `tokenizer_config.json` и они же невалидны для шлюза;
 * - NUL `\u0000` — обрыв данных терминала/файлов;
 * - полноширинная ASCII (`U+FF01..U+FF5E`) и прочие спецсимволы токенизаторов
 *   (SentencePiece `\u2581`, zero-width/машинные пробелы);
 * - непарные UTF-16 суррогаты — JSON-escape `\uD800` валидатор сообщений может
 *   отвергнуть.
 */
const TOKEN_MARKER = /<\|[^<>|]{0,64}\|>/gu
const NUL = /\u0000/gu
const FULLWIDTH = /[\uFF01-\uFF5E]/gu
const OFFENSIVE = /[\u2581\u200B-\u200F\u2028\u2029\u202A-\u202E\u2060-\u2064\uFEFF]/gu
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/gu

const escapeCodePoint = (codePoint: number): string =>
  `\\u${codePoint.toString(16).toUpperCase().padStart(4, '0')}`

/**
 * Заменить одну «ядовитую» подстроку её escape-записью.
 * Маркер `<|...|>` кодируется посимвольно только в `<>|`, чтобы содержимое
 * осталось читаемым, но шлюз не увидел служебный токен.
 */
const poisonEscape = (match: string): string => {
  if (match.length > 1 && match.startsWith('<|') && match.endsWith('|>')) {
    return match.replace(/[<|>]/gu, ch => escapeCodePoint(ch.charCodeAt(0)))
  }
  return escapeCodePoint(match.charCodeAt(0))
}

/** Переписать строки дерева функцией-обработчиком. */
const mapStrings = (node: unknown, fn: (text: string) => string): unknown => {
  if (typeof node === 'string') return fn(node)
  if (Array.isArray(node)) return node.map(item => mapStrings(item, fn))
  if (node !== null && typeof node === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) out[key] = mapStrings(value, fn)
    return out
  }
  return node
}

/** Есть ли в строке повод для замены. */
const isPoisoned = (text: string): boolean => {
  TOKEN_MARKER.lastIndex = 0
  NUL.lastIndex = 0
  FULLWIDTH.lastIndex = 0
  OFFENSIVE.lastIndex = 0
  LONE_SURROGATE.lastIndex = 0
  return TOKEN_MARKER.test(text) || NUL.test(text) || FULLWIDTH.test(text)
    || OFFENSIVE.test(text) || LONE_SURROGATE.test(text)
}

/** Обезвредить одну строку, посчитав замены. */
const sanitizeString = (text: string, onReplace: () => void): string =>
  text
    .replace(TOKEN_MARKER, (match) => { onReplace(); return poisonEscape(match) })
    .replace(NUL, (match) => { onReplace(); return poisonEscape(match) })
    .replace(FULLWIDTH, (match) => { onReplace(); return poisonEscape(match) })
    .replace(OFFENSIVE, (match) => { onReplace(); return poisonEscape(match) })
    .replace(LONE_SURROGATE, (match) => { onReplace(); return poisonEscape(match) })

/**
 * Обезвредить текст перед отправкой: такие символы заменяются на их
 * escape-запись.
 *
 * Тело запроса здесь не переписывается по смыслу — меняются только сами
 * непечатаемые разделители, поэтому модель видит тот же контент и не теряет
 * смысла. Замена идёт по всей глубине сообщений, включая вложения: отрава
 * приходит именно из `tool/result`, но полагаться на это не стоит.
 */
export function sanitizePoison<T>(value: T): { value: T; replaced: number } {
  let replaced = 0
  const onReplace = (): void => { replaced += 1 }
  const result = mapStrings(value, text => (isPoisoned(text) ? sanitizeString(text, onReplace) : text)) as T
  return { value: replaced === 0 ? value : result, replaced }
}

/** Есть ли в тексте символы, на которые шлюз отвечает 400. */
export function hasPoison(text: string): boolean {
  return isPoisoned(text)
}

/**
 * Обезвредить один текстовый блок: то же, что {@link sanitizePoison}, но для
 * строки и без обхода дерева — для вывода инструментов и содержимого файлов.
 */
export function sanitizePoisonText(text: string): { text: string; replaced: number } {
  if (!isPoisoned(text)) return { text, replaced: 0 }
  let replaced = 0
  return { text: sanitizeString(text, () => { replaced += 1 }), replaced }
}

/** Разбивка «ядовитых» символов по категориям — для диагностики и тестов. */
export function poisonCategories(text: string): { markers: number; nul: number; fullwidth: number; offensive: number; surrogates: number } {
  const count = (re: RegExp): number => {
    re.lastIndex = 0
    return (text.match(re) ?? []).length
  }
  return {
    markers: count(TOKEN_MARKER),
    nul: count(NUL),
    fullwidth: count(FULLWIDTH),
    offensive: count(OFFENSIVE),
    surrogates: count(LONE_SURROGATE),
  }
}
