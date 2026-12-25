# Что изменилось в 1.0.13

> Все изменения ниже — с момента публикации `v1.0.12`.

## Убрали

- **В прогреве кэша:** ценовой фильтр (`minInputPriceRub: 50`), лимит паузы (`maxPauseMinutes: 25`), `maxPingsPerPause: 2` и планировщик `keepAliveIntervals()`. Решение «дорогая модель или дешёвая, сколько греть» теперь целиком за пользователем.
- **Автопроверку обновлений через `api.github.com`:** `checkRelease`, `semver`, `isNewer`, фолбэк `1.0.7` (упиралась в лимиты GitHub API).
- **Выключение обоих движков компакта одновременно** (`disabled: true` у `compaction-basic` и нашего): из-за этого агент оставался без `ctx.compaction` и ручного `/compact`.

## Добавили

- **ID запроса в ошибках агрегаторов:** при отказе Polza/RouterAI к сообщению дописывается `ID запроса: gen_…` / `rai-…` (тот же идентификатор, что в биллинге). Источники: `id` SSE-чанка (`observeChunk`), заголовок `x-generation-id`/`generation-id` (`observeHeaders`/`observeResponse`), заголовки/`.requestID` исключения или текст ошибки; без ID текст прежний, повторно не дублируется.
- **Единый классификатор ошибок:** `src/aggregator-error.ts` (`errorFacts`, `canonicalFailure`, `generationIdFromHeaders/Chunk/Error`, `isRouterMaxTokensRejection`), классификация нехватки баланса (402/текст/код), проверка `scripts/check-aggregator-errors.mjs` с кейсами `gen_…`/`rai_…` и без ID.
- **Русские подписи в пикере:** «Effort» → **«Рассуждения»**, «Default» → **«По умолчанию»** через `ctx.locale.bind('model')`, без смены языка интерфейса Harness и повторной регистрации словаря.
- **Уровни рассуждений по метаданным каталога:** `reasoning_info` (`levels`, `min_effort`, `can_disable`) через `thinkingLevelMap` / `WIRE_LEVEL_OF`, `clampEffort` не даёт уйти ниже разрешённого минимума. При `reasoning: false, reasoning_info: null` (например `tencent/hy4.1-flash`) подставляется `FALLBACK_REASONING_INFO` (`none/max`, принудительно `none`); у моделей с `min_effort: low` (например `z-ai/glm-5.3-flash`) «Выкл.» не показывается, выбор поднимается до минимума.
- **Проверку доступности провайдеров:** `src/client/ProbePanel.tsx`, пакетный ping, применение результата к пикеру («Выбрать живых единственными», «Добавить живых в фолбэк», «Убрать не работающих»), время проверки в `probe.ts`.
- **Лимиты апстрима:** `src/limits.ts` читает `/api/v1/models/<slug>/endpoints` у RouterAI; в настройках показывается лимит ответа (`ответ до {tokens}`), чтобы ранний обрыв не принимали за ошибку плагина.
- **Интерфейс:** явный `Session ID` в фильтре сессий, маска ключа (`....xskQ`), поиск по вендору, ссылка на GitHub Releases при tarball-установке, отступ и ширина поля поиска сессий; новые логотипы `white_logo.svg`, `dark_logo.svg`, `color_plugin_logo.svg`.

## Поменяли

- **«Выключен» в компакте:** штатный `compaction-basic` включён с `auto: false` — ручной `/compact` работает, автосжатие не регистрируется. `migrateLegacyCompact` + `ensureCompactionEngine` при старте переводят старый профиль 1.0.12 с обоими `disabled: true` в новый вид, не включая автосжатие и сохраняя кастомные пороги.
- **Прюнер:** наш движок работает поверх базового, не выключая его; `readCompactState`/`readPrunerState` обновлены под эту схему.
- **Триггеры:** основное событие — 0.4 `agent/request-finish` (с проверкой `reason.kind`/`reason.failure`), `agent/request-error` оставлен для 0.3.x; `engines.dsh` и peer-зависимости расширены до `>=0.3.0-rc.4 <0.5.0-0`.
- **Прогрев кэша:** режимы `off / on / dry` (по умолчанию `off`), `1` пинг на паузу, интервал `5` мин, минимальный контекст `30 000` токенов; `keepAliveAllowed` проверяет только режим и объём контекста.
- **Тексты:** «перейдет/произойдет» → «перейдёт/произойдёт».

## Обновление

Обновитесь до **1.0.13** и перезапустите DeepSeek Harness. Все версии ниже `1.0.13` помечаются на npm как устаревшие (`deprecated`).
