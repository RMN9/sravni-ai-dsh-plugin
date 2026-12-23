// Офлайн-проверка выбора баланса агрегатора (без сети и DSH):
//
//   node scripts/check-balance.mjs
//
// Проверяет: деньги берутся только из балансового эндпоинта (/v2/balance у Polza,
// /credits у RouterAI), а не из первого ответившего /v1/key — гонка Promise.all
// занижала цифру в плашке и «отставала» от кабинета. Поля ключа (лимит/остаток)
// по-прежнему читаются из ключевого эндпоинта.
import { execFileSync } from 'node:child_process'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
// @ts-check
const here = new URL('.', import.meta.url).pathname
  .replace(/^\/([A-Za-z]:)/u, '$1').replace(/\//gu, '\\').replace(/\\$/u, '')
const root = join(here, '..')
const tmp = join(root, '.balance-test')
const tsdown = join(root, 'node_modules', 'tsdown', 'dist', 'run.mjs')

rmSync(tmp, { recursive: true, force: true })
try {
  execFileSync(process.execPath, [tsdown, 'src/routes.ts', '--format', 'esm', '--out-dir', tmp, '--no-dts', '--no-config', '--no-clean'], {
    cwd: root, stdio: ['ignore', 'ignore', 'ignore'], timeout: 60_000,
  })
} catch { /* файлы проверяем ниже */ }

const load = async (file) => import(`file:///${join(tmp, file).replace(/\\/gu, '/')}`)
let mod
try {
  mod = await load('routes.mjs')
} catch (error) {
  console.error('не удалось собрать модуль routes для проверки:', error.message)
  process.exit(2)
}

let failed = 0
function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  if (!ok) failed += 1
  console.log(`${ok ? '✓' : '✗'} ${name.padEnd(54)} ожид: ${JSON.stringify(expected)} факт: ${JSON.stringify(actual)}`)
}

/** Подменяем fetch: отвечаем разными телами с разной задержкой. */
const withFetch = async (bodies, fn) => {
  const original = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    const u = String(url)
    const path = new URL(u, 'https://example.test').pathname
    const found = bodies[path]
    if (found === undefined) throw new Error(`неожиданный URL: ${u}`)
    if (found.delay > 0) await new Promise(r => setTimeout(r, found.delay))
    return { ok: true, status: 200, json: async () => found.body }
  }
  try { return await fn() } finally { globalThis.fetch = original }
}

const polza = {
  '/v2/balance': { delay: 30, body: { data: { amount: 1.29, available: 1.29 } } },
  '/v1/key': { delay: 0, body: { data: { amount: 0.85, available: 0.85, limit: 100, remaining: 42, label: 'k' } } },
}
const res = await withFetch(polza, () => mod.fetchAggBalance('polza', 'https://api.polza.ai/v1', 'key'))
check('Polza: баланс из /v2/balance, а не из быстрого /v1/key', res.balance, { amount: 1.29, available: 1.29 })
check('Polza: поля ключа из /v1/key', res.key, { label: 'k', limit: 100, remaining: 42, reset: null, usageDaily: null, usageMonthly: null })
check('Polza: verifiedBy = balance', res.verifiedBy, 'balance')

const router = {
  '/v1/credits': { delay: 30, body: { data: { credits: 7.5, available: 7.5 } } },
  '/v1/key': { delay: 0, body: { data: { amount: 0.1, limit: 5 } } },
}
const rres = await withFetch(router, () => mod.fetchAggBalance('routerai', 'https://api.router.ai/v1', 'key'))
check('RouterAI: баланс из /credits, а не из быстрого /key', rres.balance, { amount: 7.5, available: 7.5 })

// Если балансовый эндпоинт упал, старый порядок всё равно не должен подсовывать
// деньги из ключевого ответа: лучше прочерк, чем неверная цифра.
const failedBalance = {
  '/v2/balance': { delay: 0, body: { error: 'down' } },
  '/v1/key': { delay: 0, body: { data: { amount: 0.85, limit: 100 } } },
}
const fres = await withFetch(failedBalance, () => mod.fetchAggBalance('polza', 'https://api.polza.ai/v1', 'key'))
check('Polza: при падении /v2/balance денег нет', fres.balance, null)
check('Polza: ключ при этом прочитан', fres.key?.limit, 100)

console.log(`\n${failed === 0 ? 'все проверки прошли' : `провалено проверок: ${failed}`}`)
process.exitCode = failed === 0 ? 0 : 1
rmSync(tmp, { recursive: true, force: true })
