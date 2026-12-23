// Проверка провайдера «по факту»: дешёвый пинг проверяет, что апстрим жив и
// отдаёт ответ. Проверки инструментов, чата, рассуждений и картинок удалены:
// результаты диагностики не должны участвовать в маршрутизации запросов.
//
// Стоимость одной проверки — десятки токенов промпта и единицы токенов
// ответа: доли копейки. Запускается только по действию пользователя (выбор
// провайдера в настройках) и только для выбранных провайдеров.
//
// У проверки есть «пинг» (`ping`, инструменты, картинки) — самый дешёвый
// режим для дорогих моделей: ответ `max_tokens: 4`, без инструментов и без
// рассуждений. Он отвечает только «провайдер жив и отдаёт ответ», но за
// копейки вместо рублей.
import type { AggId } from './catalog.ts'

/** Единственная разрешённая диагностическая проверка — экономный пинг. */
export type ProbeFeature = 'ping'

/** Проверка возможностей сведена к одному действию: дешёвому пингу. */
export const PROBE_FEATURES: readonly ProbeFeature[] = ['ping']

/** Значение по умолчанию — только пинг. */
export const DEFAULT_PROBE_FEATURES: readonly ProbeFeature[] = ['ping']

/** Нормализует запрос и оставляет только разрешённый пинг. */
export function parseProbeFeatures(_value: unknown): ProbeFeature[] {
  return [...DEFAULT_PROBE_FEATURES]
}

export interface ProbeOutcome {
  feature: ProbeFeature
  /** true — принято, false — отвергнуто фильтром возможностей, null — не выяснено. */
  supported: boolean | null
  status: number
  /** Короткое пояснение для интерфейса. */
  detail: string
  /** Оценка стоимости проверки, ₽ (по фактическому usage, если он пришёл). */
  costRub: number
  /** Фактические токены запроса (когда провайдер их вернул). */
  tokens?: { input: number; output: number }
}

export interface ProbePrices {
  tok_in: number | null
  tok_out: number | null
}

/** Начальная цена за 1М токенов, если провайдер не отдал тариф. */
const DEFAULT_PRICE = 100

/** Пессимистичная оценка стоимости единственной диагностической проверки. */
const ESTIMATE_TOKENS: Record<ProbeFeature, { input: number; output: number }> = {
  ping: { input: 16, output: 4 },
}

/** Бюджет ответа `ping`: один токен — быстрее и дешевле не получится. */
const PING_TOKENS = 4

/** Рассуждения на проверке не нужны: они съедают весь бюджет ответа. */
const QUIET_FIELDS = { reasoning: { effort: 'none', enabled: false }, thinking: { type: 'disabled' }, include_reasoning: false }

/** Оценка стоимости проверки до запроса. */
export function probeCostEstimate(prices: ProbePrices, _feature: ProbeFeature = 'ping'): number {
  const input = prices.tok_in ?? DEFAULT_PRICE
  const output = prices.tok_out ?? DEFAULT_PRICE
  const tokens = ESTIMATE_TOKENS.ping
  return (tokens.input * input + tokens.output * output) / 1_000_000
}

/** Тело пробного запроса под конкретную возможность. */
function probeBody(model: string, provider: string, feature: ProbeFeature, quiet = true, maxTokens?: number): Record<string, unknown> {
  const provider_ = { only: [provider], allow_fallbacks: false }
  // Рассуждения на проверке не нужны: замеры показали, что все выходные
  // токены уходили в reasoning (16 из 16), а это лишние деньги и секунды.
  // Поле `reasoning: { enabled: false }` Polza понимает; если провайдер его
  // не знает — `probeProvider` повторит запрос без этих полей.
  const quietFields = quiet ? QUIET_FIELDS : {}
  if (feature === 'ping') return {
    model,
    provider: provider_,
    max_tokens: maxTokens ?? PING_TOKENS,
    temperature: 0,
    ...quietFields,
    messages: [{ role: 'user', content: 'ping' }],
  }
  // Нормализация выше не пропускает иные функции; возврат пинга безопаснее
  // дешёвого провайдер-списка при старом или испорченном клиентском запросе.
  return probeBody(model, provider, 'ping', quiet, maxTokens)
}

/**
 * Провайдер отверг запрос из-за запрошенного `max_tokens` (например,
 * «max_tokens must be at least 16»): это не факт об отсутствии возможности, а
 * несовместимость бюджета — повтор бессмыслен, outcome остаётся `null`.
 */
export function isMaxTokensRejection(text: string): boolean {
  return /max_tokens|max_completion_tokens/iu.test(text)
    && /(?:at least|minimum|too (?:small|low)|must be|exceed|great)/iu.test(text)
}

/** Провайдер пина не предлагается для модели: это не факт о возможностях. */
function isProviderGone(text: string): boolean {
  return /no providers (?:after|were)|no endpoints found|removed during routing|не осталось провайдеров/iu.test(text)
}

/**
 * Выполнить одну проверку провайдера.
 * @returns результат с оценкой стоимости; сетевые сбои не бросаются наружу.
 */
export async function probeProvider(options: {
  agg: AggId
  baseURL: string
  apiKey: string
  model: string
  provider: string
  feature: ProbeFeature
  prices: ProbePrices
  fetchImpl?: typeof fetch
  timeoutMs?: number
  /** Внешний отменитель (кнопка «Отмена» в UI): рвёт ожидающий HTTP-запрос. */
  signal?: AbortSignal
}): Promise<ProbeOutcome> {
  const fetchImpl = options.fetchImpl ?? fetch
  const url = `${options.baseURL.replace(/\/+$/u, '')}/chat/completions`

  /** Один пробный запрос; `quiet` отключает рассуждения (дешевле и быстрее). */
  const send = async (quiet: boolean, maxTokens?: number): Promise<{ response: Response; text: string } | { error: string }> => {
    try {
      const timeout = AbortSignal.timeout(options.timeoutMs ?? 20_000)
      const signal = options.signal === undefined ? timeout : AbortSignal.any([timeout, options.signal])
      const response = await fetchImpl(url, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${options.apiKey}`,
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify(probeBody(options.model, options.provider, options.feature, quiet, maxTokens)),
        signal,
      })
      // Читать тело ответа стоит только после успеха или по окончании
      // запроса: иначе деньги списываются, а что вернул провайдер — не видно.
      return { response, text: await response.text() }
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) }
    }
  }

  /** Разбор успешного ответа: usage, фактические вызовы и причина остановки. */
  const inspect = (text: string): {
    input?: number
    output?: number
    finish: string | undefined
  } => {
    try {
      const parsed = JSON.parse(text) as {
        usage?: { prompt_tokens?: number; completion_tokens?: number; completion_tokens_details?: { reasoning_tokens?: number } }
        choices?: { message?: { content?: unknown; reasoning_content?: unknown; tool_calls?: unknown[] }; finish_reason?: string }[]
      }
      const choice = parsed.choices?.[0]
      const usage = parsed.usage
      return {
        ...usage !== undefined && typeof usage.prompt_tokens === 'number'
          ? { input: usage.prompt_tokens, output: usage.completion_tokens ?? 0 }
          : {},
        finish: typeof choice?.finish_reason === 'string' ? choice.finish_reason : undefined,
      }
    } catch {
      return { finish: undefined }
    }
  }

  const aborted = () => options.signal?.aborted === true

  let attempt = await send(true)
  if ('error' in attempt) {
    return { feature: options.feature, supported: null, status: 0, detail: aborted() ? 'проверка отменена' : `сеть: ${attempt.error}`, costRub: 0 }
  }
  let quiet = true
  // Провайдер не знает полей отключения рассуждений — повторяем без них.
  if (!aborted() && attempt.response.status === 400 && /reasoning|thinking|unknown|unrecognized|unsupported (?:parameter|field)/iu.test(attempt.text)) {
    quiet = false
    attempt = await send(quiet)
    if ('error' in attempt) {
      return { feature: options.feature, supported: null, status: 0, detail: aborted() ? 'проверка отменена' : `сеть: ${attempt.error}`, costRub: 0 }
    }
  }
  // Ограничение частоты — не факт о возможностях: одна пауза и повтор.
  if (!aborted() && attempt.response.status === 429) {
    await new Promise(resolve => setTimeout(resolve, 1_500))
    if (aborted()) return { feature: options.feature, supported: null, status: 0, detail: 'проверка отменена', costRub: 0 }
    attempt = await send(quiet)
    if ('error' in attempt) {
      return { feature: options.feature, supported: null, status: 0, detail: aborted() ? 'проверка отменена' : `сеть: ${attempt.error}`, costRub: 0 }
    }
  }

  let costRub = 0
  let totalInput = 0
  let totalOutput = 0
  let haveTokens = false
  /** Добавить факт usage к стоимости проверки (учитываются все запросы). */
  const addUsage = (input: number | undefined, output: number | undefined): void => {
    if (input === undefined) return
    const out = output ?? 0
    totalInput += input
    totalOutput += out
    haveTokens = true
    costRub += (input * (options.prices.tok_in ?? DEFAULT_PRICE) + out * (options.prices.tok_out ?? DEFAULT_PRICE)) / 1_000_000
  }

  let { response, text } = attempt
  // Провайдеру не хватило одного токена (например, «max_tokens must be at
  // least 16») — повторяем с минимально допустимым бюджетом один раз.
  if (!aborted() && (response.status === 400 || response.status === 422) && isMaxTokensRejection(text)) {
    const retry = await send(quiet, 16)
    if (!('error' in retry)) {
      response = retry.response
      text = retry.text
    }
  }
  if (response.ok) {
    const seen = inspect(text)
    addUsage(seen.input, seen.output)
    const tokens = haveTokens ? { input: totalInput, output: totalOutput } : undefined
    return {
      feature: options.feature,
      supported: true,
      status: response.status,
      detail: seen.finish === undefined ? 'ответ получен' : `ответ получен (finish_reason: ${seen.finish})`,
      costRub: costRub > 0 ? costRub : probeCostEstimate(options.prices, options.feature),
      ...tokens === undefined ? {} : { tokens },
    }
  }

  const detail = text.replace(/\s+/gu, ' ').trim().slice(0, 220)
  const rejected = response.status === 400 || response.status === 503
  if (rejected && isProviderGone(text)) {
    return {
      feature: options.feature,
      supported: null,
      status: response.status,
      detail: `провайдер не предлагается для модели — обновите каталог: ${detail}`,
      costRub: 0,
    }
  }
  const hint = response.status === 401 || response.status === 403 ? 'ключ отклонён'
    : response.status === 402 ? 'нет баланса'
    : response.status === 429 ? 'лимит запросов'
    : `HTTP ${response.status}`
  return { feature: options.feature, supported: null, status: response.status, detail: `${hint}: ${detail}`, costRub: 0 }
}
