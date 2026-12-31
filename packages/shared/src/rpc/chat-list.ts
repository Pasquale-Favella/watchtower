import * as Effect from 'effect/Effect'
import type * as RpcClient from 'effect/rpc/RpcClient'
import type { RpcClientError } from 'effect/rpc/RpcClientError'

import type { ChatSummary } from '../schemas/machines.js'
import type { ProjectId, TaskId } from '../schemas/workspace.js'
import type { WorkspaceRpcGroup } from './workspace.js'

export type WorkspaceRpcClient = RpcClient.FromGroup<typeof WorkspaceRpcGroup, RpcClientError>

type ProjectPage = Effect.Success<ReturnType<WorkspaceRpcClient['workspace:listProjects']>>
type TaskPage = Effect.Success<ReturnType<WorkspaceRpcClient['workspace:listTasks']>>
interface PageOptions<Id> {
  readonly limit: number
  readonly afterId?: Id
}

/** Reads the chats of one machine, from its server or from this one's store. */
export interface ChatSource<E> {
  readonly listProjects: (options: PageOptions<ProjectId>) => Effect.Effect<ProjectPage, E>
  readonly listTasks: (projectId: ProjectId, options: PageOptions<TaskId>) => Effect.Effect<TaskPage, E>
}

const PAGE_LIMIT = 50
/** Another machine answers these reads, so its pages must end even when it never says so. */
const MAX_PAGES = 40

const listProjects = Effect.fnUntraced(function* <E>(source: ChatSource<E>) {
  const projects: Array<{ readonly id: ProjectId; readonly name: string }> = []
  let afterId: ProjectId | null = null
  let pages = 0
  do {
    const page: ProjectPage = yield* source.listProjects({ limit: PAGE_LIMIT, ...(afterId ? { afterId } : {}) })
    for (const project of page.items)
      if (!project.isCoach && !project.archivedAt)
        projects.push({ id: project.id, name: project.isScratch ? 'No project' : project.name })
    afterId = page.nextAfterId
  } while (afterId && ++pages < MAX_PAGES)
  return projects
})

const listProjectChats = Effect.fnUntraced(function* <E>(
  source: ChatSource<E>,
  project: { readonly id: ProjectId; readonly name: string },
) {
  const chats: ChatSummary[] = []
  let afterId: TaskId | null = null
  let pages = 0
  do {
    const page: TaskPage = yield* source.listTasks(project.id, { limit: PAGE_LIMIT, ...(afterId ? { afterId } : {}) })
    for (const { runtime, ...task } of page.items)
      chats.push({
        id: task.id,
        title: task.title,
        projectId: project.id,
        project: project.name,
        status: runtime.runStatus ?? 'idle',
        lastRunStatus: runtime.latestRun?.status ?? null,
        needsYou: runtime.pendingRequestKind !== null,
        pendingRequestId: runtime.pendingRequestId ?? null,
        connectionId: runtime.latestRun?.connectionId ?? null,
        lastActivityAt: runtime.lastActivityAt ?? task.updatedAt,
      })
    afterId = page.nextAfterId
  } while (afterId && ++pages < MAX_PAGES)
  return chats
})

/** Newest first. */
export const listChatsFrom = Effect.fnUntraced(function* <E>(source: ChatSource<E>) {
  const chats = yield* Effect.forEach(yield* listProjects(source), project => listProjectChats(source, project), {
    concurrency: 4,
  })
  return chats.flat().sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt))
})

export const listChatSummaries = (client: WorkspaceRpcClient) =>
  listChatsFrom({
    listProjects: options => client['workspace:listProjects']({ options }),
    listTasks: (projectId, options) => client['workspace:listTasks']({ projectId, options }),
  })
