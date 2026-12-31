import * as Effect from 'effect/Effect'
import type * as RpcClient from 'effect/rpc/RpcClient'
import type { RpcClientError } from 'effect/rpc/RpcClientError'

import type { ChatSummary } from '../schemas/machines.js'
import type { ProjectId, TaskId } from '../schemas/workspace.js'
import type { WorkspaceRpcGroup } from './workspace.js'

export type WorkspaceRpcClient = RpcClient.FromGroup<typeof WorkspaceRpcGroup, RpcClientError>

const PAGE_LIMIT = 50
/** Another machine answers these reads, so its pages must end even when it never says so. */
const MAX_PAGES = 40

const listProjects = Effect.fn('ChatList.projects')(function* (client: WorkspaceRpcClient) {
  const projects: Array<{ readonly id: ProjectId; readonly name: string }> = []
  let afterId: ProjectId | null = null
  let pages = 0
  do {
    const page: Effect.Success<ReturnType<WorkspaceRpcClient['workspace:listProjects']>> = yield* client[
      'workspace:listProjects'
    ]({ options: { limit: PAGE_LIMIT, ...(afterId ? { afterId } : {}) } })
    for (const project of page.items)
      if (!project.isCoach && !project.archivedAt)
        projects.push({ id: project.id, name: project.isScratch ? 'No project' : project.name })
    afterId = page.nextAfterId
  } while (afterId && ++pages < MAX_PAGES)
  return projects
})

const listProjectChats = Effect.fnUntraced(function* (
  client: WorkspaceRpcClient,
  project: { readonly id: ProjectId; readonly name: string },
) {
  const chats: ChatSummary[] = []
  let afterId: TaskId | null = null
  let pages = 0
  do {
    const page: Effect.Success<ReturnType<WorkspaceRpcClient['workspace:listTasks']>> = yield* client[
      'workspace:listTasks'
    ]({ projectId: project.id, options: { limit: PAGE_LIMIT, ...(afterId ? { afterId } : {}) } })
    for (const { runtime, ...task } of page.items)
      chats.push({
        id: task.id,
        title: task.title,
        projectId: project.id,
        project: project.name,
        status: runtime.runStatus ?? 'idle',
        needsYou: runtime.pendingRequestKind !== null,
        connectionId: runtime.latestRun?.connectionId ?? null,
        lastActivityAt: runtime.lastActivityAt ?? task.updatedAt,
      })
    afterId = page.nextAfterId
  } while (afterId && ++pages < MAX_PAGES)
  return chats
})

/** Newest first. */
export const listChatSummaries = Effect.fn('ChatList.list')(function* (client: WorkspaceRpcClient) {
  const chats = yield* Effect.forEach(yield* listProjects(client), project => listProjectChats(client, project), {
    concurrency: 4,
  })
  return chats.flat().sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt))
})
