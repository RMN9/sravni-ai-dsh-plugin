// Общие мелочи интерфейса: знак плагина, фирменные иконки агрегаторов и кнопки.
// Иконки сервисов рисуются в сетке 16×16 по целым координатам: при 14×14 px
// в сайдбаре они остаются чёткими, без мыла от субпиксельного рендера.
import type { CSSProperties } from 'react'
import { GOOGLE_PATHS, POLZA_PATHS, ROUTERAI_PATHS } from './logoPaths.ts'

/** Основной знак плагина Sravni-AI — точная копия icon.svg с прозрачным фоном. */
export function SravniMark({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <rect width="24" height="24" rx="5.5" fill="#0C0E12" />
      <g transform="translate(2.4, 2.4) scale(0.6)">
        <path d="M12 4H30L25 10H9C7.343 10 6 8.657 6 7C6 5.343 7.343 4 9 4H12Z" fill="#fafafa" />
        <path d="M5 13H22L28 16L22 19H5C3.343 19 2 17.657 2 16C2 14.343 3.343 13 5 13Z" fill="#6366f1" />
        <path d="M7 22H23C24.657 22 26 23.343 26 25C26 26.657 24.657 28 23 28H2L7 22Z" fill="#fafafa" />
      </g>
    </svg>
  )
}

/** Polza: лаймовый знак-снежинка из polza.svg (viewBox 0 0 1.21 1.21). */
export function PolzaMark({ size = 14, style }: { size?: number; style?: CSSProperties }) {
  return (
    <svg width={size} height={size} viewBox="0 0 1.21 1.21" aria-hidden="true" focusable="false" style={{ flexShrink: 0, ...style }}>
      {POLZA_PATHS.map((d, index) => (
        <path key={index} d={d} fill="#B2F72A" fillRule="nonzero" />
      ))}
    </svg>
  )
}

/** RouterAI: синий знак из routerai.svg (viewBox 0 0 1.482 1.482). */
export function RouterAiMark({ size = 14, style }: { size?: number; style?: CSSProperties }) {
  return (
    <svg width={size} height={size} viewBox="0 0 1.482 1.482" aria-hidden="true" focusable="false" style={{ flexShrink: 0, ...style }}>
      {ROUTERAI_PATHS.map((d, index) => (
        <path key={index} d={d} fill="#2D67F6" fillRule="nonzero" />
      ))}
    </svg>
  )
}

interface AggIconProps {
  agg: string
  size?: number
  /** Дополнительные стили (например, фиксация размера во flex-строке). */
  style?: CSSProperties
}

/** Google AI Studio: синяя искра Gemini (viewBox 0 0 24 24). */
export function GoogleMark({ size = 14, style }: { size?: number; style?: CSSProperties }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false" style={{ flexShrink: 0, ...style }}>
      {GOOGLE_PATHS.map((d, index) => (
        <path key={index} d={d} fill="#4285F4" fillRule="nonzero" />
      ))}
    </svg>
  )
}

/** Иконка агрегатора по идентификатору из каталога sravni-ai.ru. */
export function AggIcon({ agg, size = 14, style }: AggIconProps) {
  if (agg === 'routerai') return <RouterAiMark size={size} style={style} />
  if (agg === 'google') return <GoogleMark size={size} style={style} />
  return <PolzaMark size={size} style={style} />
}

/** Статус проверенной возможности: зелёный «есть», красный «нет», серый «не выяснено». */
export type CapabilityState = 'yes' | 'no' | 'unknown'

const STATE_COLORS: Record<CapabilityState, string> = {
  yes: '#22c55e',
  no: '#ef4444',
  unknown: '#94a3b8',
}

const STATE_GLYPHS: Record<CapabilityState, string> = {
  yes: 'M3.3 6.5l1.8 1.8 3.6-3.8',
  no: 'M4.2 4.2l3.6 3.6M7.8 4.2l-3.6 3.6',
  unknown: 'M3.6 6h4.8',
}

/**
 * Цветной маркер статуса для интерфейса: круг 12×12 с белым глифом.
 *
 * Цвет — только акцент: рядом всегда идёт текст («есть/нет/не выяснено») и
 * `title`, поэтому статус читается и без цвета (дальтонизм, скринридер).
 */
export function StatusMark({ kind, size = 12, title }: { kind: CapabilityState; size?: number; title?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 12 12" role={title === undefined ? undefined : 'img'}
      aria-hidden={title === undefined} aria-label={title}
      style={{ flexShrink: 0, verticalAlign: '-1px' }}>
      {title === undefined ? null : <title>{title}</title>}
      <circle cx="6" cy="6" r="6" fill={STATE_COLORS[kind]} />
      <path d={STATE_GLYPHS[kind]} fill="none" stroke="#ffffff" strokeWidth="1.5"
        strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}
