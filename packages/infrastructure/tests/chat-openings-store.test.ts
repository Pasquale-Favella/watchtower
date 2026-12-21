import { WorkspaceStore } from '@watchtower/core/ports/workspace-store'
import type { BeginRunCommand, CreateTaskCommand } from '@watchtower/shared/schemas/workspace-store'
import * as Effect from 'effect/Effect'
import * as ManagedRuntime from 'effect/ManagedRuntime'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { WorkspaceStoreLive } from '../src/sqlite/workspace/workspace-store.js'

const ts = '2026-12-01T10:00:00Z'
const project = { id: 'p-1' as never, name: 'Project', repositoryIdentity: 'repo:one', createdAt: ts, updatedAt: ts }
const checkout = { id: 'co-1' as never, kind: 'main' as const, path: 'C:/repo', createdAt: ts }
const limits = { maxDepth: 2, maxPerRun: 2 }

const chat = (id: string, extra: Partial<CreateTaskCommand> = {}): CreateTaskCommand => ({
  commandId: `create:${id}`,
  task: { id: id as never, projectId: project.id, title: `Chat ${id}`, description: '', createdAt: ts },
  conversation: { id: `c-${id}` as never, title: `Chat ${id}`, createdAt: ts },
  ...extra,
})

const openedBy = (taskId: string, runId: string, depth = 1, override: Partial<typeof limits> = {}) => ({
  taskId: taskId as never,
  conversationId: `c-${taskId}` as never,
  runId: runId as never,
  depth,
  limits: { ...limits, ...override },
})

const runCommand = (taskId: string, runId: string): BeginRunCommand => ({
  commandId: `cmd-${runId}`,
  issuedAt: ts,
  runId: runId as never,
  taskId: taskId as never,
  conversationId: `c-${taskId}` as never,
  checkoutId: checkout.id,
  provisionalAgentSessionId: `session-${runId}`,
  generation: 1,
  driverId: 'codex-app-server',
  connectionId: 'codex-1',
  prompt: 'Work',
})

let runtime: ManagedRuntime.ManagedRuntime<WorkspaceStore, unknown>
let store: WorkspaceStore['Service']
const run = <A, E>(effect: Effect.Effect<A, E, never>) => runtime.runPromise(effect)
const failureCode = <A, E>(effect: Effect.Effect<A, E, never>) =>
  run(Effect.flip(effect).pipe(Effect.map(error => (error as { code?: string }).code)))

const startRun = (taskId: string, runId: string) =>
  run(
    Effect.gen(function* () {
      const command = runCommand(taskId, runId)
      yield* store.beginRun(command)
      yield* store.claimDispatch(command.runId, 7, ts)
      yield* store.acknowledgeDispatch(command.runId, {
        ownerEpoch: 7,
        nativeSessionId: `native-${runId}`,
        nativeTurnId: 'native-turn',
        acknowledgedAt: ts,
      })
    }),
  )

beforeAll(async () => {
  runtime = ManagedRuntime.make(WorkspaceStoreLive({ filename: ':memory:' }))
  store = await runtime.runPromise(WorkspaceStore)
  await run(store.registerProject({ project, mainCheckout: checkout }))
  await run(store.createTask(chat('t-a')))
  await startRun('t-a', 'run-a')
})

afterAll(() => runtime.dispose())

describe('chats opened by another chat', () => {
  it('links the opened chat to its opener both ways', async () => {
    const created = await run(store.createTask(chat('t-b', { openedBy: openedBy('t-a', 'run-a') })))
    expect(created).toMatchObject({ taskId: 't-b', replayed: false })
    const opened = await run(store.readTaskDetail('t-b' as never))
    expect(opened.openedFrom).toEqual({ taskId: 't-a', conversationId: 'c-t-a', runId: 'run-a', depth: 1 })
    const opener = await run(store.readTaskDetail('t-a' as never))
    expect(opener.openedFrom ?? null).toBeNull()
    expect(opener.openedChats).toEqual([
      { taskId: 't-b', conversationId: 'c-t-b', runId: 'run-a', title: 'Chat t-b', createdAt: ts },
    ])
  })

  it('replays a retried opening without a second link', async () => {
    const replay = await run(store.createTask(chat('t-b', { openedBy: openedBy('t-a', 'run-a') })))
    expect(replay.replayed).toBe(true)
    expect((await run(store.readTaskDetail('t-a' as never))).openedChats).toHaveLength(1)
    // The same command id with another opener is a conflict, not a replay.
    expect(await failureCode(store.createTask(chat('t-b', { openedBy: openedBy('t-b', 'run-a') })))).toBe(
      'command-conflict',
    )
  })

  it('refuses an opening past the per-run limit', async () => {
    await run(store.createTask(chat('t-c', { openedBy: openedBy('t-a', 'run-a') })))
    expect(await failureCode(store.createTask(chat('t-d', { openedBy: openedBy('t-a', 'run-a') })))).toBe(
      'admission-conflict',
    )
    expect(
      await run(
        store.readTaskDetail('t-d' as never).pipe(
          Effect.flip,
          Effect.map(() => 'missing'),
        ),
      ),
    ).toBe('missing')
  })

  it('counts depth from the opener and refuses past the limit or a wrong depth', async () => {
    await startRun('t-b', 'run-b')
    expect(await failureCode(store.createTask(chat('t-e', { openedBy: openedBy('t-b', 'run-b', 1) })))).toBe(
      'admission-conflict',
    )
    expect(
      await failureCode(store.createTask(chat('t-e', { openedBy: openedBy('t-b', 'run-b', 2, { maxDepth: 1 }) }))),
    ).toBe('admission-conflict')
    await run(store.createTask(chat('t-e', { openedBy: openedBy('t-b', 'run-b', 2) })))
    expect((await run(store.readTaskDetail('t-e' as never))).openedFrom).toMatchObject({ taskId: 't-b', depth: 2 })
  })

  it('refuses an unknown or finished opener, and a side chat as the opened chat', async () => {
    expect(await failureCode(store.createTask(chat('t-f', { openedBy: openedBy('t-a', 'run-missing') })))).toBe(
      'not-found',
    )
    await run(store.createTask(chat('t-g')))
    await run(store.beginRun(runCommand('t-g', 'run-g')))
    expect(await failureCode(store.createTask(chat('t-f', { openedBy: openedBy('t-g', 'run-g') })))).toBe(
      'invalid-transition',
    )
    const side = chat('t-side', { openedBy: openedBy('t-a', 'run-a', 1, { maxPerRun: 10 }) })
    expect(
      await failureCode(
        store.createTask({
          ...side,
          task: { ...side.task, sideChat: { parentTaskId: 't-a' as never, parentConversationId: 'c-t-a' as never } },
        }),
      ),
    ).toBe('membership-conflict')
  })
})
