// Диагностика и ремонт файлов сессий Harness (session.v4.jsonl.zstd).
//
// Плагин не может заставить Harness открыть сессию, которую валидатор ядра
// считает повреждённой. Но файл сессии — обычный конкатенированный набор
// независимых zstd-фреймов, поэтому его можно прочитать, отрезать хвост по
// границе события и пересобрать снаружи, пока сессия закрыта.
//
// Здесь только файловая часть (без сети и без состояния плагина): разбор
// контейнера, диагностика, откат по seq и удаление артефакта.
import { constants as zlibConstants, zstdCompressSync, zstdDecompressSync } from 'node:zlib'
import { promises as fs } from 'node:fs'
import path from 'node:path'

/** Магия zstd-фрейма (`ZSTD_MAGIC` в Harness). */
const ZSTD_MAGIC = 0xFD2FB528
/** Имя файла журнала сессии в формате v4 (см. dsh-session-persistence-jsonl). */
export const SESSION_LOG_FILENAME = 'session.v4.jsonl.zstd'

export type SessionScanStatus = 'ok' | 'damaged' | 'unreadable'

export interface SessionDiagnosis {
  /** Путь к файлу журнала. */
  path: string
  /** Имя файла сессии из id (совпадает с именем каталога). */
  sessionId: string
  status: SessionScanStatus
  /** Заголовок сессии (первый фрейм, одна строка JSON). */
  header: SessionHeaderLike | null
  /** Человекочитаемые поля для списка. */
  cwd: string | null
  /** Название сессии из события `session/title` (если есть). */
  title: string | null
  /** Число фреймов (событий) в контейнере. */
  frames: number
  /** Число событий (строк) после заголовка. */
  events: number
  /** Последний seq в файле; -1 — событий нет. */
  lastSeq: number
  /**
   * Первый seq, с которого начинается повреждение: ломается последовательность
   * seq, либо событие не проходит проверку формы (`assertCurrentLlmShape`-аналог),
   * либо открытый ход/шаг остаётся незакрытым, либо файл обрезан. `null` — сессия
   * здорова. Откат до этого seq лечит хвост.
   */
  suggestedDropFromSeq: number | null
  /** Первое место, где сломался разбор, для показа пользователю. */
  reason: string | null
  /** Размер файла в байтах. */
  bytes: number
  /** Время последней модификации (epoch ms). */
  modifiedAt: number | null
}

export interface SessionHeaderLike {
  type?: string
  version?: number
  id?: string
  createdAt?: number
  cwd?: string
  isSeeded?: boolean
  parentSession?: string
  origin?: string
  delegationDepth?: number
  agentPreset?: string
  [key: string]: unknown
}

export interface FrameRange {
  /** Offset начала фрейма в файле. */
  start: number
  /** Offset конца (exclusive). */
  end: number
  /** Декодированный текст фрейма. */
  text?: string
}

/**
 * Найти границы самостоятельных zstd-фреймов: файл — конкатенация независимых
 * фреймов, поэтому всё содержимое декодируется одним вызовом
 * `zstdDecompressSync`, а границы считаем по размеру заголовка и блоков.
 * Файл активной сессии (>1 МБ) так читается за секунды: перебор кандидатов
 * с пробным декодированием квадратичен и на большом файле непригоден.
 *
 * Если единый вызов не прошёл (оборванный/битый фрейм), фреймы декодируются по
 * одному до первого сбоя; `tornStart` — его offset (или null).
 */
export function scanFrames(buffer: Buffer): { frames: FrameRange[]; tornStart: number | null } {
  const frames: FrameRange[] = []
  let tornStart: number | null = null
  let offset = 0
  if (buffer.length > 0 && buffer.readUInt32LE(0) === ZSTD_MAGIC) {
    let all: Buffer | null = null
    try {
      all = zstdDecompressSync(buffer)
    } catch {
      all = null
    }
    if (all !== null) {
      let cursor = 0
      while (offset < buffer.length) {
        const parsed = parseFrame(buffer, offset)
        if (parsed === null) { tornStart = offset; break }
        if (parsed.plainBytes < 0) {
          // FCS не задан — размер распакованного фрейма берём декодированием.
          try {
            const plain = zstdDecompressSync(buffer.subarray(offset, parsed.end))
            frames.push({ start: offset, end: parsed.end, text: plain.toString('utf8') })
            cursor += plain.length
          } catch { tornStart = offset; break }
        } else {
          frames.push({ start: offset, end: parsed.end, text: all.subarray(cursor, cursor + parsed.plainBytes).toString('utf8') })
          cursor += parsed.plainBytes
        }
        offset = parsed.end
      }
      return { frames, tornStart }
    }
  }
  // Медленный путь (один из фреймов повреждён или хвост оборван): по одному.
  while (offset < buffer.length) {
    const parsed = parseFrame(buffer, offset)
    if (parsed === null) { tornStart = offset; break }
    let plain: Buffer
    try {
      plain = zstdDecompressSync(buffer.subarray(offset, parsed.end))
    } catch {
      tornStart = offset
      break
    }
    frames.push({ start: offset, end: parsed.end, text: plain.toString('utf8') })
    offset = parsed.end
  }
  return { frames, tornStart }
}

/** Конец фрейма и размер его распакованных данных; `null` — структура бита. */
export function parseFrame(buffer: Buffer, offset: number): { end: number; plainBytes: number } | null {
  if (offset + 5 > buffer.length) return null
  if (buffer.readUInt32LE(offset) !== ZSTD_MAGIC) return null
  const fhd = buffer[offset + 4] as number
  const fcsFlag = fhd >> 6
  const singleSegment = ((fhd >> 5) & 1) === 1
  const checksumFlag = ((fhd >> 2) & 1) === 1
  const dictIdFlag = fhd & 3
  let position = offset + 5
  if (!singleSegment) position += 1 // Window_Descriptor
  position += (dictIdFlag === 1 ? 1 : dictIdFlag === 2 ? 2 : dictIdFlag === 3 ? 4 : 0)
  const fcsBytes = fcsFlag === 0 ? (singleSegment ? 1 : 0) : [0, 2, 4, 8][fcsFlag] ?? 0
  position += fcsBytes
  if (position > buffer.length) return null
  const fcs = fcsBytes === 1 ? buffer[position - 1] as number
    : fcsBytes === 2 ? (buffer.readUInt16LE(position - 2) as number) + 256
    : fcsBytes === 4 ? buffer.readUInt32LE(position - 4)
    : fcsBytes === 8 ? Number(buffer.readBigUInt64LE(position - 8))
    : -1
  let pos = position
  let plain = 0
  for (;;) {
    if (pos + 3 > buffer.length) return null
    const header = buffer.readUInt32LE(pos) & 0xFFFFFF
    pos += 3
    const last = header & 1
    const type = (header >> 1) & 3
    const size = header >> 3
    if (type === 3) return null // reserved
    if (type === 0) { pos += size; plain += size }
    else if (type === 1) plain += size
    else { pos += size; plain += size } // сжатый блок: точный размер даёт FCS
    if (last === 1) break
    if (pos > buffer.length) return null
  }
  const end = pos + (checksumFlag ? 4 : 0)
  if (end > buffer.length) return null
  return { end, plainBytes: fcs >= 0 ? fcs : -1 }
}

/** Обрезать последнюю строку фрагмента: она оборвана, если не оканчивается `\n`. */
function completeLines(text: string): { lines: string[]; torn: boolean } {
  const torn = !text.endsWith('\n')
  const lines = text.split('\n')
  if (torn) lines.pop()
  return { lines: lines.filter(line => line.length > 0), torn }
}

export interface DecodedSession {
  /** Заголовок сессии. */
  header: SessionHeaderLike
  /** События (без заголовка). */
  events: Record<string, unknown>[]
  /** Границы фреймов, декодированные до конца. */
  frames: FrameRange[]
  /** Есть ли непрочитанный/оборванный хвост. */
  torn: boolean
  /** Ошибка декодирования первого фрейма/заголовка, если она есть. */
  error: string | null
}

/**
 * Прочитать контейнер сессии: декодировать все самостоятельные фреймы,
 * отделить первую строку (заголовок), вернуть события.
 */
export function decodeSession(buffer: Buffer): DecodedSession {
  const { frames, tornStart } = scanFrames(buffer)
  const decoded: FrameRange[] = []
  let header: SessionHeaderLike | null = null
  const events: Record<string, unknown>[] = []
  let torn = tornStart !== null
  let error: string | null = null

  if (frames.length === 0) {
    return { header: {} as SessionHeaderLike, events, frames: decoded, torn: true, error: 'пустой или нечитаемый файл сессии' }
  }

  const first = frames[0] as FrameRange
  // Первый фрейм — строго одна строка заголовка (assertIndependentHeaderFrame).
  if ((first.text ?? '').indexOf('\n') !== (first.text ?? '').length - 1) {
    error = 'первый фрейм не является одной строкой заголовка'
  }
  try {
    header = JSON.parse((first.text ?? '').split('\n')[0] ?? '') as SessionHeaderLike
    decoded.push(first)
  } catch (parseError) {
    error = `заголовок не разбирается как JSON: ${parseError instanceof Error ? parseError.message : String(parseError)}`
  }

  for (let i = 1; i < frames.length; i++) {
    const frame = frames[i] as FrameRange
    const { lines, torn: frameTorn } = completeLines(frame.text ?? '')
    if (frameTorn) {
      error ??= `фрейм ${i} не заканчивается переводом строки (оборван)`
      torn = true
    }
    for (const line of lines) {
      try {
        events.push(JSON.parse(line) as Record<string, unknown>)
      } catch (lineError) {
        error ??= `строка ${i} не разбирается как JSON: ${lineError instanceof Error ? lineError.message : String(lineError)}`
        torn = true
        break
      }
    }
    decoded.push(frame)
  }

  if (tornStart !== null) error ??= `хвост файла на байте ${tornStart} не является самостоятельным zstd-фреймом (обрезан)`
  return { header: header ?? ({} as SessionHeaderLike), events, frames: decoded, torn, error }
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** Форма сообщения в событиях LLM (аналог assertCurrentLlmShape / assertMessageEventShape). */
function checkMessageEvent(event: Record<string, unknown>): string | null {
  const type = event['type']
  const data = event['data']
  if (!isRecord(data)) return `событие ${String(type)}: data не объект`
  if (type === 'request/header') {
    const headerRecord = data['header']
    const config = isRecord(headerRecord) ? headerRecord['config'] : undefined
    if (!isRecord(config)) return 'request/header: нет header.config'
    if (typeof config['provider'] !== 'string' || typeof config['model'] !== 'string') return 'request/header: нет provider/model'
    return null
  }
  if (type === 'system/message' || type === 'developer/message') {
    const message = data['message']
    if (!isRecord(message)) return `${String(type)}: нет data.message`
    const content = message['content']
    if (Array.isArray(content) && !content.every(isRecord)) return `${String(type)}: message.content содержит не-объект`
    return null
  }
  if (type === 'user/message') {
    // У user/message сообщение — это сам data (deriveEventMessage: case
    // "user/message": return event.data), а не data.message.
    if (data['role'] !== 'user') return 'user/message: data.role не user'
    const content = data['content']
    if (Array.isArray(content) && !content.every(isRecord)) return 'user/message: content содержит не-объект'
    return null
  }
  if (type === 'assistant/message') {
    const message = data['message']
    if (!isRecord(message)) return 'assistant/message: нет data.message'
    const content = message['content']
    if (!Array.isArray(content)) return 'assistant/message: message.content не массив'
    for (const block of content) {
      if (!isRecord(block)) return 'assistant/message: блок content не объект'
      if (block['type'] === 'tool-call' && (typeof block['id'] !== 'string' || typeof block['name'] !== 'string')) {
        return 'assistant/message: у tool-call нет id/name'
      }
    }
    return null
  }
  if (type === 'tool/result') {
    const message = data['message']
    if (!isRecord(message)) return 'tool/result: нет data.message'
    const source = message['source']
    if (!isRecord(source) || source['kind'] !== 'tool' || typeof source['callId'] !== 'string') {
      return 'tool/result: message.source не ссылается на callId'
    }
    return null
  }
  return null
}

export interface HealthCheck {
  /** Первый seq, с которого начинается повреждение (null — здорово). */
  dropFromSeq: number | null
  reason: string | null
}

/**
 * Выровнять `data.turn` у транзакций `compaction/start` и `compaction/end` по
 * текущему открытому ходу (openTurn).
 *
 * Валидатор журнала Harness v4 требует `compaction/start.turn === openTurn`
 * и `compaction/end.turn === compaction/start.turn`. Старый авто-компакт писал
 * `turn: null` прямо посреди открытого хода → `SessionFormatError:
 * compaction/start does not match the open turn`. Здесь такие транзакции
 * чинятся на месте: при openTurn !== null и `turn` === null или другому
 * номеру выставляется openTurn в обоих событиях; при openTurn === null
 * `turn: null` уже верно. Возвращает число исправленных событий.
 */
export function repairCompactionTurns(events: readonly Record<string, unknown>[]): number {
  let openTurn: number | null = null
  let fixed = 0
  for (const event of events) {
    const type = event['type']
    const data = event['data']
    if (!isRecord(data)) continue
    if (type === 'turn/start') {
      openTurn = typeof data['turn'] === 'number' ? data['turn'] : openTurn
      continue
    }
    if (type === 'turn/end') {
      openTurn = null
      continue
    }
    if (type !== 'compaction/start' && type !== 'compaction/end') continue
    if (openTurn !== null && data['turn'] !== openTurn) {
      data['turn'] = openTurn
      fixed += 1
    } else if (openTurn === null && typeof data['turn'] !== 'undefined' && data['turn'] !== null) {
      data['turn'] = null
      fixed += 1
    }
  }
  return fixed
}

/**
 * Проверить семантику событий: непрерывность seq, форму LLM-событий и
 * закрытость ходов/шагов. Возвращает первый seq, откуда безопасно отрезать
 * хвост.
 */
export function checkEvents(events: readonly Record<string, unknown>[]): HealthCheck {
  let expected = 0
  let openTurn: number | null = null
  let openStep: number | null = null
  /** Незакрытые tool-call'ы открытого шага: callId → seq, где он запрошен. */
  const pending = new Map<string, number>()

  for (const event of events) {
    const seq = typeof event['seq'] === 'number' && Number.isSafeInteger(event['seq']) ? event['seq'] : null
    if (seq === null) return { dropFromSeq: expected, reason: `событие без корректного seq (ожидался ${expected})` }
    if (seq !== expected) {
      return { dropFromSeq: Math.min(expected, seq), reason: `разрыв последовательности seq: ожидался ${expected}, встретился ${seq}` }
    }
    const shapeError = checkMessageEvent(event)
    if (shapeError !== null) return { dropFromSeq: seq, reason: shapeError }

    const type = event['type']
    const data = isRecord(event['data']) ? event['data'] : {}
    switch (type) {
      case 'turn/start':
        openTurn = typeof data['turn'] === 'number' ? data['turn'] : openTurn
        openStep = null
        pending.clear()
        break
      case 'step/start':
        openStep = typeof data['step'] === 'number' ? data['step'] : 0
        pending.clear()
        break
      case 'step/end':
        // Закрытие шага: Harness допускает результаты до step/end. Незакрытый
        // tool-call — повреждение до самого step/end (не только хвост хода).
        {
          const callSeq = [...pending.values()].sort((a, b) => a - b)[0]
          if (callSeq !== undefined) {
            return { dropFromSeq: callSeq, reason: `tool-call (seq ${callSeq}) без tool/result до step/end (seq ${seq})` }
          }
        }
        openStep = null
        pending.clear()
        break
      case 'turn/end':
        {
          const callSeq = [...pending.values()].sort((a, b) => a - b)[0]
          if (callSeq !== undefined) {
            return { dropFromSeq: callSeq, reason: `tool-call (seq ${callSeq}) без tool/result до turn/end (seq ${seq})` }
          }
        }
        openTurn = null
        openStep = null
        pending.clear()
        break
      case 'assistant/message': {
        const message = isRecord(data['message']) ? data['message'] : {}
        const content = Array.isArray(message['content']) ? message['content'] : []
        for (const block of content) {
          if (isRecord(block) && block['type'] === 'tool-call' && typeof block['id'] === 'string') pending.set(block['id'], seq)
        }
        break
      }
      case 'tool/result': {
        const message = isRecord(data['message']) ? data['message'] : {}
        const source = isRecord(message['source']) ? message['source'] : {}
        if (typeof source['callId'] === 'string' && pending.has(source['callId'])) pending.delete(source['callId'])
        break
      }
      // Компакт — парная транзакция: `compaction/start.turn` = `compaction/end.turn`
      // = текущий открытый ход (null — строго между ходами). Валидатор Harness
      // v4 отвергает расхождение (`compaction/start does not match the open turn`,
      // `compaction/end changes its owner turn`), поэтому такой журнал считается
      // повреждённым начиная с `compaction/start` — его лечит `repairCompactionTurns`.
      case 'compaction/start': {
        const turn = data['turn']
        if (openTurn === null && turn !== null) {
          return { dropFromSeq: seq, reason: `compaction/start (seq ${seq}) has turn ${JSON.stringify(turn)} outside an open turn` }
        }
        if (openTurn !== null && turn !== openTurn) {
          return { dropFromSeq: seq, reason: `compaction/start (seq ${seq}) does not match the open turn ${openTurn}` }
        }
        break
      }
      case 'compaction/end': {
        // Тому же валидатору важен и сам владелец: конец обязан совпасть с
        // открытым ходом и с началом транзакции (выровнено — выравнивателем).
        const turn = data['turn']
        if (openTurn === null && turn !== null) {
          return { dropFromSeq: seq, reason: `compaction/end (seq ${seq}) has turn ${JSON.stringify(turn)} outside an open turn` }
        }
        if (openTurn !== null && turn !== openTurn) {
          return { dropFromSeq: seq, reason: `compaction/end (seq ${seq}) does not match the open turn ${openTurn}` }
        }
        break
      }
      default:
        break
    }
    expected++
  }

  // Хвост файла: незакрытый tool-call — откат ровно с его seq (assistant/message
  // останется, а закрытие дорисует `closeOpenTail`). Открытый ход/шаг без
  // незакрытых вызовов — откат с ожидаемого seq.
  //
  // ВАЖНО: `safeDropFromSeq` здесь НЕ применяется. У живой/оборванной
  // последовательности префикс зачастую НЕ «здоров» в смысле `checkEvents`:
  // tail идёт «после step/start» (openStep ≠ null), и строгий бег назад
  // отрезал бы всё до прошлого закрытого хода (1244 вместо 2495). Откат до
  // самого повреждённого seq — точнее; открытый хвост закрывается
  // синтетическими событиями.
  const openCall = [...pending.values()].sort((a, b) => a - b)[0]
  if (openCall !== undefined) return { dropFromSeq: openCall, reason: `tool-call (seq ${openCall}) без tool/result` }
  if (openTurn !== null || openStep !== null) {
    return { dropFromSeq: expected, reason: 'файл обрывается внутри открытого хода/шага' }
  }
  return { dropFromSeq: null, reason: null }
}

/**
 * Ближайший «безопасный» seq, с которого можно откатиться: префикс
 * `seq < dropFromSeq` должен быть здоров (`checkEvents` = null), то есть не
 * оставлять висящего tool-call, `assistant/message` с неотвеченным вызовом или
 * незакрытого хода. Нужен, когда первый повреждённый seq — незакрытый
 * tool-call: отрезать нужно с `assistant/message`, который этот вызов породил
 * (он может быть ровно перед `tool/call` или раньше — если между ними успели
 * записаться другие события). Иначе после отката ход всё ещё открыт.
 */
export function safeDropFromSeq(events: readonly Record<string, unknown>[], dropFromSeq: number): number {
  let seq = dropFromSeq
  while (seq > 0) {
    const prefix = events.filter((e) => typeof e['seq'] === 'number' && (e['seq'] as number) < seq)
    if (checkEvents(prefix).dropFromSeq === null) return seq
    seq -= 1
  }
  return 0
}

/** Заголовок сессии из первого фрейма: cwd/title для человекочитаемого списка. */
function headerInfo(decoded: DecodedSession): { cwd: string | null; title: string | null } {
  const cwd = typeof decoded.header.cwd === 'string' ? decoded.header.cwd : null
  let title: string | null = null
  for (const event of decoded.events) {
    if (event['type'] !== 'session/title') continue
    const data = event['data']
    if (isRecord(data) && typeof data['title'] === 'string') title = data['title']
  }
  return { cwd, title }
}

/** Каталог, где лежит JSONL-хранилище сессий (по умолчанию `~/.dsh/sessions`). */
export function sessionsRoot(dshHome: string): string {
  return path.join(dshHome, 'sessions')
}

/** Разобрать один файл журнала сессии. */
export async function diagnoseSessionFile(filePath: string, options: { active?: boolean } = {}): Promise<SessionDiagnosis> {
  const sessionId = path.basename(path.dirname(filePath))
  let buffer: Buffer
  let stat: { size: number; mtimeMs: number } | null = null
  try {
    const fileStat = await fs.stat(filePath)
    stat = { size: fileStat.size, mtimeMs: fileStat.mtimeMs }
    buffer = await fs.readFile(filePath)
  } catch (error) {
    return {
      path: filePath,
      sessionId,
      status: 'unreadable',
      header: null,
      cwd: null,
      title: null,
      frames: 0,
      events: 0,
      lastSeq: -1,
      suggestedDropFromSeq: null,
      reason: error instanceof Error ? error.message : String(error),
      bytes: 0,
      modifiedAt: null,
    }
  }

  const decoded = decodeSession(buffer)
  const events = decoded.events
  const lastSeq = events.length === 0 ? -1 : (typeof events[events.length - 1]?.['seq'] === 'number' ? events[events.length - 1]?.['seq'] as number : -1)
  let status: SessionScanStatus = 'ok'
  let dropFromSeq: number | null = null
  let reason: string | null = null

  // Сначала «физика»: непрочитанные/оборванные данные. Откат — с последнего
  // целого события (все непрочитанные строки отрезаются).
  if (decoded.error !== null || decoded.torn) {
    status = 'damaged'
    reason = decoded.error ?? 'файл обрывается'
    const check = checkEvents(events)
    dropFromSeq = check.dropFromSeq ?? (events.length === 0 ? 0 : lastSeq + 1)
    reason = check.reason ?? reason
  } else {
    const check = checkEvents(events)
    // У активной сессии ход/шаг могут быть открыты прямо сейчас (последнее
    // событие — step/start без step/end): это не повреждение, а живая запись.
    // Такое «повреждение» появляется только у открытого хвоста, и откат
    // нельзя предлагать — его заблокирует сервер.
    const openTail = check.reason === 'файл обрывается внутри открытого хода/шага'
    if (check.dropFromSeq !== null && !(options.active === true && openTail)) {
      status = 'damaged'
      dropFromSeq = check.dropFromSeq
      reason = check.reason
    }
  }
  // Точка отката: первый повреждённый seq (из `checkEvents`). Если после
  // отката остаётся открытый ход, его закрывает `closeOpenTail` в ремонте —
  // поэтому агрессивный поиск по всем префиксам здесь не нужен: он отрезал бы
  // живой ход целиком (см. историю: 2495 → 1244).

  const cwd = typeof decoded.header.cwd === 'string' ? decoded.header.cwd : null
  let title: string | null = null
  for (const event of events) {
    if (event['type'] !== 'session/title') continue
    const data = event['data']
    if (isRecord(data) && typeof data['title'] === 'string') title = data['title']
  }
  return {
    path: filePath,
    sessionId,
    status,
    header: Object.keys(decoded.header as object).length === 0 ? null : decoded.header,
    cwd,
    title,
    frames: decoded.frames.length,
    events: events.length,
    lastSeq,
    suggestedDropFromSeq: dropFromSeq,
    reason,
    bytes: stat?.size ?? buffer.length,
    modifiedAt: stat?.mtimeMs ?? null,
  }
}


/** Список файлов журнала сессий: `<root>/<project>/<session>/session.v4.jsonl.zstd`. */
export async function listSessionFiles(root: string): Promise<string[]> {
  const out: string[] = []
  let projects: string[]
  try {
    projects = (await fs.readdir(root, { withFileTypes: true })).filter(entry => entry.isDirectory()).map(entry => path.join(root, entry.name))
  } catch {
    return out
  }
  for (const project of projects) {
    let sessions: string[]
    try {
      sessions = (await fs.readdir(project, { withFileTypes: true })).filter(entry => entry.isDirectory()).map(entry => path.join(project, entry.name))
    } catch {
      continue
    }
    for (const session of sessions) {
      const file = path.join(session, SESSION_LOG_FILENAME)
      try {
        await fs.access(file)
        out.push(file)
      } catch {
        // каталог без журнала (или другой формат) — пропускаем
      }
    }
  }
  return out
}

/** Диагностика всех сессий в корне, свежие сверху. */
export async function diagnoseAllSessions(root: string, options: { active?: (id: string) => boolean } = {}): Promise<SessionDiagnosis[]> {
  const files = await listSessionFiles(root)
  const all = await Promise.all(files.map(file => diagnoseSessionFile(file, {
    active: options.active?.(path.basename(path.dirname(file))) ?? false,
  })))
  return all.sort((a, b) => (b.modifiedAt ?? 0) - (a.modifiedAt ?? 0))
}

/** Одна строка события в файле — точный JSON без переформатирования. */
const lineOf = (value: unknown): string => `${JSON.stringify(value)}\n`

/**
 * Дорисовать закрывающие события для оборванного хвоста: незакрытые
 * tool-call'ы получают синтетический `tool/result` (isError), за ним —
 * `step/end` и `turn/end` с причиной `interrupted`. Формат повторяет
 * `interruptedTurnClosers` из `@deepseek-ai/dsh-session`. Возвращает пустой
 * список, если закрывать нечего.
 */
export function closeOpenTail(events: readonly Record<string, unknown>[]): Record<string, unknown>[] {
  let nextSeq = events.length === 0 ? 0 : (typeof events[events.length - 1]?.['seq'] === 'number' ? (events[events.length - 1]?.['seq'] as number) + 1 : events.length)
  const lastTime = typeof events[events.length - 1]?.['time'] === 'number' ? events[events.length - 1]?.['time'] as number : 0

  // Незакрытые tool-call'ы последнего assistant/message открытого шага.
  const pending = new Map<string, number>()
  let openStepTurn: number | null = null
  let openStep: number | null = null
  let lastTurn: number | null = null
  for (const event of events) {
    const type = event['type']
    const data = isRecord(event['data']) ? event['data'] : {}
    if (type === 'turn/start') {
      lastTurn = typeof data['turn'] === 'number' ? data['turn'] : lastTurn
    } else if (type === 'step/start') {
      openStepTurn = typeof data['turn'] === 'number' ? data['turn'] : lastTurn
      openStep = typeof data['step'] === 'number' ? data['step'] : null
      pending.clear()
    } else if (type === 'step/end' || type === 'turn/end') {
      openStepTurn = null
      openStep = null
      pending.clear()
    } else if (type === 'assistant/message') {
      const message = isRecord(data['message']) ? data['message'] : {}
      const content = Array.isArray(message['content']) ? message['content'] : []
      for (const block of content) {
        if (isRecord(block) && block['type'] === 'tool-call' && typeof block['id'] === 'string') pending.set(block['id'], nextSeq)
      }
    } else if (type === 'tool/result') {
      const message = isRecord(data['message']) ? data['message'] : {}
      const source = isRecord(message['source']) ? message['source'] : {}
      if (typeof source['callId'] === 'string') pending.delete(source['callId'])
    }
  }
  if (openStepTurn === null || openStep === null) return []

  const closers: Record<string, unknown>[] = []
  for (const callId of pending.keys()) {
    const seq = nextSeq
    closers.push({
      type: 'tool/result',
      seq,
      time: lastTime,
      data: {
        turn: openStepTurn,
        step: openStep,
        message: {
          id: `interrupted-tool-result-${callId}-${seq}`,
          role: 'tool',
          toolCallId: callId,
          isError: true,
          source: { kind: 'tool', callId },
          content: [{ type: 'text', text: 'Инструмент не завершился: сессия была обрезана при восстановлении. Повторите вызов.' }],
        },
      },
      surfaceOp: 'append',
    })
    nextSeq += 1
  }
  closers.push({ type: 'step/end', seq: nextSeq, time: lastTime, data: { turn: openStepTurn, step: openStep } })
  nextSeq += 1
  closers.push({ type: 'turn/end', seq: nextSeq, time: lastTime, data: { turn: openStepTurn, reason: { kind: 'interrupted' } } })
  return closers
}

/** Сжать текст в один самостоятельный zstd-фрейм с контрольной суммой. */
export function encodeFrame(text: string): Buffer {
  return zstdCompressSync(Buffer.from(text, 'utf8'), {
    params: { [zlibConstants.ZSTD_c_checksumFlag]: 1 },
  })
}

export interface RepairResult {
  path: string
  /** Имя файла резервной копии. */
  backup: string
  /** Сколько событий было до отката. */
  eventsBefore: number
  /** Сколько событий осталось. */
  eventsAfter: number
  /** seq, с которого отрезано (null — отрезать нечего, пересобрали как было). */
  dropFromSeq: number | null
  /** Размер результата в байтах. */
  bytes: number
  /** После отката сессия проходит проверку. */
  healthy: boolean
  /** Что отрезали и почему. */
  reason: string | null
  /** Сколько событий compaction/start|end выровнено по открытому ходу. */
  compactionTurnsFixed: number
}

/**
 * Откатить хвост сессии к `dropFromSeq`: сохранить только события с
 * seq < dropFromSeq (заголовок сохраняется), пересобрать независимые
 * zstd-фреймы (первый фрейм — ровно одна строка заголовка) и атомарно
 * заменить файл. Перед заменой — резервная копия `.bak`.
 *
 * Если после отката остался незакрытый хвост (например, assistant/message с
 * tool-call, чей `tool/call` был отрезан), он закрывается синтетическими
 * событиями `closeOpenTail` — так же, как это делает Harness для оборванных
 * журналов.
 */
export async function repairSessionFile(
  filePath: string,
  options: { dropFromSeq?: number | null; force?: boolean } = {},
): Promise<RepairResult> {
  const buffer = await fs.readFile(filePath)
  const decoded = decodeSession(buffer)
  if (Object.keys(decoded.header).length === 0) throw new Error('файл сессии не содержит заголовка — восстановить нельзя')
  const diagnosis = await diagnoseSessionFile(filePath)
  const suggested = diagnosis.suggestedDropFromSeq ?? diagnosis.lastSeq + 1
  const dropFromSeq = typeof options.dropFromSeq === 'number' && Number.isSafeInteger(options.dropFromSeq)
    ? Math.max(0, options.dropFromSeq)
    : suggested
  if (dropFromSeq < suggested && options.force !== true) {
    throw new Error(
      `откат с seq ${dropFromSeq} оставит повреждение (диагностика советует как минимум с ${suggested}: ${diagnosis.reason ?? 'неизвестная причина'}); `
      + 'передайте force: true, чтобы перезаписать файл с меньшей обрезкой',
    )
  }
  const headerLine = lineOf(decoded.header)
  // События в порядке файла; seq < dropFromSeq — целый префикс.
  const kept = decoded.events.filter((event) => {
    const seq = event['seq']
    return typeof seq === 'number' && seq < dropFromSeq
  })
  // Повреждение владельца транзакции компакта (старый авто-компакт писал
  // `turn: null` внутри открытого хода) лечится без отката: выравниваем
  // `turn` у compaction/start и compaction/end по текущему открытому ходу.
  // `kept` — объекты из `decoded.events`; `repairCompactionTurns` меняет их
  // на месте и возвращает число исправленных событий.
  const compactionTurnsFixed = repairCompactionTurns(kept)
  // Проверка оставшегося: он обязан быть здоров (непрочитанное/оборванное
  // уже выброшено, потому что dropFromSeq — первый повреждённый seq).
  let check = checkEvents(kept)
  // Префикс может закончиться открытым ходом (например, отрезали ровно
  // перед незакрытым tool-call, а assistant/message с ним остался). Harness
  // закрывает такой хвост синтетическими событиями, поэтому не отказываемся
  // от отката, а дорисовываем закрытие.
  const closers = check.dropFromSeq !== null ? closeOpenTail(kept) : []
  if (check.dropFromSeq !== null && closers.length === 0 && options.force !== true) {
    throw new Error(`после отката с seq ${dropFromSeq} осталось повреждение: ${check.reason ?? 'неизвестная причина'} (первый seq ${check.dropFromSeq})`)
  }
  for (const closer of closers) kept.push(closer)
  check = checkEvents(kept)
  if (check.dropFromSeq !== null && options.force !== true) {
    throw new Error(`после отката с seq ${dropFromSeq} осталось повреждение: ${check.reason ?? 'неизвестная причина'} (первый seq ${check.dropFromSeq})`)
  }

  // Пересборка: первый фрейм — ровно одна строка заголовка, затем по фрейму
  // на событие (каждый самостоятелен — как у Harness).
  const parts: Buffer[] = [encodeFrame(headerLine)]
  for (const event of kept) parts.push(encodeFrame(lineOf(event)))
  const result = Buffer.concat(parts)

  // Проверка контейнера до замены.
  const roundTrip = decodeSession(result)
  if (Object.keys(roundTrip.header).length === 0 || roundTrip.error !== null || roundTrip.torn || roundTrip.events.length !== kept.length) {
    throw new Error('пересобранный файл не прошёл самопроверку — замена отменена')
  }

  const backup = `${filePath}.bak`
  await fs.writeFile(backup, buffer)
  // Атомарная замена: временный файл рядом, затем rename поверх Target.
  const temp = `${filePath}.${process.pid}.${Date.now()}.tmp`
  await fs.writeFile(temp, result)
  try {
    await fs.rename(temp, filePath)
  } catch (error) {
    await fs.rm(temp, { force: true })
    throw error
  }

  return {
    path: filePath,
    backup,
    eventsBefore: decoded.events.length,
    eventsAfter: kept.length,
    dropFromSeq: kept.length === decoded.events.length ? null : dropFromSeq,
    bytes: result.length,
    healthy: check.dropFromSeq === null,
    reason: diagnosis.reason,
    compactionTurnsFixed,
  }
}

export interface DeleteResult {
  path: string
  backup: string
  removed: boolean
  bytes: number
}

/**
 * Удалить сессию: как и при ремонте, сначала резервная копия (вне `sessions`,
 * чтобы Harness не принял её за второй артефакт), затем удаление каталога
 * сессии. Возвращает, куда лёг бэкап.
 */
export async function deleteSessionArtifact(filePath: string, backupRoot: string): Promise<DeleteResult> {
  const sessionDir = path.dirname(filePath)
  const stat = await fs.stat(filePath)
  const backup = path.join(backupRoot, `${path.basename(sessionDir)}-${Date.now()}.bak.zstd`)
  await fs.mkdir(backupRoot, { recursive: true })
  await fs.copyFile(filePath, backup)
  await fs.rm(sessionDir, { recursive: true, force: true })
  return { path: filePath, backup, removed: true, bytes: stat.size }
}
