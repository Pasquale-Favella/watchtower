import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem'
import * as NodePath from '@effect/platform-node/NodePath'
import { ChatMessageService } from '@watchtower/core/application/commands/chat-message-service'
import {
  WorkspaceConversationForks,
  WorkspaceConversationForksLive,
} from '@watchtower/core/application/commands/conversation-forks'
import type { DelegationCallerScope } from '@watchtower/core/application/commands/delegation-service'
import { ExecutionService, ExecutionServiceError } from '@watchtower/core/application/commands/execution-service'
import { SCRATCH_PROJECT_ID, SCRATCH_ROOT_CHECKOUT_ID } from '@watchtower/core/application/commands/scratch-checkouts'
import { AgentDriver, type AgentDriverSession } from '@watchtower/core/ports/agent-driver'
import { AgentDriverRegistry } from '@watchtower/core/ports/agent-driver-registry'
import { CheckoutResolver } from '@watchtower/core/ports/checkout-resolver'
import { HarnessConnectionResolver } from '@watchtower/core/ports/harness-connections'
import { WorkspaceStore } from '@watchtower/core/ports/workspace-store'
import { sanitizeOperationalRecord } from '@watchtower/shared/logging'
import type { AgentCapabilities, AgentDriverEvent } from '@watchtower/shared/schemas/execution'
import {
  type BeginRunCommand,
  type DispatchClaim,
  WorkspaceStoreError,
} from '@watchtower/shared/schemas/workspace-store'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Context from 'effect/Context'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Queue from 'effect/Queue'
import * as Stream from 'effect/Stream'

import { harnessInstallationGateLayer } from '../src/agent-harnesses/maintenance/installation-gate.js'
import { operationalLogLoggerLayerWithSink } from '../src/logging/operational-log.js'
import { IdGeneratorLive } from '../src/platform/id-generator-live.js'
import { WorkspaceStoreLive } from '../src/sqlite/workspace/workspace-store.js'

const ts = '2026-12-01T10:00:00Z'
const openerCommand: BeginRunCommand = {
  commandId: 'cmd-opener',
  issuedAt: ts,
  runId: 'run-opener' as never,
  taskId: 't-opener' as never,
  conversationId: 'c-opener' as never,
  checkoutId: SCRATCH_ROOT_CHECKOUT_ID,
  provisionalAgentSessionId: 'session-opener',
  generation: 1,
  driverId: 'test-driver',
  connectionId: 'connection-1',
  prompt: 'Work',
}
const opener: DelegationCallerScope = {
  projectId: SCRATCH_PROJECT_ID,
  taskId: openerCommand.taskId,
  conversationId: openerCommand.conversationId,
  runId: openerCommand.runId,
  accessMode: 'approval-required',
}
const connections = [{ id: 'connection-1', label: 'Agent', driverId: 'test-driver' }]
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

/** The opener's turn stays open until the fixture closes; every other turn completes at once. */
const makeFixture = Effect.gen(function* () {
  const root = yield* Effect.acquireRelease(
    Effect.sync(() => {
      const directory = join(realpathSync.native(mkdtempSync(join(tmpdir(), 'watchtower-open-'))), 'scratch')
      mkdirSync(directory)
      return directory
    }),
    directory => Effect.sync(() => rmSync(dirname(directory), { recursive: true, force: true })),
  )
  const openerSubmitted = yield* Deferred.make<string>()
  const releaseOpener = yield* Deferred.make<undefined>()
  const finished = yield* Queue.unbounded<DispatchClaim>()
  const logs: Array<Record<string, unknown>> = []
  const refusing: { error?: WorkspaceStoreError | ExecutionServiceError | undefined } = {}

  const sessionFor = (runId: string, workspacePath: string): AgentDriverSession => {
    const nativeSessionId = `native-${runId}`
    const submitted = Deferred.makeUnsafe<undefined>()
    const isOpener = runId === openerCommand.runId
    const events = Stream.concat(
      Stream.fromIterable<AgentDriverEvent>([{ kind: 'turnStarted' }]),
      Stream.fromEffect(
        (isOpener ? Deferred.await(releaseOpener) : Effect.void).pipe(
          Effect.as<AgentDriverEvent>({ kind: 'turnCompleted' }),
        ),
      ),
    )
    return {
      identity: { nativeSessionId, generation: 1 },
      capabilities,
      submit: () =>
        Deferred.succeed(submitted, undefined).pipe(
          Effect.andThen(isOpener ? Deferred.succeed(openerSubmitted, workspacePath) : Effect.void),
          Effect.as({ nativeSessionId, nativeTurnId: `turn-${runId}`, generation: 1 }),
        ),
      events: () => Stream.fromEffect(Deferred.await(submitted)).pipe(Stream.flatMap(() => events)),
      interrupt: () => Effect.succeed({ acknowledged: true, termination: 'stillRunning' as const }),
      steer: () => Effect.succeed({ outcome: 'accepted' as const }),
      respond: () => Effect.succeed({ outcome: 'accepted' as const }),
      reconcile: () => Stream.empty,
    }
  }
  const base = Layer.mergeAll(
    WorkspaceStoreLive({ filename: ':memory:' }),
    Layer.succeed(
      AgentDriverRegistry,
      AgentDriverRegistry.fromDrivers([
        AgentDriver.of({
          driverId: 'test-driver',
          connect: () =>
            Effect.succeed({
              identity: { id: 'connection-1', driverId: 'test-driver', authentication: 'authenticated' },
              discover: () => Effect.succeed(capabilities),
              openSession: context => Effect.sync(() => sessionFor(context.runId ?? '', context.workspacePath)),
              loadSession: (context, request) =>
                Effect.sync(() => ({
                  ...sessionFor(context.runId ?? '', context.workspacePath),
                  identity: { nativeSessionId: request.nativeSessionId, generation: 1 },
                  submit: () => Effect.die('No turn here resumes a native session'),
                })),
              close: () => Effect.void,
            }),
        }),
      ]),
    ),
    Layer.succeed(
      HarnessConnectionResolver,
      HarnessConnectionResolver.of({ resolve: connectionId => Effect.succeed({ connectionId }) }),
    ),
    Layer.succeed(
      CheckoutResolver,
      CheckoutResolver.of({
        resolve: path =>
          Effect.succeed({
            canonicalPath: path,
            kind: 'directory',
            repositoryIdentity: null,
            mainCheckoutPath: null,
            branch: null,
            headRevision: null,
            dirty: { trackedChanges: 0, untrackedCount: 0, ignoredCount: 0 },
          }),
        createIsolatedWorktree: () => Effect.die('Unexpected worktree creation'),
        removeWorktree: () => Effect.die('Unexpected worktree removal'),
      }),
    ),
    NodeFileSystem.layer,
    NodePath.layer,
    IdGeneratorLive,
    harnessInstallationGateLayer,
  )
  const execution = ExecutionService.layer({
    ownerEpoch: 7,
    onRunFinished: claim => Queue.offer(finished, claim),
  }).pipe(Layer.provideMerge(base))
  const refusable = Layer.effect(
    ExecutionService,
    Effect.map(ExecutionService, service =>
      ExecutionService.of({
        ...service,
        start: (...input) =>
          Effect.suspend(() => (refusing.error ? Effect.fail(refusing.error) : service.start(...input))),
      }),
    ),
  ).pipe(Layer.provideMerge(execution))
  const context = yield* Layer.build(
    Layer.merge(
      ChatMessageService.layer({ ownerEpoch: 7, loadConnections: () => Effect.succeed(connections) }),
      WorkspaceConversationForksLive,
    ).pipe(Layer.provideMerge(refusable)),
  )
  const store = Context.get(context, WorkspaceStore)
  const service = Context.get(context, ExecutionService)
  yield* Effect.addFinalizer(() =>
    Deferred.succeed(releaseOpener, undefined).pipe(Effect.andThen(service.stopAll()), Effect.ignore),
  )

  yield* store.registerProject({
    project: { id: SCRATCH_PROJECT_ID, name: 'No project', isScratch: true, createdAt: ts, updatedAt: ts },
    mainCheckout: { id: SCRATCH_ROOT_CHECKOUT_ID, kind: 'directory', path: root, createdAt: ts },
  })
  yield* store.createTask({
    task: { id: openerCommand.taskId, projectId: SCRATCH_PROJECT_ID, title: 'Opener', description: '', createdAt: ts },
    conversation: { id: openerCommand.conversationId, title: 'Opener', createdAt: ts },
  })
  yield* service.start(openerCommand)
  const openerFolder = yield* Deferred.await(openerSubmitted).pipe(Effect.timeout('5 seconds'))
  expect(dirname(openerFolder)).toBe(root)

  return {
    store,
    service,
    chats: Context.get(context, ChatMessageService),
    forks: Context.get(context, WorkspaceConversationForks),
    openerFolder,
    refusing,
    logs,
    logLayer: operationalLogLoggerLayerWithSink(
      {
        emit: (level, event, fields, origin) =>
          logs.push({ level, ...sanitizeOperationalRecord(event, fields, origin) }),
      },
      'main',
    ),
    nextFinished: Queue.take(finished).pipe(Effect.timeout('10 seconds')),
  }
})

describe('chats opened by an agent in No project', () => {
  it.live(
    'runs the opened chat and its later turns in the folder of its opener',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { chats, service, nextFinished, openerFolder } = yield* makeFixture
          const opened = yield* chats.open(opener, { message: 'Compare the two drafts.' })
          expect(opened).toMatchObject({ delivery: 'started', project: 'No project' })
          expect(yield* nextFinished).toMatchObject({ taskId: opened.chat, workspacePath: openerFolder })

          yield* service.start({
            ...openerCommand,
            commandId: 'cmd-user',
            runId: 'run-user' as never,
            provisionalAgentSessionId: 'session-user',
            taskId: opened.chat,
            conversationId: opened.conversation,
          })
          expect(yield* nextFinished).toMatchObject({ runId: 'run-user', workspacePath: openerFolder })
        }),
      ),
    30_000,
  )

  it.live(
    'tells the agent why a first run was refused and logs its code',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { chats, refusing, logs, logLayer, nextFinished, openerFolder } = yield* makeFixture
          const refused = <A, E extends { readonly code: string; readonly message: string }>(
            effect: Effect.Effect<A, E>,
          ) =>
            effect.pipe(
              Effect.flip,
              Effect.map(({ code, message }) => ({ code, message })),
              Effect.provide(logLayer),
            )

          refusing.error = new WorkspaceStoreError({ code: 'membership-conflict', message: 'internal C:/secret run-1' })
          const permanent = yield* refused(chats.open(opener, { message: 'Compare the drafts.' }))
          expect(permanent.code).toBe('unavailable')
          expect(permanent.message).toContain(
            'was opened, but its first run could not start: the chat is archived or may not run in its folder.',
          )
          expect(permanent.message).toContain('Do not retry')
          expect(permanent.message).not.toMatch(/user can send|secret|run-1/)
          expect(logs).toContainEqual(
            expect.objectContaining({
              level: 'warn',
              event: 'chat.first-run.refused',
              op: 'chat_open',
              code: 'membership-conflict',
            }),
          )

          refusing.error = new WorkspaceStoreError({ code: 'worker-overloaded', message: 'busy' })
          const withoutId = yield* refused(chats.open(opener, { message: 'Compare again.' }))
          expect(withoutId.message).toContain('The user can send its first message from that chat.')
          const request = { message: 'Compare once more.', clientRequestId: 'again' }
          const withId = yield* refused(chats.open(opener, request))
          expect(withId.message).toContain('Call chat_open again with the same clientRequestId to retry.')

          const listed = yield* chats.list(opener, { search: 'Compare again', limit: 1 })
          const chat = listed.items[0]?.chat ?? ''
          refusing.error = new ExecutionServiceError({ reason: 'scratch-inside-git', message: 'C:/secret' })
          expect(yield* refused(chats.send(opener, { chat, message: 'Start.', mode: 'auto' }))).toEqual({
            code: 'unavailable',
            message:
              'The message could not be delivered: chats without a project are off because the Watchtower data folder is inside a Git repository. Do not retry; tell the user.',
          })
          expect(logs).toContainEqual(
            expect.objectContaining({ level: 'warn', op: 'chat_send', code: 'scratch-inside-git' }),
          )

          refusing.error = undefined
          const retried = yield* chats.open(opener, request)
          expect(yield* nextFinished).toMatchObject({ taskId: retried.chat, workspacePath: openerFolder })
          const sent = yield* chats.send(opener, { chat, message: 'Start.', mode: 'auto' })
          expect(sent.delivery).toBe('started')
          expect(yield* nextFinished).toMatchObject({ taskId: chat, workspacePath: openerFolder })
        }),
      ),
    30_000,
  )
})

describe('forks of chats in No project', () => {
  it.live(
    'runs a fork, and a fork of it, in the folder of the source chat',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { store, chats, forks, service, nextFinished, openerFolder } = yield* makeFixture
          const userTurn = (taskId: string, conversationId: string) =>
            service
              .start({
                ...openerCommand,
                commandId: `cmd-${taskId}`,
                runId: `run-${taskId}` as never,
                provisionalAgentSessionId: `session-${taskId}`,
                taskId: taskId as never,
                conversationId: conversationId as never,
              })
              .pipe(Effect.andThen(nextFinished))
          const forkOf = (turn: DispatchClaim) =>
            forks.create({
              commandId: `fork-${turn.runId}`,
              sourceTaskId: turn.taskId,
              sourceConversationId: turn.conversationId,
              throughRunId: turn.runId,
            })

          yield* store.createTask({
            task: { id: 't-own' as never, projectId: SCRATCH_PROJECT_ID, title: 'Own', description: '', createdAt: ts },
            conversation: { id: 'c-own' as never, title: 'Own', createdAt: ts },
          })
          const own = yield* userTurn('t-own', 'c-own')
          expect(own.workspacePath).not.toBe(openerFolder)
          const fork = yield* forkOf(own)
          yield* store.setTaskArchived({
            commandId: 'archive-own',
            taskId: own.taskId,
            archived: true,
            updatedAt: ts,
          })
          const forked = yield* userTurn(fork.taskId, fork.conversationId)
          expect(forked).toMatchObject({ taskId: fork.taskId, workspacePath: own.workspacePath })
          const nested = yield* forkOf(forked)
          expect(yield* userTurn(nested.taskId, nested.conversationId)).toMatchObject({
            taskId: nested.taskId,
            workspacePath: own.workspacePath,
          })

          yield* chats.open(opener, { message: 'Compare the two drafts.' })
          const ofOpened = yield* forkOf(yield* nextFinished)
          expect(yield* userTurn(ofOpened.taskId, ofOpened.conversationId)).toMatchObject({
            taskId: ofOpened.taskId,
            workspacePath: openerFolder,
          })
        }),
      ),
    30_000,
  )
})
