import {
  CONVERSATION_FORK_CONTEXT_MAX_CHARS,
  type ConversationFork,
  ConversationForkError,
  type ConversationForkLinks,
  type ForkConversationRequest,
} from '@watchtower/shared/schemas/conversation-forks'
import type { AgentRun } from '@watchtower/shared/schemas/execution'
import {
  agentRunIdSchema,
  type ConversationId,
  conversationIdSchema,
  isHiddenProject,
  taskIdSchema,
} from '@watchtower/shared/schemas/workspace'
import type { WorkspaceStoreError } from '@watchtower/shared/schemas/workspace-store'
import * as Context from 'effect/Context'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'

import { WorkspaceStore } from '../../ports/workspace-store.js'
import { captureConversationContext } from '../execution/conversation-context.js'
import { SCRATCH_PROJECT_ID, SCRATCH_ROOT_CHECKOUT_ID } from './scratch-checkouts.js'

export class WorkspaceConversationForks extends Context.Service<
  WorkspaceConversationForks,
  {
    readonly create: (request: ForkConversationRequest) => Effect.Effect<ConversationFork, ConversationForkError>
    readonly links: (conversationId: ConversationId) => Effect.Effect<ConversationForkLinks, ConversationForkError>
  }
>()('watchtower/core/WorkspaceConversationForks') {}

const FORK_TITLE_SUFFIX = ' (fork)'
const FORK_TITLE_SOURCE_MAX = 200
/** Each page holds up to 100 events. */
const TURN_SEARCH_PAGE_BUDGET = 40
const SIDE_TASK_PREFIX = 'side-task:'
const ACTIVE_RUN_STATUSES = new Set<AgentRun['status']>([
  'queued',
  'starting',
  'running',
  'awaitingInput',
  'interruptRequested',
])

const unavailable = () => new ConversationForkError({ code: 'unavailable', message: 'Chat forks are unavailable.' })
const missing = () => new ConversationForkError({ code: 'not-found', message: 'The response to fork was not found.' })
const contextFailure = () =>
  new ConversationForkError({ code: 'context-unavailable', message: 'The chat history could not be read.' })
const fromStore = (error: WorkspaceStoreError) =>
  error.code === 'not-found'
    ? missing()
    : error.code === 'command-conflict'
      ? new ConversationForkError({ code: 'conflict', message: 'This fork command has different input.' })
      : unavailable()

export function forkTitle(sourceTitle: string): string {
  const characters = Array.from(sourceTitle.replace(/\s+/g, ' ').trim())
  if (characters.length === 0) return 'Chat fork'
  const kept =
    characters.length > FORK_TITLE_SOURCE_MAX
      ? `${characters
          .slice(0, FORK_TITLE_SOURCE_MAX - 1)
          .join('')
          .trimEnd()}…`
      : characters.join('')
  return `${kept}${FORK_TITLE_SUFFIX}`
}

/** Only for a fresh Agent Session: a resumed native session already holds the history. */
export function forkedConversationPrompt(fork: ConversationFork, context: string, prompt: string): string {
  return [
    prompt,
    '---',
    `This chat was forked from the chat "${fork.sourceTitle}" at one of its responses. Treat the following as the prior conversation, which you took part in, and continue from its end${fork.contextTruncated ? '; its oldest part was left out' : ''}.`,
    context,
  ].join('\n')
}

export const enrichForkedPrompt = Effect.fnUntraced(function* (
  store: WorkspaceStore['Service'],
  conversationId: ConversationId,
  prompt: string,
  nativeSessionId?: string | null,
) {
  if (nativeSessionId) return prompt
  const forked = yield* store.readConversationForkContext(conversationId)
  return forked ? forkedConversationPrompt(forked.fork, forked.context, prompt) : prompt
})

const lastEventOfRun = Effect.fnUntraced(function* (
  store: WorkspaceStore['Service'],
  conversationId: ConversationId,
  runId: string,
) {
  let before: number | undefined
  let through: number | undefined
  for (let index = 0; index < TURN_SEARCH_PAGE_BUDGET; index++) {
    const page = yield* store
      .readConversationPage(conversationId, 0, 100, through, { direction: 'backward', beforeSequence: before })
      .pipe(Effect.mapError(contextFailure))
    through ??= page.highWatermark
    const found = page.items.findLast(item => item.event.runId === runId)
    if (found) return found.event.sequence
    const nextBefore = page.nextBeforeSequence
    if (!page.hasMore || nextBefore === undefined || nextBefore === null || nextBefore >= (before ?? through + 1))
      return null
    before = nextBefore
  }
  return null
})

export const WorkspaceConversationForksLive = Layer.effect(
  WorkspaceConversationForks,
  Effect.gen(function* () {
    const store = yield* WorkspaceStore

    const create = Effect.fn('WorkspaceConversationForks.create')(function* (request: ForkConversationRequest) {
      if (request.sourceTaskId.startsWith(SIDE_TASK_PREFIX))
        return yield* new ConversationForkError({ code: 'unsupported', message: 'Side chats cannot be forked.' })
      const detail = yield* store.readTaskDetail(request.sourceTaskId, { limit: 50 }).pipe(Effect.mapError(fromStore))
      const sourceConversation = detail.conversations.find(item => item.id === request.sourceConversationId)
      if (!sourceConversation) return yield* missing()
      const snapshot = yield* store.readTaskSnapshot(request.sourceTaskId, 500).pipe(Effect.mapError(fromStore))
      if (snapshot.task.sideChat)
        return yield* new ConversationForkError({ code: 'unsupported', message: 'Side chats cannot be forked.' })
      const run = snapshot.runs.find(item => item.id === request.throughRunId)
      const runContext = snapshot.runContexts?.find(item => item.runId === request.throughRunId)
      if (!run || !runContext || runContext.conversationId !== request.sourceConversationId) return yield* missing()
      if (ACTIVE_RUN_STATUSES.has(run.status))
        return yield* new ConversationForkError({
          code: 'not-finished',
          message: 'Wait for the response to finish before forking it.',
        })

      const scratch = detail.task.projectId === SCRATCH_PROJECT_ID
      const inheritedCheckoutId =
        scratch && sourceConversation.inheritedCheckoutId
          ? sourceConversation.inheritedCheckoutId
          : runContext.checkoutId
      const lookupByOwner =
        scratch && !sourceConversation.inheritedCheckoutId && runContext.checkoutId === SCRATCH_ROOT_CHECKOUT_ID
      const project = yield* store
        .getProject(
          detail.task.projectId,
          lookupByOwner ? { scratchConversationId: request.sourceConversationId } : { checkoutId: inheritedCheckoutId },
        )
        .pipe(Effect.mapError(fromStore))
      if (isHiddenProject(project.project))
        return yield* new ConversationForkError({ code: 'unsupported', message: 'This chat cannot be forked.' })
      const ownedCheckout = lookupByOwner && project.project.isScratch ? project.otherCheckouts[0] : undefined
      const checkoutId = ownedCheckout?.id ?? inheritedCheckoutId
      if (![project.mainCheckout, ...project.otherCheckouts].some(item => item.id === checkoutId && !item.archivedAt))
        return yield* missing()

      const throughSequence = yield* lastEventOfRun(store, request.sourceConversationId, request.throughRunId)
      if (throughSequence === null) return yield* missing()
      const captured = yield* captureConversationContext(
        store,
        request.sourceConversationId,
        null,
        CONVERSATION_FORK_CONTEXT_MAX_CHARS,
        throughSequence,
      ).pipe(Effect.mapError(contextFailure))
      if (!captured.context.trim())
        return yield* new ConversationForkError({ code: 'not-found', message: 'The response has nothing to fork.' })

      const sourceTitle = sourceConversation.title || detail.task.title
      const createdAt = DateTime.formatIso(yield* DateTime.now)
      const fork: ConversationFork = {
        id: `conversation-fork:${request.commandId}`,
        sourceTaskId: request.sourceTaskId,
        sourceConversationId: request.sourceConversationId,
        sourceRunId: agentRunIdSchema.make(request.throughRunId),
        sourceHighWatermark: captured.highWatermark,
        sourceTitle,
        taskId: taskIdSchema.make(`fork-task:${request.commandId}`),
        conversationId: conversationIdSchema.make(`fork-conversation:${request.commandId}`),
        projectId: detail.task.projectId,
        title: forkTitle(sourceTitle),
        agent: {
          checkoutId,
          driverId: runContext.driverId,
          connectionId: runContext.connectionId,
          ...(runContext.modelId !== undefined ? { modelId: runContext.modelId } : {}),
          ...(runContext.modeId !== undefined ? { modeId: runContext.modeId } : {}),
          ...(runContext.configValues !== undefined ? { configValues: runContext.configValues } : {}),
          ...(runContext.accessMode !== undefined ? { accessMode: runContext.accessMode } : {}),
        },
        contextTruncated: captured.truncated,
        createdAt,
      }
      return yield* store
        .createConversationFork({ commandId: request.commandId, fork, context: captured.context })
        .pipe(Effect.mapError(fromStore))
    })

    const links = Effect.fn('WorkspaceConversationForks.links')(function* (conversationId: ConversationId) {
      return yield* store.readConversationForks(conversationId).pipe(Effect.mapError(fromStore))
    })

    return WorkspaceConversationForks.of({ create, links })
  }),
)
