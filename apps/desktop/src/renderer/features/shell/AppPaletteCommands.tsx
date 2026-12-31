import { Monitor, Moon, PanelLeft, Settings, Sun, SunMoon } from 'lucide-react'

import { useSidebar } from '@/renderer/components/ui/sidebar'
import { useAppearanceSettingsStore } from '@/renderer/features/settings/public'
import { VERTICALS } from '@/renderer/features/shell/verticals'
import { useAppVerticalStore } from '@/renderer/platform/hooks/use-app-vertical-store'
import { usePaletteCommands } from '@/renderer/platform/hooks/use-palette-commands'
import { useSettingsDialogStore } from '@/renderer/platform/hooks/use-settings-dialog-store'
import { THEME_OPTIONS } from '@/renderer/platform/lib/appearance'
import { PALETTE_ORDER, type PaletteCommand, type PaletteGroup } from '@/renderer/platform/lib/palette'
import {
  SETTINGS_GROUP_LABELS,
  SETTINGS_GROUPS,
  SETTINGS_PANES,
} from '@/renderer/platform/lib/settings-dialog-navigation'
import type { Theme } from '@/renderer/platform/lib/shell'
import { displayShortcutForAction } from '@/renderer/platform/shortcuts'

const THEME_ICONS: Record<Theme, React.ReactNode> = { light: <Sun />, dark: <Moon />, system: <Monitor /> }

/** Available in every vertical. */
export function AppPaletteCommands(): null {
  const { vertical, switchVertical } = useAppVerticalStore()
  const { showSettings, showSettingsPane } = useSettingsDialogStore()
  const { appearance, setAppearance } = useAppearanceSettingsStore()
  const { toggleSidebar } = useSidebar()

  const commands: PaletteCommand[] = [
    ...VERTICALS.filter(item => item.id !== vertical).map(item => ({
      id: `app:vertical:${item.id}`,
      label: `Switch to ${item.label}`,
      icon: <item.icon />,
      run: () => switchVertical(item.id),
    })),
    {
      id: 'app:toggle-sidebar',
      label: 'Toggle sidebar',
      icon: <PanelLeft />,
      shortcut: displayShortcutForAction('toggleSidebar'),
      run: toggleSidebar,
    },
    {
      id: 'app:theme',
      label: 'Change theme',
      icon: <SunMoon />,
      keywords: ['appearance', 'dark mode'],
      placeholder: 'Choose a theme…',
      groups: [
        {
          id: 'app:themes',
          heading: 'Theme',
          commands: THEME_OPTIONS.map(theme => ({
            id: `app:theme:${theme.value}`,
            label: theme.label,
            icon: THEME_ICONS[theme.value],
            keywords: ['theme', 'mode'],
            current: appearance.theme === theme.value,
            run: () => setAppearance({ theme: theme.value }),
          })),
        },
      ],
    },
    {
      id: 'app:settings',
      label: 'Settings',
      icon: <Settings />,
      keywords: ['preferences'],
      shortcut: displayShortcutForAction('settings'),
      run: showSettings,
    },
  ]
  const groups: PaletteGroup[] = [
    { id: 'app', heading: 'Watchtower', commands },
    {
      id: 'app:settings-panes',
      heading: 'Settings',
      searchOnly: true,
      commands: SETTINGS_GROUPS.flatMap(group =>
        SETTINGS_PANES[group].map(pane => ({
          id: `app:settings:${pane.id}`,
          label: pane.label,
          detail: SETTINGS_GROUP_LABELS[group],
          icon: <Settings />,
          keywords: ['settings'],
          run: () => showSettingsPane({ group, pane: pane.id }),
        })),
      ),
    },
  ]
  usePaletteCommands('app', PALETTE_ORDER.app, groups)
  return null
}
