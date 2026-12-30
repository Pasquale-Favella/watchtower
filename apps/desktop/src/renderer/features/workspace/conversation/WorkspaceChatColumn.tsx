import { type DraftTerminalTarget, terminalOwnerKey, type TerminalTarget } from '@watchtower/shared/schemas/terminal'
import type { ConversationId, ProjectId, TaskId, WorkspaceCheckoutId } from '@watchtower/shared/schemas/workspace'
import { useMemo, useState } from 'react'

import { LoadingRegion, SkeletonLines } from '@/renderer/components/blocks/skeletons'
import { Button } from '@/renderer/components/ui/button'
import { Popover } from '@/renderer/components/ui/popover'
import { Skeleton } from '@/renderer/components/ui/skeleton'
import { remoteData, remoteErrorMessage } from '@/renderer/platform/lib/remote.js'

import { currentConversationRuns, isRunActive } from '../composer/composer-state.js'
import { WorkspaceComposer } from '../composer/WorkspaceComposer.js'
import {
  CONVERSATION_DETAILS_LANE_STYLE,
  useConversationDetailsLayout,
} from '../conversation-details/use-conversation-details-layout.js'
import { useConversationDetailsVisibility } from '../conversation-details/use-conversation-details-visibility.js'
import { WorkspaceConversationDetails } from '../conversation-details/WorkspaceConversationDetails.js'
import { useParentTaskLink } from '../delegation/chat-delegation-hooks.js'
import { useDelegations } from '../delegation/hooks.js'
import { useDraftAppend, useDraftReference, useWorkspaceCheckoutPreference } from '../drafts/use-workspace-draft.js'
import {
  useWorkspaceNativeAgentSessions,
  useWorkspaceProject,
  useWorkspaceTask,
  useWorkspaceTaskSnapshot,
} from '../hooks.js'
import { ChatPaletteCommands } from '../palette/ChatPaletteCommands.js'
import { useTaskPanelResourceKey } from '../panel-host/use-workspace-panel-context.js'
import { useWorkspacePanelResources } from '../panel-host/use-workspace-panel-resources.js'
import { WorkspacePanelHost } from '../panel-host/WorkspacePanelHost.js'
import { usePromptAttachments } from '../prompt/prompt-context-hooks.js'
import { attachmentPromptToken } from '../prompt/prompt-editor.js'
import { checkoutScope, surfaceKind, surfaceResource } from '../right-panel/right-panel-state.js'
import { useCheckoutRunRefresh } from '../right-panel/use-checkout-refresh.js'
import { type RightPanelControls, useRightPanel } from '../right-panel/use-right-panel.js'
import { useSideChatTabs } from '../side-chat/hooks.js'
import { isUnresolvedRunStatus } from '../sidebar/sidebar-task-menu.js'
import { queueTerminalCommand } from '../terminal/terminal-command-queue.js'
import { useRetainedTaskTerminalTarget } from '../terminal/use-terminal-adoption.js'
import { useTerminalDrawer } from '../terminal/use-terminal-drawer.js'
import { WorkspaceTerminalDrawer } from '../terminal/WorkspaceTerminalDrawer.js'
import {
  ChatHeader,
  ChatHeaderBreadcrumb,
  ChatHeaderParentTask,
  ChatHeaderProject,
  ChatHeaderTitle,
  ChatHeaderToggles,
} from './chat-header.js'
import { ChatHeaderDetailsToggle, ChatHeaderPanelToggle, ChatHeaderTerminalToggle } from './chat-header-toggles.js'
import { ChatOpenings, ChatOpeningsFrom, ChatOpeningsOpened } from './chat-openings.js'
import { isDiffAvailable } from './diff-availability.js'
import { useConversationTurnActions } from './use-conversation-turn-actions.js'
import { WorkspaceConversation } from './WorkspaceConversation.js'

export function WorkspaceChatColumn({
  taskId,
  selectedConversationId,
  onSelectTask,
  onSelectConversation,
  coach,
}: {
  taskId: TaskId
  selectedConversationId: ConversationId | null
  onSelectTask?: (taskId: TaskId | null) => void
  onSelectConversation?: (conversationId: ConversationId | null) => void
  coach?:
    | {
        readonly assistantAction: (markdown: string) => React.ReactNode
      }
    | undefined
}) {
  const [afterConversationId, setAfterConversationId] = useState<string | undefined>()
  const { measureContainer, mode: detailsMode } = useConversationDetailsLayout()
  const retainedTerminalTarget = useRetainedTaskTerminalTarget(taskId)
  const terminalTarget = useMemo<TerminalTarget>(() => ({ kind: 'task', taskId }), [taskId])
  const terminal = useTerminalDrawer(terminalTarget, !coach)
  const detail = useWorkspaceTask({
    taskId,
    options: { limit: 30, ...(afterConversationId ? { afterId: afterConversationId } : {}) },
  })
  const detailData = remoteData(detail)
  // A selected Conversation missing from the loaded page sits on a later one: keep paging until it is listed.
  const selectionPage =
    detailData && selectedConversationId && !detailData.conversations.some(item => item.id === selectedConversationId)
      ? detailData.nextAfterConversationId
      : null
  if (selectionPage && selectionPage !== afterConversationId) setAfterConversationId(selectionPage)
  const project = useWorkspaceProject(detailData ? { projectId: detailData.task.projectId } : null)
  const projectData = remoteData(project)
  const diffAvailable = isDiffAvailable(projectData)
  const panel = useRightPanel(coach ? null : taskId, { diffAvailable })
  const ownerKey = useTaskPanelResourceKey(taskId)
  const resources = useWorkspacePanelResources(ownerKey, panel, coach ? undefined : taskId, !coach)
  const appendDraft = useDraftAppend()
  const snapshot = useWorkspaceTaskSnapshot({ taskId, runLimit: 100 })
  const snapshotData = remoteData(snapshot)
  const sideTabs = useSideChatTabs()
  // An open side chat that waits for the user is announced beside the main composer.
  const waitingSideChat = panel.surfaces.find(surface => {
    if (surfaceKind(surface) !== 'side-chat') return false
    const state = sideTabs[surfaceResource(surface)]?.state
    return state === 'needsApproval' || state === 'needsInput'
  })
  const delegations = useDelegations(coach ? null : taskId)
  const nativeSessions = useWorkspaceNativeAgentSessions({ taskId, options: { limit: 50 } })
  const nativeSessionsData = remoteData(nativeSessions)
  const sessionIdsByRunId = new Map(snapshotData?.runs.map(run => [run.id, run.sessionId ?? null] as const) ?? [])
  const runContextsByRunId = new Map(snapshotData?.runContexts?.map(context => [context.runId, context] as const) ?? [])
  const conversations = detailData?.conversations ?? []
  // An unlisted selection falls back to the first Conversation; navigation keeps only what the user picked.
  const conversation =
    conversations.find(item => item.id === selectedConversationId) ?? (coach ? undefined : conversations[0])
  const preferredCheckoutId = useWorkspaceCheckoutPreference(conversation?.id ?? null)
  const {
    open: detailsOpen,
    setOpen: setDetailsOpen,
    toggle: toggleDetails,
  } = useConversationDetailsVisibility(conversation?.id ?? selectedConversationId ?? taskId, detailsMode)
  const promptCommands =
    nativeSessionsData?.items
      .filter(session => session.conversationId === conversation?.id)
      .flatMap(session => session.capabilities?.commands?.map(command => command.name) ?? []) ?? []
  const parentTask = useParentTaskLink(detailData?.task.projectId ?? null, taskId, onSelectTask)
  // The Coach chat has no forks; an archived chat keeps its links but takes no new reply or fork.
  const writable = !coach && detailData?.task.status !== 'archived'
  const turnActions = useConversationTurnActions({
    taskId,
    conversationId: coach ? null : (conversation?.id ?? null),
    canFork: writable,
    canReply: writable,
  })

  const detailsPopoverOpen = !coach && detailsOpen && detailsMode === 'popover'
  const header = !coach && (
    <ChatHeader>
      <ChatHeaderBreadcrumb>
        <ChatHeaderProject>{projectData?.project.name ?? 'Loading project…'}</ChatHeaderProject>
        {parentTask && <ChatHeaderParentTask title={parentTask.title} onOpen={parentTask.open} />}
        <ChatHeaderTitle>{detailData?.task.title ?? 'Loading chat…'}</ChatHeaderTitle>
      </ChatHeaderBreadcrumb>
      <ChatHeaderToggles>
        <ChatHeaderDetailsToggle
          open={detailsOpen}
          mode={detailsMode}
          onToggle={detailData ? toggleDetails : undefined}
          relatedDelegationCount={
            delegations.items.filter(item => !conversation || item.parentConversationId === conversation.id).length
          }
        />
        <ChatHeaderTerminalToggle open={terminal.open} onToggle={detailData ? terminal.toggle : undefined} />
        <ChatHeaderPanelToggle open={panel.open} onToggle={detailData ? panel.toggle : undefined} />
      </ChatHeaderToggles>
    </ChatHeader>
  )

  if (remoteErrorMessage(detail)) {
    return (
      <Popover open={detailsPopoverOpen} onOpenChange={setDetailsOpen}>
        {header}
        <div className="m-4 space-y-2" role="alert">
          <p>
            {coach ? 'Could not load this chat.' : 'Could not load this Task. Choose another Task from the navigator.'}
          </p>
          {!coach && (
            <Button type="button" variant="outline" onClick={() => onSelectTask?.(null)}>
              Back to Tasks
            </Button>
          )}
        </div>
      </Popover>
    )
  }
  if (!detailData)
    return (
      <Popover open={detailsPopoverOpen} onOpenChange={setDetailsOpen}>
        {header}
        <div className="p-4">
          <LoadingRegion label="Loading Task…" className="max-w-chat mx-auto flex flex-col gap-4">
            <Skeleton className="h-4 w-2/5" />
            <SkeletonLines lines={4} />
          </LoadingRegion>
        </div>
      </Popover>
    )

  const nextConversationId = detailData.nextAfterConversationId
  const task = detailData.task
  const openedFrom = detailData.openedFrom ?? null
  const openedChats = detailData.openedChats ?? []
  const hasSeveral = detailData.totalConversations > 1
  const latestRun = conversation
    ? currentConversationRuns(snapshotData?.runs ?? [], snapshotData?.runContexts ?? [], conversation.id).sort(
        (left, right) => right.submittedAt.localeCompare(left.submittedAt),
      )[0]
    : undefined
  const runContext = snapshotData?.runContexts?.find(context => context.runId === latestRun?.id)
  const availableCheckouts = projectData ? [projectData.mainCheckout, ...projectData.otherCheckouts] : []
  const checkout =
    availableCheckouts.find(item => item.id === (runContext?.checkoutId ?? preferredCheckoutId)) ??
    (!runContext ? projectData?.mainCheckout : undefined)
  const checkoutId = runContext?.checkoutId ?? checkout?.id
  // A side chat's bring-back waits for this Conversation to be idle.
  const parentBusy = conversation
    ? currentConversationRuns(snapshotData?.runs ?? [], snapshotData?.runContexts ?? [], conversation.id).some(
        isRunActive,
      )
    : false
  // Archiving stops at any live Run of the chat or of its Delegated Tasks, whichever Conversation is on screen.
  const taskRuns = snapshotData?.runs ?? []
  const newestRun = taskRuns.reduce<(typeof taskRuns)[number] | undefined>(
    (newest, run) => (newest && newest.submittedAt >= run.submittedAt ? newest : run),
    undefined,
  )
  const archiveBlocked =
    taskRuns.some(isRunActive) ||
    isUnresolvedRunStatus(newestRun?.status) ||
    delegations.items.some(item => item.settledAt === null)
  const addToChat = conversation
    ? (excerpt: {
        readonly label: string
        readonly lineStart: number
        readonly lineEnd: number
        readonly text: string
      }) => {
        appendDraft(
          conversation.id,
          `${excerpt.label}, lines ${excerpt.lineStart}-${excerpt.lineEnd}:\n${excerpt.text}`,
        )
      }
    : undefined

  return (
    <Popover open={detailsPopoverOpen} onOpenChange={setDetailsOpen}>
      {header}
      {!coach && (
        <ChatPaletteCommands
          task={task}
          archiveBlocked={archiveBlocked}
          diffAvailable={diffAvailable}
          panel={panel}
          onToggleDetails={toggleDetails}
          onToggleTerminal={terminal.toggle}
          onOpenBrowser={() => resources.openBrowser()}
        />
      )}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div
          ref={measureContainer}
          className={`flex min-h-0 min-w-0 flex-1 overflow-hidden ${!coach && panel.maximized ? 'min-[980px]:hidden' : ''}`}
        >
          <div
            role="region"
            aria-label="Main conversation"
            className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
          >
            <div
              className="relative flex min-h-0 flex-1 flex-col overflow-hidden"
              style={!coach && detailsOpen && detailsMode === 'inline' ? CONVERSATION_DETAILS_LANE_STYLE : undefined}
            >
              {!coach && (openedFrom || openedChats.length > 0) && (
                <ChatOpenings>
                  {openedFrom && (
                    <ChatOpeningsFrom taskId={openedFrom.taskId} conversationId={openedFrom.conversationId} />
                  )}
                  <ChatOpeningsOpened chats={openedChats} />
                </ChatOpenings>
              )}
              <div className="flex min-h-0 flex-1 flex-col overflow-hidden [&>section]:h-full">
                {conversation ? (
                  <WorkspaceConversation
                    conversationId={conversation.id}
                    sessionIdsByRunId={sessionIdsByRunId}
                    runContextsByRunId={runContextsByRunId}
                    promptCommands={promptCommands}
                    workspacePath={runContext?.workspacePath ?? checkout?.path}
                    onOpenFile={coach ? undefined : panel.openFile}
                    coach={coach}
                    turnActions={coach ? undefined : turnActions}
                    onOpenParentTask={onSelectTask}
                    scope={{ projectId: task.projectId, ...(checkoutId ? { checkoutId } : {}) }}
                  />
                ) : (
                  <div className="p-5 text-sm">No conversation activity yet.</div>
                )}
              </div>
              {conversation && task.status !== 'archived' && (
                <div key={conversation.id} className="shrink-0">
                  {waitingSideChat && (
                    <div role="status" className="flex items-center justify-between gap-2 border-t px-4 py-2 text-xs">
                      <span>Side chat waiting</span>
                      <Button type="button" variant="outline" size="xs" onClick={() => panel.activate(waitingSideChat)}>
                        Open
                      </Button>
                    </div>
                  )}
                  <WorkspaceComposer
                    onOpenFile={coach ? undefined : panel.openFile}
                    task={task}
                    conversationId={conversation.id}
                    onSideChatCreated={coach ? undefined : id => panel.addSurface('side-chat', id)}
                    coach={coach !== undefined}
                  />
                </div>
              )}
              {task.status === 'archived' && (
                <p className="text-muted-foreground border-t px-4 py-3 text-sm">
                  This chat is archived. Restore it to send a message.
                </p>
              )}
              {!coach && (
                <WorkspaceConversationDetails
                  open={detailsOpen}
                  mode={detailsMode}
                  taskId={task.id}
                  conversationId={conversation?.id ?? null}
                  projectId={task.projectId}
                  checkoutId={checkoutId}
                  workspacePath={runContext?.workspacePath ?? checkout?.path}
                  isScratch={projectData?.project.isScratch}
                  onOpenFiles={() => panel.openSurface('files')}
                  onOpenDiff={diffAvailable ? () => panel.openSurface('diff') : undefined}
                  onOpenPullRequests={() => panel.openSurface('pull-requests')}
                  onOpenSideChat={id => panel.addSurface('side-chat', id)}
                >
                  {hasSeveral || nextConversationId ? (
                    <div className="space-y-2">
                      {hasSeveral && (
                        <label className="flex min-w-0 flex-col gap-2 text-xs">
                          Conversation
                          <select
                            className="bg-background w-full min-w-0 rounded-md border px-2 py-1"
                            value={conversation?.id ?? ''}
                            onChange={event => onSelectConversation?.(event.target.value as ConversationId)}
                          >
                            {conversations.map((item, index) => (
                              <option key={item.id} value={item.id}>
                                {item.title ?? `Conversation ${index + 1}`}
                              </option>
                            ))}
                          </select>
                        </label>
                      )}
                      {nextConversationId && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            onSelectConversation?.(null)
                            setAfterConversationId(nextConversationId)
                          }}
                        >
                          More conversations
                        </Button>
                      )}
                    </div>
                  ) : null}
                </WorkspaceConversationDetails>
              )}
            </div>
            {!coach && (
              <WorkspaceTerminalDrawer
                target={terminalTarget}
                open={terminal.open}
                onOpenLink={url => resources.openBrowser(url)}
                onAddToChat={addToChat}
              />
            )}
          </div>
        </div>
        {!coach && (
          <TaskRightPanel
            taskId={task.id}
            projectId={task.projectId}
            conversationId={conversation?.id ?? null}
            checkoutId={checkoutId}
            diffAvailable={diffAvailable}
            panel={panel}
            resources={resources}
            ownerKey={ownerKey}
            terminalTarget={terminalTarget}
            retainedTerminalTarget={retainedTerminalTarget}
            onToggleTerminal={terminal.toggle}
            onAddToChat={addToChat}
            parent={
              conversation && snapshotData?.runContexts?.some(context => context.conversationId === conversation.id)
                ? { taskId, conversationId: conversation.id }
                : undefined
            }
            parentTitle={task.title}
            parentBusy={parentBusy}
            onRunShellCommand={command => {
              if (panel.maximized) panel.toggleMaximized()
              queueTerminalCommand(terminalOwnerKey(terminalTarget), command)
              if (!terminal.open) terminal.setOpen(true)
            }}
          />
        )}
      </div>
    </Popover>
  )
}

/** The checkout refreshes after each Run settles, so finished Runs show their changes. */
function TaskRightPanel({
  taskId,
  projectId,
  conversationId,
  ...panel
}: {
  readonly taskId: TaskId
  readonly projectId: ProjectId
  readonly conversationId: ConversationId | null
  readonly checkoutId?: WorkspaceCheckoutId | undefined
  readonly diffAvailable?: boolean | undefined
  readonly panel: RightPanelControls
  readonly resources: ReturnType<typeof useWorkspacePanelResources>
  readonly ownerKey: string
  readonly terminalTarget: TerminalTarget
  readonly retainedTerminalTarget?: DraftTerminalTarget | undefined
  readonly onToggleTerminal: () => void
  readonly onAddToChat?: React.ComponentProps<typeof WorkspacePanelHost>['onAddToChat']
  readonly parent?: React.ComponentProps<typeof WorkspacePanelHost>['parent']
  readonly parentTitle?: string | undefined
  readonly parentBusy?: boolean | undefined
  readonly onRunShellCommand?: ((command: string) => void) | undefined
}) {
  useCheckoutRunRefresh(taskId, checkoutScope(projectId, panel.checkoutId))
  const referenceInDraft = useDraftReference()
  const appendDraft = useDraftAppend()
  const attachments = usePromptAttachments(conversationId ?? 'new-chat')
  return (
    <WorkspacePanelHost
      {...panel}
      projectId={projectId}
      reviewOwnerKey={conversationId ?? panel.ownerKey}
      onReferencePath={path => conversationId && referenceInDraft(conversationId, path)}
      onReferenceText={text => conversationId && appendDraft(conversationId, text)}
      onAddImage={
        conversationId
          ? async image => {
              const item = await attachments.importFile({
                name: 'workspace-screenshot.png',
                mediaType: 'image/png',
                data: image.dataUrl.slice(image.dataUrl.indexOf(',') + 1),
                ...(image.annotation ? { annotation: image.annotation } : {}),
              })
              attachments.add(item)
              appendDraft(
                conversationId,
                image.annotation ? attachmentPromptToken(item) : `${image.text}\n\n${attachmentPromptToken(item)}`,
              )
            }
          : undefined
      }
    />
  )
}
