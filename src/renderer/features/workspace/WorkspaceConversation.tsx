import { ArrowUpRight, BotIcon } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { Markdown } from '@/renderer/components/Markdown'
import { MarkdownNavigationContext } from '@/renderer/components/markdown/MarkdownNavigation'
import { LoadingRegion, SkeletonLines } from '@/renderer/components/skeletons'
import { Skeleton } from '@/renderer/components/ui/skeleton'
import { TextTooltip } from '@/renderer/components/ui/tooltip'
import { useWorkspaceConnections } from '@/renderer/features/workspace/connection-hooks.js'
import {
  useWorkspaceConversation,
  useWorkspaceEvents,
  useWorkspacePayload,
} from '@/renderer/features/workspace/hooks.js'
import type { WorkspaceRequest } from '@/renderer/features/workspace/lib.js'
import type { CheckoutScope } from '@/shared/schemas/checkout-inspection.js'
import type { ConversationId, ProjectId, TaskId } from '@/shared/schemas/workspace.js'
import type {
  WorkspaceConversationPageItem,
  WorkspaceExecutionEvent,
  WorkspacePayloadReference,
  WorkspaceRunContext,
} from '@/shared/schemas/workspace-store.js'

import {
  canonicalPayload,
  type ConversationAssistantTurn,
  conversationCatchupRequest,
  type ConversationStatusNotice,
  type ConversationTurnBlock,
  type ConversationUserMessage,
  decodeConversationEvent,
  decodeConversationPayload,
  driverEventSummary,
  eventSummary,
  handoffEndpoints,
  isActiveRunStatus,
  mergeConversationItems,
  messagePayloadReference,
  projectConversationView,
} from './conversation-view.js'
import { type ParentTaskLink, useChatDelegationsById, useParentTaskLink } from './delegation/chat-delegation-hooks.js'
import { DelegationWakeNotice } from './delegation/DelegationWakeNotice.js'
import { useMarkdownImageLoader } from './markdown-navigation-hooks.js'
import {
  createPayloadCache,
  MAX_DISPLAY_PAYLOAD_BYTES,
  type PayloadCache,
  payloadExceedsDisplayLimit,
  readPayload,
  rememberPayload,
  wasPayloadReleased,
} from './payload-cache.js'
import { PromptMessageContent } from './PromptMessageContent.js'
import { optimisticUserMessage, submissionEcho } from './submission-state.js'
import { ActivityRow } from './timeline/ActivityRow.js'
import { ContextHandoffNotice } from './timeline/ContextHandoffNotice.js'
import { readExpandedFolds, readScrollAnchor, setFoldExpanded } from './timeline/conversation-memory.js'
import { DelegateRow } from './timeline/DelegateRow.js'
import { delegationStartId } from './timeline/delegation-tools.js'
import { DelegationRow } from './timeline/DelegationRow.js'
import { MediaBlock } from './timeline/MediaBlock.js'
import { MessageActions } from './timeline/MessageActions.js'
import { PlanBlock } from './timeline/PlanBlock.js'
import { ReasoningBlock } from './timeline/ReasoningBlock.js'
import { RequestRow } from './timeline/RequestRow.js'
import { buildTimelineMinimapItems } from './timeline/timeline-minimap.js'
import { buildTimelineRows, timelineRowType } from './timeline/timeline-rows.js'
import { TimelineHistoryControl } from './timeline/TimelineHistoryControl.js'
import { TimelineScroller } from './timeline/TimelineScroller.js'
import { turnCopyText } from './timeline/turn-segments.js'
import { TurnFoldRow, WorkGroupRow } from './timeline/WorkLog.js'
import { useConversationSubmissionReconcile } from './use-conversation-submission-reconcile.js'
import { usePendingStart } from './use-pending-start.js'

const PAGE_SIZE = 100
const PAYLOAD_CHUNK_SIZE = 65_536

type ResolvedPayload = ReturnType<typeof decodeConversationPayload>
type PayloadResult = {
  readonly key: string
  readonly owner: string
  readonly value: ResolvedPayload
  readonly error: string | null
}
type Transcript = { readonly conversationId: ConversationId; readonly items: WorkspaceConversationPageItem[] }

function rememberPayloadResult(
  setResults: React.Dispatch<React.SetStateAction<PayloadCache<PayloadResult>>>,
  result: PayloadResult,
  bytes: number,
): void {
  const cacheKey = payloadCacheKey(result.owner, result.key)
  setResults(current => rememberPayload(current, cacheKey, result, bytes, cacheKey))
}

const initialRequest = (conversationId: ConversationId): WorkspaceRequest<'workspace:readConversationPage'> => ({
  conversationId,
  afterSequence: 0,
  direction: 'backward',
  limit: PAGE_SIZE,
})

function referenceKey(reference: WorkspacePayloadReference): string {
  return `${reference.kind}:${reference.id}:${reference.digest}`
}

function payloadCacheKey(owner: string, key: string): string {
  return `${owner}|${key}`
}

/** Read-only durable transcript for one Conversation. */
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
}: {
  readonly conversationId: ConversationId
  readonly workspacePath?: string | undefined
  readonly onOpenFile?: ((path: string) => void) | undefined
  readonly scope?: CheckoutScope | undefined
  readonly sessionIdsByRunId?: ReadonlyMap<string, string | null> | undefined
  readonly runContextsByRunId?: ReadonlyMap<string, WorkspaceRunContext> | undefined
  readonly promptCommands?: readonly string[] | undefined
  /** Rendered as the first timeline row, for example a side chat's context divider. */
  readonly leading?: React.ReactNode | undefined
  readonly onOpenParentTask?: ((taskId: TaskId) => void) | undefined
  readonly coach?: { readonly assistantAction: (markdown: string) => React.ReactNode } | undefined
}): React.JSX.Element {
  const loadImage = useMarkdownImageLoader(scope ?? null)
  const navigation = useMemo(
    () => ({ workspacePath, openFile: onOpenFile, loadImage }),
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
}: {
  readonly conversationId: ConversationId
  readonly projectId?: ProjectId | undefined
  readonly sessionIdsByRunId?: ReadonlyMap<string, string | null>
  readonly runContextsByRunId?: ReadonlyMap<string, WorkspaceRunContext>
  readonly promptCommands?: readonly string[]
  readonly leading?: React.ReactNode
  readonly onOpenParentTask?: ((taskId: TaskId) => void) | undefined
  readonly coach?: { readonly assistantAction: (markdown: string) => React.ReactNode } | undefined
}): React.JSX.Element {
  const { projection, stream } = useWorkspaceEvents()
  const connections = useWorkspaceConnections()
  const connectionLabels = useMemo(
    () =>
      new Map(connections.data?.items.map(connection => [connection.connectionId, connection.label] as const) ?? []),
    [connections.data?.items],
  )
  const harnessKinds = useMemo(
    () =>
      new Map(connections.data?.items.map(connection => [connection.connectionId, connection.harnessKind] as const)),
    [connections.data?.items],
  )
  const { submissions, messageKeys, reconcile } = usePendingStart()
  const submission = submissions[conversationId] ?? null
  const [transcript, setTranscript] = useState<Transcript>({ conversationId, items: [] })
  const items = transcript.items
  const taskId = items[0]?.event.taskId ?? null
  const parentTask = useParentTaskLink(projectId ?? null, leading == null ? taskId : null, onOpenParentTask)
  const hasLeading = leading != null || parentTask !== null
  const delegationsById = useChatDelegationsById(coach ? null : taskId)
  const [openingAnchor] = useState(() => readScrollAnchor(conversationId))
  const restoredAnchor = useRef(openingAnchor === null)
  const [highWatermark, setHighWatermark] = useState(0)
  const [hasOlderHistory, setHasOlderHistory] = useState(false)
  const [olderRequest, setOlderRequest] = useState<WorkspaceRequest<'workspace:readConversationPage'> | null>(null)
  const [activeRequest, setActiveRequest] = useState<WorkspaceRequest<'workspace:readConversationPage'> | null>(() =>
    initialRequest(conversationId),
  )
  const [processedRequest, setProcessedRequest] = useState<string | null>(null)
  const [expandedFolds, setExpandedFolds] = useState<ReadonlySet<string>>(() => readExpandedFolds(conversationId))
  const [disclosureChoices, setDisclosureChoices] = useState<Readonly<Record<string, boolean>>>({})
  const [preservedWorkTurns, setPreservedWorkTurns] = useState<ReadonlySet<string>>(() => new Set())
  const onDisclosureChange = useCallback((key: string, open: boolean, turnId: string, withinFold: boolean) => {
    setDisclosureChoices(current => ({ ...current, [key]: open }))
    if (!withinFold) setPreservedWorkTurns(current => new Set(current).add(turnId))
  }, [])
  const conversationRequest = activeRequest
  const conversation = useWorkspaceConversation(conversationRequest)
  const [activePayload, setActivePayload] = useState<{
    readonly reference: WorkspacePayloadReference
    readonly owner: string
  } | null>(null)
  const [payloadRequest, setPayloadRequest] = useState<WorkspaceRequest<'workspace:readWorkspacePayload'> | null>(null)
  const [payloadJson, setPayloadJson] = useState('')
  const [payloadByteLength, setPayloadByteLength] = useState(0)
  const [payloadProcessedRequest, setPayloadProcessedRequest] = useState<string | null>(null)
  const [payloadResults, setPayloadResults] = useState<PayloadCache<PayloadResult>>(() => createPayloadCache())
  const payloadIdentityRef = useRef<string | null>(null)
  const payload = useWorkspacePayload(payloadRequest)
  const payloadPending = payloadRequest !== null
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
    ],
  )

  const requestKey = conversationRequest ? JSON.stringify(conversationRequest) : null
  useEffect(() => {
    if (!conversationRequest || !conversation.data || !requestKey || processedRequest === requestKey) return
    const page = conversation.data
    const nextRequest = conversation.nextRequest
    setTranscript(current => ({
      conversationId,
      items: mergeConversationItems(current.items, page.items),
    }))
    setProcessedRequest(requestKey)
    if (conversationRequest.direction === 'backward') {
      if (conversationRequest.beforeSequence === undefined) setHighWatermark(page.highWatermark)
      setOlderRequest(nextRequest)
      setHasOlderHistory(nextRequest !== null)
      setActiveRequest(null)
    } else {
      setHighWatermark(conversationRequest.throughSequence ?? page.highWatermark)
      setActiveRequest(nextRequest)
    }
  }, [conversation.data, conversation.nextRequest, conversationRequest, conversationId, processedRequest, requestKey])

  const payloadRequestKey = payloadRequest ? JSON.stringify(payloadRequest) : null
  useEffect(() => {
    if (!payload.error || !activePayload || !payloadRequest) return
    rememberPayloadResult(
      setPayloadResults,
      {
        key: referenceKey(activePayload.reference),
        owner: activePayload.owner,
        value: null,
        error: payload.error,
      },
      0,
    )
    setPayloadRequest(null)
    setPayloadJson('')
    setPayloadByteLength(0)
  }, [activePayload, payload.error, payloadRequest])

  useEffect(() => {
    if (
      !activePayload ||
      !payloadRequest ||
      !payload.data ||
      !payloadRequestKey ||
      payloadProcessedRequest === payloadRequestKey
    )
      return
    const owner = activePayload.owner
    const key = referenceKey(activePayload.reference)
    const chunkBytes = new TextEncoder().encode(payload.data.json).byteLength
    if (payloadExceedsDisplayLimit(payloadByteLength, chunkBytes, payload.data.total, MAX_DISPLAY_PAYLOAD_BYTES)) {
      rememberPayloadResult(
        setPayloadResults,
        { key, owner, value: null, error: 'Full content exceeds the 8 MiB individual display limit.' },
        0,
      )
      setPayloadRequest(null)
      setPayloadProcessedRequest(payloadRequestKey)
      setPayloadJson('')
      setPayloadByteLength(0)
      return
    }
    if (payload.data.total < 0 || payloadJson.length + payload.data.json.length > payload.data.total) {
      rememberPayloadResult(
        setPayloadResults,
        {
          key,
          owner,
          value: null,
          error: 'Payload length did not match its reference.',
        },
        0,
      )
      setPayloadRequest(null)
      setPayloadProcessedRequest(payloadRequestKey)
      setPayloadJson('')
      setPayloadByteLength(0)
      return
    }
    const assembled = payloadJson + payload.data.json
    setPayloadJson(assembled)
    const assembledBytes = payloadByteLength + chunkBytes
    setPayloadByteLength(assembledBytes)
    setPayloadProcessedRequest(payloadRequestKey)
    if (payload.data.nextAfterOffset !== null) {
      setPayloadRequest({
        reference: activePayload.reference,
        afterOffset: payload.data.nextAfterOffset,
        limit: PAYLOAD_CHUNK_SIZE,
      })
      return
    }
    if (assembled.length !== payload.data.total) {
      rememberPayloadResult(setPayloadResults, { key, owner, value: null, error: 'Payload was incomplete.' }, 0)
      setPayloadRequest(null)
      setPayloadJson('')
      setPayloadByteLength(0)
      return
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(assembled)
    } catch {
      rememberPayloadResult(setPayloadResults, { key, owner, value: null, error: 'Payload was not valid JSON.' }, 0)
      setPayloadRequest(null)
      setPayloadJson('')
      setPayloadByteLength(0)
      return
    }
    void crypto.subtle
      .digest('SHA-256', new TextEncoder().encode(canonicalPayload(parsed)))
      .then(digest => {
        if (payloadIdentityRef.current !== `${conversationId}|${key}`) return
        const actual = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('')
        const digestMatches = actual === activePayload.reference.digest
        const value = digestMatches ? decodeConversationPayload(activePayload.reference, assembled) : null
        rememberPayloadResult(
          setPayloadResults,
          {
            key,
            owner,
            value,
            error: !digestMatches
              ? 'Payload digest did not match its reference.'
              : value
                ? null
                : 'Payload type or identity did not match its reference.',
          },
          value === null ? 0 : assembledBytes,
        )
        setPayloadRequest(null)
        setPayloadJson('')
        setPayloadByteLength(0)
      })
      .catch(() => {
        if (payloadIdentityRef.current !== `${conversationId}|${key}`) return
        rememberPayloadResult(
          setPayloadResults,
          {
            key,
            owner,
            value: null,
            error: 'Unable to verify payload identity.',
          },
          0,
        )
        setPayloadRequest(null)
        setPayloadJson('')
        setPayloadByteLength(0)
      })
  }, [
    activePayload,
    conversationId,
    payload.data,
    payloadJson,
    payloadByteLength,
    payloadProcessedRequest,
    payloadRequest,
    payloadRequestKey,
  ])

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
  useEffect(() => {
    if (activeRequest || conversation.error) return
    if (!restoredAnchor.current) {
      if (
        readScrollAnchor(conversationId) === null ||
        rows.some(row => row.id === openingAnchor?.messageId) ||
        !olderRequest
      ) {
        restoredAnchor.current = true
      } else {
        setProcessedRequest(null)
        setActiveRequest(olderRequest)
        return
      }
    }
    const request = conversationCatchupRequest(
      conversationId,
      highWatermark,
      projection.lastAppliedSequence,
      false,
      PAGE_SIZE,
    )
    if (!request) return
    setProcessedRequest(null)
    setActiveRequest(request)
  }, [
    activeRequest,
    conversation.error,
    conversationId,
    highWatermark,
    olderRequest,
    openingAnchor,
    projection.lastAppliedSequence,
    rows,
  ])
  // Rendering follows the loaded pages. Older pages prepend, and the timeline keeps the reader's anchor.
  const loadPayload = (reference: WorkspacePayloadReference, owner: string) => {
    payloadIdentityRef.current = `${conversationId}|${referenceKey(reference)}`
    setActivePayload({ reference, owner })
    setPayloadJson('')
    setPayloadByteLength(0)
    setPayloadProcessedRequest(null)
    setPayloadRequest({ reference, afterOffset: 0, limit: PAYLOAD_CHUNK_SIZE })
  }

  const toggleFold = useCallback(
    (key: string, open: boolean) => {
      setExpandedFolds(current => {
        const next = new Set(current)
        if (open) next.add(key)
        else next.delete(key)
        return next
      })
      setFoldExpanded(conversationId, key, open)
    },
    [conversationId],
  )

  const getPayloadResult = (owner: string, reference: WorkspacePayloadReference): PayloadResult | null =>
    readPayload(payloadResults, payloadCacheKey(owner, referenceKey(reference)))

  const wasPayloadPreviouslyReleased = (owner: string, reference: WorkspacePayloadReference): boolean =>
    wasPayloadReleased(payloadResults, payloadCacheKey(owner, referenceKey(reference)))

  if (conversation.status === 'loading' && processedRequest === null && rows.length === 0) {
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
  if (conversation.error && rows.length === 0) {
    return (
      <div className="text-destructive p-5 text-sm" role="alert">
        {conversation.error}
      </div>
    )
  }

  const showsOlderControl = hasOlderHistory && olderRequest !== null
  const loadingOlder =
    activeRequest?.direction === 'backward' &&
    activeRequest.beforeSequence !== undefined &&
    conversation.status === 'loading' &&
    items.length > 0

  return (
    <section
      className="flex min-h-0 flex-col"
      aria-label="Conversation history"
      aria-busy={activeRequest !== null}
      data-history-start={items[0]?.event.sequence}
    >
      {conversation.error && (
        <p className="text-destructive p-3 text-sm" role="alert">
          {conversation.error}
        </p>
      )}
      {stream.status === 'reconnecting' && (
        <p className="text-muted-foreground px-4 py-2 text-xs" role="status">
          Reconnecting to new conversation activity…
        </p>
      )}
      {rows.length === 0 && processedRequest !== null ? (
        <p className="text-muted-foreground p-5 text-sm">Send a message to start the conversation.</p>
      ) : (
        <TimelineScroller
          conversationId={conversationId}
          rows={rows}
          getRowType={timelineRowType}
          extraData={timelineExtraData}
          historyExhausted={processedRequest !== null && !hasOlderHistory && activeRequest?.direction !== 'backward'}
          minimapItems={minimapItems}
          header={
            <TimelineHistoryControl
              hasMore={showsOlderControl}
              loading={loadingOlder}
              onLoadEarlier={() => {
                if (activeRequest !== null || !olderRequest) return
                setProcessedRequest(null)
                setActiveRequest(olderRequest)
              }}
            />
          }
          renderRow={row => {
            if (row.kind === 'leading') return leading ?? (parentTask && <DelegatedByOrigin parent={parentTask} />)
            if (row.kind === 'user') {
              const entry = row.entry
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
              return <AssistantTurnEnd entry={row.turn} assistantAction={coach?.assistantAction} />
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
            return <div className="w-full px-1">{content}</div>
          }}
        />
      )}
    </section>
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
  readonly activePayload: { readonly reference: WorkspacePayloadReference; readonly owner: string } | null
  readonly payloadResult: {
    readonly key: string
    readonly owner: string
    readonly value: ResolvedPayload
    readonly error: string | null
  } | null
  readonly released: boolean
  readonly payloadPending: boolean
  readonly onLoadPayload: (reference: WorkspacePayloadReference, owner: string) => void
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
    payloadResult?.owner === `message:${message.id}` && reference && payloadResult.key === referenceKey(reference)
      ? payloadResult.value
      : null
  let content: string | undefined = message.content
  if (message.payloadTruncated) {
    content = fullMessage && 'content' in fullMessage ? fullMessage.content : undefined
  }
  return (
    <article className="group/message relative mb-6 ml-auto max-w-[85%] space-y-1" aria-label="User message">
      <PromptMessageContent content={content} attachments={message.attachments} commands={promptCommands} />
      {reference && content === undefined && (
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
        className="bg-popover absolute right-0 -bottom-6 z-20 justify-end rounded-md px-1 shadow-sm"
        copyText={content ? content : null}
        copyLabel="Copy message"
        timestamp={message.createdAt}
      />
      {delivery && delivery !== 'sent' && (
        <p className="text-muted-foreground text-xs" role="status">
          {delivery === 'sending' ? 'Sending…' : 'Reconnecting…'}
        </p>
      )}
    </article>
  )
}

interface HydratedTurnProps {
  readonly activePayload: { readonly reference: WorkspacePayloadReference; readonly owner: string } | null
  readonly payloadResults: PayloadCache<PayloadResult>
  readonly payloadPending: boolean
  readonly onLoadPayload: (reference: WorkspacePayloadReference, owner: string) => void
}

export function AssistantTurnEnd({
  entry,
  assistantAction,
}: {
  readonly entry: ConversationAssistantTurn
  readonly assistantAction?: ((markdown: string) => React.ReactNode) | undefined
}): React.JSX.Element {
  const streaming = isActiveRunStatus(entry.run.status)
  const copyText = streaming ? '' : turnCopyText(entry)
  const markdown =
    !streaming && assistantAction
      ? entry.blocks.flatMap(block => (block.kind === 'text' && block.text.trim() ? [block.text] : [])).join('\n\n')
      : ''
  return (
    <article className="group/message w-full space-y-3 px-1 py-1" aria-label="Assistant turn">
      <span className="sr-only">Durable event sequences {entry.audit.map(event => event.sequence).join(', ')}</span>
      <MessageActions copyText={copyText ? copyText : null} copyLabel="Copy response" timestamp={entry.occurredAt}>
        {markdown && assistantAction?.(markdown)}
        <details className="min-w-0">
          <summary className="cursor-pointer">Turn details</summary>
          <p className="mt-1 break-all">
            Run {entry.runId} · generation {entry.generation}
          </p>
          {entry.nativeTurnId && <p className="break-all">Native turn {entry.nativeTurnId}</p>}
        </details>
      </MessageActions>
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
        ? readPayload(payloadResults, payloadCacheKey(owner, referenceKey(block.reference)))
        : null
      const released = block.reference
        ? wasPayloadReleased(payloadResults, payloadCacheKey(owner, referenceKey(block.reference)))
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
  readonly active: { readonly reference: WorkspacePayloadReference; readonly owner: string } | null
  readonly result: {
    readonly key: string
    readonly owner: string
    readonly value: ResolvedPayload
    readonly error: string | null
  } | null
  readonly pending: boolean
  readonly onLoad: (reference: WorkspacePayloadReference, owner: string) => void
  readonly released?: boolean
}) {
  const isActive = active?.owner === owner && referenceKey(active.reference) === referenceKey(reference)
  const resolved = result?.owner === owner && result.key === referenceKey(reference) ? result.value : null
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
      {result?.owner === owner && result.key === referenceKey(reference) && result.error && (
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

function DriverContent({ event }: { readonly event: import('@/shared/schemas/execution.js').AgentDriverEvent }) {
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
