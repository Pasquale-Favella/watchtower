import type { CoachHarnessRow } from '@watchtower/shared/schemas/agents'
import type { WorkspaceConnectionInspection } from '@watchtower/shared/schemas/workspace-connections'

import { type Remote, remoteData } from '@/renderer/platform/lib/remote.js'

export interface EffortChoice {
  readonly id: string
  readonly label: string
  readonly description?: string | undefined
}

export interface ModelChoice {
  readonly id: string
  readonly label: string
  /** What the model is for, shown under its name. */
  readonly description?: string | undefined
  /** Effort choices this model offers. Absent when the agent declares none for it. */
  readonly modes?: readonly EffortChoice[] | undefined
  /** Added by the user in Settings > Providers. Carries no capabilities of its own. */
  readonly isCustom?: boolean | undefined
  /** Starred in Settings > Providers or in the picker. */
  readonly isFavorite?: boolean | undefined
  /** Hidden in Settings > Providers but still shown because it is the current selection. */
  readonly isHidden?: boolean | undefined
}

export function modelDisplayName(modelId: string | null, models: readonly ModelChoice[]): string {
  return modelId ? (models.find(model => model.id === modelId)?.label ?? modelId) : 'Default model'
}

/** What the picker can list for one connection. `session` lists only models observed in a native session. */
export type CatalogView =
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed' }
  | { readonly kind: 'listed'; readonly models: readonly ModelChoice[] }
  | { readonly kind: 'session'; readonly models: readonly ModelChoice[] }

/** The inspection of one connection as the picker reads it: a refresh keeps the last facts, a failed one as stale. */
export type ConnectionInspectionRemote = Remote<WorkspaceConnectionInspection>

/** One connection's inspection, and whether an inspection of it is running (its first one, a refresh or a retry). */
export interface ConnectionReading {
  readonly inspection: ConnectionInspectionRemote
  readonly pending: boolean
}

/**
 * A caller-held inspection (one carrying session facts) shown in place of the connection's own: the own read still
 * says whether a refresh runs, and its failure reads as a failed refresh behind the caller's facts.
 */
export function withCallerInspection(
  own: ConnectionInspectionRemote,
  inspection: WorkspaceConnectionInspection | null,
): ConnectionInspectionRemote {
  if (inspection === null) return own
  if (own._tag === 'Ready') return { ...own, data: inspection }
  return { _tag: 'Ready', data: inspection, refreshing: false, staleError: own._tag === 'Failed' ? own.error : null }
}

export interface CatalogInput {
  readonly inspection: ConnectionInspectionRemote
  /** Models observed from the Conversation's native session, when the parent has them. */
  readonly sessionModels?: readonly ModelChoice[] | undefined
}

/** A connection-scoped list is authoritative. Session-scoped or unknown catalogs list only observed models. */
export function catalogView(input: CatalogInput): CatalogView {
  const observed = input.sessionModels ?? []
  const inspection = remoteData(input.inspection)
  if (inspection) {
    const { models } = inspection.capabilities
    if (models.state === 'connection-scoped') return { kind: 'listed', models: models.items }
    if (observed.length > 0) return { kind: 'session', models: observed }
    return { kind: 'session', models: models.state === 'session-scoped' ? models.items : [] }
  }
  if (observed.length > 0) return { kind: 'session', models: observed }
  return { kind: input.inspection._tag === 'Failed' ? 'failed' : 'loading' }
}

/** Models a selection can be checked against, or null while the catalog is unknown. */
export function knownModels(view: CatalogView): readonly ModelChoice[] | null {
  if (view.kind === 'listed') return view.models
  if (view.kind === 'session' && view.models.length > 0) return view.models
  return null
}

/** Connection-level effort choices, or null when the agent has not declared any. */
export function connectionEffort(inspection: WorkspaceConnectionInspection | null): readonly EffortChoice[] | null {
  if (!inspection) return null
  const { modes } = inspection.capabilities
  if (modes.state === 'connection-scoped') return modes.items
  return modes.state === 'session-scoped' && modes.items.length > 0 ? modes.items : null
}

/**
 * Effort choices for the model, or the connection-level choices when no model is picked. Null when unknown.
 * A known model with no declared effort choices offers none.
 */
export function effortFor(input: {
  readonly models: readonly ModelChoice[] | null
  readonly connectionEffort: readonly EffortChoice[] | null
  readonly modelId: string
}): readonly EffortChoice[] | null {
  if (!input.modelId) return input.connectionEffort
  const model = input.models?.find(candidate => candidate.id === input.modelId)
  if (!model) return null
  return model.modes ?? input.connectionEffort ?? []
}

const REASONING_LEVELS = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'thinking'])

/** "Effort" for reasoning levels (Claude, Codex, OpenCode); "Mode" for agent-defined session modes. */
export function effortTitleFor(options: readonly EffortChoice[] | null): 'Effort' | 'Mode' {
  return !options?.length || options.every(option => REASONING_LEVELS.has(option.id.toLowerCase())) ? 'Effort' : 'Mode'
}

/** Rail status from the picker's own inspection state. Detection alone reports the agent as ready. A
 *  signed-out agent is unavailable; an agent whose sign-in could not be verified, or whose last refresh failed, needs
 *  attention. */
export function connectionStatus(reading: ConnectionReading): CoachHarnessRow['status'] {
  const inspection = remoteData(reading.inspection)
  if (reading.pending && !inspection) return 'pending'
  if (reading.inspection._tag === 'Failed') return 'error'
  if (!inspection) return 'ready'
  if (inspection.authentication === 'unauthenticated') return 'error'
  if (inspection.statusMessage || inspection.protocol.state !== 'initialized') return 'warning'
  return reading.inspection._tag === 'Ready' && reading.inspection.staleError !== null ? 'warning' : 'ready'
}

/** What the rail and model list say about an agent: its account when signed in, otherwise what to do. A failed refresh
 *  keeps the last facts and says so. */
export function connectionDetail(reading: ConnectionReading): string | null {
  const inspection = remoteData(reading.inspection)
  if (reading.pending && !inspection) return 'Checking…'
  if (reading.inspection._tag === 'Failed') return 'Could not be checked. Try again.'
  if (!inspection) return null
  if (reading.inspection._tag === 'Ready' && reading.inspection.staleError !== null)
    return `Refresh failed: ${reading.inspection.staleError.message}`
  if (inspection.statusMessage) return inspection.statusMessage
  const account = [inspection.account?.label, inspection.account?.email].filter(Boolean).join(' · ')
  return account || null
}
