import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  SCRATCH_PROJECT_ID,
  SCRATCH_ROOT_CHECKOUT_ID,
  scratchCheckoutId,
} from '@watchtower/core/application/commands/scratch-checkouts'
import { WorkspaceStore } from '@watchtower/core/ports/workspace-store'
import type { WorkspaceCheckoutId } from '@watchtower/shared/schemas/workspace'
import type { BeginRunCommand } from '@watchtower/shared/schemas/workspace-store'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Effect from 'effect/Effect'

import { WorkspaceStoreLive } from '../src/sqlite/workspace/workspace-store.js'

const ts = '2026-12-01T10:00:00Z'
const conversationOf = (taskId: string) => `c-${taskId}` as BeginRunCommand['conversationId']
const folderOf = (taskId: string) => scratchCheckoutId(conversationOf(taskId))

const runCommand = (
  taskId: string,
  runId: string,
  checkoutId: WorkspaceCheckoutId,
  extra: Partial<BeginRunCommand> = {},
): BeginRunCommand => ({
  commandId: `cmd-${runId}`,
  issuedAt: ts,
  runId: runId as never,
  taskId: taskId as never,
  conversationId: conversationOf(taskId),
  checkoutId,
  provisionalAgentSessionId: `session-${runId}`,
  generation: 1,
  driverId: 'codex-app-server',
  connectionId: 'codex-1',
  prompt: 'Work',
  ...extra,
})

/** Two No project chats with a folder each; the agent of `opener` is running in its own. */
const makeFixture = Effect.gen(function* () {
  const root = yield* Effect.acquireRelease(
    Effect.sync(() => realpathSync.native(mkdtempSync(join(tmpdir(), 'watchtower-chat-folder-')))),
    directory => Effect.sync(() => rmSync(directory, { recursive: true, force: true })),
  )
  const store = yield* WorkspaceStore
  const createChat = (
    taskId: string,
    link: {
      readonly openedBy?: readonly [taskId: string, runId: string, depth: number]
      readonly folder?: string
    } = {},
  ) =>
    store.createTask({
      commandId: `create:${taskId}`,
      task: { id: taskId as never, projectId: SCRATCH_PROJECT_ID, title: taskId, description: '', createdAt: ts },
      conversation: {
        id: conversationOf(taskId),
        createdAt: ts,
        ...(link.folder ? { inheritedCheckoutId: folderOf(link.folder) } : {}),
      },
      ...(link.openedBy
        ? {
            openedBy: {
              taskId: link.openedBy[0] as never,
              conversationId: conversationOf(link.openedBy[0]),
              runId: link.openedBy[1] as never,
              depth: link.openedBy[2],
              limits: { maxDepth: 2, maxPerRun: 4 },
            },
          }
        : {}),
    })
  const forkChat = (taskId: string, source: readonly [taskId: string, runId: string], folder: string) =>
    store.createConversationFork({
      commandId: `fork:${taskId}`,
      context: 'User: Work',
      fork: {
        id: `fork:${taskId}`,
        sourceTaskId: source[0] as never,
        sourceConversationId: conversationOf(source[0]),
        sourceRunId: source[1] as never,
        sourceHighWatermark: 1,
        sourceTitle: source[0],
        taskId: taskId as never,
        conversationId: conversationOf(taskId),
        projectId: SCRATCH_PROJECT_ID,
        title: taskId,
        agent: { checkoutId: folderOf(folder), driverId: 'codex-app-server', connectionId: 'codex-1' },
        contextTruncated: false,
        createdAt: ts,
      },
    })
  const claimFolder = (taskId: string) => {
    const path = join(root, taskId)
    mkdirSync(path)
    return store.registerCheckout({
      commandId: `folder:${taskId}`,
      checkout: {
        id: folderOf(taskId),
        projectId: SCRATCH_PROJECT_ID,
        kind: 'directory',
        scratchConversationId: conversationOf(taskId),
        path,
        createdAt: ts,
      },
    })
  }
  const start = Effect.fnUntraced(function* (command: BeginRunCommand) {
    yield* store.beginRun(command)
    yield* store.claimDispatch(command.runId, 7, ts)
    yield* store.acknowledgeDispatch(command.runId, {
      ownerEpoch: 7,
      nativeSessionId: `native-${command.runId}`,
      nativeTurnId: 'native-turn',
      acknowledgedAt: ts,
    })
  })
  const settle = (runId: string, kind: 'turnCompleted' | 'turnFailed') =>
    store.recordDriverEvent(runId as never, {
      ownerEpoch: 7,
      generation: 1,
      eventId: `end-${runId}`,
      occurredAt: ts,
      event: kind === 'turnFailed' ? { kind, message: 'boom' } : { kind, nativeTurnId: 'native-turn' },
    })
  const refusal = (command: BeginRunCommand) =>
    store.beginRun(command).pipe(
      Effect.flip,
      Effect.map(error => error.message),
    )

  yield* store.registerProject({
    project: { id: SCRATCH_PROJECT_ID, name: 'No project', isScratch: true, createdAt: ts, updatedAt: ts },
    mainCheckout: { id: SCRATCH_ROOT_CHECKOUT_ID, kind: 'directory', path: root, createdAt: ts },
  })
  yield* createChat('opener')
  yield* claimFolder('opener')
  yield* start(runCommand('opener', 'run-opener', folderOf('opener')))
  yield* createChat('other')
  yield* claimFolder('other')
  return { store, createChat, forkChat, start, settle, refusal }
})

const FOLDER_REFUSED = 'Chat folder belongs to another Conversation'

describe('admission to a No project chat folder', () => {
  it.effect('admits every turn of an opened chat in the folder of its opener', () =>
    Effect.gen(function* () {
      const { store, createChat, start, settle } = yield* makeFixture
      yield* createChat('opened', { openedBy: ['opener', 'run-opener', 1], folder: 'opener' })
      yield* start(runCommand('opened', 'run-first', folderOf('opener')))
      yield* settle('run-first', 'turnFailed')
      yield* start(runCommand('opened', 'run-retry', folderOf('opener'), { retryOfRunId: 'run-first' as never }))
      yield* settle('run-retry', 'turnCompleted')

      yield* settle('run-opener', 'turnCompleted')
      yield* store.setTaskArchived({
        commandId: 'archive-opener',
        taskId: 'opener' as never,
        archived: true,
        updatedAt: ts,
      })
      const queued = runCommand('opened', 'run-queued', SCRATCH_ROOT_CHECKOUT_ID)
      yield* store.enqueueFollowUp({
        commandId: 'queue-opened',
        issuedAt: ts,
        taskId: queued.taskId,
        conversationId: queued.conversationId,
        checkoutId: SCRATCH_ROOT_CHECKOUT_ID,
        prompt: 'Continue',
      })
      yield* store.promoteNextFollowUp(queued.conversationId, queued)

      const contexts = (yield* store.readTaskSnapshot('opened' as never, 10)).runContexts ?? []
      expect(new Map(contexts.map(context => [context.runId as string, context.checkoutId]))).toEqual(
        new Map(['run-first', 'run-retry', 'run-queued'].map(runId => [runId, folderOf('opener')])),
      )
    }).pipe(Effect.provide(WorkspaceStoreLive({ filename: ':memory:' }))),
  )

  it.effect('admits a chat opened by an opened chat in the folder both share', () =>
    Effect.gen(function* () {
      const { store, createChat, start } = yield* makeFixture
      yield* createChat('opened', { openedBy: ['opener', 'run-opener', 1], folder: 'opener' })
      yield* start(runCommand('opened', 'run-opened', folderOf('opener')))
      yield* createChat('nested', { openedBy: ['opened', 'run-opened', 2], folder: 'opener' })
      const receipt = yield* store.beginRun(runCommand('nested', 'run-nested', folderOf('opener')))
      expect(receipt).toMatchObject({ runId: 'run-nested', replayed: false })
    }).pipe(Effect.provide(WorkspaceStoreLive({ filename: ':memory:' }))),
  )

  it.effect('refuses a folder that the opening does not prove', () =>
    Effect.gen(function* () {
      const { createChat, refusal } = yield* makeFixture
      const opening = ['opener', 'run-opener', 1] as const
      yield* createChat('opened', { openedBy: opening, folder: 'opener' })
      expect(yield* refusal(runCommand('opened', 'run-a', folderOf('other')))).toBe(FOLDER_REFUSED)

      yield* createChat('without-folder', { openedBy: opening })
      expect(yield* refusal(runCommand('without-folder', 'run-b', folderOf('opener')))).toBe(FOLDER_REFUSED)

      yield* createChat('folder-of-a-third-chat', { openedBy: opening, folder: 'other' })
      expect(yield* refusal(runCommand('folder-of-a-third-chat', 'run-c', folderOf('other')))).toBe(FOLDER_REFUSED)

      yield* createChat('never-opened', { folder: 'opener' })
      expect(yield* refusal(runCommand('never-opened', 'run-d', folderOf('opener')))).toBe(FOLDER_REFUSED)
    }).pipe(Effect.provide(WorkspaceStoreLive({ filename: ':memory:' }))),
  )

  it.effect('admits a fork only in the folder its source turn ran in', () =>
    Effect.gen(function* () {
      const { store, forkChat, start, refusal } = yield* makeFixture
      yield* start(runCommand('other', 'run-other', folderOf('other')))
      yield* forkChat('fork', ['opener', 'run-opener'], 'opener')
      expect(yield* refusal(runCommand('fork', 'run-a', folderOf('other')))).toBe(FOLDER_REFUSED)
      expect(yield* store.beginRun(runCommand('fork', 'run-b', folderOf('opener')))).toMatchObject({ replayed: false })

      yield* forkChat('folder-of-a-third-chat', ['opener', 'run-opener'], 'other')
      expect(yield* refusal(runCommand('folder-of-a-third-chat', 'run-c', folderOf('other')))).toBe(FOLDER_REFUSED)

      yield* forkChat('turn-of-a-third-chat', ['opener', 'run-other'], 'other')
      expect(yield* refusal(runCommand('turn-of-a-third-chat', 'run-d', folderOf('other')))).toBe(FOLDER_REFUSED)
    }).pipe(Effect.provide(WorkspaceStoreLive({ filename: ':memory:' }))),
  )
})
