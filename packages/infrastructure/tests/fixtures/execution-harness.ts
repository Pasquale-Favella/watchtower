import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem'
import * as NodePath from '@effect/platform-node/NodePath'
import type { DelegationCallerScope } from '@watchtower/core/application/commands/delegation-service'
import { DirectorService } from '@watchtower/core/application/commands/director-service'
import { ExecutionService } from '@watchtower/core/application/commands/execution-service'
import { AgentDriver, type AgentDriverSession, ProtocolError } from '@watchtower/core/ports/agent-driver'
import { AgentDriverRegistry } from '@watchtower/core/ports/agent-driver-registry'
import { CheckoutResolver } from '@watchtower/core/ports/checkout-resolver'
import { HarnessConnectionResolver } from '@watchtower/core/ports/harness-connections'
import { WorkspaceStore } from '@watchtower/core/ports/workspace-store'
import type { DirectorSettings } from '@watchtower/shared/schemas/director'
import { DEFAULT_DIRECTOR_SETTINGS } from '@watchtower/shared/schemas/director'
import type { AgentCapabilities, AgentDriverEvent } from '@watchtower/shared/schemas/execution'
import { expect } from '@watchtower/test-support/effect'
import * as Context from 'effect/Context'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Queue from 'effect/Queue'
import * as Stream from 'effect/Stream'
import * as TestClock from 'effect/testing/TestClock'

import { harnessInstallationGateLayer } from '../../src/agent-harnesses/maintenance/installation-gate.js'
import { IdGeneratorLive } from '../../src/platform/id-generator-live.js'
import { WorkspaceStoreLive } from '../../src/sqlite/workspace/workspace-store.js'

export const AGENT = { id: 'connection-1', driverId: 'driver-1' }
export const OTHER_CONNECTION = 'connection-2'
const home = { projectId: 'workspace-director-project' as never, checkoutId: 'workspace-director-checkout' as never }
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
export const learning: DirectorSettings = {
  ...DEFAULT_DIRECTOR_SETTINGS,
  mode: 'learning',
  projectIds: ['p-1' as never],
  agent: { connectionId: AGENT.id, driverId: AGENT.driverId, modelId: null, modeId: null },
}

export const harness = Effect.gen(function* () {
  yield* TestClock.setTime(Date.parse('2026-12-30T10:00:00Z'))
  const submitted = yield* Queue.unbounded<{ readonly runId: string; readonly prompt: string }>()
  const finished = yield* Queue.unbounded<string>()
  const loaded: Array<string> = []
  const scripts = new Map<string, Queue.Queue<AgentDriverEvent>>()
  const scriptOf = (runId: string) =>
    Effect.gen(function* () {
      const existing = scripts.get(runId)
      if (existing) return existing
      const created = yield* Queue.unbounded<AgentDriverEvent>()
      scripts.set(runId, created)
      return created
    })
  const sessionFor = (runId: string, nativeSessionId = `native-${runId}`): AgentDriverSession => ({
    identity: { nativeSessionId, generation: 1 },
    capabilities,
    submit: input =>
      Effect.gen(function* () {
        yield* Queue.offer(yield* scriptOf(runId), { kind: 'turnStarted' })
        yield* Queue.offer(submitted, { runId, prompt: input.messages.map(message => message.content).join('\n') })
        return { nativeSessionId, nativeTurnId: `turn-${runId}`, generation: 1 }
      }),
    events: () => Stream.unwrap(Effect.map(scriptOf(runId), script => Stream.fromQueue(script))),
    interrupt: () => Effect.succeed({ acknowledged: true, termination: 'stillRunning' as const }),
    steer: () => Effect.succeed({ outcome: 'accepted' as const }),
    respond: () => Effect.succeed({ outcome: 'accepted' as const }),
    reconcile: () => Stream.empty,
  })
  let sessionsLost = false
  const driver = AgentDriver.of({
    driverId: AGENT.driverId,
    connect: ({ connectionId }) =>
      Effect.succeed({
        identity: { id: connectionId, driverId: AGENT.driverId, authentication: 'authenticated' },
        discover: () => Effect.succeed(capabilities),
        openSession: context => Effect.succeed(sessionFor(context.runId ?? 'unknown')),
        loadSession: (context, request) =>
          Effect.suspend(() => {
            loaded.push(request.nativeSessionId)
            return sessionsLost
              ? Effect.fail(new ProtocolError({ driver: AGENT.driverId, operation: 'loadSession' }))
              : Effect.succeed(sessionFor(context.runId ?? 'unknown', request.nativeSessionId))
          }),
        close: () => Effect.void,
      }),
  })
  const base = Layer.mergeAll(
    WorkspaceStoreLive({ filename: ':memory:' }),
    Layer.succeed(AgentDriverRegistry, AgentDriverRegistry.fromDrivers([driver])),
    Layer.succeed(
      HarnessConnectionResolver,
      HarnessConnectionResolver.of({ resolve: connectionId => Effect.succeed({ connectionId }) }),
    ),
    Layer.succeed(
      CheckoutResolver,
      CheckoutResolver.of({
        resolve: path => Effect.succeed({ canonicalPath: path, kind: 'directory' } as never),
        createIsolatedWorktree: () => Effect.die('Unexpected worktree creation'),
        removeWorktree: () => Effect.die('Unexpected worktree removal'),
      }),
    ),
    NodeFileSystem.layer,
    NodePath.layer,
    IdGeneratorLive,
    harnessInstallationGateLayer,
  )
  const ts = DateTime.formatIso(yield* DateTime.now)
  const prepareHome = Effect.gen(function* () {
    const store = yield* WorkspaceStore
    yield* store.registerProject({
      project: { id: home.projectId, name: 'Director', isDirector: true, createdAt: ts, updatedAt: ts },
      mainCheckout: { id: home.checkoutId, kind: 'directory', path: 'C:/director', createdAt: ts },
    })
    return home
  })
  const context = yield* Layer.build(
    Layer.unwrap(
      Effect.map(WorkspaceStore, store =>
        DirectorService.layer({
          timeZone: () => 'Europe/Rome',
          loadConnections: () =>
            Effect.succeed([
              { id: AGENT.id, label: 'Claude Code', driverId: AGENT.driverId },
              { id: OTHER_CONNECTION, label: 'Codex', driverId: AGENT.driverId },
            ]),
          prepareHome: prepareHome.pipe(Effect.provideService(WorkspaceStore, store)),
        }),
      ),
    ).pipe(
      Layer.provideMerge(
        ExecutionService.layer({
          ownerEpoch: 7,
          onRunFinished: claim => Effect.asVoid(Queue.offer(finished, claim.runId)),
        }),
      ),
      Layer.provideMerge(base),
    ),
  )
  const store = Context.get(context, WorkspaceStore)
  const execution = Context.get(context, ExecutionService)
  const director = Context.get(context, DirectorService)

  yield* store.registerProject({
    project: { id: 'p-1' as never, name: 'Storefront', createdAt: ts, updatedAt: ts },
    mainCheckout: { id: 'co-1' as never, kind: 'directory', path: 'C:/one', createdAt: ts },
  })
  const nextSubmitted = Queue.take(submitted)
  /** The tool calls keep the text events apart: consecutive ones are stored as one. */
  const work = (runId: string, steps: number) =>
    Effect.flatMap(scriptOf(runId), script =>
      Queue.offerAll(
        script,
        Array.from({ length: steps }, (_, step) => [
          { kind: 'textDelta' as const, text: `${step} ` },
          { kind: 'toolStarted' as const, toolCallId: `tool-${step}`, name: 'Read' },
        ]).flat(),
      ),
    )
  const complete = (runId: string, answer: string) =>
    Effect.gen(function* () {
      yield* Queue.offerAll(yield* scriptOf(runId), [{ kind: 'textDelta', text: answer }, { kind: 'turnCompleted' }])
      while ((yield* Queue.take(finished)) !== runId);
    })
  const start = (input: {
    readonly run: string
    readonly task: string
    readonly conversation: string
    readonly checkout: string
    readonly prompt: string
    readonly connection?: string
  }) =>
    Effect.flatMap(Effect.map(DateTime.now, DateTime.formatIso), issuedAt =>
      execution.start({
        commandId: `cmd-${input.run}`,
        issuedAt,
        runId: input.run as never,
        taskId: input.task as never,
        conversationId: input.conversation as never,
        checkoutId: input.checkout as never,
        provisionalAgentSessionId: `session-${input.run}`,
        generation: 1,
        driverId: AGENT.driverId,
        connectionId: input.connection ?? AGENT.id,
        prompt: input.prompt,
        accessMode: 'approval-required',
      }),
    )
  const fail = (runId: string) =>
    Effect.gen(function* () {
      yield* Queue.offer(yield* scriptOf(runId), { kind: 'turnFailed', message: 'Connection lost.' })
      while ((yield* Queue.take(finished)) !== runId);
    })
  /** A chat whose agent finished its turn with `answer`. */
  const stoppedChat = (id: string, answer: string) =>
    Effect.gen(function* () {
      yield* store.createTask({
        task: {
          id: `t-${id}` as never,
          projectId: 'p-1' as never,
          title: `Chat ${id}`,
          description: '',
          createdAt: ts,
        },
        conversation: { id: `c-${id}` as never, title: `Chat ${id}`, createdAt: ts },
      })
      yield* start({ run: `r-${id}`, task: `t-${id}`, conversation: `c-${id}`, checkout: 'co-1', prompt: 'Fix it' })
      yield* nextSubmitted
      yield* complete(`r-${id}`, answer)
      yield* TestClock.adjust('5 minutes')
    })
  /** The Run Director's own chat runs now, as the tools see it. */
  const callerOf = (runId: string) =>
    Effect.gen(function* () {
      const chat = yield* store.getDirectorChat()
      if (!chat) return yield* Effect.die('Director has no chat.')
      return {
        ...chat,
        projectId: home.projectId,
        runId: runId as never,
        accessMode: 'approval-required',
      } satisfies DelegationCallerScope
    })
  const check = Effect.gen(function* () {
    expect(yield* director.checkNow).toMatchObject({ _tag: 'started' })
    const run = yield* nextSubmitted
    return { ...run, caller: yield* callerOf(run.runId) }
  })
  const userTurn = (run: string, prompt: string, connection?: string) =>
    Effect.gen(function* () {
      const chat = yield* store.getDirectorChat()
      if (!chat) return yield* Effect.die('Director has no chat.')
      yield* start({
        run,
        task: chat.taskId,
        conversation: chat.conversationId,
        checkout: home.checkoutId,
        prompt,
        ...(connection ? { connection } : {}),
      })
      yield* nextSubmitted
      return yield* callerOf(run)
    })
  return {
    store,
    execution,
    director,
    nextSubmitted,
    loaded,
    loseSessions: () => {
      sessionsLost = true
    },
    work,
    start,
    complete,
    fail,
    stoppedChat,
    check,
    callerOf,
    userTurn,
  }
})
