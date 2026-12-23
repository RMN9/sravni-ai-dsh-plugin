// Офлайн-проверки правки секций сжатия/очистки в cordis.patch.yml
// (без сети и без DSH):
//
//   node scripts/check-compaction-config.mjs
//
// Собирает чистый модуль `src/cordis-patch.ts` отдельно через tsdown и
// проверяет: чтение состояния записей из YAML (включая вложенную группу
// `compaction`), главный чекбокс (включение/выключение обоих движков),
// переключение движка, тюнинг опций, валидность опций по схемам DSH
// (`retainRatio < thresholdRatio`; `headChars + маркер + tailChars <=
// thresholdChars`), сохранение `!!js`-выражений и посторонних записей и
// идемпотентность (повторная правка того же значения файл не меняет).
import { execFileSync } from 'node:child_process'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
// @ts-check
const here = new URL('.', import.meta.url).pathname
  .replace(/^\/([A-Za-z]:)/u, '$1').replace(/\//gu, '\\').replace(/\\$/u, '')
const root = join(here, '..')
const tmp = join(root, '.compaction-config-test')
const tsdown = join(root, 'node_modules', 'tsdown', 'dist', 'run.mjs')

rmSync(tmp, { recursive: true, force: true })
try {
  execFileSync(process.execPath, [tsdown, 'src/cordis-patch.ts', '--format', 'esm', '--out-dir', tmp, '--no-dts', '--no-config', '--no-clean'], {
    cwd: root,
    stdio: ['ignore', 'ignore', 'ignore'],
    timeout: 60_000,
  })
} catch { /* файлы проверяем ниже */ }

const load = async (file) => import(`file:///${join(tmp, file).replace(/\\/gu, '/')}`)
let patch
try {
  patch = await load('cordis-patch.mjs')
} catch (error) {
  console.error('не удалось собрать модуль cordis-patch для проверки:', error.message)
  process.exit(2)
}

let failed = 0
function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  if (!ok) failed += 1
  console.log(`${ok ? '✓' : '✗'} ${name.padEnd(46)} ожид: ${JSON.stringify(expected)} факт: ${JSON.stringify(actual)}`)
}
function truth(name, condition) {
  check(name, Boolean(condition), true)
}

// Профиль desktop: `!!js`-выражения, посторонние записи, группа `compaction`
// с выключенным `compaction-basic`, нашим движком и штатным прюнером.
const profile = `# шапка профиля
- id: mcp-manager
  disabled: true
- insert:
    - id: preset-minimal-custom
      name: '@deepseek-ai/dsh-agent-preset'
      config:
        plugins:
          - id: tool-bash
            name: '@deepseek-ai/dsh-tool-bash'
            disabled: !!js process.platform === 'win32'
          - id: compaction
            name: cordis:group
            group: true
            isolate:
              compaction: true
              toolResultPruner: true
            config:
              - id: compaction-basic
                name: '@deepseek-ai/dsh-compaction-basic'
                disabled: true
              - id: sravni-cheap-compaction
                name: '@sravni-ai/dsh-plugin/compaction'
              - id: command-compact
                name: '@deepseek-ai/dsh-command-compact'
              - id: tool-result-pruner
                name: '@deepseek-ai/dsh-compaction-tool-result-pruner'
                config:
                  thresholdChars: 8192
                  headChars: 1024
                  tailChars: 4096
`
const empty = '[]\n'

// ---- Чтение состояния ----
{
  const state = patch.readCompactState(profile)
  truth('компакт: наш движок включён', state.enabled && state.engine === 'cheap')
  check('компакт: запись штатного есть, но выключена', state.stockRow.enabled, false)
  truth('компакт: запись нашего есть', state.cheapRow.present && state.cheapRow.enabled)
  const pruner = patch.readPrunerState(profile)
  truth('прюнер: штатный включён', pruner.enabled && pruner.engine === 'stock')
  check('прюнер: параметры из YAML', pruner.stock, { thresholdChars: 8192, headChars: 1024, tailChars: 4096 })
  truth('прюнер: нашего прюнера ещё нет', pruner.oursRow.present === false)
  const none = patch.readCompactState(empty)
  check('пустой профиль: компакт выключен', none.enabled, false)
  const noneP = patch.readPrunerState(empty)
  check('пустой профиль: прюнер выключен', noneP.enabled, false)
}

// ---- Включение с дефолтами ----
{
  const on = patch.enablePruner(empty)
  truth('пустой профиль: прюнер включён', patch.readPrunerState(on.text).enabled)
  check('включение прюнера: выбран штатный', patch.readPrunerState(on.text).engine, 'stock')
  check('включение прюнера: дефолтные пороги', patch.readPrunerState(on.text).stock, patch.DEFAULT_PRUNER_STOCK)
  const again = patch.enablePruner(on.text)
  truth('повторное включение ничего не меняет', again.changed === false && again.text === on.text)
}

// ---- Выключение обоих движков ----
{
  const off = patch.disableCompact(profile)
  const state = patch.readCompactState(off.text)
  truth('выключение компакта: оба движка disabled', state.stockRow.present && !state.stockRow.enabled
    && state.cheapRow.present && !state.cheapRow.enabled)
  truth('выключение компакта: секция выключена', state.enabled === false)
  const offP = patch.disablePruner(profile)
  truth('выключение прюнера: штатный disabled', patch.readPrunerState(offP.text).enabled === false)
}

// ---- Переключение движка компакта ----
{
  const stock = patch.applyCompactPatch(profile, { engine: 'stock' })
  const state = patch.readCompactState(stock.text)
  truth('переключение на штатный: включён', state.enabled && state.engine === 'stock')
  truth('переключение на штатный: наш выключен', !state.cheapRow.enabled && state.cheapRow.present)
  // Порог давления общий для обоих движков: при переключении подтягивается
  // из нашего (в фикстуре он не задан → дефолт 0.15), а не сбрасывается в 0.8.
  check('переключение на штатный: единый порог', state.stock.thresholdRatio, state.thresholdRatio)
  truth('переключение на штатный: порог валиден по схеме', state.stock.thresholdRatio > 0 && state.stock.thresholdRatio <= 1)
  truth('переключение: посторонние записи и !!js на месте', stock.text.includes("disabled: !!js process.platform === 'win32'")
    && stock.text.includes('id: mcp-manager') && stock.text.includes('id: command-compact'))
  truth('переключение: комментарий-шапка на месте', stock.text.startsWith('# шапка профиля'))
}

// ---- Пропуск валидации схем ----
{
  // retainRatio >= thresholdRatio — движок не стартует: нормализация обязана
  // развести их.
  const bad = patch.normalizeCompactStock({ thresholdRatio: 0.2, retainRatio: 0.5 })
  truth('retainRatio < thresholdRatio', bad.retainRatio < bad.thresholdRatio)
  const tooBig = patch.normalizePrunerStock({ thresholdChars: 1000, headChars: 900, tailChars: 900 })
  const marker = Array.from('\n\n[... tool result middle pruned ...]\n\n').length
  truth('head + маркер + tail <= threshold', tooBig.headChars + marker + tooBig.tailChars <= tooBig.thresholdChars)
  const stock = patch.applyCompactPatch(profile, { engine: 'stock', stock: { thresholdRatio: 0.3, retainRatio: 0.5 } })
  const read = patch.readCompactState(stock.text)
  truth('правка компакта: retainRatio разведён', read.stock.retainRatio < read.stock.thresholdRatio)
}

// ---- Наш прюнер отдельной записью ----
{
  const ours = patch.applyPrunerPatch(profile, { engine: 'ours' })
  const state = patch.readPrunerState(ours.text)
  truth('пянер: наш включён', state.enabled && state.engine === 'ours')
  truth('пянер: штатный выключен, запись сохранена', state.stockRow.present && !state.stockRow.enabled)
check('пянер: дефолты нашего', { protectedTurns: state.protectedTurns, noOpGuard: state.noOpGuard }, { protectedTurns: 1, noOpGuard: false })
  truth('пянер: запись нашего добавлена в группу compaction', /- id: context-pruner\n\s+name: ['"]@sravni-ai\/dsh-plugin\/context-pruner['"]/.test(ours.text))
  // Запись должна попасть именно в config группы compaction (рядом с
  // compaction-basic), а не в корень профиля.
  const inGroup = ours.text.indexOf('context-pruner')
  truth('пянер: запись вложена в группу (не в корень)', ours.text.indexOf('- id: compaction-basic') < inGroup
    && ours.text.indexOf('- id: compaction-basic') !== -1)
  const tuned = patch.applyPrunerPatch(ours.text, { protectedTurns: 3, noOpGuard: false })
  const read = patch.readPrunerState(tuned.text)
  check('пянер: тюнинг применён', { protectedTurns: read.protectedTurns, noOpGuard: read.noOpGuard }, { protectedTurns: 3, noOpGuard: false })
}

// ---- Тюнинг штатного прюнера ----
{
  const tuned = patch.applyPrunerPatch(profile, { stock: { thresholdChars: 4096, headChars: 2048, tailChars: 1024 } })
  const state = patch.readPrunerState(tuned.text)
  check('штатный прюнер: пороги обновлены', state.stock, { thresholdChars: 4096, headChars: 2048, tailChars: 1024 })
  truth('правка config не трогает id/name', tuned.text.includes("- id: tool-result-pruner\n                name: '@deepseek-ai/dsh-compaction-tool-result-pruner'"))
}

// ---- Доля окна нашего движка: чтение и запись ----
{
  const text = `- id: sravni-cheap-compaction
  name: '@sravni-ai/dsh-plugin/compaction'
  config:
    thresholdTokens: 0
    thresholdRatio: 0.25
    trigger: auto
`
  const st = patch.readCompactState(text)
  check('наш движок: доля окна читается', st.thresholdRatio, 0.25)
  const updated = patch.applyCompactPatch(text, { engine: 'cheap', thresholdRatio: 0 })
  const st2 = patch.readCompactState(updated.text)
  check('наш движок: доля окна 0 (без сжатия) записывается', st2.thresholdRatio, 0)
  check('наш движок: токены не тронуты', st2.thresholdTokens, 0)
}

// ---- Порог давления и «авто» общие для обоих движков ----
{
  const both = `- id: compaction-basic
  name: '@deepseek-ai/dsh-compaction-basic'
  config:
    thresholdRatio: 0.5
    retainRatio: 0.1
- id: sravni-cheap-compaction
  name: '@sravni-ai/dsh-plugin/compaction'
  config:
    thresholdTokens: 0
    thresholdRatio: 0.5
    trigger: auto
`
  // Правка порога «на нашем» — обновляется и штатный.
  const t1 = patch.applyCompactPatch(both, { thresholdRatio: 0.3 })
  check('общий порог: наш обновлён', patch.readCompactState(t1.text).thresholdRatio, 0.3)
  check('общий порог: штатный синхронизирован', /thresholdRatio: 0\.3\n\s+retainRatio: 0\.1/.test(t1.text.replace(/\r\n/gu, '\n')), true)
  // Правка порога «на штатном» — обновляется и наш.
  const t2 = patch.applyCompactPatch(both, { stock: { thresholdRatio: 0.4 } })
  check('общий порог: наш синхронизирован', /thresholdRatio: 0\.4\n\s+trigger: auto/.test(t2.text.replace(/\r\n/gu, '\n')), true)
  // «Авто» тоже общее: снимаем у нашего → выключается у штатного.
  const t3 = patch.applyCompactPatch(both, { trigger: 'manual' })
  truth('общее авто: штатный auto=false', /- id: compaction-basic[\s\S]*?auto: false/.test(t3.text.replace(/\r\n/gu, '\n')))
  truth('общее авто: наш trigger=manual', /- id: sravni-cheap-compaction[\s\S]*?trigger: manual/.test(t3.text.replace(/\r\n/gu, '\n')))
}

// ---- Повторное включение помнит выбранный движок ----
{
  const cheapText = `- id: sravni-cheap-compaction
  name: '@sravni-ai/dsh-plugin/compaction'
  config:
    thresholdTokens: 50000
    trigger: manual
`
  const off = patch.disableCompact(cheapText)
  const on = patch.enableCompact(off.text)
  const st = patch.readCompactState(on.text)
  truth('повторное включение: наш движок и его настройки', st.enabled && st.engine === 'cheap'
    && st.thresholdTokens === 50000 && st.trigger === 'manual')
  const offP = patch.disablePruner(profile)
  const oursText = patch.applyPrunerPatch(offP.text, { engine: 'ours', protectedTurns: 4, noOpGuard: false })
  const offP2 = patch.disablePruner(oursText.text)
  const onP = patch.enablePruner(offP2.text)
  const sp = patch.readPrunerState(onP.text)
  truth('повторное включение прюнера: наш движок и настройки', sp.enabled && sp.engine === 'ours'
    && sp.protectedTurns === 4 && sp.noOpGuard === false)
}

// ---- Deep merge: кастомные пороги сохраняются ----
{
  const custom = `- id: compaction-basic
  name: '@deepseek-ai/dsh-compaction-basic'
  config:
    thresholdRatio: 0.65
    retainRatio: 0.25
    compactionRetries: 4
    myCustomKey: keep-me
- id: tool-result-pruner
  name: '@deepseek-ai/dsh-compaction-tool-result-pruner'
  config:
    thresholdChars: 5000
    headChars: 3000
    myNote: custom
`
  // Выключенная секция → главный чекбокс включается: дефолты не должны
  // перетереть кастомные значения, только дописать отсутствующие ключи.
  const off = patch.disableCompact(custom)
  const on = patch.enableCompact(off.text)
  const st = patch.readCompactState(on.text)
  truth('deep merge компакт: кастомный thresholdRatio', st.stock.thresholdRatio === 0.65)
  truth('deep merge компакт: кастомный retainRatio', st.stock.retainRatio === 0.25)
  truth('deep merge компакт: кастомные retries', st.stock.compactionRetries === 4)
  truth('deep merge компакт: простое поле сохранено', on.text.includes('myCustomKey: keep-me'))
  truth('deep merge компакт: отсутствующий headroomTokens добавлен', on.text.includes('headroomTokens: 65536'))
  // Переключение на наш и обратно не затирает кастомные пороги штатного.
  const cheap = patch.applyCompactPatch(on.text, { engine: 'cheap', thresholdTokens: 90000 })
  const back = patch.applyCompactPatch(cheap.text, { engine: 'stock' })
  const stBack = patch.readCompactState(back.text)
  truth('deep merge: после переключения туда-обратно сохранены', stBack.stock.thresholdRatio === 0.65 && stBack.stock.retainRatio === 0.25)
  const offP = patch.disablePruner(custom)
  const onP = patch.enablePruner(offP.text)
  const sp = patch.readPrunerState(onP.text)
  truth('deep merge прюнер: кастомные пороги сохранены', sp.stock.thresholdChars === 5000 && sp.stock.headChars === 3000)
  truth('deep merge прюнер: отсутствующий tail добавлен', sp.stock.tailChars === 1024)
  truth('deep merge прюнер: пользовательское поле сохранено', onP.text.includes('myNote: custom'))
}

// ---- Идемпотентность ----
{
  const once = patch.applyCompactPatch(profile, { engine: 'stock' })
  const twice = patch.applyCompactPatch(once.text, { engine: 'stock' })
  truth('тот же движок повторно — без изменений', twice.changed === false && twice.text === once.text)
}

console.log(`\n${failed === 0 ? 'все проверки прошли' : `провалено проверок: ${failed}`}`)
process.exitCode = failed === 0 ? 0 : 1
rmSync(tmp, { recursive: true, force: true })
