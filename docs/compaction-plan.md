# План встраивания детерминированного сжатия контекста

Документ фиксирует разведку по DSH `0.3.0-rc.4` и план интеграции в
`sravni-ai-dsh-plugin`. Код плагина на этом этапе не меняется.

## 0. Выводы коротко

- **Штатный прунер `dsh-compaction-tool-result-pruner` уже делает обрезку
  «голова + маркер + хвост»** для текстовых `tool/result` (по Unicode
  code points, default 8192 → 4096 + маркер + 1024). Свою обрезку длинных
  выводов в `tools/post-execute` **не пишем** — это дубль. Он запускается
  только когда в `compaction-basic` уже сработал триггер давления/переполнения
  (при `auto: false` в профиле — не запускается сам).
- **Keep-alive кэша в 0.3 штатно нет.** Есть события `agent/status`
  (`idle`/`running`), `agent/turn-stopping` (только нормальное завершение
  хода), `session/disposed` и `session/event` (`turn/end`). Идею берём из
  `plexus-dsh-warm`: `llm/stream` запоминает последний запрос цикла и
  `usage`, `unref`-таймер пингует его же с `maxTokens: 1`.
- **Безопаснее всего:** включать keep-alive только для маршрутов, где
  калькулятор цен видит скидку на кэш и высокий `tok_in` (не Flash),
  по умолчанию `off` / `dry`, с жёсткими лимитами и отменой при новом ходе.

## 1. Идеи из готовых решений (без копирования кода)

### fan56/dsh-dcp и Opencode-DCP/opencode-dynamic-context-pruning

- **Dedup tool + args.** Сигнатура — имя инструмента + нормализованные
  аргументы (ключи объекта отсортированы, `undefined`/`null` отброшены).
  Из одинаковых вызовов остаётся самый свежий результат; старые заменяются
  плейсхолдером или помечаются заметкой «выполнено N раз».
- **Плейсхолдеры «на лету».** В OpenCode DCP `tool`-part перед отправкой
  заменяется короткой строкой вроде `[Output removed to save context -
  information superseded or no longer needed]`; журнал сессии при этом не
  мутируется. Это идея для слоя «модель-видимой проекции», но в DSH 0.3 её
  нужно реализовывать через замену в журнале (см. § 2).
- **Очистка старых ошибок.** OpenCode DCP удаляет *вход* упавшего
  инструмента старше N ходов, текст ошибки оставляет. `dsh-dcp` сворачивает
  старые строки ошибок в заметку «({n} earlier errors elided)», сохраняя
  последнюю ошибку и не трогая `protectedTools`.
- **Защита последних N раундов.** `turnProtection.turns`: tool call моложе N
  шагов вообще не попадает в кандидаты на очистку. Реализуется отбором
  кандидатов, а не отдельным триггером.
- **Целостность пар tool_call / tool_result.** Сжимать только по
  «сбалансированному срезу»: `tool/call` без парного `tool/result` не
  трогать, границы диапазона выравнивать по парам. Плейсхолдер заменяет
  **содержимое** `tool/result`, позиция блока в списке сообщений остаётся,
  поэтому пара не рвётся.
- **Инвариант `model-visible ⟺ logged`.** В DSH всё видимое моделью должно
  восстанавливаться из журнала; поэтому наши замены — это записи в журнал
  (`replace` + теневая цена), а не мутация запроса.

### LoveDoLove/dsh-token-saver

- Обрезка слишком длинных выводов делается **на входе** через
  `tools/post-execute` (а не в `llm/stream` перед отправкой).
- **Голова + хвост.** Бюджеты в байтах UTF-8, не в символах (дефолт 16 KB +
  8 KB); срез по границе строки; маркер сообщает, сколько байт вырезано.
- Ошибки, структурированные значения и не-текстовые блоки не трогаются;
  замена принимается только если она не пустая и строго меньше исходной;
  любая ошибка — fail-open (оригинал).
- В DSH 0.3 запрос агента приходит в `llm/stream` **deep-frozen** и является
  чистой функцией журнала, поэтому переписывание тела запроса на этом слое
  не рассматриваем (см. § 2).

### Влияние этих методов на Prompt Cache

- Кэш провайдера — точное совпадение **префикса** промпта (системный промпт,
  схемы инструментов, история). Любая правка более раннего токена
  инвалидирует префикс от места правки до конца.
- Поэтому очистка **на каждом ходе** (dedup, ошибки) даёт промахи кэша на
  каждом шаге. В dsh-dcp и OpenCode DCP такие стратегии пересчитываются
  редко — вместе с общим сжатием: один перезапуск префикса вместо серии.
- После сжатия системный промпт пересобирается следующей попыткой, что может
  инвалидировать кэш ещё раньше выбранного диапазона (это отмечено в
  README `dsh-compaction-basic`).
- **Рекомендация:** при скидке на кэш — очистка пакетом по жёсткому порогу;
  при отсутствии скидки — можно чаще, но и там пакет не хуже.

## 2. Сверка с DSH 0.3.0-rc.4

Проверено по исходникам пакетов установленного рантайма 0.3.0-rc.4
(`app.asar`) и по типам `@deepseek-ai/dsh-llm@0.3.0-rc.4`. Приёмы из ветки
0.2 (`onPayload` для переписывания промпта) не переносим.

### Где можно менять модель-видимое

`@deepseek-ai/dsh-llm` 0.3: `llm/stream` — waterfall вокруг каждого вызова,
но запрос агентского цикла приходит **deep-frozen** и обязан быть
восстановим из журнала сессии («callers must keep all model-visible input
reconstructable from the session log»; слушатель вправе читать, не
переписывать `options`). Значит:

- `llm/stream` — для наблюдения, обёртки потока (usage, стоп-кран, фолбэк),
  но не для правки сообщений;
- правка переносится на уровень сессии: `agent/pre-step` + `session.append`
  с `surfaceOp`, для диапазонов — штатная `CompactionEngine`.

События 0.3, на которые можно опираться:

| Цель | Событие | Примечание |
|---|---|---|
| Перед шагом | `agent/pre-step` (waterfall) | `modelSelection` уже зафиксирован; можно `reject`/`enter` |
| Переполнение окна | `agent/request-error` (`CONTEXT_WINDOW_EXCEEDED`) | `compaction-basic` возвращает `{kind:'retry'}` после сжатия |
| Ход завершается нормально | `agent/turn-stopping` | **не вызывается** при ходе, закрытом ошибкой/отменой |
| Драйвер стал простаивать | `agent/status` (`idle`/`running`) | `idle` = нет активного драйвера; включает и maintenance-задачи |
| Сессия освобождена | `session/disposed` | снять таймеры и состояние по `session.id` |
| Журнал | `session/event` (`turn/start`, `turn/end`, `request/header`, …) | метрики, сброс счётчиков |

### Замена штатного compaction своим алгоритмом

Штатный контракт 0.3 — абстрактный сервис `ctx.compaction`
(`@deepseek-ai/dsh-compaction`, класс `CompactionEngine`):

- `compactIfNeeded(agent, trigger, signal)` — автозапуск (`pressure` |
  `context-overflow`), возвращает `CompactionResult | null`;
- `compactNow(agent, signal, sourceCommandId?)` — ручное сжатие между ходами
  (`/compact`), `turn: null`;
- `compactRegion(start, end, agent, signal?)` — явный инклюзивный диапазон в
  поверхностных позициях, края сбалансированы по парам tool call/result.

Один сервис на контекст: наш движок регистрируется вместо
`compaction-basic`. В профиле это делается в cordis-группе `compaction`
(сейчас там `compaction-basic`, `command-compact`, `tool-result-pruner`):

```yaml
- id: compaction
  name: cordis:group
  group: true
  isolate:
    compaction: true
    toolResultPruner: true
  config:
    - id: compaction-basic
      name: '@deepseek-ai/dsh-compaction-basic'
      disabled: true                     # выключаем движок с LLM-суммаризацией
    - id: command-compact
      name: '@deepseek-ai/dsh-command-compact'
    - id: tool-result-pruner
      name: '@deepseek-ai/dsh-compaction-tool-result-pruner'
    - id: sravni-cheap-compaction
      name: '@sravni-ai/dsh-plugin'      # наш движок, своего subpath-экспорта
```

Два варианта подмены:

1. **Минимальный (как dsh-dcp):** наследник `BasicCompactionEngine`
   переопределяет только `summarize()`; триггеры, retention, лимиты, цены и
   безопасные границы — штатные. Меньше ответственности, но зависимость от
   `dsh-compaction-basic` и его конфига; и LLM-суммаризация не вызывается,
   но
   механику `compactNow`/`compactRegion` наследуем.
2. **Полный:** наследник `CompactionEngine` реализует все три операции
   детерминированно. Больше контроля, больше ответственности за инварианты 0.3.

Наш движок должен работать и при `auto: false` (текущий desktop-профиль:
автозапуск выключен, остаётся `/compact` и ручной `compactNow`).

### Инварианты 0.3 для нашего алгоритма

1. **Журнал — источник правды.** Замена — новое событие с `surfaceOp:
   { op:'replace', startSeq, endSeq }` (для `tool/result` — событие
   `tool/result`, для сообщений — своё поверхностное событие) и
   синхронно соседствующее событие тенево́й цены `compaction/prune` до
   `replace`.
2. **Пары tool_call/tool_result не рвутся.** Для диапазонов —
   `toolPairingBalancedBefore/After` из `@deepseek-ai/dsh-compaction`; для
   плейсхолдера по `tool/result` заменяем только содержимое, `toolCallId`,
   `source`, `isError` сохраняем.
3. **`system/message` на позиции 0 не трогаем** (защищён поверхностным fold).
4. **Ошибка сжатия — fail-open:** вернуть `null`/пропустить, не бросать ход.
5. **Перед `replace` — проверка границ**; при сомнении не сжимать.
6. **`compactNow`/`/compact` и `compactRegion` остаются живыми.**

### Штатный прунер `dsh-compaction-tool-result-pruner` — что уже умеет

Сверено по `src/config.ts`, `src/types.ts`, `src/index.ts` 0.3.0-rc.4:

- режет **только `tool/result`** и **только `text`-блоки**; `image`, `file`
  и прочие блоки идут как есть, порядок не меняется;
- размер — в **Unicode code points** по сумме текстовых блоков одного
  результата; порог `thresholdChars` (default `8192`), сохраняет
  `headChars=4096` и `tailChars=1024`, вставляет маркер
  `\n\n[... tool result middle pruned ...]\n\n`; конфиг гарантирует
  `head + маркер + tail ≤ threshold`;
- по сути это **голова + маркер + хвост** (вырезается середина); не
  «по месту», а детерминированно и независимо от формата;
- каждая замена — событие `tool/result` с `surfaceOp: replace` и
  `sourceEventSeqs: [seq]`, перед ней `compaction/prune` с теневой ценой;
- **не делает:** dedup tool+args, очистку старых ошибок (`isError` не
  читает), защиту последних N раундов, обрезку `user`/`assistant`,
  токен-бюджеты (только символы), работу с не-`tool/result` событиями;
- штатный `compaction-basic` вызывает `pruneSession` **только после**
  проверки порога давления (`compactPressure`) или при
  `context-overflow` — перед выбором диапазона суммаризации. Ниже порога
  прунер не запускается.

**Вывод:** дублировать head+tail в `tools/post-execute` не нужно — штатный
прунер уже делает это для `tool/result` и пишет `compaction/prune`. Наш
модуль добавляет только то, чего в нём нет: dedup `tool-call + args`,
очистку старых ошибок, защиту последних N раундов и пакетный режим. Если
в профиле штатный прунер выключен/настроен не так — его перенастраиваем
(`thresholdChars/headChars/tailChars`), а не пишем свой.

## 3. Прогрев кэша (Keep-Alive)

### Что делает plexus-dsh-warm

`packages/plexus-dsh-warm/src/index.ts` (AidamirKaraziev/plexus-dsh;
целевой DSH 0.2.2-rc.5, но `llm/stream`-подход совместим с 0.3):

1. На `llm/stream` запоминает ходовой запрос (есть `sessionId`, нет
   `purpose`) **по ссылке** и из чанка `usage` считает размер контекста
   (`inputTokens + cacheReadTokens + cacheWriteTokens`).
2. На `agent/turn-stopping` взводит `setTimeout(...).unref()`; если
   контекст меньше `minContextTokens` (default 30k) — не взводит.
3. Раз в `pingEveryMin` (по модели, `providers.json`) выпускает **тот же
   запрос** через `ctx.llm.stream({ ...request, maxTokens: 1, signal })` —
   тот же `messages`/`provider`/`model`, новый объект и свой `AbortController`.
   Мимо агента, журнал сессии не пишется.
4. Остановка: `agent/pre-step` (новый шаг), истёк `maxPauseMin`, маленький
   контекст, `session/disposed`, `ctx.effect` cleanup; текущий пинг
   отменяется при новом ходе.
5. Свой пинг помечается `WeakSet`, чтобы `llm/stream` не принял его за
   новый ход; пишет журнал `kind: ping` с ценой и признаком попадания.
6. Модели, для которых пингуют, перечислены вручную (TTL, цены, паузы);
   `flash`-модели в списке нет.

### Есть ли в 0.3 штатные события простоя / таймеры

- Отдельного «idle timer» и событий «пользователь ушёл» **нет**.
- `agent/status` (`idle`/`running`) — ближайшее; но `idle` = нет активного
  драйвера, сюда же попадают maintenance-задачи (`runMaintenance`,
  например, `compactNow`) и follow-up; слепо пинговать на `idle` нельзя.
- `agent/turn-stopping` — не надёжен как сигнал покоя: вызывается только
  при нормальном завершении хода, не при ошибке/отмене (это уже отмечено
  в нашем `src/index.ts` про стоп-кран). Надёжнее — `session/event`
  с `turn/end` или `agent/status: idle` с перепроверкой перед пингом.
- Штатных таймеров/хуков «держать кэш тёплым» в 0.3 нет — это
  ответственность плагина (таймер с `unref`, отмена, cleanup).

### Риски и как безопаснее реализовать

- Пинг — реальный запрос: расход денег, израсходование квоты/RPM, риск 429
  (особенно Google Free Tier с нашим `GoogleLimiter`), возможно попадание в
  логику стоп-крана/фолбэка.
- Тело пинга должно байтово совпадать с последним ходовым запросом: тот же
  alias, `reasoning`, `provider.order`. Значит, пинг должен идти через
  тот же `ctx.llm.stream`, а `onPayload` пересчитает alias/пин так же, как
  для хода; помечать пинг `WeakSet`, чтобы наши `llm/stream`-слушатели
  (redirect, фолбэк, retry) его не трогали.
- Условие «есть скидка на кэш» — по калькулятору: `tok_cache !== null &&
  tok_in !== null && tok_cache < tok_in` (цены из `selectedOffer` для
  фактически выбранного провайдера). При `tok_cache === null` — скидки нет.
- «Дорого́й vs дешёвый» — порогом по цене, не списком имён:
  `tok_in ≥ keepAliveMinInputPriceRub` (например, фиксированная граница в
  рублях за 1M) — Flash и бесплатные модели отсекаются автоматически.
- Экономика: пинг стоит `C * tok_cache`; выгода — `C * (tok_in - tok_cache)`
  на первом запросе следующего хода при попадании. Пинг оправдан только
  при `токен кэша` заметно ниже `tok_in` и при учёте TTL (без TTL пинги
  бессмысленны — промах всё равно, деньги потрачены).
- Обязательно: флаг `keepAlive: 'off' | 'dry' | 'on'` (дефолт `off`),
  `maxPauseMin`, лимит показов, отключение под стоп-краном, отключение
  для Google Free Tier, отмена пинга при новом шаге/шаге раннего старта.

### Варианты реализации

- **A. Минимальный (plexus):** `llm/stream` (запомнить запрос + `usage`) +
  `agent/turn-stopping` (взвести `unref`-таймер) + `agent/pre-step`/
  `session/disposed` (снять); пинг через `ctx.llm.stream` с `maxTokens:1`.
  Просто, но `turn-stopping` не ловит ошибочные/отменённые ходы — таймер
  тогда не взводится (не опасно, но меньше пользы).
- **B. Аккуратнее (рекомендуется):** запоминание в `llm/stream`;
  взвод по `session/event` `turn/end` (переживает ошибки), fallback на
  `agent/status: idle` с двойной проверкой `agent.status === 'idle'` и
  паузой перед пингом; снятие на `agent/pre-step`, `session/disposed`,
  `ctx.effect`; пинг через `ctx.llm.stream` тем же объектом-запросом с
  `maxTokens:1` и пометкой `WeakSet`.
- **C. Только наблюдение:** не пингуем, а пишем в лог/UI «кэш скоро
  остынет»; ничего не тратит само. Для дорогих моделей по умолчанию `dry`.

### Как связать с калькулятором цен

| Условие по ценам выбранного провайдера | Поведение очистки |
|---|---|
| `tok_cache < tok_in` (скидка на кэш есть) | **Пакетно по жёсткому порогу**: очистка при давлении (`tokenMeter.measure` выше порога доли окна, напр. 0.7) или по `minTurnGap`, чтобы не сбрасывать префикс на каждом шаге |
| `tok_cache === null` или `tok_cache >= tok_in` (скидки нет) | **На каждом ходе**: сброс кэша дешев, можно чистить после каждого шага |

Режим выбираем по `Prices` из каталога в момент запроса (`priceSource`;
цены пикера `variant`). «Авто (кэш)» (`agentCost`) обычно выбирает
дешёвый `tok_cache` → пакетный режим; «Авто» (`chatCost`) — как получится
по фактическому `tok_cache`.

## 4. План интеграции в наш плагин

### Структура (без внешних зависимостей)

- `src/context-pruner.ts` — чистый детерминированный алгоритм:
  нормализация и подпись `tool-call` (`name + canonical args JSON`),
  выбор дублей (свежий оставить, старые заменить плейсхолдером),
  очистка старых ошибок `tool/result` с защитой последних N ходов и
  `protectedTools`, проверка пар tool-call/tool-result по `session.surface`,
  оценка токенов. Возвращает данные замен (seq, текст), без I/O.
  (реализовано; `planContextPruning`, `planNoOp`, `NO_OP_DIRECTIVE`)
- `src/compaction-policy.ts` — правило «есть ли скидка кэша» по `Prices` и
  пороги `keepAlive*`, `pruneThresholdTokens` (вместо `cost-policy.ts`).
- `src/context-pruner-host.ts` — хост очистки: `agent/pre-step`, запись
  замен (`compaction/prune` + `replace`) через `session.append`, режим по
  тарифам, детектор «вечной отладки».
- `src/cheap-compaction.ts` — `CompactionEngine` (все три операции,
  сводка-заметка без LLM); `src/compaction-entry.ts` — его точка входа для
  cordis-группы `compaction` (`@sravni-ai/dsh-plugin/compaction`).
- `src/keep-alive.ts` — таймер кэша (вариант B), выключен по умолчанию.
- `scripts/check-context-pruner.mjs` — офлайн-тесты: пары, дубль, ошибки,
  защита, идемпотентность, «не хуже исходного», «без выигрыша не пишем»,
  детектор «вечной отладки», политика тарифов и keep-alive; дополнительно —
  дедупликация по содержимому результата (нормализованный текст: `npm test` /
  `npx vitest` → ранние копии в плейсхолдер) и схлопывание подряд идущих
  одинаковых многострочных блоков внутри вывода с пометкой
  `[... повторено ещё N раз ...]`.

### Где выведены опциональные настройки

Раздел «Sravni-AI» → Настройки (`src/client/SettingsPage.tsx`) перестроен
под единую двухшаговую схему для обоих блоков:

- **Компакт (сжатие длинного чата)**: главный чекбокс «Включить сжатие
  длинных чатов» → переключатель «Штатный (нейросетью)» / «Наш (бесплатно,
  0 токенов)» → тюнинг выбранного движка. Штатный — параметры
  `compaction-basic` (`thresholdRatio`, `retainRatio`, `headroomTokens`,
  `compactionRetries`, `auto`); наш — порог в токенах (`thresholdTokens`) и
  режим срабатывания (`trigger`: `auto`/`manual`).
- **Прюнер (обрезка логов и повторов)**: главный чекбокс «Включить очистку
  мусора (Прюнер)» → переключатель «Штатный (только обрезка длинных
  выводов)» / «Наш (удаление повторов, старых ошибок и защита от
  зацикливания)» → тюнинг выбранного движка. Штатный — `thresholdChars`,
  `headChars`, `tailChars`; наш — `protectedTurns` и тумблер детектора
  «вечной отладки» (`noOpGuard`).
- **Прогрев кэша в паузах (Keep-Alive)** — отдельный простой чекбокс
  (`keepAlive`: `on`/`off` в `settings.json`).

Оба блока читают **реальное состояние** профильного `cordis.patch.yml`
(`GET /api/sravni/state` → поле `compaction`, `src/cordis-config-host.ts`):
если записей движков нет или они `disabled: true` — чекбокс снят, настройки
скрыты. Главный чекбокс при включении вставляет дефолтную конфигурацию
(штатный движок), при выключении — ставит `disabled: true` обоим движкам.
Правка YAML идёт штатным yaml-сериализатором в диалекте DSH (`!!js` и
комментарии сохраняются, `src/cordis-patch.ts`), с резервной копией
`cordis.patch.yml.bak` и живой реконсиляцией через
`reconcileProfilePatches`; если она невозможна/отложена — UI показывает,
что изменение применится после перезапуска DSH.

**Компаньон-записи в профиле**: наш прюнер живёт отдельной записью
`context-pruner` (`@sravni-ai/dsh-plugin/context-pruner`,
`src/context-pruner-entry.ts`) — для переключателя «штатный/наш» в YAML её
добавляет/включает та же правка; основной `llm-sravni-ai` больше не
подвешивает прюнер сам по себе.

**Инженерные пороги** Keep-Alive (не вынесены в схему): `minInputPriceRub`
50, `minContextTokens` 30000, `minIntervalMinutes` 5, `maxPauseMinutes` 25
(`src/index.ts`).

### Реализовано (эта задача)

1. `src/context-pruner.ts` + `src/context-pruner-host.ts` +
   `scripts/check-context-pruner.mjs` — dedup `tool+args`, очистка старых
   ошибок, защита последних N раундов, protectedTools, не-текстовые блоки,
   идемпотентность, детектор «вечной отладки» (3 раунда без правок и без
   ошибок проверок → короткая директива-заметка в `user/message`).
2. `src/cheap-compaction.ts` + `src/compaction-entry.ts`: движок
   `ctx.compaction` (заменяет `compaction-basic` в группе профиля),
   `compactIfNeeded`/`compactNow`/`compactRegion`; новая точка входа
   `@sravni-ai/dsh-plugin/compaction` (в `package.json` и `tsdown.config.ts`).
3. `src/keep-alive.ts`: взвод по `session/event` → `turn/end`, пинг тем же
   запросом через `ctx.llm.stream` с `maxTokens: 1`, WeakSet-пометка,
   `off` по умолчанию; включается только при `mode=on` и дорогом входе
   (`tok_cache < tok_in`, `tok_in >= 50`, контекст ≥ 30k).
4. Профиль `cordis.patch.yml`: `compaction-basic` → `disabled: true`,
   добавлена строка `sravni-cheap-compaction` (`@sravni-ai/dsh-plugin/compaction`).
5. `pnpm typecheck` и `pnpm build` — 0 ошибок; `pnpm check:context-pruner`,
   `pnpm check:guard`, `pnpm check:google` прошли.

### Шаги после согласования

1. `src/context-pruner.ts` + `scripts/check-context-pruner.mjs` — сделано.
2. `src/cheap-compaction.ts`: `compactIfNeeded/compactNow/compactRegion` —
   сделано (`src/compaction-entry.ts`).
3. `cordis.patch.yml` профиля: `compaction-basic` disabled + наш движок —
   сделано.
4. `src/keep-alive.ts` за флагом `keepAlive` (`off` по умолчанию) +
   настройка в `prefs` — сделано.
5. `pnpm typecheck`, `pnpm build`, `pnpm check:guard` — сделано.

## 5. Открытые вопросы

- TTL кэша у провайдеров/агрегаторов в каталоге не указан — нужна своя
  таблица (по образцу `providers.json` plexus) или отказ от keep-alive.
- Возвращают ли Polza/RouterAI `cacheReadTokens` в `usage` для чат-моделей;
  без него keep-alive слепой — отключать пинг.
- Нужен ли отдельный журнал пингов (как `usage.jsonl` в plexus) или не
  учитывать пинг вовсе.
- Формат подмены: минимальный `summarize()` или полная реализация трёх
  операций — реализована полная.
