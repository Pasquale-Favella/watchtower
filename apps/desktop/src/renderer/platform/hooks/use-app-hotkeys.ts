import { useHotkeys } from '@tanstack/react-hotkeys'

import { usePaletteStore } from '@/renderer/platform/hooks/use-palette-store.js'
import { navigateToSection } from '@/renderer/platform/navigation'
import { SHORTCUTS } from '@/renderer/platform/shortcuts'

/** AnalyticsProvider mounts these only while an Analytics route is active. */
export function useAppHotkeys(): void {
  const { refreshScan: refresh, togglePalette } = usePaletteStore()
  useHotkeys(
    // `global` shortcuts belong to the main process, `workspace` ones to the Workspace vertical.
    SHORTCUTS.filter(def => def.action !== 'toggleSidebar' && def.action !== 'settings' && def.scope === undefined).map(
      def => ({
        hotkey: def.hotkey,
        callback: () => {
          switch (def.action) {
            case 'refresh':
              refresh(undefined)
              break
            case 'commandPalette':
              togglePalette(undefined)
              break
            case 'toggleSidebar':
              break // owned by SidebarToggleShortcut, filtered above
            case 'summonOrb':
            case 'addProject':
            case 'newChatWithoutProject':
              // Filtered above; kept so the remaining actions narrow to a Section.
              break
            case 'settings':
            case 'sessions':
            case 'models':
            case 'overview':
            case 'pullRequests':
            case 'spend':
            case 'optimize':
            case 'compare':
            case 'coachSkills':
            case 'workspace':
            case 'director':
            case 'automations':
              navigateToSection(def.action)
              break
          }
        },
        options: { meta: { name: def.label, description: def.action } },
      }),
    ),
  )
}
