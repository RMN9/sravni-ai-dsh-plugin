// Схема конфигурации плагина (cordis.patch.yml → apply(ctx, config)).
// Ключи агрегаторов объявлены как volatile-строки с именами учётных данных;
// сами ссылки строит credentialRef при запуске плагина.
import z from '@deepseek-ai/schemastery'
import { credentialRef } from '@deepseek-ai/dsh-credentials'

export const CATALOG_URL = 'https://sravni-ai.ru/data/catalog.json'
export const OFFERS_URL = 'https://sravni-ai.ru/data/offers.json'

/**
 * Список чат-моделей Google AI Studio (ключ, freeTier, RPM, контекст,
 * инструменты, картинки): его пишет `scripts/sync_google_models.py` на
 * sravni-ai.ru. Прямой маршрут Google строит модели строго по этому файлу.
 */
export const GOOGLE_MODELS_URL = 'https://sravni-ai.ru/data/google_models.json'

/** Ссылки на учётные данные с ключами агрегаторов (хранилище учётных данных harness). */
export const CREDENTIAL_REFS = {
  polza: credentialRef('SRAVNI_POLZA_API_KEY'),
  routerai: credentialRef('SRAVNI_ROUTERAI_API_KEY'),
  google: credentialRef('SRAVNI_GOOGLE_API_KEY'),
} as const

/**
 * Корень нативного Gemini API Google AI Studio (v1beta).
 *
 * Не `googleapis.com`: этот домен отдаёт HTML-404 на тот же путь. Именно
 * нативный API принимает contents с role model и thoughtSignature в том же
 * functionCall part; OpenAI-совместимый путь теряет эту связь.
 */
export const GOOGLE_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta'

/** Агрегатор: base URL OpenAI-совместимого API, флаг включения и ссылка на ключ. */
export interface AggregatorConfig {
  baseURL: string
  enabled: boolean
  apiKeyEnv: import('@deepseek-ai/cordis').Volatile<string>
}

export interface SravniConfig {
  aggregators: Record<'polza' | 'routerai' | 'google', AggregatorConfig>
  catalogUrl: string
  offersUrl: string
  googleModelsUrl: string
  sideModel: import('@deepseek-ai/cordis').Volatile<'auto' | string>
  selectedModels: import('@deepseek-ai/cordis').Volatile<string[]>
  maxOutputTokens: number
  catalogTtlMinutes: number
  probeMaxInputPriceRub: number
  probeMaxTotalRub: number
  /** Допустимый рост тарифа в процентах, выше которого срабатывает ценовой предохранитель. */
  priceGuardTolerancePercent: number
  /**
   * Порог «копеечного» шага, ₽: подмену провайдера дешевле этой суммы стоп-кран
   * не останавливает, а только помечает в плашке расхода.
   */
  cheapStepRub: number
  /** Предел промпта (оценка токенов) для фолбэка на другой агрегатор. */
  fallbackMaxPromptTokens: number
  /** Предел расчётной стоимости фолбэка на другой агрегатор, ₽. */
  fallbackMaxCostRub: number
}

const aggregator = (baseURL: string, apiKeyEnv: string) =>
  z.object({
    baseURL: z.string().default(baseURL)
      .description('Корень OpenAI-совместимого API агрегатора.'),
    enabled: z.boolean().default(false)
      .description('Включён ли агрегатор; пока ключ не сохранён, остаётся выключенным.'),
    apiKeyEnv: z.string().default(apiKeyEnv).volatile()
      .description('Имя учётных данных с ключом агрегатора (хранилище harness или .env).'),
  })

export const Config: z<SravniConfig> = z.object({
  aggregators: z.object({
    polza: aggregator('https://api.polza.ai/api/v1', 'SRAVNI_POLZA_API_KEY'),
    routerai: aggregator('https://routerai.ru/api/v1', 'SRAVNI_ROUTERAI_API_KEY'),
    google: aggregator(GOOGLE_BASE_URL, 'SRAVNI_GOOGLE_API_KEY'),
  }).default({}),
  catalogUrl: z.string().default(CATALOG_URL)
    .description('URL каталога моделей sravni-ai.ru.'),
  offersUrl: z.string().default(OFFERS_URL)
    .description('URL офферов (цены и бонусы агрегаторов) sravni-ai.ru.'),
  googleModelsUrl: z.string().default(GOOGLE_MODELS_URL)
    .description('URL списка чат-моделей Google AI Studio (freeTier, RPM, контекст) sravni-ai.ru.'),
  sideModel: z.string().default('auto').volatile()
    .description('Модель для заголовков сессий и сжатия контекста; auto — та же, что у разговора.'),
  selectedModels: z.array(z.string()).default([]).volatile()
    .description('Модели, отмеченные для пикера при первом запуске (пока в settings.json нет сохранённых настроек). Пустой список — ни одна модель не отмечена.'),
  maxOutputTokens: z.number().default(32_000)
    .description('Верхняя граница max_tokens в запросах: каталог не сообщает максимум выхода модели, поэтому при 400-й «max_tokens too large» её уменьшают здесь.'),
  catalogTtlMinutes: z.number().default(30)
    .description('Сколько минут считать каталог моделей и тарифов свежим, прежде чем перезапрашивать sravni-ai.ru.'),
  probeMaxInputPriceRub: z.number().default(100)
    .description('Проверка провайдера пробным запросом пропускается, если его вход дороже этой цены за 1М токенов (₽): защита от случайных трат на дорогих апстримах.'),
  probeMaxTotalRub: z.number().default(1)
    .description('Предохранитель одной проверки: если расчётная стоимость всех тестовых запросов выше этой суммы (₽), они не отправляются.'),
    priceGuardTolerancePercent: z.number().default(50)
      .description('Рост тарифа в процентах (каталог → фактическая цена Polza), выше которого срабатывает ценовой предохранитель.'),
    cheapStepRub: z.number().min(0).default(0.5)
      .description('Стоп-кран: шаг дешевле этой суммы (₽) при подмене провайдера не останавливает работу, а только помечается в плашке расхода. Обрывать агента из-за копеек не за чем. 0 — останавливать всегда.'),
  fallbackMaxPromptTokens: z.number().default(8_000)
    .description('Фолбек на другой агрегатор выполняется, только если промпт короче этой оценки: кэш у другого агрегатора холодный, и весь контекст оплачивается по полной цене входа.'),
  fallbackMaxCostRub: z.number().default(1)
    .description('Предел расчётной стоимости фолбека на другой агрегатор (₽): дороже — запрос не переносится, вместо этого отдаётся объяснение.'),
}) as unknown as z<SravniConfig>

/** Уже нормализованный конфиг: вложенные агрегаторы и volatile-обёртки на месте. */
function isResolved(value: unknown): value is SravniConfig {
  const candidate = value as Partial<SravniConfig> | null | undefined
  const side = candidate?.sideModel as { get?: unknown } | undefined
  const polza = candidate?.aggregators?.polza as AggregatorConfig | undefined
  const key = polza?.apiKeyEnv as unknown as { get?: unknown } | undefined
  return typeof side?.get === 'function' && typeof key?.get === 'function'
}

/**
 * Приводит конфиг плагина к `SravniConfig`, подставляя дефолты схемы.
 *
 * Cordis сам прогоняет конфиг через `Config` до вызова `apply`, поэтому повторно
 * схема применяется только к «сырому» объекту (из `cordis.patch.yml` или `{}`).
 * Повторная валидация уже разрешённого конфига падала бы на volatile-полях:
 * `$.aggregators.polza.apiKeyEnv expected string but got [object Object]`.
 */
export function resolveConfig(raw?: Partial<SravniConfig> | null): SravniConfig {
  if (isResolved(raw)) return raw
  return Config((raw ?? {}) as SravniConfig)
}
