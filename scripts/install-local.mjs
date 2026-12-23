#!/usr/bin/env node
/**
 * Локальная переустановка плагина в профиль desktop для отладки.
 *
 *   node scripts/install-local.mjs [--version X]
 *
 * Что делает:
 *   1. Собирает `lib/` (tsdown) — если не передан --no-build.
 *   2. Пакует tarball через runtime pnpm (`pnpm pack`) в %TEMP% под именем
 *      `sravni-<version>-local.tgz`.
 *   3. Прописывает этот tarball в `~/.dsh/profiles/desktop/package.json` и
 *      выполняет `pnpm install` в профиле.
 *   4. Проверяет, что `package.json` профиля читается нативным `JSON.parse` и
 *      не начинается с UTF-8 BOM (\uFEFF). Именно BOM, попавший сюда
 *      PowerShell'ом (`Set-Content`/`Out-File`, PS 5.1 «UTF8»), роняет
 *      Harness на старте: readProfileManifest → JSON.parse.
 *
 * ВАЖНО: package.json профиля пишется через fs.writeFileSync с явной
 * кодировкой 'utf8' (Node НЕ добавляет BOM). Никогда не перезаписывайте его
 * из PowerShell без -Encoding utf8NoBOM / WriteAllText с UTF8Encoding($false).
 */
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = fileURLToPath(new URL('..', import.meta.url)).replace(/[\\/]$/, '')
const profileDir = join(process.env.USERPROFILE ?? process.env.HOME ?? '', '.dsh', 'profiles', 'desktop')
const profileManifest = join(profileDir, 'package.json')

const DSH_RUNTIME_NODE = join(process.env.USERPROFILE ?? '', '.dsh', 'dsh-runtimes', 'dsh-primary-runtime', 'dependencies', 'node', 'bin', 'node.exe')
const DSH_RUNTIME_PNPM = join(process.env.USERPROFILE ?? '', '.dsh', 'dsh-runtimes', 'dsh-primary-runtime', 'dependencies', 'pnpm', 'bin', 'pnpm.cjs')

const args = process.argv.slice(2)
const flag = (name) => args.includes(name)
const valueOf = (name, fallback) => {
  const i = args.indexOf(name)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}

const node = existsSync(DSH_RUNTIME_NODE) ? DSH_RUNTIME_NODE : process.execPath
const pnpm = existsSync(DSH_RUNTIME_PNPM) ? DSH_RUNTIME_PNPM : null
const pkg = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'))
const version = valueOf('--version', pkg.version)
const tgzName = `sravni-${version}-local.tgz`
const tgzPath = join(tmpdir(), tgzName)

const run = (label, command, commandArgs, options = {}) => {
  process.stdout.write(`\n[install-local] ${label}\n`)
  execFileSync(command, commandArgs, { stdio: 'inherit', ...options })
}

if (!flag('--no-build')) {
  run('build', node, [join(repo, 'node_modules', 'tsdown', 'dist', 'run.mjs')], { cwd: repo })
}

if (!pnpm) {
  console.error('[install-local] не найден pnpm runtime:', DSH_RUNTIME_PNPM)
  process.exit(1)
}

// pnpm pack выкладывает <name>-<version>.tgz (без «local»).
run('pack', node, [pnpm, 'pack', '--pack-destination', tmpdir()], { cwd: repo })
const packed = join(tmpdir(), `sravni-ai-dsh-plugin-${version}.tgz`)
if (!existsSync(packed)) {
  console.error('[install-local] tarball не создан:', packed)
  process.exit(1)
}
copyFileSync(packed, tgzPath)

// Запись package.json профиля: только UTF-8 БЕЗ BOM (Node).
const depSpec = `file:${tgzPath.replaceAll('\\', '/')}`
const manifest = JSON.parse(readFileSync(profileManifest, 'utf8'))
manifest.dependencies = manifest.dependencies ?? {}
manifest.dependencies['@sravni-ai/dsh-plugin'] = depSpec
writeFileSync(profileManifest, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')

// Проверка, что манифест читается нативным JSON.parse и не начинается с BOM.
const first = readFileSync(profileManifest, 'utf8')
if (first.charCodeAt(0) === 0xFEFF) {
  console.error('[install-local] ERROR: package.json профиля начинается с BOM — Harness упадёт на старте')
  process.exit(1)
}
JSON.parse(first)

run('pnpm install (профиль)', node, [pnpm, 'install', '--dir', profileDir], { cwd: profileDir })

// Итоговая проверка того, что установилось.
const installed = join(profileDir, 'node_modules', '@sravni-ai', 'dsh-plugin', 'package.json')
if (existsSync(installed)) {
  const installedPkg = JSON.parse(readFileSync(installed, 'utf8'))
  console.log(`\n[install-local] установлено: @sravni-ai/dsh-plugin ${installedPkg.version} -> ${installed}`)
} else {
  console.log('\n[install-local] предупреждение: установленная копия package.json не найдена:', installed)
}

console.log(`\n[install-local] готово. Перезапустите DeepSeek Harness, чтобы применилась новая сборка.`)
