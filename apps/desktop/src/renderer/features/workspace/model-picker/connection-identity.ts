import type { HarnessSettingsView } from '@watchtower/shared/schemas/harness-settings'
import type { WorkspaceConnection } from '@watchtower/shared/schemas/workspace-connections'

export interface ConnectionIdentity {
  readonly label: string
  /** `#rrggbb` chosen in Settings > Providers, or null for the default look. */
  readonly accentColor: string | null
}

/** The Harness Instance a connection runs: its own id, or the kind's default instance (ADR 0049: its id equals the
 *  kind) for a connection that names none. Two instances of one driver therefore never share settings. */
export function connectionInstanceId(connection: Pick<WorkspaceConnection, 'harnessKind' | 'instanceId'>): string {
  return connection.instanceId ?? connection.harnessKind
}

/** The connection that runs one Harness Instance, or null when none is detected for it (disabled, not installed). */
export function connectionForInstance<C extends Pick<WorkspaceConnection, 'harnessKind' | 'instanceId'>>(
  connections: readonly C[] | null,
  instanceId: string,
): C | null {
  return connections?.find(connection => connectionInstanceId(connection) === instanceId) ?? null
}

/** The name and accent a connection shows: the user's choices for its Harness Instance, else its detected label. */
export function connectionIdentity(
  settings: HarnessSettingsView | null,
  connection: Pick<WorkspaceConnection, 'label' | 'harnessKind' | 'instanceId'>,
): ConnectionIdentity {
  const instances = settings?.instances ?? {}
  const instanceId = connectionInstanceId(connection)
  const entry = Object.hasOwn(instances, instanceId) ? instances[instanceId] : undefined
  return { label: entry?.displayName ?? connection.label, accentColor: entry?.accentColor ?? null }
}
