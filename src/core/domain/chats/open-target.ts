/**
 * Where a chat opened by another chat's agent (`chat_open`) runs: its Project, and the connection, model and effort
 * of its first Run. Every choice is optional and defaults to the opener's. A named choice is checked against what the
 * connection catalog reports, and a refusal lists the valid values so the agent can correct its call (ADR 0057).
 */

/** Valid values a refusal names at most; the rest are counted. */
export const OPEN_TARGET_LISTED_MAX = 20

export interface OpenTargetProject {
  readonly id: string
  readonly name: string
  readonly isScratch?: boolean | undefined
  readonly isCoach?: boolean | undefined
  readonly archivedAt?: string | null | undefined
}

export interface OpenTargetModel {
  readonly id: string
  readonly label: string
  readonly modes?: ReadonlyArray<{ readonly id: string; readonly label: string }> | undefined
}

export interface OpenTargetConnection {
  readonly id: string
  readonly label: string
  readonly driverId: string
  /** The models its cached catalog lists. Absent or empty when the connection has not been inspected. */
  readonly models?: ReadonlyArray<OpenTargetModel> | undefined
}

/** The opener's own Run, which every omitted choice inherits. */
export interface OpenerRunTarget {
  readonly connectionId: string
  readonly driverId: string
  readonly modelId: string | null
  readonly modeId: string | null
}

export interface OpenTargetRequest {
  readonly connection?: string | undefined
  readonly model?: string | undefined
  readonly effort?: string | undefined
}

export type OpenTargetRefusalCode =
  'project-unavailable' | 'connection-unavailable' | 'model-unavailable' | 'effort-unavailable'

export interface OpenTargetRefusal {
  readonly outcome: 'refused'
  readonly code: OpenTargetRefusalCode
  readonly message: string
}

export type ProjectResolution =
  | { readonly outcome: 'resolved'; readonly project: OpenTargetProject; readonly sameAsOpener: boolean }
  | OpenTargetRefusal

export type RunTargetResolution =
  | {
      readonly outcome: 'resolved'
      readonly connectionId: string
      readonly driverId: string
      readonly modelId: string | null
      readonly modeId: string | null
    }
  | OpenTargetRefusal

/** The display name of the internal Project that holds chats without a Project. */
export const NO_PROJECT_NAME = 'No project'

const fold = (value: string) => value.trim().toLowerCase()

/** "a, b and 3 more": a bounded list of valid values for a refusal message. */
export function listValues(values: ReadonlyArray<string>): string {
  if (values.length === 0) return 'none'
  const shown = values.slice(0, OPEN_TARGET_LISTED_MAX)
  const more = values.length - shown.length
  return more > 0 ? `${shown.join(', ')} and ${more} more` : shown.join(', ')
}

const refuse = (code: OpenTargetRefusalCode, message: string): OpenTargetRefusal => ({
  outcome: 'refused',
  code,
  message,
})

const projectName = (project: OpenTargetProject) => (project.isScratch ? NO_PROJECT_NAME : project.name)

/**
 * The Project a request names, by id or by name (case-insensitive), or the opener's when it names none. The Coach
 * project is never a target; an archived Project is refused with its own reason.
 */
export function resolveOpenTargetProject(input: {
  readonly projects: ReadonlyArray<OpenTargetProject>
  readonly openerProjectId: string
  readonly requested?: string | undefined
}): ProjectResolution {
  const candidates = input.projects.filter(project => !project.isCoach)
  const requested = input.requested?.trim()
  const usable = candidates.filter(project => !project.archivedAt)
  const valid = () => listValues(usable.map(project => `${projectName(project)} (${project.id})`))
  if (!requested) {
    const own = candidates.find(project => project.id === input.openerProjectId)
    if (!own || own.archivedAt)
      return refuse('project-unavailable', `This chat's project is not available. Name one of: ${valid()}.`)
    return { outcome: 'resolved', project: own, sameAsOpener: true }
  }
  const byId = candidates.find(project => project.id === requested)
  const byName = byId ? [byId] : candidates.filter(project => fold(projectName(project)) === fold(requested))
  if (byName.length > 1)
    return refuse(
      'project-unavailable',
      `More than one project is named "${requested}". Pass its id: ${listValues(byName.map(project => project.id))}.`,
    )
  const project = byName[0]
  if (!project) return refuse('project-unavailable', `No project "${requested}". Valid projects: ${valid()}.`)
  if (project.archivedAt)
    return refuse(
      'project-unavailable',
      `The project "${projectName(project)}" is archived. Valid projects: ${valid()}.`,
    )
  return { outcome: 'resolved', project, sameAsOpener: project.id === input.openerProjectId }
}

const findConnection = (connections: ReadonlyArray<OpenTargetConnection>, requested: string) => {
  const exact = connections.find(connection => connection.id === requested)
  if (exact) return [exact]
  const named = connections.filter(connection => fold(connection.label) === fold(requested))
  if (named.length > 0) return named
  return connections.filter(connection => fold(connection.driverId) === fold(requested))
}

const findById = <T extends { readonly id: string; readonly label: string }>(
  items: ReadonlyArray<T>,
  requested: string,
): T | undefined =>
  items.find(item => item.id === requested) ??
  items.find(item => fold(item.id) === fold(requested)) ??
  items.find(item => fold(item.label) === fold(requested))

/**
 * The connection, model and effort of an opened chat's first Run. An omitted connection is the opener's; an omitted
 * model is the opener's when the connection is, otherwise the connection's default; an omitted effort is the opener's
 * when the model is too. A connection whose catalog is unknown takes any named model and effort as given, as the
 * composer does before a connection is inspected.
 */
export function resolveOpenTargetRun(input: {
  readonly connections: ReadonlyArray<OpenTargetConnection>
  readonly opener: OpenerRunTarget
  readonly requested?: OpenTargetRequest | undefined
}): RunTargetResolution {
  const requested = input.requested ?? {}
  const connections = input.connections
  const validConnections = () => listValues(connections.map(connection => `${connection.id} (${connection.label})`))
  let connection: OpenTargetConnection | undefined
  if (requested.connection !== undefined) {
    const found = findConnection(connections, requested.connection)
    if (found.length > 1)
      return refuse(
        'connection-unavailable',
        `More than one connection matches "${requested.connection}". Pass its id: ${listValues(found.map(item => item.id))}.`,
      )
    connection = found[0]
    if (!connection)
      return refuse(
        'connection-unavailable',
        `No connection "${requested.connection}". Valid connections: ${validConnections()}.`,
      )
  } else {
    connection = connections.find(item => item.id === input.opener.connectionId)
    if (!connection)
      return refuse(
        'connection-unavailable',
        `This chat's connection is no longer available. Valid connections: ${validConnections()}.`,
      )
  }
  const sameConnection = connection.id === input.opener.connectionId
  const catalog = connection.models ?? []
  const known = catalog.length > 0

  let modelId: string | null
  let listed: OpenTargetModel | undefined
  if (requested.model !== undefined) {
    listed = known ? findById(catalog, requested.model) : undefined
    if (known && !listed)
      return refuse(
        'model-unavailable',
        `${connection.label} has no model "${requested.model}". Valid models: ${listValues(catalog.map(model => model.id))}. Call chat_capabilities with search to find more.`,
      )
    modelId = listed?.id ?? requested.model
  } else {
    modelId = sameConnection ? input.opener.modelId : null
    listed = modelId === null ? undefined : catalog.find(model => model.id === modelId)
  }

  let modeId: string | null
  if (requested.effort !== undefined) {
    const modes = listed?.modes ?? []
    if (listed && modes.length === 0)
      return refuse('effort-unavailable', `${listed.label} offers no effort levels. Omit effort.`)
    const mode = listed ? findById(modes, requested.effort) : undefined
    if (listed && !mode)
      return refuse(
        'effort-unavailable',
        `${listed.label} has no effort "${requested.effort}". Valid efforts: ${listValues(modes.map(item => item.id))}.`,
      )
    modeId = mode?.id ?? requested.effort
  } else {
    modeId = sameConnection && modelId === input.opener.modelId ? input.opener.modeId : null
  }
  return { outcome: 'resolved', connectionId: connection.id, driverId: connection.driverId, modelId, modeId }
}
