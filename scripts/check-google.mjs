// Проверка прямого маршрута Google AI без сети и без harness: лимитер
// (паузы между запросами, экспонента повтора, разбор `Retry-After`, интервал по
// RPM) и список моделей из google_models.json (разбор, оффер, запись каталога).
//
//   node scripts/check-google.mjs
//
// Вход — `src/throttle.ts` и `src/google.ts`; первый собирается отдельно, а
// сборка Google читает `lib/google.js` со свежей зависимостью `lib/catalog-*.js`.
// Перед проверкой выполнить `pnpm build`.
import { execFileSync } from 'node:child_process'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
// @ts-check
const here = new URL('.', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/u, '$1').replace(/\//gu, '\\').replace(/\\$/u, '')
const root = join(here, '..')
const tmp = join(root, '.guard-test')
const tsdown = join(root, 'node_modules', 'tsdown', 'dist', 'run.mjs')

rmSync(tmp, { recursive: true, force: true })
for (const [source, sub] of [['src/throttle.ts', 'throttle'], ['src/provider.ts', 'provider']]) {
  const outDir = join(tmp, sub)
  try {
    execFileSync(process.execPath, [tsdown, source, '--format', 'esm', '--out-dir', outDir, '--no-dts', '--config', 'false'], {
      cwd: root,
      stdio: ['ignore', 'ignore', 'ignore'],
    })
  } catch {
    try {
      execFileSync(process.execPath, [tsdown, source, '--format', 'esm', '--out-dir', outDir, '--no-dts'], {
        cwd: root,
        stdio: ['ignore', 'ignore', 'ignore'],
      })
    } catch { /* файл проверяем ниже */ }
  }
}
let mod
try {
  mod = await import(`file://${join(tmp, 'throttle', 'throttle.js').replace(/\\/gu, '/')}`)
} catch (error) {
  console.error('не удалось собрать лимитер Google для проверки:', error.message)
  process.exit(2)
}
const { googleBackoffMs, googleGapMs, GoogleLimiter, isFreeTierLimit, isRateLimitError, retryAfterMs } = mod
let models
try {
  models = await import(`file://${join(root, 'lib', 'google.js').replace(/\\/gu, '/')}`)
} catch (error) {
  console.error('не удалось загрузить сборку Google для проверки:', error.message)
  process.exit(2)
}
const {
  GOOGLE_API, GOOGLE_DEFAULT_BASE_URL, GOOGLE_PROVIDER_ID,
  googleCatalogModel, googleModelAlias, googleModelEntry, googleOffer, parseGoogleModels,
} = models
let provider
try {
  provider = await import(`file://${join(tmp, 'provider', 'provider.js').replace(/\\/gu, '/')}`)
} catch (error) {
  console.error('не удалось собрать дескриптор моделей для проверки:', error.message)
  process.exit(2)
}
const { toPiModel, buildSravniProfile, ensureGoogleThoughtSignatures, SravniAdapter, routeOf, canonicalGoogleReplayChunk } = provider

let failed = 0
const eq = (name, expect, actual) => {
  const ok = expect === actual || (expect !== null && typeof expect === 'object' && JSON.stringify(expect) === JSON.stringify(actual))
  if (!ok) failed += 1
  console.log(`${ok ? '✓' : '✗'} ${name.padEnd(44)} ожид: ${expect} факт: ${actual}`)
}

// Интервал модели: Pro реже, Lite плотнее, остальные посередине.
eq('интервал Pro', 15000, googleGapMs('google/gemini-3.5-pro'))
eq('интервал Flash-Lite', 5000, googleGapMs('google/gemini-3.5-flash-lite'))
eq('интервал Flash', 7500, googleGapMs('google/gemini-3.5-flash'))
eq('интервал: алиас без вендора', 5000, googleGapMs('gemini-3.5-flash-lite'))

// Экспонента: 2 с, 4 с, 8 с … не выше 30 с.
eq('повтор 1', 2000, googleBackoffMs(1))
eq('повтор 2', 4000, googleBackoffMs(2))
eq('повтор 3', 8000, googleBackoffMs(3))
eq('повтор 5 упирается в предел', 30000, googleBackoffMs(5))
eq('повтор 0 не ломает формулу', 2000, googleBackoffMs(0))

// Признаки отказа по лимиту.
eq('429 — лимит', true, isRateLimitError(429, ''))
eq('RESOURCE_EXHAUSTED — лимит', true, isRateLimitError(400, 'RESOURCE_EXHAUSTED: quota'))
eq('400 без текста лимита — не лимит', false, isRateLimitError(400, 'invalid request'))
eq('free tier в тексте', true, isFreeTierLimit('Quota exceeded for free_tier requests'))
eq('обычная ошибка не лимит free tier', false, isFreeTierLimit('invalid request'))

// Retry-After: секунды, HTTP-дата, мусор и предел 60 с.
eq('Retry-After секундами', 3000, retryAfterMs('3', 0))
eq('Retry-After 0', 0, retryAfterMs('0', 0))
eq('Retry-After не число и не дата', undefined, retryAfterMs('скоро'))
eq('Retry-After пустая строка', undefined, retryAfterMs('  '))
eq('Retry-After отсутствует', undefined, retryAfterMs(null))
eq('Retry-After ограничен минутой', 60000, retryAfterMs('120', 0))
{
  const at = Date.parse('Tue, 01 Jan 2030 00:00:00 GMT')
  eq('Retry-After HTTP-дата', 3000, retryAfterMs(new Date(at + 3000).toUTCString(), at))
}

// Лимитер: очередь по модели, интервал, «горячая» модель после 429.
{
  let clock = 0
  const waits = []
  const limiter = new GoogleLimiter({
    now: () => clock,
    wait: async (ms) => { waits.push(ms); clock += ms },
    gapMs: () => 5000,
  })
  await limiter.acquire('g1')
  await limiter.acquire('g1')
  eq('второй запрос выждал интервал', 5000, waits[0])
  eq('модель под интервалом', 5000, limiter.intervalOf('g1'))
  eq('другая модель не ждала', undefined, waits[1])

  limiter.markHot('g1')
  eq('горячая модель — интервал вдвое', 10000, limiter.intervalOf('g1'))
  eq('горячая модель помечена', true, limiter.isHot('g1'))
  eq('чужая модель не горячая', false, limiter.isHot('g2'))
  await limiter.acquire('g1')
  eq('после 429 пауза вдвое', 10000, waits[waits.length - 1])

  // `Retry-After` важнее экспоненты.
  eq('задержка повтора по заголовку', 3000, limiter.retryDelayMs(1, '3'))
  eq('задержка повтора по экспоненте', 2000, limiter.retryDelayMs(1, null))
  const waited = await limiter.retryWait(2, null)
  eq('retryWait вернул задержку', 4000, waited)
}

// Отбор моделей: в прямой маршрут идут только текстовые чат-модели Google.
{
  const model = (id, extra = {}) => ({
    id, name: id, vendor: 'google', category: 'text', in_mod: ['text'], out_mod: ['text'],
    sub_type: 'text', context: 1_000_000, tools: true, reasoning: false, reasoning_info: null,
    best: { tok_in: null, tok_out: null, tok_cache: null }, ...extra,
  })
  eq('текстовая Gemini — запись Google', true, googleCatalogModel(model('google/gemini-3.5-flash-lite')))
  eq('не Google-вендор', false, googleCatalogModel(model('openai/gpt-5', { vendor: 'openai' })))
  eq('категория не text', false, googleCatalogModel(model('google/foo', { category: 'image' })))
  eq('алиас снимает префикс', 'gemini-3.5-flash-lite', googleModelAlias('google/gemini-3.5-flash-lite'))
  eq('алиас снимает тильду', 'gemini-3.5-flash-lite', googleModelAlias('~google/gemini-3.5-flash-lite'))
  eq('алиас без вендора', 'gemini-3.5-flash-lite', googleModelAlias('gemini-3.5-flash-lite'))

  // Оффер прямого маршрута: агрегатор google, один провайдер, цен нет.
  const offer = googleOffer('google/gemini-3.5-flash-lite')
  eq('оффер — google', 'google', offer.agg)
  eq('оффер — путь native Gemini API', '/v1beta/models/{model}:streamGenerateContent', offer.api_route)
  eq('оффер — один провайдер', 'AI Studio', offer.providers.map(p => p.name).join(','))
  eq('оффер — цен нет', 'null/null/null', `${offer.prices.tok_in}/${offer.prices.tok_out}/${offer.prices.tok_cache}`)

  // Разбор google_models.json.
  const parsed = parseGoogleModels({
    models: [
      { slug: 'gemini-3.5-flash-lite', name: 'Gemini 3.5 Flash Lite', freeTier: true, rpm: 12, context: 1_000_000, tools: true, image: true },
      { slug: 'gemini-3.5-flash-lite', name: 'дубль', freeTier: false, rpm: 0, context: 0, tools: false, image: false },
      { slug: '  ', name: 'пусто' },
      null,
      { slug: 'gemini-3.1-pro-preview', name: '', freeTier: false, rpm: -1, context: 'много' },
    ],
  })
  eq('разбор — дубль отброшен', 2, parsed?.length)
  eq('разбор — freeTier и rpm', 'true/12', `${parsed?.[0]?.freeTier}/${parsed?.[0]?.rpm}`)
  eq('разбор — имя по умолчанию = slug', 'gemini-3.1-pro-preview', parsed?.[1]?.name)
  eq('разбор — плохой rpm = 0', 0, parsed?.[1]?.rpm)
  eq('разбор — плохой context = 0', 0, parsed?.[1]?.context)
  eq('разбор — нет models', undefined, parseGoogleModels({}))
  eq('разбор — пустой список', undefined, parseGoogleModels({ models: [] }))
  eq('разбор — не объект', undefined, parseGoogleModels(null))

  // Запись SravniModel по строке списка.
  const entry = { slug: 'gemma-4-26b-a4b-it', name: 'Gemma 4 26B', freeTier: true, rpm: 8, context: 262_144, tools: true, image: false }
  const row = googleModelEntry(entry)
  eq('запись — id каталога', 'google/gemma-4-26b-a4b-it', row.id)
  eq('запись — вендор и категория', 'google/text', `${row.vendor}/${row.category}`)
  eq('запись — без картинок', 'text', row.in_mod.join(','))
  eq('запись — контекст из списка', 262_144, row.context)
  eq('запись — цены пустые', 'null', String(row.best.tok_in))
  eq('запись — без maxImageBytes (лимит на профиле)', undefined, googleModelEntry({ ...entry, image: true }).maxImageBytes)

  // Штатная схема встроенного провайдера google из pi-ai: без подмены URL и без
  // каталожного префикса в id модели.
  eq('провайдер — штатный google', 'google', GOOGLE_PROVIDER_ID)
  eq('api — штатный google-generative-ai', 'google-generative-ai', GOOGLE_API)
  eq('baseUrl — штатный pi-ai', 'https://generativelanguage.googleapis.com/v1beta', GOOGLE_DEFAULT_BASE_URL)
}

// Штатная модель pi-ai google для записи SravniModel: чистый id и его api.
{
  const entry = { slug: 'gemini-3.5-flash-lite', name: 'Gemini 3.5 Flash Lite', freeTier: true, rpm: 12, context: 1_048_576, tools: true, image: true }
  const record = googleModelEntry(entry)
  eq('модель — id каталога с префиксом', 'google/gemini-3.5-flash-lite', record.id)
  eq('модель — чистый id для SDK', 'gemini-3.5-flash-lite', googleModelAlias(record.id))
  eq('модель — алиас совпадает со slug', entry.slug, googleOffer(record.id).model_alias)
}

// Дескриптор модели на маршруте sravni-google: штатные api/baseUrl/уровни
// рассуждений pi-ai, чистый id у Google SDK, id каталога у harness.
{
  const entry = { slug: 'gemini-3.5-flash-lite', name: 'Gemini 3.5 Flash Lite', freeTier: true, rpm: 12, context: 1_048_576, tools: true, image: true }
  const record = googleModelEntry(entry)
  const piModel = toPiModel(record, googleOffer(record.id), 'google', 'https://example.invalid')
  eq('дескриптор — чистый id модели', 'gemini-3.5-flash-lite', piModel.id)
  eq('дескриптор — api штатного google', 'google-generative-ai', piModel.api)
  eq('дескриптор — baseUrl штатного google', 'https://generativelanguage.googleapis.com/v1beta', piModel.baseUrl)
  eq('дескриптор — маршрут harness', routeOf('google'), piModel.provider)
  eq('дескриптор — рассуждения как у штатной google', true, piModel.reasoning)
  eq('дескриптор — уровни как у штатной google', 'minimal,low,medium,high', Object.entries(piModel.thinkingLevelMap ?? {}).filter(([, v]) => v !== null).map(([k]) => k).join(','))
  eq('дескриптор — без своего maxImageBytes', undefined, piModel.maxImageBytes)
  eq('дескриптор — без compat агрегаторов', undefined, piModel.compat)

  const profile = buildSravniProfile({
    agg: 'google',
    baseURL: 'https://example.invalid',
    models: [piModel],
    keyRef: 'SRAVNI_GOOGLE_API_KEY',
    displayName: 'Google',
    catalogEntry: id => (id === record.id || id === piModel.id ? record : undefined),
    onPayload: (_state, payload) => payload,
  }, provider.SRAVNI_AUTH)
  eq('профиль — ключ провайдера = маршрут', routeOf('google'), profile.piProvider.id)
  eq('профиль — baseUrl штатного google', 'https://generativelanguage.googleapis.com/v1beta', profile.piProvider.baseUrl)
  eq('профиль — модель с api штатного google', 'google-generative-ai', profile.piProvider.getModels()[0]?.api)
  eq('профиль — лимит одного изображения 20 МиБ', 20 * 1024 * 1024, profile.requestImageMaxBytes)
  eq('профиль — бюджет запроса на изображения 20 МиБ', 20 * 1024 * 1024, profile.maxRequestImageBytes)
  eq('профиль — весь бюджет на одну картинку', 1, profile.requestImageBudgetCount)

  const free = buildSravniProfile({
    agg: 'google',
    baseURL: 'https://example.invalid',
    models: [piModel],
    keyRef: 'SRAVNI_GOOGLE_API_KEY',
    displayName: 'Google',
    retryPolicy: { mode: 'normal', maxRetries: 0 },
    onPayload: (_state, payload) => payload,
  }, provider.SRAVNI_AUTH)
  eq('профиль — Free Tier без повторов harness', 0, free.retryPolicy.maxRetries)
}

// Replay-состояние finish-чанка: каталожный id в `model` и чистый id в
// `responseModel`, чтобы многошаговые вызовы Google проходили без деградации.
{
  const finish = {
    type: 'finish',
    reason: { kind: 'stop' },
    replayState: {
      response: { kind: 'pi-ai', version: 2, api: 'google-generative-ai', provider: 'sravni-google', model: 'gemini-3.5-flash-lite', stopReason: 'stop' },
      blocks: [],
    },
  }
  const mapped = canonicalGoogleReplayChunk(finish)
  eq('replay — id канонический', 'google/gemini-3.5-flash-lite', mapped.replayState.response.model)
  eq('replay — responseModel чистый id', 'gemini-3.5-flash-lite', mapped.replayState.response.responseModel)
  eq('replay — прочие поля сохранены', 'stop', mapped.replayState.response.stopReason)
  eq('replay — повтор идемпотентен', true, canonicalGoogleReplayChunk(mapped) === mapped)
  eq('replay — не finish не меняется', 'usage', canonicalGoogleReplayChunk({ type: 'usage', usage: {} }).type)
  const plain = { type: 'finish', reason: { kind: 'stop' } }
  eq('replay — без replayState не меняется', true, canonicalGoogleReplayChunk(plain) === plain)
}

// Страховка подписи functionCall в истории Google: отсутствующая или пустая
// подпись заменяется официальным маркером Google AI Studio, существующая
// (включая snake_case) не затирается, текстовые части не трогаются.
{
  const payload = {
    contents: [
      { role: 'user', parts: [{ text: 'привет' }] },
      {
        role: 'model',
        parts: [
          { text: 'звоню', thoughtSignature: 'c2ln' },
          { functionCall: { name: 'a', args: {} } },
          { functionCall: { name: 'b', args: {} }, thoughtSignature: '' },
          { functionCall: { name: 'c', args: {} }, thought_signature: 'c2ln' },
          { functionCall: { name: 'd', args: {} }, thoughtSignature: 'keep-me' },
          { text: 'без вызова' },
        ],
      },
      { role: 'user', parts: [{ functionCall: { name: 'x', args: {} } }] },
    ],
  }
  ensureGoogleThoughtSignatures(payload)
  const parts = payload.contents[1].parts
  eq('страховка — functionCall без подписи', 'skip_thought_signature_validator', parts[1].thoughtSignature)
  eq('страховка — пустая подпись заменена', 'skip_thought_signature_validator', parts[2].thoughtSignature)
  eq('страховка — snake_case подпись не трогаем', 'c2ln', parts[3].thought_signature)
  eq('страховка — валидная подпись сохранена', 'keep-me', parts[4].thoughtSignature)
  eq('страховка — текст без functionCall не тронут', 'c2ln', parts[0].thoughtSignature)
  eq('страховка — текст без подписи не тронут', undefined, parts[5].thoughtSignature)
  eq('страховка — user-роль: текст не тронут', undefined, payload.contents[0].parts[0].thoughtSignature)
  eq('страховка — functionCall в user-роли подписан', 'skip_thought_signature_validator', payload.contents[2].parts[0].thoughtSignature)
  ensureGoogleThoughtSignatures(payload)
  eq('страховка — повтор идемпотентен', 'skip_thought_signature_validator', parts[1].thoughtSignature)
  eq('страховка — без contents не падает', undefined, ensureGoogleThoughtSignatures({ model: 'gemini' }))
  eq('страховка — null не падает', undefined, ensureGoogleThoughtSignatures(null))
}

// Нативный запрос Google через штатный pi-ai google-generative-ai: чистый
// endpoint без префикса `google/`.
{
  const { googleGenerativeAIApi } = await import('@earendil-works/pi-ai/api/google-generative-ai.lazy')
  const seen = []
  const fakeFetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input?.url ?? String(input)
    seen.push({ url, body: JSON.parse(String(init?.body ?? '{}')) })
    return new Response('data: {"error":{"code":400,"message":"fake"}}\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } })
  }
  const entry = { slug: 'gemini-3.5-flash-lite', name: 'Gemini 3.5 Flash Lite', freeTier: true, rpm: 12, context: 1_048_576, tools: true, image: true }
  const record = googleModelEntry(entry)
  const piModel = toPiModel(record, googleOffer(record.id), 'google', 'https://example.invalid')
  const ctx = {
    messages: [
      { role: 'user', content: 'hi' },
      {
        role: 'assistant', api: piModel.api, provider: piModel.provider, model: piModel.id,
        content: [{ type: 'toolCall', id: 't1', name: 'f', arguments: {} }],
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        stopReason: 'toolUse', timestamp: Date.now(),
      },
      { role: 'toolResult', toolCallId: 't1', toolName: 'f', content: [{ type: 'text', text: 'ok' }], isError: false, timestamp: Date.now() },
    ],
  }
  const stream = googleGenerativeAIApi().stream(piModel, ctx, {
    apiKey: 'key',
    fetch: fakeFetch,
    onPayload: (payload) => ensureGoogleThoughtSignatures(payload),
  })
  for await (const _event of stream) { /* дочитать поток */ }
  const request = seen[0]
  eq('сеть — endpoint штатного Gemini API', 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:streamGenerateContent?alt=sse', request?.url)
  eq('сеть — тело без префикса google', false, JSON.stringify(request?.body ?? {}).includes('google/'))
  const parts = request?.body?.contents?.flatMap?.(content => content?.parts ?? []) ?? []
  const call = parts.find(part => part?.functionCall !== undefined)
  eq('сеть — functionCall в истории получил подпись', 'skip_thought_signature_validator', call?.thoughtSignature)
}
// Интервал по RPM из google_models.json: 60 000 / rpm, не меньше секунды.
{
  let clock = 0
  const waits = []
  const limiter = new GoogleLimiter({
    now: () => clock,
    wait: async (ms) => { waits.push(ms); clock += ms },
    gapMs: () => 7500,
  })
  eq('RPM 12 → 5 с', 5000, limiter.intervalOf('g1', 12))
  eq('RPM 4 → 15 с', 15000, limiter.intervalOf('g1', 4))
  eq('RPM 0 → класс модели', 7500, limiter.intervalOf('g1', 0))
  eq('RPM нет → класс модели', 7500, limiter.intervalOf('g1'))
  eq('RPM 1000 → не меньше секунды', 1000, limiter.intervalOf('g1', 1000))
  await limiter.acquire('g2', 12)
  await limiter.acquire('g2', 12)
  eq('очередь ждёт по RPM', 5000, waits[0])
  limiter.markHot('g2')
  eq('горячая модель — RPM вдвое', 10000, limiter.intervalOf('g2', 12))
}

rmSync(tmp, { recursive: true, force: true })
if (failed > 0) {
  console.error(`\n${failed} проверок не прошло`)
  process.exit(1)
}
console.log('\nвсе проверки прошли')
