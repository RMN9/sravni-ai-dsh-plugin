// Лимитер запросов прямого маршрута Google AI: интервал между запросами и
// повтор после 429.
//
// Бесплатный уровень AI Studio ограничен запросами в минуту (RPM): короткие
// модели (Flash/Flash-Lite) выдерживают плотный поток, Pro — реже. Платный
// уровень лимитов не имеет, но 429 всё равно бывает (общий лимит проекта),
// поэтому порядок повторного запроса разбирается одинаково.
import { googleModelAlias } from './google.ts'

/**
 * Пауза между запросами одной модели, мс, на бесплатном уровне.
 *
 * Значения — «безопасный» темп: 4 запроса в минуту для Pro и 8 для Flash,
 * 12 для Flash-Lite. Они ниже официальных лимитов (традиционно 5/15 RPM для
 * Flash/Flash-Lite и 2/30 для Pro), потому что лимит считается окном в 60
 * секунд, и равномерные паузы не должны упираться в границу окна.
 */
export function googleGapMs(modelId: string): number {
  const name = googleModelAlias(modelId).toLowerCase()
  if (/pro/iu.test(name)) return 15_000
  if (/lite/iu.test(name)) return 5_000
  return 7_500
}

/** Сколько ждать после 429, если сервер не отдал `Retry-After`. */
export function googleBackoffMs(attempt: number): number {
  const base = 2_000
  return Math.min(base * 2 ** Math.max(0, attempt - 1), 30_000)
}

/** Признак «лимит бесплатного уровня» в тексте ошибки Google. */
export function isFreeTierLimit(message: string): boolean {
  return /free[_ -]?tier|free tier/iu.test(message)
}

/**
 * Признак ошибки лимита запросов: 429 и `RESOURCE_EXHAUSTED`.
 *
 * Google отдаёт и то и другое вместе, но прокси/шлюз по пути может
 * переписать статус, оставив тело, — поэтому смотрим на текст ошибки.
 */
export function isRateLimitError(status: number, message: string): boolean {
  return status === 429 || /RESOURCE_EXHAUSTED|rate limit/iu.test(message)
}

/** Сколько ждать по заголовку `Retry-After`: секунды или HTTP-дата. */
export function retryAfterMs(value: string | null | undefined, now = Date.now()): number | undefined {
  if (value === null || value === undefined) return undefined
  const text = value.trim()
  if (text === '') return undefined
  const seconds = Number(text)
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, 60_000)
  const at = Date.parse(text)
  if (!Number.isFinite(at)) return undefined
  return Math.min(Math.max(0, at - now), 60_000)
}

export interface GoogleLimiterOptions {
  /** Интервал для модели, мс (по умолчанию — `googleGapMs`). */
  gapMs?: (modelId: string) => number
  /** Задержка повтора, мс (по умолчанию — `googleBackoffMs`). */
  backoffMs?: (attempt: number) => number
  /** Момент ожидания (для тестов). */
  wait?: (ms: number) => Promise<void>
  now?: () => number
}

/**
 * Очередь запросов к Google AI: между запросами одной модели выдерживается
 * интервал, а после 429 следующий повтор откладывается с экспонентой.
 *
 * Лимитер живёт на процесс: интервал считается на модель, потому что у Google
 * лимит модели (Flash/Flash-Lite/Pro) свой. Отказ по лимиту помечает модель
 * «горячей» — интервал для неё удваивается до конца сессии плагина: один и тот
 * же ключ не должен снова упираться в ту же стену.
 */
export class GoogleLimiter {
  private readonly lastAt = new Map<string, number>()
  /** Модели, по которым уже был 429: их интервал удвоен. */
  private readonly hot = new Set<string>()
  private readonly chain = new Map<string, Promise<void>>()
  private readonly gapMs: (modelId: string) => number
  private readonly backoffMs: (attempt: number) => number
  private readonly wait: (ms: number) => Promise<void>
  private readonly now: () => number

  constructor(options: GoogleLimiterOptions = {}) {
    this.gapMs = options.gapMs ?? googleGapMs
    this.backoffMs = options.backoffMs ?? googleBackoffMs
    this.wait = options.wait ?? (ms => new Promise<void>(resolve => { setTimeout(resolve, ms) }))
    this.now = options.now ?? Date.now
  }

  /** Уже был отказ по лимиту у этой модели? */
  isHot(modelId: string): boolean {
    return this.hot.has(modelId)
  }

  /**
   * Интервал, который лимитер сейчас выдерживает для модели.
   *
   * Если у модели известен её RPM (google_models.json), интервал считается от
   * него: 60 000 / rpm. Без RPM — по классу модели (`googleGapMs`).
   */
  intervalOf(modelId: string, rpm?: number): number {
    const base = rpm !== undefined && rpm > 0
      ? Math.max(1_000, Math.round(60_000 / rpm))
      : Math.max(0, this.gapMs(modelId))
    return this.hot.has(modelId) ? base * 2 : base
  }

  /** Пометить модель «горячей»: после 429 интервал для неё удваивается. */
  markHot(modelId: string): void {
    this.hot.add(modelId)
  }

  /**
   * Дождаться своей очереди на запрос к модели.
   *
   * Очередь серийная по модели: два параллельных запроса к Flash-Lite не
   * должны уйти в одну и ту же секунду. Возвращаемый промис резолвится, когда
   * прошёл интервал после предыдущего запроса этой модели.
   */
  acquire(modelId: string, rpm?: number): Promise<void> {
    const previous = this.chain.get(modelId) ?? Promise.resolve()
    const mine = previous.then(async () => {
      for (;;) {
        const last = this.lastAt.get(modelId)
        if (last === undefined) break
        const left = this.intervalOf(modelId, rpm) - (this.now() - last)
        if (left <= 0) break
        await this.wait(left)
      }
      this.lastAt.set(modelId, this.now())
    })
    this.chain.set(modelId, mine.then(() => {}, () => {}))
    return mine
  }

  /**
   * Задержка перед повтором после `attempt`-й ошибки лимита.
   *
   * `Retry-After` сервера важнее экспоненты: он уже содержит их расчёт.
   * @param attempt - номер повтора, с 1.
   * @param retryAfter - значение заголовка, если был.
   */
  retryDelayMs(attempt: number, retryAfter?: string | null): number {
    return retryAfterMs(retryAfter, this.now()) ?? this.backoffMs(attempt)
  }

  /** Выждать перед повтором и сообщить длительность (для лога). */
  async retryWait(attempt: number, retryAfter?: string | null): Promise<number> {
    const ms = this.retryDelayMs(attempt, retryAfter)
    await this.wait(ms)
    return ms
  }
}
