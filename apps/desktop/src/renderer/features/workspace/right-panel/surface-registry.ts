import type { LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'

import { type RightPanelSurface, type RightPanelSurfaceKind, surfaceKind, surfaceLabel } from './right-panel-state.js'

export interface RightPanelSurfaceLauncher {
  readonly label: string
  /** Tooltip; says why the entry is disabled when `onAdd` is undefined. */
  readonly hint: string
  readonly onAdd: (() => void) | undefined
}

/** Adding a surface is one definition, built by a `use*Surface` hook, plus one entry in the panel host. */
export interface RightPanelSurfaceDefinition {
  /** A kind belongs to one definition; the first one listed wins. */
  readonly kinds: ReadonlyArray<RightPanelSurfaceKind>
  readonly icon: LucideIcon
  /** Leaving it out keeps the surface off the launcher, as for file tabs or a Diff the checkout cannot show. */
  readonly launcher?: RightPanelSurfaceLauncher | undefined
  readonly title?: ((surface: RightPanelSurface) => string) | undefined
  /** Replaces the tab's text, for a title with live status. */
  readonly tabLabel?: ((surface: RightPanelSurface, title: string) => ReactNode) | undefined
  readonly tabAccessibleName?: ((surface: RightPanelSurface, title: string) => string | undefined) | undefined
  /** Placed first in the tab's context menu. */
  readonly menuItems?: ((surface: RightPanelSurface) => ReactNode) | undefined
  /** May refuse a requested close before anything is released. Hiding the panel never calls it. */
  readonly beforeClose?: ((surface: RightPanelSurface) => boolean | Promise<boolean>) | undefined
  /** Runs once every requested close is confirmed, before the tab is removed. */
  readonly release?: ((surface: RightPanelSurface) => void | Promise<void>) | undefined
  /** A visited tab stays mounted while hidden so terminals, browser views and devices keep their state. */
  readonly render: (surface: RightPanelSurface, visible: boolean) => ReactNode
  /** Rendered once beside the panel, such as a confirmation dialog the close flow opens. */
  readonly overlay?: ReactNode
}

export interface RightPanelLauncherEntry extends RightPanelSurfaceLauncher {
  readonly kind: RightPanelSurfaceKind
  readonly icon: LucideIcon
}

export interface RightPanelSurfaceRegistry {
  readonly definitions: ReadonlyArray<RightPanelSurfaceDefinition>
  readonly definitionFor: (surface: RightPanelSurface) => RightPanelSurfaceDefinition | undefined
}

export function createSurfaceRegistry(
  definitions: ReadonlyArray<RightPanelSurfaceDefinition>,
): RightPanelSurfaceRegistry {
  const byKind = new Map<RightPanelSurfaceKind, RightPanelSurfaceDefinition>()
  for (const definition of definitions) {
    for (const kind of definition.kinds) if (!byKind.has(kind)) byKind.set(kind, definition)
  }
  return { definitions, definitionFor: surface => byKind.get(surfaceKind(surface)) }
}

export function surfaceTitle(registry: RightPanelSurfaceRegistry, surface: RightPanelSurface): string {
  return registry.definitionFor(surface)?.title?.(surface) ?? surfaceLabel(surface)
}

export function launcherEntries(registry: RightPanelSurfaceRegistry): ReadonlyArray<RightPanelLauncherEntry> {
  return registry.definitions.flatMap(definition => {
    const [kind] = definition.kinds
    return definition.launcher && kind ? [{ ...definition.launcher, kind, icon: definition.icon }] : []
  })
}

/** Without a definition or a `beforeClose`, closes without asking. */
export async function confirmSurfaceClose(
  registry: RightPanelSurfaceRegistry,
  surface: RightPanelSurface,
): Promise<boolean> {
  return (await registry.definitionFor(surface)?.beforeClose?.(surface)) ?? true
}

export async function releaseSurface(registry: RightPanelSurfaceRegistry, surface: RightPanelSurface): Promise<void> {
  await registry.definitionFor(surface)?.release?.(surface)
}
