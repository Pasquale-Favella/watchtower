import { detectPlatform, formatForDisplay, type Hotkey, type Modifier } from '@tanstack/react-hotkeys'
import { SHORTCUTS } from '@watchtower/shared/lib/shortcuts'
import type { Section } from '@watchtower/shared/schemas/navigation'
import type { Platform, ShortcutAction, ShortcutDef } from '@watchtower/shared/schemas/renderer'
export type { Platform, Section, ShortcutAction, ShortcutDef }

/** Sidebar order. Workspace is a separate app vertical. */
export const NAV_SECTIONS: readonly Section[] = [
  'overview',
  'sessions',
  'pullRequests',
  'spend',
  'optimize',
  'models',
  'compare',
  'coachSkills',
  'settings',
]

/** Declared in shared because the main process registers its `global` entries (ADR 0001). */
export { SHORTCUTS }

const byAction = new Map<ShortcutAction, ShortcutDef>(SHORTCUTS.map(def => [def.action, def]))

export function shortcutForAction(action: ShortcutAction): ShortcutDef | undefined {
  return byAction.get(action)
}

/** Excluded from the numbered badges and the footer range. */
const NON_NUMBERED: ReadonlySet<ShortcutAction> = new Set([
  'settings',
  'refresh',
  'toggleSidebar',
  'commandPalette',
  'summonOrb',
  'addProject',
  'newChatWithoutProject',
])

/** `Mod+1`..`Mod+N` in nav order. */
export const NUMBERED_SECTION_SHORTCUTS: readonly ShortcutDef[] = SHORTCUTS.filter(def => !NON_NUMBERED.has(def.action))

export function displayShortcut(hotkey: Hotkey | Modifier, platform?: Platform): string {
  const os = platform ?? detectPlatform()
  return formatForDisplay(hotkey, os === 'mac' ? { platform: os, separatorToken: '' } : { platform: os })
}

/**
 * Spells key names out off mac (`Ctrl+Enter`, not `Ctrl+↵`). Only for named keys: punctuation spells out too (`Comma`).
 */
export function displayShortcutText(hotkey: Hotkey | Modifier, platform?: Platform): string {
  const os = platform ?? detectPlatform()
  return os === 'mac' ? displayShortcut(hotkey, os) : formatForDisplay(hotkey, { platform: os, useSymbols: false })
}

export function displayShortcutForAction(action: ShortcutAction, platform?: Platform): string | undefined {
  const def = byAction.get(action)
  return def ? displayShortcut(def.hotkey, platform) : undefined
}

/** `⌘1–⌘8` on mac, `Ctrl+1–Ctrl+8` elsewhere. */
export function sectionsRangeLabel(platform?: Platform): string {
  const first = NUMBERED_SECTION_SHORTCUTS[0]
  const last = NUMBERED_SECTION_SHORTCUTS[NUMBERED_SECTION_SHORTCUTS.length - 1]
  return first && last ? `${displayShortcut(first.hotkey, platform)}–${displayShortcut(last.hotkey, platform)}` : ''
}
