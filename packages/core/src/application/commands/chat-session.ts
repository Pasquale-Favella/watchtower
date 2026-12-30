import type { AgentRun } from '@watchtower/shared/schemas/execution'
import type { ConversationId, TaskId } from '@watchtower/shared/schemas/workspace'
import type { WorkspaceNativeAgentSession } from '@watchtower/shared/schemas/workspace-store'
import * as Effect from 'effect/Effect'

import type { WorkspaceStore } from '../../ports/workspace-store.js'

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
  const run = runs
    .toSorted((left, right) => right.submittedAt.localeCompare(left.submittedAt))
    .find(item => item.sessionId && sessions.has(item.sessionId))
  return run?.sessionId ? sessions.get(run.sessionId) : undefined
})

/** Resuming a session the driver cannot load would fail, so such a chat starts fresh. */
export const resumableSession = (session: WorkspaceNativeAgentSession | undefined, connectionId: string) =>
  session?.connectionId === connectionId &&
  (session.status === 'active' || session.status === 'suspended') &&
  session.capabilities?.loadSession.support !== 'unsupported'
    ? session
    : undefined
