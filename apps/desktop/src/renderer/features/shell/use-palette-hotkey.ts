import { useHotkeys } from '@tanstack/react-hotkeys'

import { isTerminalFocusTarget } from '@/renderer/features/workspace/public'
import { usePaletteStore } from '@/renderer/platform/hooks/use-palette-store'
import { shortcutForAction } from '@/renderer/platform/shortcuts'

const OPEN_MODAL_SELECTOR = [
  '[data-slot="dialog-content"]:not([data-closed])',
  '[data-slot="alert-dialog-content"]:not([data-closed])',
  '[data-slot="sheet-content"]:not([data-closed])',
].join(', ')

/** An open palette always closes. It does not open over another dialog, and a terminal keeps the key for its shell. */
export function shouldTogglePalette(input: {
  readonly paletteOpen: boolean
  readonly modalOpen: boolean
  readonly target: unknown
}): boolean {
  return input.paletteOpen || (!input.modalOpen && !isTerminalFocusTarget(input.target))
}

/** Registered once per window, for every vertical. */
export function usePaletteHotkey(): void {
  const { open, togglePalette, resetSearch } = usePaletteStore()
  const shortcut = shortcutForAction('commandPalette')

  useHotkeys(
    shortcut
      ? [
          {
            hotkey: shortcut.hotkey,
            callback: event => {
              const modalOpen = document.querySelector(OPEN_MODAL_SELECTOR) !== null
              if (!shouldTogglePalette({ paletteOpen: open, modalOpen, target: event.target })) return
              event.preventDefault()
              togglePalette(undefined)
              if (open) resetSearch(undefined)
            },
            options: { meta: { name: shortcut.label, description: shortcut.action } },
          },
        ]
      : [],
    { preventDefault: false, stopPropagation: false },
  )
}
