// Проверка пакета перед публикацией и доверенной публикацией (OIDC).
//
//   node scripts/check-publish.mjs            # локально
//   node scripts/check-publish.mjs --json     # машиночитаемо (для workflow)
//
// Что проверяет:
//   1. манифест годится для npm: имя, версия (семвер), `private` нет, `engines.dsh`
//      покрывает линейку 0.3.x, `publishConfig.access: public`, `files` — allowlist;
//   2. в `files` не попадает мусор (`*.bak`, `.guard-test`, временные файлы) —
//      так в релиз v0.8.0 попал `README.md.bak-dsh03`;
//   3. `lib/index.js` и `lib/client.js` собраны и несут текущую версию;
//   4. диапазон `engines.dsh` актуален: проверка через `check-dsh-release.mjs`
//      (если сеть до api.github.com недоступна — предупреждение, не ошибка).
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = fileURLToPath(new URL('..', import.meta.url))
const json = process.argv.includes('--json')
const problems = []
const notes = []

const pkg = JSON.parse(readFileSync(join(here, 'package.json'), 'utf8'))
const semver = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u

if (typeof pkg.name !== 'string' || !pkg.name.startsWith('@')) problems.push('имя пакета должно быть scoped (@sravni-ai/…)')
if (!semver.test(String(pkg.version ?? ''))) problems.push(`версия не семвер: ${pkg.version}`)
if (pkg.private === true) problems.push('в манифесте стоит "private": true — npm не опубликует пакет')
if (pkg.publishConfig?.access !== 'public') problems.push('publishConfig.access должен быть public для scoped-пакета')

const engines = String(pkg.engines?.dsh ?? '')
if (!/>=\s*0\.3\.0/u.test(engines)) problems.push(`engines.dsh не покрывает 0.3.x: "${engines}"`)
if (/<\s*0\.4\.0/u.test(engines) === false) notes.push(`верхний потолок engines.dsh не 0.4: "${engines}"`)

// `files` — allowlist: в архив попадает только перечисленное.
const files = Array.isArray(pkg.files) ? pkg.files : []
if (files.length === 0) problems.push('нет списка "files" — в пакет попадёт всё подряд')
for (const required of ['lib', 'cordis.patch.yml', 'icon.svg', 'locale', 'README.md']) {
  if (!files.includes(required)) problems.push(`в "files" нет ${required}`)
}

// Мусор рядом с исходниками попадёт в архив, если матчится по `files`.
const junk = /\.(?:bak|tmp|orig|rej)$|^\.guard-test$/u
for (const name of files) {
  const path = join(here, name)
  if (!existsSync(path)) { problems.push(`файла из "files" нет на диске: ${name}`); continue }
  if (statSync(path).isDirectory()) {
    const walk = (dir) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (junk.test(entry.name)) problems.push(`в архив попадёт мусор: ${relative(here, join(dir, entry.name))}`)
        else if (entry.isDirectory()) walk(join(dir, entry.name))
      }
    }
    walk(path)
  } else if (junk.test(name)) {
    problems.push(`в архив попадёт мусор: ${name}`)
  }
}

for (const entry of ['lib/index.js', 'lib/client.js']) {
  const path = join(here, entry)
  if (!existsSync(path)) { problems.push(`не собрано: ${entry} (нужен pnpm run build)`); continue }
  const text = readFileSync(path, 'utf8')
  if (text.length < 10_000) problems.push(`${entry} подозрительно мал (${text.length} байт)`)
}
const indexText = existsSync(join(here, 'lib/index.js')) ? readFileSync(join(here, 'lib/index.js'), 'utf8') : ''
// Версия попадает в бандл через `FALLBACK_VERSION` (update.ts): проверяем, что
// она совпадает с манифестом, иначе «Обновить» сравнивает разные значения.
if (indexText !== '' && !indexText.includes(`'${pkg.version}'`) && !indexText.includes(`"${pkg.version}"`)) {
  problems.push(`FALLBACK_VERSION в lib/index.js не равна версии манифеста ${pkg.version} — пересоберите после смены версии`)
}

// Актуальность диапазона harness: `checkRange` импортируется без сети.
try {
  const { checkRange } = await import('./check-dsh-release.mjs')
  // Тег последнего релиза harness берём из сети, но отсутствие сети — не ошибка публикации.
  try {
    const response = await fetch('https://api.github.com/repos/deepseek-ai/deepseek-harness/releases?per_page=5', {
      headers: { 'user-agent': 'sravni-ai-dsh-plugin', accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(8_000),
    })
    const entries = await response.json()
    const tag = (Array.isArray(entries) ? entries : []).find(item => item?.draft === false)?.tag_name
    if (typeof tag === 'string') checkRange(tag)
    else notes.push('не удалось прочитать последний релиз harness')
  } catch {
    notes.push('api.github.com недоступен — диапазон engines.dsh не сверен с последним harness')
  }
} catch (error) {
  notes.push(`проверка диапазона недоступна: ${error instanceof Error ? error.message : String(error)}`)
}

const result = { ok: problems.length === 0, version: pkg.version, engines, problems, notes }
if (json) {
  console.log(JSON.stringify(result, null, 2))
} else {
  console.log(`пакет ${pkg.name}@${pkg.version}`)
  console.log(`engines.dsh: ${engines}`)
  for (const note of notes) console.log(`— ${note}`)
  for (const problem of problems) console.error(`✗ ${problem}`)
  console.log(problems.length === 0 ? '\nпубликация разрешена' : `\n${problems.length} проблем(ы)`)
}
process.exit(result.ok ? 0 : 1)
