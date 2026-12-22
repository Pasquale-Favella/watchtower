import type { HarnessSettingsView } from '@watchtower/shared/schemas/harness-settings'
import type { WorkspaceConnection } from '@watchtower/shared/schemas/workspace-connections'

export interface ConnectionIdentity {
  readonly label: string
  /** `#rrggbb` chosen in Settings > Providers, or null for the default look. */
  readonly accentColor: string | null
}

/**
 * A connection that names no instance uses the kind's default one, whose id equals the kind (ADR 0049). Two instances
 * of one driver never share settings.
 */
export function connectionInstanceId(connection: Pick<WorkspaceConnection, 'harnessKind' | 'instanceId'>): string {
  return connection.instanceId ?? connection.harnessKind
}

/** Null when none is detected for it (disabled, not installed). */
export function connectionForInstance<C extends Pick<WorkspaceConnection, 'harnessKind' | 'instanceId'>>(
  connections: readonly C[] | null,
  instanceId: string,
): C | null {
  return connections?.find(connection => connectionInstanceId(connection) === instanceId) ?? null
}

/** The user's choices for its Harness Instance win over the detected label. */
export function connectionIdentity(
  settings: HarnessSettingsView | null,
  connection: Pick<WorkspaceConnection, 'label' | 'harnessKind' | 'instanceId'>,
): ConnectionIdentity {
  const instances = settings?.instances ?? {}
  const instanceId = connectionInstanceId(connection)
  const entry = Object.hasOwn(instances, instanceId) ? instances[instanceId] : undefined
  return { label: entry?.displayName ?? connection.label, accentColor: entry?.accentColor ?? null }
}
