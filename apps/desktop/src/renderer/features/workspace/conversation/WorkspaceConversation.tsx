import type { ChatLinkTarget } from '@watchtower/shared/chat-links'
import { chatMessageBody } from '@watchtower/shared/chat-message-text'
import type { ChatMessageSender } from '@watchtower/shared/schemas/chat-messages'
import type { CheckoutScope } from '@watchtower/shared/schemas/checkout-inspection'
import type { ConversationFork } from '@watchtower/shared/schemas/conversation-forks'
import { isDirectorLearnRun, isDirectorOwnRun } from '@watchtower/shared/schemas/director'
import type { DirectorMessage } from '@watchtower/shared/schemas/director-message'
import type { AgentRunId, ConversationId, ProjectId, TaskId } from '@watchtower/shared/schemas/workspace'
import type {
  WorkspaceExecutionEvent,
  WorkspacePayloadReference,
  WorkspaceRunContext,
} from '@watchtower/shared/schemas/workspace-store'
import { ArrowUpRight, BotIcon, Clock, GitFork } from 'lucide-react'
import { useMemo, useState } from 'react'

import { LoadingRegion, SkeletonLines } from '@/renderer/components/blocks/skeletons'
import { Markdown } from '@/renderer/components/markdown/Markdown'
import { MarkdownNavigationContext } from '@/renderer/components/markdown/MarkdownNavigation'
import { Skeleton } from '@/renderer/components/ui/skeleton'
import { TextTooltip } from '@/renderer/components/ui/tooltip'
import { useWorkspaceConnections } from '@/renderer/features/workspace/connections/connection-hooks.js'
import {
  useConversationPayloads,
  useConversationTranscript,
  useWorkspaceEvents,
} from '@/renderer/features/workspace/hooks.js'
import { remoteData } from '@/renderer/platform/lib/remote.js'

import { type ParentTaskLink, useChatDelegationsById, useParentTaskLink } from '../delegation/chat-delegation-hooks.js'
import { DelegationWakeNotice } from '../delegation/DelegationWakeNotice.js'
import { usePendingStart } from '../pending-start/use-pending-start.js'
import { ChatReferenceChip } from '../prompt/ChatReferenceChip.js'
import { PromptMessageContent } from '../prompt/PromptMessageContent.js'
import { ActivityRow } from '../timeline/ActivityRow.js'
import { ContextHandoffNotice } from '../timeline/ContextHandoffNotice.js'
import { readExpandedFolds, setFoldExpanded } from '../timeline/conversation-memory.js'
import { DelegateRow } from '../timeline/DelegateRow.js'
import { delegationStartId } from '../timeline/delegation-tools.js'
import { DelegationRow } from '../timeline/DelegationRow.js'
import { MediaBlock } from '../timeline/MediaBlock.js'
import {
  MessageActions,
  MessageActionsCopy,
  MessageActionsFork,
  MessageActionsReply,
  MessageActionsTime,
} from '../timeline/MessageActions.js'
import { PlanBlock } from '../timeline/PlanBlock.js'
import { ReasoningBlock } from '../timeline/ReasoningBlock.js'
import { RequestRow } from '../timeline/RequestRow.js'
import { buildTimelineMinimapItems } from '../timeline/timeline-minimap.js'
import { buildTimelineRows, timelineRowType } from '../timeline/timeline-rows.js'
import { TimelineHistoryControl } from '../timeline/TimelineHistoryControl.js'
import { TimelineScroller } from '../timeline/TimelineScroller.js'
import { turnCopyText } from '../timeline/turn-segments.js'
import { isTurnRevealed, useTurnHoverGroup } from '../timeline/use-turn-hover-group.js'
import { TurnFoldRow, WorkGroupRow } from '../timeline/WorkLog.js'
import { AgentMessageBubble } from './ChatMessageBubble.js'
import {
  payloadCacheKey,
  payloadReferenceKey,
  type PayloadResult,
  type PayloadTarget,
} from './conversation-transcript.js'
import {
  type ConversationAssistantTurn,
  type ConversationStatusNotice,
  type ConversationTurnBlock,
  type ConversationUserMessage,
  decodeConversationEvent,
  driverEventSummary,
  eventSummary,
  handoffEndpoints,
  isActiveRunStatus,
  messagePayloadReference,
  projectConversationView,
} from './conversation-view.js'
import { useMarkdownImageLoader } from './markdown-navigation-hooks.js'
import { type PayloadCache, readPayload, wasPayloadReleased } from './payload-cache.js'
import { optimisticUserMessage, submissionEcho } from './submission-state.js'
import { useConversationSubmissionReconcile } from './use-conversation-submission-reconcile.js'
import type { ConversationTurnActions } from './use-conversation-turn-actions.js'

function renderChatLink(target: ChatLinkTarget, label: string): React.ReactNode {
  return <ChatReferenceChip target={target} label={label} />
}

/** What a hidden Project's page adds to its chat. */
export interface ConversationExtras {
  readonly assistantAction?: ((markdown: string) => React.ReactNode) | undefined
  readonly turnCards?: ((runId: AgentRunId) => React.ReactNode) | undefined
}

export function WorkspaceConversation({
  conversationId,
  workspacePath,
  onOpenFile,
  scope,
  sessionIdsByRunId,
  runContextsByRunId,
  promptCommands,
  leading,
  onOpenParentTask,
  coach,
  turnActions,
}: {
  readonly conversationId: ConversationId
  readonly workspacePath?: string | undefined
  readonly onOpenFile?: ((path: string) => void) | undefined
  readonly scope?: CheckoutScope | undefined
  readonly sessionIdsByRunId?: ReadonlyMap<string, string | null> | undefined
  readonly runContextsByRunId?: ReadonlyMap<string, WorkspaceRunContext> | undefined
  readonly promptCommands?: readonly string[] | undefined
  /** The first timeline row, for example a side chat's context divider. */
  readonly leading?: React.ReactNode | undefined
  readonly onOpenParentTask?: ((taskId: TaskId) => void) | undefined
  readonly coach?: ConversationExtras | undefined
  /** Reply and fork under finished responses, and the chat's fork links (ADR 0056). */
  readonly turnActions?: ConversationTurnActions | undefined
}): React.JSX.Element {
  const loadImage = useMarkdownImageLoader(scope ?? null)
  const navigation = useMemo(
    () => ({ workspacePath, openFile: onOpenFile, loadImage, renderChatLink }),
    [workspacePath, onOpenFile, loadImage],
  )
  return (
    <MarkdownNavigationContext value={navigation}>
      <WorkspaceConversationView
        key={conversationId}
        conversationId={conversationId}
        projectId={scope?.projectId}
        sessionIdsByRunId={sessionIdsByRunId}
        runContextsByRunId={runContextsByRunId}
        promptCommands={promptCommands}
        leading={leading}
        onOpenParentTask={onOpenParentTask}
        coach={coach}
        turnActions={turnActions}
      />
    </MarkdownNavigationContext>
  )
}

const NO_SESSION_IDS: ReadonlyMap<string, string | null> = new Map()
const NO_RUN_CONTEXTS: ReadonlyMap<string, WorkspaceRunContext> = new Map()
const NO_PROMPT_COMMANDS: readonly string[] = []

function WorkspaceConversationView({
  conversationId,
  projectId,
  sessionIdsByRunId = NO_SESSION_IDS,
  runContextsByRunId = NO_RUN_CONTEXTS,
  promptCommands = NO_PROMPT_COMMANDS,
  leading,
  onOpenParentTask,
  coach,
  turnActions,
}: {
  readonly conversationId: ConversationId
  readonly projectId?: ProjectId | undefined
  readonly sessionIdsByRunId?: ReadonlyMap<string, string | null>
  readonly runContextsByRunId?: ReadonlyMap<string, WorkspaceRunContext>
  readonly promptCommands?: readonly string[]
  readonly leading?: React.ReactNode
  readonly onOpenParentTask?: ((taskId: TaskId) => void) | undefined
  readonly coach?: ConversationExtras | undefined
  readonly turnActions?: ConversationTurnActions | undefined
}): React.JSX.Element {
  const { stream } = useWorkspaceEvents()
  const connections = useWorkspaceConnections()
  const connectionsData = remoteData(connections)
  const connectionLabels = useMemo(
    () => new Map(connectionsData?.items.map(connection => [connection.connectionId, connection.label] as const) ?? []),
    [connectionsData?.items],
  )
  const harnessKinds = useMemo(
    () => new Map(connectionsData?.items.map(connection => [connection.connectionId, connection.harnessKind] as const)),
    [connectionsData?.items],
  )
  const { submissions, messageKeys, reconcile } = usePendingStart()
  const submission = submissions[conversationId] ?? null
  // Older pages prepend, and the timeline keeps the reader's anchor.
  const transcript = useConversationTranscript(conversationId)
  const { items, read, older } = transcript
  const hasOlderHistory = older === 'available' || older === 'loading'
  const readError = read._tag === 'Failed' ? read.error.message : null
  const taskId = items[0]?.event.taskId ?? null
  const parentTask = useParentTaskLink(projectId ?? null, leading == null ? taskId : null, onOpenParentTask)
  const forkOrigin = turnActions?.origin ?? null
  const hasLeading = leading != null || parentTask !== null || forkOrigin !== null
  const turnCards = coach?.turnCards
  const delegationsById = useChatDelegationsById(coach ? null : taskId)
  const [expandedFolds, setExpandedFolds] = useState<ReadonlySet<string>>(() => readExpandedFolds(conversationId))
  const [disclosureChoices, setDisclosureChoices] = useState<Readonly<Record<string, boolean>>>({})
  const [preservedWorkTurns, setPreservedWorkTurns] = useState<ReadonlySet<string>>(() => new Set())
  const onDisclosureChange = (key: string, open: boolean, turnId: string, withinFold: boolean) => {
    setDisclosureChoices(current => ({ ...current, [key]: open }))
    if (!withinFold) setPreservedWorkTurns(current => new Set(current).add(turnId))
  }
  const {
    active: activePayload,
    results: payloadResults,
    pending: payloadPending,
    load: loadPayload,
  } = useConversationPayloads(conversationId)
  // A response spans several rows, so any of them reveals its action row.
  const turnHover = useTurnHoverGroup()
  const { hovered: hoveredTurn, focused: focusedTurn } = turnHover
  const timelineExtraData = useMemo(
    () => ({
      activePayload,
      payloadResults,
      payloadPending,
      expandedFolds,
      disclosureChoices,
      preservedWorkTurns,
      promptCommands,
      parentTask,
      delegationsById,
      connectionLabels,
      harnessKinds,
      turnActions,
      turnCards,
      hoveredTurn,
      focusedTurn,
    }),
    [
      activePayload,
      payloadResults,
      payloadPending,
      expandedFolds,
      disclosureChoices,
      preservedWorkTurns,
      promptCommands,
      parentTask,
      delegationsById,
      connectionLabels,
      harnessKinds,
      turnActions,
      turnCards,
      hoveredTurn,
      focusedTurn,
    ],
  )

  useConversationSubmissionReconcile(reconcile, conversationId, items)
  const rows = useMemo(() => {
    const hydratedEvents = new Map<number, WorkspaceExecutionEvent>()
    for (const { value: result } of payloadResults.entries.values()) {
      if (result.value && 'data' in result.value) hydratedEvents.set(result.value.sequence, result.value)
    }
    const { entries, activity } = projectConversationView(items, hydratedEvents, sessionIdsByRunId, runContextsByRunId)
    const timeline = buildTimelineRows(
      entries.filter(
        entry =>
          entry.kind !== 'status' ||
          entry.notice === 'newSession' ||
          entry.notice === 'delegationWake' ||
          !['runQueued', 'dispatchClaimed', 'runStarted'].includes(entry.event.kind),
      ),
      activity,
      preservedWorkTurns,
    )
    const echo = submission ? submissionEcho(submission, items) : undefined
    for (let index = 0; index < timeline.length; index++) {
      const row = timeline[index]
      if (row.kind !== 'user') continue
      const key =
        row.entry.message.id === echo?.userMessage?.id && submission
          ? optimisticUserMessage(submission).id
          : messageKeys[row.entry.message.id]
      if (key) timeline[index] = { ...row, id: key }
    }
    if (submission && submission.state !== 'failed' && !echo) {
      const entry = optimisticUserMessage(submission)
      timeline.push({ kind: 'user', id: entry.id, entry, delivery: submission.state })
    }
    // The origin marks where the chat began, so it waits until no older page is left above it.
    if (hasLeading && !hasOlderHistory) timeline.unshift({ kind: 'leading', id: 'timeline-leading' })
    return timeline
  }, [
    items,
    payloadResults,
    submission,
    messageKeys,
    preservedWorkTurns,
    sessionIdsByRunId,
    runContextsByRunId,
    hasLeading,
    hasOlderHistory,
  ])
  const minimapItems = useMemo(() => buildTimelineMinimapItems(rows), [rows])

  const toggleFold = (key: string, open: boolean) => {
    setExpandedFolds(current => {
      const next = new Set(current)
      if (open) next.add(key)
      else next.delete(key)
      return next
    })
    setFoldExpanded(conversationId, key, open)
  }

  const getPayloadResult = (owner: string, reference: WorkspacePayloadReference): PayloadResult | null =>
    readPayload(payloadResults, payloadCacheKey(owner, payloadReferenceKey(reference)))

  const wasPayloadPreviouslyReleased = (owner: string, reference: WorkspacePayloadReference): boolean =>
    wasPayloadReleased(payloadResults, payloadCacheKey(owner, payloadReferenceKey(reference)))

  if (read._tag === 'Loading' && rows.length === 0) {
    return (
      <div className="px-4 py-5">
        <LoadingRegion label="Loading conversation…" className="max-w-chat mx-auto flex flex-col gap-5">
          <Skeleton className="ml-auto h-9 w-3/5 rounded-lg" />
          <SkeletonLines lines={3} />
          <Skeleton className="ml-auto h-9 w-2/5 rounded-lg" />
          <SkeletonLines lines={4} />
        </LoadingRegion>
      </div>
    )
  }
  if (readError !== null && rows.length === 0) {
    return (
      <div className="text-destructive p-5 text-sm" role="alert">
        {readError}
      </div>
    )
  }

  return (
    <section
      className="flex min-h-0 flex-col"
      aria-label="Conversation history"
      aria-busy={transcript.busy}
      data-history-start={items[0]?.event.sequence}
      {...turnHover.handlers}
    >
      {readError !== null && (
        <p className="text-destructive p-3 text-sm" role="alert">
          {readError}
        </p>
      )}
      {stream.status === 'reconnecting' && (
        <p className="text-muted-foreground px-4 py-2 text-xs" role="status">
          Reconnecting to new conversation activity…
        </p>
      )}
      {rows.length === 0 && read._tag === 'Settled' ? (
        <p className="text-muted-foreground p-5 text-sm">Send a message to start the conversation.</p>
      ) : (
        <TimelineScroller
          conversationId={conversationId}
          rows={rows}
          getRowType={timelineRowType}
          extraData={timelineExtraData}
          historyExhausted={older === 'exhausted'}
          onEarlierHistoryNeeded={transcript.loadOlder}
          minimapItems={minimapItems}
          header={
            <TimelineHistoryControl
              hasMore={hasOlderHistory}
              loading={older === 'loading'}
              onLoadEarlier={transcript.loadOlder}
            />
          }
          renderRow={row => {
            if (row.kind === 'leading')
              return (
                leading ??
                (parentTask ? (
                  <DelegatedByOrigin parent={parentTask} />
                ) : (
                  forkOrigin && <ForkedFromOrigin origin={forkOrigin} />
                ))
              )
            if (row.kind === 'user') {
              const entry = row.entry
              if (entry.runId && isDirectorOwnRun(entry.runId))
                return <DirectorRunNotice learning={isDirectorLearnRun(entry.runId)} at={entry.message.createdAt} />
              const reference = messagePayloadReference(entry.message)
              return (
                <UserMessageEntry
                  entry={entry}
                  promptCommands={promptCommands}
                  delivery={row.delivery}
                  activePayload={activePayload}
                  payloadResult={reference ? getPayloadResult(`message:${entry.message.id}`, reference) : null}
                  released={reference ? wasPayloadPreviouslyReleased(`message:${entry.message.id}`, reference) : false}
                  payloadPending={payloadPending}
                  onLoadPayload={loadPayload}
                />
              )
            }
            if (row.kind === 'activity') return <ActivityRow activity={row.activity} />
            if (row.kind === 'status')
              return (
                <ConversationStatusEntry
                  entry={row.entry}
                  connectionLabels={connectionLabels}
                  harnessKinds={harnessKinds}
                />
              )
            if (row.kind === 'turnEnd')
              return (
                <AssistantTurnEnd
                  entry={row.turn}
                  cards={turnCards?.(row.turn.runId)}
                  assistantAction={coach?.assistantAction}
                  actions={turnActions}
                  revealed={isTurnRevealed({ hovered: hoveredTurn, focused: focusedTurn }, row.turn.id)}
                />
              )
            const segment = row.segment
            let content: React.ReactNode
            if (segment.kind === 'work')
              content = (
                <WorkGroupRow
                  group={segment}
                  turnId={row.turn.id}
                  disclosureChoices={disclosureChoices}
                  onDisclosureChange={onDisclosureChange}
                />
              )
            else if (segment.kind === 'delegate') {
              const delegationId = delegationStartId(segment.tool)
              const delegation = delegationId ? delegationsById.get(delegationId) : undefined
              content = delegationId ? (
                <DelegationRow
                  tool={segment.tool}
                  delegation={delegation ?? null}
                  connectionLabels={connectionLabels}
                  harnessKind={delegation ? harnessKinds.get(delegation.connectionId) : undefined}
                />
              ) : (
                <DelegateRow tool={segment.tool} />
              )
            } else if (segment.kind === 'fold') {
              content = (
                <TurnFoldRow
                  label={segment.label}
                  summary={segment.summary}
                  groups={segment.groups}
                  turnId={row.turn.id}
                  disclosureChoices={disclosureChoices}
                  onDisclosureChange={onDisclosureChange}
                  open={expandedFolds.has(segment.key)}
                  onOpenChange={open => toggleFold(segment.key, open)}
                />
              )
            } else {
              content = (
                <TurnBlock
                  block={segment.block}
                  live={isActiveRunStatus(row.turn.run.status)}
                  activePayload={activePayload}
                  payloadResults={payloadResults}
                  payloadPending={payloadPending}
                  onLoadPayload={loadPayload}
                />
              )
            }
            return (
              <div className="w-full px-1" data-turn-id={row.turn.id}>
                {content}
              </div>
            )
          }}
        />
      )}
    </section>
  )
}

/** The source turn stays in the source chat, which the chip opens. */
function ForkedFromOrigin({ origin }: { readonly origin: ConversationFork }): React.JSX.Element {
  return (
    <div className="flex justify-center px-3 pt-1 pb-4">
      <div
        data-slot="forked-from"
        className="bg-muted/40 text-muted-foreground flex max-w-full min-w-0 items-center gap-2 rounded-full border px-3 py-1 text-xs"
      >
        <GitFork aria-hidden className="size-3.5 shrink-0" />
        <span className="shrink-0">Forked from</span>{' '}
        <ChatReferenceChip
          target={{ taskId: origin.sourceTaskId, conversationId: origin.sourceConversationId }}
          label={origin.sourceTitle}
        />
      </div>
    </div>
  )
}

function DelegatedByOrigin({ parent }: { readonly parent: ParentTaskLink }): React.JSX.Element {
  return (
    <div className="flex justify-center px-3 pt-1 pb-4">
      <div className="bg-muted/40 text-muted-foreground flex max-w-full min-w-0 items-center gap-2 rounded-full border px-3 py-1 text-xs">
        <BotIcon aria-hidden className="size-3.5 shrink-0" />
        <span className="shrink-0">Delegated by</span>{' '}
        <TextTooltip
          label={`Open ${parent.title}`}
          trigger={
            <button
              type="button"
              className="text-foreground focus-visible:ring-ring/50 inline-flex min-w-0 items-center gap-0.5 rounded-sm font-medium outline-none hover:underline focus-visible:ring-3"
              onClick={parent.open}
            >
              <span className="truncate">{parent.title}</span>
              <ArrowUpRight aria-hidden className="size-3 shrink-0" />
            </button>
          }
        />
      </div>
    </div>
  )
}

interface PayloadProps {
  readonly activePayload: PayloadTarget | null
  readonly payloadResult: PayloadResult | null
  readonly released: boolean
  readonly payloadPending: boolean
  readonly onLoadPayload: (reference: WorkspacePayloadReference, owner: string) => void
}

function DirectorRunNotice({ learning, at }: { readonly learning: boolean; readonly at: string }): React.JSX.Element {
  return (
    <p className="text-muted-foreground flex items-center gap-1.5 py-2 text-xs">
      <Clock aria-hidden className="size-3 shrink-0" />
      {learning ? 'Looking for habits in what you wrote' : 'Check of your stopped chats'}
      <MessageActionsTime timestamp={at} />
    </p>
  )
}

function messageLabel(sender: ChatMessageSender | undefined, director: DirectorMessage | undefined): string {
  if (sender) return `Message from chat ${sender.title}`
  return director ? 'Message from Director' : 'User message'
}

function UserMessageEntry({
  entry,
  promptCommands,
  delivery,
  activePayload,
  payloadResult,
  released,
  payloadPending,
  onLoadPayload,
}: PayloadProps & {
  readonly entry: ConversationUserMessage
  readonly promptCommands: readonly string[]
  readonly delivery?: 'sending' | 'reconnecting' | 'sent'
}): React.JSX.Element {
  const message = entry.message
  const reference = messagePayloadReference(message)
  const fullMessage =
    payloadResult?.owner === `message:${message.id}` &&
    reference &&
    payloadResult.key === payloadReferenceKey(reference)
      ? payloadResult.value
      : null
  let content: string | undefined = message.content
  if (message.payloadTruncated) {
    content = fullMessage && 'content' in fullMessage ? fullMessage.content : undefined
  }
  // The timeline names the sending chat instead of the note the agent reads.
  const sender = message.origin === 'chat' ? message.chatSender : undefined
  const director = message.origin === 'director' ? message.director : undefined
  if ((sender || director) && content !== undefined) content = chatMessageBody(content)
  // The bubble says what was started again; the prompt itself is written for the agent.
  const agentOnly = director?.author === 'delegation'
  return (
    <article
      className={`group/message relative mb-6 max-w-[85%] space-y-1 ${sender || director ? 'mr-auto' : 'ml-auto'}`}
      aria-label={messageLabel(sender, director)}
      data-chat-message={sender || director ? '' : undefined}
    >
      {/* Another chat's agent wrote this, so it shows on the agent side. */}
      {sender || director ? (
        <AgentMessageBubble sender={sender} director={director}>
          {!agentOnly && (
            <PromptMessageContent
              content={content}
              attachments={message.attachments}
              commands={promptCommands}
              bodyClassName="bg-muted rounded-lg px-3 py-2"
            />
          )}
        </AgentMessageBubble>
      ) : (
        <PromptMessageContent content={content} attachments={message.attachments} commands={promptCommands} />
      )}
      {reference && content === undefined && !agentOnly && (
        <PayloadControl
          reference={reference}
          owner={`message:${message.id}`}
          active={activePayload}
          result={payloadResult}
          released={released}
          pending={payloadPending}
          onLoad={onLoadPayload}
        />
      )}
      {message.payloadTruncated && !reference && (
        <p className="text-muted-foreground text-sm" role="status">
          Full message unavailable: its payload reference is invalid.
        </p>
      )}
      <MessageActions
        className={`bg-popover absolute -bottom-6 z-20 rounded-md px-1 shadow-sm ${sender || director ? 'left-9.5 justify-start' : 'right-0 justify-end'}`}
      >
        <MessageActionsTime timestamp={message.createdAt} />
        {!agentOnly && <MessageActionsCopy text={content ?? ''} label="Copy message" />}
      </MessageActions>
      {delivery && delivery !== 'sent' && (
        <p className="text-muted-foreground text-xs" role="status">
          {delivery === 'sending' ? 'Sending…' : 'Reconnecting…'}
        </p>
      )}
    </article>
  )
}

interface HydratedTurnProps {
  readonly activePayload: PayloadTarget | null
  readonly payloadResults: PayloadCache<PayloadResult>
  readonly payloadPending: boolean
  readonly onLoadPayload: (reference: WorkspacePayloadReference, owner: string) => void
}

export function AssistantTurnEnd({
  entry,
  cards,
  assistantAction,
  actions,
  revealed = false,
}: {
  readonly entry: ConversationAssistantTurn
  readonly cards?: React.ReactNode
  readonly assistantAction?: ((markdown: string) => React.ReactNode) | undefined
  readonly actions?: ConversationTurnActions | undefined
  /** Pointer or keyboard focus is on another row of this response. */
  readonly revealed?: boolean
}): React.JSX.Element {
  const streaming = isActiveRunStatus(entry.run.status)
  const copyText = streaming ? '' : turnCopyText(entry)
  const markdown =
    !streaming && (assistantAction || actions?.reply)
      ? entry.blocks.flatMap(block => (block.kind === 'text' && block.text.trim() ? [block.text] : [])).join('\n\n')
      : ''
  // Reply and fork wait for a finished response with text; a fork holds the chat through this turn.
  const target = markdown ? { runId: entry.runId, text: markdown } : null
  const forks = actions?.forksByRunId.get(entry.runId) ?? []
  const reply = actions?.reply
  const fork = actions?.fork
  return (
    <article className="group/message w-full space-y-3 px-1 py-1" aria-label="Assistant turn" data-turn-id={entry.id}>
      <span className="sr-only">Durable event sequences {entry.audit.map(event => event.sequence).join(', ')}</span>
      {cards}
      <MessageActions className="data-[turn-hover]:opacity-100" data-turn-hover={revealed ? '' : undefined}>
        <MessageActionsTime timestamp={entry.occurredAt} />
        <MessageActionsCopy text={copyText} label="Copy response" />
        {target && fork && (
          <MessageActionsFork
            onFork={() => fork(target)}
            busy={actions.forkingRunId === entry.runId}
            disabled={actions.forkingRunId !== null}
          />
        )}
        {target && reply && <MessageActionsReply onReply={trigger => reply(target, trigger)} />}
        {markdown && assistantAction?.(markdown)}
        <details className="min-w-0">
          <summary className="cursor-pointer">Turn details</summary>
          <p className="mt-1 break-all">
            Run {entry.runId} · generation {entry.generation}
          </p>
          {entry.nativeTurnId && <p className="break-all">Native turn {entry.nativeTurnId}</p>}
        </details>
      </MessageActions>
      {forks.length > 0 && (
        <div
          data-slot="forked-to"
          className="text-muted-foreground flex flex-wrap items-center gap-x-2 gap-y-1 text-xs"
        >
          <GitFork aria-hidden className="size-3 shrink-0" />
          <span>Forked to</span>
          {forks.map(item => (
            <ChatReferenceChip
              key={item.id}
              target={{ taskId: item.taskId, conversationId: item.conversationId }}
              label={item.title}
            />
          ))}
        </div>
      )}
    </article>
  )
}

function TurnBlock({
  block,
  live,
  activePayload,
  payloadResults,
  payloadPending,
  onLoadPayload,
}: HydratedTurnProps & {
  readonly block: Exclude<ConversationTurnBlock, { readonly kind: 'tool' }>
  readonly live: boolean
}): React.JSX.Element {
  switch (block.kind) {
    case 'text':
      return (
        <div className="typeset break-words">
          <Markdown streaming={live}>{block.text}</Markdown>
        </div>
      )
    case 'thinking':
      return <ReasoningBlock text={block.text} streaming={block.streaming} />
    case 'plan':
      return <PlanBlock entries={block.entries} explanation={block.explanation} streaming={live} />
    case 'media':
      return <MediaBlock mediaType={block.mediaType} url={block.url} alt={block.alt} />
    case 'unavailable': {
      const owner = `event:${block.sequence}`
      const result = block.reference
        ? readPayload(payloadResults, payloadCacheKey(owner, payloadReferenceKey(block.reference)))
        : null
      const released = block.reference
        ? wasPayloadReleased(payloadResults, payloadCacheKey(owner, payloadReferenceKey(block.reference)))
        : false
      return (
        <div className="rounded border p-3 text-sm">
          <p className="text-muted-foreground">Assistant event #{block.sequence} has truncated content.</p>
          {block.reference ? (
            <PayloadControl
              reference={block.reference}
              owner={owner}
              active={activePayload}
              result={result}
              released={released}
              pending={payloadPending}
              onLoad={onLoadPayload}
            />
          ) : (
            <p className="text-muted-foreground mt-2" role="status">
              Full assistant event detail unavailable: its payload reference is invalid.
            </p>
          )}
        </div>
      )
    }
    case 'request':
      return <RequestRow block={block} live={live} />
    case 'notice':
      return <DriverContent event={block.event} />
  }
}

function ConversationStatusEntry({
  entry,
  connectionLabels,
  harnessKinds,
}: {
  readonly entry: ConversationStatusNotice
  readonly connectionLabels: ReadonlyMap<string, string>
  readonly harnessKinds: ReadonlyMap<string, string>
}): React.JSX.Element {
  if (entry.notice === 'delegationWake') return <DelegationWakeNotice delegation={entry.delegation} />
  if (entry.notice === 'contextHandoff' && entry.handoff) {
    const { source, target } = handoffEndpoints(entry.handoff, connectionLabels)
    return (
      <ContextHandoffNotice
        source={source}
        target={target}
        highWatermark={entry.handoff.highWatermark}
        truncated={entry.handoff.truncated}
        harnessKinds={harnessKinds}
      />
    )
  }
  if (entry.notice === 'newSession') {
    const from = entry.fromConnectionId ? connectionLabels.get(entry.fromConnectionId) : undefined
    const to = entry.toConnectionId ? connectionLabels.get(entry.toConnectionId) : undefined
    const label =
      from && to && from !== to
        ? `Agent connection changed: ${from} → ${to}. A fresh agent session started.`
        : to
          ? `Fresh agent session started with ${to}.`
          : 'Fresh agent session started.'
    return (
      <article className="text-muted-foreground py-2 text-center text-xs" aria-label="Agent session changed">
        {label}
      </article>
    )
  }
  const attention = ['runFailed', 'runUncertain', 'runRecoveryRequired'].includes(entry.event.kind)
  return (
    <article
      className={`max-w-[92%] rounded border px-3 py-2 text-sm ${attention ? 'border-destructive/50 bg-destructive/5' : 'bg-muted/40'}`}
      aria-label="Run status"
    >
      <p>{eventSummary(entry.event)}</p>
      {typeof entry.event.data.reason === 'string' && (
        <p className="text-destructive mt-1">{entry.event.data.reason}</p>
      )}
    </article>
  )
}

function PayloadControl({
  reference,
  owner,
  active,
  result,
  pending,
  onLoad,
  released = false,
}: {
  readonly reference: WorkspacePayloadReference
  readonly owner: string
  readonly active: PayloadTarget | null
  readonly result: PayloadResult | null
  readonly pending: boolean
  readonly onLoad: (reference: WorkspacePayloadReference, owner: string) => void
  readonly released?: boolean
}) {
  const isActive = active?.owner === owner && payloadReferenceKey(active.reference) === payloadReferenceKey(reference)
  const resolved = result?.owner === owner && result.key === payloadReferenceKey(reference) ? result.value : null
  return (
    <div className="mt-2 space-y-2">
      {resolved && 'content' in resolved && (
        <div className="typeset break-words">
          <Markdown>{resolved.content}</Markdown>
        </div>
      )}
      {resolved && 'data' in resolved && (
        <DriverContent
          event={decodeConversationEvent(resolved) ?? { kind: 'nativeNotice', message: 'Unrecognized event detail.' }}
        />
      )}
      {result?.owner === owner && result.key === payloadReferenceKey(reference) && result.error && (
        <p role="alert" className="text-destructive text-sm">
          {result.error}
        </p>
      )}
      {!resolved && released && (
        <p className="text-muted-foreground text-sm" role="status">
          Previously loaded content was released to stay within the per-Conversation cache. Reload it to view again.
        </p>
      )}
      {!resolved && (
        <button
          type="button"
          className="rounded-md border px-3 py-1.5 text-sm"
          disabled={pending && isActive}
          onClick={() => onLoad(reference, owner)}
        >
          {pending && isActive
            ? 'Loading full content…'
            : released
              ? 'Reload full content'
              : result?.error
                ? 'Retry loading full content'
                : 'Load full content'}
        </button>
      )}
    </div>
  )
}

function DriverContent({ event }: { readonly event: import('@watchtower/shared/schemas/execution').AgentDriverEvent }) {
  switch (event.kind) {
    case 'planUpdated':
      return <PlanBlock entries={event.entries} explanation={event.explanation} />
    case 'media':
      return <MediaBlock mediaType={event.mediaType} url={event.url} alt={event.alt} />
    case 'textDelta':
    case 'reasoningDelta':
      return (
        <div className="typeset break-words">
          <Markdown>{event.text}</Markdown>
        </div>
      )
    case 'toolStarted':
      return (
        <div className="space-y-1 text-sm">
          <p>
            Tool call <code>{event.toolCallId}</code>
          </p>
          {event.input && (
            <pre className="bg-muted max-h-80 overflow-auto rounded p-3 break-words whitespace-pre-wrap">
              {event.input}
            </pre>
          )}
          <p className="text-muted-foreground">Running</p>
        </div>
      )
    case 'toolUpdated':
      return (
        <div className="space-y-1 text-sm">
          <p>
            Tool call <code>{event.toolCallId}</code> · Updated
          </p>
          {event.output && (
            <pre className="bg-muted max-h-80 overflow-auto rounded p-3 break-words whitespace-pre-wrap">
              {event.output}
            </pre>
          )}
        </div>
      )
    case 'toolCompleted':
      return (
        <div className="space-y-1 text-sm">
          <p>
            Tool call <code>{event.toolCallId}</code> · {event.error ? 'Failed' : 'Completed'}
          </p>
          {event.error && <pre className="text-destructive break-words whitespace-pre-wrap">{event.error}</pre>}
        </div>
      )
    case 'turnFailed':
    case 'nativeNotice':
      return (
        <p
          className={
            event.kind === 'turnFailed'
              ? 'text-destructive text-sm break-words whitespace-pre-wrap'
              : 'text-sm break-words whitespace-pre-wrap'
          }
        >
          {event.message}
        </p>
      )
    case 'requestPending':
      return (
        <div className="space-y-2 text-sm">
          <p className="break-words whitespace-pre-wrap">{event.request.prompt}</p>
          {event.request.options?.map(option => (
            <p key={option.id} className="text-muted-foreground">
              {option.label}
            </p>
          ))}
        </div>
      )
    case 'requestResolved':
      return (
        <p className="text-sm">
          Request <code>{event.requestId}</code> resolved.
        </p>
      )
    case 'turnStarted':
      return null
    case 'capabilitiesUpdated':
      return <p className="text-muted-foreground text-sm">Agent controls updated.</p>
    case 'turnCompleted':
    case 'turnInterrupted':
      return <p className="text-sm">{driverEventSummary(event)}</p>
    case 'usageReported':
      return (
        <p className="text-muted-foreground text-sm">
          Usage {event.inputTokens ?? 0} input / {event.outputTokens ?? 0} output tokens
        </p>
      )
    case 'goalUpdated':
    case 'goalTurnStarted':
    case 'goalTurnCompleted':
    case 'sessionMetadataUpdated':
      return null
  }
}
