// Схема конфигурации плагина (cordis.patch.yml → apply(ctx, config)).
// Ключи агрегаторов объявлены как volatile-строки с именами учётных данных;
// сами ссылки строит credentialRef при запуске плагина.
import z from '@deepseek-ai/schemastery'
import { credentialRef } from '@deepseek-ai/dsh-credentials'

export const CATALOG_URL = 'https://sravni-ai.ru/data/catalog.json'
export const OFFERS_URL = 'https://sravni-ai.ru/data/offers.json'

/** Ссылки на учётные данные с ключами агрегаторов (хранилище harness). */
export const CREDENTIAL_REFS = {
  polza: credentialRef('SRAVNI_POLZA_API_KEY'),
  routerai: credentialRef('SRAVNI_ROUTERAI_API_KEY'),
} as const

/** Агрегатор: base URL OpenAI-совместимого API, флаг включения и ссылка на ключ. */
export interface AggregatorConfig {
  baseURL: string
  enabled: boolean
  apiKeyEnv: import('@deepseek-ai/cordis').Volatile<string>
}

export interface SravniConfig {
  aggregators: Record<'polza' | 'routerai', AggregatorConfig>
  catalogUrl: string
  offersUrl: string
  only152fz: boolean
  sideModel: import('@deepseek-ai/cordis').Volatile<'auto' | string>
  selectedModels: import('@deepseek-ai/cordis').Volatile<string[]>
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
  }).default({}),
  catalogUrl: z.string().default(CATALOG_URL)
    .description('URL каталога моделей sravni-ai.ru.'),
  offersUrl: z.string().default(OFFERS_URL)
    .description('URL офферов (цены и бонусы агрегаторов) sravni-ai.ru.'),
  only152fz: z.boolean().default(false)
    .description('Показывать в пикере только модели агрегаторов, работающих с 152-ФЗ.'),
  sideModel: z.string().default('auto').volatile()
    .description('Модель для заголовков сессий и сжатия контекста; auto — та же, что у разговора.'),
  selectedModels: z.array(z.string()).default([]).volatile()
    .description('Модели, выбранные для пикера; пустой список — все доступные.'),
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
