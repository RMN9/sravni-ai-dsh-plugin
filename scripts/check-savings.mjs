// Офлайн-проверки формул «Экономии» (без сети и DSH):
//
//   node scripts/check-savings.mjs
//
// Проверяет: custom-compact = tokensBefore + 1500 токенов и стоимость
// предотвращённого вызова (tokensBefore по эффективной ставке входа +
// 1500 по tok_out), custom-pruner = скрытые токены по эффективной ставке
// входа (кэш при скидке, иначе вход), и что суммы складываются.
import { execFileSync } from 'node:child_process'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
// @ts-check
const here = new URL('.', import.meta.url).pathname
  .replace(/^\/([A-Za-z]:)/u, '$1').replace(/\//gu, '\\').replace(/\\$/u, '')
const root = join(here, '..')
const tmp = join(root, '.savings-test')
const tsdown = join(root, 'node_modules', 'tsdown', 'dist', 'run.mjs')

rmSync(tmp, { recursive: true, force: true })
try {
  execFileSync(process.execPath, [tsdown, 'src/savings.ts', '--format', 'esm', '--out-dir', tmp, '--no-dts', '--no-config', '--no-clean'], {
    cwd: root,
    stdio: ['ignore', 'ignore', 'ignore'],
    timeout: 60_000,
  })
} catch { /* файлы проверяем ниже */ }

const load = async (file) => import(`file:///${join(tmp, file).replace(/\\/gu, '/')}`)
let savings
try {
  savings = await load('savings.mjs')
} catch (error) {
  console.error('не удалось собрать модуль savings для проверки:', error.message)
  process.exit(2)
}

let failed = 0
function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  if (!ok) failed += 1
  console.log(`${ok ? '✓' : '✗'} ${name.padEnd(46)} ожид: ${JSON.stringify(expected)} факт: ${JSON.stringify(actual)}`)
}

const prices = { tok_in: 100, tok_out: 200, tok_cache: 10 }
// tokensBefore = 10000 токенов, кэш дешевле входа → ставка входа 10 ₽/1M,
// выход 200 ₽/1M: (10000 × 10 + 1500 × 200) / 1М = (100000 + 300000)/1М = 0,4 ₽.
const compact = savings.compactSaving(10000, prices)
check('custom-compact: токены = before + 1500', compact.tokens, 11500)
check('custom-compact: стоимость по кэш-ставке + выход', compact.rub, 0.4)
// Без скидки на кэш: ставка входа = tok_in.
const noCache = { tok_in: 100, tok_out: 200, tok_cache: null }
const compactNoCache = savings.compactSaving(10000, noCache)
check('custom-compact: без кэша ставка входа', compactNoCache.rub, (10000 * 100 + 1500 * 200) / 1_000_000)
// Прюнер: скрытые токены по эффективной ставке входа.
const pruner = savings.prunerSaving(50000, prices)
check('custom-pruner: токены', pruner.tokens, 50000)
check('custom-pruner: стоимость по кэш-ставке', pruner.rub, (50000 * 10) / 1_000_000)
const prunerNoCache = savings.prunerSaving(50000, noCache)
check('custom-pruner: без кэша ставка входа', prunerNoCache.rub, (50000 * 100) / 1_000_000)
// Итого — сумма обоих.
check('итого: сумма токенов', compact.tokens + pruner.tokens, 61500)

console.log(`\n${failed === 0 ? 'все проверки прошли' : `провалено проверок: ${failed}`}`)
process.exitCode = failed === 0 ? 0 : 1
rmSync(tmp, { recursive: true, force: true })
