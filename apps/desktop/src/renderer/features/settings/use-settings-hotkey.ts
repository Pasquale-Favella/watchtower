import { useHotkeys } from '@tanstack/react-hotkeys'

import { useSettingsDialogStore } from '@/renderer/platform/hooks/use-settings-dialog-store'
import { shortcutForAction } from '@/renderer/platform/shortcuts'

/** Opens Settings from either application vertical. */
export function useSettingsHotkey(): void {
  const { showSettings } = useSettingsDialogStore()
  const shortcut = shortcutForAction('settings')

  useHotkeys(
    shortcut
      ? [
          {
            hotkey: shortcut.hotkey,
            callback: showSettings,
            options: { meta: { name: shortcut.label, description: shortcut.action } },
          },
        ]
      : [],
  )
}
