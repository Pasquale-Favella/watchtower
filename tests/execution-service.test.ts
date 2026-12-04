import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem'
import * as NodePath from '@effect/platform-node/NodePath'
import * as Cause from 'effect/Cause'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Fiber from 'effect/Fiber'
import * as Layer from 'effect/Layer'
import * as ManagedRuntime from 'effect/ManagedRuntime'
import * as Stream from 'effect/Stream'
import { describe, expect, it, vi } from 'vitest'

import { DelegationService } from '@/core/application/commands/delegation-service.js'
import { ExecutionService, type ExecutionServiceOptions } from '@/core/application/commands/execution-service.js'
import {
  SCRATCH_PROJECT_ID,
  SCRATCH_ROOT_CHECKOUT_ID,
  scratchCheckoutId,
} from '@/core/application/commands/scratch-checkouts.js'
import { enrichSideChatPrompt } from '@/core/application/commands/workspace-side-chats.js'
import { DelegationCoordinator } from '@/core/application/execution/delegation-coordinator.js'
import {
  AgentDriver,
  type AgentDriverConnection,
  AgentDriverError,
  type AgentDriverSession,
  type AgentSessionContext,
} from '@/core/ports/agent-driver.js'
import { AgentDriverRegistry } from '@/core/ports/agent-driver-registry.js'
import { CheckoutResolver, CheckoutResolverError } from '@/core/ports/checkout-resolver.js'
import { HarnessConnectionResolutionError, HarnessConnectionResolver } from '@/core/ports/harness-connections.js'
import { HarnessInstallationGate } from '@/core/ports/harness-maintenance.js'
import { SideChatPersistence } from '@/core/ports/side-chat-persistence.js'
import { WorkspaceStore } from '@/core/ports/workspace-store.js'
import { harnessInstallationGateLayer } from '@/infrastructure/agent-harnesses/maintenance/installation-gate.js'
import { IdGeneratorLive } from '@/infrastructure/platform/id-generator-live.js'
import { WorkspaceStoreLive } from '@/infrastructure/sqlite/workspace/workspace-store.js'
import { COACH_CHECKOUT_ID, COACH_PROJECT_ID } from '@/platform/electron/main/workspace/coach-project.js'
import type { ResolvedCheckout } from '@/shared/schemas/checkout.js'
import type { AgentAccessMode, AgentCapabilities, AgentDriverEvent } from '@/shared/schemas/execution.js'
import type { AgentSessionId } from '@/shared/schemas/workspace.js'
import type { SideChatRecord } from '@/shared/schemas/workspace-side-chats.js'
import { type BeginRunCommand, WorkspaceStoreError } from '@/shared/schemas/workspace-store.js'

type RunEffect = <A, E>(effect: Effect.Effect<A, E>) => Promise<A>
type DriverConnect = AgentDriver['Service']['connect']

const fakeResolverLayer = (
  service: HarnessConnectionResolver['Service'] = HarnessConnectionResolver.of({
    resolve: connectionId => Effect.succeed({ connectionId }),
  }),
) => Layer.succeed(HarnessConnectionResolver, service)

const project = {
  id: 'project-1' as never,
  name: 'Project',
  repositoryIdentity: 'repo:one',
  createdAt: '2026-10-29T10:00:00Z',
  updatedAt: '2026-10-29T10:00:00Z',
}
const checkout = {
  id: 'checkout-1' as never,
  kind: 'main' as const,
  path: 'C:/repo',
  createdAt: '2026-10-29T10:00:00Z',
}
const task = {
  id: 'task-1' as never,
  projectId: project.id,
  title: 'Task',
  description: '',
  createdAt: '2026-10-29T10:00:00Z',
}
const conversation = { id: 'conversation-1' as never, title: 'Conversation', createdAt: '2026-10-29T10:00:00Z' }
const command: BeginRunCommand = {
  commandId: 'command-1',
  issuedAt: '2026-10-29T10:00:01Z',
  runId: 'run-1' as never,
  taskId: task.id,
  conversationId: conversation.id,
  checkoutId: checkout.id,
  provisionalAgentSessionId: 'session-1',
  generation: 1,
  driverId: 'test-driver',
  connectionId: 'connection-1',
  prompt: 'Fix the bug',
}

const supported = { support: 'supported' as const, restrictions: [], evidence: [{ source: 'driver' as const }] }
const capabilities: AgentCapabilities = {
  openSession: supported,
  loadSession: supported,
  submit: supported,
  interrupt: supported,
  steer: supported,
  respond: supported,
  reconcile: supported,
  models: [],
  modes: [],
}

const makeSession = (overrides: Partial<AgentDriverSession> = {}): AgentDriverSession => ({
  identity: { nativeSessionId: 'native-session', generation: 1 },
  capabilities,
  events: () => Stream.empty,
  submit: () => Effect.succeed({ nativeSessionId: 'native-session', nativeTurnId: 'native-turn', generation: 1 }),
  interrupt: () => Effect.succeed({ acknowledged: true, termination: 'stillRunning' }),
  steer: () => Effect.succeed({ outcome: 'accepted' as const }),
  respond: () => Effect.succeed({ outcome: 'accepted' as const }),
  reconcile: () => Stream.empty,
  ...overrides,
})

const makeConnection = (
  session: AgentDriverSession,
  overrides: Partial<AgentDriverConnection> = {},
): AgentDriverConnection => ({
  identity: { id: 'connection-1', driverId: 'test-driver', authentication: 'authenticated' },
  discover: () => Effect.succeed(capabilities),
  openSession: () => Effect.succeed(session),
  loadSession: () => Effect.succeed(session),
  close: () => Effect.void,
  ...overrides,
})

const resolvedCheckout: ResolvedCheckout = {
  canonicalPath: checkout.path,
  kind: 'main',
  repositoryIdentity: project.repositoryIdentity,
  mainCheckoutPath: checkout.path,
  branch: 'main',
  headRevision: null,
  dirty: { trackedChanges: 0, untrackedCount: 0, ignoredCount: 0 },
}
const checkoutResolverLayer = (
  resolve: CheckoutResolver['Service']['resolve'] = path =>
    Effect.succeed(
      path === 'C:/other-repo'
        ? { ...resolvedCheckout, canonicalPath: path, mainCheckoutPath: path, repositoryIdentity: 'repo:two' }
        : resolvedCheckout,
    ),
) =>
  Layer.succeed(
    CheckoutResolver,
    CheckoutResolver.of({
      resolve,
      createIsolatedWorktree: () => Effect.die('Unexpected worktree creation'),
      removeWorktree: () => Effect.die('Unexpected worktree removal'),
    }),
  )

const makeRuntime = (
  connect: DriverConnect,
  options: Partial<ExecutionServiceOptions> = {},
  storeService?: WorkspaceStore['Service'],
  additionalDrivers: ReadonlyArray<AgentDriver['Service']> = [],
  resolverLayer = fakeResolverLayer(),
  checkoutLayer = checkoutResolverLayer(),
) =>
  ManagedRuntime.make(
    Layer.provideMerge(
      ExecutionService.layer({ ownerEpoch: 7, ...options }),
      Layer.merge(
        Layer.merge(
          storeService ? Layer.succeed(WorkspaceStore, storeService) : WorkspaceStoreLive({ filename: ':memory:' }),
          Layer.succeed(
            AgentDriverRegistry,
            AgentDriverRegistry.fromDrivers([
              AgentDriver.of({ driverId: 'test-driver', connect }),
              ...additionalDrivers,
            ]),
          ),
        ),
        Layer.mergeAll(
          resolverLayer,
          checkoutLayer,
          NodeFileSystem.layer,
          NodePath.layer,
          IdGeneratorLive,
          harnessInstallationGateLayer,
        ),
      ),
    ),
  )

const setup = async (store: WorkspaceStore['Service'], run: RunEffect) => {
  await run(store.registerProject({ project, mainCheckout: checkout }))
  await run(store.createTask({ task, conversation }))
}

const directoryResolverLayer = checkoutResolverLayer((path, mode) =>
  Effect.try({
    try: () => {
      expect(mode).toBe('directory')
      return {
        ...resolvedCheckout,
        canonicalPath: realpathSync.native(path),
        kind: 'directory',
        repositoryIdentity: null,
        mainCheckoutPath: null,
        branch: null,
        headRevision: null,
      } as const
    },
    catch: () => new CheckoutResolverError({ code: 'path-missing', message: 'Checkout folder is missing' }),
  }),
)

const registerScratchChat = (store: WorkspaceStore['Service'], root: string) =>
  Effect.gen(function* () {
    yield* store.registerProject({
      project: { ...project, id: SCRATCH_PROJECT_ID, isScratch: true, repositoryIdentity: undefined },
      mainCheckout: { ...checkout, id: SCRATCH_ROOT_CHECKOUT_ID, kind: 'directory', path: root },
    })
    yield* store.createTask({ task: { ...task, projectId: SCRATCH_PROJECT_ID }, conversation })
  })

describe('ExecutionService', () => {
  it('lets a parent wait for its same-kind Delegated Task while a Harness update drains both Runs', async () => {
    const parentSubmitted = Deferred.makeUnsafe<undefined>()
    const childSubmitted = Deferred.makeUnsafe<undefined>()
    const finishParent = Deferred.makeUnsafe<undefined>()
    const finishChild = Deferred.makeUnsafe<undefined>()
    const updating = Deferred.makeUnsafe<undefined>()
    const makeHeldSession = (
      nativeSessionId: string,
      submitted: Deferred.Deferred<undefined>,
      finish: Deferred.Deferred<undefined>,
    ) =>
      makeSession({
        identity: { nativeSessionId, generation: 1 },
        submit: () =>
          Deferred.succeed(submitted, undefined).pipe(
            Effect.as({ nativeSessionId, nativeTurnId: 'native-turn', generation: 1 }),
          ),
        events: () =>
          Stream.fromEffect(
            Deferred.await(finish).pipe(Effect.as({ kind: 'turnCompleted' as const, nativeTurnId: 'native-turn' })),
          ),
      })
    const parent = makeHeldSession('native-parent', parentSubmitted, finishParent)
    const child = makeHeldSession('native-child', childSubmitted, finishChild)
    let coordinator: DelegationCoordinator['Service'] | undefined
    const runtime = makeRuntime(
      () =>
        Effect.succeed(
          makeConnection(parent, {
            openSession: context => Effect.succeed(context.runId === command.runId ? parent : child),
          }),
        ),
      {
        harnessKindForConnection: () => Effect.succeed('codex'),
        onRunFinished: claim => coordinator?.runFinished(claim) ?? Effect.void,
      },
    )
    try {
      const run = runtime.runPromise
      const store = await run(WorkspaceStore)
      await setup(store, run)
      const services = await run(
        Effect.gen(function* () {
          return { coordinator: yield* DelegationCoordinator, delegation: yield* DelegationService }
        }).pipe(
          Effect.provide(
            DelegationService.layer({
              loadConnections: () =>
                Effect.succeed([{ id: command.connectionId, label: 'Codex', driverId: command.driverId }]),
            }).pipe(Layer.provideMerge(DelegationCoordinator.layer)),
          ),
        ),
      )
      coordinator = services.coordinator
      const execution = await run(ExecutionService)
      const gate = await run(HarnessInstallationGate)
      await run(execution.start(command))
      await run(Deferred.await(parentSubmitted).pipe(Effect.timeout('1 second')))
      const update = runtime.runFork(gate.exclusive('codex', Deferred.succeed(updating, undefined)))

      // The tool call uses a fresh runtime fiber, like a live MCP request.
      const delegated = runtime.runFork(
        services.delegation.start(
          {
            projectId: project.id,
            taskId: task.id,
            conversationId: conversation.id,
            runId: command.runId,
            accessMode: 'approval-required',
          },
          { task: 'Run the audit', wait: true, waitTimeoutMs: 5_000 },
        ),
      )
      await run(
        Effect.raceFirst(
          Deferred.await(childSubmitted),
          Fiber.join(delegated).pipe(
            Effect.flatMap(result => Effect.die(`Delegation settled before child submit: ${result.status}`)),
          ),
        ).pipe(Effect.timeout('1 second')),
      )
      expect(await run(Deferred.isDone(updating))).toBe(false)
      await run(Deferred.succeed(finishChild, undefined))
      const outcome = await run(Fiber.join(delegated).pipe(Effect.timeout('1 second')))
      expect(outcome).toMatchObject({ status: 'completed', settled: true, waitTimedOut: false })
      expect(await run(Deferred.isDone(updating))).toBe(false)
      await run(Deferred.succeed(finishParent, undefined))
      await run(Fiber.join(update).pipe(Effect.timeout('1 second')))
      expect((await run(store.readTaskSnapshot(task.id, 10))).runs).toContainEqual(
        expect.objectContaining({ id: command.runId, status: 'completed' }),
      )
    } finally {
      await runtime.runPromise(Deferred.succeed(finishChild, undefined))
      await runtime.runPromise(Deferred.succeed(finishParent, undefined))
      await runtime.dispose()
    }
  })

  it.each(['completed', 'errored'] as const)(
    'lets a Harness update start after the %s session and its connection close',
    async outcome => {
      const submitted = Deferred.makeUnsafe<undefined>()
      const endSession = Deferred.makeUnsafe<undefined>()
      const closing = Deferred.makeUnsafe<undefined>()
      const finishClose = Deferred.makeUnsafe<undefined>()
      const updating = Deferred.makeUnsafe<undefined>()
      const session = makeSession({
        submit: () =>
          Deferred.succeed(submitted, undefined).pipe(
            Effect.as({ nativeSessionId: 'native-session', nativeTurnId: 'native-turn', generation: 1 }),
          ),
        events: () =>
          Stream.fromEffect(Deferred.await(endSession)).pipe(
            Stream.flatMap(() =>
              outcome === 'completed'
                ? Stream.succeed({ kind: 'turnCompleted', nativeTurnId: 'native-turn' })
                : Stream.fail(new AgentDriverError({ code: 'invalid-state', message: 'Session failed.' })),
            ),
          ),
      })
      const runtime = makeRuntime(
        () =>
          Effect.succeed(
            makeConnection(session, {
              close: () => Deferred.succeed(closing, undefined).pipe(Effect.andThen(Deferred.await(finishClose))),
            }),
          ),
        { harnessKindForConnection: () => Effect.succeed('codex') },
      )
      try {
        const run = runtime.runPromise
        await setup(await run(WorkspaceStore), run)
        const service = await run(ExecutionService)
        const gate = await run(HarnessInstallationGate)
        await run(service.start(command))
        await run(Deferred.await(submitted).pipe(Effect.timeout('3 seconds')))
        const update = runtime.runFork(gate.exclusive('codex', Deferred.succeed(updating, undefined)))
        await run(Deferred.succeed(endSession, undefined))
        await run(Deferred.await(closing).pipe(Effect.timeout('3 seconds')))
        expect(await run(Deferred.isDone(updating))).toBe(false)
        await run(Deferred.succeed(finishClose, undefined))
        await run(Fiber.join(update).pipe(Effect.timeout('3 seconds')))
        expect(await run(Deferred.isDone(updating))).toBe(true)
      } finally {
        await runtime.runPromise(Deferred.succeed(endSession, undefined))
        await runtime.runPromise(Deferred.succeed(finishClose, undefined))
        await runtime.dispose()
      }
    },
  )

  it.each(['codex', undefined] as const)(
    'applies an active Codex update to connections by Harness kind (%s)',
    async harnessKind => {
      const kindRead = Deferred.makeUnsafe<undefined>()
      const updating = Deferred.makeUnsafe<undefined>()
      const finishUpdate = Deferred.makeUnsafe<undefined>()
      const connected = Deferred.makeUnsafe<undefined>()
      const getCommand = vi.fn(() => 'agent-before-update')
      const connect = vi.fn(() => Deferred.succeed(connected, undefined).pipe(Effect.as(makeConnection(makeSession()))))
      const runtime = makeRuntime(
        connect,
        { harnessKindForConnection: () => Deferred.succeed(kindRead, undefined).pipe(Effect.as(harnessKind)) },
        undefined,
        [],
        fakeResolverLayer({
          resolve: connectionId => Effect.sync(() => ({ connectionId, configuration: { command: getCommand() } })),
        }),
      )
      try {
        const run = runtime.runPromise
        await setup(await run(WorkspaceStore), run)
        const service = await run(ExecutionService)
        const gate = await run(HarnessInstallationGate)
        const update = runtime.runFork(
          gate.exclusive(
            'codex',
            Deferred.succeed(updating, undefined).pipe(Effect.andThen(Deferred.await(finishUpdate))),
          ),
        )
        await run(Deferred.await(updating).pipe(Effect.timeout('3 seconds')))
        await run(service.start(command))
        await run(Deferred.await(kindRead).pipe(Effect.timeout('3 seconds')))
        if (harnessKind) {
          expect(getCommand).not.toHaveBeenCalled()
        } else {
          await run(Deferred.await(connected).pipe(Effect.timeout('3 seconds')))
        }
        getCommand.mockReturnValue('agent-after-update')
        await run(Deferred.succeed(finishUpdate, undefined))
        await run(Fiber.join(update).pipe(Effect.timeout('3 seconds')))
        await run(Deferred.await(connected).pipe(Effect.timeout('3 seconds')))
        expect(connect).toHaveBeenCalledWith({
          connectionId: command.connectionId,
          configuration: { command: harnessKind ? 'agent-after-update' : 'agent-before-update' },
        })
      } finally {
        await runtime.runPromise(Deferred.succeed(finishUpdate, undefined))
        await runtime.dispose()
      }
    },
  )

  it('dispatches No project chats into their registered directory and recreates it before the next Run', async () => {
    const temporary = mkdtempSync(join(tmpdir(), 'watchtower-scratch-dispatch-'))
    const profile = realpathSync.native(temporary)
    const root = join(profile, 'scratch')
    mkdirSync(root)
    const workspacePaths: string[] = []
    const runtime = makeRuntime(
      () => {
        const submitted = Effect.runSync(Deferred.make<undefined>())
        const nativeSessionId = `native-scratch-${workspacePaths.length + 1}`
        const session = makeSession({
          identity: { nativeSessionId, generation: 1 },
          submit: () =>
            Deferred.succeed(submitted, undefined).pipe(
              Effect.as({ nativeSessionId, nativeTurnId: 'native-turn', generation: 1 }),
            ),
          events: () =>
            Stream.fromEffect(Deferred.await(submitted)).pipe(
              Stream.flatMap(() =>
                Stream.fromIterable([
                  { kind: 'turnStarted' as const, nativeTurnId: 'native-turn' },
                  { kind: 'turnCompleted' as const, nativeTurnId: 'native-turn' },
                ]),
              ),
            ),
        })
        return Effect.succeed(
          makeConnection(session, {
            openSession: context =>
              Effect.sync(() => {
                workspacePaths.push(context.workspacePath)
                return session
              }),
          }),
        )
      },
      {},
      undefined,
      [],
      fakeResolverLayer(),
      directoryResolverLayer,
    )
    try {
      const store = await runtime.runPromise(WorkspaceStore)
      const execution = await runtime.runPromise(ExecutionService)
      await runtime.runPromise(registerScratchChat(store, root))
      const initial = { ...command, checkoutId: SCRATCH_ROOT_CHECKOUT_ID, prompt: 'Fix the bug now please soon' }
      const accepted = await runtime.runPromise(execution.start(initial))
      const waitFor = (runId: BeginRunCommand['runId']) =>
        expect
          .poll(async () => {
            const snapshot = await runtime.runPromise(store.readTaskSnapshot(task.id, 2))
            return snapshot.runs.find(run => run.id === runId)?.status
          })
          .toBe('completed')
      await waitFor(accepted.runId)
      const folder = join(root, '2026-10-29-fix-the-bug-now-please-sation-1')
      const detail = await runtime.runPromise(store.getProject(SCRATCH_PROJECT_ID))
      const [registered] = detail.otherCheckouts
      expect(registered).toMatchObject({ kind: 'directory', scratchConversationId: conversation.id })
      expect(workspacePaths).toEqual([registered?.path])
      expect(registered?.path).toBe(folder)
      expect(await runtime.runPromise(execution.start(initial))).toMatchObject({
        runId: accepted.runId,
        replayed: true,
      })
      mkdirSync(join(folder, 'child'))
      writeFileSync(join(folder, 'child', 'message.txt'), 'old contents')
      rmSync(folder, { recursive: true })
      const followUp = await runtime.runPromise(
        execution.start({
          ...initial,
          commandId: 'follow-up-command',
          provisionalAgentSessionId: 'follow-up-session',
          runId: 'follow-up-run' as never,
          prompt: 'Different prompt',
        }),
      )
      await waitFor(followUp.runId)
      expect(workspacePaths).toEqual([folder, folder])
      expect(readdirSync(folder)).toEqual([])
      const snapshot = await runtime.runPromise(store.readTaskSnapshot(task.id, 2))
      expect(snapshot.runContexts?.map(context => context.checkoutId)).toEqual([registered?.id, registered?.id])
      const movedRoot = join(profile, 'original-scratch')
      const outside = join(profile, 'outside-scratch')
      mkdirSync(outside)
      rmSync(folder, { recursive: true })
      renameSync(root, movedRoot)
      symlinkSync(outside, root, 'junction')
      const redirected = { ...initial, commandId: 'redirected-folder', runId: 'redirected-folder' as never }
      await runtime.runPromise(execution.start(redirected))
      const waitForFailure = (runId: BeginRunCommand['runId']) =>
        expect
          .poll(
            async () =>
              (await runtime.runPromise(store.readTaskSnapshot(task.id, 4))).runs.find(run => run.id === runId)?.status,
          )
          .toBe('failed')
      await waitForFailure(redirected.runId)
      expect(readdirSync(outside)).toEqual([])
      rmSync(root, { recursive: true })
      renameSync(movedRoot, root)

      mkdirSync(folder)
      mkdirSync(join(root, '.git'))
      writeFileSync(join(root, '.git', 'HEAD'), 'ref: refs/heads/main\n')
      const enclosing = { ...initial, commandId: 'enclosing-git', runId: 'enclosing-git' as never }
      await runtime.runPromise(execution.start(enclosing))
      await waitForFailure(enclosing.runId)
      expect(workspacePaths).toEqual([folder, folder])
    } finally {
      await runtime.dispose()
      rmSync(temporary, { recursive: true, force: true })
    }
  })

  it('promotes a follow-up queued during the first folder claim in the bound native session', async () => {
    const temporary = mkdtempSync(join(tmpdir(), 'watchtower-scratch-queue-'))
    const storeRuntime = ManagedRuntime.make(WorkspaceStoreLive({ filename: ':memory:' }))
    const store = await storeRuntime.runPromise(WorkspaceStore)
    const claiming = Deferred.makeUnsafe<undefined>()
    const releaseClaim = Deferred.makeUnsafe<undefined>()
    const firstSubmitted = Deferred.makeUnsafe<undefined>()
    const followUpSubmitted = Deferred.makeUnsafe<undefined>()
    const finishFirst = Deferred.makeUnsafe<undefined>()
    const opened: string[] = []
    const loaded: string[] = []
    let connected = 0
    const runtime = makeRuntime(
      () => {
        const index = connected++
        const nativeTurnId = index === 0 ? 'first' : 'follow-up'
        const submitted = index === 0 ? firstSubmitted : followUpSubmitted
        const terminal = Effect.gen(function* () {
          yield* Deferred.await(submitted)
          if (index === 0) yield* Deferred.await(finishFirst)
          return { kind: 'turnCompleted', nativeTurnId } as const
        })
        const session = makeSession({
          events: () => Stream.fromEffect(terminal),
          submit: () =>
            Deferred.succeed(submitted, undefined).pipe(
              Effect.as({ nativeSessionId: 'native-session', nativeTurnId, generation: 1 }),
            ),
        })
        return Effect.succeed(
          makeConnection(session, {
            openSession: context =>
              Effect.sync(() => {
                opened.push(context.workspacePath)
                return session
              }),
            loadSession: context =>
              Effect.sync(() => {
                loaded.push(context.workspacePath)
                return session
              }),
          }),
        )
      },
      {},
      {
        ...store,
        registerCheckout: input =>
          Effect.gen(function* () {
            yield* Deferred.succeed(claiming, undefined)
            yield* Deferred.await(releaseClaim)
            return yield* store.registerCheckout(input)
          }),
      },
      [],
      fakeResolverLayer(),
      directoryResolverLayer,
    )
    const run = runtime.runPromise
    const first = { ...command, checkoutId: SCRATCH_ROOT_CHECKOUT_ID }
    const followUp = { ...first, commandId: 'queued-during-claim', prompt: 'Follow up' }
    let starting: Promise<unknown> | undefined
    try {
      await run(registerScratchChat(store, realpathSync.native(temporary)))
      const execution = await run(ExecutionService)
      starting = run(execution.start(first))
      await run(Deferred.await(claiming))
      await run(execution.enqueueFollowUp(followUp))
      expect((await run(store.listQueuedFollowUps(conversation.id))).items[0]).toMatchObject({
        checkoutId: SCRATCH_ROOT_CHECKOUT_ID,
        held: false,
      })
      await run(Deferred.succeed(releaseClaim, undefined))
      await starting
      await run(Deferred.await(firstSubmitted))
      const bound = (await run(store.getProject(SCRATCH_PROJECT_ID))).otherCheckouts[0]
      expect((await run(store.listQueuedFollowUps(conversation.id))).items[0]?.checkoutId).toBe(bound?.id)
      await run(Deferred.succeed(finishFirst, undefined))
      await run(Deferred.await(followUpSubmitted).pipe(Effect.timeout('3 seconds')))
      expect(opened).toEqual([bound?.path])
      expect(loaded).toEqual([bound?.path])
      const snapshot = await run(store.readTaskSnapshot(task.id, 2))
      expect(snapshot.runContexts?.map(context => context.checkoutId)).toEqual([bound?.id, bound?.id])
    } finally {
      await run(Deferred.succeed(releaseClaim, undefined))
      await run(Deferred.succeed(finishFirst, undefined))
      await starting?.catch(() => undefined)
      await runtime.dispose()
      await storeRuntime.dispose()
      rmSync(temporary, { recursive: true, force: true })
    }
  })

  it('dispatches a shared Delegated Task into its recorded parent folder', async () => {
    const temporary = mkdtempSync(join(tmpdir(), 'watchtower-scratch-delegation-'))
    const root = realpathSync.native(temporary)
    const opened = Deferred.makeUnsafe<string>()
    const session = makeSession()
    const runtime = makeRuntime(
      () =>
        Effect.succeed(
          makeConnection(session, {
            openSession: context => Deferred.succeed(opened, context.workspacePath).pipe(Effect.as(session)),
          }),
        ),
      {},
      undefined,
      [],
      fakeResolverLayer(),
      directoryResolverLayer,
    )
    try {
      const run = runtime.runPromise
      const store = await run(WorkspaceStore)
      const execution = await run(ExecutionService)
      await run(registerScratchChat(store, root))
      const path = join(root, 'parent')
      mkdirSync(path)
      const checkoutId = scratchCheckoutId(conversation.id)
      await run(
        store.registerCheckout({
          commandId: 'register-parent-folder',
          checkout: {
            id: checkoutId,
            projectId: SCRATCH_PROJECT_ID,
            kind: 'directory',
            path,
            scratchConversationId: conversation.id,
            createdAt: command.issuedAt,
          },
        }),
      )
      await run(store.beginRun({ ...command, checkoutId }))
      await run(store.claimDispatch(command.runId, 7, command.issuedAt))
      const child = {
        ...command,
        commandId: 'start-delegated-task',
        runId: 'delegated-run' as never,
        taskId: 'delegated-task' as never,
        conversationId: 'delegated-conversation' as never,
        provisionalAgentSessionId: 'delegated-session',
        checkoutId,
      }
      const delegationCommandId = 'create-delegated-task'
      await run(
        store.createDelegation({
          commandId: delegationCommandId,
          issuedAt: command.issuedAt,
          parentRunId: command.runId,
          parentTaskId: task.id,
          parentConversationId: conversation.id,
          task: { ...task, id: child.taskId, projectId: SCRATCH_PROJECT_ID },
          // Older Delegations carry the checkout in their record alone.
          conversation: { ...conversation, id: child.conversationId },
          record: {
            id: 'scratch-delegation' as never,
            commandId: delegationCommandId,
            projectId: SCRATCH_PROJECT_ID,
            parentRunId: command.runId,
            parentTaskId: task.id,
            parentConversationId: conversation.id,
            childRunId: child.runId,
            childTaskId: child.taskId,
            childConversationId: child.conversationId,
            depth: 1,
            title: 'Delegated task',
            driverId: child.driverId,
            connectionId: child.connectionId,
            checkoutId,
            isolation: 'shared',
            accessMode: 'approval-required',
            accessModeRequested: null,
            accessModeSteppedDownFrom: null,
            modelId: null,
            modeId: null,
            status: 'queued',
            wake: 'always',
            wakeState: 'notDue',
            pendingRequest: null,
            resultText: null,
            resultTruncated: false,
            resultReadAt: null,
            cancelRequestedAt: null,
            createdAt: command.issuedAt,
            settledAt: null,
          },
          limits: { maxDepth: 1 },
        }),
      )
      await run(execution.start(child))
      expect(await run(Deferred.await(opened).pipe(Effect.timeout('3 seconds')))).toBe(path)
      expect((await run(store.getProject(SCRATCH_PROJECT_ID))).otherCheckouts.map(item => item.id)).toEqual([
        checkoutId,
      ])
    } finally {
      await runtime.dispose()
      rmSync(temporary, { recursive: true, force: true })
    }
  })

  it.each([
    { id: COACH_PROJECT_ID, checkoutId: COACH_CHECKOUT_ID, isCoach: true },
    { id: SCRATCH_PROJECT_ID, checkoutId: SCRATCH_ROOT_CHECKOUT_ID, isScratch: true },
  ])('revalidates a legacy Git record for $id in directory mode', async managed => {
    const temporary = mkdtempSync(join(tmpdir(), 'watchtower-managed-dispatch-'))
    const root = realpathSync.native(temporary)
    const opened = Deferred.makeUnsafe<string>()
    const runtime = makeRuntime(
      () =>
        Effect.succeed(
          makeConnection(makeSession(), {
            openSession: context => Deferred.succeed(opened, context.workspacePath).pipe(Effect.as(makeSession())),
          }),
        ),
      {},
      undefined,
      [],
      fakeResolverLayer(),
      directoryResolverLayer,
    )
    try {
      const run = runtime.runPromise
      const store = await run(WorkspaceStore)
      const execution = await run(ExecutionService)
      const { checkoutId, ...managedProject } = managed
      await run(
        store.registerProject({
          project: { ...project, ...managedProject },
          mainCheckout: { ...checkout, id: checkoutId, path: root },
        }),
      )
      await run(
        store.createTask({
          task: { ...task, projectId: managed.id },
          conversation: { ...conversation, inheritedCheckoutId: checkoutId },
        }),
      )
      await run(execution.start({ ...command, checkoutId }))
      expect(await run(Deferred.await(opened).pipe(Effect.timeout('3 seconds')))).toBe(root)
    } finally {
      await runtime.dispose()
      rmSync(temporary, { recursive: true, force: true })
    }
  })

  it('hands prior Conversation context to a fresh connection without duplicating or rewriting the current user message', async () => {
    const storeRuntime = ManagedRuntime.make(WorkspaceStoreLive({ filename: ':memory:' }))
    const store = await storeRuntime.runPromise(WorkspaceStore)
    const runStore: RunEffect = effect => storeRuntime.runPromise(effect)
    await setup(store, runStore)
    const submitted: string[] = []
    const runtime = makeRuntime(
      () => {
        const submittedSignal = Effect.runSync(Deferred.make<undefined>())
        const nativeSessionId = `native-${submitted.length + 1}`
        const session = makeSession({
          identity: { nativeSessionId, generation: 1 },
          events: () =>
            Stream.fromEffect(Deferred.await(submittedSignal)).pipe(
              Stream.flatMap(() =>
                Stream.fromIterable([
                  { kind: 'turnStarted' as const, nativeTurnId: 'native-turn' },
                  { kind: 'textDelta' as const, text: 'Earlier assistant answer.' },
                  { kind: 'turnCompleted' as const, nativeTurnId: 'native-turn' },
                ]),
              ),
            ),
          submit: input =>
            Effect.as(Deferred.succeed(submittedSignal, undefined), {
              nativeSessionId,
              nativeTurnId: 'native-turn',
              generation: 1,
            }).pipe(
              Effect.tap(() =>
                Effect.sync(() => {
                  submitted.push(input.messages[0]?.content ?? '')
                }),
              ),
            ),
        })
        return Effect.succeed(
          makeConnection(session, {
            identity: {
              id: `connection-${submitted.length + 1}`,
              driverId: 'test-driver',
              authentication: 'authenticated',
            },
          }),
        )
      },
      {},
      store,
    )
    try {
      const run: RunEffect = effect => runtime.runPromise(effect)
      const service = await runtime.runPromise(ExecutionService)
      await run(service.start({ ...command, prompt: 'First question' }))
      await expect
        .poll(async () => (await run(store.readTaskSnapshot(task.id, 10))).runs.find(run => run.id === command.runId))
        .toMatchObject({ status: 'completed' })

      await run(
        service.start({
          ...command,
          commandId: 'switch-connection',
          runId: 'switch-connection-run' as never,
          provisionalAgentSessionId: 'switch-connection-session',
          connectionId: 'connection-2',
          modelId: 'model-2',
          prompt: 'Second question',
        }),
      )
      await expect
        .poll(async () =>
          (await run(store.readTaskSnapshot(task.id, 10))).runs.find(run => run.id === 'switch-connection-run'),
        )
        .toMatchObject({ status: 'completed' })

      expect(submitted[0]).toBe('First question')
      expect(submitted[1]).toContain('Earlier assistant answer.')
      expect(submitted[1]).toContain('User: First question')
      expect(submitted[1].match(/Second question/g)).toHaveLength(1)
      const page = await run(store.readConversationPage(conversation.id, 0, 100))
      expect(page.items.find(item => item.event.runId === 'switch-connection-run')?.userMessage?.content).toBe(
        'Second question',
      )
      expect(page.items.find(item => item.event.kind === 'contextHandoff')?.event.data).toMatchObject({
        sourceRunId: command.runId,
        sourceConnectionId: 'connection-1',
        targetConnectionId: 'connection-2',
        targetModelId: 'model-2',
        truncated: false,
      })
      const snapshot = await run(store.readTaskSnapshot(task.id, 10))
      expect(snapshot.runContexts?.find(context => context.runId === 'switch-connection-run')?.modelId).toBe('model-2')
    } finally {
      await runtime.dispose()
      await storeRuntime.dispose()
    }
  })

  it('keeps the user prompt in storage while seeding only the first native side-chat turn with parent context', async () => {
    const sideTask = { ...task, id: 'side-task:execution-test' as never }
    const record: SideChatRecord = {
      binding: {
        id: 'side-chat:execution-test',
        commandId: 'execution-test',
        parentTaskId: task.id,
        parentConversationId: conversation.id,
        taskId: sideTask.id,
        conversationId: conversation.id,
        projectId: project.id,
        checkoutId: checkout.id,
        parentHighWatermark: 8,
        contextTruncated: false,
        title: 'Parent decision',
        createdAt: command.issuedAt,
      },
      request: { commandId: 'execution-test', parentTaskId: task.id, parentConversationId: conversation.id },
      context: 'Parent decision: preserve the central project picker.',
    }
    const persistence = SideChatPersistence.of({
      get: id => Effect.succeed(id === record.binding.id ? record : null),
      put: () => Effect.die('Unexpected side-chat write'),
      list: () => Effect.die('Unexpected side-chat list'),
      remove: () => Effect.die('Unexpected side-chat removal'),
    })
    const storeRuntime = ManagedRuntime.make(WorkspaceStoreLive({ filename: ':memory:' }))
    const store = await storeRuntime.runPromise(WorkspaceStore)
    const runStore: RunEffect = effect => storeRuntime.runPromise(effect)
    await runStore(store.registerProject({ project, mainCheckout: checkout }))
    await runStore(store.createTask({ task: sideTask, conversation }))
    const claimedPrompts: string[] = []
    const submittedPrompts: Array<string | undefined> = []
    const session = makeSession({
      events: () => Stream.succeed({ kind: 'turnCompleted', nativeTurnId: 'native-turn' }),
      submit: input =>
        Effect.sync(() => {
          submittedPrompts.push(input.messages[0]?.content)
          return { nativeSessionId: 'native-session', nativeTurnId: 'native-turn', generation: 1 }
        }),
    })
    const runtime = makeRuntime(
      () => Effect.succeed(makeConnection(session)),
      {
        enrichPrompt: (claim, workspaceStore) =>
          enrichSideChatPrompt(claim.taskId, claim.prompt, claim.nativeSessionId).pipe(
            Effect.provideService(SideChatPersistence, persistence),
            Effect.provideService(WorkspaceStore, workspaceStore),
            Effect.mapError(() => new AgentDriverError({ code: 'invalid-state', message: 'Context unavailable.' })),
          ),
      },
      WorkspaceStore.of({
        ...store,
        claimDispatch: (...args) =>
          store.claimDispatch(...args).pipe(Effect.tap(claim => Effect.sync(() => claimedPrompts.push(claim.prompt)))),
      }),
    )
    try {
      const run: RunEffect = effect => runtime.runPromise(effect)
      const service = await runtime.runPromise(ExecutionService)
      await run(service.start({ ...command, taskId: sideTask.id, prompt: 'First side question' }))
      await expect
        .poll(async () => (await run(store.readTaskSnapshot(sideTask.id, 10))).runs[0]?.status)
        .toBe('completed')
      await run(
        service.start({
          ...command,
          taskId: sideTask.id,
          commandId: 'side-continuation',
          runId: 'side-continuation-run' as never,
          provisionalAgentSessionId: 'side-continuation-session',
          nativeSessionId: 'native-session',
          prompt: 'Continue the side discussion',
        }),
      )
      await expect
        .poll(
          async () =>
            (await run(store.readTaskSnapshot(sideTask.id, 10))).runs.find(item => item.id === 'side-continuation-run')
              ?.status,
        )
        .toBe('completed')
      expect(claimedPrompts).toEqual(['First side question', 'Continue the side discussion'])
      const page = await run(store.readConversationPage(conversation.id, 0, 100))
      expect(page.items.flatMap(item => (item.userMessage ? [item.userMessage.content] : []))).toEqual(claimedPrompts)
      expect(submittedPrompts[0]).toContain('First side question')
      expect(submittedPrompts[0]).toContain(record.context)
      expect(submittedPrompts[1]).toBe('Continue the side discussion')
    } finally {
      await runtime.dispose()
      await storeRuntime.dispose()
    }
  })

  it('delivers a pending side chat bring-back once, with the next Run of the main Conversation', async () => {
    const storeRuntime = ManagedRuntime.make(WorkspaceStoreLive({ filename: ':memory:' }))
    const store = await storeRuntime.runPromise(WorkspaceStore)
    const runStore: RunEffect = effect => storeRuntime.runPromise(effect)
    await setup(store, runStore)
    await runStore(
      store.recordSideChatBringBack({
        id: 'bring-back-1',
        parentTaskId: task.id,
        parentConversationId: conversation.id,
        sideChatId: 'side-chat:execution-test',
        sideTaskId: 'side-task:execution-test' as never,
        sideConversationId: 'side-conversation:execution-test' as never,
        sourceRunId: 'side-source-run' as never,
        title: 'Side chat',
        digest: 'User: which picker?\nAssistant: keep the central picker.',
        truncated: false,
        status: 'pending',
        createdAt: '2026-10-29T10:00:05.000Z',
        consumedRunId: null,
        consumedAt: null,
      }),
    )
    const submittedPrompts: Array<string | undefined> = []
    const session = makeSession({
      events: () => Stream.succeed({ kind: 'turnCompleted', nativeTurnId: 'native-turn' }),
      submit: input =>
        Effect.sync(() => {
          submittedPrompts.push(input.messages[0]?.content)
          return { nativeSessionId: 'native-session', nativeTurnId: 'native-turn', generation: 1 }
        }),
    })
    const runtime = makeRuntime(() => Effect.succeed(makeConnection(session)), {}, store)
    try {
      const run: RunEffect = effect => runtime.runPromise(effect)
      const service = await runtime.runPromise(ExecutionService)
      await run(service.start({ ...command, prompt: 'Main question' }))
      await expect.poll(async () => (await run(store.readTaskSnapshot(task.id, 10))).runs[0]?.status).toBe('completed')
      await run(
        service.start({
          ...command,
          commandId: 'main-second',
          runId: 'main-second-run' as never,
          provisionalAgentSessionId: 'main-second-session',
          prompt: 'Second question',
        }),
      )
      await expect
        .poll(
          async () =>
            (await run(store.readTaskSnapshot(task.id, 10))).runs.find(item => item.id === 'main-second-run')?.status,
        )
        .toBe('completed')
      expect(submittedPrompts[0]).toContain('Side chat "Side chat" was brought back')
      expect(submittedPrompts[0]).toContain('Assistant: keep the central picker.')
      expect(submittedPrompts[0]).toContain('Current request: Main question')
      expect(submittedPrompts[1]).toBe('Second question')
      await expect(run(store.readPendingSideChatBringBack(conversation.id))).resolves.toBeNull()
    } finally {
      await runtime.dispose()
      await storeRuntime.dispose()
    }
  })

  it.each(['directory', 'main'] as const)(
    'dispatches a directory checkout resolved as %s at the same path',
    async kind => {
      const submitted = Deferred.makeUnsafe<undefined>()
      const resolved: ResolvedCheckout =
        kind === 'main'
          ? resolvedCheckout
          : {
              ...resolvedCheckout,
              kind,
              repositoryIdentity: null,
              mainCheckoutPath: null,
              branch: null,
              headRevision: null,
            }
      const runtime = makeRuntime(
        () =>
          Effect.succeed(
            makeConnection(
              makeSession({
                events: () => Stream.succeed({ kind: 'turnCompleted', nativeTurnId: 'native-turn' }),
                submit: () =>
                  Deferred.succeed(submitted, undefined).pipe(
                    Effect.as({ nativeSessionId: 'native-session', nativeTurnId: 'native-turn', generation: 1 }),
                  ),
              }),
            ),
          ),
        {},
        undefined,
        [],
        fakeResolverLayer(),
        checkoutResolverLayer(() => Effect.succeed(resolved)),
      )
      try {
        const store = await runtime.runPromise(WorkspaceStore)
        await runtime.runPromise(
          store.registerProject({
            project: { ...project, repositoryIdentity: undefined },
            mainCheckout: { ...checkout, kind: 'directory' },
          }),
        )
        await runtime.runPromise(store.createTask({ task, conversation }))
        const service = await runtime.runPromise(ExecutionService)
        await runtime.runPromise(service.start(command))
        await runtime.runPromise(Deferred.await(submitted).pipe(Effect.timeout('2 seconds')))
        await expect
          .poll(async () => (await runtime.runPromise(store.readTaskSnapshot(task.id, 10))).runs[0]?.status)
          .toBe('completed')
      } finally {
        await runtime.dispose()
      }
    },
  )

  it.each([
    ['canonical path changed', Effect.succeed({ ...resolvedCheckout, canonicalPath: 'C:/different-checkout' })],
    ['repository identity changed', Effect.succeed({ ...resolvedCheckout, repositoryIdentity: 'repo:replacement' })],
    ['main checkout mapping changed', Effect.succeed({ ...resolvedCheckout, mainCheckoutPath: 'C:/other-main' })],
    ['checkout kind changed', Effect.succeed({ ...resolvedCheckout, kind: 'worktree' as const })],
    [
      'directory is not a repository',
      Effect.succeed({
        ...resolvedCheckout,
        kind: 'directory' as const,
        repositoryIdentity: null,
        mainCheckoutPath: null,
        branch: null,
        headRevision: null,
      }),
    ],
    [
      'path is missing',
      Effect.fail(new CheckoutResolverError({ code: 'path-missing', message: 'Sensitive filesystem path' })),
    ],
    [
      'path is not a directory',
      Effect.fail(new CheckoutResolverError({ code: 'not-a-directory', message: 'Sensitive filesystem path' })),
    ],
    ['resolver failed', Effect.fail(new CheckoutResolverError({ code: 'git-failed', message: 'Sensitive Git error' }))],
  ])('refuses a checkout when %s before native dispatch', async (_label, resolution) => {
    const nativeCalls: string[] = []
    const runtime = makeRuntime(
      () => {
        nativeCalls.push('connect')
        return Effect.succeed(makeConnection(makeSession()))
      },
      {},
      undefined,
      [],
      fakeResolverLayer(),
      checkoutResolverLayer(() => resolution),
    )
    try {
      const store = await runtime.runPromise(WorkspaceStore)
      const run: RunEffect = effect => runtime.runPromise(effect)
      await setup(store, run)
      const service = await runtime.runPromise(ExecutionService)
      await run(service.start(command))
      await expect.poll(async () => (await run(store.readTaskSnapshot(task.id, 10))).runs[0]?.status).toBe('failed')
      // The refusal settled the Run as a launch failure, so shutdown reports nothing for it.
      await expect(run(service.stopAll())).resolves.toBeUndefined()
      const snapshot = await run(store.readTaskSnapshot(task.id, 10))
      expect(JSON.stringify(snapshot)).not.toContain('Sensitive')
      expect(nativeCalls).toEqual([])
      expect(snapshot.runs).toEqual([
        expect.objectContaining({ id: command.runId, status: 'failed', failure: 'launch-failed' }),
      ])
      expect(await run(store.recoverWorker(7, '2026-10-29T10:00:02Z'))).toBe(0)
    } finally {
      await runtime.dispose()
    }
  })

  it('bounds shutdown while checkout revalidation is slow, without native dispatch', async () => {
    const resolverEntered = Deferred.makeUnsafe<undefined>()
    const nativeCalls: string[] = []
    const runtime = makeRuntime(
      () => {
        nativeCalls.push('connect')
        return Effect.succeed(makeConnection(makeSession()))
      },
      { closeDeadlineMs: 60 },
      undefined,
      [],
      fakeResolverLayer(),
      checkoutResolverLayer(() =>
        Effect.gen(function* () {
          yield* Deferred.succeed(resolverEntered, undefined)
          yield* Effect.sleep(500)
          return resolvedCheckout
        }),
      ),
    )
    try {
      const store = await runtime.runPromise(WorkspaceStore)
      const run: RunEffect = effect => runtime.runPromise(effect)
      await setup(store, run)
      const service = await runtime.runPromise(ExecutionService)
      const started = run(service.start(command))
      await run(Deferred.await(resolverEntered))
      const before = performance.now()
      const stopped = await run(Effect.exit(service.stopAll()))
      const elapsedMs = performance.now() - before
      await started
      const schedulingToleranceMs = 25
      expect(elapsedMs).toBeLessThan(60 + schedulingToleranceMs)
      expect(Exit.isFailure(stopped)).toBe(true)
      if (Exit.isFailure(stopped)) {
        expect(Cause.squash(stopped.cause)).toMatchObject({ _tag: 'ExecutionServiceError', nativeCleanup: 'confirmed' })
      }
      expect(nativeCalls).toEqual([])
      expect((await run(store.readTaskSnapshot(task.id, 10))).runs[0]).toMatchObject({
        status: 'uncertain',
        failure: 'shutdown',
      })
      expect(await run(store.recoverWorker(7, '2026-10-29T10:00:02Z'))).toBe(0)
    } finally {
      await runtime.dispose()
    }
  })

  it('admits concurrent starts without waiting for another checkout resolver', async () => {
    const slowResolutionEntered = Deferred.makeUnsafe<undefined>()
    const nativeCalls: string[] = []
    const otherProject = { ...project, id: 'project-fast' as never, repositoryIdentity: 'repo:fast' }
    const otherCheckout = { ...checkout, id: 'checkout-fast' as never, path: 'C:/fast-repo' }
    const otherTask = { ...task, id: 'task-fast' as never, projectId: otherProject.id }
    const otherConversation = { ...conversation, id: 'conversation-fast' as never }
    const fastCommand = {
      ...command,
      commandId: 'fast-command',
      runId: 'fast-run' as never,
      taskId: otherTask.id,
      conversationId: otherConversation.id,
      checkoutId: otherCheckout.id,
      provisionalAgentSessionId: 'fast-session',
    }
    const session = makeSession({
      events: () => Stream.succeed({ kind: 'turnCompleted', nativeTurnId: 'native-turn' }),
    })
    const runtime = makeRuntime(
      () =>
        Effect.succeed(
          makeConnection(session, {
            openSession: context => {
              nativeCalls.push(context.workspacePath)
              return Effect.succeed(session)
            },
          }),
        ),
      { closeDeadlineMs: 60 },
      undefined,
      [],
      fakeResolverLayer(),
      checkoutResolverLayer(path =>
        path === checkout.path
          ? Effect.gen(function* () {
              yield* Deferred.succeed(slowResolutionEntered, undefined)
              yield* Effect.sleep(500)
              return resolvedCheckout
            })
          : Effect.succeed({
              ...resolvedCheckout,
              canonicalPath: otherCheckout.path,
              mainCheckoutPath: otherCheckout.path,
              repositoryIdentity: otherProject.repositoryIdentity,
            }),
      ),
    )
    try {
      const store = await runtime.runPromise(WorkspaceStore)
      const run: RunEffect = effect => runtime.runPromise(effect)
      await setup(store, run)
      await run(store.registerProject({ project: otherProject, mainCheckout: otherCheckout }))
      await run(store.createTask({ task: otherTask, conversation: otherConversation }))
      const service = await runtime.runPromise(ExecutionService)
      const first = run(service.start(command))
      await run(Deferred.await(slowResolutionEntered))
      const before = performance.now()
      const second = await run(service.start(fastCommand))
      expect(performance.now() - before).toBeLessThan(150)
      expect(second.runId).toBe('fast-run')
      await expect
        .poll(async () => (await run(store.readTaskSnapshot(otherTask.id, 10))).runs[0]?.status)
        .toBe('completed')
      expect(nativeCalls).toEqual(['C:/fast-repo'])
      await first
      await run(Effect.exit(service.stopAll()))
    } finally {
      await runtime.dispose()
    }
  })

  it('launches every conversation and promotes an idle conversation while other Runs are active', async () => {
    const releaseFirst = Deferred.makeUnsafe<undefined>()
    const releaseOthers = Deferred.makeUnsafe<undefined>()
    const submitted: string[] = []
    const session = makeSession({
      events: () => Stream.empty,
    })
    const sessionFor = (context: AgentSessionContext, native = `native-${context.runId}`) =>
      Effect.succeed(
        makeSession({
          identity: { nativeSessionId: native, generation: context.generation },
          submit: input =>
            Effect.sync(() => {
              submitted.push(input.messages[0]!.content)
              return { nativeSessionId: native, nativeTurnId: 'native-turn', generation: context.generation }
            }),
          events: () =>
            Stream.fromEffect(Deferred.await(context.runId === command.runId ? releaseFirst : releaseOthers)).pipe(
              Stream.map(() => ({ kind: 'turnCompleted', nativeTurnId: 'native-turn' }) as const),
            ),
        }),
      )
    const runtime = makeRuntime(() =>
      Effect.succeed(
        makeConnection(session, {
          openSession: context => sessionFor(context),
          loadSession: (context, identity) => sessionFor(context, identity.nativeSessionId),
        }),
      ),
    )

    try {
      const store = await runtime.runPromise(WorkspaceStore)
      const run: RunEffect = effect => runtime.runPromise(effect)
      await setup(store, run)
      const service = await runtime.runPromise(ExecutionService)
      await run(service.start(command))
      const count = 24
      for (let index = 1; index < count; index++) {
        const nextTask = { ...task, id: `parallel-task-${index}` as typeof task.id }
        const nextConversation = { ...conversation, id: `parallel-conversation-${index}` as typeof conversation.id }
        await run(store.createTask({ task: nextTask, conversation: nextConversation }))
        await run(
          service.start({
            ...command,
            commandId: `parallel-command-${index}`,
            runId: `parallel-run-${index}` as typeof command.runId,
            taskId: nextTask.id,
            conversationId: nextConversation.id,
            provisionalAgentSessionId: `parallel-session-${index}`,
          }),
        )
      }
      await expect.poll(() => submitted.length).toBe(count)
      await run(
        service.enqueueFollowUp({
          commandId: 'parallel-follow-up',
          issuedAt: '2026-10-29T10:00:02Z',
          taskId: task.id,
          conversationId: conversation.id,
          prompt: 'Follow up in the first conversation',
        }),
      )
      expect(submitted).toHaveLength(count)
      await run(Deferred.succeed(releaseFirst, undefined))
      await expect.poll(() => submitted.at(-1)).toBe('Follow up in the first conversation')
      expect(submitted).toHaveLength(count + 1)
    } finally {
      await Effect.runPromise(Deferred.succeed(releaseFirst, undefined))
      await Effect.runPromise(Deferred.succeed(releaseOthers, undefined))
      await runtime.dispose()
    }
  })

  it('settles and reports a checkout that disappears after admission but before native dispatch', async () => {
    const allowResolution = Deferred.makeUnsafe<undefined>()
    const nativeCalls: string[] = []
    const runtime = makeRuntime(
      () => {
        nativeCalls.push('connect')
        return Effect.succeed(makeConnection(makeSession()))
      },
      {},
      undefined,
      [],
      fakeResolverLayer(),
      checkoutResolverLayer(() =>
        Deferred.await(allowResolution).pipe(
          Effect.andThen(
            Effect.fail(new CheckoutResolverError({ code: 'path-missing', message: 'Sensitive filesystem path' })),
          ),
        ),
      ),
    )
    try {
      const store = await runtime.runPromise(WorkspaceStore)
      const run: RunEffect = effect => runtime.runPromise(effect)
      await setup(store, run)
      const service = await runtime.runPromise(ExecutionService)
      await run(service.start(command))
      await run(Deferred.succeed(allowResolution, undefined))
      await expect.poll(async () => (await run(store.readTaskSnapshot(task.id, 10))).runs[0]?.status).toBe('failed')
      expect(nativeCalls).toEqual([])
      expect(await run(store.recoverWorker(7, '2026-10-29T10:00:02Z'))).toBe(0)
      // The Run already settled as a launch failure, so shutdown has no native cleanup to report.
      await expect(run(service.stopAll())).resolves.toBeUndefined()
      expect(JSON.stringify(await run(store.readTaskSnapshot(task.id, 10)))).not.toContain('Sensitive filesystem path')
    } finally {
      await runtime.dispose()
    }
  })

  it('dispatches a matching checkout even when its tracked, untracked, and ignored files are dirty', async () => {
    const nativeCalls: string[] = []
    const session = makeSession({
      events: () => Stream.succeed({ kind: 'turnCompleted', nativeTurnId: 'native-turn' }),
      submit: () =>
        Effect.sync(() => {
          nativeCalls.push('submit')
          return { nativeSessionId: 'native-session', nativeTurnId: 'native-turn', generation: 1 }
        }),
    })
    const runtime = makeRuntime(
      () => {
        nativeCalls.push('connect')
        return Effect.succeed(makeConnection(session))
      },
      {},
      undefined,
      [],
      fakeResolverLayer(),
      checkoutResolverLayer(() =>
        Effect.succeed({
          ...resolvedCheckout,
          dirty: { trackedChanges: 3, untrackedCount: 2, ignoredCount: 1 },
        }),
      ),
    )
    try {
      const store = await runtime.runPromise(WorkspaceStore)
      const run: RunEffect = effect => runtime.runPromise(effect)
      await setup(store, run)
      const service = await runtime.runPromise(ExecutionService)
      await run(service.start(command))
      await expect.poll(async () => (await run(store.readTaskSnapshot(task.id, 10))).runs[0]?.status).toBe('completed')
      expect(nativeCalls).toEqual(['connect', 'submit'])
    } finally {
      await runtime.dispose()
    }
  })

  it.each([true, false])(
    'validates a paginated worktree checkout against its main mapping (matches: %s)',
    async matches => {
      const storeRuntime = ManagedRuntime.make(WorkspaceStoreLive({ filename: ':memory:' }))
      const store = await storeRuntime.runPromise(WorkspaceStore)
      await setup(store, effect => storeRuntime.runPromise(effect))
      const nativeCalls: string[] = []
      const runtime = makeRuntime(
        () => {
          nativeCalls.push('connect')
          return Effect.succeed(
            makeConnection(
              makeSession({
                events: () => Stream.succeed({ kind: 'turnCompleted', nativeTurnId: 'native-turn' }),
              }),
            ),
          )
        },
        {},
        WorkspaceStore.of({
          ...store,
          getProject: (id, options) =>
            store.getProject(id).pipe(
              Effect.map(detail => ({
                ...detail,
                mainCheckout: { ...detail.mainCheckout, id: 'main-checkout' as never, path: 'C:/main' },
                // The target sits beyond the first page, so only the exact-id lookup returns it.
                otherCheckouts: options?.checkoutId ? [{ ...detail.mainCheckout, kind: 'worktree' as const }] : [],
                nextAfterCheckoutId: options?.checkoutId ? null : ('before-target' as never),
                totalOtherCheckouts: 1,
              })),
            ),
        }),
        [],
        fakeResolverLayer(),
        checkoutResolverLayer(() =>
          Effect.succeed({
            ...resolvedCheckout,
            kind: 'worktree',
            mainCheckoutPath: matches ? 'C:/main' : 'C:/replaced-main',
          }),
        ),
      )
      try {
        const service = await runtime.runPromise(ExecutionService)
        if (matches) {
          await runtime.runPromise(service.start(command))
          await expect
            .poll(async () => (await storeRuntime.runPromise(store.readTaskSnapshot(task.id, 10))).runs[0]?.status)
            .toBe('completed')
          expect(nativeCalls).toEqual(['connect'])
        } else {
          await runtime.runPromise(service.start(command))
          await expect
            .poll(async () => (await storeRuntime.runPromise(store.readTaskSnapshot(task.id, 10))).runs[0]?.status)
            .toBe('failed')
          await expect(runtime.runPromise(service.stopAll())).resolves.toBeUndefined()
          expect(nativeCalls).toEqual([])
          expect((await storeRuntime.runPromise(store.readTaskSnapshot(task.id, 10))).runs[0]).toMatchObject({
            status: 'failed',
            failure: 'launch-failed',
          })
        }
      } finally {
        await runtime.dispose()
        await storeRuntime.dispose()
      }
    },
  )

  it('coalesces adjacent text and flushes it on the age deadline before a request event', async () => {
    const textCommitted = await Effect.runPromise(Deferred.make<undefined>())
    const allowRequest = await Effect.runPromise(Deferred.make<undefined>())
    const requestCommitted = await Effect.runPromise(Deferred.make<undefined>())
    const responseDelivered = await Effect.runPromise(Deferred.make<undefined>())
    const request = {
      requestId: 'request-after-text',
      runId: command.runId,
      sessionId: 'session-1' as AgentSessionId,
      generation: 1,
      kind: 'approval' as const,
      prompt: 'Allow this action?',
      questions: [],
    }
    const committed: Array<{ kind: string; text?: string }> = []
    const session = makeSession({
      submit: () =>
        Effect.gen(function* () {
          yield* Deferred.await(responseDelivered)
          return { nativeSessionId: 'native-session', nativeTurnId: 'native-turn', generation: 1 }
        }),
      respond: () => Effect.as(Deferred.succeed(responseDelivered, undefined), { outcome: 'accepted' as const }),
      events: () =>
        Stream.concat(
          Stream.make(
            { kind: 'textDelta', text: 'hello ', itemId: 'item-1' } as const,
            { kind: 'textDelta', text: 'world', itemId: 'item-1' } as const,
          ),
          Stream.fromEffect(Deferred.await(allowRequest)).pipe(
            Stream.as({ kind: 'requestPending', request } as const),
            Stream.concat(
              Stream.fromEffect(Deferred.await(responseDelivered)).pipe(
                Stream.map(
                  () =>
                    ({ kind: 'requestResolved', requestId: request.requestId, decision: { kind: 'approve' } }) as const,
                ),
                Stream.concat(Stream.succeed({ kind: 'turnCompleted', nativeTurnId: 'native-turn' } as const)),
              ),
            ),
          ),
        ),
    })
    const runtime = makeRuntime(() => Effect.succeed(makeConnection(session)), {
      publishCommittedEvent: event =>
        Effect.gen(function* () {
          if (event.kind !== 'driverEvent') return
          const driverEvent = (event.data as { event: AgentDriverEvent }).event
          committed.push({
            kind: driverEvent.kind,
            ...(driverEvent.kind === 'textDelta' ? { text: driverEvent.text } : {}),
          })
          if (driverEvent.kind === 'textDelta') yield* Deferred.succeed(textCommitted, undefined)
          if (driverEvent.kind === 'requestPending') yield* Deferred.succeed(requestCommitted, undefined)
        }),
    })

    try {
      const store = await runtime.runPromise(WorkspaceStore)
      const run: RunEffect = effect => runtime.runPromise(effect)
      await setup(store, run)
      const service = await runtime.runPromise(ExecutionService)
      await run(service.start({ ...command, commandId: 'coalesce-before-request' }))
      await run(Deferred.await(textCommitted))
      expect(committed).toEqual([{ kind: 'textDelta', text: 'hello world' }])
      await run(Deferred.succeed(allowRequest, undefined))
      await run(Deferred.await(requestCommitted))
      expect(committed.map(item => item.kind)).toEqual(['textDelta', 'requestPending'])
      await run(
        service.respond({
          commandId: 'answer-after-text',
          issuedAt: '2026-10-29T10:00:02Z',
          runId: command.runId,
          ownerEpoch: 7,
          generation: 1,
          requestId: request.requestId,
          decision: { kind: 'approve' },
        }),
      )
      await run(service.stopAll())
    } finally {
      await Effect.runPromise(Deferred.succeed(allowRequest, undefined))
      await Effect.runPromise(Deferred.succeed(responseDelivered, undefined))
      await runtime.dispose()
    }
  })

  it('closes a Run when durable event ingestion fails while submit is still pending', async () => {
    const storeRuntime = ManagedRuntime.make(WorkspaceStoreLive({ filename: ':memory:' }))
    const baseStore = await storeRuntime.runPromise(WorkspaceStore)
    const closeObserved = await Effect.runPromise(Deferred.make<undefined>())
    const writeError = new WorkspaceStoreError({ code: 'database-unavailable', message: 'event write failed' })
    const failingStore = WorkspaceStore.of({
      ...baseStore,
      recordDriverEvent: () => Effect.fail(writeError),
    })
    const request = {
      requestId: 'request-write-failure',
      runId: command.runId,
      sessionId: 'session-1' as AgentSessionId,
      generation: 1,
      kind: 'approval' as const,
      prompt: 'Allow this action?',
      questions: [],
    }
    const session = makeSession({
      submit: () => Effect.never,
      events: () => Stream.succeed({ kind: 'requestPending', request } as const),
    })
    const connection = makeConnection(session, {
      close: () => Deferred.succeed(closeObserved, undefined),
    })
    const runtime = makeRuntime(() => Effect.succeed(connection), {}, failingStore)

    try {
      const store = await runtime.runPromise(WorkspaceStore)
      const run: RunEffect = effect => runtime.runPromise(effect)
      await setup(store, run)
      const service = await runtime.runPromise(ExecutionService)
      await run(service.start({ ...command, commandId: 'ingestion-failure-pending-submit' }))
      await run(Deferred.await(closeObserved))
      await expect.poll(async () => (await run(store.readTaskSnapshot(task.id, 10))).runs[0]?.status).toBe('uncertain')
      expect((await run(store.readTaskSnapshot(task.id, 10))).runs[0]?.failure).toBe('dispatch-uncertain')
    } finally {
      await runtime.dispose()
      await storeRuntime.dispose()
    }
  })

  it('settles an event stream that reaches EOF before submit acceptance as uncertain', async () => {
    const closeObserved = await Effect.runPromise(Deferred.make<undefined>())
    const connection = makeConnection(makeSession({ submit: () => Effect.never, events: () => Stream.empty }), {
      close: () => Deferred.succeed(closeObserved, undefined),
    })
    const runtime = makeRuntime(() => Effect.succeed(connection))

    try {
      const store = await runtime.runPromise(WorkspaceStore)
      const run: RunEffect = effect => runtime.runPromise(effect)
      await setup(store, run)
      const service = await runtime.runPromise(ExecutionService)
      await run(service.start({ ...command, commandId: 'event-eof-pending-submit' }))
      await run(Deferred.await(closeObserved))
      await expect.poll(async () => (await run(store.readTaskSnapshot(task.id, 10))).runs[0]?.status).toBe('uncertain')
      expect((await run(store.readTaskSnapshot(task.id, 10))).runs[0]?.failure).toBe('dispatch-uncertain')
    } finally {
      await runtime.dispose()
    }
  })

  it('keeps a persisted native interrupt alive after the caller fiber is interrupted', async () => {
    const interruptStarted = await Effect.runPromise(Deferred.make<undefined>())
    const releaseInterrupt = await Effect.runPromise(Deferred.make<undefined>())
    const interruptFinished = await Effect.runPromise(Deferred.make<undefined>())
    let interruptCalls = 0
    const session = makeSession({
      interrupt: () =>
        Effect.gen(function* () {
          interruptCalls += 1
          yield* Deferred.succeed(interruptStarted, undefined)
          yield* Deferred.await(releaseInterrupt)
          yield* Deferred.succeed(interruptFinished, undefined)
          return { acknowledged: true, termination: 'stillRunning' as const }
        }),
      events: () =>
        Stream.fromEffect(Deferred.await(interruptFinished)).pipe(
          Stream.map(() => ({ kind: 'turnInterrupted', nativeTurnId: 'native-turn' }) as const),
        ),
    })
    const runtime = makeRuntime(() => Effect.succeed(makeConnection(session)))

    try {
      const store = await runtime.runPromise(WorkspaceStore)
      const run: RunEffect = effect => runtime.runPromise(effect)
      await setup(store, run)
      const service = await runtime.runPromise(ExecutionService)
      await run(service.start({ ...command, commandId: 'owned-interrupt-control' }))
      const caller = Effect.runFork(service.interrupt(command.runId))
      await run(Deferred.await(interruptStarted))
      await Effect.runPromise(Fiber.interrupt(caller))
      await Effect.runPromise(Deferred.succeed(releaseInterrupt, undefined))
      await run(Deferred.await(interruptFinished))
      await expect
        .poll(async () => (await run(store.readTaskSnapshot(task.id, 10))).runs[0]?.status)
        .toBe('interrupted')
      expect(interruptCalls).toBe(1)
      await run(service.stopAll())
    } finally {
      await Effect.runPromise(Deferred.succeed(releaseInterrupt, undefined))
      await runtime.dispose()
    }
  })

  it('interrupts an observed turn while native submit is still waiting for completion', async () => {
    const submitted = Effect.runSync(Deferred.make<undefined>())
    const interrupted = Effect.runSync(Deferred.make<undefined>())
    let interruptCalls = 0
    const session = makeSession({
      submit: () =>
        Effect.gen(function* () {
          yield* Deferred.succeed(submitted, undefined)
          yield* Deferred.await(interrupted)
          return { nativeSessionId: 'native-session', generation: 1 }
        }),
      interrupt: () =>
        Effect.gen(function* () {
          interruptCalls++
          yield* Deferred.succeed(interrupted, undefined)
          return { acknowledged: true, termination: 'unknown' as const }
        }),
      events: () =>
        Stream.concat(
          Stream.fromEffect(Deferred.await(submitted)).pipe(Stream.as({ kind: 'turnStarted' } as const)),
          Stream.fromEffect(Deferred.await(interrupted)).pipe(Stream.as({ kind: 'turnInterrupted' } as const)),
        ),
    })
    const runtime = makeRuntime(() => Effect.succeed(makeConnection(session)))
    try {
      const store = await runtime.runPromise(WorkspaceStore)
      const run: RunEffect = effect => runtime.runPromise(effect)
      await setup(store, run)
      const service = await runtime.runPromise(ExecutionService)
      await run(service.start(command))
      await run(Deferred.await(submitted))
      await run(service.interrupt(command.runId))
      await expect
        .poll(async () => (await run(store.readTaskSnapshot(task.id, 10))).runs[0]?.status)
        .toBe('interrupted')
      expect(interruptCalls).toBe(1)
      await run(service.stopAll())
    } finally {
      await Effect.runPromise(Deferred.succeed(interrupted, undefined))
      await runtime.dispose()
    }
  })

  it('stops without a failure when the stop lands after a Run completed and before its worker finishes settling', async () => {
    const storeRuntime = ManagedRuntime.make(WorkspaceStoreLive({ filename: ':memory:' }))
    const store = await storeRuntime.runPromise(WorkspaceStore)
    const runStore: RunEffect = effect => storeRuntime.runPromise(effect)
    await setup(store, runStore)
    const runtime = makeRuntime(
      () =>
        Effect.succeed(
          makeConnection(
            makeSession({
              events: () =>
                Stream.fromIterable([
                  { kind: 'turnStarted' as const, nativeTurnId: 'native-turn' },
                  { kind: 'turnCompleted' as const, nativeTurnId: 'native-turn' },
                ]),
            }),
          ),
        ),
      { onRunFinished: () => Effect.sleep('300 millis') },
      store,
    )
    try {
      const run: RunEffect = effect => runtime.runPromise(effect)
      const service = await runtime.runPromise(ExecutionService)
      await run(service.start({ ...command, prompt: 'Finish quickly' }))
      await expect
        .poll(async () => (await run(store.readTaskSnapshot(task.id, 10))).runs.find(item => item.id === command.runId))
        .toMatchObject({ status: 'completed' })
      await expect(run(service.stopAll())).resolves.toBeUndefined()
    } finally {
      await runtime.dispose()
      await storeRuntime.dispose()
    }
  })

  it('bounds stopAll when a native interrupt ignores cancellation', async () => {
    const submitFinished = await Effect.runPromise(Deferred.make<undefined>())
    const requestCommitted = await Effect.runPromise(Deferred.make<undefined>())
    const nativeResponseStarted = await Effect.runPromise(Deferred.make<undefined>())
    const request = {
      requestId: 'request-stopall-response',
      runId: command.runId,
      sessionId: 'session-1' as AgentSessionId,
      generation: 1,
      kind: 'approval' as const,
      prompt: 'Allow this action?',
      questions: [],
    }
    const session = makeSession({
      submit: () =>
        Effect.as(Deferred.succeed(submitFinished, undefined), {
          nativeSessionId: 'native-session',
          nativeTurnId: 'native-turn',
          generation: 1,
        }),
      interrupt: () => Effect.never,
      respond: () => Effect.andThen(Deferred.succeed(nativeResponseStarted, undefined), Effect.never),
      events: () => Stream.concat(Stream.succeed({ kind: 'requestPending', request } as const), Stream.never),
    })
    const runtime = makeRuntime(() => Effect.succeed(makeConnection(session)), {
      closeDeadlineMs: 90,
      publishCommittedEvent: event =>
        event.kind === 'driverEvent' && (event.data as { event?: { kind?: string } }).event?.kind === 'requestPending'
          ? Effect.as(Deferred.succeed(requestCommitted, undefined), undefined)
          : Effect.void,
    })

    try {
      const store = await runtime.runPromise(WorkspaceStore)
      const run: RunEffect = effect => runtime.runPromise(effect)
      await setup(store, run)
      const service = await runtime.runPromise(ExecutionService)
      await run(service.start({ ...command, commandId: 'stopall-bounded-interrupt' }))
      await run(Deferred.await(submitFinished))
      await run(Deferred.await(requestCommitted))
      const responseCaller = Effect.runFork(
        service.respond({
          commandId: 'response-stopall-bounded',
          issuedAt: '2026-10-29T10:00:02Z',
          runId: command.runId,
          ownerEpoch: 7,
          generation: 1,
          requestId: request.requestId,
          decision: { kind: 'approve' },
        }),
      )
      await run(Deferred.await(nativeResponseStarted))
      const startedAt = Date.now()
      await expect(run(service.stopAll())).rejects.toMatchObject({
        _tag: 'ExecutionServiceError',
        reason: 'background-failure',
        message: expect.stringContaining('Shutdown deadline expired'),
        nativeCleanup: 'confirmed',
      })
      expect(Date.now() - startedAt).toBeLessThan(250)
      expect((await run(store.readTaskSnapshot(task.id, 10))).runs[0]).toMatchObject({
        status: 'uncertain',
        failure: 'shutdown',
      })
      expect((await run(store.listRequestResponses(task.id))).items[0]).toMatchObject({
        state: 'uncertain',
        delivery: { outcome: 'uncertain' },
      })
      await Effect.runPromise(Fiber.await(responseCaller))
    } finally {
      await runtime.dispose()
    }
  })

  it.each(['interrupt', 'stopAll'] as const)(
    'still sends the native interrupt when persisting %s fails',
    async operation => {
      const interrupted = await Effect.runPromise(Deferred.make<undefined>())
      const persistenceFailure = new WorkspaceStoreError({
        code: 'database-unavailable',
        message: 'interrupt persistence failed',
      })
      const storeRuntime = ManagedRuntime.make(WorkspaceStoreLive({ filename: ':memory:' }))
      const store = await storeRuntime.runPromise(WorkspaceStore)
      let nativeInterrupts = 0
      const session = makeSession({
        interrupt: () =>
          Effect.gen(function* () {
            nativeInterrupts += 1
            yield* Deferred.succeed(interrupted, undefined)
            return { acknowledged: true, termination: 'stillRunning' as const }
          }),
        events: () =>
          Stream.fromEffect(Deferred.await(interrupted)).pipe(
            Stream.as({ kind: 'turnInterrupted', nativeTurnId: 'native-turn' } as const),
          ),
      })
      const runtime = makeRuntime(
        () => Effect.succeed(makeConnection(session)),
        { closeDeadlineMs: 180 },
        WorkspaceStore.of({
          ...store,
          requestInterrupt: () => Effect.fail(persistenceFailure),
        }),
      )
      try {
        const run: RunEffect = effect => runtime.runPromise(effect)
        await setup(store, run)
        const service = await runtime.runPromise(ExecutionService)
        await run(service.start(command))
        await expect.poll(async () => (await run(store.readTaskSnapshot(task.id, 10))).runs[0]?.status).toBe('running')
        if (operation === 'interrupt') {
          await expect(run(service.interrupt(command.runId))).rejects.toMatchObject(persistenceFailure)
        } else {
          await expect(run(service.stopAll())).rejects.toMatchObject({
            _tag: 'ExecutionServiceError',
            nativeCleanup: 'confirmed',
          })
        }
        expect(nativeInterrupts).toBe(1)
        await expect
          .poll(async () => (await run(store.readTaskSnapshot(task.id, 10))).runs[0]?.status)
          .toBe('interrupted')
      } finally {
        await runtime.dispose()
        await storeRuntime.dispose()
      }
    },
  )

  it('confirms native cleanup even when forced shutdown cannot persist its uncertain fence', async () => {
    const storeRuntime = ManagedRuntime.make(WorkspaceStoreLive({ filename: ':memory:' }))
    const store = await storeRuntime.runPromise(WorkspaceStore)
    const runtime = makeRuntime(
      () => Effect.succeed(makeConnection(makeSession({ events: () => Stream.never }))),
      { closeDeadlineMs: 180 },
      WorkspaceStore.of({
        ...store,
        failDispatch: () =>
          Effect.fail(new WorkspaceStoreError({ code: 'database-unavailable', message: 'shutdown settlement failed' })),
      }),
    )
    try {
      const run: RunEffect = effect => runtime.runPromise(effect)
      await setup(store, run)
      const service = await runtime.runPromise(ExecutionService)
      await run(service.start(command))
      await expect.poll(async () => (await run(store.readTaskSnapshot(task.id, 10))).runs[0]?.status).toBe('running')
      const shutdown = await run(Effect.exit(service.stopAll()))
      expect(shutdown).toMatchObject({ _tag: 'Failure' })
      if (Exit.isFailure(shutdown)) {
        expect(shutdown.cause.reasons.filter(Cause.isFailReason).map(reason => reason.error)).toMatchObject([
          {
            _tag: 'ExecutionServiceError',
            nativeCleanup: 'confirmed',
            message: 'Shutdown cleanup could not persist the uncertain execution fence',
          },
        ])
      }
      await expect(run(service.stopAll())).rejects.toMatchObject({
        _tag: 'ExecutionServiceError',
        nativeCleanup: 'confirmed',
      })
    } finally {
      await runtime.dispose()
      await storeRuntime.dispose()
    }
  })

  it.each(['connection-close', 'driver-finalizer'] as const)(
    'does not confirm native cleanup when %s fails',
    async failure => {
      const closeAttempted = await Effect.runPromise(Deferred.make<undefined>())
      const connection = makeConnection(makeSession(), {
        close: () =>
          Effect.andThen(
            Deferred.succeed(closeAttempted, undefined),
            failure === 'connection-close'
              ? Effect.fail(new AgentDriverError({ code: 'disconnected', message: 'native close failed' }))
              : Effect.void,
          ),
      })
      const runtime = makeRuntime(
        () =>
          failure === 'driver-finalizer'
            ? Effect.acquireRelease(Effect.succeed(connection), () =>
                Effect.die(new Error('driver scope cleanup failed')),
              )
            : Effect.succeed(connection),
        { closeDeadlineMs: 180 },
      )
      try {
        const store = await runtime.runPromise(WorkspaceStore)
        const run: RunEffect = effect => runtime.runPromise(effect)
        await setup(store, run)
        const service = await runtime.runPromise(ExecutionService)
        await run(service.start(command))
        await run(Deferred.await(closeAttempted))
        await expect(run(service.stopAll())).rejects.toMatchObject({
          _tag: 'ExecutionServiceError',
          nativeCleanup: 'unconfirmed',
        })
      } finally {
        await runtime.dispose()
      }
    },
  )

  it('ingests and answers a native request while submit is waiting for that answer', async () => {
    const requestCommitted = await Effect.runPromise(Deferred.make<undefined>())
    const responseDelivered = await Effect.runPromise(Deferred.make<undefined>())
    const nativeRequest = {
      requestId: 'request-early',
      runId: command.runId,
      sessionId: 'session-1' as AgentSessionId,
      generation: 1,
      kind: 'approval' as const,
      prompt: 'Allow this action?',
      questions: [],
    }
    let submitCalls = 0
    let responseCalls = 0
    const session = makeSession({
      submit: () =>
        Effect.gen(function* () {
          submitCalls += 1
          yield* Deferred.await(responseDelivered)
          return { nativeSessionId: 'native-session', nativeTurnId: 'native-turn', generation: 1 }
        }),
      respond: () =>
        Effect.gen(function* () {
          responseCalls += 1
          yield* Deferred.succeed(responseDelivered, undefined)
          return {
            outcome: 'accepted' as const,
            nativeConfirmation: 'unconfirmed' as const,
            nativeRequestId: 'native-request-early',
          }
        }),
      events: () =>
        Stream.concat(
          Stream.succeed({ kind: 'requestPending', request: nativeRequest } as const),
          Stream.fromEffect(Deferred.await(responseDelivered)).pipe(
            Stream.map(
              () => ({ kind: 'requestResolved', requestId: 'request-early', decision: { kind: 'approve' } }) as const,
            ),
            Stream.concat(Stream.succeed({ kind: 'turnCompleted', nativeTurnId: 'native-turn' } as const)),
          ),
        ),
    })
    const runtime = makeRuntime(() => Effect.succeed(makeConnection(session)), {
      publishCommittedEvent: event =>
        event.kind === 'driverEvent' && (event.data as { event?: { kind?: string } }).event?.kind === 'requestPending'
          ? Effect.as(Deferred.succeed(requestCommitted, undefined), undefined)
          : Effect.void,
    })

    try {
      const store = await runtime.runPromise(WorkspaceStore)
      const run: RunEffect = effect => runtime.runPromise(effect)
      await setup(store, run)
      const service = await runtime.runPromise(ExecutionService)
      await run(service.start({ ...command, commandId: 'request-before-submit-ack' }))
      await run(Deferred.await(requestCommitted))
      expect(submitCalls).toBe(1)
      expect((await run(store.pageEvents(0, 30))).events.some(event => event.kind === 'runStarted')).toBe(false)
      const answer = {
        commandId: 'answer-early-request',
        issuedAt: '2026-10-29T10:00:02Z',
        runId: command.runId,
        ownerEpoch: 7,
        generation: 1,
        requestId: 'request-early',
        decision: { kind: 'approve' },
      } as const
      const receipts = await Promise.all([run(service.respond(answer)), run(service.respond(answer))])
      expect(receipts.map(receipt => receipt.replayed).sort()).toEqual([false, true])
      expect(responseCalls).toBe(1)
      await run(service.stopAll())
      expect((await run(store.pageEvents(0, 30))).events.some(event => event.kind === 'runStarted')).toBe(true)
      expect((await run(store.readTaskSnapshot(task.id, 10))).runs[0]).toMatchObject({ status: 'completed' })
      expect((await run(store.listRequestResponses(task.id))).items[0]).toMatchObject({
        state: 'resolved',
        delivery: {
          outcome: 'accepted',
          nativeConfirmation: 'unconfirmed',
          nativeRequestId: 'native-request-early',
        },
      })
    } finally {
      await runtime.dispose()
    }
  })

  it('keeps a durable response delivery alive after its caller fiber is interrupted', async () => {
    const requestCommitted = await Effect.runPromise(Deferred.make<undefined>())
    const nativeResponseStarted = await Effect.runPromise(Deferred.make<undefined>())
    const releaseNativeResponse = await Effect.runPromise(Deferred.make<undefined>())
    const responseDelivered = await Effect.runPromise(Deferred.make<undefined>())
    const nativeRequest = {
      requestId: 'request-detached-response',
      runId: command.runId,
      sessionId: 'session-1' as AgentSessionId,
      generation: 1,
      kind: 'approval' as const,
      prompt: 'Allow this action?',
      questions: [],
    }
    const session = makeSession({
      submit: () =>
        Effect.gen(function* () {
          yield* Deferred.await(responseDelivered)
          return { nativeSessionId: 'native-session', nativeTurnId: 'native-turn', generation: 1 }
        }),
      respond: () =>
        Effect.gen(function* () {
          yield* Deferred.succeed(nativeResponseStarted, undefined)
          yield* Deferred.await(releaseNativeResponse)
          yield* Deferred.succeed(responseDelivered, undefined)
          return { outcome: 'accepted' as const }
        }),
      events: () =>
        Stream.concat(
          Stream.succeed({ kind: 'requestPending', request: nativeRequest } as const),
          Stream.fromEffect(Deferred.await(responseDelivered)).pipe(
            Stream.map(
              () =>
                ({
                  kind: 'requestResolved',
                  requestId: nativeRequest.requestId,
                  decision: { kind: 'approve' },
                }) as const,
            ),
            Stream.concat(Stream.succeed({ kind: 'turnCompleted', nativeTurnId: 'native-turn' } as const)),
          ),
        ),
    })
    const runtime = makeRuntime(() => Effect.succeed(makeConnection(session)), {
      publishCommittedEvent: event =>
        event.kind === 'driverEvent' && (event.data as { event?: { kind?: string } }).event?.kind === 'requestPending'
          ? Effect.as(Deferred.succeed(requestCommitted, undefined), undefined)
          : Effect.void,
    })

    try {
      const store = await runtime.runPromise(WorkspaceStore)
      const run: RunEffect = effect => runtime.runPromise(effect)
      await setup(store, run)
      const service = await runtime.runPromise(ExecutionService)
      await run(service.start({ ...command, commandId: 'response-caller-cancelled' }))
      await run(Deferred.await(requestCommitted))
      const caller = Effect.runFork(
        service.respond({
          commandId: 'response-survives-caller',
          issuedAt: '2026-10-29T10:00:02Z',
          runId: command.runId,
          ownerEpoch: 7,
          generation: 1,
          requestId: nativeRequest.requestId,
          decision: { kind: 'approve' },
        }),
      )
      await run(Deferred.await(nativeResponseStarted))
      await Effect.runPromise(Fiber.interrupt(caller))
      await Effect.runPromise(Deferred.succeed(releaseNativeResponse, undefined))
      await run(Deferred.await(responseDelivered))
      await expect.poll(async () => (await run(store.readTaskSnapshot(task.id, 10))).runs[0]?.status).toBe('completed')
      expect((await run(store.listRequestResponses(task.id))).items[0]).toMatchObject({
        state: 'resolved',
        delivery: { outcome: 'accepted' },
      })
      await run(service.stopAll())
    } finally {
      await Effect.runPromise(Deferred.succeed(releaseNativeResponse, undefined))
      await Effect.runPromise(Deferred.succeed(responseDelivered, undefined))
      await runtime.dispose()
    }
  })

  it('does not acknowledge a bound session when submit acceptance contradicts its native identity', async () => {
    const session = makeSession({
      submit: () =>
        Effect.succeed({ nativeSessionId: 'different-native-session', nativeTurnId: 'bad-turn', generation: 1 }),
    })
    const runtime = makeRuntime(() => Effect.succeed(makeConnection(session)))

    try {
      const store = await runtime.runPromise(WorkspaceStore)
      const run: RunEffect = effect => runtime.runPromise(effect)
      await setup(store, run)
      const service = await runtime.runPromise(ExecutionService)
      await run(service.start({ ...command, commandId: 'contradictory-native-acceptance' }))
      await run(service.stopAll())

      expect((await run(store.readTaskSnapshot(task.id, 10))).runs[0]).toMatchObject({
        status: 'uncertain',
        failure: 'dispatch-uncertain',
      })
      expect((await run(store.pageEvents(0, 30))).events.some(event => event.kind === 'runStarted')).toBe(false)
    } finally {
      await runtime.dispose()
    }
  })

  it('forwards the resolved ACP command and serialized arguments to the driver', async () => {
    let receivedOptions: Parameters<DriverConnect>[0] | undefined
    const connectionOptions = {
      connectionId: 'acp-connection',
      configuration: { command: 'acp-agent', argsJson: '["--mode","safe"]' },
    }
    const resolver = HarnessConnectionResolver.of({
      resolve: () => Effect.succeed(connectionOptions),
    })
    const connection = makeConnection(makeSession())
    const connect: DriverConnect = options =>
      Effect.sync(() => {
        receivedOptions = options
        return connection
      })
    const runtime = makeRuntime(
      () => Effect.die(new Error('The test-driver connection must not be used')),
      {},
      undefined,
      [AgentDriver.of({ driverId: 'acp', connect })],
      fakeResolverLayer(resolver),
    )

    try {
      const store = await runtime.runPromise(WorkspaceStore)
      const run: RunEffect = effect => runtime.runPromise(effect)
      await setup(store, run)
      const service = await runtime.runPromise(ExecutionService)
      await run(
        service.start({
          ...command,
          commandId: 'acp-config-forwarding',
          driverId: 'acp',
          connectionId: 'acp-connection',
        }),
      )
      await run(service.stopAll())
      expect(receivedOptions).toEqual(connectionOptions)
    } finally {
      await runtime.dispose()
    }
  })

  it('settles a missing harness connection before calling the driver', async () => {
    let connectCalls = 0
    const resolver = HarnessConnectionResolver.of({
      resolve: () =>
        Effect.fail(new HarnessConnectionResolutionError({ code: 'not-found', message: 'connection is missing' })),
    })
    const runtime = makeRuntime(
      () =>
        Effect.sync(() => {
          connectCalls += 1
          return makeConnection(makeSession())
        }),
      {},
      undefined,
      [],
      fakeResolverLayer(resolver),
    )

    try {
      const store = await runtime.runPromise(WorkspaceStore)
      const run: RunEffect = effect => runtime.runPromise(effect)
      await setup(store, run)
      const service = await runtime.runPromise(ExecutionService)
      await run(service.start({ ...command, commandId: 'missing-harness-connection' }))
      await run(service.stopAll())
      expect(connectCalls).toBe(0)
      expect((await run(store.readTaskSnapshot(task.id, 10))).runs[0]).toMatchObject({
        status: 'failed',
        failure: 'launch-failed',
      })
    } finally {
      await runtime.dispose()
    }
  })

  it('persists steering before delivery and uses the expected native turn on receipt replay', async () => {
    const turnStarted = await Effect.runPromise(Deferred.make<undefined>())
    const finishTurn = await Effect.runPromise(Deferred.make<undefined>())
    const expectedTurns: Array<string | undefined> = []
    let steerCalls = 0
    const session = makeSession({
      events: () =>
        Stream.concat(
          Stream.succeed({ kind: 'turnStarted', nativeTurnId: 'native-turn' } as const),
          Stream.fromEffect(Deferred.await(finishTurn)).pipe(
            Stream.map(() => ({ kind: 'turnCompleted', nativeTurnId: 'native-turn' }) as const),
          ),
        ),
      steer: (_runId, expectedNativeTurnId) =>
        Effect.sync(() => {
          steerCalls += 1
          expectedTurns.push(expectedNativeTurnId)
          return { outcome: 'accepted' as const }
        }),
    })
    const runtime = makeRuntime(() => Effect.succeed(makeConnection(session)), {
      publishCommittedEvent: event =>
        event.kind === 'driverEvent' && (event.data as { event?: { kind?: string } }).event?.kind === 'turnStarted'
          ? Effect.as(Deferred.succeed(turnStarted, undefined), undefined)
          : Effect.void,
    })

    try {
      const store = await runtime.runPromise(WorkspaceStore)
      const run: RunEffect = effect => runtime.runPromise(effect)
      await setup(store, run)
      const service = await runtime.runPromise(ExecutionService)
      await run(service.start({ ...command, commandId: 'steer-run' }))
      await run(Deferred.await(turnStarted))
      const steering = {
        commandId: 'steer-once',
        issuedAt: '2026-10-29T10:00:02Z',
        runId: command.runId,
        ownerEpoch: 7,
        generation: 1,
        expectedNativeTurnId: 'native-turn',
        message: 'Use the smaller function',
      } as const
      const receipts = await Promise.all([run(service.steer(steering)), run(service.steer(steering))])
      expect(receipts.map(receipt => receipt.replayed).sort()).toEqual([false, true])
      expect(steerCalls).toBe(1)
      expect(expectedTurns).toEqual(['native-turn'])
      await run(Deferred.succeed(finishTurn, undefined))
      await run(service.stopAll())
    } finally {
      await Effect.runPromise(Deferred.succeed(finishTurn, undefined))
      await runtime.dispose()
    }
  })

  it('returns a replayed promotion without claiming or calling a native driver', async () => {
    const storeRuntime = ManagedRuntime.make(WorkspaceStoreLive({ filename: ':memory:' }))
    const store = await storeRuntime.runPromise(WorkspaceStore)
    const runStore: RunEffect = effect => storeRuntime.runPromise(effect)
    await setup(store, runStore)
    await runStore(
      store.enqueueFollowUp({
        commandId: 'queue-replayed',
        issuedAt: '2026-10-29T10:00:02Z',
        taskId: task.id,
        conversationId: conversation.id,
        prompt: 'Original queued prompt',
      }),
    )
    const original = await runStore(store.promoteNextFollowUp(conversation.id, command))
    if (!original) throw new Error('Expected the original promotion')
    const replay = { ...original, receipt: { ...original.receipt, replayed: true } }
    let claims = 0
    let connections = 0
    let submissions = 0
    const session = makeSession({
      submit: () =>
        Effect.sync(() => {
          submissions += 1
          return { nativeSessionId: 'native-session', nativeTurnId: 'native-turn', generation: 1 }
        }),
    })
    const runtime = makeRuntime(
      () =>
        Effect.sync(() => {
          connections += 1
          return makeConnection(session)
        }),
      {},
      WorkspaceStore.of({
        ...store,
        promoteNextFollowUp: () => Effect.succeed(replay),
        claimDispatch: (...args) =>
          Effect.andThen(
            Effect.sync(() => {
              claims += 1
            }),
            store.claimDispatch(...args),
          ),
      }),
    )
    try {
      const service = await runtime.runPromise(ExecutionService)
      expect(await runtime.runPromise(service.promoteQueuedFollowUp(conversation.id, command))).toEqual(replay)
      expect({ claims, connections, submissions }).toEqual({ claims: 0, connections: 0, submissions: 0 })
    } finally {
      await runtime.dispose()
      await storeRuntime.dispose()
    }
  })

  it('promotes a queued follow-up into one dispatch claim', async () => {
    let submittedPrompt: string | undefined
    let submitCalls = 0
    const finishTurn = await Effect.runPromise(Deferred.make<undefined>())
    const session = makeSession({
      submit: input =>
        Effect.sync(() => {
          submitCalls += 1
          submittedPrompt = input.messages[0]?.content
          return { nativeSessionId: 'native-session', nativeTurnId: 'queued-turn', generation: 1 }
        }),
      events: () =>
        Stream.fromEffect(Deferred.await(finishTurn)).pipe(
          Stream.map(() => ({ kind: 'turnCompleted', nativeTurnId: 'queued-turn' }) as const),
        ),
    })
    const runtime = makeRuntime(() => Effect.succeed(makeConnection(session)))

    try {
      const store = await runtime.runPromise(WorkspaceStore)
      const run: RunEffect = effect => runtime.runPromise(effect)
      await setup(store, run)
      const service = await runtime.runPromise(ExecutionService)
      await run(
        service.enqueueFollowUp({
          commandId: 'queue-1',
          issuedAt: '2026-10-29T10:00:02Z',
          taskId: task.id,
          conversationId: conversation.id,
          prompt: 'Follow up from the queue',
        }),
      )
      const promotion = {
        ...command,
        commandId: 'promote-queue-1',
        runId: 'queued-run-1' as never,
        provisionalAgentSessionId: 'queued-session-1',
      }
      const promoted = await run(service.promoteQueuedFollowUp(conversation.id, promotion))
      const replay = await run(service.promoteQueuedFollowUp(conversation.id, promotion))
      expect(promoted?.receipt).toMatchObject({ runId: 'queued-run-1', replayed: false })
      expect(replay?.receipt).toMatchObject({ runId: 'queued-run-1', replayed: true })
      await run(Deferred.succeed(finishTurn, undefined))
      await run(service.stopAll())
      expect(submittedPrompt).toBe('Follow up from the queue')
      expect(submitCalls).toBe(1)
    } finally {
      await Effect.runPromise(Deferred.succeed(finishTurn, undefined))
      await runtime.dispose()
    }
  })

  it('automatically sends persisted FIFO follow-ups one at a time with captured choices', async () => {
    const turnReleases = await Effect.runPromise(
      Effect.all([Deferred.make<undefined>(), Deferred.make<undefined>(), Deferred.make<undefined>()]),
    )
    const submitSignals = await Effect.runPromise(
      Effect.all([Deferred.make<undefined>(), Deferred.make<undefined>(), Deferred.make<undefined>()]),
    )
    const prompts: Array<string | undefined> = []
    const loadedSessions: Array<string> = []
    const loadedContexts: Array<Pick<AgentSessionContext, 'modelId' | 'modeId' | 'configValues'>> = []
    let eventIndex = 0
    const session = makeSession({
      events: () => {
        const index = eventIndex++
        return Stream.fromEffect(Deferred.await(turnReleases[index]!)).pipe(
          Stream.map(() => ({ kind: 'turnCompleted', nativeTurnId: 'native-turn' }) as const),
        )
      },
      submit: input =>
        Effect.gen(function* () {
          const index = prompts.length
          prompts.push(input.messages[0]?.content)
          yield* Deferred.succeed(submitSignals[index]!, undefined)
          return { nativeSessionId: 'native-session', nativeTurnId: 'native-turn', generation: 1 }
        }),
    })
    const runtime = makeRuntime(() =>
      Effect.succeed(
        makeConnection(session, {
          loadSession: (context, identity) =>
            Effect.sync(() => {
              loadedSessions.push(identity.nativeSessionId)
              loadedContexts.push({
                modelId: context.modelId,
                modeId: context.modeId,
                configValues: context.configValues,
              })
              return session
            }),
        }),
      ),
    )

    try {
      const store = await runtime.runPromise(WorkspaceStore)
      const run: RunEffect = effect => runtime.runPromise(effect)
      await setup(store, run)
      const service = await runtime.runPromise(ExecutionService)
      await run(service.start({ ...command, commandId: 'fifo-first' }))
      await run(Deferred.await(submitSignals[0]!))
      for (const [commandId, prompt] of [
        ['fifo-1', 'First queued prompt'],
        ['fifo-2', 'Second queued prompt'],
      ] as const) {
        await run(
          service.enqueueFollowUp({
            commandId,
            issuedAt: '2026-10-29T10:00:02Z',
            taskId: task.id,
            conversationId: conversation.id,
            checkoutId: checkout.id,
            driverId: 'test-driver',
            connectionId: 'connection-1',
            modelId: 'captured-model',
            modeId: 'captured-mode',
            configValues: { agent: 'reviewer', thought_level: 'high' },
            prompt,
          }),
        )
      }

      await run(Deferred.succeed(turnReleases[0]!, undefined))
      await run(Deferred.await(submitSignals[1]!))
      expect(prompts).toEqual([command.prompt, 'First queued prompt'])
      expect(loadedSessions).toEqual(['native-session'])
      expect(loadedContexts).toEqual([
        {
          modelId: 'captured-model',
          modeId: 'captured-mode',
          configValues: { agent: 'reviewer', thought_level: 'high' },
        },
      ])

      await run(Deferred.succeed(turnReleases[1]!, undefined))
      await run(Deferred.await(submitSignals[2]!))
      expect(prompts).toEqual([command.prompt, 'First queued prompt', 'Second queued prompt'])
      await run(Deferred.succeed(turnReleases[2]!, undefined))
      await run(service.stopAll())
      expect(loadedSessions).toEqual(['native-session', 'native-session'])
    } finally {
      for (const release of turnReleases) await Effect.runPromise(Deferred.succeed(release, undefined))
      await runtime.dispose()
    }
  })

  it('waits for native cleanup before promoting a queued run on the same checkout', async () => {
    const firstCloseStarted = await Effect.runPromise(Deferred.make<undefined>())
    const releaseFirstClose = await Effect.runPromise(Deferred.make<undefined>())
    const secondSubmit = await Effect.runPromise(Deferred.make<undefined>())
    let submitCalls = 0
    let closeCalls = 0
    const session = makeSession({
      submit: () =>
        Effect.gen(function* () {
          submitCalls += 1
          if (submitCalls === 2) yield* Deferred.succeed(secondSubmit, undefined)
          return { nativeSessionId: 'native-session', nativeTurnId: 'native-turn', generation: 1 }
        }),
      events: () => Stream.succeed({ kind: 'turnCompleted', nativeTurnId: 'native-turn' } as const),
    })
    const runtime = makeRuntime(() =>
      Effect.succeed(
        makeConnection(session, {
          close: () =>
            Effect.gen(function* () {
              closeCalls += 1
              if (closeCalls === 1) {
                yield* Deferred.succeed(firstCloseStarted, undefined)
                yield* Deferred.await(releaseFirstClose)
              }
            }),
        }),
      ),
    )

    try {
      const store = await runtime.runPromise(WorkspaceStore)
      const run: RunEffect = effect => runtime.runPromise(effect)
      await setup(store, run)
      const service = await runtime.runPromise(ExecutionService)
      await run(service.start({ ...command, commandId: 'cleanup-gate-first' }))
      await run(Deferred.await(firstCloseStarted))
      await run(
        service.enqueueFollowUp({
          commandId: 'cleanup-gate-queued',
          issuedAt: '2026-10-29T10:00:02Z',
          taskId: task.id,
          conversationId: conversation.id,
          prompt: 'Wait for native close',
        }),
      )
      await run(Effect.sleep('50 millis'))
      expect(submitCalls).toBe(1)
      await run(Deferred.succeed(releaseFirstClose, undefined))
      await run(Deferred.await(secondSubmit))
      expect(submitCalls).toBe(2)
      await run(service.stopAll())
    } finally {
      await Effect.runPromise(Deferred.succeed(releaseFirstClose, undefined))
      await runtime.dispose()
    }
  })

  it('holds queued work when Stop receives an immediate completed event', async () => {
    const submitted = await Effect.runPromise(Deferred.make<undefined>())
    const completeOnInterrupt = await Effect.runPromise(Deferred.make<undefined>())
    let submitCalls = 0
    const session = makeSession({
      submit: () =>
        Effect.gen(function* () {
          submitCalls += 1
          yield* Deferred.succeed(submitted, undefined)
          return { nativeSessionId: 'native-session', nativeTurnId: 'native-turn', generation: 1 }
        }),
      events: () =>
        Stream.fromEffect(Deferred.await(completeOnInterrupt)).pipe(
          Stream.as({ kind: 'turnCompleted' as const, nativeTurnId: 'native-turn' }),
        ),
      interrupt: () =>
        Effect.as(Deferred.succeed(completeOnInterrupt, undefined), {
          acknowledged: true as const,
          termination: 'stillRunning' as const,
        }),
    })
    const runtime = makeRuntime(() => Effect.succeed(makeConnection(session)))

    try {
      const store = await runtime.runPromise(WorkspaceStore)
      const run: RunEffect = effect => runtime.runPromise(effect)
      await setup(store, run)
      const service = await runtime.runPromise(ExecutionService)
      await run(service.start({ ...command, commandId: 'stop-hold-first' }))
      await run(Deferred.await(submitted))
      await run(
        service.enqueueFollowUp({
          commandId: 'stop-hold-queued',
          issuedAt: '2026-10-29T10:00:02Z',
          taskId: task.id,
          conversationId: conversation.id,
          prompt: 'Stay held after Stop',
        }),
      )
      await run(service.interrupt(command.runId))
      await expect
        .poll(async () => (await run(store.listQueuedFollowUps(conversation.id, { limit: 10 }))).items[0]?.held)
        .toBe(true)
      expect(submitCalls).toBe(1)
      await run(service.stopAll())
    } finally {
      await runtime.dispose()
    }
  })

  it('passes the requested access mode into the driver context and applies the fail-safe default when absent', async () => {
    const openContextFor = async (accessMode: AgentAccessMode | undefined): Promise<AgentSessionContext> => {
      const opened = await Effect.runPromise(Deferred.make<AgentSessionContext>())
      const session = makeSession()
      const runtime = makeRuntime(() => Effect.die(new Error('test-driver is not used by this test')), {}, undefined, [
        AgentDriver.of({
          driverId: 'modes-driver',
          accessModes: ['approval-required', 'auto-accept-edits', 'full-access'],
          connect: () =>
            Effect.succeed(
              makeConnection(session, {
                identity: { id: 'connection-1', driverId: 'modes-driver', authentication: 'authenticated' },
                openSession: context => Deferred.succeed(opened, context).pipe(Effect.as(session)),
              }),
            ),
        }),
      ])
      try {
        const store = await runtime.runPromise(WorkspaceStore)
        const run: RunEffect = effect => runtime.runPromise(effect)
        await setup(store, run)
        const service = await runtime.runPromise(ExecutionService)
        await run(
          service.start({
            ...command,
            driverId: 'modes-driver',
            ...(accessMode ? { accessMode } : {}),
          }),
        )
        const context = await run(Deferred.await(opened))
        await run(service.stopAll())
        return context
      } finally {
        await runtime.dispose()
      }
    }

    expect((await openContextFor('full-access')).accessMode).toBe('full-access')
    expect((await openContextFor(undefined)).accessMode).toBe('approval-required')
  })

  it.each(['approval-driver', 'test-driver', 'unregistered-driver'])(
    'refuses a non-default access mode for %s before recording a Run',
    async driverId => {
      const runtime = makeRuntime(
        () => Effect.die(new Error('test-driver must not connect in this test')),
        {},
        undefined,
        [
          AgentDriver.of({
            driverId: 'approval-driver',
            accessModes: ['approval-required'],
            connect: () => Effect.die(new Error('approval-driver must not connect in this test')),
          }),
        ],
      )
      try {
        const store = await runtime.runPromise(WorkspaceStore)
        const run: RunEffect = effect => runtime.runPromise(effect)
        await setup(store, run)
        const service = await runtime.runPromise(ExecutionService)
        const refused = await run(
          service.start({ ...command, driverId, accessMode: 'auto-accept-edits' }).pipe(Effect.flip),
        )
        expect(refused).toMatchObject({ _tag: 'ExecutionServiceError', reason: 'unsupported-access-mode' })
        expect((await run(store.readTaskSnapshot(task.id, 10))).runs).toEqual([])
        await run(service.stopAll())
      } finally {
        await runtime.dispose()
      }
    },
  )

  it('refuses an unsupported follow-up when it is queued for a known driver and keeps an unsupported head queued', async () => {
    const runtime = makeRuntime(
      () => Effect.die(new Error('test-driver must not connect in this test')),
      {},
      undefined,
      [
        AgentDriver.of({
          driverId: 'approval-driver',
          accessModes: ['approval-required'],
          connect: () => Effect.die(new Error('approval-driver must not connect in this test')),
        }),
      ],
    )
    try {
      const store = await runtime.runPromise(WorkspaceStore)
      const run: RunEffect = effect => runtime.runPromise(effect)
      await setup(store, run)
      const service = await runtime.runPromise(ExecutionService)
      const refusedAtQueue = await run(
        service
          .enqueueFollowUp({
            commandId: 'queue-refused',
            issuedAt: '2026-10-29T10:00:02Z',
            taskId: task.id,
            conversationId: conversation.id,
            prompt: 'Refused at queue time',
            driverId: 'approval-driver',
            accessMode: 'full-access',
          })
          .pipe(Effect.flip),
      )
      expect(refusedAtQueue).toMatchObject({ reason: 'unsupported-access-mode' })

      await run(
        service.enqueueFollowUp({
          commandId: 'queue-unsupported-head',
          issuedAt: '2026-10-29T10:00:03Z',
          taskId: task.id,
          conversationId: conversation.id,
          prompt: 'Needs full access',
          accessMode: 'full-access',
        }),
      )
      const refusedPromotion = await run(
        service
          .promoteQueuedFollowUp(conversation.id, {
            ...command,
            commandId: 'promote-unsupported',
            runId: 'promote-unsupported-run' as never,
            provisionalAgentSessionId: 'promote-unsupported-session',
            driverId: 'approval-driver',
          })
          .pipe(Effect.flip),
      )
      expect(refusedPromotion).toMatchObject({ reason: 'unsupported-access-mode' })
      expect((await run(store.listQueuedFollowUps(conversation.id))).items).toMatchObject([
        { commandId: 'queue-unsupported-head' },
      ])
      expect((await run(store.readTaskSnapshot(task.id, 10))).runs).toEqual([])
      await run(service.stopAll())
    } finally {
      await runtime.dispose()
    }
  })

  it('routes runs to their own drivers and isolates cancellation and connection cleanup', async () => {
    const firstStarted = await Effect.runPromise(Deferred.make<undefined>())
    const secondStarted = await Effect.runPromise(Deferred.make<undefined>())
    const firstTerminal = await Effect.runPromise(Deferred.make<undefined>())
    const secondTerminal = await Effect.runPromise(Deferred.make<undefined>())
    const firstClosed = await Effect.runPromise(Deferred.make<undefined>())
    const firstSubmitted: string[] = []
    const secondSubmitted: string[] = []
    const firstConnections: string[] = []
    const secondConnections: string[] = []
    const closed: string[] = []
    let secondInterrupts = 0
    const firstSession = makeSession({
      submit: input => {
        firstSubmitted.push(input.runId)
        return Effect.succeed({ nativeSessionId: 'native-session', nativeTurnId: 'native-turn', generation: 1 })
      },
      events: () =>
        Stream.fromEffect(
          Effect.gen(function* () {
            yield* Deferred.succeed(firstStarted, undefined)
            yield* Deferred.await(firstTerminal)
            return { kind: 'turnInterrupted', nativeTurnId: 'native-turn' } as const
          }),
        ),
      interrupt: () =>
        Effect.as(Deferred.succeed(firstTerminal, undefined), {
          acknowledged: true,
          termination: 'stillRunning' as const,
        }),
    })
    const secondSession = makeSession({
      submit: input => {
        secondSubmitted.push(input.runId)
        return Effect.succeed({ nativeSessionId: 'native-session', nativeTurnId: 'native-turn', generation: 1 })
      },
      events: () =>
        Stream.fromEffect(
          Effect.gen(function* () {
            yield* Deferred.succeed(secondStarted, undefined)
            yield* Deferred.await(secondTerminal)
            return { kind: 'turnCompleted', nativeTurnId: 'native-turn' } as const
          }),
        ),
      interrupt: () => {
        secondInterrupts += 1
        return Effect.succeed({ acknowledged: true, termination: 'stillRunning' as const })
      },
    })
    const secondDriver = AgentDriver.of({
      driverId: 'other-driver',
      connect: options =>
        Effect.sync(() => {
          secondConnections.push(options.connectionId)
          return makeConnection(secondSession, {
            identity: { id: options.connectionId, driverId: 'other-driver', authentication: 'authenticated' },
            close: () => Effect.sync(() => void closed.push('other-driver')),
          })
        }),
    })
    const runtime = makeRuntime(
      options =>
        Effect.sync(() => {
          firstConnections.push(options.connectionId)
          return makeConnection(firstSession, {
            close: () =>
              Effect.gen(function* () {
                closed.push('test-driver')
                yield* Deferred.succeed(firstClosed, undefined)
              }),
          })
        }),
      {},
      undefined,
      [secondDriver],
    )
    const otherProject = { ...project, id: 'project-2' as never, repositoryIdentity: 'repo:two' }
    const otherCheckout = { ...checkout, id: 'checkout-2' as never, path: 'C:/other-repo' }
    const otherTask = { ...task, id: 'task-2' as never, projectId: otherProject.id }
    const otherConversation = { ...conversation, id: 'conversation-2' as never }
    const otherCommand = {
      ...command,
      commandId: 'other-command',
      runId: 'other-run' as never,
      taskId: otherTask.id,
      conversationId: otherConversation.id,
      checkoutId: otherCheckout.id,
      provisionalAgentSessionId: 'other-session',
      driverId: 'other-driver',
      connectionId: 'connection-2',
    }

    try {
      const store = await runtime.runPromise(WorkspaceStore)
      const run: RunEffect = effect => runtime.runPromise(effect)
      await setup(store, run)
      await run(store.registerProject({ project: otherProject, mainCheckout: otherCheckout }))
      await run(store.createTask({ task: otherTask, conversation: otherConversation }))
      const service = await runtime.runPromise(ExecutionService)
      await run(service.start(command))
      await run(service.start(otherCommand))
      await run(Deferred.await(firstStarted))
      await run(Deferred.await(secondStarted))

      expect([firstSubmitted, secondSubmitted]).toEqual([['run-1'], ['other-run']])
      expect([firstConnections, secondConnections]).toEqual([['connection-1'], ['connection-2']])
      await run(service.interrupt(command.runId))
      await run(Deferred.await(firstClosed))

      expect(secondInterrupts).toBe(0)
      expect(closed).toEqual(['test-driver'])
      expect((await run(store.readTaskSnapshot(task.id, 10))).runs[0]?.status).toBe('interrupted')
      expect((await run(store.readTaskSnapshot(otherTask.id, 10))).runs[0]?.status).toBe('running')
      await run(Deferred.succeed(secondTerminal, undefined))
      await run(service.stopAll())
      expect(closed).toEqual(['test-driver', 'other-driver'])
      expect((await run(store.readTaskSnapshot(otherTask.id, 10))).runs[0]?.status).toBe('completed')
    } finally {
      await Effect.runPromise(Deferred.succeed(firstTerminal, undefined))
      await Effect.runPromise(Deferred.succeed(secondTerminal, undefined))
      await runtime.dispose()
    }
  })

  it.each([
    { mismatch: 'driver' as const, expectedConnects: 0 },
    { mismatch: 'connection' as const, expectedConnects: 1 },
  ])('rejects a $mismatch identity mismatch before native dispatch', async ({ mismatch, expectedConnects }) => {
    let connectCalls = 0
    let openCalls = 0
    let loadCalls = 0
    let submitCalls = 0
    const session = makeSession({
      submit: () => {
        submitCalls += 1
        return Effect.succeed({ nativeSessionId: 'native-session', nativeTurnId: 'native-turn', generation: 1 })
      },
    })
    const connection = makeConnection(session, {
      identity:
        mismatch === 'connection'
          ? { id: 'wrong-connection', driverId: 'wrong-driver', authentication: 'authenticated' }
          : { id: 'connection-1', driverId: 'test-driver', authentication: 'authenticated' },
      openSession: () => {
        openCalls += 1
        return Effect.succeed(session)
      },
      loadSession: () => {
        loadCalls += 1
        return Effect.succeed(session)
      },
    })
    const runtime = makeRuntime(() => {
      connectCalls += 1
      return Effect.succeed(connection)
    })

    try {
      const store = await runtime.runPromise(WorkspaceStore)
      const run: RunEffect = effect => runtime.runPromise(effect)
      await setup(store, run)
      const service = await runtime.runPromise(ExecutionService)
      await run(
        service.start({
          ...command,
          commandId: `identity-${mismatch}`,
          runId: `identity-${mismatch}-run` as never,
          ...(mismatch === 'driver' ? { driverId: 'wrong-driver' } : {}),
        }),
      )
      await run(service.stopAll())

      expect(connectCalls).toBe(expectedConnects)
      expect(openCalls).toBe(0)
      expect(loadCalls).toBe(0)
      expect(submitCalls).toBe(0)
      expect((await run(store.readTaskSnapshot(task.id, 10))).runs[0]).toMatchObject({
        status: 'failed',
        failure: 'launch-failed',
      })
    } finally {
      await runtime.dispose()
    }
  })

  it('settles an unregistered driver before native calls so it leaves no recoverable dispatch', async () => {
    let connectCalls = 0
    let submitCalls = 0
    const session = makeSession({
      submit: () => {
        submitCalls += 1
        return Effect.die(new Error('An unregistered driver must not submit'))
      },
    })
    const runtime = makeRuntime(() => {
      connectCalls += 1
      return Effect.succeed(makeConnection(session))
    })

    try {
      const store = await runtime.runPromise(WorkspaceStore)
      const run: RunEffect = effect => runtime.runPromise(effect)
      await setup(store, run)
      const service = await runtime.runPromise(ExecutionService)
      await run(service.start({ ...command, driverId: 'unregistered-driver' }))
      await run(service.stopAll())

      expect(connectCalls).toBe(0)
      expect(submitCalls).toBe(0)
      expect((await run(store.readTaskSnapshot(task.id, 10))).runs[0]).toMatchObject({
        status: 'failed',
        failure: 'launch-failed',
      })
      expect(await run(store.recoverWorker(7, '2026-10-29T10:00:02Z'))).toBe(0)
      expect(
        await run(
          store.beginRun({
            ...command,
            commandId: 'after-unregistered',
            runId: 'after-unregistered-run' as never,
            provisionalAgentSessionId: 'after-unregistered-session',
          }),
        ),
      ).toMatchObject({ replayed: false })
    } finally {
      await runtime.dispose()
    }
  })

  it('returns an exact replay while the Run is still active', async () => {
    const streamStarted = await Effect.runPromise(Deferred.make<undefined>())
    const releaseStream = await Effect.runPromise(Deferred.make<undefined>())
    const session = makeSession({
      events: () =>
        Stream.fromEffect(
          Effect.gen(function* () {
            yield* Deferred.succeed(streamStarted, undefined)
            yield* Deferred.await(releaseStream)
            return { kind: 'turnCompleted', nativeTurnId: 'native-turn' } as const
          }),
        ),
    })
    const runtime = makeRuntime(() => Effect.succeed(makeConnection(session)))
    let replay: Promise<Awaited<ReturnType<RunEffect>>> | undefined

    try {
      const store = await runtime.runPromise(WorkspaceStore)
      const run: RunEffect = effect => runtime.runPromise(effect)
      await setup(store, run)
      const service = await runtime.runPromise(ExecutionService)
      await run(service.start(command))
      await run(Deferred.await(streamStarted))

      replay = runtime.runPromise(service.start(command))
      const returnedBeforeRelease = await Promise.race([
        replay.then(() => true),
        new Promise<boolean>(resolve => setTimeout(() => resolve(false), 50)),
      ])
      expect(returnedBeforeRelease).toBe(true)
      await run(Deferred.succeed(releaseStream, undefined))
      expect(await replay).toMatchObject({ replayed: true, runId: command.runId })
      await run(service.stopAll())
    } finally {
      await Effect.runPromise(Deferred.succeed(releaseStream, undefined))
      await runtime.dispose()
    }
  })

  it('settles a committed run when claiming fails before native dispatch', async () => {
    const storeRuntime = ManagedRuntime.make(WorkspaceStoreLive({ filename: ':memory:' }))
    const baseStore = await storeRuntime.runPromise(WorkspaceStore)
    const claimError = new WorkspaceStoreError({ code: 'database-unavailable', message: 'claim failed' })
    const failureCalls: Array<unknown> = []
    const storeService = WorkspaceStore.of({
      ...baseStore,
      claimDispatch: () => Effect.fail(claimError),
      failDispatch: (runId, failure) =>
        Effect.gen(function* () {
          failureCalls.push({ runId, failure })
          yield* baseStore.failDispatch(runId, failure)
        }),
    })
    let connectCalls = 0
    const runtime = makeRuntime(
      () => {
        connectCalls += 1
        return Effect.die(new Error('Claim failure must not connect'))
      },
      {},
      storeService,
    )

    try {
      const store = await runtime.runPromise(WorkspaceStore)
      const run: RunEffect = effect => runtime.runPromise(effect)
      await setup(store, run)
      const service = await runtime.runPromise(ExecutionService)

      await expect(run(service.start({ ...command, commandId: 'claim-failure' }))).rejects.toBe(claimError)

      expect(connectCalls).toBe(0)
      expect(failureCalls).toEqual([
        {
          runId: command.runId,
          failure: expect.objectContaining({
            ownerEpoch: 7,
            outcome: 'failed',
            reason: 'launch-failed',
          }),
        },
      ])
      expect((await run(store.readTaskSnapshot(task.id, 10))).runs[0]).toMatchObject({
        status: 'failed',
        failure: 'launch-failed',
      })
    } finally {
      await runtime.dispose()
      await storeRuntime.dispose()
    }
  })

  it('preserves both claim and settlement failures when the compensation write fails', async () => {
    const storeRuntime = ManagedRuntime.make(WorkspaceStoreLive({ filename: ':memory:' }))
    const baseStore = await storeRuntime.runPromise(WorkspaceStore)
    const claimError = new WorkspaceStoreError({ code: 'database-unavailable', message: 'claim failed' })
    const settlementError = new WorkspaceStoreError({ code: 'database-unavailable', message: 'settlement failed' })
    let settlementCalls = 0
    const storeService = WorkspaceStore.of({
      ...baseStore,
      claimDispatch: () => Effect.fail(claimError),
      failDispatch: () =>
        Effect.gen(function* () {
          settlementCalls += 1
          return yield* Effect.fail(settlementError)
        }),
    })
    let connectCalls = 0
    const runtime = makeRuntime(
      () => {
        connectCalls += 1
        return Effect.die(new Error('Claim failure must not connect'))
      },
      {},
      storeService,
    )

    try {
      const store = await runtime.runPromise(WorkspaceStore)
      const run: RunEffect = effect => runtime.runPromise(effect)
      await setup(store, run)
      const service = await runtime.runPromise(ExecutionService)
      const result = await run(Effect.exit(service.start({ ...command, commandId: 'claim-and-settlement-failure' })))

      expect(Exit.isFailure(result)).toBe(true)
      if (Exit.isFailure(result)) {
        const failures = result.cause.reasons.filter(Cause.isFailReason).map(reason => reason.error)
        expect(failures).toEqual(expect.arrayContaining([claimError, settlementError]))
      }
      expect(settlementCalls).toBe(1)
      expect(connectCalls).toBe(0)
    } finally {
      await runtime.dispose()
      await storeRuntime.dispose()
    }
  })

  it('reports unresolved cleanup at the shutdown deadline without waiting for close', async () => {
    const streamStarted = await Effect.runPromise(Deferred.make<undefined>())
    const releaseStream = await Effect.runPromise(Deferred.make<undefined>())
    const closeStarted = await Effect.runPromise(Deferred.make<undefined>())
    const releaseClose = await Effect.runPromise(Deferred.make<undefined>())
    const closeFinished = await Effect.runPromise(Deferred.make<undefined>())
    const session = makeSession({
      events: () =>
        Stream.fromEffect(
          Effect.gen(function* () {
            yield* Deferred.succeed(streamStarted, undefined)
            yield* Deferred.await(releaseStream)
            return { kind: 'turnCompleted', nativeTurnId: 'native-turn' } as const
          }),
        ),
    })
    const connection = makeConnection(session, {
      close: () =>
        Effect.uninterruptible(
          Effect.gen(function* () {
            yield* Deferred.succeed(closeStarted, undefined)
            yield* Deferred.await(releaseClose)
            yield* Deferred.succeed(closeFinished, undefined)
          }),
        ),
    })
    const runtime = makeRuntime(() => Effect.succeed(connection), { closeDeadlineMs: 20 })
    let stopping: Promise<void> | undefined
    let disposing: Promise<void> | undefined

    try {
      const store = await runtime.runPromise(WorkspaceStore)
      const run: RunEffect = effect => runtime.runPromise(effect)
      await setup(store, run)
      const service = await runtime.runPromise(ExecutionService)
      await run(service.start({ ...command, commandId: 'hanging-close' }))
      await run(Deferred.await(streamStarted))

      stopping = run(service.stopAll())
      await run(Deferred.await(closeStarted))
      const returnedBeforeClose = await Promise.race([
        stopping.then(
          () => true,
          () => true,
        ),
        new Promise<boolean>(resolve => setTimeout(() => resolve(false), 80)),
      ])

      expect(returnedBeforeClose).toBe(true)
      await expect(stopping).rejects.toMatchObject({
        _tag: 'ExecutionServiceError',
        reason: 'background-failure',
        message: expect.stringContaining('deadline'),
        nativeCleanup: 'unconfirmed',
      })
      expect((await run(store.readTaskSnapshot(task.id, 10))).runs[0]).toMatchObject({
        status: 'uncertain',
        failure: 'shutdown',
      })

      disposing = runtime.dispose()
      const disposedBeforeClose = await Promise.race([
        disposing.then(
          () => true,
          () => true,
        ),
        new Promise<boolean>(resolve => setTimeout(() => resolve(false), 150)),
      ])
      expect(disposedBeforeClose).toBe(true)
    } finally {
      await Effect.runPromise(Deferred.succeed(releaseStream, undefined))
      await Effect.runPromise(Deferred.succeed(releaseClose, undefined))
      await stopping?.catch(() => undefined)
      await Effect.runPromise(Deferred.await(closeFinished))
      if (disposing) await disposing.catch(() => undefined)
      else await runtime.dispose()
    }
  })

  it('retries a failed native interrupt with the same turn fence and preserves event ingestion', async () => {
    const streamStarted = await Effect.runPromise(Deferred.make<undefined>())
    const releaseTerminal = await Effect.runPromise(Deferred.make<undefined>())
    const interruptFailure = new AgentDriverError({ code: 'disconnected', message: 'interrupt disconnected' })
    const expectedTurnIds: Array<string | undefined> = []
    let interruptCalls = 0
    const session = makeSession({
      events: () =>
        Stream.fromEffect(
          Effect.gen(function* () {
            yield* Deferred.succeed(streamStarted, undefined)
            yield* Deferred.await(releaseTerminal)
            return { kind: 'turnInterrupted', nativeTurnId: 'native-turn' } as const
          }),
        ),
      interrupt: (_runId, expectedNativeTurnId) => {
        interruptCalls += 1
        expectedTurnIds.push(expectedNativeTurnId)
        return interruptCalls === 1
          ? Effect.fail(interruptFailure)
          : Effect.succeed({ acknowledged: true, termination: 'stillRunning' as const })
      },
    })
    const runtime = makeRuntime(() => Effect.succeed(makeConnection(session)))

    try {
      const store = await runtime.runPromise(WorkspaceStore)
      const run: RunEffect = effect => runtime.runPromise(effect)
      await setup(store, run)
      const service = await runtime.runPromise(ExecutionService)
      await run(service.start({ ...command, commandId: 'interrupt-retry' }))
      await run(Deferred.await(streamStarted))

      await expect(run(service.interrupt(command.runId))).rejects.toBe(interruptFailure)
      await run(service.interrupt(command.runId))
      expect(interruptCalls).toBe(2)
      expect(expectedTurnIds).toEqual(['native-turn', 'native-turn'])

      await run(Deferred.succeed(releaseTerminal, undefined))
      await run(service.stopAll())
      expect((await run(store.readTaskSnapshot(task.id, 10))).runs[0]?.status).toBe('interrupted')
    } finally {
      await Effect.runPromise(Deferred.succeed(releaseTerminal, undefined))
      await runtime.dispose()
    }
  })

  it.each(['test-driver', 'unregistered-driver'])(
    'does not dispatch a replayed durable beginRun receipt for %s',
    async driverId => {
      let connectCalls = 0
      const runtime = makeRuntime(() =>
        Effect.sync(() => {
          connectCalls += 1
          throw new Error('A replayed command must not connect to a driver')
        }),
      )

      try {
        const store = await runtime.runPromise(WorkspaceStore)
        const run: RunEffect = effect => runtime.runPromise(effect)
        await setup(store, run)
        const originalCommand = { ...command, driverId }
        await runtime.runPromise(store.beginRun(originalCommand))

        const service = await runtime.runPromise(ExecutionService)
        const receipt = await runtime.runPromise(service.start(originalCommand))

        expect(receipt).toMatchObject({ commandId: 'command-1', runId: 'run-1', replayed: true })
        expect(connectCalls).toBe(0)
      } finally {
        await runtime.dispose()
      }
    },
  )

  it('claims before native dispatch and commits terminal events before publishing them', async () => {
    const order: string[] = []
    let store!: WorkspaceStore['Service']
    let openedContext: AgentSessionContext | undefined
    const queuedEvents: AgentDriverEvent[] = []
    const published = await Effect.runPromise(Deferred.make<undefined>())
    const session = makeSession({
      events: () =>
        Stream.fromEffect(
          store
            .readTaskSnapshot(task.id, 10)
            .pipe(Effect.mapError(error => new AgentDriverError({ code: 'protocol-error', message: error.message }))),
        ).pipe(
          Stream.map(snapshot => {
            order.push(`consume:${snapshot.runs[0]?.status}`)
            return queuedEvents.shift() as AgentDriverEvent
          }),
        ),
      submit: () =>
        Effect.sync(() => {
          order.push('submit')
          queuedEvents.push({ kind: 'turnCompleted', nativeTurnId: 'native-turn' })
          return { nativeSessionId: 'native-session', nativeTurnId: 'native-turn', generation: 1 }
        }),
    })
    const connection = makeConnection(session, {
      openSession: context =>
        Effect.sync(() => {
          order.push('open')
          openedContext = context
          return session
        }),
      close: () => Effect.sync(() => void order.push('close')),
    })
    const runtime = makeRuntime(
      () =>
        Effect.gen(function* () {
          const snapshot = yield* store
            .readTaskSnapshot(task.id, 10)
            .pipe(Effect.mapError(error => new AgentDriverError({ code: 'protocol-error', message: error.message })))
          order.push(`connect:${snapshot.runs[0]?.status}`)
          return connection
        }),
      {
        publishCommittedEvent: event =>
          Effect.gen(function* () {
            const page = yield* store.pageEvents(0, 20)
            expect(page.events.some(item => item.sequence === event.sequence)).toBe(true)
            order.push(`publish:${event.kind}`)
            yield* Deferred.succeed(published, undefined)
          }),
      },
    )

    try {
      store = await runtime.runPromise(WorkspaceStore)
      const run: RunEffect = effect => runtime.runPromise(effect)
      await setup(store, run)
      const service = await runtime.runPromise(ExecutionService)
      const receipt = await run(
        service.start({
          ...command,
          commandId: 'ordered-command',
        }),
      )
      await run(Deferred.await(published))
      await run(service.stopAll())

      expect(receipt.replayed).toBe(false)
      expect(openedContext).toMatchObject({ projectId: 'project-1', workspacePath: 'C:/repo' })
      expect(order).toEqual(['connect:starting', 'open', 'submit', 'consume:running', 'publish:driverEvent', 'close'])
      const events = await run(store.pageEvents(0, 20))
      expect(events.events.map(event => event.kind)).toContain('driverEvent')
      const snapshot = await run(store.readTaskSnapshot(task.id, 10))
      expect(snapshot.runs[0]).toMatchObject({ status: 'completed', nativeTurnId: 'native-turn' })
    } finally {
      await runtime.dispose()
    }
  })

  it('prepares ephemeral session capabilities in the driver scope before opening and cleans them after close', async () => {
    const order: string[] = []
    let store!: WorkspaceStore['Service']
    let openedContext: AgentSessionContext | undefined
    const session = makeSession({
      events: () => Stream.fromIterable([{ kind: 'turnCompleted', nativeTurnId: 'native-turn' } as const]),
    })
    const connection = makeConnection(session, {
      openSession: context =>
        Effect.sync(() => {
          order.push('open')
          openedContext = context
          return session
        }),
      close: () => Effect.sync(() => void order.push('connection-close')),
    })
    const runtime = makeRuntime(() => Effect.succeed(connection), {
      prepareSession: context =>
        Effect.acquireRelease(
          Effect.sync(() => {
            order.push('prepare')
            return {
              ...context,
              mcpEndpoints: [
                { name: 'watchtower-browser' as const, url: 'http://127.0.0.1:43123/mcp', token: 'ephemeral-token' },
              ],
            }
          }),
          () => Effect.sync(() => void order.push('prepared-resource-close')),
        ),
    })

    try {
      store = await runtime.runPromise(WorkspaceStore)
      const run: RunEffect = effect => runtime.runPromise(effect)
      await setup(store, run)
      const service = await runtime.runPromise(ExecutionService)
      await run(service.start({ ...command, commandId: 'prepared-session-command' }))
      await run(service.stopAll())

      expect(openedContext).toMatchObject({
        taskId: 'task-1',
        mcpEndpoints: [
          { name: 'watchtower-browser' as const, url: 'http://127.0.0.1:43123/mcp', token: 'ephemeral-token' },
        ],
      })
      expect(order).toEqual(['prepare', 'open', 'connection-close', 'prepared-resource-close'])
    } finally {
      await runtime.dispose()
    }
  })

  it('registers the live connection for its session, hands out a stop that closes it, and releases it afterwards', async () => {
    const order: string[] = []
    let tracked: { connectionId: string; driverId: string; stop: Effect.Effect<void, unknown> } | undefined
    const session = makeSession({
      events: () => Stream.fromIterable([{ kind: 'turnCompleted', nativeTurnId: 'native-turn' } as const]),
    })
    const connection = makeConnection(session, {
      openSession: () => Effect.sync(() => (order.push('open'), session)),
      close: () => Effect.sync(() => void order.push('connection-close')),
    })
    const runtime = makeRuntime(() => Effect.succeed(connection), {
      trackConnection: (connectionId, driverId, stop) =>
        Effect.acquireRelease(
          Effect.sync(() => {
            order.push('track')
            tracked = { connectionId, driverId, stop }
          }),
          () => Effect.sync(() => void order.push('untrack')),
        ),
    })

    try {
      const store = await runtime.runPromise(WorkspaceStore)
      const run: RunEffect = effect => runtime.runPromise(effect)
      await setup(store, run)
      const service = await runtime.runPromise(ExecutionService)
      await run(service.start({ ...command, commandId: 'tracked-connection-command' }))
      await run(service.stopAll())

      expect(tracked).toMatchObject({ connectionId: command.connectionId, driverId: command.driverId })
      expect(order.slice(0, 2)).toEqual(['track', 'open'])
      expect(order.at(-1)).toBe('untrack')
      order.length = 0
      await run(tracked?.stop ?? Effect.void)
      expect(order).toEqual(['connection-close'])
    } finally {
      await runtime.dispose()
    }
  })

  it('loads the exact native session on resume and never falls back to opening a fresh one', async () => {
    const submitStarted = await Effect.runPromise(Deferred.make<undefined>())
    let openCalls = 0
    let loaded: { readonly nativeSessionId: string; readonly generation: number } | undefined
    const session = makeSession({
      identity: { nativeSessionId: 'native-existing', generation: 1 },
      submit: () =>
        Effect.andThen(
          Deferred.succeed(submitStarted, undefined),
          Effect.succeed({ nativeSessionId: 'native-existing', nativeTurnId: 'turn-resumed', generation: 1 }),
        ),
      events: () => Stream.fromIterable([{ kind: 'turnCompleted', nativeTurnId: 'turn-resumed' } as const]),
    })
    const connection = makeConnection(session, {
      openSession: () => {
        openCalls += 1
        return Effect.die(new Error('resume must not open a fresh session'))
      },
      loadSession: (_context, native) =>
        Effect.sync(() => {
          loaded = native
          return session
        }),
    })
    const runtime = makeRuntime(() => Effect.succeed(connection))

    try {
      const store = await runtime.runPromise(WorkspaceStore)
      const run: RunEffect = effect => runtime.runPromise(effect)
      await setup(store, run)
      const service = await runtime.runPromise(ExecutionService)
      await run(
        service.start({
          ...command,
          commandId: 'resume-command',
          runId: 'resume-run' as never,
          provisionalAgentSessionId: 'resume-session',
          nativeSessionId: 'native-existing',
        }),
      )
      await run(Deferred.await(submitStarted))
      await run(service.stopAll())

      expect(loaded).toEqual({ nativeSessionId: 'native-existing', generation: 1 })
      expect(openCalls).toBe(0)
      expect((await run(store.readTaskSnapshot(task.id, 10))).runs[0]?.status).toBe('completed')
    } finally {
      await runtime.dispose()
    }
  })

  it.each([
    { phase: 'connect' as const, expectedStatus: 'failed' as const, expectedSubmits: 0 },
    { phase: 'submit' as const, expectedStatus: 'uncertain' as const, expectedSubmits: 1 },
  ])(
    'classifies a $phase failure conservatively without retrying',
    async ({ phase, expectedStatus, expectedSubmits }) => {
      const attempted = await Effect.runPromise(Deferred.make<undefined>())
      let submitCalls = 0
      const failure = new AgentDriverError({ code: 'disconnected', message: `${phase} disconnected` })
      const session = makeSession({
        submit: () => {
          submitCalls += 1
          return Effect.andThen(Deferred.succeed(attempted, undefined), Effect.fail(failure))
        },
      })
      const connection = makeConnection(session)
      const connect: DriverConnect = () =>
        phase === 'connect'
          ? Effect.andThen(Deferred.succeed(attempted, undefined), Effect.fail(failure))
          : Effect.succeed(connection)
      const runtime = makeRuntime(connect)

      try {
        const store = await runtime.runPromise(WorkspaceStore)
        const run: RunEffect = effect => runtime.runPromise(effect)
        await setup(store, run)
        const service = await runtime.runPromise(ExecutionService)
        await run(service.start({ ...command, commandId: `${phase}-failure` }))
        await run(Deferred.await(attempted))
        await run(service.stopAll())

        expect(submitCalls).toBe(expectedSubmits)
        const snapshot = await run(store.readTaskSnapshot(task.id, 10))
        expect(snapshot.runs[0]).toMatchObject({ status: expectedStatus })
      } finally {
        await runtime.dispose()
      }
    },
  )

  it('marks a stream that ends without a terminal event uncertain', async () => {
    const streamStarted = await Effect.runPromise(Deferred.make<undefined>())
    const session = makeSession({
      events: () =>
        Stream.fromEffect(
          Effect.as(Deferred.succeed(streamStarted, undefined), { kind: 'textDelta', text: 'partial' } as const),
        ),
    })
    const runtime = makeRuntime(() => Effect.succeed(makeConnection(session)))

    try {
      const store = await runtime.runPromise(WorkspaceStore)
      const run: RunEffect = effect => runtime.runPromise(effect)
      await setup(store, run)
      const service = await runtime.runPromise(ExecutionService)
      await run(service.start({ ...command, commandId: 'ended-stream' }))
      await run(Deferred.await(streamStarted))
      await run(service.stopAll())

      const snapshot = await run(store.readTaskSnapshot(task.id, 10))
      expect(snapshot.runs[0]).toMatchObject({ status: 'uncertain', failure: 'event-stream-ended' })
    } finally {
      await runtime.dispose()
    }
  })

  it.each([true, false])('releases a lost stream reservation only when cleanup is confirmed: %s', async confirmed => {
    const endStream = Deferred.makeUnsafe<undefined>()
    const session = makeSession({
      events: () =>
        Stream.fromEffect(Deferred.await(endStream)).pipe(Stream.as({ kind: 'textDelta', text: 'partial' } as const)),
    })
    const runtime = makeRuntime(() =>
      Effect.succeed(
        makeConnection(session, {
          close: () =>
            confirmed
              ? Effect.void
              : Effect.fail(new AgentDriverError({ code: 'disconnected', message: 'Cleanup could not be confirmed.' })),
        }),
      ),
    )
    try {
      const store = await runtime.runPromise(WorkspaceStore)
      const run: RunEffect = effect => runtime.runPromise(effect)
      await setup(store, run)
      const service = await runtime.runPromise(ExecutionService)
      await run(service.start(command))
      await expect.poll(async () => (await run(store.readTaskSnapshot(task.id, 10))).runs[0]?.status).toBe('running')
      await run(Deferred.succeed(endStream, undefined))
      await expect.poll(async () => (await run(store.readTaskSnapshot(task.id, 10))).runs[0]?.status).toBe('uncertain')
      const next = {
        ...command,
        commandId: 'after-lost-stream',
        runId: 'after-lost-stream' as never,
        provisionalAgentSessionId: 'session-after-lost-stream',
      }
      if (confirmed) {
        await expect.poll(async () => (await run(Effect.exit(store.beginRun(next))))._tag).toBe('Success')
      } else {
        await expect(run(store.beginRun(next))).rejects.toMatchObject({ code: 'admission-conflict' })
        await expect(run(service.stopAll())).rejects.toMatchObject({ nativeCleanup: 'unconfirmed' })
      }
    } finally {
      await runtime.dispose().catch(() => {})
    }
  })

  it('bounds shutdown behind a stalled admission and prevents its late native launch', async () => {
    const claimStarted = Effect.runSync(Deferred.make<undefined>())
    const releaseClaim = Effect.runSync(Deferred.make<undefined>())
    const storeRuntime = ManagedRuntime.make(WorkspaceStoreLive({ filename: ':memory:' }))
    const store = await storeRuntime.runPromise(WorkspaceStore)
    const runStore: RunEffect = effect => storeRuntime.runPromise(effect)
    const connect = vi.fn(() => Effect.succeed(makeConnection(makeSession())))
    const runtime = makeRuntime(
      connect,
      { closeDeadlineMs: 50 },
      WorkspaceStore.of({
        ...store,
        claimDispatch: (...args) =>
          Deferred.succeed(claimStarted, undefined).pipe(
            Effect.andThen(Deferred.await(releaseClaim)),
            Effect.andThen(store.claimDispatch(...args)),
          ),
      }),
    )
    try {
      await setup(store, runStore)
      const service = await runtime.runPromise(ExecutionService)
      const start = runtime.runPromise(Effect.flip(service.start(command)))
      await runStore(Deferred.await(claimStarted))
      const shutdown = await Promise.race([
        runtime.runPromise(Effect.flip(service.stopAll())),
        new Promise<never>((_resolve, reject) =>
          setTimeout(() => reject(new Error('Shutdown is still waiting for admission')), 500),
        ),
      ])
      expect(shutdown).toMatchObject({ nativeCleanup: 'unconfirmed', message: expect.stringContaining('admitted') })
      await runStore(Deferred.succeed(releaseClaim, undefined))
      await expect(start).resolves.toMatchObject({ reason: 'service-stopped' })
      expect(connect).not.toHaveBeenCalled()
      expect((await runStore(store.readTaskSnapshot(task.id, 10))).runs[0]?.status).toBe('failed')
    } finally {
      await runStore(Deferred.succeed(releaseClaim, undefined))
      await runtime.dispose()
      await storeRuntime.dispose()
    }
  })

  it('stops within its deadline while the queue pump is stalled inside an admitted promotion', async () => {
    const promoteStarted = Effect.runSync(Deferred.make<undefined>())
    const releasePromote = Effect.runSync(Deferred.make<undefined>())
    const storeRuntime = ManagedRuntime.make(WorkspaceStoreLive({ filename: ':memory:' }))
    const store = await storeRuntime.runPromise(WorkspaceStore)
    const runStore: RunEffect = effect => storeRuntime.runPromise(effect)
    const session = makeSession({
      events: () => Stream.succeed({ kind: 'turnCompleted', nativeTurnId: 'native-turn' } as const),
    })
    const runtime = makeRuntime(
      () => Effect.succeed(makeConnection(session)),
      { closeDeadlineMs: 60 },
      WorkspaceStore.of({
        ...store,
        promoteNextFollowUp: (...args) =>
          Deferred.succeed(promoteStarted, undefined).pipe(
            Effect.andThen(Deferred.await(releasePromote)),
            Effect.andThen(store.promoteNextFollowUp(...args)),
          ),
      }),
    )
    try {
      await setup(store, runStore)
      const service = await runtime.runPromise(ExecutionService)
      await runtime.runPromise(service.start(command))
      await expect
        .poll(async () => (await runStore(store.readTaskSnapshot(task.id, 10))).runs[0]?.status)
        .toBe('completed')
      await runtime.runPromise(
        service.enqueueFollowUp({
          commandId: 'stalled-follow-up',
          issuedAt: '2026-10-29T10:00:02Z',
          taskId: task.id,
          conversationId: conversation.id,
          prompt: 'Follow up',
        }),
      )
      await runStore(Deferred.await(promoteStarted))
      const shutdown = await Promise.race([
        runtime.runPromise(Effect.flip(service.stopAll())),
        new Promise<never>((_resolve, reject) =>
          setTimeout(() => reject(new Error('Shutdown is still waiting for the stalled promotion')), 1_000),
        ),
      ])
      expect(shutdown).toMatchObject({ nativeCleanup: 'unconfirmed' })
    } finally {
      await runStore(Deferred.succeed(releasePromote, undefined))
      await runtime.dispose()
      await storeRuntime.dispose()
    }
  })

  it('bounds the shutdown interrupt fan-out and reaches every Run past an individual refusal', async () => {
    const storeRuntime = ManagedRuntime.make(WorkspaceStoreLive({ filename: ':memory:' }))
    const store = await storeRuntime.runPromise(WorkspaceStore)
    const runStore: RunEffect = effect => storeRuntime.runPromise(effect)
    const count = 20
    const interrupted = new Set<string>()
    const fenced = new Set<string>()
    let inFlight = 0
    let maxInFlight = 0
    let submitted = 0
    const refuseFirst = (calls: Set<string>) =>
      calls.size === 1
        ? Effect.fail(new WorkspaceStoreError({ code: 'database-unavailable', message: 'Refused' }))
        : Effect.void
    const sessionFor = (context: AgentSessionContext) => {
      const nativeSessionId = `native-${context.runId}`
      return Effect.succeed(
        makeSession({
          identity: { nativeSessionId, generation: 1 },
          events: () => Stream.never,
          submit: () =>
            Effect.sync(() => {
              submitted += 1
              return { nativeSessionId, nativeTurnId: 'native-turn', generation: 1 }
            }),
        }),
      )
    }
    const runtime = makeRuntime(
      () => Effect.succeed(makeConnection(makeSession(), { openSession: sessionFor })),
      { closeDeadlineMs: 400 },
      WorkspaceStore.of({
        ...store,
        requestInterrupt: (runId, ...rest) =>
          Effect.gen(function* () {
            interrupted.add(runId)
            inFlight += 1
            maxInFlight = Math.max(maxInFlight, inFlight)
            yield* Effect.sleep('5 millis')
            inFlight -= 1
            yield* refuseFirst(interrupted)
            return yield* store.requestInterrupt(runId, ...rest)
          }),
        failDispatch: (runId, failure) =>
          Effect.suspend(() => {
            fenced.add(runId)
            return refuseFirst(fenced).pipe(Effect.andThen(store.failDispatch(runId, failure)))
          }),
      }),
    )
    try {
      await setup(store, runStore)
      const service = await runtime.runPromise(ExecutionService)
      const runIds: string[] = []
      for (let index = 0; index < count; index++) {
        const nextTask = { ...task, id: `fan-task-${index}` as typeof task.id }
        const nextConversation = { ...conversation, id: `fan-conversation-${index}` as typeof conversation.id }
        await runStore(store.createTask({ task: nextTask, conversation: nextConversation }))
        const runId = `fan-run-${index}` as typeof command.runId
        runIds.push(runId)
        await runtime.runPromise(
          service.start({
            ...command,
            commandId: `fan-command-${index}`,
            runId,
            taskId: nextTask.id,
            conversationId: nextConversation.id,
            provisionalAgentSessionId: `fan-session-${index}`,
          }),
        )
      }
      await expect.poll(() => submitted).toBe(count)
      await expect(runtime.runPromise(Effect.flip(service.stopAll()))).resolves.toMatchObject({
        reason: 'background-failure',
      })
      expect([...interrupted].sort()).toEqual([...runIds].sort())
      expect(maxInFlight).toBeGreaterThan(1)
      expect(maxInFlight).toBeLessThanOrEqual(8)
      expect([...fenced].sort()).toEqual([...runIds].sort())
    } finally {
      await runtime.dispose()
      await storeRuntime.dispose()
    }
  })

  it('interrupts the native turn when the request arrives after queueing but before launch', async () => {
    const claimStarted = Effect.runSync(Deferred.make<undefined>())
    const releaseClaim = Effect.runSync(Deferred.make<undefined>())
    const nativeInterrupted = Effect.runSync(Deferred.make<undefined>())
    const storeRuntime = ManagedRuntime.make(WorkspaceStoreLive({ filename: ':memory:' }))
    const store = await storeRuntime.runPromise(WorkspaceStore)
    const runStore: RunEffect = effect => storeRuntime.runPromise(effect)
    const session = makeSession({
      interrupt: () =>
        Deferred.succeed(nativeInterrupted, undefined).pipe(
          Effect.as({ acknowledged: true, termination: 'stillRunning' as const }),
        ),
      events: () =>
        Stream.fromEffect(Deferred.await(nativeInterrupted)).pipe(Stream.as({ kind: 'turnInterrupted' } as const)),
    })
    const runtime = makeRuntime(
      () => Effect.succeed(makeConnection(session)),
      {},
      WorkspaceStore.of({
        ...store,
        claimDispatch: (...args) =>
          Deferred.succeed(claimStarted, undefined).pipe(
            Effect.andThen(Deferred.await(releaseClaim)),
            Effect.andThen(store.claimDispatch(...args)),
          ),
      }),
    )

    try {
      await setup(store, runStore)
      const service = await runtime.runPromise(ExecutionService)
      const start = runtime.runFork(service.start(command))
      await runStore(Deferred.await(claimStarted))
      expect((await runStore(store.readTaskSnapshot(task.id, 10))).runs[0]?.status).toBe('queued')
      const interrupt = Effect.runFork(service.interrupt(command.runId))
      await runStore(Deferred.succeed(releaseClaim, undefined))
      await Effect.runPromise(Fiber.join(start))
      await Effect.runPromise(Fiber.join(interrupt))
      await runStore(Deferred.await(nativeInterrupted).pipe(Effect.timeout('2 seconds')))
      await expect
        .poll(async () => (await runStore(store.readTaskSnapshot(task.id, 10))).runs[0]?.status)
        .toBe('interrupted')
    } finally {
      await runStore(Deferred.succeed(releaseClaim, undefined))
      await runtime.dispose()
      await storeRuntime.dispose()
    }
  })

  it('persists an interrupt requested during submit and ingests a terminal event after the native ack', async () => {
    const submitStarted = await Effect.runPromise(Deferred.make<undefined>())
    const releaseSubmit = await Effect.runPromise(Deferred.make<undefined>())
    const nativeInterruptSent = await Effect.runPromise(Deferred.make<undefined>())
    const releaseTerminal = await Effect.runPromise(Deferred.make<undefined>())
    let store!: WorkspaceStore['Service']
    let statusAtNativeInterrupt: string | undefined
    let interruptCalls = 0
    const session = makeSession({
      submit: () =>
        Effect.gen(function* () {
          yield* Deferred.succeed(submitStarted, undefined)
          yield* Deferred.await(releaseSubmit)
          return { nativeSessionId: 'native-session', nativeTurnId: 'native-turn', generation: 1 }
        }),
      interrupt: () =>
        Effect.gen(function* () {
          interruptCalls += 1
          statusAtNativeInterrupt = (yield* store
            .readTaskSnapshot(task.id, 10)
            .pipe(Effect.mapError(error => new AgentDriverError({ code: 'protocol-error', message: error.message }))))
            .runs[0]?.status
          yield* Deferred.succeed(nativeInterruptSent, undefined)
          return { acknowledged: true, termination: 'stillRunning' as const }
        }),
      events: () =>
        Stream.fromEffect(Deferred.await(releaseTerminal)).pipe(
          Stream.map(() => ({ kind: 'turnInterrupted', nativeTurnId: 'native-turn' }) as const),
        ),
    })
    const runtime = makeRuntime(() => Effect.succeed(makeConnection(session)))

    try {
      store = await runtime.runPromise(WorkspaceStore)
      const run: RunEffect = effect => runtime.runPromise(effect)
      await setup(store, run)
      const service = await runtime.runPromise(ExecutionService)
      await run(service.start({ ...command, commandId: 'interrupt-during-submit' }))
      await run(Deferred.await(submitStarted))
      await run(service.interrupt(command.runId))

      expect((await run(store.readTaskSnapshot(task.id, 10))).runs[0]?.status).toBe('interruptRequested')
      expect(interruptCalls).toBe(0)
      await run(Deferred.succeed(releaseSubmit, undefined))
      await run(Deferred.await(nativeInterruptSent))
      expect(statusAtNativeInterrupt).toBe('interruptRequested')
      expect((await run(store.readTaskSnapshot(task.id, 10))).runs[0]?.status).toBe('interruptRequested')

      await run(Deferred.succeed(releaseTerminal, undefined))
      await run(service.stopAll())
      expect((await run(store.readTaskSnapshot(task.id, 10))).runs[0]?.status).toBe('interrupted')
    } finally {
      await runtime.dispose()
    }
  })
})

describe('ExecutionService access and handoff transitions', () => {
  const runCommand = (suffix: string, overrides: Partial<BeginRunCommand> = {}): BeginRunCommand => ({
    ...command,
    commandId: `command-${suffix}`,
    runId: `run-${suffix}` as never,
    provisionalAgentSessionId: `session-${suffix}`,
    ...overrides,
  })

  const accessDriver = (connection: (connectionId: string) => AgentDriverConnection) =>
    AgentDriver.of({
      driverId: 'access-driver',
      accessModes: ['approval-required', 'auto-accept-edits', 'full-access'],
      connect: options => Effect.succeed(connection(options.connectionId)),
    })

  const accessConnection = (session: AgentDriverSession) => (connectionId: string) =>
    makeConnection(session, {
      identity: { id: connectionId, driverId: 'access-driver', authentication: 'authenticated' },
    })

  const acceptingSession = (
    nativeSessionId: string,
    submitted: string[],
    overrides: Partial<AgentDriverSession> = {},
  ): AgentDriverSession => {
    const submittedSignal = Effect.runSync(Deferred.make<undefined>())
    return makeSession({
      identity: { nativeSessionId, generation: 1 },
      events: () =>
        Stream.fromEffect(Deferred.await(submittedSignal)).pipe(
          Stream.flatMap(() =>
            Stream.fromIterable([
              { kind: 'turnStarted' as const, nativeTurnId: 'native-turn' },
              { kind: 'textDelta' as const, text: 'Earlier assistant answer.' },
              { kind: 'turnCompleted' as const, nativeTurnId: 'native-turn' },
            ]),
          ),
        ),
      submit: input =>
        Effect.as(Deferred.succeed(submittedSignal, undefined), {
          nativeSessionId,
          nativeTurnId: 'native-turn',
          generation: 1,
        }).pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              submitted.push(input.messages[0]?.content ?? '')
            }),
          ),
        ),
      ...overrides,
    })
  }

  const withConversation = async (
    options: {
      readonly drivers?: ReadonlyArray<AgentDriver['Service']>
      readonly execution?: Partial<ExecutionServiceOptions>
      readonly resolver?: Layer.Layer<HarnessConnectionResolver>
    },
    body: (input: {
      readonly store: WorkspaceStore['Service']
      readonly run: RunEffect
      readonly service: ExecutionService['Service']
    }) => Promise<void>,
  ) => {
    const runtime = makeRuntime(
      () => Effect.die(new Error('test-driver is not used by this test')),
      options.execution,
      undefined,
      options.drivers ?? [],
      options.resolver,
    )
    try {
      const store = await runtime.runPromise(WorkspaceStore)
      const run: RunEffect = effect => runtime.runPromise(effect)
      await setup(store, run)
      const service = await runtime.runPromise(ExecutionService)
      await body({ store, run, service })
      await run(service.stopAll())
    } finally {
      await runtime.dispose()
    }
  }

  const awaitStatus = async (store: WorkspaceStore['Service'], run: RunEffect, runId: string, status: string) => {
    await expect
      .poll(async () => (await run(store.readTaskSnapshot(task.id, 50))).runs.find(item => item.id === runId)?.status)
      .toBe(status)
  }

  const driverEventsFor = async (store: WorkspaceStore['Service'], run: RunEffect, runId: string) => {
    const page = await run(store.readConversationPage(conversation.id, 0, 200))
    return page.items
      .filter(item => item.event.runId === runId && item.event.kind === 'driverEvent')
      .map(item => item.event.data['event'] as Record<string, unknown>)
  }

  it('refuses to start a Run when the agent reports a different access mode, and records why', async () => {
    const submitted: string[] = []
    const session = acceptingSession('native-mismatch', submitted, {
      accessReport: { status: 'different', reported: 'auto-accept-edits' },
    })
    await withConversation({ drivers: [accessDriver(accessConnection(session))] }, async ({ store, run, service }) => {
      await run(service.start(runCommand('mismatch', { driverId: 'access-driver', accessMode: 'full-access' })))
      await awaitStatus(store, run, 'run-mismatch', 'failed')
      expect(submitted).toEqual([])
      expect(await driverEventsFor(store, run, 'run-mismatch')).toContainEqual(
        expect.objectContaining({ kind: 'nativeNotice', message: expect.stringContaining('auto-accept-edits') }),
      )
    })
  })

  it('records an unconfirmed access notice when a resumed native session changes access mode', async () => {
    const submitted: string[] = []
    const session = acceptingSession('native-access', submitted)
    await withConversation({ drivers: [accessDriver(accessConnection(session))] }, async ({ store, run, service }) => {
      await run(service.start(runCommand('first', { driverId: 'access-driver' })))
      await awaitStatus(store, run, 'run-first', 'completed')
      await run(
        service.start(
          runCommand('second', {
            driverId: 'access-driver',
            accessMode: 'full-access',
            nativeSessionId: 'native-access',
          }),
        ),
      )
      await awaitStatus(store, run, 'run-second', 'completed')
      expect(await driverEventsFor(store, run, 'run-second')).toContainEqual(
        expect.objectContaining({ kind: 'nativeNotice', accessStatus: 'unconfirmed', accessMode: 'full-access' }),
      )
      expect(await driverEventsFor(store, run, 'run-first')).not.toContainEqual(
        expect.objectContaining({ accessStatus: 'unconfirmed' }),
      )
    })
  })

  it('does not record an unconfirmed notice when the agent confirms the resumed access mode', async () => {
    const submitted: string[] = []
    const session = acceptingSession('native-confirmed', submitted, { accessReport: { status: 'confirmed' } })
    await withConversation({ drivers: [accessDriver(accessConnection(session))] }, async ({ store, run, service }) => {
      await run(service.start(runCommand('first', { driverId: 'access-driver' })))
      await awaitStatus(store, run, 'run-first', 'completed')
      await run(
        service.start(
          runCommand('second', {
            driverId: 'access-driver',
            accessMode: 'full-access',
            nativeSessionId: 'native-confirmed',
          }),
        ),
      )
      await awaitStatus(store, run, 'run-second', 'completed')
      expect(await driverEventsFor(store, run, 'run-second')).not.toContainEqual(
        expect.objectContaining({ accessStatus: 'unconfirmed' }),
      )
    })
  })

  it('sizes the handoff from the target model reported context window and stores the budget on the handoff', async () => {
    const submitted: string[] = []
    const runtime = makeRuntime(
      options =>
        Effect.succeed(
          makeConnection(acceptingSession(`native-${options.connectionId}`, submitted), {
            identity: { id: options.connectionId, driverId: 'test-driver', authentication: 'authenticated' },
          }),
        ),
      {
        modelContextWindowTokens: (connectionId, modelId) =>
          connectionId === 'connection-2' && modelId === 'model-2' ? 10 : undefined,
      },
    )
    try {
      const store = await runtime.runPromise(WorkspaceStore)
      const run: RunEffect = effect => runtime.runPromise(effect)
      await setup(store, run)
      const service = await runtime.runPromise(ExecutionService)
      await run(service.start(runCommand('first')))
      await awaitStatus(store, run, 'run-first', 'completed')
      await run(service.start(runCommand('second', { connectionId: 'connection-2', modelId: 'model-2' })))
      await awaitStatus(store, run, 'run-second', 'completed')
      const page = await run(store.readConversationPage(conversation.id, 0, 100))
      expect(page.items.find(item => item.event.kind === 'contextHandoff')?.event.data).toMatchObject({
        budgetChars: 10,
        budgetSource: 'reported-context-window',
        truncated: true,
      })
      expect(submitted[1]).not.toContain('Earlier assistant answer.')
      await run(service.stopAll())
    } finally {
      await runtime.dispose()
    }
  })

  it('keeps the default handoff budget and records its source when no context window is reported', async () => {
    const submitted: string[] = []
    const runtime = makeRuntime(options =>
      Effect.succeed(
        makeConnection(acceptingSession(`native-${options.connectionId}`, submitted), {
          identity: { id: options.connectionId, driverId: 'test-driver', authentication: 'authenticated' },
        }),
      ),
    )
    try {
      const store = await runtime.runPromise(WorkspaceStore)
      const run: RunEffect = effect => runtime.runPromise(effect)
      await setup(store, run)
      const service = await runtime.runPromise(ExecutionService)
      await run(service.start(runCommand('first')))
      await awaitStatus(store, run, 'run-first', 'completed')
      await run(service.start(runCommand('second', { connectionId: 'connection-2' })))
      await awaitStatus(store, run, 'run-second', 'completed')
      const page = await run(store.readConversationPage(conversation.id, 0, 100))
      expect(page.items.find(item => item.event.kind === 'contextHandoff')?.event.data).toMatchObject({
        budgetChars: 131072,
        budgetSource: 'default',
      })
      await run(service.stopAll())
    } finally {
      await runtime.dispose()
    }
  })

  it('records the handoff source as unavailable when its harness connection no longer resolves', async () => {
    const submitted: string[] = []
    let sourceRemoved = false
    const resolver = fakeResolverLayer(
      HarnessConnectionResolver.of({
        resolve: connectionId =>
          sourceRemoved && connectionId === 'connection-1'
            ? Effect.fail(
                new HarnessConnectionResolutionError({ code: 'not-found', message: 'Connection was removed.' }),
              )
            : Effect.succeed({ connectionId }),
      }),
    )
    const runtime = makeRuntime(
      options =>
        Effect.succeed(
          makeConnection(acceptingSession(`native-${options.connectionId}`, submitted), {
            identity: { id: options.connectionId, driverId: 'test-driver', authentication: 'authenticated' },
          }),
        ),
      {},
      undefined,
      [],
      resolver,
    )
    try {
      const store = await runtime.runPromise(WorkspaceStore)
      const run: RunEffect = effect => runtime.runPromise(effect)
      await setup(store, run)
      const service = await runtime.runPromise(ExecutionService)
      await run(service.start(runCommand('first')))
      await awaitStatus(store, run, 'run-first', 'completed')
      sourceRemoved = true
      await run(service.start(runCommand('second', { connectionId: 'connection-2' })))
      await awaitStatus(store, run, 'run-second', 'completed')
      const page = await run(store.readConversationPage(conversation.id, 0, 100))
      expect(page.items.find(item => item.event.kind === 'contextHandoff')?.event.data).toMatchObject({
        sourceConnectionStatus: 'unavailable',
        targetConnectionId: 'connection-2',
      })
      expect(submitted[1]).toContain('Earlier assistant answer.')
      await run(service.stopAll())
    } finally {
      await runtime.dispose()
    }
  })
})
