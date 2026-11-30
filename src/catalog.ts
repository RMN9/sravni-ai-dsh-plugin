// Каталог моделей и офферов sravni-ai.ru: публичные JSON по URL из конфига.
// Последний удачный ответ лежит на диске (рядом со spend-файлом в $DSH_HOME),
// чтобы пикер и профиль маршрута не ждали сеть при старте и работали офлайн.
import { readFile } from 'node:fs/promises'
import { writeFileAtomic } from './atomic.ts'

export type AggId = 'polza' | 'routerai'
export const AGG_IDS: readonly AggId[] = ['polza', 'routerai']

export interface Prices {
  tok_in: number | null
  tok_out: number | null
  tok_cache: number | null
}

/** Модель каталога sravni-ai.ru. */
export interface SravniModel {
  id: string
  name: string
  vendor: string
  category: string
  context: number
  tools: boolean
  reasoning: boolean
  reasoning_info: unknown
  best: Prices
}

/** Провайдер внутри агрегатора (апстрим, через который идёт модель). */
export interface OfferProvider {
  name: string
  quant: string
  fz152: boolean
  prices: Prices
}

/** Оффер агрегатора на модель: alias, цены в ₽ за 1М токенов, провайдеры. */
export interface AggOffer {
  agg: string
  agg_name: string
  model_alias: string
  api_route: string
  ref_url: string
  fz152: boolean
  prices: Prices
  providers: OfferProvider[]
}

const FETCH_TIMEOUT_MS = 90_000

/**
 * nginx sravni-ai.ru отдаёт 403 на «не-браузерные» запросы: дефолтный
 * `user-agent` Node/undici и отсутствие `referer` блокируются на уровне
 * `/data/*.json`. Подделываем минимальный браузерный профиль и добавляем
 * кэш-бастер `?t=` — как это делает собственный фронтенд sravni-ai.ru.
 */
const BROWSER_HEADERS: Record<string, string> = {
  'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  accept: '*/*',
  'accept-language': 'ru-RU,ru;q=0.9',
  referer: 'https://sravni-ai.ru/models/',
  'sec-fetch-dest': 'empty',
  'sec-fetch-mode': 'cors',
  'sec-fetch-site': 'same-origin',
}

/** Добавить кэш-бастер `?t=<мс>` к URL (учитывая уже существующий query). */
function cacheBuster(url: string): string {
  const glue = url.includes('?') ? '&' : '?'
  return `${url}${glue}t=${Date.now()}`
}

async function fetchJson(url: string): Promise<unknown> {
  const response = await fetch(cacheBuster(url), {
    headers: BROWSER_HEADERS,
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  })
  if (!response.ok) throw new Error(`sravni-ai.ru ответил HTTP ${response.status} на ${url}`)
  return await response.json()
}

function parsePrices(value: unknown): Prices {
  const raw = value !== null && typeof value === 'object' ? value as Record<string, unknown> : {}
  const num = (input: unknown): number | null => {
    const parsed = typeof input === 'number' ? input : typeof input === 'string' ? Number.parseFloat(input) : Number.NaN
    return Number.isFinite(parsed) ? parsed : null
  }
  return { tok_in: num(raw['tok_in']), tok_out: num(raw['tok_out']), tok_cache: num(raw['tok_cache']) }
}

function parseModels(value: unknown): SravniModel[] {
  if (!Array.isArray(value)) throw new Error('catalog.json: ожидался массив моделей')
  return value.flatMap((entry: unknown) => {
    if (entry === null || typeof entry !== 'object') return []
    const raw = entry as Record<string, unknown>
    const id = typeof raw['id'] === 'string' ? raw['id'] : ''
    if (id === '') return []
    return [{
      id,
      name: typeof raw['name'] === 'string' ? raw['name'] : id,
      vendor: typeof raw['vendor'] === 'string' ? raw['vendor'] : '',
      category: typeof raw['category'] === 'string' ? raw['category'] : 'text',
      context: typeof raw['context'] === 'number' && Number.isFinite(raw['context']) ? raw['context'] : 0,
      tools: raw['tools'] === true,
      reasoning: raw['reasoning'] === true,
      reasoning_info: raw['reasoning_info'],
      best: parsePrices(raw['best']),
    }]
  })
}

function parseOffers(value: unknown): Record<string, AggOffer[]> {
  if (value === null || typeof value !== 'object') throw new Error('offers.json: ожидался словарь офферов')
  const out: Record<string, AggOffer[]> = {}
  for (const [modelId, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!Array.isArray(raw)) continue
    const offers: AggOffer[] = []
    for (const entry of raw) {
      if (entry === null || typeof entry !== 'object') continue
      const o = entry as Record<string, unknown>
      if (typeof o['agg'] !== 'string') continue
      offers.push({
        agg: o['agg'],
        agg_name: typeof o['agg_name'] === 'string' ? o['agg_name'] : o['agg'],
        model_alias: typeof o['model_alias'] === 'string' ? o['model_alias'] : '',
        api_route: typeof o['api_route'] === 'string' ? o['api_route'] : '',
        ref_url: typeof o['ref_url'] === 'string' ? o['ref_url'] : '',
        fz152: o['fz152'] === true,
        prices: parsePrices(o['prices']),
        providers: Array.isArray(o['providers'])
          ? o['providers'].flatMap((p: unknown) => {
            if (p === null || typeof p !== 'object') return []
            const provider = p as Record<string, unknown>
            if (typeof provider['name'] !== 'string') return []
            return [{
              name: provider['name'],
              quant: typeof provider['quant'] === 'string' ? provider['quant'] : '',
              fz152: provider['fz152'] === true,
              prices: parsePrices(provider['prices']),
            }]
          })
          : [],
      })
    }
    out[modelId] = offers
  }
  return out
}

interface CacheFile {
  fetchedAt: string
  models: SravniModel[]
  offers: Record<string, AggOffer[]>
}

export interface CatalogStoreOptions {
  catalogUrl: string
  offersUrl: string
  /** Файл дискового кэша; undefined — без диска. */
  cachePath?: string
  ttlMs: number
  now?: () => number
  onChange: () => void
  onError?: (error: unknown) => void
}

/**
 * Синхронный снимок каталога и офферов плюс фоновое обновление. `current()`
 * никогда не ждёт сеть: адаптер строит профиль синхронно на каждом запросе.
 */
export class SravniCatalogStore {
  private models: readonly SravniModel[] = []
  private offers: Readonly<Record<string, readonly AggOffer[]>> = {}
  private byId = new Map<string, SravniModel>()
  private fetchedAt = 0
  private pending: Promise<void> | undefined
  private lastError: string | null = null
  private readonly now: () => number

  constructor(private readonly options: CatalogStoreOptions) {
    this.now = options.now ?? Date.now
  }

  /** Последняя ошибка загрузки каталога; null — ошибок нет (или всё загрузилось). */
  error(): string | null {
    return this.lastError
  }

  current(): readonly SravniModel[] {
    return this.models
  }

  get(id: string): SravniModel | undefined {
    return this.byId.get(id)
  }

  offersOf(id: string): readonly AggOffer[] {
    return this.offers[id] ?? []
  }

  revision(): number {
    return this.fetchedAt
  }

  /** Поднять кэш с диска, затем обновить из сети, если он устарел. */
  async start(): Promise<void> {
    const cached = await this.readCache()
    if (cached !== undefined) {
      this.fetchedAt = Date.parse(cached.fetchedAt) || 0
      this.publish(cached.models, cached.offers)
    }
    await this.refresh()
  }

  /** Обновить, если кэш старше ttl (или `force`). Ошибка оставляет прежний снимок. */
  refresh(force = false): Promise<void> {
    if (!force && this.models.length > 0 && this.now() - this.fetchedAt < this.options.ttlMs) return Promise.resolve()
    this.pending ??= Promise.all([
      fetchJson(this.options.catalogUrl).then(parseModels),
      fetchJson(this.options.offersUrl).then(parseOffers),
    ]).then(async ([models, offers]) => {
      this.lastError = null
      this.fetchedAt = this.now()
      this.publish(models, offers)
      await this.writeCache(models, offers)
    }).catch((error: unknown) => {
      this.lastError = error instanceof Error ? error.message : String(error)
      this.options.onError?.(error)
    }).finally(() => { this.pending = undefined })
    return this.pending
  }

  private publish(models: readonly SravniModel[], offers: Readonly<Record<string, readonly AggOffer[]>>): void {
    this.models = models
    this.offers = offers
    this.byId = new Map(models.map(model => [model.id, model] as const))
    this.options.onChange()
  }

  private async readCache(): Promise<CacheFile | undefined> {
    if (this.options.cachePath === undefined) return undefined
    try {
      const parsed = JSON.parse(await readFile(this.options.cachePath, 'utf8')) as CacheFile
      if (!Array.isArray(parsed.models) || parsed.models.length === 0) return undefined
      return parsed
    } catch {
      return undefined
    }
  }

  private async writeCache(models: readonly SravniModel[], offers: Readonly<Record<string, readonly AggOffer[]>>): Promise<void> {
    const path = this.options.cachePath
    if (path === undefined) return
    try {
      const body: CacheFile = {
        fetchedAt: new Date(this.now()).toISOString(),
        models: [...models],
        offers: Object.fromEntries(Object.entries(offers).map(([id, list]) => [id, [...list]])),
      }
      await writeFileAtomic(path, JSON.stringify(body))
    } catch (error) {
      this.options.onError?.(error)
    }
  }
}

/** Цены одной строки выбора (оффер агрегатора или его провайдер). */
export type PriceSource = Prices

/** Вариант выбора провайдера/агрегатора для модели. */
export interface ModelVariant {
  /** `auto:agent`, `auto:chat` или `<agg>:<providerName>`. */
  id: string
  label: string
  /** Короткое человекочитаемое имя для кнопки дропдауна: «Relace (FP4)», «Авто (кэш)». */
  name: string
  agg: AggId | null
  /** Имя провайдера агрегатора; у авто-вариантов null. */
  provider: string | null
  prices: PriceSource
  /** Авто-режим (`auto:agent` / `auto:chat`) или конкретный провайдер. */
  auto: boolean
}

/** Человеческие названия апстримов каталога: `relace` → «Relace», `wafer` → «Wafer». */
const PROVIDER_TITLES: Readonly<Record<string, string>> = {
  relace: 'Relace', pareto: 'Pareto Inference', wafer: 'Wafer', deepinfra: 'DeepInfra',
  novita: 'Novita', baseten: 'Baseten', parasail: 'Parasail', venice: 'Venice',
  together: 'Together', digitalocean: 'DigitalOcean', friendli: 'FriendliAI',
  siliconflow: 'SiliconFlow', fireworks: 'Fireworks', streamlake: 'StreamLake',
  featherless: 'Featherless', coreweave: 'CoreWeave', mancer: 'Mancer',
  'amazon-bedrock': 'Amazon Bedrock', 'google-vertex': 'Google Vertex', 'deepinfra/us': 'DeepInfra (US)',
  anthropic: 'Anthropic', azure: 'Azure', azureglobal: 'Azure (Global)', openrouter: 'OpenRouter',
  alibaba: 'Alibaba', amazon: 'Amazon', baidu: 'Baidu', bytedance: 'ByteDance',
  seed: 'ByteDance Seed', deepseek: 'DeepSeek', yandex: 'Yandex', cloudru: 'Cloud.ru',
  cloud: 'Cloud.ru', polza: 'Polza', nebius: 'Nebius', lambda: 'Lambda',
  morph: 'Morph', ovhcloud: 'OVHcloud', scaleway: 'Scaleway', hyperbolic: 'Hyperbolic',
  inferless: 'Inferless', crocodile: 'Crocodile', atoma: 'Atoma', pavan: 'Pavan',
  ionic: 'Ionic', send: 'Send', criya: 'Criya', gscai: 'GSC AI',
}

/** `fp4`, `nvfp4`, `bf16`, `int4` — квантование: показывается капсом. */
const QUANT_LIKE = /^(?:nvfp|fp|bf|int)\d+$/iu

/** `relace/fp4` → «Relace (FP4)», `deepinfra/fp4/flex` → «DeepInfra (FP4 · Flex)». */
export function humanizeProvider(name: string): string {
  const segments = name.split('/').map(segment => segment.trim()).filter(segment => segment !== '')
  if (segments.length === 0) return name
  const base = segments[0] ?? name
  const baseTitle = PROVIDER_TITLES[base.toLowerCase()] ?? titleCase(base)
  const tags = segments.slice(1)
  if (tags.length === 0) return baseTitle
  const tagsTitle = tags.map(tag => QUANT_LIKE.test(tag)
    ? tag.toUpperCase()
    : PROVIDER_TITLES[tag.toLowerCase()] ?? titleCase(tag)).join(' · ')
  return `${baseTitle} (${tagsTitle})`
}

/** «digitalocean» → «DigitalOcean», «amazon-bedrock» → «Amazon Bedrock». */
function titleCase(value: string): string {
  return value
    .split(/[-_\s]+/u)
    .filter(part => part !== '')
    .map(part => part[0]!.toUpperCase() + part.slice(1))
    .join(' ')
}

/** Стоимость 1М токенов смешанного агентского запроса (10% вход, 85% кэш, 5% выход). */
export function agentCost(p: PriceSource): number {
  const cache = p.tok_cache ?? p.tok_in ?? 0
  return 0.10 * (p.tok_in ?? 0) + 0.85 * cache + 0.05 * (p.tok_out ?? 0)
}

/** Стоимость 1М токенов чат-запроса без кэша (75% вход, 25% выход). */
export function chatCost(p: PriceSource): number {
  return 0.75 * (p.tok_in ?? 0) + 0.25 * (p.tok_out ?? 0)
}

/** «1234.5» → «1 234,5»: целая часть с пробелами, до одного знака после запятой. */
export function formatRub(value: number): string {
  const fixed = Math.round(value * 10) / 10
  const [int, frac] = String(fixed).split('.')
  const grouped = (int ?? '0').replace(/\B(?=(\d{3})+(?!\d))/gu, ' ')
  return frac === undefined ? grouped : `${grouped},${frac}`
}

function priceLabel(p: PriceSource): string {
  const inRub = p.tok_in === null ? '—' : formatRub(p.tok_in)
  const outRub = p.tok_out === null ? '—' : formatRub(p.tok_out)
  return p.tok_cache === null
    ? `${inRub} ₽ / ${outRub} ₽`
    : `${inRub} ₽ / кэш ${formatRub(p.tok_cache)} ₽ / ${outRub} ₽`
}

/**
 * Варианты выбора для модели по активным агрегаторам: два авто (с кэшем и без)
 * плюс конкретные провайдеры, отсортированные по возрастанию стоимости.
 */
export function variantsFor(
  modelId: string,
  offers: readonly AggOffer[],
  active: Readonly<Record<AggId, boolean>>,
  only152fz: boolean,
): ModelVariant[] {
  const visible = offers.filter(offer => {
    if (!(offer.agg in active) || !active[offer.agg as AggId]) return false
    return only152fz ? offer.fz152 : true
  })
  const variants: ModelVariant[] = []
  const cheapest = (cost: (p: PriceSource) => number): AggOffer | undefined => {
    let best: AggOffer | undefined
    let bestValue = Number.POSITIVE_INFINITY
    for (const offer of visible) {
      const value = cost(offer.prices)
      if (value < bestValue) {
        best = offer
        bestValue = value
      }
    }
    return best
  }
  const agent = cheapest(agentCost)
  if (agent !== undefined) {
    variants.push({
      id: 'auto:agent',
      label: `Авто (кэш · ${agent.agg_name} · ${priceLabel(agent.prices)})`,
      name: 'Авто (кэш)',
      agg: agent.agg as AggId,
      provider: null,
      prices: agent.prices,
      auto: true,
    })
  }
  const chat = cheapest(chatCost)
  if (chat !== undefined) {
    variants.push({
      id: 'auto:chat',
      label: `Авто · ${chat.agg_name} · ${priceLabel({ ...chat.prices, tok_cache: null })}`,
      name: 'Авто',
      agg: chat.agg as AggId,
      provider: null,
      prices: chat.prices,
      auto: true,
    })
  }
  const providers: ModelVariant[] = []
  for (const offer of visible) {
    for (const provider of offer.providers) {
      if (only152fz && !provider.fz152) continue
      providers.push({
        id: `${offer.agg}:${provider.name}`,
        label: `${offer.agg_name} · ${humanizeProvider(provider.name)} · ${priceLabel(provider.prices)}`,
        name: humanizeProvider(provider.name),
        agg: offer.agg as AggId,
        provider: provider.name,
        prices: provider.prices,
        auto: false,
      })
    }
  }
  providers.sort((a, b) => chatCost(a.prices) - chatCost(b.prices))
  return [...variants, ...providers]
}

/** Разбор идентификатора варианта: авто или конкретный провайдер агрегатора. */
export function parseVariantId(id: string): { auto: 'agent' | 'chat' | null; agg: AggId | null; provider: string | null } {
  if (id === 'auto:agent') return { auto: 'agent', agg: null, provider: null }
  if (id === 'auto:chat') return { auto: 'chat', agg: null, provider: null }
  const sep = id.indexOf(':')
  const agg = sep > 0 ? id.slice(0, sep) as AggId : null
  if (agg === null || !AGG_IDS.includes(agg)) return { auto: null, agg: null, provider: null }
  const provider = id.slice(sep + 1)
  return { auto: null, agg, provider: provider === '' ? null : provider }
}

export function trimSlash(url: string): string {
  return url.replace(/\/+$/u, '')
}
