import { join } from 'node:path'

import { WorkspaceStore } from '@watchtower/core/ports/workspace-store'
import { WorkspaceStoreLive } from '@watchtower/infrastructure/sqlite/workspace/workspace-store'
import {
  beginRunCommandSchema,
  createTaskCommandSchema,
  registerProjectCommandSchema,
  setTaskArchivedCommandSchema,
} from '@watchtower/shared/schemas/workspace-store'
import * as Effect from 'effect/Effect'
import * as ManagedRuntime from 'effect/ManagedRuntime'
import * as Schema from 'effect/Schema'

export const READY_CHATS = 290
export const OLD_ARCHIVED_CHATS = 12
export const ATTENTION_CHAT = 'Recover the interrupted run'

const PROJECT_ID = 'chats-project'

/** Written before Electron starts its own worker. The old archived chats sit on the last page. */
export async function seedSidebarChats(profile: string, checkoutPath: string) {
  const runtime = ManagedRuntime.make(WorkspaceStoreLive({ filename: join(profile, 'workspace.db') }))
  const atMinute = (minute: number) => new Date(Date.parse('2026-11-20T00:00:00Z') + minute * 60_000).toISOString()
  try {
    const store = await runtime.runPromise(WorkspaceStore)
    const createChat = (id: string, title: string, createdAt: string) =>
      store.createTask(
        Schema.decodeUnknownSync(createTaskCommandSchema)({
          task: { id, projectId: PROJECT_ID, title, description: '', createdAt },
          conversation: { id: `${id}-conversation`, createdAt },
        }),
      )
    const createArchivedChat = (id: string, title: string, at: string) =>
      Effect.andThen(
        createChat(id, title, at),
        store.setTaskArchived(
          Schema.decodeUnknownSync(setTaskArchivedCommandSchema)({
            commandId: `archive-${id}`,
            taskId: id,
            archived: true,
            updatedAt: at,
          }),
        ),
      )
    await runtime.runPromise(
      Effect.gen(function* () {
        yield* store.registerProject(
          Schema.decodeUnknownSync(registerProjectCommandSchema)({
            project: {
              id: PROJECT_ID,
              name: 'Chats fixture',
              repositoryIdentity: 'fixture:chats',
              createdAt: atMinute(0),
              updatedAt: atMinute(0),
            },
            mainCheckout: { id: 'chats-checkout', kind: 'main', path: checkoutPath, createdAt: atMinute(0) },
          }),
        )
        for (let index = 1; index <= OLD_ARCHIVED_CHATS; index += 1)
          yield* createArchivedChat(`archived-${index}`, `Old chat ${index}`, atMinute(index))
        yield* createArchivedChat('archived-recent', 'Recently archived chat', atMinute(900))
        for (let index = 1; index <= READY_CHATS; index += 1)
          yield* createChat(`ready-${index}`, `Ready chat ${index}`, atMinute(100 + index))
        yield* createChat('attention', ATTENTION_CHAT, atMinute(1_000))
        const owner = yield* store.acquireOwnerEpoch(atMinute(1_000))
        const run = Schema.decodeUnknownSync(beginRunCommandSchema)({
          commandId: 'attention-start',
          issuedAt: atMinute(1_000),
          runId: 'attention-run',
          taskId: 'attention',
          conversationId: 'attention-conversation',
          checkoutId: 'chats-checkout',
          provisionalAgentSessionId: 'attention-session',
          generation: 1,
          driverId: 'fixture',
          connectionId: 'fixture',
          prompt: 'Continue the work.',
        })
        yield* store.beginRun(run)
        yield* store.claimDispatch(run.runId, owner.ownerEpoch, atMinute(1_000))
      }),
    )
  } finally {
    await runtime.dispose()
  }
}
