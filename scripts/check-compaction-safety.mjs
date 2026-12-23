// Офлайн-проверки правил «безопасности результата» нашего компакта:
//
//   node scripts/check-compaction-safety.mjs
//
// Проверяет: последний шаг с инструментами не уходит в сводку, недавние
// правки (edit/write/apply_patch) и защищённые инструменты (todo_write,
// ask_user_question, …) защищены, старые правки сжимать можно, открытый
// шаг/ход определяется, изменённые файлы извлекаются из аргументов.
import { execFileSync } from 'node:child_process'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
// @ts-check
const here = new URL('.', import.meta.url).pathname
  .replace(/^\/([A-Za-z]:)/u, '$1').replace(/\//gu, '\\').replace(/\\$/u, '')
const root = join(here, '..')
const tmp = join(root, '.compaction-safety-test')
const tsdown = join(root, 'node_modules', 'tsdown', 'dist', 'run.mjs')

rmSync(tmp, { recursive: true, force: true })
try {
  execFileSync(process.execPath, [tsdown, 'src/compaction-safety.ts', '--format', 'esm', '--out-dir', tmp, '--no-dts', '--no-config', '--no-clean'], {
    cwd: root,
    stdio: ['ignore', 'ignore', 'ignore'],
    timeout: 60_000,
  })
} catch { /* файлы проверяем ниже */ }

const load = async (file) => import(`file:///${join(tmp, file).replace(/\\/gu, '/')}`)
let safety
try {
  safety = await load('compaction-safety.mjs')
} catch (error) {
  console.error('не удалось собрать модуль compaction-safety для проверки:', error.message)
  process.exit(2)
}

let failed = 0
function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  if (!ok) failed += 1
  console.log(`${ok ? '✓' : '✗'} ${name.padEnd(52)} ожид: ${JSON.stringify(expected)} факт: ${JSON.stringify(actual)}`)
}
function truth(name, condition) { check(name, Boolean(condition), true) }

const seq = (n) => n
function call(turn, step, name, args, callId = `c${turn}${step}${name}`) {
  return { seq: seq(turn * 100 + step * 10 + 1), event: { seq: seq(turn * 100 + step * 10 + 1), type: 'tool/call', data: { turn, step, name, arguments: JSON.stringify(args), callId } } }
}
function result(turn, step, name, callId = `c${turn}${step}${name}`) {
  return { seq: seq(turn * 100 + step * 10 + 2), event: { seq: seq(turn * 100 + step * 10 + 2), type: 'tool/result', data: { turn, step, message: { toolCallId: callId } } } }
}
function userMsg(turn, step) {
  return { seq: seq(turn * 100 + step * 10), event: { seq: seq(turn * 100 + step * 10), type: 'user/message', data: { turn, step } } }
}
function turnEvent(type, turn, step) {
  return { seq: seq(turn * 100 + step * 10 + 3), event: { seq: seq(turn * 100 + step * 10 + 3), type, data: { turn, step } } }
}

// 1. Последний шаг с вызовами инструментов защищён полностью (от его начала).
{
  const nodes = [
    userMsg(1, 1), call(1, 1, 'pwsh', { command: 'ls' }), result(1, 1, 'pwsh'),
    userMsg(2, 1), call(2, 1, 'pwsh', { command: 'pwd' }), result(2, 1, 'pwsh'),
    userMsg(3, 1), call(3, 1, 'pwsh', { command: 'git status' }), result(3, 1, 'pwsh'),
  ]
  const start = safety.safetyTailStart(nodes, nodes.length)
  check('индекс начала последнего шага', start, 7)
}

// 2. Недавняя правка файла защищена (edit), даже если она не последний шаг.
{
  const nodes = [
    userMsg(1, 1), call(1, 1, 'pwsh', { command: 'ls' }), result(1, 1, 'pwsh'),
    userMsg(2, 1), call(2, 1, 'edit', { path: 'src/a.ts' }), result(2, 1, 'edit'),
    userMsg(3, 1), call(3, 1, 'pwsh', { command: 'npm test' }), result(3, 1, 'pwsh'),
  ]
  const start = safety.safetyTailStart(nodes, nodes.length)
  check('правка рядом защищена (с шага правки)', start, 4)
}

// 3. Старая правка (вне последних 5 шагов) не мешает сжимать.
{
  const nodes = [userMsg(1, 1), call(1, 1, 'edit', { path: 'old.ts' }), result(1, 1, 'edit')]
  for (let t = 2; t <= 8; t += 1) {
    nodes.push(userMsg(t, 1), call(t, 1, 'pwsh', { command: `cmd ${t}` }), result(t, 1, 'pwsh'))
  }
  const start = safety.safetyTailStart(nodes, nodes.length)
  // последний шаг (turn 8) защищён; старый edit (turn 1) — нет.
  check('старая правка не держит всё', start, 22)
}

// 4. Защищённый инструмент (todo_write) не уходит в сводку.
{
  const nodes = [
    userMsg(1, 1), call(1, 1, 'pwsh', { command: 'a' }), result(1, 1, 'pwsh'),
    userMsg(2, 1), call(2, 1, 'todo_write', { list: 'x' }), result(2, 1, 'todo_write'),
    userMsg(3, 1), call(3, 1, 'pwsh', { command: 'b' }), result(3, 1, 'pwsh'),
  ]
  check('защищённый инструмент держит хвост с его шага', safety.safetyTailStart(nodes, nodes.length), 4)
}

// 5. Открытый шаг/ход.
{
  const closed = [turnEvent('turn/start', 1, 0), userMsg(1, 1), turnEvent('step/start', 1, 1), turnEvent('step/end', 1, 1), turnEvent('turn/end', 1, 0)]
  check('закрытый шаг/ход → нет открытых', safety.hasOpenStep(closed), false)
  const openStep = [turnEvent('turn/start', 1, 0), userMsg(1, 1), turnEvent('step/start', 1, 1)]
  check('открытый шаг → true', safety.hasOpenStep(openStep), true)
  const openTurn = [turnEvent('turn/start', 1, 0), userMsg(1, 1)]
  check('открытый ход → true', safety.hasOpenStep(openTurn), true)
}

// 6. Изменённые файлы: аргументы edit и apply_patch.
{
  check('edit: путь из аргументов', safety.editedPathsOf('edit', '{"path":"src/a.ts"}'), ['src/a.ts'])
  check('apply_patch: пути из патча', safety.editedPathsOf('apply_patch', JSON.stringify({ patch: '*** Update File: src/b.ts\n*** Add File: src/c.ts\n' })), ['src/b.ts', 'src/c.ts'])
  check('pwsh: не правка', safety.editedPathsOf('pwsh', '{"command":"ls"}'), [])
  const nodes = [
    userMsg(1, 1), call(1, 1, 'edit', { path: 'src/a.ts' }), result(1, 1, 'edit'),
    userMsg(2, 1), call(2, 1, 'write', { file_path: 'src/b.ts' }), result(2, 1, 'write'),
  ]
  check('файлы из диапазона', safety.editedFilesInRange(nodes, 0, nodes.length - 1), ['src/a.ts', 'src/b.ts'])
}

console.log(`\n${failed === 0 ? 'все проверки прошли' : `провалено проверок: ${failed}`}`)
process.exitCode = failed === 0 ? 0 : 1
rmSync(tmp, { recursive: true, force: true })
