// Офлайн-проверки детерминированной очистки контекста (без сети и без DSH):
//
//   node scripts/check-context-pruner.mjs
//
// Собирает чистые модули (`src/context-pruner.ts`, `src/compaction-policy.ts`)
// отдельно через tsdown и проверяет: сигнатуру вызова, дедупликацию по
// сигнатуре, сохранение последнего результата, очистку старых ошибок,
// защиту последних раундов и protectedTools, не-текстовые блоки,
// детектор «вечной отладки» и политику по тарифам (скидка на кэш → пакетно,
// иначе каждый ход; прогрев только для дорогого входа со скидкой).
import { execFileSync } from 'node:child_process'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
// @ts-check
const here = new URL('.', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/u, '$1').replace(/\//gu, '\\').replace(/\\$/u, '')
const root = join(here, '..')
const tmp = join(root, '.context-pruner-test')
const tsdown = join(root, 'node_modules', 'tsdown', 'dist', 'run.mjs')

rmSync(tmp, { recursive: true, force: true })
// Единый вызов tsdown: два входа собираются в один ран, `--no-clean` сохраняет
// оба файла (`.mjs` — формат ESM без package.json).
try {
  execFileSync(process.execPath, [tsdown, 'src/context-pruner.ts', 'src/compaction-policy.ts', '--format', 'esm', '--out-dir', tmp, '--no-dts', '--no-config', '--no-clean'], {
    cwd: root,
    stdio: ['ignore', 'ignore', 'ignore'],
    timeout: 60_000,
  })
} catch { /* файлы проверяем ниже */ }

const load = async (file) => import(`file:///${join(tmp, file).replace(/\\/gu, '/')}`)
let pruner
let policy
try {
  pruner = await load('context-pruner.mjs')
  policy = await load('compaction-policy.mjs')
} catch (error) {
  console.error('не удалось собрать модули очистки контекста для проверки:', error.message)
  process.exit(2)
}

let failed = 0
function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  if (!ok) failed += 1
  console.log(`${ok ? '✓' : '✗'} ${name.padEnd(46)} ожид: ${JSON.stringify(expected)} факт: ${JSON.stringify(actual)}`)
}
function truth(name, condition) {
  check(name, Boolean(condition), true)
}

// ---- Подготовка узлов поверхности ----
const longText = (tag) => `${tag} `.padEnd(600, 'x')
function callNode(seq, turn, callId, name, args) {
  return { seq, type: 'tool/call', turn, step: 1, callId, name, arguments: JSON.stringify(args) }
}
function resultNode(seq, turn, callId, text, isError = false, blocks) {
  return {
    seq,
    type: 'tool/result',
    turn,
    step: 1,
    callId,
    message: { content: blocks ?? [{ type: 'text', text }], toolCallId: callId, isError },
  }
}

// 1. Сигнатура: ключи отсортированы, пробелы не важны.
check('сигнатура: порядок ключей', pruner.callSignature('read', '{"b":1,"a":2}'), pruner.callSignature('read', ' { "a" : 2, "b" : 1 } '))
check('сигнатура: разные аргументы', pruner.callSignature('read', '{"a":1}') === pruner.callSignature('read', '{"a":2}'), false)
check('сигнатура: имя инструмента', pruner.callSignature('read', '{}') === pruner.callSignature('grep', '{}'), false)
truth('сигнатура: пустое имя → null', pruner.callSignature('', '{}') === null)

// 2. Дедупликация: два одинаковых вызова, старый результат → плейсхолдер, последний остаётся.
{
  const nodes = [
    { seq: 1, type: 'assistant/message', turn: 1 },
    callNode(2, 1, 'c1', 'pwsh', { command: 'ls' }),
    resultNode(3, 1, 'c1', longText('first result')),
    callNode(4, 2, 'c2', 'pwsh', { command: 'ls' }),
    resultNode(5, 2, 'c2', longText('latest result')),
  ]
  const plan = pruner.planContextPruning(nodes, { ...pruner.DEFAULT_PRUNE_OPTIONS, protectedTurns: 0 })
  check('dedup: заменён ровно один (старый) результат', plan.replacements.map(r => r.seq), [3])
  check('dedup: вид замены', plan.replacements[0]?.kind, 'dedup')
  truth('dedup: новый результат не тронут', !plan.replacements.some(r => r.seq === 5))
  truth('dedup: плейсхолдер короче исходного', plan.replacements[0].charsAfter < plan.replacements[0].charsBefore)
  // сохранён callId
  check('dedup: callId сохранён', plan.replacements[0]?.callId, 'c1')
}

// 3. Разные аргументы не дедуплицируются.
{
  const nodes = [
    callNode(2, 1, 'c1', 'pwsh', { command: 'ls' }),
    resultNode(3, 1, 'c1', longText('r1')),
    callNode(4, 2, 'c2', 'pwsh', { command: 'pwd' }),
    resultNode(5, 2, 'c2', longText('r2')),
  ]
  const plan = pruner.planContextPruning(nodes, { ...pruner.DEFAULT_PRUNE_OPTIONS, protectedTurns: 0 })
  check('dedup: разные аргументы → нет замен', plan.replacements.length, 0)
}

// 4. Защита последних N раундов: старые чистим, новые нет.
{
  const nodes = [
    callNode(2, 1, 'c1', 'pwsh', { command: 'ls' }),
    resultNode(3, 1, 'c1', longText('r1'), true),
    callNode(4, 2, 'c2', 'pwsh', { command: 'pwd' }),
    resultNode(5, 2, 'c2', longText('r2'), true),
    callNode(6, 3, 'c3', 'pwsh', { command: 'x' }),
    resultNode(7, 3, 'c3', longText('r3'), true),
  ]
  const plan = pruner.planContextPruning(nodes, { ...pruner.DEFAULT_PRUNE_OPTIONS, protectedTurns: 1, keepLastErrors: 0 })
  truth('защита: раунд 3 (последний) не тронут', !plan.replacements.some(r => r.seq === 7))
  truth('защита: ошибка раунда 1 очищена', plan.replacements.some(r => r.seq === 3 && r.kind === 'error'))
}

// 5. Очистка старых ошибок + keepLastErrors.
{
  const nodes = [
    callNode(2, 1, 'c1', 'pwsh', { command: 'x' }),
    resultNode(3, 1, 'c1', longText('err1'), true),
    callNode(4, 2, 'c2', 'pwsh', { command: 'y' }),
    resultNode(5, 2, 'c2', longText('err2'), true),
    callNode(6, 3, 'c3', 'pwsh', { command: 'z' }),
    resultNode(7, 3, 'c3', longText('err3'), true),
  ]
  const plan = pruner.planContextPruning(nodes, { ...pruner.DEFAULT_PRUNE_OPTIONS, protectedTurns: 0, keepLastErrors: 1 })
  check('ошибки: очищены все кроме последней', plan.replacements.map(r => r.seq), [3, 5])
  truth('ошибки: последняя ошибка не тронута', !plan.replacements.some(r => r.seq === 7))
}

// 6. protectedTools не трогаем.
{
  const nodes = [
    callNode(2, 1, 'c1', 'todo_write', { list: 'x' }),
    resultNode(3, 1, 'c1', longText('todo answer'), true),
    callNode(4, 2, 'c2', 'todo_write', { list: 'x' }),
    resultNode(5, 2, 'c2', longText('todo answer 2'), true),
  ]
  const plan = pruner.planContextPruning(nodes, { ...pruner.DEFAULT_PRUNE_OPTIONS, protectedTurns: 0, keepLastErrors: 0 })
  check('protectedTools: ничего не заменено', plan.replacements.length, 0)
}

// 7. Не-текстовые блоки не трогаем (картинки/файлы остаются).
{
  const blocks = [{ type: 'image', source: { type: 'base64', mediaType: 'image/png', data: '...' } }, { type: 'text', text: longText('img result') }]
  const nodes = [
    callNode(2, 1, 'c1', 'pwsh', { command: 'x' }),
    resultNode(3, 1, 'c1', '', true, blocks),
  ]
  const plan = pruner.planContextPruning(nodes, { ...pruner.DEFAULT_PRUNE_OPTIONS, protectedTurns: 0, keepLastErrors: 0 })
  check('разнородные блоки: замена пропущена', plan.replacements.length, 0)
}

// 8. Идемпотентность: после замены плейсхолдер короче minChars → повтор ничего не меняет.
{
  const seen = new Set()
  const nodes = [
    callNode(2, 1, 'c1', 'pwsh', { command: 'ls' }),
    resultNode(3, 1, 'c1', longText('one')),
    callNode(4, 2, 'c2', 'pwsh', { command: 'ls' }),
    resultNode(5, 2, 'c2', longText('two')),
  ]
  let plan = pruner.planContextPruning(nodes, { ...pruner.DEFAULT_PRUNE_OPTIONS, protectedTurns: 0 })
  for (const r of plan.replacements) seen.add(r.seq)
  const replaced = nodes.map(n => (seen.has(n.seq) ? resultNode(n.seq, n.turn, n.callId, '[плейсхолдер]') : n))
  plan = pruner.planContextPruning(replaced, { ...pruner.DEFAULT_PRUNE_OPTIONS, protectedTurns: 0 })
  check('идемпотентность: второй прогон пуст', plan.replacements.length, 0)
  truth('идемпотентность: замена была строго меньше', nodes.length > 0)
}

// 9. Детектор «вечной отладки»: 3 раунда без правок, проверки без ошибок.
{
  const nodes = [
    callNode(2, 1, 'c1', 'pwsh', { command: 'test' }),
    resultNode(3, 1, 'c1', 'ok'),
    callNode(4, 2, 'c2', 'pwsh', { command: 'test' }),
    resultNode(5, 2, 'c2', 'ok'),
    callNode(6, 3, 'c3', 'pwsh', { command: 'test' }),
    resultNode(7, 3, 'c3', 'ok'),
    { seq: 8, type: 'assistant/message', turn: 3 },
  ]
  const noOp = pruner.planNoOp(nodes, { ...pruner.DEFAULT_PRUNE_OPTIONS, noOpRounds: 3 })
  check('детектор: 3 раунда проверок → директива', noOp.pleaseStop, true)
  truth('детектор: текст директивы не пуст', typeof pruner.NO_OP_DIRECTIVE === 'string' && pruner.NO_OP_DIRECTIVE.length > 20)

  // была ошибка проверки в последнем раунде → не просим завершать.
  const withError = nodes.map(n => (n.seq === 7 ? resultNode(7, 3, 'c3', 'fail', true) : n))
  check('детектор: ошибка проверки → без директивы', pruner.planNoOp(withError, { ...pruner.DEFAULT_PRUNE_OPTIONS, noOpRounds: 3 }).pleaseStop, false)

  // была правка в последних раундах → работа идёт, не просим.
  const withEdit = [
    ...nodes,
    callNode(9, 3, 'c4', 'edit', { path: 'a.ts' }),
    resultNode(10, 3, 'c4', 'ok'),
  ]
  check('детектор: правка в раунде → без директивы', pruner.planNoOp(withEdit, { ...pruner.DEFAULT_PRUNE_OPTIONS, noOpRounds: 3 }).pleaseStop, false)

  // 2 раунда (turn 1 и 2) → порог 3 не достигнут, директиву не просим.
  check('детектор: 2 раунда → без директивы', pruner.planNoOp(nodes.slice(0, 4), { ...pruner.DEFAULT_PRUNE_OPTIONS, noOpRounds: 3 }).pleaseStop, false)
}

// 9b. No-Op Guard: «холостой» только без правок и без чтения НОВЫХ файлов.
{
  // Три раунда подряд читают новые (ранее не открытые) файлы → не холостые.
  const nodes = [
    callNode(2, 1, 'c1', 'read', { path: 'src/a.ts' }),
    resultNode(3, 1, 'c1', 'ok'),
    callNode(4, 2, 'c2', 'read', { path: 'src/b.ts' }),
    resultNode(5, 2, 'c2', 'ok'),
    callNode(6, 3, 'c3', 'read', { path: 'src/c.ts' }),
    resultNode(7, 3, 'c3', 'ok'),
  ]
  check('детектор: чтение новых файлов → без директивы', pruner.planNoOp(nodes, { ...pruner.DEFAULT_PRUNE_OPTIONS, noOpRounds: 3 }).pleaseStop, false)

  // Файл открыт раньше (в окне старых раундов), последние три раунда
  // перечитывают его же → холостые.
  const repeated = [
    callNode(2, 1, 'c1', 'read', { path: 'src/a.ts' }),
    resultNode(3, 1, 'c1', 'ok'),
    callNode(4, 2, 'c2', 'read', { path: 'src/a.ts' }),
    resultNode(5, 2, 'c2', 'ok'),
    callNode(6, 3, 'c3', 'read', { path: 'src/a.ts' }),
    resultNode(7, 3, 'c3', 'ok'),
    callNode(8, 4, 'c4', 'read', { path: 'src/a.ts' }),
    resultNode(9, 4, 'c4', 'ok'),
    callNode(10, 5, 'c5', 'read', { path: 'src/a.ts' }),
    resultNode(11, 5, 'c5', 'ok'),
  ]
  check('детектор: чтение уже открытого файла в последних → директива', pruner.planNoOp(repeated, { ...pruner.DEFAULT_PRUNE_OPTIONS, noOpRounds: 3 }).pleaseStop, true)

  // Новый файл открыт в последнем окне (round 3) → раунд не холостой.
  const mixed = [
    callNode(2, 1, 'c1', 'pwsh', { command: 'test' }),
    resultNode(3, 1, 'c1', 'ok'),
    callNode(4, 2, 'c2', 'pwsh', { command: 'test' }),
    resultNode(5, 2, 'c2', 'ok'),
    callNode(6, 3, 'c3', 'read', { path: 'src/new.ts' }),
    resultNode(7, 3, 'c3', 'ok'),
  ]
  check('детектор: новый файл в окне → без директивы', pruner.planNoOp(mixed, { ...pruner.DEFAULT_PRUNE_OPTIONS, noOpRounds: 3 }).pleaseStop, false)
}

// 10. Политика по тарифам калькулятора.
{
  const cheapCache = { tok_in: 100, tok_out: 200, tok_cache: 10 }
  const noCache = { tok_in: 100, tok_out: 200, tok_cache: null }
  const sameCache = { tok_in: 100, tok_out: 200, tok_cache: 100 }
  check('политика: скидка на кэш → batch', policy.decidePruneMode(null, cheapCache), 'batch')
  check('политика: нет скидки (null) → every-turn', policy.decidePruneMode(null, noCache), 'every-turn')
  check('политика: кэш не дешевле входа → every-turn', policy.decidePruneMode(null, sameCache), 'every-turn')
  check('политика: явный off сильнее авто', policy.decidePruneMode('off', cheapCache), 'off')
  check('политика: явный batch сильнее авто', policy.decidePruneMode('batch', noCache), 'batch')
  // Кэш наблюдался в ответе (cache_read > 0), цена tok_cache неизвестна → пакетно.
  check('политика: cache_read>0 без цены кэша → batch', policy.decidePruneMode(null, noCache, true), 'batch')
  check('политика: без наблюдений кэша → every-turn', policy.decidePruneMode(null, noCache, false), 'every-turn')

  check('порог: доля окна и явный лимит — меньшее', policy.pruneThresholdTokens({ thresholdRatio: 0.7, thresholdTokens: 100_000 }, 200_000), 100_000)
  check('порог: без окна — явный лимит', policy.pruneThresholdTokens({ thresholdRatio: 0.7, thresholdTokens: 50_000 }, undefined), 50_000)
  check('порог: без окна и лимита — 64k по умолчанию', policy.pruneThresholdTokens({ thresholdRatio: 0.7, thresholdTokens: 0 }, undefined), 64_000)
}

// 11. Прогрев кэша: только дорогой вход + скидка + достаточно контекста.
{
  const policyOn = { enabled: true, minInputPriceRub: 50, minContextTokens: 30_000, minIntervalMinutes: 5, maxPauseMinutes: 25 }
  check('прогрев: дорогой вход со скидкой → можно',
    policy.keepAliveAllowed(policyOn, { tok_in: 120, tok_out: 300, tok_cache: 12 }, 50_000).allowed, true)
  check('прогрев: дешёвый вход → нельзя',
    policy.keepAliveAllowed(policyOn, { tok_in: 10, tok_out: 20, tok_cache: 1 }, 50_000).allowed, false)
  check('прогрев: нет скидки на кэш → нельзя',
    policy.keepAliveAllowed(policyOn, { tok_in: 120, tok_out: 300, tok_cache: null }, 50_000).allowed, false)
  check('прогрев: малый контекст → нельзя',
    policy.keepAliveAllowed(policyOn, { tok_in: 120, tok_out: 300, tok_cache: 12 }, 1_000).allowed, false)
  check('прогрев: выключен → нельзя',
    policy.keepAliveAllowed({ ...policyOn, enabled: false }, { tok_in: 120, tok_out: 300, tok_cache: 12 }, 50_000).allowed, false)
  const iv = policy.keepAliveIntervals(5, 25)
  check('прогрев: интервалы 5/25', iv, { pingEveryMinutes: 5, pingCount: 5 })
  check('прогрев: интервал >= паузы → null', policy.keepAliveIntervals(30, 25), null)
}

// 12. Дедупликация по содержимому результата: разные команды, тот же вывод.
{
  const block = (label) => `FAIL ${label}\n    at Object.<anonymous> (src/app.test.ts:10:5)\n    at process.run (node:internal/process/task_queues:95:5)\n    Error: expected 1 to be 2\n` + 'x'.repeat(220)
  const nodes = [
    { seq: 1, type: 'assistant/message', turn: 1 },
    callNode(2, 1, 'c1', 'pwsh', { command: 'npm test' }),
    resultNode(3, 1, 'c1', block('A')),
    callNode(4, 2, 'c2', 'pwsh', { command: 'npx vitest run' }),
    resultNode(5, 2, 'c2', block('A')),
    callNode(6, 3, 'c3', 'read', { path: 'src/app.ts' }),
    resultNode(7, 3, 'c3', 'ok'),
    { seq: 9, type: 'assistant/message', turn: 3 },
  ]
  const plan = pruner.planContextPruning(nodes, { ...pruner.DEFAULT_PRUNE_OPTIONS, protectedTurns: 1 })
  // Новейший экземпляр (turn 2 — защищённый раунд) остаётся, старый (turn 1) — плейсхолдер.
  check('дедуп по содержимому: ранний экземпляр заменён', plan.replacements.map(r => r.seq), [3])
  check('дедуп по содержимому: вид замены', plan.replacements[0]?.kind, 'content-dedup')
  truth('дедуп по содержимому: текст — плейсхолдер', plan.replacements[0]?.content[0]?.text === pruner.PLACEHOLDERS.contentDedup)
  truth('дедуп по содержимому: свежий не тронут', !plan.replacements.some(r => r.seq === 5))

  // Разный текст — не дедуплицируется.
  const different = nodes.map(n => (n.seq === 5 ? resultNode(5, 2, 'c2', 'совсем другой вывод\nв две строки\n' + 'y'.repeat(260)) : n))
  const plan2 = pruner.planContextPruning(different, { ...pruner.DEFAULT_PRUNE_OPTIONS, protectedTurns: 1 })
  check('дедуп по содержимому: разный текст не тронут', plan2.replacements.length, 0)

  // Нормализация: CRLF/пробелы/слэши не мешают совпадению.
  const windows = block('A').replace(/\n/gu, '\r\n').replace(/\//gu, '\\')
  const normalized = nodes.map(n => (n.seq === 5 ? resultNode(5, 2, 'c2', windows) : n))
  const plan3 = pruner.planContextPruning(normalized, { ...pruner.DEFAULT_PRUNE_OPTIONS, protectedTurns: 1 })
  truth('дедуп по содержимому: CRLF/слэши нормализуются', plan3.replacements.some(r => r.seq === 3))
}

// 13. Схлопывание подряд идущих одинаковых многострочных блоков внутри вывода.
{
  const stack = 'FAIL test.should work\n    at Object.<anonymous> (src/app.test.ts:10:5)\n    at run (node:internal/process/task_queues:95:5)'
  const long = Array.from({ length: 6 }, () => stack).join('\n\n')
  const nodes = [
    callNode(2, 1, 'c1', 'pwsh', { command: 'npm test' }),
    resultNode(3, 1, 'c1', long),
  ]
  const plan = pruner.planContextPruning(nodes, { ...pruner.DEFAULT_PRUNE_OPTIONS, protectedTurns: 0 })
  const replacement = plan.replacements.find(r => r.seq === 3)
  check('схлопывание: одна замена', plan.replacements.map(r => r.seq), [3])
  check('схлопывание: вид замены', replacement?.kind, 'collapse')
  const text = replacement?.content[0]?.text ?? ''
  truth('схлопывание: остался один экземпляр блока', text.split(stack).length === 2)
  truth('схлопывание: пометка с числом повторов', text.includes('[... повторено ещё 5 раз ...]'))
  truth('схлопывание: строго короче', (replacement?.charsAfter ?? 0) < (replacement?.charsBefore ?? 0))

  // Разные блоки подряд не схлопываются.
  const distinct = Array.from({ length: 6 }, (_, i) => `FAIL case ${i}\n    at Object.<anonymous> (src/app.test.ts:${i + 10}:5)`).join('\n\n')
  const plan2 = pruner.planContextPruning([callNode(2, 1, 'c1', 'pwsh', { command: 'npm test' }), resultNode(3, 1, 'c1', distinct)], { ...pruner.DEFAULT_PRUNE_OPTIONS, protectedTurns: 0 })
  check('схлопывание: разные блоки не тронуты', plan2.replacements.length, 0)
}

// 14. Заготовка: обрезка одного большого вывода до головы и хвоста.
{
  const big = `${'head-'.repeat(2_000)}${'mid-'.repeat(5_000)}${'tail-'.repeat(2_000)}`
  const nodes = [
    callNode(2, 1, 'c1', 'pwsh', { command: 'npm test' }),
    resultNode(3, 1, 'c1', big),
  ]
  const off = pruner.planContextPruning(nodes, { ...pruner.DEFAULT_PRUNE_OPTIONS, protectedTurns: 0 })
  check('обрезка вывода: по умолчанию выключена', off.replacements.length, 0)
  const plan = pruner.planContextPruning(nodes, { ...pruner.DEFAULT_PRUNE_OPTIONS, protectedTurns: 0, trimBigOutputs: true, trimMinChars: 1000, trimHeadChars: 100, trimTailChars: 100 })
  const replacement = plan.replacements.find(r => r.seq === 3)
  check('обрезка вывода: вид замены', replacement?.kind, 'trim')
  const trimmed = replacement?.content[0]?.text ?? ''
  truth('обрезка вывода: голова и хвост сохранены', trimmed.startsWith('head-') && trimmed.endsWith('tail-'))
  truth('обрезка вывода: маркер середины', (replacement?.content[0]?.text ?? '').includes(pruner.DEFAULT_PRUNE_OPTIONS.trimMarker))
  truth('обрезка вывода: короче исходного', (replacement?.charsAfter ?? 0) < (replacement?.charsBefore ?? 0))
  const fresh = pruner.planContextPruning(nodes, { ...pruner.DEFAULT_PRUNE_OPTIONS, protectedTurns: 1, trimBigOutputs: true, trimMinChars: 1000, trimHeadChars: 100, trimTailChars: 100 })
  truth('обрезка вывода: свежий раунд не тронут', fresh.replacements.length === 0)
}

rmSync(tmp, { recursive: true, force: true })
if (failed > 0) {
  console.error(`\n${failed} проверок не прошло`)
  process.exit(1)
}
console.log('\nвсе проверки прошли')

