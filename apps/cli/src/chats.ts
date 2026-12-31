import type { AgentRun, AgentRunStatus } from '@watchtower/shared/schemas/execution'
import type { ConversationId, ProjectId, TaskId } from '@watchtower/shared/schemas/workspace'
import type { WorkspaceRunContext } from '@watchtower/shared/schemas/workspace-store'
import * as Effect from 'effect/Effect'

import { CliFailure } from './failure.js'
import { WorkspaceClient } from './workspace-client.js'

const PAGE_LIMIT = 50
const RECENT_RUNS = 20

const activeStatuses: ReadonlySet<AgentRunStatus> = new Set([
  'queued',
  'starting',
  'running',
  'awaitingInput',
  'interruptRequested',
])

export interface ChatSummary {
  readonly id: TaskId
  readonly title: string
  readonly project: string
  readonly status: AgentRunStatus | 'idle'
  readonly needsYou: boolean
  readonly connectionId: string | null
  readonly lastActivityAt: string
}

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

const listProjects = Effect.fn('Chats.listProjects')(function* () {
  const client = yield* WorkspaceClient
  const projects: Array<{ readonly id: ProjectId; readonly name: string }> = []
  let afterId: ProjectId | null = null
  do {
    const page: Effect.Success<ReturnType<(typeof client)['workspace:listProjects']>> = yield* client[
      'workspace:listProjects'
    ]({ options: { limit: PAGE_LIMIT, ...(afterId ? { afterId } : {}) } })
    for (const project of page.items)
      if (!project.isCoach && !project.archivedAt)
        projects.push({ id: project.id, name: project.isScratch ? 'No project' : project.name })
    afterId = page.nextAfterId
  } while (afterId)
  return projects
})

const listProjectChats = Effect.fnUntraced(function* (project: { readonly id: ProjectId; readonly name: string }) {
  const client = yield* WorkspaceClient
  const chats: ChatSummary[] = []
  let afterId: TaskId | null = null
  do {
    const page: Effect.Success<ReturnType<(typeof client)['workspace:listTasks']>> = yield* client[
      'workspace:listTasks'
    ]({ projectId: project.id, options: { limit: PAGE_LIMIT, ...(afterId ? { afterId } : {}) } })
    for (const { runtime, ...task } of page.items)
      chats.push({
        id: task.id,
        title: task.title,
        project: project.name,
        status: runtime.runStatus ?? 'idle',
        needsYou: runtime.pendingRequestKind !== null,
        connectionId: runtime.latestRun?.connectionId ?? null,
        lastActivityAt: runtime.lastActivityAt ?? task.updatedAt,
      })
    afterId = page.nextAfterId
  } while (afterId)
  return chats
})

/** Newest first. */
export const listChats = Effect.fn('Chats.list')(function* () {
  const chats = yield* Effect.forEach(yield* listProjects(), listProjectChats, { concurrency: 4 })
  return chats.flat().sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt))
})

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
export const shortId = (id: TaskId): string => id.replace(/^task[-:_]/, '')
export const displayId = (id: TaskId): string => shortId(id).slice(0, SHORT_ID_LENGTH)
