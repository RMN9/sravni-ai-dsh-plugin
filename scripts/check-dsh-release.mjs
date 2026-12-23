// Проверка последнего релиза DeepSeek Harness перед выпуском плагина.
//
// Перед каждым релизом сверяем свежую версию harness с диапазоном `engines.dsh`
// в package.json: если вышла новая линейка (например 0.3.x), а диапазон всё ещё
// `<0.3.0`, установку плагина на свежем harness отвергнут.
//
// Запуск: node scripts/check-dsh-release.mjs
// Ходит в api.github.com; в сетях, где он заблокирован (connection reset /
// таймаут), скрипт не падает, а просит повторить через VPN/прокси.
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const RELEASES_URL = 'https://github.com/deepseek-ai/deepseek-harness/releases'
// releases/latest игнорирует prerelease, а все релизы harness помечены как
// prerelease — поэтому берём список и выбираем самый свежий non-draft.
const API_URL = 'https://api.github.com/repos/deepseek-ai/deepseek-harness/releases?per_page=20'

const here = dirname(fileURLToPath(import.meta.url))
const pkg = JSON.parse(readFileSync(join(here, '..', 'package.json'), 'utf8'))

const pkgVersion = pkg.version ?? '?'
const raw = pkg.engines?.dsh ?? ''
const lower = raw.match(/>=\s*([^\s,]+)/u)?.[1] ?? null
const upper = raw.match(/<\s*([^\s,]+)/u)?.[1] ?? null

const semver = (value) => {
  const match = String(value).trim().replace(/^v/u, '').match(/^(\d+)\.(\d+)\.(\d+)/u)
  return match === null ? null : [Number(match[1]), Number(match[2]), Number(match[3])]
}

const isNewer = (a, b) => {
  const left = semver(a)
  const right = semver(b)
  if (left === null || right === null) return false
  for (let i = 0; i < 3; i += 1) {
    if (left[i] !== right[i]) return left[i] > right[i]
  }
  return false
}

/**
 * Сверить диапазон `engines.dsh` с уже известным тегом harness.
 *
 * Вынесено из верхнего уровня, чтобы проверка публикации (`scripts/check-publish.mjs`)
 * могла прогнать ту же логику без сети: она импортирует этот файл с `--install`.
 */
export function checkRange(latestTag) {
  const latest = String(latestTag).replace(/^v/u, '')
  console.log(`[check-dsh-release] плагин ${pkgVersion}`)
  console.log(`[check-dsh-release] последний релиз harness: ${latestTag}`)
  console.log(`[check-dsh-release] engines.dsh: >= ${lower ?? '—'} < ${upper ?? '∞'}`)
  if (upper !== null && isNewer(latest, upper)) {
    console.warn(`[check-dsh-release] ПОДНИМИТЕ ПОТОЛОК: вышла линейка ${latest}, а engines.dsh ограничивает < ${upper}. Свежий harness отвергнет установку плагина.`)
    return false
  }
  console.log('[check-dsh-release] диапазон engines.dsh актуален.')
  return true
}

/** Запуск из консоли: релизы harness через api.github.com (его часто блокируют сети). */
async function main() {
  const fail = (message) => {
    console.error(`[check-dsh-release] ${message}`)
    console.error(`[check-dsh-release] сверьте вручную: ${RELEASES_URL}`)
    process.exit(2)
  }
  const response = await fetch(API_URL, {
    headers: { 'user-agent': 'sravni-ai-dsh-plugin', accept: 'application/vnd.github+json' },
    signal: AbortSignal.timeout(15_000),
  }).catch((error) => {
    const reason = error instanceof Error ? error.message : String(error)
    fail(`api.github.com недоступен (${reason}) — часто блокировка на сети; повторите через VPN/прокси`)
  })
  if (!response.ok) fail(`GitHub ответил HTTP ${response.status}`)
  const entries = await response.json()
  const entry = (Array.isArray(entries) ? entries : []).find(item => item?.draft === false && item?.tag_name)
  const tag = entry?.tag_name
  if (typeof tag !== 'string' || tag === '') fail('в списке релизов нет ни одного non-draft релиза')
  checkRange(tag)
}

// Импорт ради `checkRange` не должен ходить в сеть: запускаем main только напрямую.
const invoked = process.argv[1] === undefined ? '' : pathToFileURL(resolve(process.argv[1])).href
if (invoked === import.meta.url) await main()
