import { scoreSearchWords } from '@watchtower/shared/search-ranking'
import type { ReactNode } from 'react'

interface PaletteCommandFields {
  /** Unique in the whole palette, so prefix it with its source, such as `workspace:new-chat`. */
  readonly id: string
  readonly label: string
  readonly icon?: ReactNode
  /** Muted text beside the label, also searched. */
  readonly detail?: string | undefined
  /** Searched but never shown. */
  readonly keywords?: readonly string[]
  /** Already formatted for this platform, as `displayShortcut` returns it. */
  readonly shortcut?: string | undefined
  /** Marks the current choice among alternatives. */
  readonly current?: boolean
  readonly disabled?: boolean
}

export interface PaletteAction extends PaletteCommandFields {
  /** Runs after the palette has closed. */
  readonly run: () => void
}

/** Opens a second list inside the palette. A search from the first list also finds these actions. */
export interface PalettePage extends PaletteCommandFields {
  readonly placeholder: string
  readonly groups: readonly PaletteGroup<PaletteAction>[]
}

export type PaletteCommand = PaletteAction | PalettePage

export interface PaletteGroup<Command extends PaletteCommand = PaletteCommand> {
  readonly id: string
  readonly heading: string
  readonly commands: readonly Command[]
  /** Results are things to open. A query that starts with `>` leaves them out. */
  readonly kind?: 'actions' | 'results'
  /** Hidden until the user types. */
  readonly searchOnly?: boolean
  /** The source already matched these against the query and bounded them, so they are ranked but never dropped. */
  readonly matched?: boolean
  /** One line under the commands, for a read that is loading or failed. */
  readonly status?: string | undefined
}

/** Lower comes first while nothing is typed; a query orders the groups by their best match. */
export const PALETTE_ORDER = { results: 0, selection: 10, vertical: 20, app: 30 } as const

export interface PaletteContribution {
  readonly order: number
  readonly groups: readonly PaletteGroup[]
}

export const PALETTE_ACTIONS_PREFIX = '>'
export const PALETTE_GROUP_LIMIT = 8
/** Puts a group hidden until the user types behind an equally good match among the everyday commands. */
const SEARCH_ONLY_PENALTY = 20

export function isPalettePage(command: PaletteCommand): command is PalettePage {
  return 'groups' in command
}

export function parsePaletteQuery(input: string): { readonly text: string; readonly actionsOnly: boolean } {
  const actionsOnly = input.startsWith(PALETTE_ACTIONS_PREFIX)
  return { text: (actionsOnly ? input.slice(PALETTE_ACTIONS_PREFIX.length) : input).trim(), actionsOnly }
}

export function orderedPaletteGroups(contributions: Iterable<PaletteContribution>): PaletteGroup[] {
  return [...contributions].sort((left, right) => left.order - right.order).flatMap(({ groups }) => groups)
}

export function findPalettePage(groups: readonly PaletteGroup[], id: string | null): PalettePage | null {
  if (id === null) return null
  return groups.flatMap(group => group.commands.filter(isPalettePage)).find(page => page.id === id) ?? null
}

function commandScore(command: PaletteCommand, text: string): number | null {
  return scoreSearchWords([command.label, command.detail ?? '', ...(command.keywords ?? [])], text)
}

/** A page's actions join a search under the page's own label, right after the group that holds the page. */
function withPageActions(groups: readonly PaletteGroup[]): PaletteGroup[] {
  return groups.flatMap(group => [
    group,
    ...group.commands.filter(isPalettePage).map((page): PaletteGroup => ({
      id: page.id,
      heading: page.label,
      commands: page.groups.flatMap(({ commands }) =>
        commands.map(command => ({ ...command, keywords: [...(command.keywords ?? []), page.label] })),
      ),
    })),
  ])
}

/** What the palette lists for a query: ranked inside each group, the group with the best match first. */
export function visiblePaletteGroups(groups: readonly PaletteGroup[], input: string): PaletteGroup[] {
  const { text, actionsOnly } = parsePaletteQuery(input)
  const allowed = actionsOnly ? groups.filter(group => group.kind !== 'results') : groups
  if (!text)
    return allowed.filter(group => !group.searchOnly && (group.commands.length > 0 || group.status !== undefined))

  return withPageActions(allowed)
    .map(group => {
      const ranked = group.commands
        .map(command => ({ command, score: commandScore(command, text) }))
        .filter(({ score }) => score !== null || group.matched)
        .map(({ command, score }) => ({ command, score: score ?? Number.MAX_SAFE_INTEGER }))
        .sort((left, right) => left.score - right.score)
      return {
        group: {
          ...group,
          commands: ranked.slice(0, group.matched ? undefined : PALETTE_GROUP_LIMIT).map(({ command }) => command),
        },
        best:
          (ranked.find(({ command }) => !command.disabled)?.score ?? Number.MAX_SAFE_INTEGER) +
          (group.searchOnly ? SEARCH_ONLY_PENALTY : 0),
      }
    })
    .filter(({ group }) => group.commands.length > 0 || group.status !== undefined)
    .sort((left, right) => left.best - right.best)
    .map(({ group }) => group)
}

/**
 * The action a query leads with, or null when results may still overtake it: it is a result itself, it is hidden until
 * the user types, or its visible label does not match.
 */
export function leadingActionId(groups: readonly PaletteGroup[], input: string): string | null {
  const { text } = parsePaletteQuery(input)
  if (!text) return null
  const lead = groups.find(({ commands }) => commands.some(command => !command.disabled))
  if (!lead || lead.kind === 'results' || lead.searchOnly) return null
  const action = lead.commands.find(command => !command.disabled)
  return action && scoreSearchWords([action.label], text) !== null ? action.id : null
}

/** Keeps the group of the leading action first, so results that arrive later cannot take Enter from it. */
export function groupsLedBy(groups: readonly PaletteGroup[], leadId: string | null): readonly PaletteGroup[] {
  const lead = groups.find(({ commands }) => commands.some(command => command.id === leadId))
  return lead ? [lead, ...groups.filter(group => group !== lead)] : groups
}

/** The first row stays highlighted while results arrive above it, until the user picks another one. */
export function highlightedCommandId(groups: readonly PaletteGroup[], pickedId: string | null): string {
  const enabled = groups.flatMap(({ commands }) => commands.filter(command => !command.disabled))
  return (enabled.find(command => command.id === pickedId) ?? enabled[0])?.id ?? ''
}
