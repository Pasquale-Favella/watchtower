import { effortLevelsOf } from '@watchtower/shared/agent-efforts'
import type { CoachHarnessRow } from '@watchtower/shared/schemas/agents'
import type { AgentConfigOption } from '@watchtower/shared/schemas/execution'
import type { WorkspaceConnectionInspection } from '@watchtower/shared/schemas/workspace-connections'

import { type Remote, remoteData } from '@/renderer/platform/lib/remote.js'

export const isEffortConfigOption = (option: AgentConfigOption): boolean => option.category === 'thought_level'
export const isModeConfigOption = (option: AgentConfigOption): boolean => option.category === 'mode'

export interface EffortChoice {
  readonly id: string
  readonly label: string
  readonly description?: string | undefined
}

export interface ModelChoice {
  readonly id: string
  readonly label: string
  /** Shown under the model name. */
  readonly description?: string | undefined
  /** The model's effort levels: empty when it has none, absent when the agent did not say. */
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

/** `session` lists only models observed in a native session. */
export type CatalogView =
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed' }
  | { readonly kind: 'listed'; readonly models: readonly ModelChoice[] }
  | { readonly kind: 'session'; readonly models: readonly ModelChoice[] }

export type ConnectionInspectionRemote = Remote<WorkspaceConnectionInspection>

/** `pending` covers the first inspection, a refresh or a retry. */
export interface ConnectionReading {
  readonly inspection: ConnectionInspectionRemote
  readonly pending: boolean
}

/**
 * The caller's inspection can carry session facts, so it is shown. The own read still says whether a refresh runs, and
 * its failure reads as a failed refresh behind the caller's facts.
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
  /** Observed from the Conversation's native session, when the parent has them. */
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

/** Null while the catalog is unknown. */
export function knownModels(view: CatalogView): readonly ModelChoice[] | null {
  if (view.kind === 'listed') return view.models
  if (view.kind === 'session' && view.models.length > 0) return view.models
  return null
}

/** Null when the agent has not declared any. */
export function connectionEffort(inspection: WorkspaceConnectionInspection | null): readonly EffortChoice[] | null {
  if (!inspection) return null
  const { modes } = inspection.capabilities
  if (modes.state === 'connection-scoped') return modes.items
  return modes.state === 'session-scoped' && modes.items.length > 0 ? modes.items : null
}

/** Without a picked model, the connection-level choices. Null when unknown. */
export function effortFor(input: {
  readonly models: readonly ModelChoice[] | null
  readonly connectionEffort: readonly EffortChoice[] | null
  readonly modelId: string
}): readonly EffortChoice[] | null {
  if (!input.modelId) return input.connectionEffort
  return effortLevelsOf(input.models?.find(candidate => candidate.id === input.modelId))
}

/** An agent without an effort of its own reports its session modes as the connection-level choices. */
export function effortTitleFor(modelId: string, options: readonly AgentConfigOption[]): 'Effort' | 'Mode' {
  const sessionModes = options.some(isModeConfigOption) && !options.some(isEffortConfigOption)
  return !modelId && sessionModes ? 'Mode' : 'Effort'
}

/** Detection alone reports the agent as ready. An unverified sign-in or a failed refresh needs attention. */
export function connectionStatus(reading: ConnectionReading): CoachHarnessRow['status'] {
  const inspection = remoteData(reading.inspection)
  if (reading.pending && !inspection) return 'pending'
  if (reading.inspection._tag === 'Failed') return 'error'
  if (!inspection) return 'ready'
  if (inspection.authentication === 'unauthenticated') return 'error'
  if (inspection.statusMessage || inspection.protocol.state !== 'initialized') return 'warning'
  return reading.inspection._tag === 'Ready' && reading.inspection.staleError !== null ? 'warning' : 'ready'
}

/** A failed refresh keeps the last facts and says so. */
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
