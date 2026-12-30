import { listChatSummaries } from '@watchtower/shared/rpc/chat-list'
import type { AgentRun, AgentRunStatus } from '@watchtower/shared/schemas/execution'
import type { ConversationId, TaskId } from '@watchtower/shared/schemas/workspace'
import type { WorkspaceRunContext } from '@watchtower/shared/schemas/workspace-store'
import * as Effect from 'effect/Effect'

import { CliFailure } from './failure.js'
import { WorkspaceClient } from './workspace-client.js'

const RECENT_RUNS = 20

const activeStatuses: ReadonlySet<AgentRunStatus> = new Set([
  'queued',
  'starting',
  'running',
  'awaitingInput',
  'interruptRequested',
])

export interface ChatRun {
  readonly run: AgentRun
  readonly context: WorkspaceRunContext
}

export interface Chat {
  readonly id: TaskId
  readonly title: string
  readonly conversationId: ConversationId
  readonly latest: ChatRun | null
  readonly highWatermark: number
}

export const isActive = (run: AgentRun): boolean => activeStatuses.has(run.status)

/** Newest first. */
export const listChats = () => Effect.flatMap(WorkspaceClient, listChatSummaries)

/** Accepts the start of an id when only one chat matches. */
export const findChat = Effect.fn('Chats.find')(function* (reference: string) {
  const chats = yield* listChats()
  const matches = chats.filter(chat => chat.id === reference || shortId(chat.id).startsWith(reference))
  const [match] = matches
  if (!match) return yield* CliFailure.failed(`No chat matches "${reference}". See "watchtower chats".`)
  if (matches.length > 1)
    return yield* CliFailure.failed(`${matches.length} chats start with "${reference}". Type more of the id.`)
  return match
})

export const openChat = Effect.fn('Chats.open')(function* (id: TaskId) {
  const client = yield* WorkspaceClient
  const snapshot = yield* client['workspace:readTaskSnapshot']({ taskId: id, runLimit: RECENT_RUNS })
  const contexts = new Map((snapshot.runContexts ?? []).map(context => [context.runId, context]))
  let latest: ChatRun | null = null
  for (const run of snapshot.runs) {
    const context = contexts.get(run.id)
    if (context && (!latest || run.submittedAt > latest.run.submittedAt)) latest = { run, context }
  }
  const conversationId =
    latest?.context.conversationId ?? (yield* client['workspace:readTaskDetail']({ taskId: id })).conversations[0]?.id
  if (!conversationId) return yield* CliFailure.failed('This chat has no conversation.')
  return {
    id,
    title: snapshot.task.title,
    conversationId,
    latest,
    highWatermark: snapshot.highWatermark,
  } satisfies Chat
})

const SHORT_ID_LENGTH = 8

/** Every chat id starts with the same prefix, which says nothing in a list. */
export const shortId = (id: string): string => id.replace(/^task[-:_]/, '')
export const displayId = (id: string): string => shortId(id).slice(0, SHORT_ID_LENGTH)
