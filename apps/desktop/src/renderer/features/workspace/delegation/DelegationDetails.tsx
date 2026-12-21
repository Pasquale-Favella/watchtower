import type { DelegationList, DelegationRecord } from '@watchtower/shared/schemas/delegation'
import type { ConversationId, ProjectId, TaskId, WorkspaceCheckout } from '@watchtower/shared/schemas/workspace'
import type { WorkspaceConnection } from '@watchtower/shared/schemas/workspace-connections'
import { ChevronRight, CircleStopIcon, CornerLeftUp, NetworkIcon } from 'lucide-react'
import { type ReactNode, useState } from 'react'

import { RemoteBoundary } from '@/renderer/components/blocks/RemoteBoundary'
import { LoadingRegion } from '@/renderer/components/blocks/skeletons'
import { Button } from '@/renderer/components/ui/button'
import { Skeleton } from '@/renderer/components/ui/skeleton'
import { TextTooltip } from '@/renderer/components/ui/tooltip'
import { useErrorToast } from '@/renderer/platform/lib/error-toast.js'
import { type Remote, remoteData, remoteMap } from '@/renderer/platform/lib/remote.js'
import { cn } from '@/renderer/platform/lib/utils'

import { useWorkspaceConnections } from '../connections/connection-hooks.js'
import { useWorkspaceProject } from '../hooks.js'
import { type ParentTaskLink, useParentTaskLink } from './chat-delegation-hooks.js'
import { delegationTally, delegationTallyLabel } from './delegation-status.js'
import { delegationView } from './delegation-view.js'
import { DelegationDetailsTooltip } from './DelegationTooltip.js'
import { groupDelegationDetails } from './details-view.js'
import { useCancelDelegation, useDelegations, useOpenDelegatedTask } from './hooks.js'
import { toneDotClass, toneTextClass } from './tone-classes.js'

interface DelegationRowProps {
  readonly record: DelegationRecord
  readonly connectionLabels: ReadonlyMap<string, string>
  readonly harnessKind: string
  readonly checkout: WorkspaceCheckout | undefined
  readonly stopPending: boolean
  readonly onOpen: (taskId: TaskId) => void
  readonly onStop: (record: DelegationRecord) => void
}

const rowClass = 'min-w-0 justify-start gap-2 px-1 text-left'

function DelegatedTaskRow({
  record,
  connectionLabels,
  harnessKind,
  checkout,
  stopPending,
  onOpen,
  onStop,
}: DelegationRowProps): React.JSX.Element {
  const view = delegationView(record, connectionLabels)

  return (
    <li className="flex min-w-0 items-center gap-1">
      <DelegationDetailsTooltip
        record={record}
        view={view}
        harnessKind={harnessKind}
        checkout={checkout}
        trigger={
          <Button
            type="button"
            variant="ghost"
            size="xs"
            aria-label={`Open delegated task ${record.title} · ${view.statusLabel}`}
            className={cn(rowClass, 'flex-1')}
            onClick={() => onOpen(record.childTaskId)}
          />
        }
      >
        <span aria-hidden="true" className={cn('size-1.5 shrink-0 rounded-full', toneDotClass[view.tone])} />
        <span className="min-w-0 flex-1 truncate">{record.title}</span>
        <span className={cn('shrink-0 text-[10px]', toneTextClass[view.tone])}>{view.statusLabel}</span>
      </DelegationDetailsTooltip>
      {view.live && (
        <TextTooltip
          label="Stop delegated task"
          side="left"
          trigger={
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={`Stop delegated task ${record.title}`}
              disabled={stopPending || record.cancelRequestedAt !== null}
              onClick={() => onStop(record)}
            >
              <CircleStopIcon aria-hidden="true" />
            </Button>
          }
        />
      )}
    </li>
  )
}

const delegationRowsSkeleton = (
  <LoadingRegion label="Loading delegated tasks…" className="flex flex-col gap-2 px-1 py-1">
    {[0, 1].map(row => (
      <div key={row} className="flex items-center gap-2">
        <Skeleton className="h-3 w-3/5" />
        <Skeleton className="ml-auto h-2.5 w-12" />
      </div>
    ))}
  </LoadingRegion>
)

export interface DelegationDetailsViewProps {
  readonly delegations: Remote<DelegationList>
  readonly parent?: ReactNode
  readonly connections?: readonly WorkspaceConnection[] | undefined
  readonly checkouts?: ReadonlyMap<string, WorkspaceCheckout> | undefined
  readonly isStopPending: (delegationId: string) => boolean
  readonly onOpen: (taskId: TaskId) => void
  readonly onStop: (record: DelegationRecord) => void
}

export function DelegationDetailsView({
  delegations,
  parent,
  connections,
  checkouts,
  isStopPending,
  onOpen,
  onStop,
}: DelegationDetailsViewProps): React.JSX.Element | null {
  const [showPrevious, setShowPrevious] = useState(false)
  const connectionLabels = new Map(connections?.map(connection => [connection.connectionId, connection.label]))
  const harnessKinds = new Map(connections?.map(connection => [connection.connectionId, connection.harnessKind]))
  const records = remoteData(delegations)?.items ?? []
  if (!parent && records.length === 0) return null

  const { active, pending, previous } = groupDelegationDetails(records)
  const tally = delegationTallyLabel(delegationTally(active))
  const renderRow = (record: DelegationRecord) => (
    <DelegatedTaskRow
      key={record.id}
      record={record}
      connectionLabels={connectionLabels}
      harnessKind={harnessKinds.get(record.connectionId) ?? record.driverId}
      checkout={record.isolation === 'worktree' ? checkouts?.get(record.checkoutId) : undefined}
      stopPending={isStopPending(record.id)}
      onOpen={onOpen}
      onStop={onStop}
    />
  )

  return (
    <section aria-label="Delegated tasks" className="space-y-1 p-2">
      <h3 className="text-muted-foreground flex items-center gap-2 px-1 text-xs">
        <NetworkIcon aria-hidden="true" className="size-3.5" />
        {tally ? `Delegated tasks · ${tally}` : 'Delegated tasks'}
      </h3>
      {parent}
      <RemoteBoundary remote={delegations} loading={delegationRowsSkeleton}>
        {({ truncated }) => (
          <>
            {active.length > 0 && (
              <ul aria-label="Active delegated tasks" className="space-y-0.5">
                {active.map(renderRow)}
              </ul>
            )}
            {pending.length > 0 && (
              <ul aria-label="Pending delegation results" className="space-y-0.5">
                {pending.map(renderRow)}
              </ul>
            )}
            {previous.length > 0 && (
              <>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  className={cn(rowClass, 'text-muted-foreground w-full')}
                  aria-expanded={showPrevious}
                  onClick={() => setShowPrevious(open => !open)}
                >
                  <ChevronRight aria-hidden="true" className={cn('size-3', showPrevious && 'rotate-90')} />
                  Previous tasks ({previous.length})
                </Button>
                {showPrevious && (
                  <ul aria-label="Previous delegated tasks" className="space-y-0.5">
                    {previous.map(renderRow)}
                  </ul>
                )}
              </>
            )}
            {truncated && records.length > 0 && (
              <p className="text-muted-foreground px-1 text-xs">Older settled delegations are omitted.</p>
            )}
          </>
        )}
      </RemoteBoundary>
    </section>
  )
}

function ParentTaskRow({ parent }: { readonly parent: ParentTaskLink }): React.JSX.Element {
  return (
    <TextTooltip
      label={`Open parent task: ${parent.title}`}
      side="left"
      trigger={
        <Button type="button" size="xs" variant="ghost" className={cn(rowClass, 'w-full')} onClick={parent.open}>
          <CornerLeftUp aria-hidden="true" className="text-muted-foreground size-3.5" />
          <span className="truncate">Delegated from {parent.title}</span>
        </Button>
      }
    />
  )
}

export function DelegationDetails({
  taskId,
  conversationId,
  projectId,
}: {
  readonly taskId: TaskId
  readonly conversationId: ConversationId | null
  readonly projectId: ProjectId | null
}): React.JSX.Element {
  const delegations = useDelegations(taskId)
  const cancel = useCancelDelegation()
  const openTask = useOpenDelegatedTask()
  const parentTask = useParentTaskLink(projectId, taskId, openTask)
  const connections = useWorkspaceConnections()
  const project = useWorkspaceProject(projectId ? { projectId } : null)
  useErrorToast(`workspace:delegation:${taskId}:details-stop`, "Couldn't stop delegated task", cancel.error)

  const shown = remoteMap(delegations.remote, list => ({
    ...list,
    items: list.items.filter(item => !conversationId || item.parentConversationId === conversationId),
  }))
  const checkoutsById = new Map(remoteData(project)?.otherCheckouts.map(checkout => [checkout.id, checkout]))

  return (
    <DelegationDetailsView
      delegations={shown}
      parent={parentTask && <ParentTaskRow parent={parentTask} />}
      connections={remoteData(connections)?.items}
      checkouts={checkoutsById}
      isStopPending={cancel.isPending}
      onOpen={openTask}
      onStop={record => {
        void cancel.stop(record)
      }}
    />
  )
}
