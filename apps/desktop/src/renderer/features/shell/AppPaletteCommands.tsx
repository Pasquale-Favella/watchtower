import { ChartNoAxesCombined, Monitor, Moon, PanelLeft, PanelsTopLeft, Settings, Sun, SunMoon } from 'lucide-react'

import { useSidebar } from '@/renderer/components/ui/sidebar'
import { useAppearanceSettingsStore } from '@/renderer/features/settings/public'
import { useAppVerticalStore } from '@/renderer/platform/hooks/use-app-vertical-store'
import { usePaletteCommands } from '@/renderer/platform/hooks/use-palette-commands'
import { useSettingsDialogStore } from '@/renderer/platform/hooks/use-settings-dialog-store'
import { PALETTE_ORDER, type PaletteCommand, type PaletteGroup } from '@/renderer/platform/lib/palette'
import {
  SETTINGS_GROUP_LABELS,
  SETTINGS_GROUPS,
  SETTINGS_PANES,
} from '@/renderer/platform/lib/settings-dialog-navigation'
import type { AppVertical } from '@/renderer/platform/navigation'
import { displayShortcutForAction } from '@/renderer/platform/shortcuts'

const VERTICAL_COMMANDS = [
  { id: 'workspace', label: 'Switch to Workspace', icon: <PanelsTopLeft /> },
  { id: 'analytics', label: 'Switch to Analytics', icon: <ChartNoAxesCombined /> },
] as const satisfies readonly { id: AppVertical; label: string; icon: React.ReactNode }[]

const THEMES = [
  { id: 'light', label: 'Light', icon: <Sun /> },
  { id: 'dark', label: 'Dark', icon: <Moon /> },
  { id: 'system', label: 'System', icon: <Monitor /> },
] as const

/** Available in every vertical. */
export function AppPaletteCommands(): null {
  const { vertical, switchVertical } = useAppVerticalStore()
  const { showSettings, showSettingsPane } = useSettingsDialogStore()
  const { appearance, setAppearance } = useAppearanceSettingsStore()
  const { toggleSidebar } = useSidebar()

  const commands: PaletteCommand[] = [
    ...VERTICAL_COMMANDS.filter(command => command.id !== vertical).map(command => ({
      id: `app:vertical:${command.id}`,
      label: command.label,
      icon: command.icon,
      run: () => switchVertical(command.id),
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
          commands: THEMES.map(theme => ({
            id: `app:theme:${theme.id}`,
            label: theme.label,
            icon: theme.icon,
            keywords: ['theme', 'mode'],
            current: appearance.theme === theme.id,
            run: () => setAppearance({ theme: theme.id }),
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
