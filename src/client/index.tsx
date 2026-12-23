// Браузерная половина @sravni-ai/dsh-plugin: раздел «Sravni-AI» в настройках,
// счётчик расхода сессии в нижней панели разговора и плашка баланса активных
// агрегаторов внизу левого сайдбара.
// Места встраивания («слоты») объявляют пакеты интерфейса harness; плагин
// регистрирует в них свои компоненты.
import { BalanceChip } from './BalanceChip.tsx'
import { SravniMark } from './parts.tsx'
import { Remote } from './remote.ts'
import { SessionCost } from './SessionCost.tsx'
import { SettingsPage } from './SettingsPage.tsx'
import { mountStyles } from './styles.ts'
import { DICTIONARIES, NAMESPACE } from './texts.ts'
import type { Translate } from './texts.ts'

export const name = 'sravni-ai-ui'
export const inject = ['slots', 'locale']

const PACKAGE = '@sravni-ai/dsh-plugin'

/** Слоты и локали harness: типы закрытые, поэтому здесь минимальные описания. */
interface Slots {
  inject(slot: string, setup: () => () => void): () => void
  register(options: Record<string, unknown>, component: unknown): () => void
}

interface Locale {
  register(namespace: string, dictionaries: Record<string, Record<string, string>>): () => void
  bind(namespace: string): Translate
}

interface ClientContext {
  slots: Slots
  locale: Locale
  effect(setup: () => (() => void) | void, label?: string): void
}

interface Placement {
  slot: string
  options: Record<string, unknown>
  component: unknown
}

export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NAMESPACE, DICTIONARIES), 'sravni-ai: тексты')
  ctx.effect(() => mountStyles(PACKAGE), 'sravni-ai: стили')
  const t = ctx.locale.bind(NAMESPACE)

  const remote = new Remote()
  ctx.effect(() => remote.run(), 'sravni-ai: состояние')

  const shared = () => ({ t, remote })
  const placements: Placement[] = [
    {
      slot: 'settings.section',
      options: { name: 'settings.section', id: 'sravni', order: 5, locale: NAMESPACE, label: () => t('section'), inject: shared },
      component: SettingsPage,
    },
    {
      slot: 'settings.section.icon',
      options: { name: 'settings.section.icon', id: 'sravni' },
      component: ({ size }: { size: number }) => <SravniMark size={size} />,
    },
    {
      slot: 'conversation.composer.dock',
      options: {
        name: 'conversation.composer.dock',
        id: 'sravni-spend',
        order: 5,
        locale: NAMESPACE,
        inject: (sessionId?: string) => ({ t, remote, sessionId }),
      },
      component: SessionCost,
    },
    {
      // Плашка баланса внизу левого сайдбара, над строкой аккаунта:
      // «Sravni · Polza 26,6 ₽ · RouterAI 142,0 ₽». Компонент сам решает,
      // показывать ли себя: без активных агрегаторов с ключами он пуст.
      slot: 'sidebar.footer.action',
      options: {
        name: 'sidebar.footer.action',
        id: 'sravni-balance',
        locale: NAMESPACE,
        inject: () => ({ t, remote }),
      },
      component: BalanceChip,
    },
  ]

  for (const { slot, options, component } of placements) {
    ctx.slots.inject(slot, () => ctx.slots.register(options, component))
  }
}
