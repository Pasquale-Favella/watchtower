import type { AgentRun } from '@watchtower/shared/schemas/execution'
import type { ConversationId, TaskId } from '@watchtower/shared/schemas/workspace'
import type { WorkspaceNativeAgentSession } from '@watchtower/shared/schemas/workspace-store'
import * as Effect from 'effect/Effect'

import type { WorkspaceStore } from '../../ports/workspace-store.js'

const newestFirst = (runs: ReadonlyArray<AgentRun>) =>
  runs.toSorted((left, right) => right.submittedAt.localeCompare(left.submittedAt))

/** The session the chat last used: an older one misses what was said since. */
export const latestSession = Effect.fn('ChatSession.latestSession')(function* (
  store: Pick<WorkspaceStore['Service'], 'listNativeAgentSessions'>,
  chat: { readonly taskId: TaskId; readonly conversationId: ConversationId },
  runs: ReadonlyArray<AgentRun>,
) {
  const sessions = new Map<string, WorkspaceNativeAgentSession>()
  let afterId: string | undefined
  do {
    const page = yield* store.listNativeAgentSessions(chat.taskId, { limit: 50, ...(afterId ? { afterId } : {}) })
    for (const session of page.items)
      if (session.conversationId === chat.conversationId) sessions.set(session.id, session)
    afterId = page.nextAfterId ?? undefined
  } while (afterId)
  const run = newestFirst(runs).find(item => item.sessionId && sessions.has(item.sessionId))
  return run?.sessionId ? sessions.get(run.sessionId) : undefined
})

/** One failed launch can be a passing problem. After this many in a row the session itself is the likely cause. */
const FAILED_LAUNCHES_MAX = 2

const keepsFailingToLaunch = (runs: ReadonlyArray<AgentRun>) => {
  const latest = newestFirst(runs).slice(0, FAILED_LAUNCHES_MAX)
  return latest.length === FAILED_LAUNCHES_MAX && latest.every(run => run.status === 'failed' && !run.startedAt)
}

/** Undefined where resuming would fail again and nobody is there to notice, so the agent starts fresh. */
export const resumableSession = (
  session: WorkspaceNativeAgentSession | undefined,
  connectionId: string,
  runs: ReadonlyArray<AgentRun>,
) =>
  session?.connectionId === connectionId &&
  !keepsFailingToLaunch(runs) &&
  (session.status === 'active' || session.status === 'suspended') &&
  session.capabilities?.loadSession.support !== 'unsupported'
    ? session
    : undefined
