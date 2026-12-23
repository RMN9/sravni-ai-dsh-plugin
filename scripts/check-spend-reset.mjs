// Офлайн-проверка ручного сброса показаний калькулятора (без сети и DSH):
//
//   node scripts/check-spend-reset.mjs
//
// Проверяет: reset() обнуляет накопленный расход сессии, снимает следы
// применённых фактов Polza (иначе старый факт не даст скорректировать
// первый вызов после сброса), сохраняет журнал на диске и не трогает
// другие сессии.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
// @ts-check
const here = new URL('.', import.meta.url).pathname
  .replace(/^\/([A-Za-z]:)/u, '$1').replace(/\//gu, '\\').replace(/\\$/u, '')
const root = join(here, '..')
const tmp = join(root, '.spend-reset-test')
const tsdown = join(root, 'node_modules', 'tsdown', 'dist', 'run.mjs')

rmSync(tmp, { recursive: true, force: true })
try {
  execFileSync(process.execPath, [tsdown, 'src/spend.ts', '--format', 'esm', '--out-dir', tmp, '--no-dts', '--no-config', '--no-clean'], {
    cwd: root,
    stdio: ['ignore', 'ignore', 'ignore'],
    timeout: 60_000,
  })
} catch { /* файлы проверяем ниже */ }

const load = async (file) => import(`file:///${join(tmp, file).replace(/\\/gu, '/')}`)
let mod
try {
  mod = await load('spend.mjs')
} catch (error) {
  console.error('не удалось собрать модуль spend для проверки:', error.message)
  process.exit(2)
}

let failed = 0
function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  if (!ok) failed += 1
  console.log(`${ok ? '✓' : '✗'} ${name.padEnd(52)} ожид: ${JSON.stringify(expected)} факт: ${JSON.stringify(actual)}`)
}

const dir = mkdtempSync(join(tmpdir(), 'dsh-spend-reset-'))
const path = join(dir, 'spend.json')
const prices = { tok_in: 100, tok_out: 200, tok_cache: 10 }
const usage = (rub) => ({ inputTokens: rub, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 })

const ledger = new mod.SpendLedger(path, () => {})
ledger.record('s1', 'm', prices, usage(100), 'polza', 'relace/priority')
ledger.record('s2', 'm', prices, usage(7), 'polza', 'relace/priority')
check('до сброса: calls s1', ledger.get('s1')?.calls, 1)
check('до сброса: rub s1', ledger.get('s1')?.rub, 0.01)
check('до сброса: s2 не затронут', ledger.get('s2')?.calls, 1)

// Применяем факт Polza к s1: после сброса его id должен перестать считаться
// использованным, иначе повторный факт с тем же id не восстановит цену.
const fact = { id: 'gen-1', costRub: 0.0002, at: Date.now(), model: 'm', agg: 'polza', provider: 'relace/priority' }
check('факт применён', ledger.applyFact('s1', fact), true)
check('факт не применяется дважды', ledger.applyFact('s1', fact), false)

ledger.reset('s1')
check('после сброса: s1 удалён', ledger.get('s1'), undefined)
check('после сброса: s2 цел', ledger.get('s2')?.calls, 1)
check('после сброса: тот же факт применяется снова', ledger.applyFact('s1', fact), false) // нет записи — нечего править
ledger.record('s1', 'm', prices, usage(100), 'polza', 'relace/priority')
check('после сброса: новый вызов считается с нуля', ledger.get('s1')?.calls, 1)
check('после сброса: rub с нуля', ledger.get('s1')?.rub, 0.01)
check('после сброса: факт снова применяется', ledger.applyFact('s1', fact), true)

await ledger.save()
const raw = JSON.parse(readFileSync(path, 'utf8'))
check('журнал на диске: s1 сброшен и перезаписан', raw['s1']?.calls, 1)
check('журнал на диске: s2 цел', raw['s2']?.calls, 1)

const reloaded = new mod.SpendLedger(path, () => {})
await reloaded.load()
check('после перезагрузки: s1 calls', reloaded.get('s1')?.calls, 1)
check('после перезагрузки: s2 calls', reloaded.get('s2')?.calls, 1)

console.log(`\n${failed === 0 ? 'все проверки прошли' : `провалено проверок: ${failed}`}`)
process.exitCode = failed === 0 ? 0 : 1
rmSync(tmp, { recursive: true, force: true })
rmSync(dir, { recursive: true, force: true })
