import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { LlmError, assertUsableApiKey, resolveRetryPolicy } from "@deepseek-ai/dsh-llm";
import { credentialRef } from "@deepseek-ai/dsh-credentials";
import { launchEnvironmentOf } from "@deepseek-ai/dsh-launch-environment";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import z from "@deepseek-ai/schemastery";
import { AsyncLocalStorage } from "node:async_hooks";
import { PiAiAdapter } from "@deepseek-ai/dsh-llm-pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
// src/atomic.ts
const TRANSIENT = /* @__PURE__ */ new Set([
	"EPERM",
	"EBUSY",
	"EACCES"
]);
const RETRY_MS = 2e3;
async function writeFileAtomic(path, content, platform = process.platform) {
	await mkdir(dirname(path), { recursive: true });
	const tmp = `${path}.${randomBytes(6).toString("hex")}.tmp`;
	await writeFile(tmp, content);
	const deadline = Date.now() + RETRY_MS;
	for (let delay = 20;; delay = Math.min(delay * 2, 250)) try {
		await rename(tmp, path);
		return;
	} catch (error) {
		const code = error.code ?? "";
		if (platform !== "win32" || !TRANSIENT.has(code) || Date.now() + delay > deadline) {
			await rm(tmp, { force: true }).catch(() => {});
			throw error;
		}
		await new Promise((resolve) => setTimeout(resolve, delay));
	}
}
// src/catalog.ts
const AGG_IDS = ["polza", "routerai"];
const FETCH_TIMEOUT_MS = 9e4;
/**
* nginx sravni-ai.ru отдаёт 403 на «не-браузерные» запросы: дефолтный
* `user-agent` Node/undici и отсутствие `referer` блокируются на уровне
* `/data/*.json`. Подделываем минимальный браузерный профиль и добавляем
* кэш-бастер `?t=` — как это делает собственный фронтенд sravni-ai.ru.
*/
const BROWSER_HEADERS = {
	"user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
	accept: "*/*",
	"accept-language": "ru-RU,ru;q=0.9",
	referer: "https://sravni-ai.ru/models/",
	"sec-fetch-dest": "empty",
	"sec-fetch-mode": "cors",
	"sec-fetch-site": "same-origin"
};
/** Добавить кэш-бастер `?t=<мс>` к URL (учитывая уже существующий query). */
function cacheBuster(url) {
	return `${url}${url.includes("?") ? "&" : "?"}t=${Date.now()}`;
}
async function fetchJson(url) {
	const response = await fetch(cacheBuster(url), {
		headers: BROWSER_HEADERS,
		signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
	});
	if (!response.ok) throw new Error(`sravni-ai.ru ответил HTTP ${response.status} на ${url}`);
	return await response.json();
}
function parsePrices(value) {
	const raw = value !== null && typeof value === "object" ? value : {};
	const num = (input) => {
		const parsed = typeof input === "number" ? input : typeof input === "string" ? Number.parseFloat(input) : NaN;
		return Number.isFinite(parsed) ? parsed : null;
	};
	return {
		tok_in: num(raw["tok_in"]),
		tok_out: num(raw["tok_out"]),
		tok_cache: num(raw["tok_cache"])
	};
}
function parseModels(value) {
	if (!Array.isArray(value)) throw new Error("catalog.json: ожидался массив моделей");
	return value.flatMap((entry) => {
		if (entry === null || typeof entry !== "object") return [];
		const raw = entry;
		const id = typeof raw["id"] === "string" ? raw["id"] : "";
		if (id === "") return [];
		return [{
			id,
			name: typeof raw["name"] === "string" ? raw["name"] : id,
			vendor: typeof raw["vendor"] === "string" ? raw["vendor"] : "",
			category: typeof raw["category"] === "string" ? raw["category"] : "text",
			context: typeof raw["context"] === "number" && Number.isFinite(raw["context"]) ? raw["context"] : 0,
			tools: raw["tools"] === true,
			reasoning: raw["reasoning"] === true,
			reasoning_info: raw["reasoning_info"],
			best: parsePrices(raw["best"])
		}];
	});
}
function parseOffers(value) {
	if (value === null || typeof value !== "object") throw new Error("offers.json: ожидался словарь офферов");
	const out = {};
	for (const [modelId, raw] of Object.entries(value)) {
		if (!Array.isArray(raw)) continue;
		const offers = [];
		for (const entry of raw) {
			if (entry === null || typeof entry !== "object") continue;
			const o = entry;
			if (typeof o["agg"] !== "string") continue;
			offers.push({
				agg: o["agg"],
				agg_name: typeof o["agg_name"] === "string" ? o["agg_name"] : o["agg"],
				model_alias: typeof o["model_alias"] === "string" ? o["model_alias"] : "",
				api_route: typeof o["api_route"] === "string" ? o["api_route"] : "",
				ref_url: typeof o["ref_url"] === "string" ? o["ref_url"] : "",
				fz152: o["fz152"] === true,
				prices: parsePrices(o["prices"]),
				providers: Array.isArray(o["providers"]) ? o["providers"].flatMap((p) => {
					if (p === null || typeof p !== "object") return [];
					const provider = p;
					if (typeof provider["name"] !== "string") return [];
					return [{
						name: provider["name"],
						quant: typeof provider["quant"] === "string" ? provider["quant"] : "",
						fz152: provider["fz152"] === true,
						prices: parsePrices(provider["prices"])
					}];
				}) : []
			});
		}
		out[modelId] = offers;
	}
	return out;
}
/**
* Синхронный снимок каталога и офферов плюс фоновое обновление. `current()`
* никогда не ждёт сеть: адаптер строит профиль синхронно на каждом запросе.
*/
var SravniCatalogStore = class {
	options;
	models = [];
	offers = {};
	byId = /* @__PURE__ */ new Map();
	fetchedAt = 0;
	pending;
	lastError = null;
	now;
	constructor(options) {
		this.options = options;
		this.now = options.now ?? Date.now;
	}
	/** Последняя ошибка загрузки каталога; null — ошибок нет (или всё загрузилось). */
	error() {
		return this.lastError;
	}
	current() {
		return this.models;
	}
	get(id) {
		return this.byId.get(id);
	}
	offersOf(id) {
		return this.offers[id] ?? [];
	}
	revision() {
		return this.fetchedAt;
	}
	/** Поднять кэш с диска, затем обновить из сети, если он устарел. */
	async start() {
		const cached = await this.readCache();
		if (cached !== void 0) {
			this.fetchedAt = Date.parse(cached.fetchedAt) || 0;
			this.publish(cached.models, cached.offers);
		}
		await this.refresh();
	}
	/** Обновить, если кэш старше ttl (или `force`). Ошибка оставляет прежний снимок. */
	refresh(force = false) {
		if (!force && this.models.length > 0 && this.now() - this.fetchedAt < this.options.ttlMs) return Promise.resolve();
		this.pending ??= Promise.all([fetchJson(this.options.catalogUrl).then(parseModels), fetchJson(this.options.offersUrl).then(parseOffers)]).then(async ([models, offers]) => {
			this.lastError = null;
			this.fetchedAt = this.now();
			this.publish(models, offers);
			await this.writeCache(models, offers);
		}).catch((error) => {
			this.lastError = error instanceof Error ? error.message : String(error);
			this.options.onError?.(error);
		}).finally(() => {
			this.pending = void 0;
		});
		return this.pending;
	}
	publish(models, offers) {
		this.models = models;
		this.offers = offers;
		this.byId = new Map(models.map((model) => [model.id, model]));
		this.options.onChange();
	}
	async readCache() {
		if (this.options.cachePath === void 0) return void 0;
		try {
			const parsed = JSON.parse(await readFile(this.options.cachePath, "utf8"));
			if (!Array.isArray(parsed.models) || parsed.models.length === 0) return void 0;
			return parsed;
		} catch {
			return;
		}
	}
	async writeCache(models, offers) {
		const path = this.options.cachePath;
		if (path === void 0) return;
		try {
			const body = {
				fetchedAt: new Date(this.now()).toISOString(),
				models: [...models],
				offers: Object.fromEntries(Object.entries(offers).map(([id, list]) => [id, [...list]]))
			};
			await writeFileAtomic(path, JSON.stringify(body));
		} catch (error) {
			this.options.onError?.(error);
		}
	}
};
/** Человеческие названия апстримов каталога: `relace` → «Relace», `wafer` → «Wafer». */
const PROVIDER_TITLES = {
	relace: "Relace",
	pareto: "Pareto Inference",
	wafer: "Wafer",
	deepinfra: "DeepInfra",
	novita: "Novita",
	baseten: "Baseten",
	parasail: "Parasail",
	venice: "Venice",
	together: "Together",
	digitalocean: "DigitalOcean",
	friendli: "FriendliAI",
	siliconflow: "SiliconFlow",
	fireworks: "Fireworks",
	streamlake: "StreamLake",
	featherless: "Featherless",
	coreweave: "CoreWeave",
	mancer: "Mancer",
	"amazon-bedrock": "Amazon Bedrock",
	"google-vertex": "Google Vertex",
	"deepinfra/us": "DeepInfra (US)",
	anthropic: "Anthropic",
	azure: "Azure",
	azureglobal: "Azure (Global)",
	openrouter: "OpenRouter",
	alibaba: "Alibaba",
	amazon: "Amazon",
	baidu: "Baidu",
	bytedance: "ByteDance",
	seed: "ByteDance Seed",
	deepseek: "DeepSeek",
	yandex: "Yandex",
	cloudru: "Cloud.ru",
	cloud: "Cloud.ru",
	polza: "Polza",
	nebius: "Nebius",
	lambda: "Lambda",
	morph: "Morph",
	ovhcloud: "OVHcloud",
	scaleway: "Scaleway",
	hyperbolic: "Hyperbolic",
	inferless: "Inferless",
	crocodile: "Crocodile",
	atoma: "Atoma",
	pavan: "Pavan",
	ionic: "Ionic",
	send: "Send",
	criya: "Criya",
	gscai: "GSC AI"
};
/** `fp4`, `nvfp4`, `bf16`, `int4` — квантование: показывается капсом. */
const QUANT_LIKE = /^(?:nvfp|fp|bf|int)\d+$/iu;
/** `relace/fp4` → «Relace (FP4)», `deepinfra/fp4/flex` → «DeepInfra (FP4 · Flex)». */
function humanizeProvider(name) {
	const segments = name.split("/").map((segment) => segment.trim()).filter((segment) => segment !== "");
	if (segments.length === 0) return name;
	const base = segments[0] ?? name;
	const baseTitle = PROVIDER_TITLES[base.toLowerCase()] ?? titleCase(base);
	const tags = segments.slice(1);
	if (tags.length === 0) return baseTitle;
	return `${baseTitle} (${tags.map((tag) => QUANT_LIKE.test(tag) ? tag.toUpperCase() : PROVIDER_TITLES[tag.toLowerCase()] ?? titleCase(tag)).join(" · ")})`;
}
/** «digitalocean» → «DigitalOcean», «amazon-bedrock» → «Amazon Bedrock». */
function titleCase(value) {
	return value.split(/[-_\s]+/u).filter((part) => part !== "").map((part) => part[0].toUpperCase() + part.slice(1)).join(" ");
}
/** Стоимость 1М токенов смешанного агентского запроса (10% вход, 85% кэш, 5% выход). */
function agentCost(p) {
	const cache = p.tok_cache ?? p.tok_in ?? 0;
	return .1 * (p.tok_in ?? 0) + .85 * cache + .05 * (p.tok_out ?? 0);
}
/** Стоимость 1М токенов чат-запроса без кэша (75% вход, 25% выход). */
function chatCost(p) {
	return .75 * (p.tok_in ?? 0) + .25 * (p.tok_out ?? 0);
}
/** «1234.5» → «1 234,5»: целая часть с пробелами, до одного знака после запятой. */
function formatRub(value) {
	const fixed = Math.round(value * 10) / 10;
	const [int, frac] = String(fixed).split(".");
	const grouped = (int ?? "0").replace(/\B(?=(\d{3})+(?!\d))/gu, " ");
	return frac === void 0 ? grouped : `${grouped},${frac}`;
}
function priceLabel(p) {
	const inRub = p.tok_in === null ? "—" : formatRub(p.tok_in);
	const outRub = p.tok_out === null ? "—" : formatRub(p.tok_out);
	return p.tok_cache === null ? `${inRub} ₽ / ${outRub} ₽` : `${inRub} ₽ / кэш ${formatRub(p.tok_cache)} ₽ / ${outRub} ₽`;
}
/**
* Варианты выбора для модели по активным агрегаторам: два авто (с кэшем и без)
* плюс конкретные провайдеры, отсортированные по возрастанию стоимости.
*/
function variantsFor(modelId, offers, active, only152fz) {
	const visible = offers.filter((offer) => {
		if (!(offer.agg in active) || !active[offer.agg]) return false;
		return only152fz ? offer.fz152 : true;
	});
	const variants = [];
	const cheapest = (cost) => {
		let best;
		let bestValue = Number.POSITIVE_INFINITY;
		for (const offer of visible) {
			const value = cost(offer.prices);
			if (value < bestValue) {
				best = offer;
				bestValue = value;
			}
		}
		return best;
	};
	const agent = cheapest(agentCost);
	if (agent !== void 0) variants.push({
		id: "auto:agent",
		label: `Авто (кэш · ${agent.agg_name} · ${priceLabel(agent.prices)})`,
		name: "Авто (кэш)",
		agg: agent.agg,
		provider: null,
		prices: agent.prices,
		auto: true
	});
	const chat = cheapest(chatCost);
	if (chat !== void 0) variants.push({
		id: "auto:chat",
		label: `Авто · ${chat.agg_name} · ${priceLabel({
			...chat.prices,
			tok_cache: null
		})}`,
		name: "Авто",
		agg: chat.agg,
		provider: null,
		prices: chat.prices,
		auto: true
	});
	const providers = [];
	for (const offer of visible) for (const provider of offer.providers) {
		if (only152fz && !provider.fz152) continue;
		providers.push({
			id: `${offer.agg}:${provider.name}`,
			label: `${offer.agg_name} · ${humanizeProvider(provider.name)} · ${priceLabel(provider.prices)}`,
			name: humanizeProvider(provider.name),
			agg: offer.agg,
			provider: provider.name,
			prices: provider.prices,
			auto: false
		});
	}
	providers.sort((a, b) => chatCost(a.prices) - chatCost(b.prices));
	return [...variants, ...providers];
}
/** Разбор идентификатора варианта: авто или конкретный провайдер агрегатора. */
function parseVariantId(id) {
	if (id === "auto:agent") return {
		auto: "agent",
		agg: null,
		provider: null
	};
	if (id === "auto:chat") return {
		auto: "chat",
		agg: null,
		provider: null
	};
	const sep = id.indexOf(":");
	const agg = sep > 0 ? id.slice(0, sep) : null;
	if (agg === null || !AGG_IDS.includes(agg)) return {
		auto: null,
		agg: null,
		provider: null
	};
	const provider = id.slice(sep + 1);
	return {
		auto: null,
		agg,
		provider: provider === "" ? null : provider
	};
}
function trimSlash(url) {
	return url.replace(/\/+$/u, "");
}
// src/config.ts
const CATALOG_URL = "https://sravni-ai.ru/data/catalog.json";
const OFFERS_URL = "https://sravni-ai.ru/data/offers.json";
/** Ссылки на учётные данные с ключами агрегаторов (хранилище harness). */
const CREDENTIAL_REFS = {
	polza: credentialRef("SRAVNI_POLZA_API_KEY"),
	routerai: credentialRef("SRAVNI_ROUTERAI_API_KEY")
};
const aggregator = (baseURL, apiKeyEnv) => z.object({
	baseURL: z.string().default(baseURL).description("Корень OpenAI-совместимого API агрегатора."),
	enabled: z.boolean().default(false).description("Включён ли агрегатор; пока ключ не сохранён, остаётся выключенным."),
	apiKeyEnv: z.string().default(apiKeyEnv).volatile().description("Имя учётных данных с ключом агрегатора (хранилище harness или .env).")
});
const Config$1 = z.object({
	aggregators: z.object({
		polza: aggregator("https://api.polza.ai/api/v1", "SRAVNI_POLZA_API_KEY"),
		routerai: aggregator("https://routerai.ru/api/v1", "SRAVNI_ROUTERAI_API_KEY")
	}).default({}),
	catalogUrl: z.string().default(CATALOG_URL).description("URL каталога моделей sravni-ai.ru."),
	offersUrl: z.string().default(OFFERS_URL).description("URL офферов (цены и бонусы агрегаторов) sravni-ai.ru."),
	only152fz: z.boolean().default(false).description("Показывать в пикере только модели агрегаторов, работающих с 152-ФЗ."),
	sideModel: z.string().default("auto").volatile().description("Модель для заголовков сессий и сжатия контекста; auto — та же, что у разговора."),
	selectedModels: z.array(z.string()).default([]).volatile().description("Модели, выбранные для пикера; пустой список — все доступные.")
});
/** Уже нормализованный конфиг: вложенные агрегаторы и volatile-обёртки на месте. */
function isResolved(value) {
	const candidate = value;
	const side = candidate?.sideModel;
	const key = (candidate?.aggregators?.polza)?.apiKeyEnv;
	return typeof side?.get === "function" && typeof key?.get === "function";
}
/**
* Приводит конфиг плагина к `SravniConfig`, подставляя дефолты схемы.
*
* Cordis сам прогоняет конфиг через `Config` до вызова `apply`, поэтому повторно
* схема применяется только к «сырому» объекту (из `cordis.patch.yml` или `{}`).
* Повторная валидация уже разрешённого конфига падала бы на volatile-полях:
* `$.aggregators.polza.apiKeyEnv expected string but got [object Object]`.
*/
function resolveConfig(raw) {
	if (isResolved(raw)) return raw;
	return Config$1(raw ?? {});
}
const DEFAULTS = {
	modelChoices: {},
	modelProviders: {},
	only152fz: null,
	sideModel: null,
	aggregators: {},
	aggPriority: [],
	crossAggFallback: null,
	enabledModels: []
};
function validChoice(value) {
	if (value === "auto:agent" || value === "auto:chat") return value;
	const sep = value.indexOf(":");
	if (sep <= 0) return null;
	const agg = value.slice(0, sep);
	if (!AGG_IDS.includes(agg)) return null;
	return value.slice(sep + 1) === "" ? null : value;
}
var PrefsStore = class {
	path;
	value = { ...DEFAULTS };
	pending = Promise.resolve();
	constructor(path) {
		this.path = path;
	}
	current() {
		return this.value;
	}
	choiceOf(model) {
		return this.value.modelChoices[model] ?? "auto:agent";
	}
	/** Ручной список провайдеров модели в порядке приоритета; пусто — режим «Авто». */
	providersOf(model) {
		return this.value.modelProviders[model] ?? [];
	}
	/** Завершение текущей/последней загрузки: HTTP-обработчики ждут его перед чтением. */
	ready() {
		return this.pending;
	}
	load() {
		this.pending = this.pending.then(async () => {
			try {
				this.value = normalize({
					...DEFAULTS,
					...JSON.parse(await readFile(this.path, "utf8"))
				});
			} catch {}
		});
		return this.pending;
	}
	/** Опции из раздела настроек: 152-ФЗ, служебная модель, переключатели и приоритет агрегаторов, набор моделей. */
	setOptions(patch) {
		return this.transact((current) => {
			const aggregators = { ...current.aggregators };
			for (const [agg, value] of Object.entries(patch.aggregators ?? {})) if (typeof value === "boolean") aggregators[agg] = value;
			return {
				modelChoices: current.modelChoices,
				modelProviders: current.modelProviders,
				only152fz: typeof patch.only152fz === "boolean" ? patch.only152fz : current.only152fz,
				sideModel: patch.sideModel !== void 0 ? patch.sideModel === null || patch.sideModel.trim() === "" || patch.sideModel === "auto" ? null : patch.sideModel.trim() : current.sideModel,
				aggregators,
				aggPriority: patch.aggPriority === void 0 ? current.aggPriority : [...new Set(patch.aggPriority.filter((agg) => AGG_IDS.includes(agg)))],
				crossAggFallback: typeof patch.crossAggFallback === "boolean" ? patch.crossAggFallback : current.crossAggFallback,
				enabledModels: patch.enabledModels === void 0 ? current.enabledModels : [...new Set(patch.enabledModels.filter((id) => typeof id === "string" && id !== ""))]
			};
		});
	}
	setChoice(model, choice) {
		return this.transact((current) => {
			const modelChoices = { ...current.modelChoices };
			const valid = choice === null ? null : validChoice(choice);
			if (valid === null) delete modelChoices[model];
			else modelChoices[model] = valid;
			return {
				...current,
				modelChoices
			};
		});
	}
	/**
	* Мультивыбор провайдеров модели: список `<agg>:<provider>` в порядке
	* приоритета. Пустой список или null возвращает модель в режим «Авто».
	*/
	setProviders(model, providers) {
		return this.transact((current) => {
			const modelProviders = { ...current.modelProviders };
			const list = providers === null ? [] : providers.flatMap((id) => {
				const valid = validChoice(id);
				return valid === null || valid === "auto:agent" || valid === "auto:chat" ? [] : [valid];
			});
			const unique = [...new Set(list)];
			if (unique.length === 0) delete modelProviders[model];
			else modelProviders[model] = unique;
			return {
				...current,
				modelProviders
			};
		});
	}
	transact(update) {
		const operation = this.pending.then(async () => {
			const next = update(this.value);
			await writeFileAtomic(this.path, `${JSON.stringify(next, null, 2)}\n`);
			this.value = next;
			return next;
		});
		this.pending = operation.then(() => {}, () => {});
		return operation;
	}
};
function normalize(raw) {
	const rawChoices = raw["modelChoices"];
	const modelChoices = rawChoices !== null && typeof rawChoices === "object" ? Object.fromEntries(Object.entries(rawChoices).flatMap(([model, value]) => {
		if (model === "") return [];
		const valid = typeof value === "string" ? validChoice(value) : null;
		return valid === null ? [] : [[model, valid]];
	})) : {};
	const rawProviders = raw["modelProviders"];
	const modelProviders = rawProviders !== null && typeof rawProviders === "object" ? Object.fromEntries(Object.entries(rawProviders).flatMap(([model, value]) => {
		if (model === "" || !Array.isArray(value)) return [];
		const list = [...new Set(value.flatMap((id) => {
			const valid = typeof id === "string" ? validChoice(id) : null;
			return valid === null || valid === "auto:agent" || valid === "auto:chat" ? [] : [valid];
		}))];
		return list.length === 0 ? [] : [[model, list]];
	})) : {};
	const rawPriority = raw["aggPriority"];
	return {
		modelChoices,
		modelProviders,
		only152fz: typeof raw["only152fz"] === "boolean" ? raw["only152fz"] : null,
		sideModel: typeof raw["sideModel"] === "string" && raw["sideModel"].trim() !== "" && raw["sideModel"] !== "auto" ? raw["sideModel"].trim() : null,
		aggregators: Object.fromEntries(AGG_IDS.flatMap((agg) => {
			const value = raw["aggregators"] !== null && typeof raw["aggregators"] === "object" ? raw["aggregators"][agg] : void 0;
			return typeof value === "boolean" ? [[agg, value]] : [];
		})),
		aggPriority: Array.isArray(rawPriority) ? [...new Set(rawPriority.flatMap((agg) => AGG_IDS.includes(agg) ? [agg] : []))] : [],
		crossAggFallback: typeof raw["crossAggFallback"] === "boolean" ? raw["crossAggFallback"] : null,
		enabledModels: Array.isArray(raw["enabledModels"]) ? [...new Set(raw["enabledModels"].flatMap((id) => typeof id === "string" && id !== "" ? [id] : []))] : []
	};
}
// src/provider.ts
const FALLBACK_CONTEXT_WINDOW = 128e3;
const FALLBACK_MAX_TOKENS = 32e3;
/** Маршрут harness для агрегатора. */
const routeOf = (agg) => `sravni-${agg}`;
/**
* Chat Completions агрегаторов — диалект OpenRouter: `reasoning: { effort }`,
* `max_tokens`, `provider: { order }` для выбора апстрима, без `store` и роли
* `developer`.
*/
function sravniCompat() {
	return {
		supportsStore: false,
		supportsDeveloperRole: false,
		supportsReasoningEffort: true,
		supportsUsageInStreaming: true,
		maxTokensField: "max_tokens",
		thinkingFormat: "openrouter"
	};
}
/** Разобрать `reasoning_info` каталога; null — сведений нет. */
function reasoningInfoOf(model) {
	const raw = model.reasoning_info;
	if (raw === null || typeof raw !== "object") return null;
	const info = raw;
	return {
		mandatory: info["mandatory"] === true,
		can_disable: typeof info["can_disable"] === "boolean" ? info["can_disable"] : void 0,
		min_effort: typeof info["min_effort"] === "string" ? info["min_effort"] : void 0
	};
}
/** Ступени усилия от выключенного к максимуму. */
const EFFORT_ORDER = [
	"none",
	"minimal",
	"low",
	"medium",
	"high"
];
/**
* Привести выбранный уровень к поддерживаемому моделью.
*
* Меню усилия в нижней панели чата фиксированное (Default, Off, Minimal, Low,
* Medium, High), а каталог сообщает минимум (`min_effort`) и можно ли вообще
* выключить (`can_disable`). Модель со `min_effort: 'low'` (например,
* `z-ai/glm-5.3-flash`) отклонит `reasoning: { effort: 'none' | 'minimal' }`
* ошибкой 400 — выбранный уровень автоматически поднимается до минимума.
*/
function clampEffort(level, info) {
	const minRaw = (info?.min_effort ?? "none").toLowerCase();
	const minIndex = Math.max(0, EFFORT_ORDER.indexOf(minRaw === "off" ? "none" : minRaw));
	if (level === void 0 || level === "" || level === "off" || level === "none") return info?.can_disable !== false && minIndex <= 0 ? void 0 : EFFORT_ORDER[Math.max(minIndex, 1)];
	if (minIndex <= 0) return level;
	const index = EFFORT_ORDER.indexOf(level);
	if (index < 0) return level;
	return index < minIndex ? EFFORT_ORDER[minIndex] : level;
}
/**
* Уровни рассуждений рассуждающей модели: `off` → `none` — явный режим
* отключения, дальше ступени. Без `off` в карте пикер не предложил бы
* выключение, а апстримы гибридных моделей думают по умолчанию.
* `xhigh`/`max` не объявлены: агрегаторы их не документируют.
*/
function thinkingLevelMap(model) {
	if (!model.reasoning) return void 0;
	const info = reasoningInfoOf(model);
	const off = clampEffort(void 0, info);
	return {
		off: off === void 0 ? "none" : off,
		minimal: clampEffort("minimal", info) ?? "minimal",
		low: clampEffort("low", info) ?? "low",
		medium: clampEffort("medium", info) ?? "medium",
		high: clampEffort("high", info) ?? "high"
	};
}
/**
* Вендоры гибридных моделей, у которых апстрим проверяет не `reasoning`,
* а объект `thinking` (`{ type: 'enabled' | 'disabled' }`).
*/
const THINKING_OBJECT_VENDORS = /* @__PURE__ */ new Set([
	"deepseek",
	"z-ai",
	"zhipu",
	"zhipuai",
	"glm",
	"qwen",
	"qwenlm",
	"alibaba",
	"tongyi"
]);
/** Вендорский префикс идентификатора модели без маркера `~`. */
function vendorOf(modelId) {
	const slug = modelId.replace(/^~/u, "").toLowerCase();
	const slash = slug.indexOf("/");
	return slash > 0 ? slug.slice(0, slash) : slug;
}
/** Семейство модели: deepseek, glm, qwen, zhipu и их вендорские алиасы. */
function usesThinkingObject(modelId) {
	if (THINKING_OBJECT_VENDORS.has(vendorOf(modelId))) return true;
	return /(?:^|[-/])(?:deepseek|glm|qwen|zhipu)/u.test(modelId.toLowerCase());
}
/**
* Явный режим размышлений в теле запроса агрегатору.
*
* Агрегатор говорит на диалекте OpenRouter и понимает `reasoning: { effort }`,
* но удаление поля означает «как настроен апстрим», а гибридные модели по
* умолчанию думают. Поэтому выключение передаётся как
* `reasoning: { effort: 'none', enabled: false }`, а семействам deepseek / glm /
* qwen / zhipu — ещё и `thinking: { type: 'disabled' }`, потому что их апстрим
* смотрит именно на этот объект.
*/
function applyReasoning(payload, modelId, effort, info) {
	const level = clampEffort(effort, info ?? null);
	const thinkingObject = usesThinkingObject(modelId);
	if (level === void 0) payload["reasoning"] = {
		effort: "none",
		enabled: false
	};
	else payload["reasoning"] = {
		effort: level,
		enabled: true
	};
	if (thinkingObject) payload["thinking"] = { type: level === void 0 ? "disabled" : "enabled" };
	else delete payload["thinking"];
	return payload;
}
/** «Anthropic: Claude Sonnet 5.5» → «Claude Sonnet 5.5». */
function displayName(model) {
	const short = model.name.replace(/^[^:]{1,40}:\s*/u, "").trim();
	return short.length > 0 ? short : model.id;
}
/**
* Дескриптор pi-ai для одной модели каталога на маршруте агрегатора.
*
* `rates` — цены фактически выбранного оффера/апстрима (₽ за 1М токенов),
* совпадающие с теми, по которым `recordUsage` считает списание: тогда
* поповер DSH и виджет расхода сходятся до копейки.
*/
function toPiModel(model, offer, agg, baseURL, rates) {
	const levels = thinkingLevelMap(model);
	const contextWindow = model.context > 0 ? model.context : FALLBACK_CONTEXT_WINDOW;
	const prices = rates ?? offer.prices;
	return {
		id: model.id,
		name: displayName(model),
		api: "openai-completions",
		provider: routeOf(agg),
		baseUrl: baseURL,
		input: ["text"],
		cost: {
			input: prices.tok_in ?? 0,
			output: prices.tok_out ?? 0,
			cacheRead: prices.tok_cache ?? prices.tok_in ?? 0,
			cacheWrite: prices.tok_in ?? 0
		},
		reasoning: levels !== void 0,
		...levels === void 0 ? {} : { thinkingLevelMap: levels },
		contextWindow,
		maxTokens: FALLBACK_MAX_TOKENS,
		compat: sravniCompat(),
		sravniAlias: offer.model_alias || model.id
	};
}
/** Строка для пикера: минимальная цена за миллион токенов и окно контекста. */
function describe(model, prices) {
	const parts = [];
	if (prices !== void 0 && prices.tok_in !== null && prices.tok_out !== null) parts.push(`${formatRub(prices.tok_in)} ₽ / ${formatRub(prices.tok_out)} ₽ за 1М`);
	if (model.context > 0) parts.push(`${Math.round(model.context / 1e3)}K контекст`);
	return parts.join(" · ");
}
const callState = new AsyncLocalStorage();
function currentCallState() {
	return callState.getStore();
}
/** Учётки pi-ai этому маршруту не нужны: ключ приходит опцией запроса. */
var NoCredentials = class {
	read() {
		return Promise.resolve(void 0);
	}
	list() {
		return Promise.resolve([]);
	}
	modify(_id, fn) {
		return fn(void 0);
	}
	delete() {
		return Promise.resolve();
	}
};
const SRAVNI_AUTH = {
	credentials: new NoCredentials(),
	authContext: {
		env: () => Promise.resolve(void 0),
		fileExists: () => Promise.resolve(false)
	}
};
function buildSravniProfile(input) {
	const api = openAICompletionsApi();
	const models = [...input.models];
	function withPayload(options) {
		return {
			...options,
			onPayload: async (payload, model) => {
				const original = await options?.onPayload?.(payload, model) ?? payload;
				const entry = input.catalogEntry(model.id);
				const state = currentCallState();
				if (entry === void 0 || state === void 0) return original;
				return input.onPayload(state, { ...original }, entry);
			}
		};
	}
	const piProvider = {
		id: routeOf(input.agg),
		name: input.displayName,
		baseUrl: input.baseURL,
		auth: { apiKey: {
			name: input.displayName,
			resolve: ({ credential }) => Promise.resolve({
				auth: credential?.key === void 0 ? {} : { apiKey: credential.key },
				source: input.displayName
			})
		} },
		getModels: () => models,
		stream: (model, context, options) => api.stream(model, context, { ...withPayload(options) }),
		streamSimple: (model, context, options) => api.streamSimple(model, context, { ...withPayload(options) })
	};
	return {
		provider: routeOf(input.agg),
		displayName: input.displayName,
		apiKeyEnv: input.keyRef,
		streamIdleTimeoutMs: 3e5,
		maxRequestImageBytes: 20971520,
		maxRequestImages: 50,
		imageOffloadCountQuantum: 10,
		requestImagePixelBudget: 4194304,
		requestImageMaxBytes: 1048576,
		retryPolicy: resolveRetryPolicy(void 0, input.retryPath ?? `${routeOf(input.agg)}.retryPolicy`),
		piProvider,
		modelErrors: /* @__PURE__ */ new Map(),
		configuredMaxTokens: /* @__PURE__ */ new Map()
	};
}
/** PiAiAdapter с описаниями моделей (цена, окно) в пикере и учётом расхода. */
var SravniAdapter = class extends PiAiAdapter {
	hooks;
	describeModel;
	constructor(options, hooks, describeModel) {
		super(options);
		this.hooks = hooks;
		this.describeModel = describeModel;
	}
	wrap(options, inner) {
		const hooks = this.hooks;
		const state = {
			effort: options.reasoningEffort,
			modelId: options.model,
			sessionId: options.sessionId
		};
		return (async function* () {
			const source = callState.run(state, () => inner()[Symbol.asyncIterator]());
			let iterator;
			try {
				while (true) {
					const { done, value } = await callState.run(state, () => source.next());
					if (done) {
						iterator = void 0;
						return;
					}
					iterator = source;
					if (value.type === "usage") hooks.usage(options, value);
					yield value;
				}
			} finally {
				const active = iterator;
				iterator = void 0;
				if (active !== void 0) await callState.run(state, () => active.return?.());
			}
		})();
	}
	async *stream(options) {
		yield* this.wrap(options, () => super.stream(options));
	}
	async prepareCall(provider, model, signal) {
		signal?.throwIfAborted();
		const prepared = await super.prepareCall(provider, model, signal);
		return {
			model: prepared.model,
			stream: (options) => this.wrap(options, () => prepared.stream(options))
		};
	}
	async listModels(provider) {
		return (await super.listModels(provider)).map((model) => ({
			...model,
			...this.describeModel(model)
		}));
	}
};
// src/spend.ts
/** Доля входа, прочитанного из кэша. */
function cacheHitRate(tokens) {
	const prompt = tokens.input + tokens.cacheRead + tokens.cacheWrite;
	return prompt === 0 ? null : tokens.cacheRead / prompt;
}
var SpendLedger = class {
	path;
	onError;
	sessions = /* @__PURE__ */ new Map();
	timer;
	constructor(path, onError) {
		this.path = path;
		this.onError = onError;
	}
	async load() {
		try {
			const raw = JSON.parse(await readFile(this.path, "utf8"));
			this.sessions = new Map(Object.entries(raw));
		} catch {}
	}
	get(sessionId) {
		return this.sessions.get(sessionId);
	}
	/**
	* Один вызов: токены из usage-чанка × цены фактически использованного
	* агрегатора/провайдера. Если у цены нет кэша (`tok_cache == null`), чтение
	* из кэша считается по цене входа.
	*/
	record(sessionId, modelId, prices, usage) {
		const rub = prices === void 0 || prices.tok_in === null && prices.tok_out === null ? null : ((usage.inputTokens ?? 0) * (prices.tok_in ?? 0) + (usage.cacheReadTokens ?? 0) * (prices.tok_cache ?? prices.tok_in ?? 0) + (usage.cacheWriteTokens ?? 0) * (prices.tok_in ?? 0) + (usage.outputTokens ?? 0) * (prices.tok_out ?? 0)) / 1e6;
		const current = this.sessions.get(sessionId) ?? {
			rub: 0,
			calls: 0,
			tokens: {
				input: 0,
				output: 0,
				cacheRead: 0,
				cacheWrite: 0
			},
			lastRub: 0,
			lastModel: null,
			unpriced: 0,
			updatedAt: 0
		};
		const next = {
			rub: current.rub + (rub ?? 0),
			calls: current.calls + 1,
			tokens: {
				input: current.tokens.input + (usage.inputTokens ?? 0),
				output: current.tokens.output + (usage.outputTokens ?? 0),
				cacheRead: current.tokens.cacheRead + (usage.cacheReadTokens ?? 0),
				cacheWrite: current.tokens.cacheWrite + (usage.cacheWriteTokens ?? 0),
				reasoning: (current.tokens.reasoning ?? 0) + (usage.reasoningTokens ?? 0)
			},
			lastRub: rub ?? 0,
			lastModel: modelId,
			unpriced: current.unpriced + (rub === null ? 1 : 0),
			updatedAt: Date.now(),
			models: {
				...current.models,
				[modelId]: {
					calls: (current.models?.[modelId]?.calls ?? 0) + 1,
					rub: (current.models?.[modelId]?.rub ?? 0) + (rub ?? 0)
				}
			}
		};
		this.sessions.delete(sessionId);
		this.sessions.set(sessionId, next);
		while (this.sessions.size > 500) this.sessions.delete(this.sessions.keys().next().value);
		this.scheduleSave();
	}
	scheduleSave() {
		clearTimeout(this.timer);
		this.timer = setTimeout(() => {
			this.save();
		}, 2e3);
	}
	async save() {
		clearTimeout(this.timer);
		try {
			await writeFileAtomic(this.path, JSON.stringify(Object.fromEntries(this.sessions)));
		} catch (error) {
			this.onError(error);
		}
	}
};
// src/routes.ts
const API_PREFIX = "/api/sravni";
const MAX_BODY = 65536;
function num(value) {
	const parsed = typeof value === "number" ? value : typeof value === "string" ? Number.parseFloat(value) : NaN;
	return Number.isFinite(parsed) ? parsed : null;
}
function str(value) {
	return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}
function keyHint(key) {
	return key.length <= 12 ? "••••" : `${key.slice(0, 4)}••••${key.slice(-4)}`;
}
/**
* Один маршрут на один точный pathname.
*
* Harness хранит точные Fetch-маршруты в Map по `route.path` и на повторную
* регистрацию того же пути бросает `connection: exact Fetch route "…" is already
* registered`; ошибка внутри `scope.effect` уносит и уже зарегистрированные
* маршруты — клиент получает 404 на всё. Поэтому GET и POST одного пути
* объединяются здесь в один маршрут с набором методов и диспетчеризацией по
* `request.method` (так же, как `/api/polza/model-providers` у эталона Polza).
*/
function mergeRoutes(routes) {
	const byPath = /* @__PURE__ */ new Map();
	for (const route of routes) byPath.set(route.path, [...byPath.get(route.path) ?? [], route]);
	return [...byPath].map(([path, group]) => {
		if (group.length === 1) return group[0];
		return {
			path,
			methods: [...new Set(group.flatMap((route) => route.methods))],
			fetch: async (request) => {
				const method = request.method.toUpperCase();
				const matched = group.find((route) => route.methods.includes(method));
				return matched === void 0 ? Response.json({ error: `Метод ${method} не поддерживается` }, {
					status: 405,
					headers: { "cache-control": "no-store" }
				}) : matched.fetch(request);
			}
		};
	});
}
/**
* Корень аккаунт-API агрегатора.
*
* Наш `baseURL` — это OpenAI-совместимый корень инференса (`…/api/v1`), а
* эталон Polza держит в конфиге `…/api` и сам добавляет `/v1` для инференса.
* Поэтому хвост версии отрезается: аккаунт живёт уровнем выше.
*/
function apiRoot(baseURL) {
	return trimSlash(baseURL).replace(/\/v\d+$/u, "");
}
/**
* Точные эндпоинты аккаунта, перенесённые из эталонов один-в-один:
* - Polza (`account.ts`): `GET {root}/v2/balance` — кошелёк, `GET {root}/v1/key` — лимит ключа;
* - RouterAI (`account.ts`): `GET {base}/credits` — баланс, `GET {base}/key` — ключ
*   (у RouterAI `/v1` уже входит в base, отрезать его нельзя).
*/
function accountUrls(agg, baseURL) {
	const base = trimSlash(baseURL);
	if (agg === "polza") {
		const root = apiRoot(base);
		return [`${root}/v2/balance`, `${root}/v1/key`];
	}
	return [`${base}/credits`, `${base}/key`];
}
/** `GET {base}/models` — 200 подтверждает ключ, когда данных аккаунта нет. */
function modelsUrl(baseURL) {
	return `${trimSlash(baseURL)}/models`;
}
/**
* Где список моделей защищён ключом и потому годится как подтверждение.
*
* Каталоги Polza и RouterAI публичные — `/v1/models` отдаёт 200 даже с мусорным
* ключом, поэтому подтверждать ключ ими нельзя: иначе в хранилище попадёт
* заведомо нерабочий ключ.
*/
const MODELS_CONFIRMS_KEY = {
	polza: false,
	routerai: false
};
/** Подписи агрегаторов в интерфейсе: раздел настроек и плашка баланса пишут их одинаково. */
const AGG_NAMES$1 = {
	polza: "Polza",
	routerai: "RouterAI"
};
const authHeaders = (apiKey) => ({
	authorization: `Bearer ${apiKey}`,
	accept: "application/json"
});
/** Короткая подпись эндпоинта для сообщений: `/api/v2/balance`. */
function urlLabel(url) {
	try {
		return new URL(url).pathname;
	} catch {
		return url;
	}
}
/** Проверка баланса и лимита ключа агрегатора без авторизации в ЛК. */
async function fetchAggBalance(agg, baseURL, apiKey) {
	const errors = [];
	let revoked = false;
	let balance = null;
	let key = null;
	await Promise.all(accountUrls(agg, baseURL).map(async (url) => {
		try {
			const response = await fetch(url, {
				headers: authHeaders(apiKey),
				signal: AbortSignal.timeout(12e3)
			});
			if (response.status === 401 || response.status === 403) revoked = true;
			if (!response.ok) {
				errors.push(`${urlLabel(url)}: HTTP ${response.status}`);
				return;
			}
			const body = await response.json().catch(() => null);
			const data = body !== null && typeof body === "object" ? body["data"] ?? body : {};
			const raw = data !== null && typeof data === "object" ? data : {};
			const amount = num(raw["amount"]) ?? num(raw["credits"]) ?? num(raw["total_credits"]) ?? num(raw["total_grants"]);
			const available = num(raw["available"]);
			if (balance === null && (amount !== null || available !== null)) balance = {
				amount,
				available
			};
			const limit = num(raw["limit"]) ?? num(raw["hard_limit_usd"]);
			const remaining = num(raw["limit_remaining"]) ?? num(raw["remaining"]);
			const usageDaily = num(raw["usage_daily"]) ?? num(raw["usage"]);
			const usageMonthly = num(raw["usage_monthly"]);
			const label = str(raw["label"]) ?? str(raw["name"]);
			if (key === null && (limit !== null || remaining !== null || usageDaily !== null || label !== null)) key = {
				label,
				limit,
				remaining,
				reset: str(raw["limit_reset"]) ?? str(raw["reset"]),
				usageDaily,
				usageMonthly
			};
		} catch (error) {
			errors.push(`${urlLabel(url)}: ${error instanceof Error ? error.message : String(error)}`);
		}
	}));
	if (revoked) return {
		agg,
		ok: false,
		balance,
		key,
		revoked: true,
		verifiedBy: null,
		errors
	};
	let verifiedBy = balance !== null ? "balance" : key !== null ? "key" : null;
	if (verifiedBy === null && MODELS_CONFIRMS_KEY[agg]) {
		const url = modelsUrl(baseURL);
		try {
			const response = await fetch(url, {
				headers: authHeaders(apiKey),
				signal: AbortSignal.timeout(12e3)
			});
			if (response.ok) verifiedBy = "models";
			else {
				if (response.status === 401 || response.status === 403) revoked = true;
				errors.push(`${urlLabel(url)}: HTTP ${response.status}`);
			}
		} catch (error) {
			errors.push(`${urlLabel(url)}: ${error instanceof Error ? error.message : String(error)}`);
		}
	}
	return {
		agg,
		ok: verifiedBy !== null,
		balance,
		key,
		revoked,
		verifiedBy,
		errors
	};
}
var SravniApi = class {
	deps;
	constructor(deps) {
		this.deps = deps;
	}
	/** Последний известный баланс каждого агрегатора и время проверки (см. `BALANCE_CACHE_MS`). */
	balances = /* @__PURE__ */ new Map();
	/** Проверки в полёте: одновременные запросы делят одно обращение к агрегатору. */
	balanceChecks = /* @__PURE__ */ new Map();
	/**
	* Балансы активных агрегаторов: включён и есть сохранённый ключ.
	*
	* Значения берутся из кэша, если он моложе `BALANCE_CACHE_MS`, иначе
	* запрашиваются тем же `fetchAggBalance`, что и `POST /balance-check`.
	* Недоступность одного агрегатора не ломает ответ: у него `ok: false`.
	* @param force - перепроверить вопреки кэшу (клик по плашке).
	*/
	async balancesOf(force = false) {
		const { active, keys } = await this.activeAggs();
		const baseURLs = this.deps.baseURLs();
		const now = Date.now();
		const entries = [];
		for (const agg of AGG_IDS) {
			const key = keys[agg];
			if (!active[agg] || key === void 0) {
				this.balances.delete(agg);
				continue;
			}
			const cached = this.balances.get(agg);
			if (!force && cached !== void 0 && now - cached.at < 6e4) {
				entries.push(cached.entry);
				continue;
			}
			entries.push(await this.balanceOf(agg, baseURLs[agg], key));
		}
		return entries;
	}
	/**
	* Известен ли агрегатору нулевой/отрицательный баланс по последней проверке
	* (кэш аккаунт-API): сигнал для прозрачного фолбека на следующий агрегатор.
	*/
	zeroBalance(agg) {
		const cached = this.balances.get(agg);
		return cached !== void 0 && cached.entry.ok && cached.entry.balanceRub !== null && cached.entry.balanceRub <= 0;
	}
	/** Одна проверка баланса агрегатора с дедупликацией одновременных обращений. */
	balanceOf(agg, baseURL, key) {
		const pending = this.balanceChecks.get(agg);
		if (pending !== void 0) return pending;
		const check = fetchAggBalance(agg, baseURL, key).then((result) => {
			const entry = {
				agg,
				name: AGG_NAMES$1[agg],
				ok: result.ok,
				balanceRub: result.balance === null ? null : result.balance.amount ?? result.balance.available
			};
			this.balances.set(agg, {
				at: Date.now(),
				entry
			});
			return entry;
		}, (error) => {
			this.deps.log(`баланс ${agg}: ${error instanceof Error ? error.message : String(error)}`);
			return {
				agg,
				name: AGG_NAMES$1[agg],
				ok: false,
				balanceRub: null
			};
		}).finally(() => {
			this.balanceChecks.delete(agg);
		});
		this.balanceChecks.set(agg, check);
		return check;
	}
	async activeAggs() {
		const keys = await this.deps.currentKeys();
		const enabled = this.enabledAggs();
		return {
			active: Object.fromEntries(AGG_IDS.map((agg) => [agg, enabled[agg] && keys[agg] !== void 0])),
			keys
		};
	}
	/** Агрегаторы, включённые в конфиге (без учёта ключа). */
	enabledAggs() {
		return { ...this.deps.enabled() };
	}
	/** Офферы модели, видимые при текущих настройках (активный агрегатор, 152-ФЗ). */
	async visibleOffers(modelId) {
		const { active } = await this.activeAggs();
		const only152fz = this.deps.only152fz();
		return {
			offers: this.deps.catalog.offersOf(modelId).filter((offer) => {
				if (!active[offer.agg]) return false;
				return only152fz ? offer.fz152 : true;
			}),
			active
		};
	}
	/** Минимальные цены модели по всем видимым офферам. */
	async bestPrices(model) {
		const { offers } = await this.visibleOffers(model.id);
		let best;
		let bestCost = Number.POSITIVE_INFINITY;
		for (const offer of offers) {
			const cost = chatCost(offer.prices);
			if (cost < bestCost) {
				best = offer.prices;
				bestCost = cost;
			}
		}
		return best;
	}
	async state() {
		await this.deps.ready();
		const { active, keys } = await this.activeAggs();
		const baseURLs = this.deps.baseURLs();
		const prefAggs = this.deps.prefs.current().aggregators;
		const inCatalog = (agg) => this.deps.catalog.current().some((model) => this.deps.catalog.offersOf(model.id).some((offer) => offer.agg === agg));
		const aggregators = AGG_IDS.filter(inCatalog).map((agg) => ({
			id: agg,
			name: AGG_NAMES$1[agg],
			baseURL: baseURLs[agg],
			enabled: active[agg],
			configEnabled: this.enabledAggs()[agg],
			overridden: typeof prefAggs[agg] === "boolean",
			keyPresent: keys[agg] !== void 0,
			keyHint: keys[agg] === void 0 ? null : keyHint(keys[agg]),
			models: this.deps.catalog.current().filter((model) => model.category === "text" && this.deps.catalog.offersOf(model.id).some((offer) => offer.agg === agg && (!this.deps.only152fz() || offer.fz152))).length
		}));
		const update = this.deps.update();
		return {
			aggregators,
			prefs: this.deps.prefs.current(),
			only152fz: this.deps.only152fz(),
			sideModel: this.deps.sideModel(),
			update: {
				status: update.status,
				current: this.deps.currentVersion(),
				version: "version" in update ? update.version : null,
				url: "url" in update ? update.url : null,
				message: update.message
			}
		};
	}
	async catalogRows() {
		await this.deps.ready();
		await this.deps.catalog.refresh();
		const { active } = await this.activeAggs();
		const only152fz = this.deps.only152fz();
		const selected = this.deps.prefs.current().enabledModels;
		return this.deps.catalog.current().filter((model) => model.category === "text").map((model) => {
			const variants = variantsFor(model.id, this.deps.catalog.offersOf(model.id), active, only152fz);
			const chosen = this.deps.prefs.choiceOf(model.id);
			return {
				id: model.id,
				name: displayName(model),
				vendor: model.vendor,
				context: model.context,
				tools: model.tools,
				reasoning: model.reasoning,
				fz152: variants.length > 0 && this.deps.catalog.offersOf(model.id).every((offer) => offer.fz152),
				variants,
				active: variants.some((variant) => variant.id === chosen) ? chosen : variants[0]?.id ?? "",
				enabled: selected.includes(model.id)
			};
		}).filter((row) => row.variants.length > 0);
	}
	/** Статус каталога: дата последнего удачного обновления и последняя ошибка. */
	catalogStatus() {
		const at = this.deps.catalog.revision();
		return {
			fetchedAt: at > 0 ? new Date(at).toISOString() : null,
			error: this.deps.catalog.error()
		};
	}
	spendOf(sessionId) {
		const spend = this.deps.spend.get(sessionId);
		return spend === void 0 ? null : {
			...spend,
			cacheHitRate: cacheHitRate(spend.tokens)
		};
	}
	routes() {
		const json = (body, status = 200) => Response.json(body, {
			status,
			headers: { "cache-control": "no-store" }
		});
		const guard = (fn) => async (request) => {
			try {
				return await fn(request);
			} catch (error) {
				return json({ error: error instanceof Error ? error.message : String(error) }, 400);
			}
		};
		const body = async (request) => {
			const text = await request.text();
			if (text.length > MAX_BODY) throw new Error("тело запроса слишком большое");
			return text.length === 0 ? {} : JSON.parse(text);
		};
		/** POST /state: выбор варианта модели или опции раздела настроек. */
		const saveState = async (request) => {
			const raw = await body(request);
			const model = typeof raw["model"] === "string" ? raw["model"] : "";
			const choice = typeof raw["choice"] === "string" ? raw["choice"] : null;
			if (Array.isArray(raw["providers"]) && model !== "") {
				const providers = raw["providers"].flatMap((id) => typeof id === "string" ? [id] : []);
				const prefs = await this.deps.prefs.setProviders(model, providers);
				this.deps.onChanged?.();
				return json({ prefs });
			}
			if (model !== "") {
				if (choice !== null && choice !== "auto:agent" && choice !== "auto:chat" && !/^(polza|routerai):.+$/u.test(choice)) return json({ error: "Неизвестный вариант выбора" }, 400);
				const prefs = await this.deps.prefs.setChoice(model, choice);
				this.deps.onChanged?.();
				return json({ prefs });
			}
			const patch = {};
			if (typeof raw["only152fz"] === "boolean") patch.only152fz = raw["only152fz"];
			if (typeof raw["sideModel"] === "string" || raw["sideModel"] === null) patch.sideModel = raw["sideModel"];
			if (typeof raw["crossAggFallback"] === "boolean") patch.crossAggFallback = raw["crossAggFallback"];
			if (Array.isArray(raw["aggPriority"])) patch.aggPriority = raw["aggPriority"].flatMap((agg) => typeof agg === "string" ? [agg] : []);
			if (raw["aggregators"] !== null && typeof raw["aggregators"] === "object") {
				const rawAggs = raw["aggregators"];
				const entries = AGG_IDS.flatMap((agg) => typeof rawAggs[agg] === "boolean" ? [[agg, rawAggs[agg]]] : []);
				if (entries.length > 0) patch.aggregators = Object.fromEntries(entries);
			}
			if (Array.isArray(raw["enabledModels"])) patch.enabledModels = raw["enabledModels"].flatMap((id) => typeof id === "string" && id !== "" ? [id] : []);
			if (Object.keys(patch).length === 0) return json({ error: "Ожидался выбор модели или опция настроек" }, 400);
			const prefs = await this.deps.prefs.setOptions(patch);
			this.deps.onChanged?.();
			return json({ prefs });
		};
		return mergeRoutes([
			{
				path: `${API_PREFIX}/state`,
				methods: ["GET", "POST"],
				fetch: guard(async (request) => request.method === "POST" ? saveState(request) : json(await this.state()))
			},
			{
				path: `${API_PREFIX}/spend`,
				methods: ["GET"],
				fetch: guard(async (request) => json({ spend: this.spendOf(new URL(request.url).searchParams.get("session") ?? "") }))
			},
			{
				path: `${API_PREFIX}/balances`,
				methods: ["GET"],
				fetch: guard(async (request) => {
					const force = new URL(request.url).searchParams.get("refresh") === "1";
					return json({ balances: await this.balancesOf(force) });
				})
			},
			{
				path: `${API_PREFIX}/catalog`,
				methods: ["GET"],
				fetch: guard(async () => {
					const models = await this.catalogRows();
					const error = models.length === 0 ? this.deps.catalog.error() : null;
					return json({
						models,
						error
					});
				})
			},
			{
				path: `${API_PREFIX}/catalog-status`,
				methods: ["GET"],
				fetch: guard(async () => json(this.catalogStatus()))
			},
			{
				path: `${API_PREFIX}/catalog-refresh`,
				methods: ["POST"],
				fetch: guard(async () => {
					await this.deps.catalog.refresh(true);
					return json(this.catalogStatus());
				})
			},
			{
				path: `${API_PREFIX}/updates-check`,
				methods: ["POST"],
				fetch: guard(async () => {
					await this.deps.checkUpdates();
					const update = this.deps.update();
					return json({
						status: update.status,
						version: "version" in update ? update.version : null,
						url: "url" in update ? update.url : null,
						message: update.message
					});
				})
			},
			{
				path: `${API_PREFIX}/balance-check`,
				methods: ["POST"],
				fetch: guard(async (request) => {
					const raw = await body(request);
					const agg = typeof raw["agg"] === "string" && AGG_IDS.includes(raw["agg"]) ? raw["agg"] : null;
					const key = typeof raw["key"] === "string" ? raw["key"].trim() : "";
					if (agg === null) return json({ error: "Ожидался агрегатор polza или routerai" }, 400);
					if (key === "") return json({ error: "Ожидался непустой ключ" }, 400);
					const result = await fetchAggBalance(agg, this.deps.baseURLs()[agg], key);
					let saved = false;
					let saveError = null;
					if (result.ok) try {
						await this.deps.saveKey(agg, key);
						saved = true;
						await this.deps.prefs.setOptions({ aggregators: { [agg]: true } });
						this.deps.onChanged?.();
					} catch (error) {
						saveError = error instanceof Error ? error.message : String(error);
					}
					const verdict = result.verifiedBy === null ? "не принят" : `принят (${result.verifiedBy})`;
					this.deps.log(`ключ ${agg}: ${verdict}${saved ? ", сохранён" : ""}${saveError === null ? "" : `, не сохранён: ${saveError}`}` + (result.errors.length === 0 ? "" : ` · ${result.errors.join("; ")}`));
					return json({
						agg,
						ok: result.ok,
						revoked: result.revoked,
						verifiedBy: result.verifiedBy,
						saved,
						saveError,
						balance: result.balance === null ? null : {
							amount: result.balance.amount,
							available: result.balance.available,
							amountRub: result.balance.amount === null ? null : formatRub(result.balance.amount)
						},
						key: result.key === null ? null : {
							...result.key,
							limitRub: result.key.limit === null ? null : formatRub(result.key.limit),
							remainingRub: result.key.remaining === null ? null : formatRub(result.key.remaining)
						},
						errors: result.errors
					});
				})
			},
			{
				path: `${API_PREFIX}/key-remove`,
				methods: ["POST"],
				fetch: guard(async (request) => {
					const raw = await body(request);
					const agg = typeof raw["agg"] === "string" && AGG_IDS.includes(raw["agg"]) ? raw["agg"] : null;
					if (agg === null) return json({ error: "Ожидался агрегатор polza или routerai" }, 400);
					await this.deps.forgetKey(agg);
					this.deps.log(`ключ ${agg}: удалён из хранилища учётных данных`);
					return json({
						agg,
						ok: true
					});
				})
			}
		]);
	}
};
// src/update.ts
const REPO = "RMN9/sravni-ai-dsh-plugin";
const RELEASES_URL = `https://github.com/${REPO}/releases/latest`;
const API_URL = `https://api.github.com/repos/${REPO}/releases/latest`;
/**
* Текущая версия плагина.
*
* Основной путь — `package.json` рядом с собранной сборкой (lib/index.js лежит
* на уровень ниже package.json, он входит в `files`). Фолбек — захардкоженная
* константа на случай, если файл недоступен (например, bundle в один файл).
*/
const FALLBACK_VERSION = "0.3.0";
function currentVersion() {
	try {
		const here = dirname(fileURLToPath(import.meta.url));
		const raw = JSON.parse(readFileSync(join(here, "..", "package.json"), "utf8"));
		return typeof raw.version === "string" && /^\d+\.\d+\.\d+$/u.test(raw.version) ? raw.version : FALLBACK_VERSION;
	} catch {
		return FALLBACK_VERSION;
	}
}
/** Разбор версии: числа major/minor/patch и признак prerelease; null — не семвер. */
function semver(value) {
	const match = value.trim().replace(/^v/u, "").match(/^(\d+)\.(\d+)\.(\d+)((?:[-.].+)?)$/u);
	if (match === null) return null;
	const pre = match[4] !== void 0;
	return {
		nums: [
			Number(match[1]),
			Number(match[2]),
			Number(match[3])
		],
		pre
	};
}
/** a новее b? Prerelease-суффиксы (‑rc, ‑beta) считаются старше чистой версии. */
function isNewer(a, b) {
	const left = semver(a);
	const right = semver(b);
	if (left === null || right === null) return false;
	for (let i = 0; i < 3; i += 1) if (left.nums[i] !== right.nums[i]) return left.nums[i] > right.nums[i];
	return left.pre && !right.pre ? false : !left.pre && right.pre;
}
/**
* Проверить последний релиз на GitHub.
*
* Любая сеть — не повод падать: ошибка превращается в `{ status: 'error' }` с
* понятным текстом (лимиты API — 403/429 — описаны отдельно). Плагин при этом
* продолжает работать.
*/
async function checkRelease(signal) {
	try {
		const response = await fetch(API_URL, {
			signal: AbortSignal.any([signal, AbortSignal.timeout(1e4)]),
			headers: {
				accept: "application/vnd.github+json",
				"user-agent": "sravni-ai-dsh-plugin"
			}
		});
		if (response.status === 403 || response.status === 429) return {
			status: "error",
			message: `GitHub ограничил запросы (HTTP ${response.status}) — попробуйте позже`
		};
		if (response.status === 404) return {
			status: "error",
			message: "Релизы на GitHub не найдены (нет ни одного релиза)"
		};
		if (!response.ok) return {
			status: "error",
			message: `GitHub ответил HTTP ${response.status}`
		};
		const entry = await response.json();
		const tag = typeof entry?.tag_name === "string" ? entry.tag_name : null;
		if (tag === null) return {
			status: "error",
			message: "GitHub ответил без тега релиза"
		};
		const installed = currentVersion();
		if (!isNewer(tag, installed)) return {
			status: "current",
			message: `Установлена актуальная версия ${installed}`
		};
		const url = typeof entry?.html_url === "string" && entry.html_url !== "" ? entry.html_url : RELEASES_URL;
		return {
			status: "available",
			version: tag.replace(/^v/u, ""),
			url,
			message: `Доступна версия ${tag.replace(/^v/u, "")} (установлена ${installed})`
		};
	} catch (error) {
		if (signal.aborted) return {
			status: "idle",
			message: ""
		};
		const reason = error instanceof Error ? error.message : String(error);
		return {
			status: "error",
			message: /timeout|reset|econn|enotfound|not resolved|network|fetch failed/iu.test(reason) ? "GitHub недоступен: соединение сброшено или не отвечает (частая причина — блокировка api.github.com на сети; помогает VPN/прокси). Повторите позже." : `GitHub недоступен: ${reason}`
		};
	}
}
// src/index.ts
/**
* Sravni-AI — агрегаторы моделей (Polza, RouterAI) как провайдеры DeepSeek Harness.
*
* Плагин регистрирует маршруты агрегаторов (PiAiAdapter с OpenAI-совместимым API),
* каталог и офферы sravni-ai.ru, раздел в настройках и команду /sravni.
*
* ```yaml
* - id: llm-sravni-ai
*   name: '@sravni-ai/dsh-plugin'
*   config:
*     only152fz: true
* ```
*
* @module @sravni-ai/dsh-plugin
*/
const name = "llm-sravni-ai";
const inject = ["llm"];
const Config = Config$1;
const schema = Config$1;
const LOG = "[dsh-plugin-sravni-ai]";
function dshHome() {
	return process.env["DSH_HOME"] ?? join(homedir(), ".dsh");
}
const AGG_NAMES = {
	polza: "Polza",
	routerai: "RouterAI"
};
/** Подпись группы в пикере моделей: оператор первым — «Polza · Sravni-AI». */
const groupTitle = (agg) => `${AGG_NAMES[agg]} · Sravni-AI`;
function apply(ctx, rawConfig) {
	const config = resolveConfig(rawConfig);
	const home = join(dshHome(), "sravni-ai");
	const baseURLs = () => ({
		polza: trimSlash(config.aggregators.polza?.baseURL ?? "https://api.polza.ai/api/v1"),
		routerai: trimSlash(config.aggregators.routerai?.baseURL ?? "https://routerai.ru/api/v1")
	});
	const enabled = () => {
		const toggles = prefs?.current().aggregators ?? {};
		return {
			polza: toggles.polza ?? config.aggregators.polza?.enabled !== false,
			routerai: toggles.routerai ?? config.aggregators.routerai?.enabled !== false
		};
	};
	const keyRefOf = (agg) => credentialRef(config.aggregators[agg]?.apiKeyEnv.get() ?? CREDENTIAL_REFS[agg]);
	const only152fz = () => prefs?.current().only152fz ?? config.only152fz === true;
	const sideModel = () => prefs?.current().sideModel ?? config.sideModel.get() ?? "auto";
	let revision = 0;
	const modelsUpdated = () => {
		revision++;
		ctx.emit("llm/models-updated", routeOf("polza"));
	};
	const services = {};
	for (const service of [
		"credentials",
		"attachments",
		"fs"
	]) ctx.inject([service], (child) => {
		child.effect(() => {
			services[service] = child.get(service);
			if (service === "credentials") refreshKeys();
			return () => {
				delete services[service];
			};
		});
	});
	const catalog = new SravniCatalogStore({
		catalogUrl: config.catalogUrl || "https://sravni-ai.ru/data/catalog.json",
		offersUrl: config.offersUrl || "https://sravni-ai.ru/data/offers.json",
		cachePath: join(home, "catalog-cache.json"),
		ttlMs: 18e5,
		onChange: () => {
			modelsUpdated();
		},
		onError: (error) => {
			ctx.logger.warn(`${LOG} каталог: %s`, error instanceof Error ? error.message : String(error));
		}
	});
	const prefs = new PrefsStore(join(home, "settings.json"));
	prefs.load().then(() => {
		modelsUpdated();
	});
	const spend = new SpendLedger(join(home, "spend.json"), (error) => {
		ctx.logger.warn(`${LOG} расход: %s`, String(error));
	});
	/** Синхронный снимок ключей агрегаторов; обновляется в фоне. */
	const keysSnapshot = {
		polza: void 0,
		routerai: void 0
	};
	const currentKeys = async () => {
		const credentials = services.credentials;
		const out = {
			polza: void 0,
			routerai: void 0
		};
		for (const agg of AGG_IDS) {
			if (!enabled()[agg]) continue;
			const ref = keyRefOf(agg);
			const value = credentials !== void 0 ? (await credentials.resolve(ref))?.value : launchEnvironmentOf(ctx).get(ref)?.value;
			out[agg] = value === void 0 || value.length === 0 ? void 0 : assertUsableApiKey(value, "dsh-plugin-sravni-ai", ref);
		}
		return out;
	};
	const refreshKeys = async () => {
		try {
			const resolved = await currentKeys();
			let changed = false;
			for (const agg of AGG_IDS) if (keysSnapshot[agg] !== resolved[agg]) {
				keysSnapshot[agg] = resolved[agg];
				changed = true;
			}
			if (changed) modelsUpdated();
		} catch (error) {
			ctx.logger.warn(`${LOG} ключи: %s`, error instanceof Error ? error.message : String(error));
		}
	};
	const isActive = (agg) => enabled()[agg] && keysSnapshot[agg] !== void 0;
	/** Хранилище учётных данных harness — единственный путь записи ключей из UI. */
	const keyVault = () => {
		const service = services.credentials;
		if (service === void 0) throw new Error("в этой сборке DeepSeek Harness нет хранилища учётных данных — ключ сохранить некуда");
		return service;
	};
	/** Сохранить принятый ключ агрегатора и сразу обновить пикер моделей. */
	const saveKey = async (agg, key) => {
		await keyVault().set(keyRefOf(agg), key);
		await refreshKeys();
		modelsUpdated();
	};
	/** Удалить ключ агрегатора из хранилища. */
	const forgetKey = async (agg) => {
		await keyVault().unset(keyRefOf(agg));
		await refreshKeys();
		modelsUpdated();
	};
	/**
	* Офферы модели, видимые при текущих настройках: включённый агрегатор и 152-ФЗ.
	*
	* Только включённость агрегатора, без требования ключа: на холодном старте
	* ключи разрешаются асинхронно (сервис credentials внедряется позже плагина),
	* и если гейтить список моделей по ключу, пикер сессии до первого действия
	* пользователя оставался без вариантов провайдеров (как Polza и RouterAI,
	* модели показываются сразу, а ключ проверяется при запросе).
	*/
	const visibleOffers = (modelId) => catalog.offersOf(modelId).filter((offer) => enabled()[offer.agg] && (!only152fz() || offer.fz152));
	/**
	* Фактически используемый оффер агрегатора/апстрима по выбору пикера.
	* Один источник истины и для тела запроса (alias + provider order),
	* и для тарифов `toPiModel().cost`, и для `recordUsage`.
	*/
	const selectedOffer = (agg, modelId) => {
		const offer = catalog.offersOf(modelId).find((entry) => entry.agg === agg);
		if (offer === void 0) return void 0;
		for (const id of prefs.providersOf(modelId)) {
			const parsed = parseVariantId(id);
			if (parsed.provider === null || parsed.agg !== agg) continue;
			const provider = offer.providers.find((entry) => entry.name === parsed.provider);
			if (provider !== void 0 && (!only152fz() || provider.fz152)) return {
				...offer,
				prices: provider.prices
			};
		}
		const parsed = parseVariantId(prefs.choiceOf(modelId));
		if (parsed.provider !== null && parsed.agg === agg) {
			const provider = offer.providers.find((entry) => entry.name === parsed.provider);
			if (provider !== void 0 && (!only152fz() || provider.fz152)) return {
				...offer,
				prices: provider.prices
			};
		}
		return offer;
	};
	/** Цены фактически используемого агрегатора/провайдера по выбору пикера. */
	const priceSource = (agg, modelId) => selectedOffer(agg, modelId)?.prices;
	const profiles = () => {
		const stamp = `${revision}:${Object.values(keysSnapshot).map((key) => key === void 0 ? "-" : "x").join("")}:${JSON.stringify(prefs.current().modelChoices)}:${JSON.stringify(prefs.current().modelProviders)}:${prefs.current().enabledModels.join(",")}`;
		if (memo?.stamp === stamp) return memo.map;
		const selected = prefs.current().enabledModels;
		const map = /* @__PURE__ */ new Map();
		for (const agg of AGG_IDS) {
			const routeModels = [];
			for (const model of catalog.current()) {
				if (model.category !== "text") continue;
				if (!selected.includes(model.id)) continue;
				const offers = visibleOffers(model.id).filter((offer) => offer.agg === agg);
				if (offers.length === 0) continue;
				const offer = selectedOffer(agg, model.id) ?? offers[0];
				routeModels.push(toPiModel(model, offer, agg, baseURLs()[agg], offer.prices));
			}
			map.set(routeOf(agg), buildSravniProfile({
				agg,
				baseURL: baseURLs()[agg],
				models: routeModels,
				keyRef: keyRefOf(agg),
				displayName: groupTitle(agg),
				retryPath: `${name}.retryPolicy`,
				catalogEntry: (id) => catalog.get(id),
				onPayload: (state, payload, entry) => onPayload(agg, state, payload, entry)
			}));
		}
		memo = {
			stamp,
			map
		};
		return map;
	};
	let memo;
	/**
	* Payload-хук: alias агрегатора, провайдер, уровень рассуждений.
	*
	* Уровень выключенного режима не удаляет `reasoning` из тела: без явного
	* флага гибридные апстримы включают размышления по умолчанию, поэтому
	* выключение передаётся флагом (см. `applyReasoning`).
	*/
	const onPayload = (agg, state, payload, entry) => {
		const offer = visibleOffers(entry.id).find((entry2) => entry2.agg === agg) ?? catalog.offersOf(entry.id).find((entry2) => entry2.agg === agg);
		if (offer === void 0) return payload;
		payload["model"] = offer.model_alias === "" ? entry.id : offer.model_alias;
		if (entry.reasoning) applyReasoning(payload, entry.id, state.effort, reasoningInfoOf(entry));
		else {
			delete payload["reasoning"];
			delete payload["thinking"];
		}
		const parsed = parseVariantId(prefs.choiceOf(entry.id));
		const chosen = [];
		for (const id of prefs.providersOf(entry.id)) {
			const variant = parseVariantId(id);
			if (variant.provider === null || variant.agg !== agg) continue;
			const provider = offer.providers.find((entry2) => entry2.name === variant.provider);
			if (provider === void 0 || only152fz() && !provider.fz152) continue;
			if (!chosen.includes(provider.name)) chosen.push(provider.name);
		}
		if (chosen.length === 0 && parsed.provider !== null && parsed.agg === agg) {
			const provider = offer.providers.find((entry2) => entry2.name === parsed.provider);
			if (provider !== void 0 && (!only152fz() || provider.fz152)) chosen.push(parsed.provider);
		}
		if (chosen.length === 0) delete payload["provider"];
		else {
			const providerCost = (name) => chatCost(offer.providers.find((entry2) => entry2.name === name)?.prices ?? offer.prices);
			chosen.sort((a, b) => providerCost(a) - providerCost(b));
			payload["provider"] = {
				order: chosen,
				allow_fallbacks: false
			};
		}
		return payload;
	};
	const adapter = new SravniAdapter({
		profiles,
		resolveApiKey: async (provider) => {
			const agg = AGG_IDS.find((agg) => routeOf(agg) === provider) ?? "polza";
			const key = keysSnapshot[agg];
			if (key !== void 0) return key;
			throw new LlmError(`${AGG_NAMES[agg]}: нет ключа ${config.aggregators[agg]?.apiKeyEnv.get() ?? CREDENTIAL_REFS[agg]}. Сохраните ключ в хранилище учётных данных harness.`, "MISSING_CREDENTIAL");
		},
		auth: SRAVNI_AUTH,
		resolveAttachments: () => services.attachments,
		resolveImageAccess: () => void 0,
		onReplayDegrade: ({ model, reason }) => {
			ctx.logger.warn(`${LOG} история ${model}: replay недоступен, отправляю нейтральный контент (${reason})`);
		}
	}, { usage: (options, chunk) => {
		if (chunk.type !== "usage" || options.sessionId === void 0) return;
		const agg = AGG_IDS.find((id) => routeOf(id) === options.provider);
		const prices = agg === void 0 ? void 0 : priceSource(agg, options.model);
		spend.record(String(options.sessionId), options.model, prices, chunk.usage);
	} }, (model) => {
		const entry = catalog.get(model.id);
		if (entry === void 0) return void 0;
		const description = describe(entry, bestPricesSync(entry));
		return description === "" ? void 0 : { description };
	});
	const bestPricesSync = (entry) => {
		let best;
		let bestCost = Number.POSITIVE_INFINITY;
		for (const offer of visibleOffers(entry.id)) {
			const cost = chatCost(offer.prices);
			if (cost < bestCost) {
				best = offer.prices;
				bestCost = cost;
			}
		}
		return best;
	};
	const ROUTES = AGG_IDS.map(routeOf);
	ctx.llm.registerAdapter(ROUTES, adapter);
	ctx.llm.registerConfigurableProviders(AGG_IDS.map((agg) => ({
		provider: routeOf(agg),
		displayName: groupTitle(agg),
		settingsNs: ctx.fiber.entry?.options.id ?? "llm-sravni-ai",
		settingsPath: []
	})));
	ctx.inject(["settings"], (scope) => {
		scope.effect(() => scope.settings.configure({ auto: false }, ctx.fiber));
	});
	ctx.on("loader/volatile-update", () => {
		modelsUpdated();
	});
	ctx.on("credentials/reference-updated", () => {
		refreshKeys();
	});
	ctx.effect(() => {
		catalog.start();
		refreshKeys();
		let attempts = 0;
		const retry = setInterval(() => {
			attempts += 1;
			refreshKeys();
			if (AGG_IDS.some((agg) => keysSnapshot[agg] !== void 0) || attempts >= 30) clearInterval(retry);
		}, 2e3);
		const timer = setInterval(() => {
			catalog.refresh();
			refreshKeys();
		}, 3e5);
		return () => {
			clearInterval(timer);
			clearInterval(retry);
		};
	}, "sravni-ai: catalog");
	ctx.effect(() => {
		spend.load();
		return () => {
			spend.save();
		};
	}, "sravni-ai: spend ledger");
	const redirected = /* @__PURE__ */ new WeakSet();
	const cheapestCached = () => {
		let best;
		for (const model of catalog.current()) {
			if (model.category !== "text") continue;
			for (const offer of visibleOffers(model.id)) {
				if (offer.prices.tok_cache === null) continue;
				const cost = agentCost(offer.prices);
				if (best === void 0 || cost < best.cost) best = {
					agg: offer.agg,
					model,
					cost
				};
			}
		}
		return best === void 0 ? void 0 : {
			agg: best.agg,
			model: best.model
		};
	};
	const cheapestForModel = (modelId) => {
		const entry = catalog.get(modelId);
		if (entry === void 0) return void 0;
		const offers = visibleOffers(modelId);
		if (offers.length === 0) return void 0;
		let best;
		let bestCost = Number.POSITIVE_INFINITY;
		for (const offer of offers) {
			const cost = chatCost(offer.prices);
			if (cost < bestCost) {
				best = offer;
				bestCost = cost;
			}
		}
		return {
			agg: best.agg,
			model: entry
		};
	};
	ctx.on("llm/stream", (options, next) => {
		const purpose = options.purpose;
		if (purpose !== "session-title" && purpose !== "compaction") return next();
		if (redirected.has(options)) return next();
		const side = sideModel();
		if (side === "disabled") return next();
		const target = side === "auto" ? cheapestCached() : cheapestForModel(side);
		if (target === void 0) return next();
		const { reasoningEffort: _effort, ...rest } = options;
		const copy = {
			...rest,
			provider: routeOf(target.agg),
			model: target.model.id
		};
		redirected.add(copy);
		return ctx.llm.stream(copy);
	});
	let update = {
		status: "idle",
		message: ""
	};
	const updateController = new AbortController();
	let updatePending;
	const checkUpdates = async () => {
		if (updatePending !== void 0) return updatePending;
		if (update.status === "checking") return;
		update = {
			status: "checking",
			message: ""
		};
		updatePending = checkRelease(updateController.signal).then((result) => {
			update = result;
		}).catch(() => {
			update = {
				status: "error",
				message: "Не удалось проверить обновления"
			};
		}).finally(() => {
			updatePending = void 0;
		});
		await updatePending;
	};
	ctx.effect(() => {
		checkUpdates();
		const timer = setInterval(() => {
			checkUpdates();
		}, 432e5);
		return () => {
			clearInterval(timer);
			updateController.abort();
		};
	}, "sravni-ai: update check");
	const api = new SravniApi({
		catalog,
		prefs,
		spend,
		only152fz,
		sideModel,
		currentKeys,
		ready: () => prefs.ready(),
		enabled,
		baseURLs,
		saveKey,
		forgetKey,
		onChanged: () => {
			refreshKeys();
			modelsUpdated();
		},
		update: () => update,
		checkUpdates,
		currentVersion,
		log: (message) => {
			ctx.logger.warn(`${LOG} ${message}`);
		}
	});
	const crossFallback = () => prefs?.current().crossAggFallback === true;
	/** Порядок агрегаторов по пользовательскому приоритету: верхний — основной. */
	const priorityOrder = () => {
		const pref = prefs.current().aggPriority;
		return [...AGG_IDS].sort((a, b) => {
			return (pref.indexOf(a) === -1 ? pref.length : pref.indexOf(a)) - (pref.indexOf(b) === -1 ? pref.length : pref.indexOf(b));
		});
	};
	/** Ошибка нехватки баланса: 402, insufficient balance, кредиты, квота. */
	const isBalanceError = (error) => error instanceof Error && /402|insufficient|balance|баланс|кредит|квот|quota/iu.test(error.message);
	/** Следующий активный агрегатор с ключом, положительным балансом и этой моделью. */
	const nextAgg = (modelId, current) => {
		for (const agg of priorityOrder()) {
			if (agg === current || !isActive(agg)) continue;
			if (!visibleOffers(modelId).some((offer) => offer.agg === agg)) continue;
			if (api.zeroBalance(agg)) continue;
			return agg;
		}
	};
	const failoverSeen = /* @__PURE__ */ new WeakSet();
	ctx.on("llm/stream", (options, next) => {
		const current = AGG_IDS.find((agg) => routeOf(agg) === options.provider);
		if (current === void 0 || failoverSeen.has(options) || !crossFallback()) return next();
		const alt = nextAgg(options.model, current);
		if (alt === void 0) return next();
		if (api.zeroBalance(current)) {
			const copy = {
				...options,
				provider: routeOf(alt)
			};
			failoverSeen.add(copy);
			return ctx.llm.stream(copy);
		}
		return (async function* () {
			try {
				for await (const chunk of await next()) yield chunk;
			} catch (error) {
				if (!isBalanceError(error)) throw error;
				const again = nextAgg(options.model, current);
				if (again === void 0) throw error;
				ctx.logger.warn(`${LOG} ${AGG_NAMES[current]}: нет баланса — фолбек на ${AGG_NAMES[again]}`);
				const copy = {
					...options,
					provider: routeOf(again)
				};
				failoverSeen.add(copy);
				for await (const chunk of ctx.llm.stream(copy)) yield chunk;
			}
		})();
	});
	ctx.inject(["connection"], (scope) => {
		for (const route of api.routes()) scope.effect(() => {
			try {
				return scope.connection.fetch.register({
					...route,
					requestBody: "buffered"
				});
			} catch (error) {
				ctx.logger.error(`${LOG} маршрут ${route.path}: %s`, error instanceof Error ? error.message : String(error));
				return () => {};
			}
		}, `sravni-ai: ${route.path} ${route.methods.join("/")}`);
	});
	ctx.logger.info(`${LOG} маршруты агрегаторов: ${AGG_IDS.map((agg) => `${routeOf(agg)} (${enabled()[agg] ? "вкл" : "выкл"})`).join(", ")}`);
}
export { Config, apply, dshHome, inject, name, schema };
