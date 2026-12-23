// Проверка обновлений плагина через GitHub Releases.
//
// Эталон Polza ходит в npm registry и ставит обновление через ctx.pluginManager;
// наш плагин распространяется через GitHub (RMN9/sravni-ai-dsh-plugin), поэтому
// здесь только проверка: статус + версия + ссылка на релиз, а установку
// пользователь делает сам (кнопка в UI открывает страницу релиза в браузере).
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const REPO = 'RMN9/sravni-ai-dsh-plugin'
export const RELEASES_URL = `https://github.com/${REPO}/releases/latest`
const API_URL = `https://api.github.com/repos/${REPO}/releases/latest`

export type UpdateStatus = 'idle' | 'checking' | 'current' | 'available' | 'error'
export type UpdateResult =
  | { status: Exclude<UpdateStatus, 'available'>; message: string }
  | { status: 'available'; version: string; url: string; message: string }

/**
 * Текущая версия плагина.
 *
 * Основной путь — `package.json` рядом с собранной сборкой (lib/index.js лежит
 * на уровень ниже package.json, он входит в `files`). Фолбек — захардкоженная
 * константа на случай, если файл недоступен (например, bundle в один файл).
 * Версия — обычный семвер (`1.0.1`).
 */
const FALLBACK_VERSION = '1.0.7'

export function currentVersion(): string {
  try {
    const here = dirname(fileURLToPath(import.meta.url))
    const raw = JSON.parse(readFileSync(join(here, '..', 'package.json'), 'utf8')) as { version?: unknown }
    return typeof raw.version === 'string' && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u.test(raw.version) ? raw.version : FALLBACK_VERSION
  } catch {
    return FALLBACK_VERSION
  }
}

/** Разбор версии: числа major/minor/patch и признак prerelease; null — не семвер. */
function semver(value: string): { nums: readonly number[]; pre: boolean } | null {
  const match = value.trim().replace(/^v/u, '').match(/^(\d+)\.(\d+)\.(\d+)((?:[-.].+)?)$/u)
  if (match === null) return null
  const pre = match[4] !== undefined
  return { nums: [Number(match[1]), Number(match[2]), Number(match[3])], pre }
}

/** a новее b? Prerelease-суффиксы (‑rc, ‑beta) считаются старше чистой версии. */
function isNewer(a: string, b: string): boolean {
  const left = semver(a)
  const right = semver(b)
  if (left === null || right === null) return false
  for (let i = 0; i < 3; i += 1) {
    if (left.nums[i] !== right.nums[i]) return left.nums[i]! > right.nums[i]!
  }
  return left.pre && !right.pre ? false : !left.pre && right.pre
}

/**
 * Проверить последний релиз на GitHub.
 *
 * Любая сеть — не повод падать: ошибка превращается в `{ status: 'error' }` с
 * понятным текстом (лимиты API — 403/429 — описаны отдельно). Плагин при этом
 * продолжает работать.
 */
export async function checkRelease(signal: AbortSignal): Promise<UpdateResult> {
  try {
    const response = await fetch(API_URL, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      headers: {
        accept: 'application/vnd.github+json',
        'user-agent': 'sravni-ai-dsh-plugin',
      },
    })
    if (response.status === 403 || response.status === 429) {
      return { status: 'error', message: `GitHub ограничил запросы (HTTP ${response.status}) — попробуйте позже` }
    }
    if (response.status === 404) {
      return { status: 'error', message: 'Релизы на GitHub не найдены (нет ни одного релиза)' }
    }
    if (!response.ok) {
      return { status: 'error', message: `GitHub ответил HTTP ${response.status}` }
    }
    const entry = await response.json() as { tag_name?: unknown; html_url?: unknown; draft?: unknown } | null
    const tag = typeof entry?.tag_name === 'string' ? entry.tag_name : null
    if (tag === null) return { status: 'error', message: 'GitHub ответил без тега релиза' }
    const installed = currentVersion()
    if (!isNewer(tag, installed)) return { status: 'current', message: `Установлена актуальная версия ${installed}` }
    const url = typeof entry?.html_url === 'string' && entry.html_url !== '' ? entry.html_url : RELEASES_URL
    return { status: 'available', version: tag.replace(/^v/u, ''), url, message: `Доступна версия ${tag.replace(/^v/u, '')} (установлена ${installed})` }
  } catch (error) {
    if (signal.aborted) return { status: 'idle', message: '' }
    const reason = error instanceof Error ? error.message : String(error)
    // Типичные сетевые причины: connect timeout (undici), ECONNRESET/«Connection
    // was reset», ERR_NAME_NOT_RESOLVED. Часто это блокировка api.github.com на
    // сети провайдера — соединение до GitHub при этом живо. Подсказываем это.
    const network = /timeout|reset|econn|enotfound|not resolved|network|fetch failed/iu.test(reason)
    return {
      status: 'error',
      message: network
        ? 'GitHub недоступен: соединение сброшено или не отвечает (частая причина — блокировка api.github.com на сети; помогает VPN/прокси). Повторите позже.'
        : `GitHub недоступен: ${reason}`,
    }
  }
}
