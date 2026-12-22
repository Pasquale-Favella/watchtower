import type { SideChatBinding } from '@watchtower/shared/schemas/workspace-side-chats'
import { MessagesSquare, Trash2, X } from 'lucide-react'
import { useMemo, useState } from 'react'
import { toast } from 'sonner'

import { LoadingRegion, SkeletonLines } from '@/renderer/components/blocks/skeletons'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/renderer/components/ui/alert-dialog'
import { Button } from '@/renderer/components/ui/button'
import { Skeleton } from '@/renderer/components/ui/skeleton'
import { TextTooltip } from '@/renderer/components/ui/tooltip'
import { useErrorToast } from '@/renderer/platform/lib/error-toast.js'
import { remoteData, remoteErrorMessage } from '@/renderer/platform/lib/remote.js'

import { isRunActive } from '../composer/composer-state.js'
import { WorkspaceComposer } from '../composer/WorkspaceComposer.js'
import { WorkspaceConversation } from '../conversation/WorkspaceConversation.js'
import {
  useWorkspaceNativeAgentSessions,
  useWorkspacePendingRequests,
  useWorkspaceTask,
  useWorkspaceTaskSnapshot,
} from '../hooks.js'
import { firstPendingRequest } from '../requests/request-drawer-state.js'
import { TimelineRoutesContext } from '../timeline/timeline-routes.js'
import {
  useBringBackSideChat,
  useDeleteSideChat,
  usePublishSideChatTab,
  useSideChatBinding,
  useSideChatPreferences,
  useSideChatTitleRefresh,
} from './hooks.js'
import { WorkspaceQueryScopeContext } from './scope-context.js'
import { sideChatTabState } from './status.js'
import { useSideChatQueryScope } from './use-side-chat-query-scope.js'

export interface SideChatPaneProps {
  readonly id: string
  readonly visible?: boolean | undefined
  readonly parentTitle: string
  /** The main chat has an active or queued Run, so a bring-back must wait. */
  readonly parentBusy?: boolean | undefined
  readonly onClose: () => void
  readonly onDeleted: () => void
  /** Opens in the main chat's file panel, since a side chat shares its checkout. */
  readonly onOpenFile?: ((path: string) => void) | undefined
  /** Opens the main chat's diff panel, since a side chat shares its checkout. */
  readonly onOpenDiff?: (() => void) | undefined
  readonly onRunShellCommand?: ((command: string) => void) | undefined
}
export function SideChatPane(props: SideChatPaneProps): React.JSX.Element {
  const binding = useSideChatBinding(props.id)
  if (binding.deleted)
    return (
      <p role="status" className="text-muted-foreground p-4 text-sm">
        This side chat was deleted.
      </p>
    )
  const bindingError = remoteErrorMessage(binding.remote)
  const bindingData = remoteData(binding.remote)
  if (bindingError)
    return (
      <p role="alert" className="text-destructive p-4 text-sm">
        {bindingError}
      </p>
    )
  if (!bindingData)
    return (
      <div className="p-4">
        <LoadingRegion label="Loading side chat..." className="max-w-chat mx-auto flex flex-col gap-3">
          <Skeleton className="ml-auto h-9 w-3/5 rounded-lg" />
          <SkeletonLines lines={4} />
        </LoadingRegion>
      </div>
    )
  return <BoundSideChat {...props} binding={bindingData} />
}

type BoundSideChatProps = SideChatPaneProps & { readonly binding: SideChatBinding }

/** Reads the main chat's agent outside the side chat's query scope, so it shares the main composer's snapshot read. */
function BoundSideChat(props: BoundSideChatProps): React.JSX.Element {
  const scope = useSideChatQueryScope()
  useSideChatPreferences(props.binding)
  return (
    <WorkspaceQueryScopeContext value={scope}>
      <SideChatContent {...props} />
    </WorkspaceQueryScopeContext>
  )
}
function SideChatContent({
  binding,
  onClose,
  onDeleted,
  visible = true,
  onOpenFile,
  onOpenDiff,
  onRunShellCommand,
  parentTitle,
  parentBusy = false,
}: BoundSideChatProps): React.JSX.Element {
  const detail = useWorkspaceTask({ taskId: binding.taskId, options: { limit: 30 } })
  const detailData = remoteData(detail)
  const snapshot = useWorkspaceTaskSnapshot({ taskId: binding.taskId, runLimit: 100 })
  const snapshotData = remoteData(snapshot)
  const nativeSessions = useWorkspaceNativeAgentSessions({ taskId: binding.taskId, options: { limit: 50 } })
  const sessionIdsByRunId = new Map(snapshotData?.runs.map(run => [run.id, run.sessionId ?? null] as const) ?? [])
  const runContextsByRunId = new Map(snapshotData?.runContexts?.map(context => [context.runId, context] as const) ?? [])
  const sideBusy = snapshotData?.runs.some(isRunActive) ?? false
  const completed = snapshotData?.runs.some(run => run.status === 'completed') ?? false
  const back = useBringBackSideChat(binding.id)
  const remove = useDeleteSideChat()
  useErrorToast(`workspace:side-chat:${binding.id}:bring-back`, "Couldn't bring back side chat", back.error)
  useErrorToast(`workspace:side-chat:${binding.id}:delete`, "Couldn't delete side chat", remove.error)
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const runContext = snapshotData?.runContexts?.find(context => context.conversationId === binding.conversationId)
  const promptCommands =
    remoteData(nativeSessions)
      ?.items.filter(session => session.conversationId === binding.conversationId)
      .flatMap(session => session.capabilities?.commands?.map(command => command.name) ?? []) ?? []
  const bringBackReason = parentBusy
    ? 'Available when the main chat is idle.'
    : !completed || sideBusy
      ? 'Available after a finished reply.'
      : null
  const title = detailData?.task.title ?? binding.title
  const pendingQuery = useMemo(() => firstPendingRequest(binding.taskId), [binding.taskId])
  const pending = useWorkspacePendingRequests(pendingQuery)
  const pendingData = remoteData(pending)
  const pendingRequestKind = (pendingData?.items ?? []).some(item => item.request.kind === 'approval')
    ? 'approval'
    : (pendingData?.items ?? []).some(item => item.request.kind === 'question')
      ? 'question'
      : null
  const timelineRoutes = useMemo(
    () => ({ openDiff: onOpenDiff, runShellCommand: onRunShellCommand }),
    [onOpenDiff, onRunShellCommand],
  )
  const tabState = sideChatTabState({ runs: snapshotData?.runs ?? [], pendingRequestKind })
  // Published so the tab strip and the main chat read them without a query of their own.
  usePublishSideChatTab(binding.id, title, tabState)
  useSideChatTitleRefresh(binding.parentTaskId, title)
  return (
    <section
      aria-label="Side chat"
      data-side-chat-pane={binding.taskId}
      inert={!visible}
      style={!visible ? { display: 'none' } : undefined}
      className="flex h-full min-h-0 flex-col"
    >
      <header className="flex h-10 shrink-0 items-center gap-1 border-b px-2">
        <span className="min-w-0 flex-1 truncate text-xs font-medium">{title}</span>
        <TextTooltip
          label={bringBackReason ?? "Adds this side chat to the main chat's next message."}
          trigger={
            <Button
              variant="ghost"
              size="xs"
              aria-disabled={bringBackReason !== null}
              disabled={back.pending}
              onClick={() => {
                if (bringBackReason !== null) return
                void back.bringBack().then(receipt => {
                  if (receipt)
                    toast.success('Brought back', {
                      id: `workspace:side-chat:${binding.id}:bring-back`,
                      description: 'The main chat gets this side chat with your next message.',
                    })
                })
              }}
            >
              Bring back
            </Button>
          }
        />
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Delete side chat"
          disabled={remove.pending || sideBusy}
          onClick={() => setConfirmingDelete(true)}
        >
          <Trash2 />
        </Button>
        <Button variant="ghost" size="icon-xs" aria-label="Close side chat" onClick={onClose}>
          <X />
        </Button>
      </header>
      {remoteErrorMessage(detail) && (
        <p role="alert" className="text-destructive p-3 text-sm">
          {remoteErrorMessage(detail)}
        </p>
      )}
      <div className="min-h-0 flex-1 overflow-hidden [&>section]:h-full">
        <TimelineRoutesContext value={timelineRoutes}>
          <WorkspaceConversation
            conversationId={binding.conversationId}
            sessionIdsByRunId={sessionIdsByRunId}
            runContextsByRunId={runContextsByRunId}
            promptCommands={promptCommands}
            workspacePath={runContext?.workspacePath}
            onOpenFile={onOpenFile}
            scope={detailData ? { projectId: detailData.task.projectId, checkoutId: binding.checkoutId } : undefined}
            leading={
              <div className="text-muted-foreground flex items-center gap-2 px-3 py-2 text-[11px]">
                <span className="bg-border h-px flex-1" />
                <MessagesSquare aria-hidden="true" className="size-3.5 shrink-0" />
                <span className="min-w-0 truncate">Context from {parentTitle || 'the main chat'}</span>
                <span className="bg-border h-px flex-1" />
              </div>
            }
          />
        </TimelineRoutesContext>
      </div>
      {detailData && (
        <WorkspaceComposer
          embedded
          onOpenFile={onOpenFile}
          key={binding.conversationId}
          task={detailData.task}
          conversationId={binding.conversationId}
        />
      )}
      <AlertDialog open={confirmingDelete} onOpenChange={open => setConfirmingDelete(open)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete side chat &quot;{title}&quot;?</AlertDialogTitle>
            <AlertDialogDescription>This permanently deletes the side chat and its history.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                setConfirmingDelete(false)
                void remove.remove({ id: binding.id, parentTaskId: binding.parentTaskId }).then(deleted => {
                  if (deleted) onDeleted()
                })
              }}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}
