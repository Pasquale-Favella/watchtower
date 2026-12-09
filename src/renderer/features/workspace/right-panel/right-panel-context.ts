import { createContext, use } from 'react'

import type { RightPanelSurface } from './right-panel-state.js'
import type { RightPanelSurfaceRegistry } from './surface-registry.js'
import type { RightPanelControls } from './use-right-panel.js'

export interface RightPanelContextValue {
  readonly controls: RightPanelControls
  readonly registry: RightPanelSurfaceRegistry
  /** Prefix for the ids that tie each tab to its panel. */
  readonly idPrefix: string
  /** Surfaces shown at least once; they stay mounted while hidden. */
  readonly mounted: ReadonlySet<RightPanelSurface>
  /** Confirms, releases and removes the tabs, then activates `activate` when every close went through. */
  readonly close: (surfaces: ReadonlyArray<RightPanelSurface>, activate?: RightPanelSurface) => void
}

export const RightPanelContext = createContext<RightPanelContextValue | null>(null)

export function useRightPanelContext(): RightPanelContextValue {
  const context = use(RightPanelContext)
  if (!context) throw new Error('Right panel parts must be rendered inside RightPanel.Root.')
  return context
}

export function surfaceTabId(idPrefix: string, surface: RightPanelSurface): string {
  return `${idPrefix}-tab-${encodeURIComponent(surface)}`
}

export function surfacePanelId(idPrefix: string, surface: RightPanelSurface): string {
  return `${idPrefix}-panel-${encodeURIComponent(surface)}`
}
