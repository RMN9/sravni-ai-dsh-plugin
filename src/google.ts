// Прямой маршрут Google AI Studio (Gemini API): список моделей берётся строго
// из google_models.json sravni-ai.ru — его пишет scripts/sync_google_models.py
// по списку ключа Google и пробному чату. Рублёвых тарифов нет: оплата идёт по
// ключу Google, а при включённом бесплатном уровне действуют лимиты запросов
// (`rpm` модели), которые соблюдает встроенный лимитер.
//
// Запросы идут штатным встроенным провайдером pi-ai `google` (API
// `google-generative-ai`, baseUrl `https://generativelanguage.googleapis.com/v1beta`).
// Модели строятся по его схеме: `api: 'google-generative-ai'`, `provider: 'google'`,
// `baseUrl` — стандартный api pi-ai, а `id` — чистый идентификатор Gemini
// (`gemini-...`, без каталожного префикса `google/`).
import { AGG_NAMES, acceptsImage, type AggOffer, type Prices, type SravniModel } from './catalog.ts'

/** Идентификатор оффера прямого маршрута Google AI. */
export const GOOGLE_AGG: 'google' = 'google'

/** Имя тарифа в каталоге-подписи: у прямого маршрута оно одно. */
const GOOGLE_PROVIDER = 'AI Studio'

/** Цены-заглушки: рублёвой тарификации у прямого маршрута нет. */
const NO_PRICES: Prices = { tok_in: null, tok_out: null, tok_cache: null }

/** Base URL штатного встроенного провайдера google из pi-ai. */
export const GOOGLE_DEFAULT_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta'

/** API штатного встроенного провайдера google из pi-ai. */
export const GOOGLE_API = 'google-generative-ai'

/** Маршрут pi-ai: штатный id встроенного провайдера google. */
export const GOOGLE_PROVIDER_ID = 'google'

/** Запись google_models.json: модель ключа Google AI Studio. */
export interface GoogleModel {
  /** Идентификатор у эндпоинта Google (`gemini-3.5-flash-lite`). */
  slug: string
  name: string
  /** Отвечает ли модель на бесплатном уровне ключа. */
  freeTier: boolean
  /** Безопасный RPM бесплатного уровня (0 — бесплатного уровня нет). */
  rpm: number
  context: number
  tools: boolean
  /** Принимает ли изображения на вход. */
  image: boolean
}

/**
 * Запасной список актуальных моделей Google AI Studio.
 *
 * Пока google_models.json ещё не загружен (или сети нет), прямой маршрут
 * работает по нему, а не пустой: без списка в пикере не было бы ни одной
 * модели Google. `freeTier` и `rpm` — те же, что ставит sync_google_models.py.
 */
export const GOOGLE_FALLBACK_MODELS: readonly GoogleModel[] = [
  { slug: 'gemini-3.5-flash', name: 'Gemini 3.5 Flash', freeTier: false, rpm: 0, context: 1_048_576, tools: true, image: true },
  { slug: 'gemini-3.5-flash-lite', name: 'Gemini 3.5 Flash Lite', freeTier: true, rpm: 12, context: 1_048_576, tools: true, image: true },
  { slug: 'gemini-3.1-pro-preview', name: 'Gemini 3.1 Pro Preview', freeTier: false, rpm: 0, context: 1_048_576, tools: true, image: true },
  { slug: 'gemini-3.1-flash-lite', name: 'Gemini 3.1 Flash Lite', freeTier: true, rpm: 12, context: 1_048_576, tools: true, image: true },
  { slug: 'gemini-3-flash-preview', name: 'Gemini 3 Flash Preview', freeTier: true, rpm: 8, context: 1_048_576, tools: true, image: true },
  { slug: 'gemini-flash-lite-latest', name: 'Gemini Flash Lite Latest', freeTier: true, rpm: 12, context: 1_048_576, tools: true, image: true },
  { slug: 'gemma-4-26b-a4b-it', name: 'Gemma 4 26B A4B', freeTier: true, rpm: 8, context: 262_144, tools: true, image: true },
  { slug: 'gemini-4-neon', name: 'Gemini 4 Neon', freeTier: false, rpm: 0, context: 1_048_576, tools: true, image: true },
]

/**
 * Разбор google_models.json → список моделей; undefined — формат не тот.
 *
 * Поле `models` — массив записей `{slug, name, freeTier, rpm, context,
 * tools, image}`: остальное (updated, source) для плагина не нужно.
 */
export function parseGoogleModels(value: unknown): readonly GoogleModel[] | undefined {
  const rows = (value as { models?: unknown } | null)?.models
  if (!Array.isArray(rows)) return undefined
  const out: GoogleModel[] = []
  const seen = new Set<string>()
  for (const entry of rows) {
    if (entry === null || typeof entry !== 'object') continue
    const raw = entry as Record<string, unknown>
    const slug = typeof raw['slug'] === 'string' ? raw['slug'].trim() : ''
    if (slug === '' || seen.has(slug)) continue
    seen.add(slug)
    out.push({
      slug,
      name: typeof raw['name'] === 'string' && raw['name'].trim() !== '' ? raw['name'].trim() : slug,
      freeTier: raw['freeTier'] === true,
      rpm: typeof raw['rpm'] === 'number' && Number.isFinite(raw['rpm']) && raw['rpm'] > 0 ? raw['rpm'] : 0,
      context: typeof raw['context'] === 'number' && Number.isFinite(raw['context']) && raw['context'] > 0 ? raw['context'] : 0,
      tools: raw['tools'] === true,
      image: raw['image'] === true,
    })
  }
  return out.length > 0 ? out : undefined
}

/**
 * Список моделей Google AI Studio с сайта sravni-ai.ru.
 *
 * Возвращает undefined, если список получить не удалось: тогда остаётся
 * запасной список (GOOGLE_FALLBACK_MODELS). Кэширование (30 минут) — на
 * стороне вызывающего `refreshGoogleModels`.
 */
export async function googleModelsList(url: string): Promise<readonly GoogleModel[] | undefined> {
  try {
    const response = await fetch(url, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(12_000),
    })
    if (!response.ok) return undefined
    return parseGoogleModels(await response.json() as unknown)
  } catch {
    return undefined
  }
}

/**
 * Принадлежит ли запись каталога прямому маршруту Google.
 *
 * Каталог смешивает все модели — Google, OpenAI, Anthropic и т. д.; прямой
 * маршрут Google обслуживает только записи с `vendor: google` (и текстовые:
 * остальные — медиа-генераторы, их chat-эндпоинт не берёт).
 */
export function googleCatalogModel(model: SravniModel): boolean {
  return model.vendor.toLowerCase() === 'google' && model.category === 'text'
}

/**
 * Идентификатор модели у эндпоинта Google.
 *
 * Каталог sravni-ai.ru пишет модели как `google/gemini-3.5-flash-lite`: префикс
 * вендора — внутренняя нотация каталога, у Google модель называется без него.
 * Для `~google/...` маркер `~` тоже срезается: это лишь служебный префикс
 * каталога.
 */
export function googleModelAlias(modelId: string): string {
  const slug = modelId.replace(/^~/u, '')
  const slash = slug.indexOf('/')
  return slash > 0 ? slug.slice(slash + 1) : slug
}

/**
 * Оффер прямого маршрута для модели.
 *
 * Возвращает тот же `AggOffer`, что и офферы агрегаторов: так модель
 * появляется в общем механизме выбора тарифа/провайдера, в строе плашки и в
 * кэше пикера без отдельных веток. Цены пустые: рублями Google не тарифицирует,
 * поэтому расход считается только по токенам (см. `spend.record`).
 */
export function googleOffer(modelId: string): AggOffer {
  return {
    agg: GOOGLE_AGG,
    agg_name: AGG_NAMES[GOOGLE_AGG],
    model_alias: googleModelAlias(modelId),
    api_route: '/v1beta/models/{model}:streamGenerateContent',
    ref_url: '',
    prices: NO_PRICES,
    providers: [{ name: GOOGLE_PROVIDER, quant: '', prices: NO_PRICES }],
  }
}

/**
 * Запись `SravniModel` для модели из google_models.json.
 *
 * `id` — как в каталоге (`google/<slug>`), чтобы галочка модели в настройках,
 * `enabledModels`, выбор провайдера и расход хранились по привычному id. Имя,
 * контекст, инструменты и картинки берутся из списка Google.
 */
export function googleModelEntry(entry: GoogleModel): SravniModel {
  return {
    id: `google/${entry.slug}`,
    name: entry.name,
    vendor: 'google',
    category: 'text',
    in_mod: entry.image ? ['text', 'image'] : ['text'],
    out_mod: ['text'],
    sub_type: 'text',
    context: entry.context,
    tools: entry.tools,
    reasoning: false,
    reasoning_info: null,
    best: { tok_in: null, tok_out: null, tok_cache: null },
  }
}
