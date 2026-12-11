import { MessagesSquare } from 'lucide-react'

import { HarnessIcon } from '@/renderer/features/harnesses/public.js'
import { remoteData } from '@/renderer/platform/lib/remote.js'

import { useWorkspaceConnections } from '../connections/connection-hooks.js'
import { WorkspaceFileIcon } from '../file-icons/WorkspaceFileIcon.js'
import type { PromptMenuItem } from './prompt-search.js'

type Props = {
  readonly item: PromptMenuItem
}

/** The Harness of a `model:<connectionId>/<modelId>` row, read from the detected connections. */
function ModelRowIcon({ path }: { readonly path: string | undefined }): React.JSX.Element {
  const connectionId = /^model:([^/]+)\//.exec(path ?? '')?.[1]
  const harnessKind = remoteData(useWorkspaceConnections())?.items.find(
    item => item.connectionId === connectionId,
  )?.harnessKind
  return <HarnessIcon kind={harnessKind ?? ''} className="text-muted-foreground size-4 shrink-0" />
}

export function PromptMentionResult({ item }: Props): React.JSX.Element {
  return (
    <>
      {item.category === 'file' ? (
        <WorkspaceFileIcon path={item.path ?? item.label} />
      ) : item.category === 'conversation' ? (
        <MessagesSquare aria-hidden="true" className="text-muted-foreground size-4 shrink-0" />
      ) : (
        <ModelRowIcon path={item.path} />
      )}
      <span className="flex min-w-0 flex-1 items-center gap-2">
        <span className="max-w-[45%] min-w-0 shrink-0 truncate font-sans text-xs font-medium">{item.label}</span>
        <span className="text-muted-foreground min-w-0 flex-1 truncate text-left text-xs">{item.description}</span>
      </span>
    </>
  )
}
