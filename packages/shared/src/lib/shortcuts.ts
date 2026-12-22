import type { Hotkey } from '@tanstack/react-hotkeys'

import type { ShortcutDef } from '../schemas/renderer.js'

/**
 * In shared because main registers the `global` scope with the OS. `Mod` is Cmd on macOS and Ctrl
 * elsewhere.
 */
export const SHORTCUTS: readonly ShortcutDef[] = [
  { action: 'overview', hotkey: 'Mod+1', label: 'Overview' },
  { action: 'sessions', hotkey: 'Mod+2', label: 'Sessions' },
  { action: 'pullRequests', hotkey: 'Mod+3', label: 'Pull requests' },
  { action: 'spend', hotkey: 'Mod+4', label: 'Spend' },
  { action: 'optimize', hotkey: 'Mod+5', label: 'Optimize' },
  { action: 'models', hotkey: 'Mod+6', label: 'Models' },
  { action: 'compare', hotkey: 'Mod+7', label: 'Compare' },
  { action: 'coachSkills', hotkey: 'Mod+8', label: 'Coach & Skills' },
  { action: 'settings', hotkey: 'Mod+,', label: 'Settings' },
  { action: 'refresh', hotkey: 'Mod+R', label: 'Refresh' },
  { action: 'toggleSidebar', hotkey: 'Mod+B', label: 'Toggle sidebar' },
  { action: 'commandPalette', hotkey: 'Mod+K', label: 'Command palette' },
  { action: 'addProject', hotkey: 'Mod+O', label: 'Add project', scope: 'workspace' },
  { action: 'newChatWithoutProject', hotkey: 'Mod+Alt+N', label: 'New chat without a project', scope: 'workspace' },
  { action: 'summonOrb', hotkey: 'Mod+Alt+O', label: 'Summon Watchtower', scope: 'global' },
]

export function acceleratorFor(hotkey: Hotkey): string {
  return hotkey
    .split('+')
    .map(part => (part === 'Mod' ? 'CommandOrControl' : part))
    .join('+')
}
