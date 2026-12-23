// Трассировка решений авто-компакта в файл ($DSH_HOME/sravni-ai/auto-compact.log).
//
// Штатный логгер DSH в desktop-приложении не сохраняется на диск, и понять,
// на каком условии остановился авто-компакт, по нему нельзя. Пишем короткие
// строки JSONL — файл маленький, только диагностика, без содержимого сессии.
import { appendFileSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

function tracePath(): string {
  const home = process.env['DSH_HOME'] ?? join(homedir(), '.dsh')
  return join(home, 'sravni-ai', 'auto-compact.log')
}

/** Записать событие авто-компакта (не бросает: диагностика не должна ломать ход). */
export function traceCompaction(kind: string, data: Record<string, unknown> = {}): void {
  try {
    const path = tracePath()
    mkdirSync(join(path, '..'), { recursive: true })
    appendFileSync(path, `${JSON.stringify({ at: new Date().toISOString(), kind, ...data })}\n`)
  } catch { /* диагностика не критична */ }
}
