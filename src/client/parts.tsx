// Общие мелочи интерфейса: знак плагина, фирменные иконки агрегаторов и кнопки.
// Иконки сервисов рисуются в сетке 16×16 по целым координатам: при 14×14 px
// в сайдбаре они остаются чёткими, без мыла от субпиксельного рендера.
import type { CSSProperties } from 'react'
export function SravniMark({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <rect x="1.5" y="1.5" width="21" height="21" rx="6" fill="none" stroke="currentColor" strokeWidth="1.6" />
      <rect x="6" y="11" width="3" height="7" rx="1" fill="currentColor" />
      <rect x="10.5" y="7" width="3" height="11" rx="1" fill="currentColor" opacity="0.75" />
      <rect x="15" y="9.5" width="3" height="8.5" rx="1" fill="currentColor" opacity="0.5" />
    </svg>
  )
}

/** Polza: лаймовый скруглённый квадрат с крупной тёмной буквой P. */
export function PolzaMark({ size = 14, style }: { size?: number; style?: CSSProperties }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" focusable="false" style={{ flexShrink: 0, ...style }}>
      <rect width="16" height="16" rx="4" fill="#84cc16" />
      <path
        d="M5 3.5h3.75a2.75 2.75 0 0 1 0 5.5H7v3.5H5Zm2 3.5h1.75a.75.75 0 0 0 0-1.5H7Z"
        fill="#111508"
      />
    </svg>
  )
}

/** RouterAI: индиго скруглённый квадрат с крупной белой буквой R. */
export function RouterAiMark({ size = 14, style }: { size?: number; style?: CSSProperties }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" focusable="false" style={{ flexShrink: 0, ...style }}>
      <rect width="16" height="16" rx="4" fill="#6366f1" />
      <path
        d="M5 3.5h4a2.5 2.5 0 0 1 1.6 4.4L12.5 12.5H10L8.6 8.5H7v4H5Zm2 3h2a.75.75 0 0 0 0-1.5H7Z"
        fill="#ffffff"
      />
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
