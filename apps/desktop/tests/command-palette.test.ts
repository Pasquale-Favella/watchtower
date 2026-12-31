import { describe, expect, it } from 'vitest'

import { shouldTogglePalette } from '../src/renderer/features/shell/use-palette-hotkey.js'
import {
  findPalettePage,
  groupsLedBy,
  highlightedCommandId,
  leadingActionId,
  orderedPaletteGroups,
  PALETTE_GROUP_LIMIT,
  type PaletteAction,
  type PaletteGroup,
  visiblePaletteGroups,
} from '../src/renderer/platform/lib/palette.js'

const action = (label: string, extra: Partial<PaletteAction> = {}): PaletteAction => ({
  id: label,
  label,
  run: () => undefined,
  ...extra,
})
const group = (id: string, commands: PaletteGroup['commands'], extra: Partial<PaletteGroup> = {}): PaletteGroup => ({
  id,
  heading: id,
  commands,
  ...extra,
})
const labels = (groups: readonly PaletteGroup[]) => groups.map(item => [item.id, item.commands.map(row => row.label)])

const themes = {
  id: 'theme',
  label: 'Change theme',
  placeholder: 'Choose a theme…',
  groups: [group('themes', [action('Light'), action('Dark')]) as PaletteGroup<PaletteAction>],
}
const groups = [
  group('chats', [action('Fix the settings dialog', { detail: 'Watchtower' })], { kind: 'results' }),
  group('sections', [action('Pull requests'), action('Models'), action('Spend')]),
  group('app', [themes, action('Settings')]),
  group('panes', [action('Model aliases')], { searchOnly: true }),
]

describe('command palette groups', () => {
  it('lists the sources by order, and nothing search-only until the user types', () => {
    const ordered = orderedPaletteGroups([
      { order: 30, groups: [group('last', [action('a')])] },
      { order: 0, groups: [group('first', [action('b')])] },
    ])
    expect(ordered.map(item => item.id)).toEqual(['first', 'last'])
    expect(visiblePaletteGroups(groups, '  ').map(item => item.id)).toEqual(['chats', 'sections', 'app'])
  })

  it('puts the group with the best match first', () => {
    expect(labels(visiblePaletteGroups(groups, 'settings'))).toEqual([
      ['app', ['Settings']],
      ['chats', ['Fix the settings dialog']],
    ])
    expect(labels(visiblePaletteGroups(groups, 'model'))).toEqual([
      ['sections', ['Models']],
      ['panes', ['Model aliases']],
    ])
  })

  it('finds actions inside a page by their own label or by the page', () => {
    expect(labels(visiblePaletteGroups(groups, 'dark'))).toEqual([['theme', ['Dark']]])
    expect(labels(visiblePaletteGroups(groups, 'theme'))).toEqual([
      ['app', ['Change theme']],
      ['theme', ['Light', 'Dark']],
    ])
    expect(findPalettePage(groups, 'theme')).toBe(themes)
    expect(findPalettePage(groups, 'gone')).toBeNull()
  })

  it('keeps only actions after the > prefix', () => {
    expect(visiblePaletteGroups(groups, '>').map(item => item.id)).toEqual(['sections', 'app'])
    expect(labels(visiblePaletteGroups(groups, '> settings'))).toEqual([['app', ['Settings']]])
  })

  it('never drops results the source already matched, and shows a source that is still loading', () => {
    const hits = group('sessions', [action('a stemmed hit')], { matched: true })
    const loading = group('loading', [], { status: 'Searching…' })
    expect(labels(visiblePaletteGroups([hits, loading, ...groups], 'spend'))).toEqual([
      ['sections', ['Spend']],
      ['sessions', ['a stemmed hit']],
      ['loading', []],
    ])
  })

  it('highlights the first enabled row until the user picks another that is still listed', () => {
    const rows = [group('g', [action('Off', { disabled: true }), action('First'), action('Second')])]
    expect(highlightedCommandId(rows, null)).toBe('First')
    expect(highlightedCommandId(rows, 'Second')).toBe('Second')
    expect(highlightedCommandId(rows, 'Gone')).toBe('First')
    expect(highlightedCommandId([group('late', [action('Newer')]), ...rows], null)).toBe('Newer')
    expect(highlightedCommandId([], null)).toBe('')
  })

  it('keeps the leading action first when results arrive for the same query', () => {
    const before = visiblePaletteGroups(groups, 'theme')
    const lead = leadingActionId(before, 'theme')
    const late = group('sessions', [action('Theme flickers')], { kind: 'results', matched: true })
    const after = visiblePaletteGroups([...groups, late], 'theme')
    expect(after[0]?.id).toBe('sessions')
    expect(groupsLedBy(after, lead).map(item => item.id)).toEqual(['app', 'sessions', 'theme'])
    expect(leadingActionId(after, 'theme')).toBeNull()
    expect(leadingActionId(groups, '')).toBeNull()
  })

  it('lets results overtake an action hidden until typing or matched only by a hidden keyword', () => {
    const pane = group('panes', [action('Agent defaults')], { searchOnly: true })
    const diff = group('chat', [action('Open diff', { keywords: ['review'] })])
    expect(leadingActionId(visiblePaletteGroups([pane], 'agent'), 'agent')).toBeNull()
    expect(leadingActionId(visiblePaletteGroups([diff], 'review'), 'review')).toBeNull()
    expect(leadingActionId(visiblePaletteGroups([diff], 'diff'), 'diff')).toBe('Open diff')
  })

  it('ranks a group hidden until typing behind an everyday command, unless it matches exactly', () => {
    const panes = group('panes', [action('Skills detection'), action('Export')], { searchOnly: true })
    const sections = group('sections', [action('Coach & Skills'), action('Export data')])
    expect(visiblePaletteGroups([panes, sections], 'skills')[0]?.id).toBe('sections')
    expect(visiblePaletteGroups([panes, sections], 'export')[0]?.id).toBe('panes')
  })

  it('bounds each group while searching', () => {
    const many = group(
      'many',
      Array.from({ length: 30 }, (_, index) => action(`Chat ${index}`)),
    )
    expect(visiblePaletteGroups([many], 'chat')[0]?.commands).toHaveLength(PALETTE_GROUP_LIMIT)
    expect(visiblePaletteGroups([many], '')[0]?.commands).toHaveLength(30)
    expect(visiblePaletteGroups([{ ...many, matched: true }], 'chat')[0]?.commands).toHaveLength(30)
  })
})

describe('command palette shortcut', () => {
  const terminal = { closest: (selector: string) => (selector === '[data-terminal-owner]' ? {} : null) }

  it('opens anywhere but over a dialog or in a terminal, and always closes', () => {
    expect(shouldTogglePalette({ paletteOpen: false, modalOpen: false, target: null })).toBe(true)
    expect(shouldTogglePalette({ paletteOpen: false, modalOpen: true, target: null })).toBe(false)
    expect(shouldTogglePalette({ paletteOpen: false, modalOpen: false, target: terminal })).toBe(false)
    expect(shouldTogglePalette({ paletteOpen: true, modalOpen: true, target: null })).toBe(true)
  })
})
