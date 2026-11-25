import type { HarnessSettingsView } from '@/shared/schemas/harness-settings.js'
import type { WorkspaceConnection } from '@/shared/schemas/workspace-connections.js'

export interface ConnectionIdentity {
  readonly label: string
  /** `#rrggbb` chosen in Settings > Providers, or null for the default look. */
  readonly accentColor: string | null
}

/** The name and accent a connection shows: the user's choices for its Harness kind, else its detected label. */
export function connectionIdentity(
  settings: HarnessSettingsView | null,
  connection: Pick<WorkspaceConnection, 'label' | 'harnessKind'>,
): ConnectionIdentity {
  // The kind's default instance (ADR 0049: its id equals the kind).
  const instances = settings?.instances ?? {}
  const entry = Object.hasOwn(instances, connection.harnessKind) ? instances[connection.harnessKind] : undefined
  return { label: entry?.displayName ?? connection.label, accentColor: entry?.accentColor ?? null }
}
