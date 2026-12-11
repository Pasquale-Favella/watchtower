import type { LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'

import { type RightPanelSurface, type RightPanelSurfaceKind, surfaceKind, surfaceLabel } from './right-panel-state.js'

/** An entry in the panel's launcher and add-tab menu. */
export interface RightPanelSurfaceLauncher {
  readonly label: string
  /** Shown as a tooltip; says why the entry is disabled when `onAdd` is undefined. */
  readonly hint: string
  readonly onAdd: (() => void) | undefined
}

/**
 * Everything the right panel needs to show one kind of surface. Each feature builds its definition with a
 * `use*Surface` hook next to its own code, and the panel host lists those definitions: adding a surface is one file
 * plus one entry in that list.
 */
export interface RightPanelSurfaceDefinition {
  /** The kinds this definition owns. A kind belongs to one definition; the first one listed wins. */
  readonly kinds: ReadonlyArray<RightPanelSurfaceKind>
  readonly icon: LucideIcon
  /** Leaving it out keeps the surface off the launcher, as for file tabs or a Diff the checkout cannot show. */
  readonly launcher?: RightPanelSurfaceLauncher | undefined
  /** The tab title. Defaults to the surface's label. */
  readonly title?: ((surface: RightPanelSurface) => string) | undefined
  /** Replaces the tab's text, for a title with live status. */
  readonly tabLabel?: ((surface: RightPanelSurface, title: string) => ReactNode) | undefined
  readonly tabAccessibleName?: ((surface: RightPanelSurface, title: string) => string | undefined) | undefined
  /** Items placed first in the tab's context menu. */
  readonly menuItems?: ((surface: RightPanelSurface) => ReactNode) | undefined
  /** May confirm or refuse a requested close before anything is released. Hiding the panel never calls it. */
  readonly beforeClose?: ((surface: RightPanelSurface) => boolean | Promise<boolean>) | undefined
  /** Releases the surface's resource once every requested close is confirmed, before its tab is removed. */
  readonly release?: ((surface: RightPanelSurface) => void | Promise<void>) | undefined
  /**
   * The tab's body. A visited tab stays mounted while hidden so terminals, browser views and devices keep their
   * state; `visible` tells it whether it is on screen.
   */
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

/** Launcher entries in the order the definitions were listed. */
export function launcherEntries(registry: RightPanelSurfaceRegistry): ReadonlyArray<RightPanelLauncherEntry> {
  return registry.definitions.flatMap(definition => {
    const [kind] = definition.kinds
    return definition.launcher && kind ? [{ ...definition.launcher, kind, icon: definition.icon }] : []
  })
}

/** A surface without a definition, or whose definition has no confirmation, closes without asking. */
export async function confirmSurfaceClose(
  registry: RightPanelSurfaceRegistry,
  surface: RightPanelSurface,
): Promise<boolean> {
  return (await registry.definitionFor(surface)?.beforeClose?.(surface)) ?? true
}

export async function releaseSurface(registry: RightPanelSurfaceRegistry, surface: RightPanelSurface): Promise<void> {
  await registry.definitionFor(surface)?.release?.(surface)
}
