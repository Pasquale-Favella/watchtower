import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem'
import * as NodePath from '@effect/platform-node/NodePath'
import { ChatMessageService } from '@watchtower/core/application/commands/chat-message-service'
import { type DelegationCallerScope, DelegationService } from '@watchtower/core/application/commands/delegation-service'
import { ExecutionService } from '@watchtower/core/application/commands/execution-service'
import { DelegationCoordinator } from '@watchtower/core/application/execution/delegation-coordinator'
import { makeOutboxDispatcher } from '@watchtower/core/application/execution/outbox-dispatcher'
import { AgentDriver, type AgentDriverSession } from '@watchtower/core/ports/agent-driver'
import { AgentDriverRegistry } from '@watchtower/core/ports/agent-driver-registry'
import { CheckoutResolver } from '@watchtower/core/ports/checkout-resolver'
import { HarnessConnectionResolver } from '@watchtower/core/ports/harness-connections'
import { WorkspaceStore } from '@watchtower/core/ports/workspace-store'
import { chatMessageBody } from '@watchtower/shared/chat-message-text'
import type { DelegationId } from '@watchtower/shared/schemas/delegation'
import type { AgentCapabilities, AgentDriverEvent } from '@watchtower/shared/schemas/execution'
import type { BeginRunCommand, DispatchClaim } from '@watchtower/shared/schemas/workspace-store'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Fiber from 'effect/Fiber'
import * as Layer from 'effect/Layer'
import * as Queue from 'effect/Queue'
import * as Stream from 'effect/Stream'

import { harnessInstallationGateLayer } from '../src/agent-harnesses/maintenance/installation-gate.js'
import { IdGeneratorLive } from '../src/platform/id-generator-live.js'
import { WorkspaceStoreLive } from '../src/sqlite/workspace/workspace-store.js'

/**
 * Two-way delegation (ADR 0054) over the real execution service, coordinator, outbox and SQLite store: a Delegated
 * Task reports to its parent while it works, the parent answers, and either side's harness decides whether a message
 * steers the running turn or waits for the next one.
 */

const ts = '2026-12-16T10:00:00Z'
const project = {
  id: 'project-1' as never,
  name: 'Project',
  repositoryIdentity: 'repo:one',
  createdAt: ts,
  updatedAt: ts,
}
const checkout = { id: 'checkout-1' as never, kind: 'main' as const, path: 'C:/repo', createdAt: ts }
const task = { id: 'task-parent' as never, projectId: project.id, title: 'Parent', description: '', createdAt: ts }
const conversation = { id: 'conversation-parent' as never, title: 'Parent', createdAt: ts }

const supported = { support: 'supported' as const, restrictions: [], evidence: [{ source: 'driver' as const }] }
const unsupported = { support: 'unsupported' as const, restrictions: [], evidence: [{ source: 'driver' as const }] }
const capabilitiesOf = (steer: boolean): AgentCapabilities => ({
  openSession: supported,
  loadSession: supported,
  submit: supported,
  interrupt: supported,
  steer: steer ? supported : unsupported,
  respond: supported,
  reconcile: supported,
  models: [],
  modes: [],
})

/** A connection whose harness steers a running turn, and one that only queues. */
const STEERING = { id: 'connection-steer', driverId: 'steer-driver', label: 'Steering' }
const QUEUEING = { id: 'connection-queue', driverId: 'queue-driver', label: 'Queue only' }

interface Submitted {
  readonly runId: string
  readonly prompt: string
}

/** Builds the services and drives each Run by hand: a test pushes the events of the Run it is acting for. */
const harness = Effect.gen(function* () {
  const submitted = yield* Queue.unbounded<Submitted>()
  const finished = yield* Queue.unbounded<DispatchClaim>()
  const scripts = new Map<string, Queue.Queue<AgentDriverEvent>>()
  const steers: Array<{ readonly runId: string; readonly message: string }> = []
  const lifecycle: { coordinator?: DelegationCoordinator['Service']; chats?: ChatMessageService['Service'] } = {}

  const scriptOf = (runId: string) =>
    Effect.gen(function* () {
      const existing = scripts.get(runId)
      if (existing) return existing
      const created = yield* Queue.unbounded<AgentDriverEvent>()
      scripts.set(runId, created)
      return created
    })

  const sessionFor = (runId: string, steer: boolean, nativeSessionId = `native-${runId}`): AgentDriverSession => ({
    identity: { nativeSessionId, generation: 1 },
    capabilities: capabilitiesOf(steer),
    submit: input =>
      Effect.gen(function* () {
        const prompt = input.messages.map(message => message.content).join('\n')
        yield* Queue.offer(yield* scriptOf(runId), { kind: 'turnStarted' })
        yield* Queue.offer(submitted, { runId, prompt })
        return { nativeSessionId, nativeTurnId: `turn-${runId}`, generation: 1 }
      }),
    events: () => Stream.unwrap(Effect.map(scriptOf(runId), script => Stream.fromQueue(script))),
    interrupt: () => Effect.succeed({ acknowledged: true, termination: 'stillRunning' as const }),
    steer: (steeredRunId, _turn, message) =>
      Effect.sync(() => steers.push({ runId: steeredRunId, message })).pipe(
        Effect.as({ outcome: 'accepted' as const }),
      ),
    respond: () => Effect.succeed({ outcome: 'accepted' as const }),
    reconcile: () => Stream.empty,
  })

  const driverOf = (connection: typeof STEERING, steer: boolean) =>
    AgentDriver.of({
      driverId: connection.driverId,
      connect: () =>
        Effect.succeed({
          identity: { id: connection.id, driverId: connection.driverId, authentication: 'authenticated' },
          discover: () => Effect.succeed(capabilitiesOf(steer)),
          openSession: context => Effect.succeed(sessionFor(context.runId ?? 'unknown-run', steer)),
          loadSession: (context, request) =>
            Effect.succeed(sessionFor(context.runId ?? 'unknown-run', steer, request.nativeSessionId)),
          close: () => Effect.void,
        }),
    })

  const base = Layer.mergeAll(
    WorkspaceStoreLive({ filename: ':memory:' }),
    Layer.succeed(
      AgentDriverRegistry,
      AgentDriverRegistry.fromDrivers([driverOf(STEERING, true), driverOf(QUEUEING, false)]),
    ),
    Layer.succeed(
      HarnessConnectionResolver,
      HarnessConnectionResolver.of({ resolve: connectionId => Effect.succeed({ connectionId }) }),
    ),
    Layer.succeed(
      CheckoutResolver,
      CheckoutResolver.of({
        resolve: () =>
          Effect.succeed({
            canonicalPath: checkout.path,
            kind: 'main',
            repositoryIdentity: project.repositoryIdentity,
            mainCheckoutPath: checkout.path,
            branch: 'main',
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
    publishCommittedEvent: event =>
      Effect.suspend(() => (lifecycle.coordinator ? lifecycle.coordinator.observe(event) : Effect.void)).pipe(
        Effect.andThen(Effect.suspend(() => (lifecycle.chats ? lifecycle.chats.observe(event) : Effect.void))),
      ),
    onRunFinished: claim =>
      Effect.suspend(() => (lifecycle.coordinator ? lifecycle.coordinator.runFinished(claim) : Effect.void)).pipe(
        Effect.andThen(Effect.suspend(() => (lifecycle.chats ? lifecycle.chats.runFinished(claim) : Effect.void))),
        Effect.andThen(Queue.offer(finished, claim)),
      ),
  }).pipe(Layer.provideMerge(base))
  const services = DelegationService.layer({
    ownerEpoch: 7,
    loadConnections: () => Effect.succeed([STEERING, QUEUEING]),
  }).pipe(
    Layer.provideMerge(ChatMessageService.layer({ ownerEpoch: 7 })),
    Layer.provideMerge(DelegationCoordinator.layer),
    Layer.provideMerge(execution),
  )
  const context = yield* Layer.build(services)
  const store = Context.get(context, WorkspaceStore)
  const executionService = Context.get(context, ExecutionService)
  const delegations = Context.get(context, DelegationService)
  const chats = Context.get(context, ChatMessageService)
  const coordinator = Context.get(context, DelegationCoordinator)
  lifecycle.coordinator = coordinator
  lifecycle.chats = chats

  const nextSubmitted = Queue.take(submitted).pipe(Effect.timeout('10 seconds'))
  const nextFinished = Queue.take(finished).pipe(Effect.timeout('10 seconds'))
  const push = (runId: string, ...events: ReadonlyArray<AgentDriverEvent>) =>
    Effect.flatMap(scriptOf(runId), script => Queue.offerAll(script, events))
  /** Ends a Run's turn with its answer and waits for its worker to finish. */
  const complete = (runId: string, answer?: string) =>
    Effect.gen(function* () {
      yield* push(runId, ...(answer ? [{ kind: 'textDelta' as const, text: answer }] : []), {
        kind: 'turnCompleted' as const,
      })
      let claim = yield* nextFinished
      while (claim.runId !== runId) claim = yield* nextFinished
    })
  const drainOutbox = Effect.scoped(
    Effect.flatMap(
      makeOutboxDispatcher({
        store,
        ownerEpoch: 7,
        handlers: {
          'delegation.wake': effect => coordinator.deliverWake(effect.delegationId, effect.settledAt),
          'followUp.pump': () => executionService.wakeQueuedFollowUps(),
        },
      }),
      dispatcher => dispatcher.drain,
    ),
  )

  /** Opens the parent chat on a connection and starts its first turn, which stays open until the test ends it. */
  const openParent = (connection: typeof STEERING) =>
    Effect.gen(function* () {
      yield* store.registerProject({ project, mainCheckout: checkout })
      yield* store.createTask({ task, conversation })
      const command: BeginRunCommand = {
        commandId: 'command-parent',
        issuedAt: ts,
        runId: 'run-parent' as never,
        taskId: task.id,
        conversationId: conversation.id,
        checkoutId: checkout.id,
        provisionalAgentSessionId: 'session-parent',
        generation: 1,
        driverId: connection.driverId,
        connectionId: connection.id,
        prompt: 'Coordinate the investigation',
      }
      yield* executionService.start(command)
      const first = yield* nextSubmitted
      expect(first.runId).toBe(command.runId)
      const caller: DelegationCallerScope = {
        projectId: project.id,
        taskId: task.id,
        conversationId: conversation.id,
        runId: command.runId,
        accessMode: 'approval-required',
      }
      return caller
    })

  /** Starts one delegate on a connection and returns the parent's view and the delegate's own caller scope. */
  const delegate = (parent: DelegationCallerScope, connection: typeof STEERING) =>
    Effect.gen(function* () {
      const summary = yield* delegations.start(parent, {
        task: 'Investigate the flaky test',
        title: 'Investigate flaky test',
        target: { connectionId: connection.id },
        wait: false,
        waitTimeoutMs: 1_000,
      })
      const record = yield* store.getDelegation(summary.delegationId)
      if (!record?.childRunId) return yield* Effect.die('The delegate did not start.')
      const started = yield* nextSubmitted
      expect(started.runId).toBe(record.childRunId)
      const caller: DelegationCallerScope = {
        projectId: project.id,
        taskId: record.childTaskId,
        conversationId: record.childConversationId,
        runId: record.childRunId,
        accessMode: record.accessMode,
      }
      return { id: summary.delegationId, record, caller }
    })

  /** The parent Runs a settlement wake started. */
  const wakeRuns = Effect.map(store.readTaskSnapshot(task.id, 50), snapshot =>
    snapshot.runs.filter(run => run.id.startsWith('queued-run:delegation-wake:')),
  )

  return {
    store,
    executionService,
    delegations,
    chats,
    steers,
    nextSubmitted,
    push,
    complete,
    drainOutbox,
    openParent,
    delegate,
    wakeRuns,
  }
})

const settledRecord = (store: WorkspaceStore['Service'], id: DelegationId) =>
  Effect.gen(function* () {
    const record = yield* store.getDelegation(id)
    if (!record) return yield* Effect.die('The Delegation is gone.')
    return record
  })

describe('two-way delegation', () => {
  it.live(
    'steers a delegate report into a parent turn whose harness steers',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const h = yield* harness
          const parent = yield* h.openParent(STEERING)
          const child = yield* h.delegate(parent, QUEUEING)

          const sent = yield* h.chats.send(child.caller, {
            chat: 'parent',
            message: 'Halfway: the race is in the cache warm-up.',
            mode: 'auto',
          })
          expect(sent).toMatchObject({ chat: task.id, conversation: conversation.id, delivery: 'steered' })
          expect(h.steers.map(steer => steer.runId)).toEqual([parent.runId])
          const steered = h.steers[0]?.message ?? ''
          expect(chatMessageBody(steered)).toBe('Halfway: the race is in the cache warm-up.')
          expect(steered).toContain(`your delegated task ${child.id}`)

          // The parent's timeline names the delegate as the sender, at the point of the turn where it arrived.
          const page = yield* h.store.readConversationPage(conversation.id, 0, 100)
          const steer = page.items.find(item => item.event.kind === 'steerRecorded')
          expect(steer?.event.data['chatSender']).toMatchObject({
            taskId: child.record.childTaskId,
            hop: 1,
            delegation: { id: child.id, from: 'delegate' },
          })

          // The report is not a settlement: the Delegation is still live and owes no wake yet.
          expect(yield* settledRecord(h.store, child.id)).toMatchObject({ settledAt: null, wakeState: 'notDue' })
          yield* h.complete(child.caller.runId, 'The cache warm-up races the loader.')
          expect(yield* settledRecord(h.store, child.id)).toMatchObject({ status: 'completed', wakeState: 'pending' })
          yield* h.complete(parent.runId)
          yield* h.executionService.stopAll()
        }),
      ),
    30_000,
  )

  it.live(
    'queues a delegate report for a parent whose harness only queues and runs it as the next turn',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const h = yield* harness
          const parent = yield* h.openParent(QUEUEING)
          const child = yield* h.delegate(parent, QUEUEING)

          const sent = yield* h.chats.send(child.caller, {
            chat: 'parent',
            message: 'Intermediate result: 3 of 5 suites pass.',
            mode: 'auto',
          })
          expect(sent.delivery).toBe('queued')
          expect(h.steers).toEqual([])

          // The parent's running turn ends; its queue starts the next turn with the report.
          yield* h.complete(parent.runId)
          const next = yield* h.nextSubmitted
          expect(next.runId).toMatch(/^queued-run:chat-message:/)
          expect(chatMessageBody(next.prompt)).toContain('Intermediate result: 3 of 5 suites pass.')
          expect(next.prompt).toContain(`your delegated task ${child.id}`)
          const page = yield* h.store.readConversationPage(conversation.id, 0, 100)
          const delivered = page.items.find(item => item.event.runId === next.runId && item.userMessage)?.userMessage
          expect(delivered).toMatchObject({
            origin: 'chat',
            chatSender: { taskId: child.record.childTaskId, delegation: { id: child.id, from: 'delegate' } },
          })
          yield* h.complete(next.runId)
          yield* h.complete(child.caller.runId, 'Done.')
          yield* h.executionService.stopAll()
        }),
      ),
    30_000,
  )

  it.live(
    'lets a delegate ask, wait for the answer and settle with one wake',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const h = yield* harness
          const parent = yield* h.openParent(STEERING)
          const child = yield* h.delegate(parent, QUEUEING)
          const childRunId = child.caller.runId

          const asked = yield* h.chats.send(child.caller, { chat: 'parent', message: 'Which database?', mode: 'auto' })
          expect(asked.delivery).toBe('steered')
          const waiting = yield* Effect.forkChild(h.chats.wait(child.caller, { chat: 'parent', timeoutMs: 10_000 }))

          // The delegate's harness cannot steer, so the answer queues for it and its wait reads it.
          const answered = yield* h.delegations.send(parent, child.id, { message: 'Use Postgres.' })
          expect(answered.status).toBe('running')
          const reply = yield* Fiber.join(waiting)
          expect(reply).toMatchObject({ timedOut: false, reply: { role: 'agent', text: 'Use Postgres.' } })
          // Read by the wait, the answer does not start a second child turn.
          expect(yield* h.store.listQueuedFollowUps(child.record.childConversationId, { limit: 10 })).toMatchObject({
            items: [],
          })

          yield* h.complete(childRunId, 'Fixed with Postgres.')
          expect(yield* settledRecord(h.store, child.id)).toMatchObject({
            status: 'completed',
            resultText: 'Fixed with Postgres.',
            childRunId,
          })
          yield* h.drainOutbox
          yield* h.complete(parent.runId)
          const wake = yield* h.nextSubmitted
          expect(wake.prompt).toContain('Fixed with Postgres.')
          yield* h.complete(wake.runId)
          expect(yield* h.wakeRuns).toHaveLength(1)
          yield* h.executionService.stopAll()
        }),
      ),
    30_000,
  )

  it.live(
    "carries a queued answer into the delegate's next turn and settles once, from that turn",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const h = yield* harness
          const parent = yield* h.openParent(STEERING)
          const child = yield* h.delegate(parent, QUEUEING)

          yield* h.chats.send(child.caller, { chat: 'parent', message: 'Which database?', mode: 'auto' })
          yield* h.delegations.send(parent, child.id, { message: 'Use Postgres.' })
          // The delegate ends its turn without waiting: the answer becomes its next turn, still in this Delegation.
          yield* h.complete(child.caller.runId, 'Waiting for an answer.')
          const continued = yield* h.nextSubmitted
          expect(continued.runId).toMatch(/^queued-run:delegation-message:/)
          expect(chatMessageBody(continued.prompt)).toBe('Use Postgres.')
          expect(continued.prompt).toContain('started this delegated task')
          expect(yield* settledRecord(h.store, child.id)).toMatchObject({
            settledAt: null,
            childRunId: continued.runId,
          })

          yield* h.complete(continued.runId, 'Fixed with Postgres.')
          expect(yield* settledRecord(h.store, child.id)).toMatchObject({
            status: 'completed',
            resultText: 'Fixed with Postgres.',
          })
          yield* h.drainOutbox
          yield* h.complete(parent.runId)
          const wake = yield* h.nextSubmitted
          expect(wake.prompt).toContain('Fixed with Postgres.')
          yield* h.complete(wake.runId)
          expect(yield* h.wakeRuns).toHaveLength(1)
          yield* h.executionService.stopAll()
        }),
      ),
    30_000,
  )

  it.live(
    'stops a steered exchange between a parent and its delegate at the hop limit',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const h = yield* harness
          const parent = yield* h.openParent(STEERING)
          const child = yield* h.delegate(parent, STEERING)

          const report = (message: string) => h.chats.send(child.caller, { chat: 'parent', message, mode: 'auto' })
          // Progress reports alone do not raise the hop; only an exchange does.
          expect((yield* report('Started.')).delivery).toBe('steered')
          expect((yield* report('Still going.')).delivery).toBe('steered')
          yield* h.delegations.send(parent, child.id, { message: 'Question 1?' })
          yield* report('Answer 1, question 2?')
          yield* h.delegations.send(parent, child.id, { message: 'Answer 2.' })
          const refused = yield* report('Question 3?').pipe(Effect.flip)
          expect(refused.code).toBe('hop-limit')
          expect(h.steers.map(steer => steer.runId)).toEqual([
            parent.runId,
            parent.runId,
            child.caller.runId,
            parent.runId,
            child.caller.runId,
          ])

          // The parent may still answer, but the delegate cannot reply to that answer: the chain has ended.
          yield* h.delegations.send(parent, child.id, { message: 'Answer 3.' })
          expect((yield* report('Thanks!').pipe(Effect.flip)).code).toBe('hop-limit')
          yield* h.complete(child.caller.runId, 'Done.')
          yield* h.complete(parent.runId)
          yield* h.executionService.stopAll()
        }),
      ),
    30_000,
  )

  it.live(
    'keeps a delegate to its parent chat and the parent alias to delegates',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const h = yield* harness
          const parent = yield* h.openParent(STEERING)
          const child = yield* h.delegate(parent, STEERING)
          const listed = yield* h.chats.list(child.caller, { limit: 10 }).pipe(Effect.flip)
          expect(listed.code).toBe('invalid-request')
          const elsewhere = yield* h.chats
            .send(child.caller, { chat: 'task-other', message: 'Hello', mode: 'auto' })
            .pipe(Effect.flip)
          expect(elsewhere.code).toBe('invalid-request')
          // A delegate reaches only its parent: it opens no chats and is offered no choices for one.
          const opened = yield* h.chats.open(child.caller, { message: 'Start a side project.' }).pipe(Effect.flip)
          expect(opened.code).toBe('invalid-request')
          const choices = yield* h.chats.capabilities(child.caller).pipe(Effect.flip)
          expect(choices.code).toBe('invalid-request')
          // The parent's id names the same chat as the alias.
          const byId = yield* h.chats.send(child.caller, { chat: task.id, message: 'Progress.', mode: 'auto' })
          expect(byId).toMatchObject({ chat: task.id, delivery: 'steered' })
          const read = yield* h.chats.read(child.caller, { chat: 'parent', limit: 5 })
          expect(read.chat).toBe(task.id)
          const noParent = yield* h.chats
            .send(parent, { chat: 'parent', message: 'Hello', mode: 'auto' })
            .pipe(Effect.flip)
          expect(noParent.code).toBe('invalid-request')
          yield* h.complete(child.caller.runId, 'Done.')
          yield* h.complete(parent.runId)
          yield* h.executionService.stopAll()
        }),
      ),
    30_000,
  )
})
