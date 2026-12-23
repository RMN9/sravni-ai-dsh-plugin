// Каталог моделей и офферов sravni-ai.ru: публичные JSON по URL из конфига.
// Последний удачный ответ лежит на диске (рядом со spend-файлом в $DSH_HOME),
// чтобы пикер и профиль маршрута не ждали сеть при старте и работали офлайн.
import { readFile } from 'node:fs/promises'
import { writeFileAtomic } from './atomic.ts'
import { googleCatalogModel, googleModelAlias, googleModelEntry, googleOffer, type GoogleModel } from './google.ts'

export type AggId = 'polza' | 'routerai' | 'google'
export const AGG_IDS: readonly AggId[] = ['polza', 'routerai', 'google']

/** Человеческие подписи агрегаторов: единый источник и для сервера, и для UI. */
export const AGG_NAMES: Readonly<Record<AggId, string>> = { polza: 'Polza', routerai: 'RouterAI', google: 'Google AI' }

export interface Prices {
  tok_in: number | null
  tok_out: number | null
  tok_cache: number | null
  /** Ставка за изображение, ₽: медиа-модели тарифицируются за результат, не за токены. */
  img?: number | null
  /** Ставка за секунду (аудио/видео). */
  sec?: number | null
  /** Минимальная стоимость одного запроса. */
  min?: number | null
}

/**
 * Чисто токенная тарификация: только за вход/выход (кэш — тоже токены).
 *
 * Всё остальное (за изображение, за секунду, минимальная стоимость запроса)
 * означает, что пробный запрос может стоить полных денег независимо от
 * объёма. Такие провайдеры проверять нельзя — ни автоматически, ни по кнопке.
 */
export function tokenBilled(prices: Prices): prices is Prices & { tok_in: number; tok_out: number } {
  return prices.tok_in !== null
    && prices.tok_out !== null
    && (prices.img ?? null) === null
    && (prices.sec ?? null) === null
    && (prices.min ?? null) === null
}

/**
 * Минимальная стоимость одного запроса, ₽ (если она заявлена в тарифе).
 *
 * Пробный запрос всё равно оплачивается по `min`: копеечный `max_tokens` её
 * не снижает. Нужна, чтобы честно оценить стоимость проверки и не запускать
 * её там, где называют только «за размер изображения / за секунду».
 */
export function probeFloorRub(prices: Prices): number {
  const values: number[] = []
  if (typeof prices.min === 'number') values.push(prices.min)
  if (typeof prices.img === 'number') values.push(prices.img)
  if (typeof prices.sec === 'number') values.push(prices.sec)
  return values.length === 0 ? 0 : Math.max(...values)
}

/** Модель каталога sravni-ai.ru. */
export interface SravniModel {
  id: string
  name: string
  vendor: string
  category: string
  /**
   * Входные модальности из catalog.json (`in_mod`): `text`, `image`, `audio`,
   * `file`, `video`. Ими gated приём изображений: harness спрашивает у адаптера
   * `inputModalities`, и модель с `['text']` отклоняет вложение картинки
   * («Current model does not support images»).
   */
  in_mod: readonly string[]
  /**
   * Выходные модальности из catalog.json (`out_mod`). Пока не используются
   * адаптером (harness умеет только текстовый ответ), но нужны для медиа-слоя:
   * генерация картинок/видео/речи пойдёт отдельными инструментами.
   */
  out_mod: readonly string[]
  /** Подтип модели из каталога (`text`, `image`, `speech`, `transcription`, …). */
  sub_type: string
  context: number
  tools: boolean
  reasoning: boolean
  reasoning_info: unknown
  best: Prices
}

/** Принимает ли модель изображения на вход (для дескриптора pi-ai). */
export function acceptsImage(model: SravniModel): boolean {
  return model.in_mod.includes('image')
}

/** Провайдер внутри агрегатора (апстрим, через который идёт модель). */
export interface OfferProvider {
  name: string
  quant: string
  prices: Prices
}

/** Оффер агрегатора на модель: alias, цены в ₽ за 1М токенов, провайдеры. */
export interface AggOffer {
  agg: string
  agg_name: string
  model_alias: string
  api_route: string
  ref_url: string
  prices: Prices
  providers: OfferProvider[]
}

const FETCH_TIMEOUT_MS = 90_000

/** Одинаковы ли два списка моделей Google (по значимым полям). */
function sameGoogleList(a: readonly GoogleModel[], b: readonly GoogleModel[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i]!
    const y = b[i]!
    if (x.slug !== y.slug || x.name !== y.name || x.freeTier !== y.freeTier || x.rpm !== y.rpm
      || x.context !== y.context || x.tools !== y.tools || x.image !== y.image) return false
  }
  return true
}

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
  return { tok_in: num(raw['tok_in']), tok_out: num(raw['tok_out']), tok_cache: num(raw['tok_cache']), img: num(raw['img']), sec: num(raw['sec']), min: num(raw['min']) }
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
      // Старый дисковый кэш без `in_mod` остаётся текстовым, пока каталог не
      // обновится (TTL/кнопка «Обновить каталог»).
      in_mod: Array.isArray(raw['in_mod'])
        ? raw['in_mod'].filter((entry): entry is string => typeof entry === 'string')
        : ['text'],
      out_mod: Array.isArray(raw['out_mod'])
        ? raw['out_mod'].filter((entry): entry is string => typeof entry === 'string')
        : [],
      sub_type: typeof raw['sub_type'] === 'string' ? raw['sub_type'] : 'text',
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
        prices: parsePrices(o['prices']),
        providers: Array.isArray(o['providers'])
          ? o['providers'].flatMap((p: unknown) => {
            if (p === null || typeof p !== 'object') return []
            const provider = p as Record<string, unknown>
            if (typeof provider['name'] !== 'string') return []
            return [{
              name: provider['name'],
              quant: typeof provider['quant'] === 'string' ? provider['quant'] : '',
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
  /** Модели каталога как они пришли из catalog.json (без моделей Google). */
  private rawModels: readonly SravniModel[] = []
  private offers: Readonly<Record<string, readonly AggOffer[]>> = {}
  /** Офферы как они пришли из offers.json (без прямого маршрута Google). */
  private rawOffers: Readonly<Record<string, readonly AggOffer[]>> = {}
  private byId = new Map<string, SravniModel>()
  private fetchedAt = 0
  private pending: Promise<void> | undefined
  private lastError: string | null = null
  /**
   * Модели Google AI Studio из google_models.json: что ключ видит, какая у
   * модели бесплатная квота (rpm), контекст и умения. Прямой маршрут Google
   * строится строго по этому списку, а не по моделям каталога.
   */
  private googleList: readonly GoogleModel[] = []
  /** Показывать ли только модели с бесплатным уровнем (тумблер «Free Tier»). */
  private googleFreeTierOnly = false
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

  has(id: string): boolean {
    return this.byId.has(id)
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
    if (!force && this.rawModels.length > 0 && this.now() - this.fetchedAt < this.options.ttlMs) return Promise.resolve()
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

  /**
   * Установить список моделей Google AI Studio из google_models.json.
   *
   * Список приходит целиком: какие модели есть у ключа, их freeTier и rpm.
   * Публикация пересобирает офферы прямого маршрута Google по нему, поэтому
   * смена списка (или тумблера freeTier) — событие `llm/models-updated`.
   */
  setGoogleModels(list: readonly GoogleModel[]): void {
    if (sameGoogleList(this.googleList, list)) return
    this.googleList = list
    this.apply()
  }

  /** Тумблер «Free Tier»: важен только для моделей прямого маршрута Google. */
  setGoogleFreeTier(enabled: boolean): void {
    if (this.googleFreeTierOnly === enabled) return
    this.googleFreeTierOnly = enabled
    this.apply()
  }

  /** Модель прямого маршрута Google по id модели каталога (`google/<slug>`). */
  googleEntry(modelId: string): GoogleModel | undefined {
    const slug = googleModelAlias(modelId)
    return this.googleList.find(entry => entry.slug === slug)
  }

  /** Модели Google AI Studio, которые сейчас идут в прямой маршрут. */
  googleModels(): readonly GoogleModel[] {
    return this.googleList.filter(entry => this.googleOfferAllowed(entry))
  }

  private googleOfferAllowed(entry: GoogleModel): boolean {
    return !this.googleFreeTierOnly || entry.freeTier
  }

  private publish(models: readonly SravniModel[], offers: Readonly<Record<string, readonly AggOffer[]>>): void {
    // Сырые модели каталога лежат отдельно: `models` дополняется моделями
    // Google, которых каталог ещё не знает (список Google шире каталога), и
    // при повторной публикации их нельзя считать моделями каталога.
    this.rawModels = models
    this.rawOffers = offers
    this.apply()
  }

  /** Пересобрать снимок: модели каталога + прямой маршрут Google. */
  private apply(): void {
    const merged = [...this.rawModels]
    const byId = new Map(merged.map(model => [model.id, model] as const))
    const googleOffers: Record<string, readonly AggOffer[]> = {}
    for (const entry of this.googleList) {
      if (!this.googleOfferAllowed(entry)) continue
      // Сначала модель каталога (её имя/контекст уже проверены сайтом), а если
      // каталог её ещё не знает — запись из списка Google.
      const found = merged.findIndex(model => googleCatalogModel(model) && googleModelAlias(model.id) === entry.slug)
      const match = found === -1 ? undefined : merged[found]
      const model = match === undefined ? googleModelEntry(entry) : match
      if (found === -1) {
        merged.push(model)
        byId.set(model.id, model)
      } else {
        // Кто получил снимок до setGoogleModels (или каталог с прежним кэшем),
        // тоже должен видеть валидный лимит, а не только синтезированные модели.
        merged[found] = model
        byId.set(model.id, model)
      }
      googleOffers[model.id] = [googleOffer(model.id)]
    }
    this.models = merged
    this.byId = byId
    this.offers = { ...this.rawOffers, ...googleOffers }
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
  /** Имя для кнопки дропдауна: каталожное (`relace/fp4`) либо `Авто (кэш)`. */
  name: string
  agg: AggId | null
  /** Имя провайдера агрегатора; у авто-вариантов null. */
  provider: string | null
  prices: PriceSource
  /** Авто-режим (`auto:agent` / `auto:chat`) или конкретный провайдер. */
  auto: boolean
}

/*
 * Здесь жил `humanizeProvider`: он превращал каталожное `relace/fp4` в
 * «Relace (FP4)», а `deepinfra/fp4/flex` — в «DeepInfra (FP4 · Flex)»,
 * разложив хвост тарифа на подписи-бейджи по словарю `PROVIDER_TITLES`.
 *
 * Удалён: разложение хвоста на бейджи — приём САЙТА, который рисует плашки
 * поверх той же строки каталога. В плагине такого оформления нет, а пересказ
 * строки врёт на любом суффиксе, которого нет в словаре: `mxfp4` → «Mxfp4»,
 * `us/fast` → «Us (Fast)», `fp8/us-east-1` → «Fp8 (Us East 1)» — то есть
 * регион и режим выдавались за имя провайдера. Словарь к тому же устаревает
 * молча: новый суффикс просто перестаёт расшифровываться.
 *
 * Замены нет: имя показывается дословно (`provider.name`) везде — в списке
 * тарифов, в логе, в стоп-кране и в поповере. Расшифровка тира — в глоссарии
 * на сайте. Источник имени — `offers.json`, который модуль тянет с сайта;
 * что взяли, то и показываем.
 */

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
): ModelVariant[] {
  const visible = offers.filter(offer => offer.agg in active && active[offer.agg as AggId] === true)
  const variants: ModelVariant[] = []
  /** Кандидат-цена: провайдер оффера, а без провайдеров — тариф оффера. */
  const candidates = (cost: (p: PriceSource) => number): { offer: AggOffer; provider: string | null; prices: PriceSource } | undefined => {
    let best: { offer: AggOffer; provider: string | null; prices: PriceSource } | undefined
    let bestValue = Number.POSITIVE_INFINITY
    for (const offer of visible) {
      const pool = offer.providers.length > 0 ? offer.providers.map(entry => ({ name: entry.name, prices: entry.prices })) : [{ name: null, prices: offer.prices }]
      for (const entry of pool) {
        const value = cost(entry.prices)
        if (value < bestValue) {
          best = { offer, provider: entry.name, prices: entry.prices }
          bestValue = value
        }
      }
    }
    return best
  }
  // «Авто (кэш)»: лучший провайдер по weighted-цене с кэшем — иначе у модели
  // с дешёвым входом, но дорогим кэшем на дефолтном провайдере агрегатора
  // (например, GLM 5.3 Flash в Polza) выбирается провайдер не с тем кэшем.
  const agent = candidates(agentCost)
  if (agent !== undefined) {
    // Имя провайдера — дословно каталожное, как и в списке тарифов ниже.
    const who = agent.provider === null ? agent.offer.agg_name : `${agent.offer.agg_name} · ${agent.provider}`
    variants.push({
      id: 'auto:agent',
      label: `Авто (кэш · ${who} · ${priceLabel(agent.prices)})`,
      name: 'Авто (кэш)',
      agg: agent.offer.agg as AggId,
      provider: agent.provider,
      prices: agent.prices,
      auto: true,
    })
  }
  const chat = candidates(chatCost)
  if (chat !== undefined) {
    variants.push({
      id: 'auto:chat',
      label: `Авто · ${chat.offer.agg_name} · ${priceLabel({ ...chat.prices, tok_cache: null })}`,
      name: 'Авто',
      agg: chat.offer.agg as AggId,
      provider: chat.provider,
      prices: chat.prices,
      auto: true,
    })
  }
  const providers: ModelVariant[] = []
  for (const offer of visible) {
    for (const provider of offer.providers) {
      providers.push({
        id: `${offer.agg}:${provider.name}`,
        // Имя тарифа — дословно из каталога: `doubleword/fp4/us`.
        //
        // Здесь стоял `humanizeProvider`, дававший «Doubleword (FP4 · US)».
        // Разложение на бейджи — приём САЙТА: там `fp4` и `us` рисуются
        // отдельными плашками поверх той же строки каталога. В плагине такого
        // оформления нет, и любая попытка его повторить превращает точную
        // запись в пересказ, который врёт на незнакомых суффиксах:
        // `mxfp4` → «Mxfp4», `us/fast` → «Us (Fast)», `fp8/us-east-1` →
        // «Fp8 (Us East 1)». Модуль тянет каталог с сайта — что взяли, то и
        // показываем. Расшифровка тира — в глоссарии на сайте.
        label: `${offer.agg_name} · ${provider.name} · ${priceLabel(provider.prices)}`,
        name: provider.name,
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
