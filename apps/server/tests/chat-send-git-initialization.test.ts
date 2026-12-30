import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem'
import * as NodePath from '@effect/platform-node/NodePath'
import { ChatMessageService } from '@watchtower/core/application/commands/chat-message-service'
import type { DelegationCallerScope } from '@watchtower/core/application/commands/delegation-service'
import { ExecutionService } from '@watchtower/core/application/commands/execution-service'
import { WorkspaceProjects, WorkspaceProjectsLive } from '@watchtower/core/application/commands/workspace-projects'
import { makeOutboxDispatcher, type OutboxDispatcher } from '@watchtower/core/application/execution/outbox-dispatcher'
import { AgentDriver, type AgentDriverSession } from '@watchtower/core/ports/agent-driver'
import { AgentDriverRegistry } from '@watchtower/core/ports/agent-driver-registry'
import { CheckoutResolver } from '@watchtower/core/ports/checkout-resolver'
import { HarnessConnectionResolver } from '@watchtower/core/ports/harness-connections'
import { ProjectProvisioner, ProjectSetupError } from '@watchtower/core/ports/project-provisioner'
import { WorkspaceStore } from '@watchtower/core/ports/workspace-store'
import { harnessInstallationGateLayer } from '@watchtower/infrastructure/agent-harnesses/maintenance/installation-gate'
import { IdGeneratorLive } from '@watchtower/infrastructure/platform/id-generator-live'
import { WorkspaceStoreLive } from '@watchtower/infrastructure/sqlite/workspace/workspace-store'
import { chatMessageBody } from '@watchtower/shared/chat-message-text'
import type { AgentCapabilities, AgentDriverEvent } from '@watchtower/shared/schemas/execution'
import { type BeginRunCommand, GIT_INITIALIZATION_BLOCKS_AGENT_RUN } from '@watchtower/shared/schemas/workspace-store'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Context from 'effect/Context'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Fiber from 'effect/Fiber'
import * as Layer from 'effect/Layer'
import * as Queue from 'effect/Queue'
import * as Stream from 'effect/Stream'

import { OUTBOX_WRITES, withWriteSignal } from '../src/workspace/outbox-signal.js'

const ts = '2026-12-01T10:00:00Z'
const callerProject = {
  id: 'p-caller' as never,
  name: 'Caller project',
  repositoryIdentity: 'repo:caller',
  createdAt: ts,
  updatedAt: ts,
}
const callerCheckout = { id: 'co-caller' as never, kind: 'main' as const, path: 'C:/caller', createdAt: ts }
const plainProject = { id: 'p-plain' as never, name: 'Plain project', createdAt: ts, updatedAt: ts }
const plainCheckout = { id: 'co-plain' as never, kind: 'directory' as const, path: 'C:/plain', createdAt: ts }

const runIn = (taskId: string, runId: string, checkoutId: BeginRunCommand['checkoutId'], prompt: string) =>
  ({
    commandId: `cmd-${runId}`,
    issuedAt: ts,
    runId: runId as never,
    taskId: taskId as never,
    conversationId: `c-${taskId}` as never,
    checkoutId,
    provisionalAgentSessionId: `session-${runId}`,
    generation: 1,
    driverId: 'test-driver',
    connectionId: 'connection-1',
    accessMode: 'auto',
    prompt,
  }) satisfies BeginRunCommand

const callerRun = runIn('t-caller', 'run-caller', callerCheckout.id, 'Coordinate the release')
const caller: DelegationCallerScope = {
  projectId: callerProject.id,
  taskId: callerRun.taskId,
  conversationId: callerRun.conversationId,
  runId: callerRun.runId,
  accessMode: 'auto',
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

/** Every Run but the caller's completes as soon as it is submitted. */
const openWorkspace = Effect.fnUntraced(function* (filename: string, ownerEpoch = 7) {
  const releaseCaller = yield* Deferred.make<undefined>()
  const initializing = yield* Deferred.make<undefined>()
  const gitOutcome = yield* Deferred.make<undefined, ProjectSetupError>()
  const submitted = yield* Queue.unbounded<string>()
  const finished = yield* Queue.unbounded<string>()
  const outboxRef: { current?: OutboxDispatcher } = {}
  let gitReady = false

  const sessionFor = (runId: string, nativeSessionId = `native-${runId}`): AgentDriverSession => {
    const done = Deferred.makeUnsafe<undefined>()
    return {
      identity: { nativeSessionId, generation: 1 },
      capabilities,
      submit: input =>
        Effect.gen(function* () {
          if (runId !== callerRun.runId) {
            yield* Queue.offer(submitted, input.messages.map(message => message.content).join('\n'))
            yield* Deferred.succeed(done, undefined)
          }
          return { nativeSessionId, nativeTurnId: `turn-${runId}`, generation: 1 }
        }),
      events: () =>
        Stream.concat(
          Stream.fromIterable<AgentDriverEvent>([{ kind: 'turnStarted' }]),
          Stream.fromEffect(Deferred.await(runId === callerRun.runId ? releaseCaller : done)).pipe(
            Stream.map((): AgentDriverEvent => ({ kind: 'turnCompleted' })),
          ),
        ),
      interrupt: () => Effect.succeed({ acknowledged: true, termination: 'stillRunning' as const }),
      steer: () => Effect.succeed({ outcome: 'accepted' as const }),
      respond: () => Effect.succeed({ outcome: 'accepted' as const }),
      reconcile: () => Stream.empty,
    }
  }

  const base = Layer.mergeAll(
    Layer.effect(
      WorkspaceStore,
      Effect.map(WorkspaceStore, store =>
        withWriteSignal(
          store,
          OUTBOX_WRITES,
          Effect.suspend(() => outboxRef.current?.wake ?? Effect.void),
        ),
      ),
    ).pipe(Layer.provide(WorkspaceStoreLive({ filename }))),
    Layer.succeed(
      AgentDriverRegistry,
      AgentDriverRegistry.fromDrivers([
        AgentDriver.of({
          driverId: 'test-driver',
          accessModes: ['approval-required', 'auto-accept-edits', 'auto'],
          connect: () =>
            Effect.succeed({
              identity: { id: 'connection-1', driverId: 'test-driver', authentication: 'authenticated' },
              discover: () => Effect.succeed(capabilities),
              openSession: context => Effect.succeed(sessionFor(context.runId ?? 'unknown-run')),
              loadSession: (context, request) =>
                Effect.succeed(sessionFor(context.runId ?? 'unknown-run', request.nativeSessionId)),
              close: () => Effect.void,
            }),
        }),
      ]),
    ),
    Layer.succeed(
      HarnessConnectionResolver,
      HarnessConnectionResolver.of({ resolve: connectionId => Effect.succeed({ connectionId }) }),
    ),
    Layer.mock(CheckoutResolver)({
      resolve: path =>
        Effect.sync(() => {
          const dirty = { trackedChanges: 0, untrackedCount: 0, ignoredCount: 0 }
          return path === plainCheckout.path && !gitReady
            ? {
                canonicalPath: path,
                kind: 'directory' as const,
                repositoryIdentity: null,
                mainCheckoutPath: null,
                branch: null,
                headRevision: null,
                dirty,
              }
            : {
                canonicalPath: path,
                kind: 'main' as const,
                repositoryIdentity: path === plainCheckout.path ? 'repo:plain' : callerProject.repositoryIdentity,
                mainCheckoutPath: path,
                branch: 'main',
                headRevision: null,
                dirty,
              }
        }),
    }),
    Layer.mock(ProjectProvisioner)({
      initializeInPlace: () =>
        Deferred.succeed(initializing, undefined).pipe(
          Effect.andThen(Deferred.await(gitOutcome)),
          Effect.andThen(
            Effect.sync(() => {
              gitReady = true
            }),
          ),
        ),
    }),
    NodeFileSystem.layer,
    NodePath.layer,
    IdGeneratorLive,
    harnessInstallationGateLayer,
  )
  const execution = ExecutionService.layer({
    ownerEpoch,
    onRunFinished: claim => Queue.offer(finished, claim.taskId),
  }).pipe(Layer.provideMerge(base))
  const context = yield* Layer.build(
    Layer.mergeAll(
      ChatMessageService.layer({
        ownerEpoch,
        loadConnections: () => Effect.succeed([{ id: 'connection-1', label: 'Agent', driverId: 'test-driver' }]),
      }),
      WorkspaceProjectsLive,
    ).pipe(Layer.provideMerge(execution)),
  )
  const store = Context.get(context, WorkspaceStore)
  const service = Context.get(context, ExecutionService)
  const projects = Context.get(context, WorkspaceProjects)
  outboxRef.current = yield* makeOutboxDispatcher({
    store,
    ownerEpoch,
    handlers: {
      'followUp.pump': () => service.wakeQueuedFollowUps(),
      'delegation.wake': () => Effect.void,
      'schedule.run': () => Effect.void,
    },
  })
  yield* Effect.addFinalizer(() => Deferred.succeed(releaseCaller, undefined))

  return {
    store,
    service,
    chats: Context.get(context, ChatMessageService),
    nextPrompt: Queue.take(submitted).pipe(Effect.timeout('10 seconds')),
    nextFinished: Queue.take(finished).pipe(Effect.timeout('10 seconds')),
    unreadPrompts: Queue.size(submitted),
    gitOutcome,
    /** Resolves with the initialization still open, holding the folder. */
    startGitInitialization: Effect.gen(function* () {
      const fiber = yield* Effect.forkScoped(
        Effect.exit(projects.initializeGit({ commandId: 'initialize-plain', projectId: plainProject.id })),
      )
      yield* Deferred.await(initializing).pipe(Effect.timeout('10 seconds'))
      return fiber
    }),
  }
})
type Workspace = Effect.Success<ReturnType<typeof openWorkspace>>

const seed = Effect.fnUntraced(function* ({ store, service }: Workspace) {
  yield* store.registerProject({ project: callerProject, mainCheckout: callerCheckout })
  yield* store.registerProject({ project: plainProject, mainCheckout: plainCheckout })
  yield* store.createTask({
    task: { id: callerRun.taskId, projectId: callerProject.id, title: 'Release', description: '', createdAt: ts },
    conversation: { id: callerRun.conversationId, title: 'Release', createdAt: ts },
  })
  yield* service.start(callerRun)
})

const createPlainChat = ({ store }: Workspace, id: string) =>
  store.createTask({
    task: { id: id as never, projectId: plainProject.id, title: 'Plain chat', description: '', createdAt: ts },
    conversation: { id: `c-${id}` as never, title: 'Plain chat', createdAt: ts },
  })

const runPlainChatOnce = Effect.fnUntraced(function* (workspace: Workspace, id: string) {
  yield* createPlainChat(workspace, id)
  yield* workspace.service.start(runIn(id, `run-${id}`, plainCheckout.id, 'First turn'))
  expect(yield* workspace.nextPrompt).toBe('First turn')
  expect(yield* workspace.nextFinished).toBe(id)
})

const forkOf = Effect.fnUntraced(function* (workspace: Workspace, sourceId: string, id: string) {
  yield* runPlainChatOnce(workspace, sourceId)
  yield* workspace.store.createConversationFork({
    commandId: `fork-${id}`,
    context: 'User: First turn',
    fork: {
      id: `fork-${id}`,
      sourceTaskId: sourceId as never,
      sourceConversationId: `c-${sourceId}` as never,
      sourceRunId: `run-${sourceId}` as never,
      sourceHighWatermark: 1,
      sourceTitle: 'Plain chat',
      taskId: id as never,
      conversationId: `c-${id}` as never,
      projectId: plainProject.id,
      title: 'Forked chat',
      agent: { checkoutId: plainCheckout.id, driverId: 'test-driver', connectionId: 'connection-1' },
      contextTruncated: false,
      createdAt: ts,
    },
  })
})

const runsOf = ({ store }: Workspace, id: string) =>
  store.readTaskSnapshot(id as never, 50).pipe(Effect.map(snapshot => snapshot.runs.map(run => run.status)))

const queueOf = ({ store }: Workspace, id: string) =>
  store.listQueuedFollowUps(`c-${id}` as never).pipe(Effect.map(page => page.items))

describe('messages sent while a project initializes Git', () => {
  for (const [label, prepare] of [
    ['a chat that never ran', createPlainChat],
    ['a fork that never ran', (workspace: Workspace, id: string) => forkOf(workspace, 't-source', id)],
  ] as const)
    it.live(`refuses a chat_send to ${label} with its reason, and a retry starts it once`, () =>
      Effect.scoped(
        Effect.gen(function* () {
          const workspace = yield* openWorkspace(':memory:')
          yield* seed(workspace)
          yield* prepare(workspace, 't-new')
          const git = yield* workspace.startGitInitialization
          const send = workspace.chats.send(caller, {
            chat: 't-new',
            message: 'Write the changelog.',
            mode: 'auto',
            clientRequestId: 'changelog',
          })

          expect(yield* Effect.flip(send)).toMatchObject({
            code: 'unavailable',
            message: `The message could not be delivered: ${GIT_INITIALIZATION_BLOCKS_AGENT_RUN} Try again later.`,
          })
          expect(yield* queueOf(workspace, 't-new')).toEqual([])
          expect(yield* runsOf(workspace, 't-new')).toEqual([])

          yield* Deferred.succeed(workspace.gitOutcome, undefined)
          expect((yield* Fiber.join(git))._tag).toBe('Success')
          expect(yield* send).toMatchObject({ delivery: 'started' })
          expect(chatMessageBody(yield* workspace.nextPrompt)).toBe('Write the changelog.')
          expect(yield* workspace.nextFinished).toBe('t-new')
          expect(yield* send).toMatchObject({ delivery: 'started' })
          expect(yield* runsOf(workspace, 't-new')).toEqual(['completed'])
          expect(yield* workspace.unreadPrompts).toBe(0)
        }),
      ),
    )

  for (const [label, end] of [
    ['succeeds', (workspace: Workspace) => Deferred.succeed(workspace.gitOutcome, undefined)],
    ['fails', (workspace: Workspace) => Deferred.fail(workspace.gitOutcome, ProjectSetupError.of('init-failed'))],
    ['is cancelled', (_: Workspace, git: Fiber.Fiber<unknown, unknown>) => Fiber.interrupt(git)],
  ] as const)
    it.live(`runs the messages queued in an idle chat once and in order when initialization ${label}`, () =>
      Effect.scoped(
        Effect.gen(function* () {
          const workspace = yield* openWorkspace(':memory:')
          yield* seed(workspace)
          yield* runPlainChatOnce(workspace, 't-idle')
          const git = yield* workspace.startGitInitialization

          for (const message of ['One', 'Two'])
            expect(yield* workspace.chats.send(caller, { chat: 't-idle', message, mode: 'auto' })).toMatchObject({
              delivery: 'queued',
            })
          expect((yield* queueOf(workspace, 't-idle')).map(item => item.held)).toEqual([false, false])

          yield* end(workspace, git)
          expect(chatMessageBody(yield* workspace.nextPrompt)).toBe('One')
          expect(chatMessageBody(yield* workspace.nextPrompt)).toBe('Two')
          yield* workspace.nextFinished
          yield* workspace.nextFinished
          expect(yield* queueOf(workspace, 't-idle')).toEqual([])
          expect(yield* runsOf(workspace, 't-idle')).toEqual(['completed', 'completed', 'completed'])
          expect(yield* workspace.unreadPrompts).toBe(0)
        }),
      ),
    )

  it.live('refuses a chat_open and a user send with their reason, and a retry starts each once', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const workspace = yield* openWorkspace(':memory:')
        yield* seed(workspace)
        yield* createPlainChat(workspace, 't-user')
        const git = yield* workspace.startGitInitialization
        const userSend = workspace.service.start(runIn('t-user', 'run-user', plainCheckout.id, 'From the composer'))
        const open = workspace.chats.open(caller, {
          message: 'Write the docs.',
          project: plainProject.id,
          clientRequestId: 'docs',
        })

        expect(yield* Effect.flip(userSend)).toMatchObject({ message: GIT_INITIALIZATION_BLOCKS_AGENT_RUN })
        expect(yield* Effect.flip(open)).toMatchObject({
          code: 'unavailable',
          message: expect.stringContaining(GIT_INITIALIZATION_BLOCKS_AGENT_RUN) as string,
        })

        yield* Deferred.succeed(workspace.gitOutcome, undefined)
        yield* Fiber.join(git)
        yield* userSend
        expect(yield* workspace.nextPrompt).toBe('From the composer')
        expect(yield* workspace.nextFinished).toBe('t-user')
        const opened = yield* open
        expect(opened).toMatchObject({ delivery: 'existing' })
        expect(yield* workspace.nextPrompt).toContain('Write the docs.')
        expect(yield* workspace.nextFinished).toBe(opened.chat)
        yield* userSend
        yield* open
        expect(yield* runsOf(workspace, 't-user')).toEqual(['completed'])
        expect(yield* runsOf(workspace, opened.chat)).toEqual(['completed'])
        expect(yield* workspace.unreadPrompts).toBe(0)
      }),
    ),
  )

  it.live('runs a queued message after a restart that cut initialization short', () =>
    Effect.gen(function* () {
      const directory = yield* Effect.acquireRelease(
        Effect.sync(() => mkdtempSync(join(tmpdir(), 'watchtower-git-initialization-'))),
        path => Effect.sync(() => rmSync(path, { recursive: true, force: true })),
      )
      const filename = join(directory, 'workspace.db')
      yield* Effect.scoped(
        Effect.gen(function* () {
          const workspace = yield* openWorkspace(filename)
          yield* seed(workspace)
          yield* runPlainChatOnce(workspace, 't-idle')
          // Never released: the process ends while it holds the folder.
          yield* workspace.store.reserveGitInitialization(plainCheckout.path, 'cut-short')
          yield* workspace.chats.send(caller, { chat: 't-idle', message: 'After restart', mode: 'auto' })
        }),
      )
      yield* Effect.scoped(
        Effect.gen(function* () {
          const workspace = yield* openWorkspace(filename, 8)
          expect(yield* queueOf(workspace, 't-idle')).toHaveLength(1)
          yield* workspace.service.wakeQueuedFollowUps()
          expect(chatMessageBody(yield* workspace.nextPrompt)).toBe('After restart')
          yield* workspace.nextFinished
          expect(yield* runsOf(workspace, 't-idle')).toEqual(['completed', 'completed'])
        }),
      )
    }),
  )
})
