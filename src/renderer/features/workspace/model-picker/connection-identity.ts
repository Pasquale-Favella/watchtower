import type { HarnessKindSettingsView, HarnessSettingsView } from '@/shared/schemas/harness-settings.js'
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
  const entries: Partial<Record<string, HarnessKindSettingsView>> = settings?.harnesses ?? {}
  const entry = entries[connection.harnessKind]
  return { label: entry?.displayName ?? connection.label, accentColor: entry?.accentColor ?? null }
}
