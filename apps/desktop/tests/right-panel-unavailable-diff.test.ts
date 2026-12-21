import { describe, expect, it } from 'vitest'

import type { RightPanelPreference } from '../src/renderer/features/workspace/right-panel/right-panel-state.js'
import { withoutDiffSurface } from '../src/renderer/features/workspace/right-panel/use-right-panel.js'

const preference = (overrides: Partial<RightPanelPreference>): RightPanelPreference => ({
  open: true,
  surfaces: [],
  active: null,
  maximized: false,
  ...overrides,
})

describe('panel without a Diff', () => {
  it('leaves a panel with no Diff tab untouched', () => {
    const shown = preference({ surfaces: ['files'], active: 'files' })
    expect(withoutDiffSurface(shown)).toBe(shown)
  })

  it('hides the Diff tab and activates the tab that took its place', () => {
    expect(withoutDiffSurface(preference({ surfaces: ['files', 'diff', 'file:a.ts'], active: 'diff' }))).toEqual(
      preference({ surfaces: ['files', 'file:a.ts'], active: 'file:a.ts' }),
    )
  })

  it('keeps the panel open with no tab when the Diff was the only one', () => {
    expect(withoutDiffSurface(preference({ surfaces: ['diff'], active: 'diff', maximized: true }))).toEqual(
      preference({ surfaces: [], active: null, maximized: true }),
    )
  })
})
