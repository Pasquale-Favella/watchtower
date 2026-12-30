import { ChatMessageService } from '@watchtower/core/application/commands/chat-message-service'
import {
  type DelegationCallerScope,
  DelegationService,
  type DelegationServiceOptions,
  matchesModelSearch,
  type StartDelegationRequest,
} from '@watchtower/core/application/commands/delegation-service'
import { ExecutionService } from '@watchtower/core/application/commands/execution-service'
import { DelegationCoordinator } from '@watchtower/core/application/execution/delegation-coordinator'
import { AgentDriver } from '@watchtower/core/ports/agent-driver'
import { AgentDriverRegistry } from '@watchtower/core/ports/agent-driver-registry'
import { WorkspaceStore } from '@watchtower/core/ports/workspace-store'
import { chatMessageBody } from '@watchtower/shared/chat-message-text'
import type { DelegationRecord } from '@watchtower/shared/schemas/delegation'
import type { WorkspaceCheckout } from '@watchtower/shared/schemas/workspace'
import type { BeginRunCommand } from '@watchtower/shared/schemas/workspace-store'
import * as Effect from 'effect/Effect'
import * as Fiber from 'effect/Fiber'
import * as Layer from 'effect/Layer'
import * as ManagedRuntime from 'effect/ManagedRuntime'
import { describe, expect, it, vi } from 'vitest'

import { IdGeneratorLive } from '../src/platform/id-generator-live.js'
import { WorkspaceStoreLive } from '../src/sqlite/workspace/workspace-store.js'

const ts = '2026-10-29T10:00:00Z'
const project = { id: 'p-1' as never, name: 'Project', repositoryIdentity: 'repo:one', createdAt: ts, updatedAt: ts }
const checkout = {
  id: 'co-1' as never,
  kind: 'main' as const,
  path: 'C:/repo',
  createdAt: ts,
  branch: 'feature/parent',
}
const parentTask = { id: 't-parent' as never, projectId: project.id, title: 'Parent', description: '', createdAt: ts }
const parentConversation = { id: 'c-parent' as never, title: 'Parent chat', createdAt: ts }
const parentCommand: BeginRunCommand = {
  commandId: 'cmd-parent',
  issuedAt: ts,
  runId: 'run-parent' as never,
  taskId: parentTask.id,
  conversationId: parentConversation.id,
  checkoutId: checkout.id,
  provisionalAgentSessionId: 'session-parent',
  generation: 1,
  driverId: 'codex-app-server',
  connectionId: 'codex-1',
  modelId: 'gpt-5',
  prompt: 'Coordinate the audit',
}

const parentCaller: DelegationCallerScope = {
  projectId: project.id,
  taskId: parentTask.id,
  conversationId: parentConversation.id,
  runId: parentCommand.runId,
  accessMode: 'auto',
}

const catalog = [
  {
    id: 'codex-1',
    label: 'Codex',
    driverId: 'codex-app-server',
    models: [{ id: 'gpt-5', label: 'GPT-5', modes: [{ id: 'high', label: 'High' }] }],
  },
  { id: 'acp-1', label: 'ACP agent', driverId: 'acp' },
]

const request = (overrides: Partial<StartDelegationRequest> = {}): StartDelegationRequest => ({
  task: 'Audit the parser',
  wait: false,
  waitTimeoutMs: 1_000,
  ...overrides,
})

const acceptRun = (store: WorkspaceStore['Service'], command: BeginRunCommand) =>
  Effect.gen(function* () {
    yield* store.beginRun(command)
    yield* store.claimDispatch(command.runId, 7, ts)
    yield* store.acknowledgeDispatch(command.runId, {
      ownerEpoch: 7,
      nativeSessionId: command.nativeSessionId ?? `native-${command.runId}`,
      nativeTurnId: 'native-turn',
      acknowledgedAt: ts,
    })
  })

interface HarnessOptions {
  readonly createWorktree?: DelegationServiceOptions['createWorktree']
  /** Settles each child inside its launch, before the start call returns, as a fast child can. */
  readonly settleChildOnLaunch?: boolean
  /** Cancels each new delegation right after it is created and before its child is launched. */
  readonly cancelAfterCreate?: boolean
  readonly wrapStore?: (store: WorkspaceStore['Service']) => WorkspaceStore['Service']
}

function buildHarness(options: HarnessOptions = {}) {
  const starts: Array<BeginRunCommand> = []
  const interrupts: Array<string> = []
  const followUps: Array<string> = []
  const steers: Array<{ readonly runId: string; readonly message: string }> = []
  const responses: Array<{ readonly requestId: string; readonly decision: unknown }> = []
  /** Set by openParent, so a launch can settle its child through the same coordinator the service uses. */
  const lifecycle: { coordinator?: DelegationCoordinator['Service']; service?: DelegationService['Service'] } = {}
  const liveStoreLayer = WorkspaceStoreLive({ filename: ':memory:' })
  const storeLayer = options.cancelAfterCreate
    ? Layer.effect(
        WorkspaceStore,
        Effect.gen(function* () {
          const real = yield* WorkspaceStore
          return {
            ...real,
            createDelegation: (command: Parameters<WorkspaceStore['Service']['createDelegation']>[0]) =>
              real.createDelegation(command).pipe(
                Effect.tap(() =>
                  Effect.gen(function* () {
                    const service = lifecycle.service
                    if (!service) return yield* Effect.die('The service was not opened for this harness.')
                    const cancel = yield* Effect.forkChild(service.cancel(parentCaller, command.record.id))
                    yield* Fiber.join(cancel)
                  }).pipe(Effect.orDie),
                ),
              ),
          } as WorkspaceStore['Service']
        }),
      ).pipe(Layer.provide(liveStoreLayer))
    : liveStoreLayer
  const registry = Layer.succeed(
    AgentDriverRegistry,
    AgentDriverRegistry.fromDrivers([
      AgentDriver.of({
        driverId: 'codex-app-server',
        connect: () => Effect.die('connect is not used by delegation service tests'),
        accessModes: ['approval-required', 'auto-accept-edits'],
      }),
      AgentDriver.of({
        driverId: 'acp',
        connect: () => Effect.die('connect is not used by delegation service tests'),
      }),
    ]),
  )
  const wrappedStoreLayer = options.wrapStore
    ? Layer.effect(WorkspaceStore, Effect.map(WorkspaceStore, options.wrapStore)).pipe(Layer.provide(storeLayer))
    : storeLayer
  const base = Layer.mergeAll(wrappedStoreLayer, registry, IdGeneratorLive)
  const execution = Layer.effect(
    ExecutionService,
    Effect.gen(function* () {
      const store = yield* WorkspaceStore
      return ExecutionService.of({
        start: (command: BeginRunCommand) =>
          acceptRun(store, command).pipe(
            Effect.tap(() => Effect.sync(() => starts.push(command))),
            Effect.tap(() =>
              options.settleChildOnLaunch
                ? Effect.gen(function* () {
                    yield* store.recordDriverEvent(command.runId, {
                      ownerEpoch: 7,
                      generation: 1,
                      eventId: 'launch-terminal',
                      occurredAt: ts,
                      event: { kind: 'turnCompleted', nativeTurnId: 'native-turn' },
                    })
                    const coordinator = lifecycle.coordinator
                    if (!coordinator) return yield* Effect.die('The coordinator was not opened for this harness.')
                    yield* Effect.forkDetach(coordinator.runFinished({ runId: command.runId, taskId: command.taskId }))
                  })
                : Effect.void,
            ),
            Effect.as({} as never),
          ),
        interrupt: (runId: string) =>
          Effect.sync(() => {
            interrupts.push(runId)
          }),
        cancelQueuedFollowUp: () => Effect.void,
        // Records the intent as the real service does, so a retry can find it.
        steer: (command: Parameters<WorkspaceStore['Service']['recordSteer']>[0]) =>
          store.recordSteer(command).pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                steers.push({ runId: command.runId, message: command.message })
              }),
            ),
          ),
        respond: (command: { readonly requestId: string; readonly decision: unknown }) =>
          Effect.sync(() => {
            responses.push({ requestId: command.requestId, decision: command.decision })
          }).pipe(Effect.as({} as never)),
        enqueueFollowUp: (command: { readonly commandId: string }) =>
          Effect.sync(() => {
            followUps.push(command.commandId)
          }).pipe(Effect.as({} as never)),
      } as unknown as ExecutionService['Service'])
    }),
  ).pipe(Layer.provideMerge(base))
  const service = DelegationService.layer({
    ownerEpoch: 7,
    loadConnections: () => Effect.succeed(catalog),
    ...(options.createWorktree ? { createWorktree: options.createWorktree } : {}),
  }).pipe(
    Layer.provideMerge(ChatMessageService.layer({ ownerEpoch: 7 })),
    Layer.provideMerge(DelegationCoordinator.layer),
    Layer.provideMerge(execution),
  )
  const runtime = ManagedRuntime.make(service)
  return { runtime, starts, interrupts, followUps, steers, responses, lifecycle }
}

type Built = ReturnType<typeof buildHarness>

async function openParent(
  built: Built,
  marker: Partial<Pick<typeof project & { isCoach: boolean; isDirector: boolean }, 'isCoach' | 'isDirector'>> = {},
  parent: Partial<BeginRunCommand> = {},
) {
  const store = await built.runtime.runPromise(WorkspaceStore)
  const service = await built.runtime.runPromise(DelegationService)
  built.lifecycle.coordinator = await built.runtime.runPromise(DelegationCoordinator)
  built.lifecycle.service = service
  await built.runtime.runPromise(store.registerProject({ project: { ...project, ...marker }, mainCheckout: checkout }))
  await built.runtime.runPromise(store.createTask({ task: parentTask, conversation: parentConversation }))
  await built.runtime.runPromise(acceptRun(store, { ...parentCommand, ...parent }))
  return { store, service }
}

const childCallerOf = (command: BeginRunCommand): DelegationCallerScope => ({
  projectId: project.id,
  taskId: command.taskId,
  conversationId: command.conversationId,
  runId: command.runId,
  accessMode: 'auto',
})

const textDelta = (runId: string, eventId: string, text: string) => ({
  ownerEpoch: 7,
  generation: 1,
  eventId,
  occurredAt: ts,
  event: { kind: 'textDelta' as const, text },
})

describe('model search', () => {
  it('matches every word against the model or its connection, ignoring punctuation', () => {
    const flint = { id: 'opencode/flint-40b-free', label: 'opencode/Flint 40B Free' }
    expect(matchesModelSearch(flint, 'OpenCode', 'flint free')).toBe(true)
    expect(matchesModelSearch(flint, 'OpenCode', 'opencode flint')).toBe(true)
    expect(matchesModelSearch(flint, 'OpenCode', 'Flint-Free')).toBe(true)
    expect(matchesModelSearch(flint, 'OpenCode', 'flint pro')).toBe(false)
  })
})

describe('DelegationService', () => {
  it.each([{ isCoach: true }, { isDirector: true }])(
    'offers no delegation to a Run of a hidden Project: %j',
    async marker => {
      const built = buildHarness()
      try {
        const { service } = await openParent(built, marker)
        await expect(built.runtime.runPromise(service.capabilities(parentCaller))).resolves.toMatchObject({
          remainingDepth: 0,
          connections: [],
        })
        await expect(built.runtime.runPromise(service.list(parentCaller, 10))).resolves.toEqual({
          items: [],
          truncated: false,
        })
        await expect(built.runtime.runPromise(service.start(parentCaller, request()))).rejects.toMatchObject({
          code: 'parent-not-active',
        })
        expect(built.starts).toEqual([])
      } finally {
        await built.runtime.dispose()
      }
    },
  )

  it('filters each catalog by search before any cap and counts the matches', async () => {
    const built = buildHarness()
    try {
      const { service } = await openParent(built)
      const all = await built.runtime.runPromise(service.capabilities(parentCaller))
      expect(all.connections.find(connection => connection.connectionId === 'codex-1')).toMatchObject({ modelCount: 1 })
      const found = await built.runtime.runPromise(service.capabilities(parentCaller, 'gpt 5'))
      expect(found.connections.find(connection => connection.connectionId === 'codex-1')?.models).toEqual([
        expect.objectContaining({ id: 'gpt-5' }),
      ])
      const missing = await built.runtime.runPromise(service.capabilities(parentCaller, 'flint free'))
      expect(missing.connections.find(connection => connection.connectionId === 'codex-1')).toMatchObject({
        models: [],
        modelCount: 0,
        modelsKnown: true,
      })
    } finally {
      await built.runtime.dispose()
    }
  })

  it('frames the child task with a named role and leaves a general task unchanged', async () => {
    const built = buildHarness()
    try {
      const { service } = await openParent(built)
      await built.runtime.runPromise(service.start(parentCaller, request({ clientRequestId: 'r1', role: 'review' })))
      await built.runtime.runPromise(service.start(parentCaller, request({ clientRequestId: 'r2', role: 'general' })))
      expect(built.starts[0]?.prompt).toBe('Act as the review agent for this delegated task.\n\nAudit the parser')
      expect(built.starts[1]?.prompt).toBe('Audit the parser')
    } finally {
      await built.runtime.dispose()
    }
  })

  it('reads the task and the agent text of a delegated task', async () => {
    const built = buildHarness()
    try {
      const { store, service } = await openParent(built)
      const summary = await built.runtime.runPromise(service.start(parentCaller, request()))
      const child = built.starts[0]
      if (!child) throw new Error('The delegation did not launch a child Run.')
      const childTask = await built.runtime.runPromise(store.readTaskDetail(child.taskId))
      expect(childTask.conversations[0]?.inheritedCheckoutId).toBe(parentCommand.checkoutId)
      await built.runtime.runPromise(store.recordDriverEvent(child.runId, textDelta(child.runId, 'd1', 'Found ')))
      await built.runtime.runPromise(store.recordDriverEvent(child.runId, textDelta(child.runId, 'd2', 'two bugs.')))
      const transcript = await built.runtime.runPromise(service.read(parentCaller, summary.delegationId, 6))
      expect(transcript.messages).toEqual([
        { role: 'task', text: 'Audit the parser', truncated: false },
        { role: 'agent', text: 'Found two bugs.', truncated: false },
      ])
      expect(transcript.summary.status).toBe('running')
    } finally {
      await built.runtime.dispose()
    }
  })

  it('steers a running delegated task and refuses to answer its approval', async () => {
    const built = buildHarness()
    try {
      const { store, service } = await openParent(built)
      const summary = await built.runtime.runPromise(service.start(parentCaller, request()))
      const child = built.starts[0]
      if (!child) throw new Error('The delegation did not launch a child Run.')
      await built.runtime.runPromise(
        service.send(parentCaller, summary.delegationId, { message: 'Focus on the lexer' }),
      )
      expect(built.steers.map(steer => ({ runId: steer.runId, message: chatMessageBody(steer.message) }))).toEqual([
        { runId: child.runId, message: 'Focus on the lexer' },
      ])

      await built.runtime.runPromise(
        store.setDelegationPendingRequest({
          commandId: 'pending-approval',
          delegationId: summary.delegationId,
          pendingRequest: { requestId: 'req-1', kind: 'approval' },
          occurredAt: ts,
        }),
      )
      const refused = await built.runtime.runPromise(
        service.send(parentCaller, summary.delegationId, { message: 'Approve it' }).pipe(Effect.flip),
      )
      expect(refused.code).toBe('invalid-request')
      expect(built.responses).toHaveLength(0)
    } finally {
      await built.runtime.dispose()
    }
  })

  it('refuses to resume a settled delegated task once the parent Run has finished', async () => {
    const built = buildHarness({ settleChildOnLaunch: true })
    try {
      const { store, service } = await openParent(built)
      const settled = await built.runtime.runPromise(
        service.start(parentCaller, request({ wait: true, waitTimeoutMs: 5_000 })),
      )
      await built.runtime.runPromise(
        store.recordDriverEvent(parentCommand.runId, {
          ownerEpoch: 7,
          generation: 1,
          eventId: 'parent-done',
          occurredAt: ts,
          event: { kind: 'turnCompleted', nativeTurnId: 'native-turn' },
        }),
      )
      const refused = await built.runtime.runPromise(
        service.send(parentCaller, settled.delegationId, { message: 'Again' }).pipe(Effect.flip),
      )
      expect(refused.code).toBe('parent-not-active')
      expect(built.starts).toHaveLength(1)
    } finally {
      await built.runtime.dispose()
    }
  })

  it('repeats a retried steer as a no-op instead of resuming the child after it settled', async () => {
    const built = buildHarness()
    try {
      const { store, service } = await openParent(built)
      const summary = await built.runtime.runPromise(service.start(parentCaller, request()))
      await built.runtime.runPromise(
        service.send(parentCaller, summary.delegationId, { message: 'Focus', clientRequestId: 'steer-1' }),
      )
      expect(built.steers).toHaveLength(1)
      await built.runtime.runPromise(
        store.settleDelegation({
          commandId: 'settle',
          delegationId: summary.delegationId,
          status: 'completed',
          resultText: 'Done',
          resultTruncated: false,
          occurredAt: ts,
        }),
      )
      await built.runtime.runPromise(
        service.send(parentCaller, summary.delegationId, { message: 'Focus', clientRequestId: 'steer-1' }),
      )
      expect(built.starts).toHaveLength(1)
    } finally {
      await built.runtime.dispose()
    }
  })

  it('resumes a settled delegated task with a follow-up Run in its own Conversation', async () => {
    const built = buildHarness({ settleChildOnLaunch: true })
    try {
      const { store, service } = await openParent(built, {}, { configValues: { thought_level: 'high' } })
      const start = vi.spyOn(await built.runtime.runPromise(ExecutionService), 'start')
      const settled = await built.runtime.runPromise(
        service.start(parentCaller, request({ wait: true, waitTimeoutMs: 5_000 })),
      )
      expect(settled.settled).toBe(true)
      const first = built.starts[0]
      if (!first) throw new Error('The delegation did not launch a child Run.')
      const resumed = await built.runtime.runPromise(
        service.send(parentCaller, settled.delegationId, { message: 'Now fix them', clientRequestId: 'follow-1' }),
      )
      const second = built.starts[1]
      expect(second).toMatchObject({
        taskId: first.taskId,
        conversationId: first.conversationId,
        prompt: 'Now fix them',
        modelId: first.modelId,
        configValues: { thought_level: 'high' },
        origin: 'delegation',
        delegationId: settled.delegationId,
      })
      expect(second?.runId).not.toBe(first.runId)
      expect(start).toHaveBeenNthCalledWith(2, second, { parentRunId: parentCaller.runId })
      expect(resumed.delegationId).toBe(settled.delegationId)
      const record = await built.runtime.runPromise(store.getDelegation(settled.delegationId))
      expect(record).toMatchObject({ childRunId: second?.runId, parentRunId: parentCommand.runId, wake: 'always' })

      await built.runtime.runPromise(
        service.send(parentCaller, settled.delegationId, { message: 'Now fix them', clientRequestId: 'follow-1' }),
      )
      expect(built.starts).toHaveLength(2)
    } finally {
      await built.runtime.dispose()
    }
  })

  it('replays a start with the same client request id without launching a second child', async () => {
    const built = buildHarness()
    try {
      const { service } = await openParent(built)
      const first = await built.runtime.runPromise(service.start(parentCaller, request({ clientRequestId: 'req-1' })))
      const second = await built.runtime.runPromise(service.start(parentCaller, request({ clientRequestId: 'req-1' })))
      expect(second.delegationId).toBe(first.delegationId)
      expect(built.starts).toHaveLength(1)
    } finally {
      await built.runtime.dispose()
    }
  })

  it('replays the original start after other delegates have started', async () => {
    const built = buildHarness()
    try {
      const { service } = await openParent(built)
      const first = await built.runtime.runPromise(service.start(parentCaller, request({ clientRequestId: 'keep' })))
      for (const id of ['a', 'b', 'c']) {
        await built.runtime.runPromise(service.start(parentCaller, request({ clientRequestId: id })))
      }
      const replayed = await built.runtime.runPromise(service.start(parentCaller, request({ clientRequestId: 'keep' })))
      expect(replayed.delegationId).toBe(first.delegationId)
    } finally {
      await built.runtime.dispose()
    }
  })

  it('refuses to start from a Run that is missing or has finished', async () => {
    const built = buildHarness()
    try {
      const { store, service } = await openParent(built)
      const missing = await built.runtime.runPromise(
        service.start({ ...parentCaller, runId: 'run-missing' as never }, request()).pipe(Effect.flip),
      )
      expect(missing.code).toBe('parent-not-active')

      await built.runtime.runPromise(
        store.recordDriverEvent(parentCommand.runId, {
          ownerEpoch: 7,
          generation: 1,
          eventId: 'parent-done',
          occurredAt: ts,
          event: { kind: 'turnCompleted', nativeTurnId: 'native-turn' },
        }),
      )
      const finished = await built.runtime.runPromise(service.start(parentCaller, request()).pipe(Effect.flip))
      expect(finished.code).toBe('parent-not-active')
      expect(built.starts).toHaveLength(0)
    } finally {
      await built.runtime.dispose()
    }
  })

  it('refuses a delegated task that tries to start another delegation', async () => {
    const built = buildHarness()
    try {
      const { service } = await openParent(built)
      await built.runtime.runPromise(service.start(parentCaller, request({ clientRequestId: 'first' })))
      const child = built.starts[0]
      if (!child) throw new Error('The first delegation did not launch a child Run.')
      const refused = await built.runtime.runPromise(
        service.start(childCallerOf(child), request({ clientRequestId: 'grandchild' })).pipe(Effect.flip),
      )
      expect(refused.code).toBe('depth-exceeded')
      expect(built.starts).toHaveLength(1)
    } finally {
      await built.runtime.dispose()
    }
  })

  it('starts more than one page of concurrent delegates and stops them when their parent is interrupted', async () => {
    const built = buildHarness()
    try {
      const { store, service } = await openParent(built)
      const run = built.runtime.runPromise.bind(built.runtime)
      const coordinator = await run(DelegationCoordinator)
      const count = 55
      for (let index = 0; index < count; index++) {
        const child = await run(service.start(parentCaller, request({ clientRequestId: `child-${index}` })))
        expect(child).toMatchObject({ status: 'running', settled: false })
      }
      expect(built.starts).toHaveLength(count)
      expect(new Set(built.starts.map(child => child.conversationId)).size).toBe(count)
      const activeRuns = new Set(built.starts.map(child => child.runId))
      let heldId: string | undefined
      for (const key of ['held', 'older-history', 'newer-history']) {
        const child = await run(service.start(parentCaller, request({ clientRequestId: key })))
        const id = child.delegationId
        await run(
          store.settleDelegation({
            commandId: `settle-${key}`,
            delegationId: id,
            status: 'completed',
            resultText: null,
            resultTruncated: false,
            occurredAt: ts,
          }),
        )
        await run(
          store.setDelegationWake({
            commandId: `wake-${key}`,
            delegationId: id,
            wakeState: key === 'held' ? 'pending' : 'delivered',
            occurredAt: ts,
          }),
        )
        if (key === 'held') heldId = id
      }
      const list = await run(service.listForTask({ taskId: parentTask.id, runId: parentCommand.runId, limit: 1 }))
      expect(list.items.filter(record => record.settledAt === null)).toHaveLength(count)
      expect(list.items.find(record => record.id === heldId)?.wakeState).toBe('pending')
      expect(list.items.filter(record => record.wakeState === 'delivered')).toHaveLength(1)
      expect(list.truncated).toBe(true)

      await run(
        store.recordDriverEvent(parentCommand.runId, {
          ownerEpoch: 7,
          generation: 1,
          eventId: 'parent-interrupted',
          occurredAt: ts,
          event: { kind: 'turnInterrupted', nativeTurnId: 'native-turn' },
        }),
      )
      await run(coordinator.runFinished({ runId: parentCommand.runId, taskId: parentTask.id }))
      expect(new Set(built.interrupts)).toEqual(activeRuns)
    } finally {
      await built.runtime.dispose()
    }
  })

  it('returns live status on the renderer list and both direct record reads', async () => {
    const built = buildHarness()
    try {
      const { store, service } = await openParent(built)
      const run = built.runtime.runPromise.bind(built.runtime)
      const { delegationId, childTaskId } = await run(service.start(parentCaller, request()))
      const child = built.starts[0]!
      async function verifyStatus(status: 'running' | 'waiting') {
        const list = await run(service.listForTask({ taskId: parentTask.id, runId: parentCommand.runId, limit: 50 }))
        expect(list.items).toMatchObject([{ id: delegationId, status, settledAt: null }])
        expect(await run(store.getDelegation(delegationId))).toMatchObject({ status })
        expect(await run(store.getDelegationByChildTask(childTaskId))).toMatchObject({ status })
        expect(await run(service.status(parentCaller, delegationId))).toMatchObject({ status })
      }
      await verifyStatus('running')
      await run(
        store.recordDriverEvent(child.runId, {
          ownerEpoch: 7,
          generation: 1,
          eventId: 'approval-pending',
          occurredAt: ts,
          event: {
            kind: 'requestPending',
            request: {
              requestId: 'approval',
              runId: child.runId,
              generation: 1,
              kind: 'approval',
              prompt: 'Run the tests?',
              questions: [],
            },
          },
        }),
      )
      await verifyStatus('waiting')
    } finally {
      await built.runtime.dispose()
    }
  })

  it('reports no pending request once the child Run has ended after its record was read', async () => {
    let stale: DelegationRecord | null = null
    const built = buildHarness({
      wrapStore: real => ({
        ...real,
        getDelegation: id => (stale?.id === id ? Effect.succeed(stale) : real.getDelegation(id)),
      }),
    })
    try {
      const { store, service } = await openParent(built)
      const run = built.runtime.runPromise.bind(built.runtime)
      const { delegationId } = await run(service.start(parentCaller, request()))
      const child = built.starts[0]
      if (!child) throw new Error('The child Run was not started.')
      await run(
        store.recordDriverEvent(child.runId, {
          ownerEpoch: 7,
          generation: 1,
          eventId: 'approval-pending',
          occurredAt: ts,
          event: {
            kind: 'requestPending',
            request: {
              requestId: 'approval',
              runId: child.runId,
              generation: 1,
              kind: 'approval',
              prompt: 'Run the tests?',
              questions: [],
            },
          },
        }),
      )
      stale = await run(store.getDelegation(delegationId))
      expect(stale).toMatchObject({ pendingRequest: { kind: 'approval' } })
      await run(
        store.recordDriverEvent(child.runId, {
          ownerEpoch: 7,
          generation: 1,
          eventId: 'child-completed',
          occurredAt: ts,
          event: { kind: 'turnCompleted', nativeTurnId: 'native-turn' },
        }),
      )
      await expect(run(service.status(parentCaller, delegationId))).resolves.toMatchObject({
        status: 'completed',
        settled: true,
        pendingRequest: null,
      })
    } finally {
      await built.runtime.dispose()
    }
  })

  it('lists result previews for the renderer while the record keeps the whole result', async () => {
    const built = buildHarness()
    try {
      const { store, service } = await openParent(built)
      const run = built.runtime.runPromise.bind(built.runtime)
      const { delegationId } = await run(service.start(parentCaller, request()))
      const resultText = 'r'.repeat(5_000)
      await run(
        store.settleDelegation({
          commandId: 'settle-long',
          delegationId,
          status: 'completed',
          resultText,
          resultTruncated: false,
          occurredAt: ts,
        }),
      )
      const list = await run(service.listForTask({ taskId: parentTask.id, limit: 50 }))
      expect(list.items).toHaveLength(1)
      expect(list.items[0]?.resultText?.length).toBeLessThanOrEqual(1_000)
      expect(resultText.startsWith(list.items[0]?.resultText ?? 'missing')).toBe(true)
      expect((await run(store.getDelegation(delegationId)))?.resultText).toBe(resultText)
    } finally {
      await built.runtime.dispose()
    }
  })

  it('refuses an escalated access mode and an explicit mode the connection lacks', async () => {
    const built = buildHarness()
    try {
      const { service } = await openParent(built)
      const escalated = await built.runtime.runPromise(
        service.start(parentCaller, request({ accessMode: 'full-access' })).pipe(Effect.flip),
      )
      expect(escalated.code).toBe('access-escalation-denied')

      const unsupported = await built.runtime.runPromise(
        service.start(parentCaller, request({ accessMode: 'auto' })).pipe(Effect.flip),
      )
      expect(unsupported.code).toBe('unsupported-access-mode')
      expect(built.starts).toHaveLength(0)
    } finally {
      await built.runtime.dispose()
    }
  })

  it('steps an inherited access mode down to what the connection supports and records the step', async () => {
    const built = buildHarness()
    try {
      const { store, service } = await openParent(built)
      const summary = await built.runtime.runPromise(service.start(parentCaller, request()))
      expect(summary).toMatchObject({ accessMode: 'auto-accept-edits', accessModeSteppedDownFrom: 'auto' })
      expect(built.starts[0]?.accessMode).toBe('auto-accept-edits')
      const record = await built.runtime.runPromise(store.getDelegation(summary.delegationId))
      expect(record).toMatchObject({ accessMode: 'auto-accept-edits', accessModeSteppedDownFrom: 'auto' })
    } finally {
      await built.runtime.dispose()
    }
  })

  it('passes a listed effort to the child Run and refuses one the chosen model does not offer', async () => {
    const built = buildHarness()
    try {
      const { store, service } = await openParent(built)
      const summary = await built.runtime.runPromise(
        service.start(parentCaller, request({ target: { connectionId: 'codex-1', modelId: 'gpt-5', modeId: 'high' } })),
      )
      const record = await built.runtime.runPromise(store.getDelegation(summary.delegationId))
      expect(record).toMatchObject({ modelId: 'gpt-5', modeId: 'high' })
      expect(built.starts[0]?.modeId).toBe('high')

      const refused = await built.runtime.runPromise(
        service
          .start(
            parentCaller,
            request({
              clientRequestId: 'bad-effort',
              target: { connectionId: 'codex-1', modelId: 'gpt-5', modeId: 'turbo' },
            }),
          )
          .pipe(Effect.flip),
      )
      expect(refused.code).toBe('invalid-request')
    } finally {
      await built.runtime.dispose()
    }
  })

  it("runs a delegate without a target on the parent's model and effort, and one with a target on its own", async () => {
    const built = buildHarness()
    try {
      const { store, service } = await openParent(
        built,
        {},
        {
          modeId: 'high',
          configValues: { thought_level: 'high' },
        },
      )
      const summary = await built.runtime.runPromise(service.start(parentCaller, request({ clientRequestId: 'same' })))
      expect(built.starts[0]).toMatchObject({
        modelId: 'gpt-5',
        modeId: 'high',
        configValues: { thought_level: 'high' },
      })
      const record = await built.runtime.runPromise(store.getDelegation(summary.delegationId))
      expect(record).toMatchObject({ modelId: 'gpt-5', modeId: 'high' })

      await built.runtime.runPromise(
        service.start(parentCaller, request({ clientRequestId: 'other', target: { connectionId: 'acp-1' } })),
      )
      expect(built.starts[1]).toMatchObject({ modelId: null, modeId: null })
      expect(built.starts[1]?.configValues).toBeUndefined()
    } finally {
      await built.runtime.dispose()
    }
  })

  it('marks a settled result read on status and leaves a running delegation unread', async () => {
    const built = buildHarness()
    try {
      const { store, service } = await openParent(built)
      const started = await built.runtime.runPromise(service.start(parentCaller, request()))
      const running = await built.runtime.runPromise(service.status(parentCaller, started.delegationId))
      expect(running).toMatchObject({ settled: false })
      expect((await built.runtime.runPromise(store.getDelegation(started.delegationId)))?.resultReadAt).toBeNull()

      await built.runtime.runPromise(
        store.settleDelegation({
          commandId: 'settle-for-status',
          delegationId: started.delegationId,
          status: 'completed',
          resultText: 'Audit done',
          resultTruncated: false,
          occurredAt: ts,
        }),
      )
      const settled = await built.runtime.runPromise(service.status(parentCaller, started.delegationId))
      expect(settled).toMatchObject({ status: 'completed', settled: true, resultText: 'Audit done' })
      expect((await built.runtime.runPromise(store.getDelegation(started.delegationId)))?.resultReadAt).not.toBeNull()
    } finally {
      await built.runtime.dispose()
    }
  })

  it('gives a wait caller a child that settles during launch, and queues no wake for the parent', async () => {
    const built = buildHarness({ settleChildOnLaunch: true })
    try {
      const { store, service } = await openParent(built)
      const summary = await built.runtime.runPromise(service.start(parentCaller, request({ wait: true })))
      expect(summary).toMatchObject({ status: 'completed', settled: true, waitTimedOut: false })
      const record = await built.runtime.runPromise(store.getDelegation(summary.delegationId))
      expect(record).toMatchObject({ wakeState: 'disposed' })
      expect(built.followUps).toEqual([])
    } finally {
      await built.runtime.dispose()
    }
  })

  it('lets only the direct parent cancel a delegation, while the user may cancel any', async () => {
    const built = buildHarness()
    try {
      const { service } = await openParent(built)
      const started = await built.runtime.runPromise(service.start(parentCaller, request()))
      const sibling: DelegationCallerScope = { ...parentCaller, taskId: 'task-other' as never }
      const refused = await built.runtime.runPromise(service.cancel(sibling, started.delegationId).pipe(Effect.flip))
      expect(refused.code).toBe('not-found')
      expect(built.interrupts).toEqual([])

      const cancelled = await built.runtime.runPromise(service.cancel(parentCaller, started.delegationId))
      expect(cancelled.cancelRequested).toBe(true)
      expect(built.interrupts).toEqual([built.starts[0]?.runId])

      const second = await built.runtime.runPromise(service.start(parentCaller, request({ clientRequestId: 'second' })))
      const fromUser = await built.runtime.runPromise(service.cancelFromUser(second.delegationId))
      expect(fromUser.cancelRequestedAt).not.toBeNull()
    } finally {
      await built.runtime.dispose()
    }
  })

  it('does not launch a child that was cancelled between its creation and its launch', async () => {
    const built = buildHarness({ cancelAfterCreate: true })
    try {
      const { store, service } = await openParent(built)
      const summary = await built.runtime.runPromise(service.start(parentCaller, request()))
      expect(built.starts).toEqual([])
      expect(summary).toMatchObject({ status: 'cancelled', settled: true })
      const record = await built.runtime.runPromise(store.getDelegation(summary.delegationId))
      expect(record).toMatchObject({ status: 'cancelled', wakeState: 'disposed' })
      expect(built.followUps).toEqual([])
    } finally {
      await built.runtime.dispose()
    }
  })

  it('gives a worktree delegation its own checkout branched from the parent branch', async () => {
    const created: Array<{ readonly baseBranch: string; readonly checkoutId: string }> = []
    const worktree: WorkspaceCheckout = {
      id: 'checkout-wt' as never,
      projectId: project.id,
      kind: 'worktree',
      path: 'C:/worktrees/child',
      branch: 'delegation/child',
      createdAt: ts,
    }
    const built = buildHarness({
      createWorktree: request =>
        Effect.sync(() => {
          created.push({ baseBranch: request.baseBranch, checkoutId: request.checkoutId })
          return worktree
        }),
    })
    try {
      const { store, service } = await openParent(built)
      await built.runtime.runPromise(
        store.registerCheckout({
          commandId: 'register-worktree',
          checkout: { ...worktree, kind: 'worktree' },
        }),
      )
      const summary = await built.runtime.runPromise(service.start(parentCaller, request({ isolation: 'worktree' })))
      expect(summary.isolation).toBe('worktree')
      expect(created).toEqual([{ baseBranch: 'feature/parent', checkoutId: checkout.id }])
      expect(built.starts[0]?.checkoutId).toBe(worktree.id)
    } finally {
      await built.runtime.dispose()
    }
  })
})
