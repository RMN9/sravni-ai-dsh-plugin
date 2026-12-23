// Расход в рублях по сессиям harness: токены каждого вызова маршрутов sravni ×
// цены офферов sravni-ai.ru для фактически использованного агрегатора/провайдера.
// Это оценка (биллинг агрегатора — в его кабинете). Хранится в $DSH_HOME/sravni-ai/spend.json.
import { readFile } from 'node:fs/promises'
import { writeFileAtomic } from './atomic.ts'

export interface TokenTotals {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  /** Скрытые размышления модели; в старых записях отсутствует. */
  reasoning?: number
}

/** Один вызов модели внутри хода: из него собирается «снежный ком». */
export interface StepRecord {
  at: number
  model: string
  agg?: string
  /** Апстрим, если его удалось узнать из истории генераций. */
  provider?: string
  input: number
  cacheRead: number
  output: number
  rub: number
}

/** Сводка текущего хода (от ответа пользователю до ответа). */
export interface TurnSummary {
  /** Сколько вызовов модели было в ходе. */
  calls: number
  /** Суммарная стоимость хода, ₽. */
  rub: number
  /** Вход на первом вызове хода (контекст в начале). */
  inputStart: number
  /** Вход на последнем вызове (контекст сейчас). */
  inputLast: number
  /** Стоимость каждого вызова по порядку — для спарклайна. */
  rubs: number[]
  /** Стоимость последнего и предыдущего вызова: проекция «ещё один шаг». */
  lastRub: number
  prevRub: number | null
}

export interface SessionSpend {
  rub: number
  calls: number
  tokens: TokenTotals
  /** Расход и разбивка последнего вызова: видно размер запроса и долю кэша. */
  last?: {
    rub: number
    input: number
    cacheRead: number
    cacheWrite: number
    output: number
    reasoning: number
    /** Провайдер сообщил поле рассуждений; false — показываем «—», а не 0. */
    reasoningReported?: boolean
    at: number
  }
  /** Последние вызовы (кольцевой буфер) — из них считается ход. */
  steps?: StepRecord[]
  /** Последний известный апстрим (из истории генераций Polza). */
  lastProvider?: string
  /** Смена апстрима: с какого на какой и когда. */
  providerChange?: { from: string; to: string; at: number }
  /** Расход последнего вызова. */
  lastRub: number
  lastModel: string | null
  /**
   * Агрегатор последнего вызова (`polza`/`routerai`). Нужен, чтобы не
   * показывать «факт Polza» в сессии, работавшей через RouterAI.
   */
  lastAgg?: string
  /** Вызовы без цены в офферах: их токены не оценены. */
  unpriced: number
  updatedAt: number
  /** Разбивка по моделям (ключ — модель каталога). */
  models?: Record<string, { calls: number; rub: number }>
  /**
   * Экономия от наших модулей сжатия/очистки: счётчики за сессию (живут в
   * состоянии сессии, как calls/tokens/rub).
   */
  savings?: Savings
}

/** Сэкономленное нашим компактом и прюнером за сессию. */
export interface Savings {
  /** custom-compact: сэкономленные токены (tokensBefore + 1500 на срабатывание). */
  compactTokens: number
  /** custom-compact: стоимость предотвращённых вызовов по тарифу модели, ₽. */
  compactRub: number
  /** custom-pruner: токены, скрытые плейсхолдерами в текущем окне (по ходам). */
  prunerTokens: number
  /** custom-pruner: стоимость скрытых токенов по эффективной ставке входа, ₽. */
  prunerRub: number
}

export const EMPTY_SAVINGS: Savings = { compactTokens: 0, compactRub: 0, prunerTokens: 0, prunerRub: 0 }

/**
 * Замена оценки последнего вызова фактическим списанием провайдера.
 *
 * Нужна, когда агрегатор выбрал другой апстрим внутри себя (фолбек) или
 * посчитал кэш иначе: наша оценка по тарифу каталога в такой момент врёт.
 * Принимаем только «свежую» генерацию той же модели и один раз на её id.
 */
export interface FactCorrection {
  /** Идентификатор генерации; null — коррекцию не применяем (нет защиты от повтора). */
  id: string | null
  costRub: number
  /** Время генерации, мс. */
  at: number
  /** Модель и агрегатор для сверки с последним вызовом сессии. */
  model: string
  agg: string
  /** Апстрим, который реально обслужил запрос (из истории Polza). */
  provider?: string | null
}

/** Доля входа, прочитанного из кэша. */
export function cacheHitRate(tokens: TokenTotals): number | null {
  const prompt = tokens.input + tokens.cacheRead + tokens.cacheWrite
  return prompt === 0 ? null : tokens.cacheRead / prompt
}

export interface UsageLike {
  inputTokens?: number
  outputTokens?: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
  /** Нативное поле харнесса 0.3.x: скрытые размышления модели. */
  reasoningTokens?: number
}

function tokenNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

export class SpendLedger {
  private sessions = new Map<string, SessionSpend>()
  private timer: ReturnType<typeof setTimeout> | undefined
  /** Идентификаторы генераций, чья стоимость уже применена к журналу. */
  private readonly appliedFacts = new Set<string>()
  /** Кто применил каждый факт: чтобы сброс сессии снимал только её следы. */
  private readonly factSessions = new Map<string, string>()

  constructor(private readonly path: string, private readonly onError: (error: unknown) => void) {}

  async load(): Promise<void> {
    try {
      const raw = JSON.parse(await readFile(this.path, 'utf8')) as Record<string, SessionSpend>
      this.sessions = new Map(Object.entries(raw))
    } catch { /* пусто */ }
  }

  get(sessionId: string): SessionSpend | undefined {
    return this.sessions.get(sessionId)
  }

  /**
   * Сбросить накопленные показания сессии, не трогая историю разговора.
   *
   * Сессия может жить несколько дней (к ней подключаются разные агенты,
   * харнесс её компактизирует), поэтому «вчерашние» rub/calls/tokens должны
   * обнуляться по решению человека. Заодно снимаем факты Polza этой сессии:
   * иначе после сброса стартая генерация не даст заменить оценку первого
   * нового вызова. Журнал сессии и файлы Harness не изменяются.
   */
  reset(sessionId: string): void {
    for (const [id, sid] of this.factSessions) {
      if (sid === sessionId) {
        this.appliedFacts.delete(id)
        this.factSessions.delete(id)
      }
    }
    this.sessions.delete(sessionId)
    this.scheduleSave()
  }

  /**
   * Учесть сэкономленное нашим компактом (срабатывание): `tokens` —
   * `tokensBefore + 1500`, `rub` — стоимость предотвращённого вызова по
   * текущему тарифу модели.
   */
  addCompactSaving(sessionId: string, tokens: number, rub: number): void {
    this.addSaving(sessionId, 'compactTokens', 'compactRub', tokens, rub)
  }

  /**
   * Учесть токены, скрытые нашим прюнером в текущем окне (на каждом ходе):
   * добавляем объём и его стоимость по эффективной ставке входа.
   */
  addPrunerSaving(sessionId: string, tokens: number, rub: number): void {
    this.addSaving(sessionId, 'prunerTokens', 'prunerRub', tokens, rub)
  }

  private addSaving(sessionId: string, tokensKey: keyof Savings, rubKey: keyof Savings, tokens: number, rub: number): void {
    if (!Number.isFinite(tokens) || tokens <= 0) return
    const current = this.sessions.get(sessionId) ?? {
      rub: 0, calls: 0, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, lastRub: 0, lastModel: null, unpriced: 0, updatedAt: 0,
    }
    const savings: Savings = { ...EMPTY_SAVINGS, ...current.savings }
    savings[tokensKey] += tokens
    savings[rubKey] += Number.isFinite(rub) && rub > 0 ? rub : 0
    const next: SessionSpend = { ...current, savings, updatedAt: Date.now() }
    this.sessions.delete(sessionId)
    this.sessions.set(sessionId, next)
    this.scheduleSave()
  }

  /**
   * Сводка текущего хода: последние вызовы без длинных пауз.
   *
   * Harness не отдаёт нам границы хода как событие (снаружи доступно только
   * `agent/turn-stopping`), поэтому ход считаем по «плотности» вызовов: всё,
   * что шло подряд без пауз длиннее `gapMs`, — один ход. Для агентской петли
   * это точнее, чем кажется: между вызовами внутри хода пауза — секунды.
   * @param sessionId - сессия.
   * @param gapMs - пауза, после которой начинается новый ход.
   */
  turnSummary(sessionId: string, gapMs = 90_000): TurnSummary {
    const steps = this.sessions.get(sessionId)?.steps ?? []
    if (steps.length === 0) {
      return { calls: 0, rub: 0, inputStart: 0, inputLast: 0, rubs: [], lastRub: 0, prevRub: null }
    }
    let from = steps.length - 1
    while (from > 0 && steps[from]!.at - steps[from - 1]!.at <= gapMs) from -= 1
    const turn = steps.slice(from)
    const rubs = turn.map(step => step.rub)
    const first = turn[0]!
    const lastStep = turn[turn.length - 1]!
    return {
      calls: turn.length,
      rub: rubs.reduce((sum, value) => sum + value, 0),
      inputStart: first.input + first.cacheRead,
      inputLast: lastStep.input + lastStep.cacheRead,
      rubs,
      lastRub: lastStep.rub,
      prevRub: turn.length > 1 ? turn[turn.length - 2]!.rub : null,
    }
  }

  /**
   * Заменить оценку последнего вызова фактической стоимостью из истории Polza.
   *
   * Условия (защита от чужих цифр): та же модель и агрегатор, генерация не
   * старше «последнего вызова + 3 минуты», и её id ещё не применялся — иначе
   * опрос истории каждые несколько секунд утраивал бы корректировку.
   * @returns применена ли коррекция.
   */
  applyFact(sessionId: string, fact: FactCorrection): boolean {
    if (fact.id === null || !Number.isFinite(fact.costRub)) return false
    const current = this.sessions.get(sessionId)
    if (current === undefined || current.last === undefined) return false
    if (current.lastAgg !== fact.agg || current.lastModel !== fact.model) return false
    if (Math.abs(current.last.at - fact.at) > 180_000) return false
    if (this.appliedFacts.has(fact.id)) return false
    this.appliedFacts.add(fact.id)
    this.factSessions.set(fact.id, sessionId)
    while (this.appliedFacts.size > 1000) {
      const oldest = this.appliedFacts.values().next().value
      if (oldest === undefined) break
      this.appliedFacts.delete(oldest)
      this.factSessions.delete(oldest)
    }
    const delta = fact.costRub - current.last.rub
    const share = current.models?.[fact.model]
    const provider = fact.provider ?? current.lastProvider
    const steps = current.steps
    const next: SessionSpend = {
      ...current,
      rub: current.rub + delta,
      lastRub: fact.costRub,
      last: { ...current.last, rub: fact.costRub },
      ...provider === undefined ? {} : { lastProvider: provider },
      // Смена апстрима внутри агрегатора: показываем пользователю, что дальше
      // первый шаг платит «холодный» кэш у нового провайдера.
      ...provider !== undefined && current.lastProvider !== undefined && current.lastProvider !== provider
        ? { providerChange: { from: current.lastProvider, to: provider, at: fact.at } }
        : {},
      // Последний шаг задним числом уточняем фактом: провайдер и стоимость.
      ...steps === undefined ? {} : {
        steps: steps.map((step, index) => index === steps.length - 1
          ? { ...step, ...provider === undefined ? {} : { provider }, rub: fact.costRub }
          : step),
      },
      updatedAt: Date.now(),
      ...share === undefined ? {} : {
        models: { ...current.models, [fact.model]: { calls: share.calls, rub: share.rub + delta } },
      },
    }
    this.sessions.delete(sessionId)
    this.sessions.set(sessionId, next)
    this.scheduleSave()
    return true
  }

  /**
   * Один вызов: токены из usage-чанка × цены фактически использованного
   * агрегатора/провайдера. Если у цены нет кэша (`tok_cache == null`), чтение
   * из кэша считается по цене входа.
   * @param provider - фактический апстрим из ответа шлюза в каталожном
   *   написании (например `relace/priority`): попадает и в шаг хода, и в
   *   плашку расхода, чтобы было видно, через кого реально идёт работа.
   *   Имя не переписывается — хвост тарифа несёт режим, квантование или
   *   регион, и пересказ их путает.
   */
  record(sessionId: string, modelId: string, prices: { tok_in: number | null; tok_out: number | null; tok_cache: number | null } | undefined, usage: UsageLike, agg?: string, provider?: string): void {
    const m = 1_000_000
    // Харнесс 0.3.x отдаёт токены размышлений нативным полем `reasoningTokens`;
    // нет поля — «—», а не ноль.
    const reasoning = tokenNumber(usage.reasoningTokens)
    // Рассуждения входят в `output` у pi-ai/агрегаторов, поэтому в цене
    // отдельной строкой не добавляются; поле нужно для витрины (история,
    // последний запрос) и накопленного объёма сессии.
    const hasReasoning = reasoning !== undefined
    const rub = prices === undefined || prices.tok_in === null && prices.tok_out === null
      ? null
      : ((usage.inputTokens ?? 0) * (prices.tok_in ?? 0)
        + (usage.cacheReadTokens ?? 0) * (prices.tok_cache ?? prices.tok_in ?? 0)
        + (usage.cacheWriteTokens ?? 0) * (prices.tok_in ?? 0)
        + (usage.outputTokens ?? 0) * (prices.tok_out ?? 0)) / m
    const current = this.sessions.get(sessionId) ?? {
      rub: 0, calls: 0, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, lastRub: 0, lastModel: null, unpriced: 0, updatedAt: 0,
    }
    const next: SessionSpend = {
      // Экономия компакта/прюнера живёт в том же состоянии сессии; иначе
      // каждый следующий вызов модели терял счётчики, и в UI всегда были нули.
      ...current.savings === undefined ? {} : { savings: current.savings },
      rub: current.rub + (rub ?? 0),
      calls: current.calls + 1,
      tokens: {
        input: current.tokens.input + (usage.inputTokens ?? 0),
        output: current.tokens.output + (usage.outputTokens ?? 0),
        cacheRead: current.tokens.cacheRead + (usage.cacheReadTokens ?? 0),
        cacheWrite: current.tokens.cacheWrite + (usage.cacheWriteTokens ?? 0),
        ...hasReasoning ? { reasoning: (current.tokens.reasoning ?? 0) + (reasoning ?? 0) } : current.tokens.reasoning === undefined ? {} : { reasoning: current.tokens.reasoning },
      },
      lastRub: rub ?? 0,
      lastModel: modelId,
      ...agg === undefined ? {} : { lastAgg: agg },
      ...provider === undefined ? {} : { lastProvider: provider },
      ...provider !== undefined && current.lastProvider !== undefined && current.lastProvider !== provider
        ? { providerChange: { from: current.lastProvider, to: provider, at: Date.now() } }
        : current.providerChange === undefined ? {} : { providerChange: current.providerChange },
      steps: [
        ...(current.steps ?? []),
        {
          at: Date.now(),
          model: modelId,
          ...agg === undefined ? {} : { agg },
          ...provider === undefined ? {} : { provider },
          input: usage.inputTokens ?? 0,
          cacheRead: usage.cacheReadTokens ?? 0,
          output: usage.outputTokens ?? 0,
          rub: rub ?? 0,
        },
      ].slice(-20),
      last: {
        rub: rub ?? 0,
        input: usage.inputTokens ?? 0,
        cacheRead: usage.cacheReadTokens ?? 0,
        cacheWrite: usage.cacheWriteTokens ?? 0,
        output: usage.outputTokens ?? 0,
        reasoning: reasoning ?? 0,
        ...hasReasoning ? { reasoningReported: true } : {},
        at: Date.now(),
      },
      unpriced: current.unpriced + (rub === null ? 1 : 0),
      updatedAt: Date.now(),
      models: {
        ...current.models,
        [modelId]: { calls: (current.models?.[modelId]?.calls ?? 0) + 1, rub: (current.models?.[modelId]?.rub ?? 0) + (rub ?? 0) },
      },
    }
    this.sessions.delete(sessionId)
    this.sessions.set(sessionId, next)
    while (this.sessions.size > 500) this.sessions.delete(this.sessions.keys().next().value as string)
    this.scheduleSave()
  }

  /**
   * Уточнить провайдера последнего вызова, когда факт пришёл позже usage-чанка
   * (детали генерации по `id`). Идемпотентно: повтор с тем же именем ничего не
   * пишет.
   * @param provider - имя тарифа в каталожном написании (`relace/priority`).
   */
  noteProvider(sessionId: string, provider: string, agg?: string, model?: string, at = Date.now()): void {
    const current = this.sessions.get(sessionId)
    if (current === undefined) return
    const steps = current.steps ?? []
    const lastIndex = steps.length - 1
    const last = steps[lastIndex]
    if (last !== undefined && model !== undefined && last.model !== model) return
    if (last?.provider === provider && current.lastProvider === provider) return
    const from = lastIndex > 0 ? steps[lastIndex - 1]!.provider : current.lastProvider
    const next: SessionSpend = {
      ...current,
      ...agg === undefined ? {} : { lastAgg: agg },
      lastProvider: provider,
      ...from === undefined || from === provider ? {} : { providerChange: { from, to: provider, at } },
      ...last === undefined ? {} : {
        steps: steps.map((step, index) => index === lastIndex ? { ...step, provider } : step),
      },
      updatedAt: Date.now(),
    }
    this.sessions.delete(sessionId)
    this.sessions.set(sessionId, next)
    this.scheduleSave()
  }

  private scheduleSave(): void {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => { void this.save() }, 2_000)
  }

  async save(): Promise<void> {
    clearTimeout(this.timer)
    try {
      await writeFileAtomic(this.path, JSON.stringify(Object.fromEntries(this.sessions)))
    } catch (error) {
      this.onError(error)
    }
  }
}
