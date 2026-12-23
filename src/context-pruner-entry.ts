/**
 * Наш прюнер контекста как отдельная запись профиля
 * (`@sravni-ai/dsh-plugin/context-pruner`).
 *
 * Включается/выключается в `cordis.patch.yml` профиля (секция «Прюнер» в
 * настройках Sravni-AI): запись `context-pruner` с `config`:
 *
 * ```yaml
 * - id: context-pruner
 *   name: '@sravni-ai/dsh-plugin/context-pruner'
 *   config:
 *     protectedTurns: 1
 *     noOpGuard: true
 * ```
 *
 * Если записи нет или она `disabled: true` — прюнер не работает: основной
 * плагин (`src/index.ts`) не подвешивает `agent/pre-step` прюнера без этой
 * записи. Так переключатель «Штатный / Наш» в настройках реально меняет
 * движок, а не только пишет YAML.
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-compaction'
import type {} from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-token-meter'
import { attachContextPruner } from './context-pruner-host.ts'
import type { ContextPrunerConfig } from './context-pruner-host.ts'
import { getPrunerRuntimeHooks } from './pruner-runtime.ts'

export const name = 'llm-sravni-ai-context-pruner'

/**
 * Нужен только `llm`: события `agent/pre-step` объявляются в глобальном
 * контексте (как у штатного `compaction-basic`), отдельные сервисы для их
 * прослушивания не требуются.
 */
export const inject = ['llm']

/**
 * Поля конфигурации из `cordis.patch.yml`. Схему не объявляем: запись
 * правится через YAML (см. `src/cordis-patch.ts`), значения валидируются
 * здесь же.
 */
export interface Config {
  /** Сколько последних раундов не трогать. */
  protectedTurns?: number
  /** Детектор «вечной отладки» (директива после N раундов без правок). */
  noOpGuard?: boolean
  /** Частота очистки: auto (по тарифу), batch, every-turn, off. */
  mode?: 'auto' | 'batch' | 'every-turn' | 'off'
  /** Заготовка: резать большие одиночные выводы до головы и хвоста. */
  trimBigOutputs?: boolean
}

function toConfig(raw: Config | undefined): ContextPrunerConfig {
  const protectedTurns = typeof raw?.protectedTurns === 'number' && Number.isFinite(raw.protectedTurns) && raw.protectedTurns >= 0
    ? Math.floor(raw.protectedTurns)
    : 1
  return {
    mode: raw?.mode === 'batch' || raw?.mode === 'every-turn' || raw?.mode === 'off' ? raw.mode : 'auto',
    protectedTurns,
    minChars: 120,
    keepLastErrors: 1,
    thresholdRatio: 0.7,
    thresholdTokens: 0,
    noOpRounds: 3,
    // Детектор «вечной отладки» строго выключен, пока его не включат явно:
    // без ключа в конфиге сообщение прюнера не добавляется.
    noOpGuard: raw?.noOpGuard === true,
    trimBigOutputs: raw?.trimBigOutputs === true,
  }
}

/** Зарегистрировать наш прюнер на сессиях агента. */
export function apply(ctx: Context, rawConfig?: Config): void {
  const cfg = toConfig(rawConfig)
  // Регистрируется через effect: при выключении/перезагрузке записи
  // слушатель снимается, и очистка действительно останавливается.
  ctx.effect(() => attachContextPruner(ctx, {
    config: () => cfg,
    pricesOf: (provider, model) => getPrunerRuntimeHooks().pricesOf(provider, model),
    contextWindowOf: (model) => getPrunerRuntimeHooks().contextWindowOf(model),
    tokenMeter: () => getPrunerRuntimeHooks().tokenMeter(),
    cacheObserved: (session) => getPrunerRuntimeHooks().cacheObserved(session),
    log: (message) => { ctx.logger.info(`[dsh-plugin-sravni-ai] ${message}`) },
  }), 'sravni-ai: context-pruner')
}
