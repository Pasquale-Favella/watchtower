import { HarnessIcon } from '@/renderer/features/harnesses/public.js'
import { remoteData } from '@/renderer/platform/lib/remote.js'

import { useWorkspaceConnectionCatalog, useWorkspaceConnections } from '../connections/connection-hooks.js'
import { PromptReferenceChip } from './PromptReferenceChip.js'

/**
 * A `model:<connectionId>/<modelId>` mention: the Harness mark and the model's catalog label. It names a model for the
 * agent, such as a delegation target, and never changes the Conversation's own model. A connection that is no longer
 * detected shows the mention as written.
 */
export function PromptModelChip({
  connectionId,
  modelId,
  source,
}: {
  readonly connectionId: string
  readonly modelId: string
  readonly source: string
}): React.JSX.Element {
  const connection = remoteData(useWorkspaceConnections())?.items.find(item => item.connectionId === connectionId)
  const catalog = useWorkspaceConnectionCatalog(connectionId)
  if (!connection) return <span>{source}</span>
  const label =
    remoteData(catalog.inspection)?.capabilities.models.items.find(model => model.id === modelId)?.label ?? modelId
  return (
    <PromptReferenceChip
      kind="model"
      label={label}
      title={`${label} on ${connection.label} (${source.trim()})`}
      icon={<HarnessIcon kind={connection.harnessKind} />}
    />
  )
}
