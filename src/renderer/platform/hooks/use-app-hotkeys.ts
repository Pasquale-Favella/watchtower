import { useHotkeys } from '@tanstack/react-hotkeys'

import { usePaletteStore } from '@/renderer/platform/hooks/use-palette-store.js'
import { navigateToSection } from '@/renderer/platform/navigation'
import { SHORTCUTS } from '@/renderer/platform/shortcuts'

/** Shortcut registration, relocated out of AppRoot (ADR 0011). Section
 * actions navigate through the module-level platform/navigation.ts (ADR 0014);
 * refresh reads from the scan store; commandPalette (ADR 0028) toggles the
 * palette store. The AnalyticsProvider mounts these only while an Analytics
 * route is active. */
export function useAppHotkeys(): void {
  const { refreshScan: refresh, togglePalette } = usePaletteStore()
  useHotkeys(
    // `global` shortcuts are the main process's (OS-wide), not this window's;
    // `workspace` shortcuts belong to the Workspace vertical.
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
              // Never reached (global and workspace entries are filtered above) — kept so the
              // remaining actions narrow to a Section.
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
              navigateToSection(def.action)
              break
          }
        },
        options: { meta: { name: def.label, description: def.action } },
      }),
    ),
  )
}
