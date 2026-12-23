/**
 * Детерминированный CompactionEngine Sravni-AI — отдельная точка входа для
 * cordis-группы `compaction` профиля (`@sravni-ai/dsh-plugin/compaction`).
 *
 * Регистрирует сервис `ctx.compaction` вместо `dsh-compaction-basic` (тот в
 * профиле получает `disabled: true`). Сжатие истории — без вызова LLM:
 * старые поверхностные узлы заменяются одной сводкой-заметкой с соблюдением
 * инвариантов 0.3 (сбалансированные по парам tool-call/tool-result границы,
 * журнал как источник правды, защита системного узла 0).
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-compaction'
import { CheapCompactionEngine } from './cheap-compaction.ts'
import { attachCompactionTriggers } from './compaction-triggers.ts'
import { traceCompaction } from './compaction-trace.ts'

export const name = 'llm-sravni-ai-compaction'

/** Движку нужны `llm` (резолв окна контекста) и `tokenMeter` (ценники). */
export const inject = ['llm', 'tokenMeter']

/**
 * Параметры движка из `cordis.patch.yml` (секция «Компакт» / тюнинг нашего
 * движка): порог в токенах (`thresholdTokens`, 0 — по доле окна), доля окна
 * (`thresholdRatio`, 0 — без автоматического сжатия) и режим срабатывания
 * (`trigger`: auto — по порогу, manual — только `/compact`).
 */
export interface Config {
  thresholdTokens?: number
  thresholdRatio?: number
  trigger?: 'auto' | 'manual'
}

export function apply(ctx: Context, config?: Config): void {
  traceCompaction('apply', { trigger: config?.trigger ?? null, thresholdRatio: config?.thresholdRatio ?? null, thresholdTokens: config?.thresholdTokens ?? null })
  const engine = new CheapCompactionEngine(ctx)
  if (typeof config?.thresholdTokens === 'number' && Number.isFinite(config.thresholdTokens) && config.thresholdTokens > 0) {
    engine.thresholdTokens = Math.floor(config.thresholdTokens)
  }
  if (typeof config?.thresholdRatio === 'number' && Number.isFinite(config.thresholdRatio)) {
    // 0 — формально активен, но без автоматического сжатия (порог 0 → пропуск).
    engine.thresholdRatio = Math.min(1, Math.max(0, config.thresholdRatio))
  }
  if (config?.trigger === 'manual') engine.trigger = 'manual'
  // Авто-триггеры (как у штатного движка): `compactIfNeeded` сам себя не
  // вызывает. Без них порог никогда не срабатывает — только ручной `/compact`.
  if (engine.trigger === 'auto') {
    traceCompaction('apply: attaching triggers')
    ctx.effect(() => attachCompactionTriggers(ctx, {
      engine,
      log: (message) => { ctx.logger.info(`[dsh-plugin-sravni-ai] ${message}`) },
    }), 'sravni-ai: compaction triggers')
  }
}
