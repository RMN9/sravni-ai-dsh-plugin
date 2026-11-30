// Общие мелочи интерфейса: знак плагина, фирменные иконки агрегаторов и кнопки.
// Иконки сервисов рисуются в сетке 16×16 по целым координатам: при 14×14 px
// в сайдбаре они остаются чёткими, без мыла от субпиксельного рендера.
import type { CSSProperties } from 'react'
import { POLZA_PATHS, ROUTERAI_PATHS } from './logoPaths.ts'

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

/** Иконка агрегатора по идентификатору из каталога sravni-ai.ru. */
export function AggIcon({ agg, size = 14, style }: AggIconProps) {
  if (agg === 'routerai') return <RouterAiMark size={size} style={style} />
  return <PolzaMark size={size} style={style} />
}
