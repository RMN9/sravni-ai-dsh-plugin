// Проверка диагностики/ремонта на КОПИИ реальной сессии (оригинал не трогаем).
//
// Запуск:
//   node --experimental-transform-types scripts/check-session-repair.mjs <файл-сессии>
//
// Сценарии (все на копии во временном каталоге):
//  1. «здоровая» — диагностика ok, cwd/title из первого фрейма, пересборка
//     идемпотентна, штатный checkSessionLog принимает;
//  2. «оборванный файл» — файл физически обрезан посередине фрейма:
//     диагностика находит хвост, ремонт отрезает, checkSessionLog принимает;
//  3. «ломаный хвост» — хвост заменён событиями без tool/result (как при
//     полузаписанном tool-call): suggestedDropFromSeq = seq tool-call,
//     ремонт отрезает с него, checkSessionLog принимает;
//  4. «разрыв seq» — выкинут один seq посреди файла: suggestedDropFromSeq =
//     ожидаемый seq, ремонт откатывает до него;
//  5. оригинал не изменён.
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { diagnoseSessionFile, repairSessionFile, decodeSession, encodeFrame, scanFrames } from '../src/session-repair.ts'
import { checkSessionLog, SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session'

let failures = 0
const fail = (message) => { failures += 1; console.error('FAIL:', message) }
const ok = (message) => { console.log('ok:', message) }
const expect = (cond, message) => { if (cond) ok(message); else fail(message) }

const source = process.argv[2]
if (source === undefined) { console.error('укажите файл сессии'); process.exit(2) }
const originalBytes = await readFile(source)

const dir = await mkdtemp(join(tmpdir(), 'dsh-repair-check-'))
const makeCopy = async (name, mutate) => {
  const copyDir = join(dir, name, 'session-copy')
  await mkdir(copyDir, { recursive: true })
  const copyPath = join(copyDir, 'session.v4.jsonl.zstd')
  await copyFile(source, copyPath)
  if (mutate !== undefined) await writeFile(copyPath, await mutate(await readFile(copyPath)))
  return copyPath
}

const validate = (buffer) => {
  const d = decodeSession(buffer)
  try {
    const result = checkSessionLog(SessionId(String(d.header.id)), d.header, d.events, SessionLogOffset(0), 'adopt')
    return { valid: true, accepted: result.events.length, error: null }
  } catch (error) {
    return { valid: false, accepted: null, error: error.message }
  }
}

// --- 1. здоровая ---
{
  const path = await makeCopy('healthy')
  const before = await diagnoseSessionFile(path)
  expect(before.status === 'ok', `здоровая: status=ok (${before.status}${before.reason ? ': ' + before.reason : ''})`)
  expect(before.cwd !== null && !before.cwd.includes('~04'), `cwd человекочитаемый: ${before.cwd}`)
  expect(before.title !== null, `title из session/title: ${before.title}`)
  const v0 = validate(originalBytes)
  expect(v0.valid, `checkSessionLog до: valid=${v0.valid}${v0.error ? ' (' + v0.error + ')' : ''}`)
  const rep = await repairSessionFile(path)
  const v1 = validate(await readFile(path))
  expect(v1.valid, `пересборка здоровой: checkSessionLog valid (принято ${v1.accepted}), events ${rep.eventsBefore} → ${rep.eventsAfter}`)
}

// --- 2. оборванный файл ---
{
  const path = await makeCopy('torn-tail', async (bytes) => {
    // Обрезаем: оставляем только заголовок и первые 3 фрейма + половину 4-го.
    const { frames } = scanFrames(bytes)
    const cutAt = frames.length > 4 ? (frames[3].start + Math.floor((frames[3].end - frames[3].start) / 2)) : Math.floor(bytes.length / 2)
    return bytes.subarray(0, cutAt)
  })
  const before = await diagnoseSessionFile(path)
  expect(before.status === 'damaged', `оборванный: status=damaged (${before.status}), причина: ${before.reason}`)
  expect(before.suggestedDropFromSeq !== null, `оборванный: suggestedDropFromSeq=${before.suggestedDropFromSeq}`)
  const rep = await repairSessionFile(path)
  const v1 = validate(await readFile(path))
  expect(v1.valid, `оборванный: после ремонта checkSessionLog valid (${v1.error ?? 'ok'}), events ${rep.eventsBefore} → ${rep.eventsAfter}`)
  expect(rep.healthy === true, 'оборванный: repair.healthy=true')
  const after = await diagnoseSessionFile(path)
  expect(after.status === 'ok', `оборванный: после ремонта статус ok (${after.status})`)
}

// --- 3. сломанный хвост: assistant/message с tool-call без tool/result ---
{
  const path = await makeCopy('broken-tail', async (bytes) => {
    const { frames } = scanFrames(bytes)
    const decoded = decodeSession(bytes)
    const headerText = `${JSON.stringify(decoded.header)}\n`
    const keptFrames = frames.slice(0, Math.max(2, frames.length - 2))
    const keptEvents = []
    for (const frame of keptFrames.slice(1)) {
      for (const line of (frame.text ?? '').split('\n').filter(Boolean)) keptEvents.push(JSON.parse(line))
    }
    let nextSeq = keptEvents.length === 0 ? 0 : (Number(keptEvents[keptEvents.length - 1].seq) + 1)
    // Искусственный хвост: step/start → assistant/message(tool-call) → tool/call → конец.
    const stepStart = { type: 'step/start', seq: nextSeq, time: 1, data: { turn: 99, step: 1 } }
    nextSeq += 1
    const assistant = {
      type: 'assistant/message', seq: nextSeq, time: 2,
      data: { turn: 99, step: 1, message: { role: 'assistant', content: [{ type: 'tool-call', id: 'call-broken', name: 'pwsh', arguments: '{}' }] } },
      surfaceOp: 'append',
    }
    nextSeq += 1
    const toolCall = { type: 'tool/call', seq: nextSeq, time: 3, data: { turn: 99, step: 1, callId: 'call-broken', name: 'pwsh', arguments: '{}' } }
    const parts = [encodeFrame(headerText), ...keptFrames.slice(1).map(f => bytes.subarray(f.start, f.end))]
    parts.push(encodeFrame(`${JSON.stringify(stepStart)}\n`), encodeFrame(`${JSON.stringify(assistant)}\n`), encodeFrame(`${JSON.stringify(toolCall)}\n`))
    return Buffer.concat(parts)
  })
  const before = await diagnoseSessionFile(path)
  expect(before.status === 'damaged', `сломанный хвост: status=damaged (${before.status})`)
  expect(before.suggestedDropFromSeq !== null, `сломанный хвост: suggestedDropFromSeq=${before.suggestedDropFromSeq} (без висящего хода: откат с assistant/message или раньше)`)
  const rep = await repairSessionFile(path)
  const v1 = validate(await readFile(path))
  expect(v1.valid, `сломанный хвост: после ремонта checkSessionLog valid (${v1.error ?? 'ok'})`)
  expect(rep.eventsAfter >= before.suggestedDropFromSeq, `сломанный хвост: осталось ${rep.eventsAfter} событий (отрезано с ${before.suggestedDropFromSeq})`)
}

// --- 4. разрыв seq ---
{
  const path = await makeCopy('seq-gap', async (bytes) => {
    const { frames } = scanFrames(bytes)
    const decoded = decodeSession(bytes)
    const headerText = `${JSON.stringify(decoded.header)}\n`
    // Выкидываем 2-ю строку событий (seq, соответствующий frames[2]).
    const kept = []
    for (let i = 1; i < frames.length; i++) {
      if (i === 2) continue
      kept.push(bytes.subarray(frames[i].start, frames[i].end))
    }
    return Buffer.concat([encodeFrame(headerText), ...kept])
  })
  const before = await diagnoseSessionFile(path)
  expect(before.status === 'damaged', `разрыв seq: status=damaged (${before.status})`)
  expect(before.reason !== null && before.reason.includes('seq'), `разрыв seq: причина «${before.reason}»`)
  expect(before.suggestedDropFromSeq !== null, `разрыв seq: suggestedDropFromSeq=${before.suggestedDropFromSeq}`)
  const rep = await repairSessionFile(path)
  const v1 = validate(await readFile(path))
  expect(v1.valid, `разрыв seq: после ремонта checkSessionLog valid (${v1.error ?? 'ok'})`)
  expect(rep.eventsAfter === before.suggestedDropFromSeq, `разрыв seq: осталось ${rep.eventsAfter} событий`)
}

// --- 5. оригинал не тронут ---
{
  const after = await readFile(source)
  expect(after.equals(originalBytes), 'оригинальный файл не изменён')
}

await rm(dir, { recursive: true, force: true })
if (failures > 0) { console.error(`ЕСТЬ ОШИБКИ: ${failures}`); process.exitCode = 1 } else console.log('все проверки прошли')
