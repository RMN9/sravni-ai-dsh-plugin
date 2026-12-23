// Проверка правил стоп-крана без сети и без harness: вход — тарифы каталога,
// выход — «ок» / уведомление / подтверждение / блокировка.
//
//   node scripts/check-provider-guard.mjs
//
// `lib/index.js` — вход плагина и грузится только под harness, поэтому проверка
// собирает правила (`src/guard.ts`) отдельно, во временную папку.
import { execFileSync } from 'node:child_process'
import { readFileSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
// @ts-check
const here = new URL('.', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/u, '$1').replace(/\//gu, '\\').replace(/\\$/u, '')
const root = join(here, '..')
const tmp = join(root, '.guard-test')
const tsdown = join(root, 'node_modules', 'tsdown', 'dist', 'run.mjs')

rmSync(tmp, { recursive: true, force: true })
try {
  execFileSync(process.execPath, [tsdown, 'src/guard.ts', '--format', 'esm', '--out-dir', tmp, '--no-dts', '--config', 'false'], {
    cwd: root,
    stdio: ['ignore', 'ignore', 'ignore'],
  })
} catch {
  // если CLI-конфиг не принимается — пробуем с конфигом проекта (второй прогон
  // клиентского бандла падает, но guard.js к этому моменту готов)
  try {
    execFileSync(process.execPath, [tsdown, 'src/guard.ts', '--format', 'esm', '--out-dir', tmp, '--no-dts'], {
      cwd: root,
      stdio: ['ignore', 'ignore', 'ignore'],
    })
  } catch { /* файл проверяем ниже */ }
}
const bundle = join(tmp, 'guard.js')
let mod
try {
  mod = await import(`file://${bundle.replace(/\\/gu, '/')}`)
} catch (error) {
  console.error('не удалось собрать правила стоп-крана для проверки:', error.message)
  process.exit(2)
}
const { blockApplies, blockConfirmed, CHEAP_STEP_RUB, cheapStep, evaluateProvider, guardAction, guardReason, message: message_, providerKey, providerPrice, stepRub } = mod

/** Тариф в том виде, в каком его отдаёт каталог sravni-ai.ru (₽ за 1М). */
const plan = (tok_in, tok_out, tok_cache) => ({ tok_in, tok_out, tok_cache })

/** Оффер модели в миниатюре; значения — фактические из каталога (13.12.2026). */
const OFFER = {
  agg: 'routerai',
  agg_name: 'RouterAI',
  model_alias: 'deepseek/deepseek-v4.1-flash-1017',
  api_route: '/chat/completions',
  ref_url: '',
  
  prices: plan(12.0548, 15.0685, 0.9041),
  providers: [
    { name: 'byteplus', quant: '', prices: plan(17.7592, 71.037, 0.3552) },
    { name: 'relace', quant: '', prices: plan(12.0548, 15.0685, 0.9041) },
    { name: 'relace/priority', quant: '', prices: plan(3.0137, 3.7671, 0.226) },
    { name: 'deepinfra', quant: '', prices: plan(11.6027, 34.8081, 0.3481) },
    { name: 'wafer', quant: '', prices: plan(5.4246, 75.3423, 1.5068) },
  ],
}

/** Ожидание запроса: выбран `primary`, запрет фолбэка, пин поставил клиент. */
const pin = (primary, extra = {}) => ({
  agg: 'routerai',
  model: OFFER.model_alias,
  noFallback: true,
  order: [primary],
  expected: [primary],
  clientPin: true,
  primary,
  auto: false,
  priceBase: providerPrice(OFFER, primary),
  at: 0,
  ...extra,
})

const actual = (name) => ({ name, source: 'generation' })

const cases = [
  // 1 провайдер: работает только он.
  ['1 провайдер: тот же апстрим', pin('relace/priority'), actual('relace'), 'ok'],
  ['1 провайдер: подмена BytePlus', pin('relace/priority'), actual('byteplus'), 'stop'],
  ['1 провайдер: нет факта (нет id)', pin('relace/priority'), undefined, 'ok'],
  ['1 провайдер: запрос без пина', pin('relace/priority', { clientPin: false }), actual('byteplus'), 'ok'],
  // 2+ провайдеров: фолбэк только внутри списка, остальное — стоп.
  ['2+: второй из списка', pin('relace/priority', { order: ['relace/priority', 'deepinfra'], expected: ['relace/priority', 'deepinfra'] }), actual('deepinfra'), 'hold'],
  ['2+: третий (BytePlus)', pin('relace/priority', { order: ['relace/priority', 'deepinfra'], expected: ['relace/priority', 'deepinfra'] }), actual('byteplus'), 'stop'],
  // Авто: основной — первый по цене; смена на дорогого = стоп до подтверждения.
  ['Авто: дороже в 6× (BytePlus)', pin('relace/priority', { auto: true }), actual('byteplus'), 'stop'],
  ['Авто: дороже в 7× (Wafer)', pin('relace/priority', { auto: true }), actual('wafer'), 'stop'],
  ['Авто: неизвестный апстрим', pin('relace/priority', { auto: true }), actual('unknownvendor'), 'stop'],
  ['Авто: свой бренд (тарифный брат)', pin('relace/priority', { auto: true }), actual('relace'), 'ok'],
]

let failed = 0
for (const [name, expectation, fact, want] of cases) {
  const got = evaluateProvider(expectation, fact, OFFER)
  const ok = got.kind === want
  if (!ok) failed += 1
  console.log(`${ok ? '✓' : '✗'} ${name.padEnd(34)} ожид: ${want.padEnd(5)} факт: ${got.kind}`)
  if (!ok) console.log(`   ${got.message}`)
}

// Нормализация имён: шлюз пишет `relace`, каталог — `relace/priority`; это один
// провайдер, и подменой такие написания считаться не должны.
const spellings = ['relace', 'Relace', 'RELACE', 'Relace Priority', 'relace/priority']
const keys = new Set(spellings.map(name => providerKey(name)))
if (keys.size !== 1) {
  failed += 1
  console.error(`✗ нормализация имён: ${[...keys].join(', ')}`)
} else {
  console.log(`✓ нормализация имён: ${spellings.join(' == ')}`)
}

// Жизненный цикл блокировки. Стоп-кран закрывает ход ошибкой, а harness вызывает
// `agent/turn-stopping` только на нормально завершённом ходу — значит снятие
// обязано опираться на ход и срок, иначе одна подмена убивает сессию навсегда
// (реальный случай: session-ef6a9da0, ходы 2 и 3 падали на блокировке хода 1).
{
  const now = 1_000_000
  const block = { sessionId: 's', at: now - 1_000, agg: 'routerai', model: 'm', actual: 'byteplus', expected: 'relace', message: 'стоп', kind: 'stop', turn: 1 }
  const cases = [
    ['блокировка сторожит свой ход', blockApplies(block, 1, now), true],
    ['новый ход разблокирован', blockApplies(block, 2, now), false],
    ['старый ход разблокирован', blockApplies(block, 0, now), false],
  ]
  for (const [name, got, want] of cases) {
    const ok = got === want
    if (!ok) failed += 1
    console.log(`${ok ? '✓' : '✗'} ${name.padEnd(34)} ожид: ${String(want).padEnd(5)} факт: ${got}`)
  }
  // Без номера хода (запрос вне хода) спасает только срок: иначе запись осталась
  // бы навсегда и сессия стала бы нерабочей.
  const ttl = [
    ['вне хода: срок не вышел', blockApplies({ ...block, turn: undefined }, undefined, now), true],
    ['вне хода: срок истёк', blockApplies({ ...block, turn: undefined }, undefined, now + 6 * 60_000), false],
    ['нет записи — нет блокировки', blockApplies(undefined, 1, now), false],
  ]
  for (const [name, got, want] of ttl) {
    const ok = got === want
    if (!ok) failed += 1
    console.log(`${ok ? '✓' : '✗'} ${name.padEnd(34)} ожид: ${String(want).padEnd(5)} факт: ${got}`)
  }
}

// Снятие остановки кнопкой «Продолжить». Остановка — пауза до решения человека,
// а не приговор сессии: подтверждение открывает ровно один следующий вызов.
// Если шлюз подменит провайдера снова, блок ставится с нулевым поколением и
// работа опять останавливается — иначе одно нажатие тихо разрешило бы тратить.
{
  const now = 2_000_000
  const base = { sessionId: 's', at: now - 1_000, agg: 'routerai', model: 'm', actual: 'byteplus', expected: 'relace', message: 'стоп', kind: 'stop', turn: 5 }
  const cases = [
    ['без подтверждения — не снята', blockConfirmed(base, 5, now), false],
    ['подтверждена — снята', blockConfirmed({ ...base, confirmations: 1 }, 5, now), true],
    ['подтверждена, но чужой ход', blockConfirmed({ ...base, confirmations: 1 }, 6, now), false],
    ['подтверждена, но просрочена', blockConfirmed({ ...base, confirmations: 1, turn: undefined }, undefined, now + 6 * 60_000), false],
    ['нет записи — нечего снимать', blockConfirmed(undefined, 5, now), false],
  ]
  for (const [name, got, want] of cases) {
    const ok = got === want
    if (!ok) failed += 1
    console.log(`${ok ? '✓' : '✗'} ${name.padEnd(34)} ожид: ${String(want).padEnd(5)} факт: ${got}`)
  }
}

// Разбор действия из тела запроса подтверждения.
{
  const cases = [
    ['действие continue', guardAction('continue'), 'continue'],
    ['действие retry', guardAction('retry'), 'retry'],
    ['действие dismiss', guardAction('dismiss'), 'dismiss'],
    ['мусор вместо действия', guardAction('delete-everything'), null],
    ['не строка', guardAction(42), null],
    ['undefined', guardAction(undefined), null],
  ]
  for (const [name, got, want] of cases) {
    const ok = got === want
    if (!ok) failed += 1
    console.log(`${ok ? '✓' : '✗'} ${name.padEnd(34)} ожид: ${String(want).padEnd(8)} факт: ${String(got)}`)
  }
}

// Причина остановки для поповера: показывается ВСЕГДА, вместе с кнопкой.
{
  const exp = { primary: 'relace/priority', expected: ['relace/priority'], model: 'm' }
  const r = guardReason(exp, 'byteplus', 'stop', 6.4)
  const checks = [
    ['причина: фактический апстрим', r.actual, 'byteplus'],
    ['причина: ожидаемый апстрим', r.expected, 'relace/priority'],
    ['причина: кратность округлена', Math.round(r.ratio), 6],
    ['причина: род остановки', r.kind, 'Подмена провайдера'],
    ['причина: hold назван иначе', guardReason(exp, 'x', 'hold', undefined).kind, 'Основной провайдер не ответил'],
    ['причина: дешевле — кратности нет', guardReason(exp, 'x', 'stop', 0.8).ratio, null],
  ]
  for (const [name, got, want] of checks) {
    const ok = got === want
    if (!ok) failed += 1
    console.log(`${ok ? '✓' : '✗'} ${name.padEnd(34)} ожид: ${String(want).padEnd(8)} факт: ${String(got)}`)
  }
}

// Тексты остановки больше не обещают «блокировку до новой сессии»: сессия после
// остановки продолжает работать, и в сообщении должно быть сказано, что делать.
{
  const exp = { agg: 'routerai', model: 'deepseek/deepseek-v4.1-flash', noFallback: true, order: ['relace/priority'], expected: ['relace'], primary: 'relace/priority', clientPin: true, auto: false, priceBase: null }
  const texts = [
    ['подмена одного провайдера', message_('stop', exp, 'byteplus', 0)],
    ['резкое подорожание', message_('stop', exp, 'byteplus', 6)],
    ['hold: основной не ответил', message_('hold', exp, 'byteplus', 0)],
  ]
  for (const [name, text] of texts) {
    const ok = !/до новой сессии/iu.test(text) && /Продолжить/u.test(text)
    if (!ok) failed += 1
    console.log(`${ok ? '✓' : '✗'} ${name.padEnd(34)} нет «до новой сессии» и есть «Продолжить»`)
  }
}

// Копеечная подмена не обрывает работу агента. Стоп-кран в русском стиле —
// «жёстко и без вариантов» — мешал: подмена на 0,02 ₽ стоила сорванного хода,
// а пользователь не всегда догадывался написать «продолжай». Поэтому шаг дешевле
// CHEAP_STEP_RUB проходит с пометкой, а на длинных цепочках решение остаётся за
// человеком: он видит пометку и сам решает, продолжать или нет.
{
  const rub = (p) => stepRub(p, 500, 100, 0)
  const base = { tok_in: 3.03, tok_out: 4.05, tok_cache: 0.4 }
  const pricey = { tok_in: 17.89, tok_out: 71.53, tok_cache: 0.36 }
  const cases = [
    ['шаг 0,02 ₽ — копеечный', cheapStep(rub(base)), true],
    ['шаг 0,16 ₽ — копеечный', cheapStep(rub(pricey)), true],
    ['шаг 5 ₽ — не копеечный', cheapStep(5), false],
    ['шаг точно на пороге — не копеечный', cheapStep(CHEAP_STEP_RUB), false],
    ['без данных — не копеечный', cheapStep(undefined), false],
    ['ноль — копеечный', cheapStep(0), true],
    // Настройка `cheapStepRub: 0` возвращает жёсткий стоп-кран: пользователь может
    // потребовать останавливать на любой подмене, даже копеечной.
    ['порог 0 — жёстко', cheapStep(0, 0), false],
    ['порог 0 — и 5 ₽ тоже', cheapStep(5, 0), false],
    ['свой порог 2 ₽ — 1,5 копеечный', cheapStep(1.5, 2), true],
    ['свой порог 2 ₽ — 3 не копеечный', cheapStep(3, 2), false],
  ]
  for (const [name, got, want] of cases) {
    const ok = got === want
    if (!ok) failed += 1
    console.log(`${ok ? '✓' : '✗'} ${name.padEnd(34)} ожид: ${String(want).padEnd(5)} факт: ${got}`)
  }
  // Стоимость шага считается по тарифу-базе: сравниваем с тем, что запрос стоил
  // бы БЕЗ подмены, иначе «копеечность» мерилась бы по дорогому апстриму.
  const cheap = rub(base)
  const dear = rub(pricey)
  const ok = cheap > 0 && dear > cheap
  if (!ok) failed += 1
  console.log(`${ok ? '✓' : '✗'} ${'шаг по базе дешевле дорогого'.padEnd(34)} ${cheap.toFixed(4)} < ${dear.toFixed(4)}`)
}

// Вердикт с порогом: копеечная подмена — пометка, обычная — стоп.
{
  const exp = { agg: 'routerai', model: 'm', noFallback: true, order: ['relace/priority'], expected: ['relace'], primary: 'relace/priority', clientPin: true, auto: false, priceBase: { tok_in: 3.03, tok_out: 4.05, tok_cache: 0.4 } }
  const cheapRub = stepRub(exp.priceBase, 500, 100, 0)
  const cases = [
    ['1 провайдер, подмена, дёшево', evaluateProvider(exp, { name: 'BytePlus', source: 'generation' }, OFFER, cheapRub).kind, 'notice'],    ['1 провайдер, подмена, дорого', evaluateProvider(exp, { name: 'BytePlus', source: 'generation' }, OFFER, 5).kind, 'stop'],
    ['1 провайдер, подмена, без цены', evaluateProvider(exp, { name: 'BytePlus', source: 'generation' }, OFFER, undefined).kind, 'stop'],
  ]
  for (const [name, got, want] of cases) {
    const ok = got === want
    if (!ok) failed += 1
    console.log(`${ok ? '✓' : '✗'} ${name.padEnd(34)} ожид: ${String(want).padEnd(7)} факт: ${got}`)
  }
}

// Пометка о копеечной подмене НЕ блокирует: `notice` — только показ в плашке.
// Иначе копеечная подмена остановила бы следующий же вызов, то есть мы вернулись
// бы к жёсткому стоп-крану, от которого уходим.
{
  const noticeBlock = {
    sessionId: 's', at: Date.now(), agg: 'routerai', model: 'm',
    actual: 'BytePlus', expected: 'relace/priority', message: 'x',
    kind: 'notice', turn: 7, confirmations: 0,
  }
  const stopBlock = { ...noticeBlock, kind: 'stop' }
  const cases = [
    ['notice не блокирует', blockApplies(noticeBlock, 7), false],
    ['notice не снять кнопкой', blockConfirmed(noticeBlock, 7), false],
    ['stop блокирует свой ход', blockApplies(stopBlock, 7), true],
    ['stop снят после подтверждения', blockConfirmed({ ...stopBlock, confirmations: 1 }, 7), true],
  ]
  for (const [name, got, want] of cases) {
    const ok = got === want
    if (!ok) failed += 1
    console.log(`${ok ? '✓' : '✗'} ${name.padEnd(34)} ожид: ${String(want).padEnd(5)} факт: ${got}`)
  }
  // Пометка называет факт подмены и её последствие для работы. Кратность
  // удорожания из текста убрана: она решает, стопарить или нет, но человеку
  // в панели не нужна — подмену надо увидеть, а не изучить.
  // `message` ждёт PinExpectation (там `expected` — массив), а не блок сессии.
  const expNotice = {
    agg: 'routerai', model: 'm', noFallback: true, order: ['relace/priority'],
    expected: ['relace'], primary: 'relace/priority', clientPin: true, auto: false,
    priceBase: null,
  }
  const msg = message_('notice', expNotice, 'BytePlus', 8)
  const ok = msg.includes('BytePlus') && msg.includes('копеечный') && !msg.includes('8×')
  if (!ok) failed += 1
  console.log(`${ok ? '✓' : '✗'} ${'пометка без кратности'.padEnd(34)} ${msg}`)
}

// Реальный каталог пользователя: BytePlus обязан быть дороже выбранного тарифа —
// иначе тест «подмена BytePlus» проверял бы не то.
try {
  const home = process.env.DSH_HOME ?? join(homedir(), '.dsh')
  const cache = JSON.parse(readFileSync(join(home, 'sravni-ai', 'catalog-cache.json'), 'utf8'))
  const offer = cache.offers?.[OFFER.model_alias]?.find(entry => entry.agg === 'routerai')
  const p1 = offer?.providers.find(entry => entry.name === 'relace/priority')
  const p2 = offer?.providers.find(entry => entry.name === 'byteplus')
  if (p1 !== undefined && p2 !== undefined) {
    const ok = (p2.prices.tok_in ?? 0) > (p1.prices.tok_in ?? 0)
    if (!ok) failed += 1
    console.log(`${ok ? '✓' : '✗'} каталог: byteplus ${p2.prices.tok_in} > relace/priority ${p1.prices.tok_in} ₽/1М`)
  }
} catch {
  console.log('— каталог на диске не найден, проверка цен пропущена')
}

rmSync(tmp, { recursive: true, force: true })
if (failed > 0) {
  console.error(`\n${failed} проверок не прошло`)
  process.exit(1)
}
console.log('\nвсе проверки прошли')
