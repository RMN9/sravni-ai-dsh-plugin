// Хостовый слой правки секций сжатия/очистки в cordis.patch.yml профиля.
//
// Правка YAML на диске — чистыми функциями из `cordis-patch.ts` (штатный
// yaml-сериализатор, комментарии и `!!js` сохраняются), с резервной копией
// `cordis.patch.yml.bak` и живой реконсиляцией через штатный app-boot:
// `readProfilePatches` + `reconcileProfilePatches` (тот же путь, которым
// `ctx.configEditor` применяет правки профиля). В profileContext есть
// `patchPath` — тот же файл, который читает `configEditor`.
// Если реконсиляция невозможно (нет app-boot/profileContext) или отклонена
// из-за перепривязки пакетов (`ResolutionRestartRequired`), файл остаётся
// корректным, а UI получает `restart: true` — «нужен перезапуск DSH».
import { existsSync } from 'node:fs'
import { copyFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { writeFileAtomic } from './atomic.ts'
import { applyCompactPatch, applyPrunerPatch, disableCompact, disablePruner, enableCompact, enablePruner, readCompactState, readPrunerState } from './cordis-patch.ts'
import type { CompactPatch, CompactState, PrunerPatch, PrunerState } from './cordis-patch.ts'

/** Что видно в YAML профиля — для UI (GET /api/sravni/state и ответы POST). */
export interface CompactionConfigView {
  compact: CompactConfigView
  pruner: PrunerConfigView
}

export interface CompactConfigView {
  enabled: boolean
  /** Выбранный движок; null — включены оба или ни одного. */
  engine: 'stock' | 'cheap' | null
  stock: {
    thresholdRatio: number
    retainRatio: number
    headroomTokens: number
    compactionRetries: number
    auto: boolean
  }
  thresholdTokens: number
  /** Доля окна нашего движка (0 — без автоматического сжатия). */
  thresholdRatio: number
  trigger: 'auto' | 'manual'
  /** Запись штатного движка в профиле. */
  stockRow: { present: boolean; enabled: boolean }
  /** Запись нашего движка в профиле. */
  cheapRow: { present: boolean; enabled: boolean }
}

export interface PrunerConfigView {
  enabled: boolean
  engine: 'stock' | 'ours' | null
  stock: { thresholdChars: number; headChars: number; tailChars: number }
  protectedTurns: number
  noOpGuard: boolean
  stockRow: { present: boolean; enabled: boolean }
  oursRow: { present: boolean; enabled: boolean }
}

export interface CordisConfigHostDeps {
  /** Лог. */
  log: (message: string) => void
}

/** Минимальная форма `profileContext` из app-boot (только поля, которые нужны). */
interface ProfileContextLike {
  dir: string
  patchPath: string
  installAnchor: string
  home: string
  overlayPaths: readonly string[]
  telemetryDisabledEnv: string | undefined
}

/** Правка секции «Компакт» из UI: `on` — главный чекбокс, остальное — поля тюнинга. */
export type CompactConfigPatch = { on?: boolean } & CompactPatch

/** Правка секции «Прюнер» из UI. */
export type PrunerConfigPatch = { on?: boolean } & PrunerPatch

/** Путь к cordis.patch.yml профиля (из profileContext, иначе профиль desktop). */
export function profilePatchPath(ctx: Context): string | undefined {
  const profile = (ctx as unknown as { get?: (name: string) => { patchPath?: string; dir?: string } | undefined }).get?.('profileContext')
  if (profile?.patchPath !== undefined) return profile.patchPath
  if (profile?.dir !== undefined) return join(profile.dir, 'cordis.patch.yml')
  return undefined
}

/** Прочитать состояние секций из YAML; при отсутствии файла — выключенные секции. */
export async function readConfigView(patchPath: string | undefined): Promise<CompactionConfigView> {
  let text = ''
  if (patchPath !== undefined) {
    try {
      text = await readFile(patchPath, 'utf8')
    } catch {
      text = ''
    }
  }
  return { compact: toCompactView(readCompactState(text)), pruner: toPrunerView(readPrunerState(text)) }
}

function toCompactView(state: CompactState): CompactConfigView {
  return {
    enabled: state.enabled,
    engine: state.engine,
    stock: state.stock,
    thresholdTokens: state.thresholdTokens,
    thresholdRatio: state.thresholdRatio,
    trigger: state.trigger,
    stockRow: { present: state.stockRow.present, enabled: state.stockRow.enabled },
    cheapRow: { present: state.cheapRow.present, enabled: state.cheapRow.enabled },
  }
}

function toPrunerView(state: PrunerState): PrunerConfigView {
  return {
    enabled: state.enabled,
    engine: state.engine,
    stock: state.stock,
    protectedTurns: state.protectedTurns,
    noOpGuard: state.noOpGuard,
    stockRow: { present: state.stockRow.present, enabled: state.stockRow.enabled },
    oursRow: { present: state.oursRow.present, enabled: state.oursRow.enabled },
  }
}

/** Результат правки: новый снимок секций, признак перезапуска и путь к .bak. */
export interface CompactionConfigResult {
  view: CompactionConfigView
  restart: boolean
  changed: boolean
  backup: string | null
}

/**
 * Применить правку секции «Компакт» к `cordis.patch.yml`.
 *
 * `on: true` — главный чекбокс: вставляет дефолтную конфигурацию, если записей
 * нет (штатный движок), и включает уже настроенный движок, если он есть.
 * `on: false` — отключает оба движка (записи остаются с `disabled: true`,
 * их настройки сохраняются для следующего включения).
 */
export async function applyCompactConfig(
  ctx: Context,
  patch: CompactConfigPatch,
  deps: CordisConfigHostDeps,
): Promise<CompactionConfigResult> {
  const patchPath = profilePatchPath(ctx)
  if (patchPath === undefined) throw new Error('не найден cordis.patch.yml профиля (нет profileContext)')
  const before = await readCurrentText(patchPath)
  let result: { text: string; changed: boolean }
  if (patch.on === true) {
    // Главный чекбокс: если ни одна запись не включена — вставляем/включаем
    // дефолтную конфигурацию; если уже включена — ничего не меняем.
    result = enableCompact(before)
    // Вместе с включением пришли и параметры — применяем их к файлу.
    const rest = stripOn(patch)
    if (hasCompactOptions(rest)) result = applyCompactPatch(result.text, rest)
  } else if (patch.on === false) {
    result = disableCompact(before)
  } else {
    result = applyCompactPatch(before, patch)
  }
  return commit(ctx, patchPath, before, result.text, result.changed, deps)
}

/** Применить правку секции «Прюнер» к `cordis.patch.yml`. */
export async function applyPrunerConfig(
  ctx: Context,
  patch: PrunerConfigPatch,
  deps: CordisConfigHostDeps,
): Promise<CompactionConfigResult> {
  const patchPath = profilePatchPath(ctx)
  if (patchPath === undefined) throw new Error('не найден cordis.patch.yml профиля (нет profileContext)')
  const before = await readCurrentText(patchPath)
  let result: { text: string; changed: boolean }
  if (patch.on === true) {
    result = enablePruner(before)
    const rest = stripOn(patch)
    if (hasPrunerOptions(rest)) result = applyPrunerPatch(result.text, rest)
  } else if (patch.on === false) {
    result = disablePruner(before)
  } else {
    result = applyPrunerPatch(before, patch)
  }
  return commit(ctx, patchPath, before, result.text, result.changed, deps)
}

function stripOn<T extends { on?: boolean }>(patch: T): Omit<T, 'on'> {
  const rest = { ...patch }
  delete (rest as { on?: boolean }).on
  return rest
}

function hasCompactOptions(patch: Omit<CompactPatch, 'on'>): boolean {
  return patch.engine !== undefined || patch.stock !== undefined
    || patch.thresholdTokens !== undefined || patch.thresholdRatio !== undefined || patch.trigger !== undefined
}

function hasPrunerOptions(patch: Omit<PrunerPatch, 'on'>): boolean {
  return patch.engine !== undefined || patch.stock !== undefined
    || patch.protectedTurns !== undefined || patch.noOpGuard !== undefined
}

async function readCurrentText(patchPath: string): Promise<string> {
  try {
    return await readFile(patchPath, 'utf8')
  } catch {
    return '[]\n'
  }
}

/**
 * Записать новый текст профиля с резервной копией и перезагрузить дерево.
 *
 * Порядок как в штатном `configEditor`: атомарная запись, реконсиляция через
 * `reconcileProfilePatches`, при ошибке — откат к прежнему тексту. Если
 * реконсиляция невозможна/отложена (нужен перезапуск), файл остаётся новым и
 * корректным, а результат несёт `restart: true` — UI покажет уведомление.
 */
async function commit(
  ctx: Context,
  patchPath: string,
  before: string,
  after: string,
  changed: boolean,
  deps: CordisConfigHostDeps,
): Promise<CompactionConfigResult> {
  const view = async (): Promise<CompactionConfigView> => readConfigView(patchPath)
  if (!changed) return { view: await view(), restart: false, changed: false, backup: null }
  // Резервная копия — только если она ещё не сделана для этого файла: в
  // `cordis.patch.yml.bak` хранится исходное состояние до серии правок.
  const backupPath = `${patchPath}.bak`
  let backup: string | null = null
  if (!existsSync(backupPath) && existsSync(patchPath)) {
    await copyFile(patchPath, backupPath)
    backup = backupPath
  }
  await writeFileAtomic(patchPath, after)
  const reconciled = await reconcile(ctx, deps)
  if (!reconciled.ok) {
    // Файл не должен остаться в нерабочем виде: возвращаем прежний текст.
    await writeFileAtomic(patchPath, before)
    throw new Error(`конфигурация сжатия не применена: ${reconciled.message}`)
  }
  return { view: await view(), restart: reconciled.restart, changed: true, backup }
}

async function reconcile(ctx: Context, deps: CordisConfigHostDeps): Promise<{ ok: true; restart: boolean } | { ok: false; message: string }> {
  const profile = (ctx as unknown as { get?: (name: string) => ProfileContextLike | undefined }).get?.('profileContext')
  if (profile === undefined) {
    deps.log('profileContext отсутствует: cordis.patch.yml изменён, для применения нужен перезапуск DSH')
    return { ok: true, restart: true }
  }
  try {
    // Живая перезагрузка — через штатный app-boot: его имя резолвится
    // рантаймом DSH, а не нашим package.json, поэтому импорт динамический
    // (и не ломает typecheck без установленного app-boot).
    const bootModule = '@deepseek-ai/dsh-app-boot'
    const boot = await import(/* @vite-ignore */ bootModule) as {
      reconcileProfilePatches?: (ctx: unknown, patches: unknown[], binName: string) => Promise<string[]>
      readProfilePatches?: (binName: string, profile: ProfileContextLike) => unknown[]
    }
    if (typeof boot.reconcileProfilePatches !== 'function' || typeof boot.readProfilePatches !== 'function') {
      deps.log('app-boot не экспортирует readProfilePatches/reconcileProfilePatches: для применения нужен перезапуск DSH')
      return { ok: true, restart: true }
    }
    const patches = boot.readProfilePatches('dsh', profile)
    // app-boot запоминает корневой Include в WeakMap по КОРНЕВОМУ контексту
    // (boot() кладёт туда `ctx` приложения). Наш `ctx` — дочерний контекст
    // плагина, и по нему запись не находится:
    // «profile reload requires the root Include entry». Поэтому берём корень.
    const root = (ctx as unknown as { [Context.root]?: unknown })[Context.root] ?? ctx
    const warnings = await boot.reconcileProfilePatches(root, patches, 'dsh')
    if (warnings.length > 0) deps.log(`cordis.patch.yml: ${warnings.join('; ')}`)
    return { ok: true, restart: false }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    // Живая перезагрузка невозможна, но файл корректен — изменение
    // применится при следующем запуске DSH.
    if (/requires a process restart|package-moved|restart required/iu.test(message)) {
      deps.log(`cordis.patch.yml: изменение применится после перезапуска DSH (${message})`)
      return { ok: true, restart: true }
    }
    return { ok: false, message }
  }
}
