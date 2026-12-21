import { acceleratorFor } from '@watchtower/shared/lib/shortcuts'
import { describe, expect, it } from 'vitest'

import {
  displayShortcut,
  displayShortcutForAction,
  displayShortcutText,
  NAV_SECTIONS,
  NUMBERED_SECTION_SHORTCUTS,
  sectionsRangeLabel,
  shortcutForAction,
  SHORTCUTS,
} from '../src/renderer/platform/shortcuts.js'

describe('shortcut registry', () => {
  it('maps Mod+1–Mod+N to the numbered sections in nav order', () => {
    const numbered = NAV_SECTIONS.filter(section => section !== 'settings')
    numbered.forEach((section, i) => {
      expect(shortcutForAction(section)?.hotkey).toBe(`Mod+${i + 1}`)
    })
  })

  it('maps settings to Mod+, and refresh/toggle-sidebar/palette to Mod+R/Mod+B/Mod+K', () => {
    expect(shortcutForAction('settings')?.hotkey).toBe('Mod+,')
    expect(shortcutForAction('refresh')?.hotkey).toBe('Mod+R')
    expect(shortcutForAction('toggleSidebar')?.hotkey).toBe('Mod+B')
    expect(shortcutForAction('commandPalette')?.hotkey).toBe('Mod+K')
  })

  it('registers nothing for digits beyond the numbered sections (Mod+10 no-op)', () => {
    const hotkeys = new Set<string>(SHORTCUTS.map(def => def.hotkey))
    expect(hotkeys.has('Mod+9')).toBe(false)
    expect([...hotkeys].some(hotkey => hotkey === 'Mod+10')).toBe(false)
    expect(NUMBERED_SECTION_SHORTCUTS).toHaveLength(NAV_SECTIONS.length - 1)
    expect(NUMBERED_SECTION_SHORTCUTS.some(def => def.action === 'commandPalette')).toBe(false)
  })

  it('declares exactly one definition per action and per key (no duplicates)', () => {
    const actions = SHORTCUTS.map(def => def.action)
    expect(new Set(actions).size).toBe(actions.length)
    const hotkeys = SHORTCUTS.map(def => def.hotkey)
    expect(new Set(hotkeys).size).toBe(hotkeys.length)
  })

  it('renders platform-correct badges (⌘ on mac, Ctrl on Windows/Linux)', () => {
    expect(displayShortcut('Mod+1', 'mac')).toBe('⌘1')
    expect(displayShortcut('Mod+1', 'windows')).toBe('Ctrl+1')
    expect(displayShortcut('Mod+1', 'linux')).toBe('Ctrl+1')
    expect(displayShortcut('Mod+,', 'mac')).toBe('⌘,')
    expect(displayShortcut('Mod', 'mac')).toBe('⌘')
    expect(displayShortcutText('Mod+Enter', 'mac')).toBe('⌘↵')
    expect(displayShortcutText('Mod+Enter', 'windows')).toBe('Ctrl+Enter')
    expect(displayShortcutText('Shift+Enter', 'linux')).toBe('Shift+Enter')
    expect(displayShortcutText('Mod', 'windows')).toBe('Ctrl')
    expect(displayShortcut('Mod+R', 'mac')).toBe('⌘R')
    expect(displayShortcutForAction('settings', 'windows')).toBe('Ctrl+,')
    expect(displayShortcutForAction('refresh', 'windows')).toBe('Ctrl+R')
  })

  it('derives the footer range from the registry, per platform', () => {
    expect(sectionsRangeLabel('mac')).toBe('⌘1–⌘8')
    expect(sectionsRangeLabel('windows')).toBe('Ctrl+1–Ctrl+8')
    expect(sectionsRangeLabel('linux')).toBe('Ctrl+1–Ctrl+8')
  })

  it('declares the orb summon as the one OS-global shortcut, outside the numbered range', () => {
    const globals = SHORTCUTS.filter(def => def.scope === 'global')
    expect(globals.map(def => def.action)).toEqual(['summonOrb'])
    expect(shortcutForAction('summonOrb')?.hotkey).toBe('Mod+Alt+O')
    expect(NUMBERED_SECTION_SHORTCUTS.some(def => def.action === 'summonOrb')).toBe(false)
    expect(displayShortcutForAction('summonOrb', 'windows')).toBe('Ctrl+Alt+O')
  })

  it('declares Add project and New chat without a project as workspace-scoped, outside the numbered range', () => {
    const workspace = SHORTCUTS.filter(def => def.scope === 'workspace')
    expect(workspace.map(def => [def.action, def.hotkey])).toEqual([
      ['addProject', 'Mod+O'],
      ['newChatWithoutProject', 'Mod+Alt+N'],
    ])
    expect(NUMBERED_SECTION_SHORTCUTS.some(def => def.scope === 'workspace')).toBe(false)
    expect(displayShortcutForAction('addProject', 'windows')).toBe('Ctrl+O')
    expect(displayShortcutForAction('newChatWithoutProject', 'windows')).toBe('Ctrl+Alt+N')
  })

  it('maps a registry hotkey to an Electron accelerator', () => {
    expect(acceleratorFor('Mod+Alt+O')).toBe('CommandOrControl+Alt+O')
    expect(acceleratorFor('Mod+,')).toBe('CommandOrControl+,')
    expect(acceleratorFor('Alt+Shift+K')).toBe('Alt+Shift+K')
  })
})
