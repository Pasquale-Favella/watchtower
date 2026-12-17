import * as Clock from 'effect/Clock'
import * as Context from 'effect/Context'
import * as DateTime from 'effect/DateTime'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'

import { type DelegationCallerScope, matchesModelSearch } from '@/core/application/commands/delegation-service.js'
import { ExecutionService } from '@/core/application/commands/execution-service.js'
import { queuedHeadDisposition } from '@/core/application/execution/queued-follow-up.js'
import {
  NO_PROJECT_NAME,
  type OpenTargetConnection,
  type OpenTargetProject,
  resolveOpenTargetProject,
  resolveOpenTargetRun,
} from '@/core/domain/chats/open-target.js'
import { ACCESS_MODE_RANK, narrowChildAccessMode } from '@/core/domain/delegation/access-narrowing.js'
import { agentDriverAccessModes, UnsupportedAgentOperation } from '@/core/ports/agent-driver.js'
import { AgentDriverRegistry } from '@/core/ports/agent-driver-registry.js'
import { IdGenerator } from '@/core/ports/id-generator.js'
import { WorkspaceStore } from '@/core/ports/workspace-store.js'
import { chatLinkHref, chatLinkLabel } from '@/shared/chat-links.js'
import { chatMessageBody, chatMessagePrompt, chatOpenPrompt } from '@/shared/chat-message-text.js'
import { taskTitleFromPrompt } from '@/shared/lib/task-title.js'
import {
  CHAT_MESSAGE_MAX_HOPS,
  CHAT_OPEN_MAX_DEPTH,
  CHAT_OPEN_MAX_PER_RUN,
  CHAT_READ_MESSAGE_MAX_CHARS,
  CHAT_TITLE_MAX_CHARS,
  CHAT_WAIT_MAX_MS,
  type ChatActivity,
  type ChatDelivery,
  ChatMessageError,
  type ChatMessageSender,
} from '@/shared/schemas/chat-messages.js'
import type { AgentAccessMode, AgentRunStatus } from '@/shared/schemas/execution.js'
import { agentDriverEventSchema, DEFAULT_AGENT_ACCESS_MODE } from '@/shared/schemas/execution.js'
import type { AgentRunId, ConversationId, ProjectId, TaskId } from '@/shared/schemas/workspace.js'
import type {
  WorkspaceExecutionEvent,
  WorkspaceSnapshot,
  WorkspaceTaskDetail,
} from '@/shared/schemas/workspace-store.js'
import { WorkspaceStoreError } from '@/shared/schemas/workspace-store.js'
import { normalizeSearchQuery } from '@/shared/search-ranking.js'

const decodeAgentDriverEvent = Schema.decodeUnknownOption(agentDriverEventSchema)

/** A chat another chat's agent addresses: a Task, and optionally one of its Conversations. */
export interface ChatAddress {
  readonly chat: string
  readonly conversation?: string | undefined
}

export interface ChatSummary {
  readonly chat: TaskId
  readonly conversation: ConversationId
  readonly title: string
  readonly project: string
  /** A Markdown link the agent repeats verbatim to name the chat in its reply. */
  readonly link: string
  readonly activity: ChatActivity
}

export interface ChatListing {
  readonly items: ReadonlyArray<Omit<ChatSummary, 'conversation'> & { readonly updatedAt: string }>
  readonly truncated: boolean
}

export interface ChatMessageView {
  readonly role: 'user' | 'agent'
  /** The sending chat's title when another chat's agent wrote the message. */
  readonly from?: string | undefined
  readonly text: string
  readonly truncated: boolean
}

export interface ChatTranscript extends ChatSummary {
  readonly messages: ReadonlyArray<ChatMessageView>
  /** Pass as `before` to read older messages; absent when none are left. */
  readonly before?: number | undefined
}

export interface SendChatMessageRequest extends ChatAddress {
  readonly message: string
  readonly mode: 'auto' | 'queue' | 'steer'
  readonly clientRequestId?: string | undefined
}

export interface ChatSendResult extends ChatSummary {
  readonly delivery: ChatDelivery
  readonly accessMode: AgentAccessMode
  readonly next: string
}

export interface ChatWaitResult extends ChatSummary {
  readonly timedOut: boolean
  readonly reply?: ChatMessageView | undefined
  readonly next?: string | undefined
}

/** Normalized `chat_open` request. Every choice is optional and defaults to the opener's (ADR 0057). */
export interface OpenChatRequest {
  readonly message: string
  readonly title?: string | undefined
  readonly project?: string | undefined
  readonly connection?: string | undefined
  readonly model?: string | undefined
  readonly effort?: string | undefined
  readonly accessMode?: AgentAccessMode | undefined
  readonly reportBack?: boolean | undefined
  readonly clientRequestId?: string | undefined
}

export interface ChatOpenResult extends ChatSummary {
  /** `existing` when a retry with the same client request id found the chat its first call opened. */
  readonly delivery: 'started' | 'existing'
  readonly accessMode: AgentAccessMode
  readonly connection: string
  readonly model?: string | undefined
  readonly effort?: string | undefined
  readonly next: string
}

/** What `chat_open` can target from the calling Run, and what an omitted choice inherits. */
export interface ChatOpenCapabilities {
  readonly accessMode: AgentAccessMode
  readonly current: {
    readonly project: string
    readonly connection: string
    readonly model?: string | undefined
    readonly effort?: string | undefined
  }
  readonly projects: ReadonlyArray<{ readonly id: string; readonly name: string; readonly current: boolean }>
  readonly connections: ReadonlyArray<{
    readonly connectionId: string
    readonly label: string
    readonly accessModes: ReadonlyArray<AgentAccessMode>
    readonly models: ReadonlyArray<{
      readonly id: string
      readonly label: string
      readonly modes?: ReadonlyArray<{ readonly id: string }> | undefined
    }>
    readonly modelCount: number
    readonly modelsKnown: boolean
  }>
  readonly opensLeft: number
}

export interface ChatMessageServiceOptions {
  /** The execution owner epoch, needed to steer a running chat. Absent means messages always queue. */
  readonly ownerEpoch?: number | undefined
  /** Connections a chat opened by `chat_open` may run on, with their cached model catalogs. Absent means none. */
  readonly loadConnections?: (() => Effect.Effect<ReadonlyArray<OpenTargetConnection>>) | undefined
}

const LIVE_CALLER_STATUSES: ReadonlyArray<AgentRunStatus> = ['starting', 'running', 'awaitingInput']
const RUNNING_STATUSES: ReadonlyArray<AgentRunStatus> = ['starting', 'running', 'interruptRequested']
const RUN_SCAN = 200
const READ_PAGE = 200
const LIST_SCAN_MAX = 500

const NEXT_SENT =
  "Its answer is that chat's next turn. Call chat_wait to read it only if this turn needs it; otherwise continue or end your turn."
const NEXT_HELD =
  "The chat's last run did not finish, so the message waits until the user resumes that chat. Do not resend it."
const NEXT_WAIT = 'Still working. Call chat_wait again only if this turn needs the reply; otherwise end your turn.'
const NEXT_OPENED =
  'The chat runs on its own and the user can follow it from its link. Read it with chat_read or chat_wait only if this turn needs it.'
const NEXT_OPENED_REPORT =
  'Its agent messages this chat with its result when done, which starts a turn here. Do not poll; continue other work or end your turn.'
const PROJECT_SCAN_MAX = 500
const CONNECTION_SCAN_MAX = 64

const storeFailure = (error: WorkspaceStoreError) =>
  error.code === 'not-found'
    ? new ChatMessageError({ code: 'not-found', message: 'That chat was not found. Use chat_list to find chats.' })
    : new ChatMessageError({ code: 'unavailable', message: 'Chats are unavailable right now.' })

const notFound = () =>
  new ChatMessageError({ code: 'not-found', message: 'That chat was not found. Use chat_list to find chats.' })

/** The Markdown link that names a chat in agent replies and renders as a chip in the timeline. */
const chatLink = (title: string, taskId: string, conversationId: string) =>
  `[${chatLinkLabel(title)}](${chatLinkHref({ taskId, conversationId })})`

/** A chat's activity in one Conversation, from its newest Run and its queued follow-ups. */
export function chatActivity(snapshot: WorkspaceSnapshot, conversationId: ConversationId): ChatActivity {
  const contexts = new Map((snapshot.runContexts ?? []).map(context => [context.runId, context]))
  const latest = snapshot.runs
    .filter(run => contexts.get(run.id)?.conversationId === conversationId)
    .sort((left, right) => right.submittedAt.localeCompare(left.submittedAt))[0]
  if (latest && RUNNING_STATUSES.includes(latest.status)) return 'running'
  if (latest?.status === 'awaitingInput') return 'waiting'
  if (latest?.status === 'queued') return 'queued'
  const queued = (snapshot.queuedFollowUps ?? []).some(item => item.conversationId === conversationId && !item.held)
  return queued ? 'queued' : 'idle'
}

/** The status of the newest Run in one Conversation, or undefined when it has none in the snapshot. */
export function latestRunStatus(
  snapshot: WorkspaceSnapshot,
  conversationId: ConversationId,
): AgentRunStatus | undefined {
  const contexts = new Map((snapshot.runContexts ?? []).map(context => [context.runId, context]))
  return snapshot.runs
    .filter(run => contexts.get(run.id)?.conversationId === conversationId)
    .sort((left, right) => right.submittedAt.localeCompare(left.submittedAt))[0]?.status
}

interface TranscriptMessage {
  role: 'user' | 'agent'
  runId: string | null
  from?: string
  /** The chat whose agent sent a user message, when another chat's agent wrote it. */
  senderTaskId?: string
  text: string
  sequence: number
}

/** Messages of a Conversation page, oldest first, with each Run's streamed text joined into one agent message. */
function transcriptMessages(
  items: ReadonlyArray<{
    readonly event: {
      readonly sequence: number
      readonly kind: string
      readonly runId: string
      readonly payloadTruncated?: boolean | undefined
      readonly data: Record<string, unknown>
    }
    readonly userMessage?:
      | {
          readonly content: string
          readonly origin?: string | undefined
          readonly chatSender?: ChatMessageSender | undefined
        }
      | undefined
  }>,
): Array<TranscriptMessage> {
  const messages: Array<TranscriptMessage> = []
  for (const item of [...items].sort((left, right) => left.event.sequence - right.event.sequence)) {
    if (item.userMessage) {
      const sender = item.userMessage.origin === 'chat' ? item.userMessage.chatSender : undefined
      messages.push({
        role: 'user',
        runId: null,
        ...(sender ? { from: sender.title, senderTaskId: sender.taskId } : {}),
        text: sender ? chatMessageBody(item.userMessage.content) : item.userMessage.content,
        sequence: item.event.sequence,
      })
      continue
    }
    const event = item.event
    if (event.kind !== 'driverEvent' || event.payloadTruncated) continue
    const decoded = decodeAgentDriverEvent(event.data['event'])
    if (Option.isNone(decoded) || decoded.value.kind !== 'textDelta') continue
    const last = messages.at(-1)
    if (last?.role === 'agent' && last.runId === event.runId) last.text += decoded.value.text
    else messages.push({ role: 'agent', runId: event.runId, text: decoded.value.text, sequence: event.sequence })
  }
  return messages.filter(message => message.text.trim().length > 0)
}

/** A long agent message keeps its end, where the answer is; a long user message keeps its start. */
function boundedMessage(message: { role: 'user' | 'agent'; from?: string; text: string }): ChatMessageView {
  const truncated = message.text.length > CHAT_READ_MESSAGE_MAX_CHARS
  const text = !truncated
    ? message.text
    : message.role === 'agent'
      ? message.text.slice(-CHAT_READ_MESSAGE_MAX_CHARS)
      : message.text.slice(0, CHAT_READ_MESSAGE_MAX_CHARS)
  return { role: message.role, ...(message.from ? { from: message.from } : {}), text, truncated }
}

/**
 * Chat messages: one chat's agent lists, reads and messages another chat in Watchtower through the orchestration
 * tools (ADR 0051). The caller is the Run bound to the endpoint, never a tool argument. A message enters the target
 * Conversation on its follow-up queue, so it follows the same hold rule as any follow-up, and its Run never runs with
 * broader access than the Run that sent it.
 */
export class ChatMessageService extends Context.Service<
  ChatMessageService,
  {
    readonly list: (
      caller: DelegationCallerScope,
      query: {
        readonly search?: string | undefined
        readonly allProjects?: boolean | undefined
        readonly limit: number
      },
    ) => Effect.Effect<ChatListing, ChatMessageError>
    readonly read: (
      caller: DelegationCallerScope,
      query: ChatAddress & { readonly limit: number; readonly before?: number | undefined },
    ) => Effect.Effect<ChatTranscript, ChatMessageError>
    readonly send: (
      caller: DelegationCallerScope,
      request: SendChatMessageRequest,
    ) => Effect.Effect<ChatSendResult, ChatMessageError>
    readonly wait: (
      caller: DelegationCallerScope,
      request: ChatAddress & { readonly timeoutMs: number },
    ) => Effect.Effect<ChatWaitResult, ChatMessageError>
    /** Opens a new top-level chat with a first message from the calling chat's agent and starts its first Run. */
    readonly open: (
      caller: DelegationCallerScope,
      request: OpenChatRequest,
    ) => Effect.Effect<ChatOpenResult, ChatMessageError>
    /** Projects, connections, models and efforts `open` accepts, and what an omitted choice inherits. */
    readonly capabilities: (
      caller: DelegationCallerScope,
      search?: string | undefined,
    ) => Effect.Effect<ChatOpenCapabilities, ChatMessageError>
    /** Every committed execution event. A waiter on the event's Task re-reads that chat; nothing else is read. */
    readonly observe: (event: WorkspaceExecutionEvent) => Effect.Effect<void>
    /** A Run left its worker, including a launch that failed before any event; waiters on its Task re-read it. */
    readonly runFinished: (claim: { readonly taskId: TaskId }) => Effect.Effect<void>
  }
>()('watchtower/core/application/ChatMessageService') {
  static readonly layer = (options: ChatMessageServiceOptions = {}) =>
    Layer.effect(
      ChatMessageService,
      Effect.gen(function* () {
        const store = yield* WorkspaceStore
        const ids = yield* IdGenerator
        const execution = yield* ExecutionService
        const drivers = yield* AgentDriverRegistry

        const now = Effect.map(DateTime.now, DateTime.formatIso)

        /**
         * `chat_wait` callers, by the Task they wait on. A committed event or a finished Run on that Task completes
         * every signal registered for it; each waiter then reads the chat again and registers anew if it still works.
         */
        const waiters = new Map<TaskId, Set<Deferred.Deferred<undefined>>>()
        const register = (taskId: TaskId, signal: Deferred.Deferred<undefined>) =>
          Effect.sync(() => {
            const set = waiters.get(taskId) ?? new Set()
            set.add(signal)
            waiters.set(taskId, set)
          })
        const unregister = (taskId: TaskId, signal: Deferred.Deferred<undefined>) =>
          Effect.sync(() => {
            const set = waiters.get(taskId)
            set?.delete(signal)
            if (set?.size === 0) waiters.delete(taskId)
          })
        const signalTask = (taskId: TaskId) =>
          Effect.suspend(() => {
            const set = waiters.get(taskId)
            if (!set) return Effect.void
            waiters.delete(taskId)
            return Effect.forEach(set, signal => Deferred.succeed(signal, undefined), { discard: true })
          })

        const accessModesOf = (driverId: string) =>
          drivers.resolve(driverId).pipe(
            Effect.map(driver => agentDriverAccessModes(driver)),
            Effect.catch(() => Effect.succeed([DEFAULT_AGENT_ACCESS_MODE])),
          )

        const isCoachProject = (projectId: ProjectId) =>
          store.getProject(projectId).pipe(
            Effect.map(detail => detail.project.isCoach === true),
            Effect.mapError(storeFailure),
          )

        /** The calling Run must still be live; a Coach run and a Delegated Task do not message chats. */
        const liveCaller = Effect.fn('ChatMessageService.liveCaller')(function* (caller: DelegationCallerScope) {
          const snapshot = yield* store.readTaskSnapshot(caller.taskId, RUN_SCAN).pipe(Effect.mapError(storeFailure))
          const run = snapshot.runs.find(item => item.id === caller.runId)
          if (!run || !LIVE_CALLER_STATUSES.includes(run.status))
            return yield* new ChatMessageError({ code: 'caller-not-active', message: 'This run is not active.' })
          if (yield* isCoachProject(snapshot.task.projectId))
            return yield* new ChatMessageError({ code: 'caller-not-active', message: 'This run cannot message chats.' })
          const link = yield* store.getDelegationByChildTask(caller.taskId).pipe(Effect.mapError(storeFailure))
          if (link)
            return yield* new ChatMessageError({
              code: 'invalid-request',
              message: 'A delegated task reports to its parent through its result, not through chat messages.',
            })
          return snapshot
        })

        /** The hop of a message this Run sends: one past the chat message that started it, or 1. */
        const nextHop = Effect.fn('ChatMessageService.nextHop')(function* (caller: DelegationCallerScope) {
          const page = yield* store
            .readConversationPage(caller.conversationId, 0, READ_PAGE, undefined, { direction: 'backward' })
            .pipe(Effect.mapError(storeFailure))
          const started = page.items.find(item => item.event.runId === caller.runId && item.userMessage)?.userMessage
          return started?.origin === 'chat' && started.chatSender ? started.chatSender.hop + 1 : 1
        })

        const readDetail = Effect.fn('ChatMessageService.readDetail')(function* (taskId: TaskId) {
          return yield* store.readTaskDetail(taskId).pipe(Effect.mapError(storeFailure))
        })

        /** Finds the named Conversation by paging the Task's Conversations. */
        const findConversation = Effect.fn('ChatMessageService.findConversation')(function* (
          first: WorkspaceTaskDetail,
          conversationId: string,
        ) {
          let detail = first
          while (!detail.conversations.some(item => item.id === conversationId) && detail.nextAfterConversationId)
            detail = yield* store
              .readTaskDetail(first.task.id, { afterId: detail.nextAfterConversationId, limit: 50 })
              .pipe(Effect.mapError(storeFailure))
          return detail.conversations.find(item => item.id === conversationId)
        })

        /**
         * Resolves an address to a Task and Conversation the caller may reach. Without a Conversation, the chat's
         * newest Run decides it, so a message goes where the chat last worked.
         */
        const resolve = Effect.fn('ChatMessageService.resolve')(function* (
          address: ChatAddress,
          purpose: 'read' | 'send',
        ) {
          const taskId = address.chat.trim() as TaskId
          if (!taskId) return yield* notFound()
          const detail = yield* readDetail(taskId)
          if (yield* isCoachProject(detail.task.projectId)) return yield* notFound()
          const snapshot = yield* store.readTaskSnapshot(taskId, RUN_SCAN).pipe(Effect.mapError(storeFailure))
          if (purpose === 'send') {
            if (snapshot.task.sideChat)
              return yield* new ChatMessageError({
                code: 'invalid-request',
                message: 'A side chat belongs to its parent chat and does not take messages from other chats.',
              })
            if (detail.delegatedFrom)
              return yield* new ChatMessageError({
                code: 'invalid-request',
                message: 'That chat is a delegated task. Its parent reaches it with delegation_send.',
              })
            if (detail.task.archivedAt)
              return yield* new ChatMessageError({ code: 'invalid-request', message: 'That chat is archived.' })
          }
          let conversationId: ConversationId | undefined
          if (address.conversation !== undefined) {
            const conversation = yield* findConversation(detail, address.conversation.trim())
            if (!conversation) return yield* notFound()
            conversationId = conversation.id
          } else {
            const contexts = new Map((snapshot.runContexts ?? []).map(context => [context.runId, context]))
            const latest = [...snapshot.runs]
              .sort((left, right) => right.submittedAt.localeCompare(left.submittedAt))
              .map(run => contexts.get(run.id))
              .find(context => context !== undefined)
            conversationId = latest?.conversationId ?? detail.conversations[0]?.id
          }
          if (!conversationId) return yield* notFound()
          const project = yield* store.getProject(detail.task.projectId).pipe(Effect.mapError(storeFailure))
          const title = detail.conversations.find(item => item.id === conversationId)?.title || detail.task.title
          return {
            detail,
            snapshot,
            summary: {
              chat: detail.task.id,
              conversation: conversationId,
              title,
              project: project.project.name,
              link: chatLink(title, detail.task.id, conversationId),
              activity: chatActivity(snapshot, conversationId),
            } satisfies ChatSummary,
          }
        })

        const messagesOf = Effect.fn('ChatMessageService.messagesOf')(function* (
          conversationId: ConversationId,
          before?: number,
        ) {
          const page = yield* store
            .readConversationPage(conversationId, 0, READ_PAGE, undefined, {
              direction: 'backward',
              ...(before !== undefined ? { beforeSequence: before } : {}),
            })
            .pipe(Effect.mapError(storeFailure))
          return { messages: transcriptMessages(page.items), more: page.hasMore }
        })

        const list = Effect.fn('ChatMessageService.list')(function* (
          caller: DelegationCallerScope,
          query: {
            readonly search?: string | undefined
            readonly allProjects?: boolean | undefined
            readonly limit: number
          },
        ) {
          yield* liveCaller(caller)
          const projects: Array<{ readonly id: ProjectId; readonly name: string }> = []
          if (query.allProjects) {
            let cursor: string | undefined
            do {
              const page = yield* store
                .listProjects({ limit: 50, ...(cursor ? { afterId: cursor } : {}) })
                .pipe(Effect.mapError(storeFailure))
              for (const project of page.items)
                if (!project.archivedAt && !project.isCoach) projects.push({ id: project.id, name: project.name })
              cursor = page.nextAfterId ?? undefined
            } while (cursor)
          } else {
            const project = yield* store.getProject(caller.projectId).pipe(Effect.mapError(storeFailure))
            projects.push({ id: project.project.id, name: project.project.name })
          }
          const words = normalizeSearchQuery(query.search ?? '')
            .split(/\s+/)
            .filter(Boolean)
          const found: Array<ChatListing['items'][number]> = []
          let scanned = 0
          for (const project of projects) {
            let cursor: string | undefined
            do {
              const page = yield* store
                .listTasks(project.id, { limit: 50, ...(cursor ? { afterId: cursor } : {}) })
                .pipe(Effect.mapError(storeFailure))
              for (const task of page.items) {
                scanned++
                if (task.id === caller.taskId || task.archivedAt) continue
                const title = normalizeSearchQuery(task.title)
                if (!words.every(word => title.includes(word))) continue
                const status = task.runtime.runStatus
                found.push({
                  chat: task.id,
                  title: task.title,
                  project: project.name,
                  link: `[${chatLinkLabel(task.title)}](${chatLinkHref({ taskId: task.id })})`,
                  activity:
                    status === null
                      ? 'idle'
                      : RUNNING_STATUSES.includes(status)
                        ? 'running'
                        : status === 'awaitingInput'
                          ? 'waiting'
                          : status === 'queued'
                            ? 'queued'
                            : 'idle',
                  updatedAt: task.runtime.lastActivityAt ?? task.updatedAt,
                })
              }
              cursor = page.nextAfterId ?? undefined
            } while (cursor && scanned < LIST_SCAN_MAX)
          }
          found.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
          return {
            items: found.slice(0, query.limit),
            truncated: found.length > query.limit || scanned >= LIST_SCAN_MAX,
          } satisfies ChatListing
        })

        const read = Effect.fn('ChatMessageService.read')(function* (
          caller: DelegationCallerScope,
          query: ChatAddress & { readonly limit: number; readonly before?: number | undefined },
        ) {
          yield* liveCaller(caller)
          const target = yield* resolve(query, 'read')
          const { messages, more } = yield* messagesOf(target.summary.conversation, query.before)
          const kept = messages.slice(-query.limit)
          const oldest = kept[0]
          return {
            ...target.summary,
            messages: kept.map(boundedMessage),
            ...(oldest && (kept.length < messages.length || more) ? { before: oldest.sequence } : {}),
          } satisfies ChatTranscript
        })

        /** The calling Run's own connection, model, effort and checkout, which an omitted choice inherits. */
        const openerContext = (snapshot: WorkspaceSnapshot, runId: AgentRunId) => {
          const context = snapshot.runContexts?.find(item => item.runId === runId)
          if (!context)
            return Effect.fail(new ChatMessageError({ code: 'caller-not-active', message: 'This run is not active.' }))
          return Effect.succeed(context)
        }

        /** Whether a Conversation has no history and nothing queued: a chat created but never sent to. */
        const neverRan = Effect.fn('ChatMessageService.neverRan')(function* (
          snapshot: WorkspaceSnapshot,
          conversationId: ConversationId,
        ) {
          if ((snapshot.queuedFollowUps ?? []).some(item => item.conversationId === conversationId)) return false
          const history = yield* store.readConversationPage(conversationId, 0, 1).pipe(Effect.mapError(storeFailure))
          return history.items.length === 0
        })

        /**
         * Starts the first Run of a chat that never ran, with a chat message as its prompt. False when a first Run
         * started meanwhile (the user sent the chat's first message), so the message queues behind it instead.
         */
        const startFirstRun = Effect.fn('ChatMessageService.startFirstRun')(function* (input: {
          readonly caller: DelegationCallerScope
          readonly detail: WorkspaceTaskDetail
          readonly conversationId: ConversationId
          readonly runId: AgentRunId
          readonly key: string
          readonly prompt: string
          readonly accessMode: AgentAccessMode
          readonly sender: ChatMessageSender
        }) {
          const callerSnapshot = yield* store
            .readTaskSnapshot(input.caller.taskId, RUN_SCAN)
            .pipe(Effect.mapError(storeFailure))
          const context = yield* openerContext(callerSnapshot, input.caller.runId)
          const conversation = yield* findConversation(input.detail, input.conversationId)
          const project = yield* store.getProject(input.detail.task.projectId).pipe(Effect.mapError(storeFailure))
          return yield* execution
            .start({
              commandId: `chat-message-start:${input.key}`,
              issuedAt: yield* now,
              runId: input.runId,
              taskId: input.detail.task.id,
              conversationId: input.conversationId,
              checkoutId: conversation?.inheritedCheckoutId ?? project.mainCheckout.id,
              provisionalAgentSessionId: `chat-message-session:${input.key}`,
              generation: 1,
              driverId: context.driverId,
              connectionId: context.connectionId,
              prompt: input.prompt,
              attachments: [],
              modelId: context.modelId ?? null,
              modeId: context.modeId ?? null,
              accessMode: input.accessMode,
              nativeSessionId: null,
              retryOfRunId: null,
              origin: 'chat',
              chatSender: input.sender,
            })
            .pipe(
              Effect.as(true),
              Effect.catch(error =>
                error instanceof WorkspaceStoreError && error.code === 'admission-conflict'
                  ? Effect.succeed(false)
                  : Effect.fail(
                      new ChatMessageError({ code: 'unavailable', message: 'The message could not be delivered.' }),
                    ),
              ),
            )
        })

        /** Steers the target's running Run. Null when nothing runs there or the driver cannot take a steer. */
        const steer = Effect.fn('ChatMessageService.steer')(function* (
          snapshot: WorkspaceSnapshot,
          conversationId: ConversationId,
          prompt: string,
          commandId: string,
          chatSender: ChatMessageSender,
        ) {
          const ownerEpoch = options.ownerEpoch
          const contexts = new Map((snapshot.runContexts ?? []).map(context => [context.runId, context]))
          const run = snapshot.runs.find(
            item => item.status === 'running' && contexts.get(item.id)?.conversationId === conversationId,
          )
          if (ownerEpoch === undefined || !run?.sessionId) return null
          // A steer is tried only on a session that declares it. Recording one the driver then refuses would leave an
          // undelivered steer behind and deliver the message a second time through the queue.
          const sessions = yield* store
            .listNativeAgentSessions(snapshot.task.id, { limit: 50 })
            .pipe(Effect.mapError(storeFailure))
          const session = sessions.items.find(item => item.id === run.sessionId)
          if (session?.capabilities?.steer.support !== 'supported') return null
          const steered = yield* execution
            .steer({
              commandId,
              issuedAt: yield* now,
              runId: run.id,
              ownerEpoch,
              generation: run.generation,
              message: prompt,
              chatSender,
            })
            .pipe(
              Effect.as(true),
              Effect.catch(error =>
                error instanceof UnsupportedAgentOperation
                  ? Effect.succeed(false)
                  : Effect.fail(
                      new ChatMessageError({ code: 'unavailable', message: 'The message could not be delivered.' }),
                    ),
              ),
            )
          return steered ? run : null
        })

        const send = Effect.fn('ChatMessageService.send')(function* (
          caller: DelegationCallerScope,
          request: SendChatMessageRequest,
        ) {
          const callerSnapshot = yield* liveCaller(caller)
          if (
            request.chat.trim() === caller.taskId &&
            (request.conversation ?? caller.conversationId) === caller.conversationId
          )
            return yield* new ChatMessageError({
              code: 'invalid-request',
              message: 'That is this chat. Continue the work in this turn instead of messaging yourself.',
            })
          const hop = yield* nextHop(caller)
          if (hop > CHAT_MESSAGE_MAX_HOPS)
            return yield* new ChatMessageError({
              code: 'hop-limit',
              message: `This run was started by a chain of ${CHAT_MESSAGE_MAX_HOPS} chat messages, the most allowed. Answer in this chat; the user can continue the exchange.`,
            })
          const target = yield* resolve(request, 'send')
          const { snapshot, summary } = target
          const contexts = new Map((snapshot.runContexts ?? []).map(context => [context.runId, context]))
          const targetContext = [...snapshot.runs]
            .sort((left, right) => right.submittedAt.localeCompare(left.submittedAt))
            .map(run => contexts.get(run.id))
            .find(context => context?.conversationId === summary.conversation)
          // The message's Run never runs broader than the Run that sent it, nor broader than the chat last ran.
          const targetMode = targetContext?.accessMode ?? DEFAULT_AGENT_ACCESS_MODE
          const ceiling =
            ACCESS_MODE_RANK[targetMode] <= ACCESS_MODE_RANK[caller.accessMode] ? targetMode : caller.accessMode
          const narrowing = narrowChildAccessMode({
            parent: ceiling,
            requested: undefined,
            supported: targetContext ? yield* accessModesOf(targetContext.driverId) : [DEFAULT_AGENT_ACCESS_MODE],
          })
          if (narrowing.outcome === 'refused')
            return yield* new ChatMessageError({ code: 'access-escalation-denied', message: narrowing.message })
          const senderTitle =
            (yield* readDetail(caller.taskId)).conversations.find(item => item.id === caller.conversationId)?.title ||
            callerSnapshot.task.title
          const sender: ChatMessageSender = {
            taskId: caller.taskId,
            conversationId: caller.conversationId,
            runId: caller.runId,
            title: senderTitle.slice(0, 200),
            hop,
          }
          const prompt = chatMessagePrompt(sender, request.message)
          const key = yield* ids.derivedKey(
            `${caller.runId}:chat:${request.clientRequestId ?? (yield* ids.randomUuid)}`,
          )
          const steerCommandId = `chat-steer:${key}`
          const queueCommandId = `chat-message:${key}`
          const firstRunId = `chat-message-run:${key}` as AgentRunId
          const result = (delivery: ChatDelivery, activity: ChatActivity): ChatSendResult => ({
            ...summary,
            activity,
            delivery,
            accessMode: narrowing.mode,
            next: delivery === 'held' ? NEXT_HELD : NEXT_SENT,
          })

          // A retry with the same client request id repeats the action its first call took.
          if (request.clientRequestId !== undefined) {
            const steers = yield* store
              .listSteerIntents(summary.chat, { limit: 50 })
              .pipe(Effect.mapError(storeFailure))
            if (steers.items.some(item => item.commandId === steerCommandId)) return result('steered', 'running')
            if (snapshot.runs.some(run => run.id === firstRunId))
              return result('started', chatActivity(snapshot, summary.conversation))
          }

          // A chat that has never run has no earlier Run for its queue to follow, so the message starts its first
          // Run, on the sender's connection, model and effort, as a chat the user starts would.
          if (!targetContext && (yield* neverRan(snapshot, summary.conversation))) {
            const started = yield* startFirstRun({
              caller,
              detail: target.detail,
              conversationId: summary.conversation,
              runId: firstRunId,
              key,
              prompt,
              accessMode: narrowing.mode,
              sender,
            })
            if (started) {
              const after = yield* store.readTaskSnapshot(summary.chat, RUN_SCAN).pipe(Effect.mapError(storeFailure))
              return result('started', chatActivity(after, summary.conversation))
            }
          }

          if (request.mode !== 'queue') {
            const steered = yield* steer(snapshot, summary.conversation, prompt, steerCommandId, sender)
            if (steered) return result('steered', 'running')
            if (request.mode === 'steer')
              return yield* new ChatMessageError({
                code: 'invalid-request',
                message: 'Nothing is running in that chat to steer. Send with mode "auto" or "queue" to start a turn.',
              })
          }

          yield* execution
            .enqueueFollowUp({
              commandId: queueCommandId,
              issuedAt: yield* now,
              taskId: summary.chat,
              conversationId: summary.conversation,
              prompt,
              accessMode: narrowing.mode,
              origin: 'chat',
              chatSender: sender,
            })
            .pipe(
              Effect.mapError(error =>
                error instanceof WorkspaceStoreError && error.code === 'command-conflict'
                  ? new ChatMessageError({
                      code: 'conflict',
                      message: 'This client request id was used with other input.',
                    })
                  : new ChatMessageError({ code: 'unavailable', message: 'The message could not be delivered.' }),
              ),
            )
          const after = yield* store.readTaskSnapshot(summary.chat, RUN_SCAN).pipe(Effect.mapError(storeFailure))
          const queued = (after.queuedFollowUps ?? []).find(item => item.commandId === queueCommandId)
          const activity = chatActivity(after, summary.conversation)
          if (!queued) return result('started', activity)
          // The pump holds the queue behind a Run that did not complete; it may not have done so yet, so the sender
          // reads the same rule here instead of the row's held flag alone.
          const held = queued.held || queuedHeadDisposition(latestRunStatus(after, summary.conversation)) === 'hold'
          return result(held ? 'held' : 'queued', activity)
        })

        const wait = Effect.fn('ChatMessageService.wait')(function* (
          caller: DelegationCallerScope,
          request: ChatAddress & { readonly timeoutMs: number },
        ) {
          yield* liveCaller(caller)
          const target = yield* resolve(request, 'read')
          const conversationId = target.summary.conversation
          const taskId = target.summary.chat
          const deadline = (yield* Clock.currentTimeMillis) + Math.min(request.timeoutMs, CHAT_WAIT_MAX_MS)
          let activity = target.summary.activity
          while (activity === 'running' || activity === 'queued') {
            const remaining = deadline - (yield* Clock.currentTimeMillis)
            if (remaining <= 0) break
            // The signal is registered before the chat is read, so an event committed in between still wakes the wait.
            const signal = yield* Deferred.make<undefined>()
            yield* register(taskId, signal)
            activity = yield* Effect.gen(function* () {
              const snapshot = yield* store.readTaskSnapshot(taskId, RUN_SCAN).pipe(Effect.mapError(storeFailure))
              const current = chatActivity(snapshot, conversationId)
              if (current !== 'running' && current !== 'queued') return current
              // Woken by the chat's own event, the loop reads it again; on timeout the deadline ends the loop.
              yield* Deferred.await(signal).pipe(Effect.timeoutOption(remaining))
              return current
            }).pipe(Effect.ensuring(unregister(taskId, signal)))
          }
          const timedOut = activity === 'running' || activity === 'queued'
          const { messages } = yield* messagesOf(conversationId)
          // The answer is what the chat said after the caller's latest message; before that, it answered someone else.
          const asked = messages.findLastIndex(
            message => message.role === 'user' && message.senderTaskId === caller.taskId,
          )
          const last = messages.slice(asked + 1).findLast(message => message.role === 'agent')
          return {
            ...target.summary,
            activity,
            timedOut,
            ...(last ? { reply: boundedMessage(last) } : {}),
            ...(timedOut ? { next: NEXT_WAIT } : {}),
          } satisfies ChatWaitResult
        })

        /** Every Project but Coach, archived ones included so a refusal can say why. */
        const allProjects = Effect.fn('ChatMessageService.allProjects')(function* () {
          const projects: Array<OpenTargetProject> = []
          let cursor: string | undefined
          do {
            const page = yield* store
              .listProjects({ limit: 50, ...(cursor ? { afterId: cursor } : {}) })
              .pipe(Effect.mapError(storeFailure))
            for (const project of page.items) if (!project.isCoach) projects.push(project)
            cursor = page.nextAfterId ?? undefined
          } while (cursor && projects.length < PROJECT_SCAN_MAX)
          return projects
        })

        const loadConnections = () =>
          (options.loadConnections?.() ?? Effect.succeed([])).pipe(
            Effect.map(connections => connections.slice(0, CONNECTION_SCAN_MAX)),
          )

        /** How deep a chat this Run opens sits: one past the calling chat's own opening, or 1. */
        const openingDepth = Effect.fn('ChatMessageService.openingDepth')(function* (caller: DelegationCallerScope) {
          const detail = yield* readDetail(caller.taskId)
          return { detail, depth: (detail.openedFrom?.depth ?? 0) + 1 }
        })

        const capabilities = Effect.fn('ChatMessageService.capabilities')(function* (
          caller: DelegationCallerScope,
          search?: string,
        ) {
          const snapshot = yield* liveCaller(caller)
          const context = yield* openerContext(snapshot, caller.runId)
          const { detail, depth } = yield* openingDepth(caller)
          const projects = (yield* allProjects()).filter(project => !project.archivedAt)
          const connections: Array<ChatOpenCapabilities['connections'][number]> = []
          for (const connection of yield* loadConnections()) {
            const catalog = connection.models ?? []
            const matching = search?.trim()
              ? catalog.filter(model => matchesModelSearch(model, connection.label, search))
              : catalog
            connections.push({
              connectionId: connection.id,
              label: connection.label,
              accessModes: yield* accessModesOf(connection.driverId),
              models: matching.slice(0, CONNECTION_SCAN_MAX),
              modelCount: matching.length,
              modelsKnown: catalog.length > 0,
            })
          }
          const opened = (detail.openedChats ?? []).filter(chat => chat.runId === caller.runId).length
          return {
            accessMode: caller.accessMode,
            current: {
              project: caller.projectId,
              connection: context.connectionId,
              ...(context.modelId ? { model: context.modelId } : {}),
              ...(context.modeId ? { effort: context.modeId } : {}),
            },
            projects: projects.map(project => ({
              id: project.id,
              name: project.isScratch ? NO_PROJECT_NAME : project.name,
              current: project.id === caller.projectId,
            })),
            connections,
            opensLeft:
              depth > CHAT_OPEN_MAX_DEPTH || snapshot.task.sideChat ? 0 : Math.max(0, CHAT_OPEN_MAX_PER_RUN - opened),
          } satisfies ChatOpenCapabilities
        })

        const openFailure = (error: WorkspaceStoreError) => {
          switch (error.code) {
            case 'admission-conflict':
              return new ChatMessageError({
                code: 'open-limit',
                message: `This run already opened ${CHAT_OPEN_MAX_PER_RUN} chats, the most one run may open. Use chat_send to reach one of them.`,
              })
            case 'not-found':
            case 'invalid-transition':
              return new ChatMessageError({ code: 'caller-not-active', message: 'This run is not active.' })
            case 'membership-conflict':
              return new ChatMessageError({
                code: 'invalid-request',
                message: 'This chat cannot open chats, or that project cannot hold one.',
              })
            case 'command-conflict':
              return new ChatMessageError({
                code: 'conflict',
                message: 'This client request id was used with other input.',
              })
            default:
              return new ChatMessageError({ code: 'unavailable', message: 'Chats are unavailable right now.' })
          }
        }

        const open = Effect.fn('ChatMessageService.open')(function* (
          caller: DelegationCallerScope,
          request: OpenChatRequest,
        ) {
          const callerSnapshot = yield* liveCaller(caller)
          if (callerSnapshot.task.sideChat)
            return yield* new ChatMessageError({
              code: 'invalid-request',
              message: 'A side chat cannot open chats. Ask in its parent chat.',
            })
          const hop = yield* nextHop(caller)
          if (hop > CHAT_MESSAGE_MAX_HOPS)
            return yield* new ChatMessageError({
              code: 'hop-limit',
              message: `This run was started by a chain of ${CHAT_MESSAGE_MAX_HOPS} chat messages, the most allowed. Answer in this chat; the user can continue the exchange.`,
            })
          const { detail: callerDetail, depth } = yield* openingDepth(caller)
          if (depth > CHAT_OPEN_MAX_DEPTH)
            return yield* new ChatMessageError({
              code: 'open-limit',
              message: `This chat was opened by a chain of ${CHAT_OPEN_MAX_DEPTH} chats, the deepest allowed. Do the work here, or ask the user to open a chat.`,
            })
          const context = yield* openerContext(callerSnapshot, caller.runId)

          const projectChoice = resolveOpenTargetProject({
            projects: yield* allProjects(),
            openerProjectId: caller.projectId,
            requested: request.project,
          })
          if (projectChoice.outcome === 'refused')
            return yield* new ChatMessageError({ code: projectChoice.code, message: projectChoice.message })
          const runChoice = resolveOpenTargetRun({
            connections: yield* loadConnections(),
            opener: {
              connectionId: context.connectionId,
              driverId: context.driverId,
              modelId: context.modelId ?? null,
              modeId: context.modeId ?? null,
            },
            requested: { connection: request.connection, model: request.model, effort: request.effort },
          })
          if (runChoice.outcome === 'refused')
            return yield* new ChatMessageError({ code: runChoice.code, message: runChoice.message })
          const narrowing = narrowChildAccessMode({
            parent: caller.accessMode,
            requested: request.accessMode,
            supported: yield* accessModesOf(runChoice.driverId),
          })
          if (narrowing.outcome === 'refused')
            return yield* new ChatMessageError(
              narrowing.code === 'access-escalation-denied'
                ? {
                    code: 'access-escalation-denied',
                    message: `A chat you open cannot run with ${request.accessMode ?? caller.accessMode}, which is broader than this run's ${caller.accessMode}.`,
                  }
                : { code: 'invalid-request', message: narrowing.message },
            )

          // A chat in this project shares this chat's checkout; in another project it starts where a new chat there
          // would: its main checkout, or a folder of its own for a chat without a project.
          const project = projectChoice.project
          const target = yield* store.getProject(project.id as ProjectId).pipe(Effect.mapError(storeFailure))
          const checkoutId = projectChoice.sameAsOpener ? context.checkoutId : target.mainCheckout.id

          const key = yield* ids.derivedKey(
            `${caller.runId}:open:${request.clientRequestId ?? (yield* ids.randomUuid)}`,
          )
          const taskId = `task-${key}` as TaskId
          const conversationId = `conv-${key}` as ConversationId
          const runId = `run-${key}` as AgentRunId
          const createdAt = yield* now
          const title =
            (request.title ?? taskTitleFromPrompt(request.message)).slice(0, CHAT_TITLE_MAX_CHARS).trim() || 'New chat'
          const receipt = yield* store
            .createTask({
              commandId: `chat-open:${key}`,
              task: { id: taskId, projectId: project.id as ProjectId, title, description: '', createdAt },
              conversation: {
                id: conversationId,
                title,
                createdAt,
                ...(projectChoice.sameAsOpener ? { inheritedCheckoutId: context.checkoutId } : {}),
              },
              openedBy: {
                taskId: caller.taskId,
                conversationId: caller.conversationId,
                runId: caller.runId,
                depth,
                limits: { maxDepth: CHAT_OPEN_MAX_DEPTH, maxPerRun: CHAT_OPEN_MAX_PER_RUN },
              },
            })
            .pipe(Effect.mapError(openFailure))

          const senderTitle =
            callerDetail.conversations.find(item => item.id === caller.conversationId)?.title ||
            callerSnapshot.task.title
          const sender: ChatMessageSender = {
            taskId: caller.taskId,
            conversationId: caller.conversationId,
            runId: caller.runId,
            title: senderTitle.slice(0, 200),
            hop,
          }
          const link = chatLink(title, taskId, conversationId)
          yield* execution
            .start({
              commandId: `chat-open-run:${key}`,
              issuedAt: createdAt,
              runId,
              taskId,
              conversationId,
              checkoutId,
              provisionalAgentSessionId: `chat-open-session:${key}`,
              generation: 1,
              driverId: runChoice.driverId,
              connectionId: runChoice.connectionId,
              prompt: chatOpenPrompt(sender, request.message, request.reportBack === true),
              attachments: [],
              modelId: runChoice.modelId,
              modeId: runChoice.modeId,
              accessMode: narrowing.mode,
              nativeSessionId: null,
              retryOfRunId: null,
              origin: 'chat',
              chatSender: sender,
            })
            .pipe(
              Effect.mapError(
                () =>
                  new ChatMessageError({
                    code: 'unavailable',
                    message: request.clientRequestId
                      ? `The chat ${link} was opened, but its first run could not start. Call chat_open again with the same clientRequestId to retry.`
                      : `The chat ${link} was opened, but its first run could not start. The user can send its first message from that chat.`,
                  }),
              ),
            )
          const after = yield* store.readTaskSnapshot(taskId, RUN_SCAN).pipe(Effect.mapError(storeFailure))
          return {
            chat: taskId,
            conversation: conversationId,
            title,
            project: project.isScratch ? NO_PROJECT_NAME : project.name,
            link,
            activity: chatActivity(after, conversationId),
            delivery: receipt.replayed ? 'existing' : 'started',
            accessMode: narrowing.mode,
            connection: runChoice.connectionId,
            ...(runChoice.modelId ? { model: runChoice.modelId } : {}),
            ...(runChoice.modeId ? { effort: runChoice.modeId } : {}),
            next: request.reportBack ? NEXT_OPENED_REPORT : NEXT_OPENED,
          } satisfies ChatOpenResult
        })

        return ChatMessageService.of({
          list,
          read,
          send,
          wait,
          open,
          capabilities,
          observe: event => signalTask(event.taskId),
          runFinished: claim => signalTask(claim.taskId),
        })
      }),
    )
}
