import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem'
import * as NodePath from '@effect/platform-node/NodePath'
import { ChatMessageService } from '@watchtower/core/application/commands/chat-message-service'
import { DelegationService } from '@watchtower/core/application/commands/delegation-service'
import { ExecutionService } from '@watchtower/core/application/commands/execution-service'
import { DelegationCoordinator } from '@watchtower/core/application/execution/delegation-coordinator'
import { makeOutboxDispatcher } from '@watchtower/core/application/execution/outbox-dispatcher'
import { AgentDriver, type AgentDriverSession } from '@watchtower/core/ports/agent-driver'
import { AgentDriverRegistry } from '@watchtower/core/ports/agent-driver-registry'
import { CheckoutResolver } from '@watchtower/core/ports/checkout-resolver'
import { HarnessConnectionResolver } from '@watchtower/core/ports/harness-connections'
import { WorkspaceStore } from '@watchtower/core/ports/workspace-store'
import type { AgentCapabilities, AgentDriverEvent } from '@watchtower/shared/schemas/execution'
import type { DispatchClaim } from '@watchtower/shared/schemas/workspace-store'
import { type BeginRunCommand, WorkspaceStoreError } from '@watchtower/shared/schemas/workspace-store'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Context from 'effect/Context'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Queue from 'effect/Queue'
import * as Stream from 'effect/Stream'

import { harnessInstallationGateLayer } from '../src/agent-harnesses/maintenance/installation-gate.js'
import { IdGeneratorLive } from '../src/platform/id-generator-live.js'
import { WorkspaceStoreLive } from '../src/sqlite/workspace/workspace-store.js'

const ts = '2026-10-29T10:00:00Z'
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
const parentCommand: BeginRunCommand = {
  commandId: 'command-parent',
  issuedAt: ts,
  runId: 'run-parent' as never,
  taskId: task.id,
  conversationId: conversation.id,
  checkoutId: checkout.id,
  provisionalAgentSessionId: 'session-parent',
  generation: 1,
  driverId: 'test-driver',
  connectionId: 'connection-1',
  prompt: 'Review the branch with two delegates',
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

/** What a child does: one tool whose completion carries no error, then its review, then the end of its turn. */
const childScript = (area: string): ReadonlyArray<AgentDriverEvent> => [
  { kind: 'turnStarted' },
  { kind: 'toolStarted', toolCallId: `${area}-tool`, name: 'Read', input: '{}' },
  { kind: 'toolCompleted', toolCallId: `${area}-tool`, output: 'diff', error: undefined },
  { kind: 'textDelta', text: `${area} review: no issues` },
  { kind: 'turnCompleted' },
]

describe('parallel delegations', () => {
  it.live(
    'settles two delegations and wakes the parent once for each while one child write fails once',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const releaseParent = yield* Deferred.make<undefined>()
          const parentSubmitted = yield* Deferred.make<undefined>()
          const finished = yield* Queue.unbounded<DispatchClaim>()
          const prompts = new Map<string, string>()
          const lifecycle: { coordinator?: DelegationCoordinator['Service'] } = {}
          let failedWrites = 0

          /** A session that plays a script chosen from the prompt it is submitted. */
          const sessionFor = (runId: string, nativeSessionId = `native-${runId}`): AgentDriverSession => {
            const script = Deferred.makeUnsafe<ReadonlyArray<AgentDriverEvent>>()
            return {
              identity: { nativeSessionId, generation: 1 },
              capabilities,
              submit: input =>
                Effect.gen(function* () {
                  const prompt = input.messages.map(message => message.content).join('\n')
                  prompts.set(runId, prompt)
                  if (runId === parentCommand.runId) {
                    yield* Deferred.succeed(parentSubmitted, undefined)
                    yield* Deferred.succeed(script, [{ kind: 'turnStarted' }])
                  } else if (prompt.includes('frontend changes'))
                    yield* Deferred.succeed(script, childScript('frontend'))
                  else if (prompt.includes('backend changes')) yield* Deferred.succeed(script, childScript('backend'))
                  else yield* Deferred.succeed(script, [{ kind: 'turnStarted' }, { kind: 'turnCompleted' }])
                  return { nativeSessionId, nativeTurnId: `turn-${runId}`, generation: 1 }
                }),
              events: () =>
                Stream.fromEffect(Deferred.await(script)).pipe(
                  Stream.flatMap(events => Stream.fromIterable(events)),
                  Stream.concat(
                    runId === parentCommand.runId
                      ? Stream.fromEffect(
                          Deferred.await(releaseParent).pipe(Effect.as<AgentDriverEvent>({ kind: 'turnCompleted' })),
                        )
                      : Stream.empty,
                  ),
                ),
              interrupt: () => Effect.succeed({ acknowledged: true, termination: 'stillRunning' as const }),
              steer: () => Effect.succeed({ outcome: 'accepted' as const }),
              respond: () => Effect.succeed({ outcome: 'accepted' as const }),
              reconcile: () => Stream.empty,
            }
          }

          // The frontend child's tool completion commits, but its answer is lost once, as when the worker is briefly
          // unable to answer. The retry must read the committed event back and the Run must go on.
          const flakyStore = Layer.effect(
            WorkspaceStore,
            Effect.map(WorkspaceStore, (store): WorkspaceStore['Service'] => ({
              ...store,
              recordDriverEvent: (runId, command) =>
                Effect.suspend(() =>
                  command.event.kind === 'toolCompleted' &&
                  command.event.toolCallId === 'frontend-tool' &&
                  failedWrites === 0
                    ? store.recordDriverEvent(runId, command).pipe(
                        Effect.andThen(
                          Effect.suspend(() => {
                            failedWrites += 1
                            return Effect.fail(
                              new WorkspaceStoreError({ code: 'database-unavailable', message: 'Lost answer.' }),
                            )
                          }),
                        ),
                      )
                    : store.recordDriverEvent(runId, command),
                ),
            })),
          ).pipe(Layer.provide(WorkspaceStoreLive({ filename: ':memory:' })))

          const base = Layer.mergeAll(
            flakyStore,
            Layer.succeed(
              AgentDriverRegistry,
              AgentDriverRegistry.fromDrivers([
                AgentDriver.of({
                  driverId: 'test-driver',
                  connect: () =>
                    Effect.succeed({
                      identity: { id: 'connection-1', driverId: 'test-driver', authentication: 'authenticated' },
                      discover: () => Effect.succeed(capabilities),
                      openSession: context => Effect.succeed(sessionFor(context.runId ?? 'unknown-run')),
                      // A wake continues the parent's native session.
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
            onRunFinished: claim =>
              (lifecycle.coordinator?.runFinished(claim) ?? Effect.void).pipe(
                Effect.andThen(Queue.offer(finished, claim)),
              ),
          }).pipe(Layer.provideMerge(base))
          const services = DelegationService.layer({
            ownerEpoch: 7,
            loadConnections: () =>
              Effect.succeed([{ id: parentCommand.connectionId, label: 'Agent', driverId: parentCommand.driverId }]),
          }).pipe(
            Layer.provideMerge(ChatMessageService.layer({ ownerEpoch: 7 })),
            Layer.provideMerge(DelegationCoordinator.layer),
            Layer.provideMerge(execution),
          )
          const context = yield* Layer.build(services)
          const store = Context.get(context, WorkspaceStore)
          const executionService = Context.get(context, ExecutionService)
          const delegations = Context.get(context, DelegationService)
          const coordinator = Context.get(context, DelegationCoordinator)
          lifecycle.coordinator = coordinator

          /** Waits for the next Runs to finish, whatever their order. */
          const nextFinished = (count: number) =>
            Effect.forEach(Array.from({ length: count }), () => Queue.take(finished)).pipe(Effect.timeout('10 seconds'))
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

          yield* store.registerProject({ project, mainCheckout: checkout })
          yield* store.createTask({ task, conversation })
          yield* executionService.start(parentCommand)
          yield* Deferred.await(parentSubmitted).pipe(Effect.timeout('5 seconds'))

          // The parent delegates both reviews at once, as two tool calls of one turn.
          const caller = {
            projectId: project.id,
            taskId: task.id,
            conversationId: conversation.id,
            runId: parentCommand.runId,
            accessMode: 'approval-required' as const,
          }
          const started = yield* Effect.all(
            [
              delegations.start(caller, {
                task: 'Review the backend changes',
                title: 'Review backend changes',
                wait: false,
                waitTimeoutMs: 1_000,
              }),
              delegations.start(caller, {
                task: 'Review the frontend changes',
                title: 'Review frontend changes',
                wait: false,
                waitTimeoutMs: 1_000,
              }),
            ],
            { concurrency: 'unbounded' },
          )

          const children = yield* nextFinished(2)
          expect(children.map(claim => claim.taskId).sort()).toEqual(started.map(item => item.childTaskId).sort())
          expect(failedWrites).toBe(1)
          for (const item of started) {
            const record = yield* store.getDelegation(item.delegationId)
            const area = item.title.includes('frontend') ? 'frontend' : 'backend'
            expect(record).toMatchObject({ status: 'completed', resultText: `${area} review: no issues` })
            const snapshot = yield* store.readTaskSnapshot(item.childTaskId, 10)
            expect(snapshot.runs.map(run => run.status)).toEqual(['completed'])
          }
          // Both settlements are owed to the parent, which is still in its turn: they wait in its queue.
          yield* drainOutbox

          yield* Deferred.succeed(releaseParent, undefined)
          const parentRuns = yield* nextFinished(3)
          expect(parentRuns.every(claim => claim.taskId === task.id)).toBe(true)
          const wakes = [...prompts.entries()].filter(([runId]) => runId.startsWith('queued-run:delegation-wake:'))
          expect(wakes).toHaveLength(2)
          expect(wakes.map(([, prompt]) => prompt).join('\n')).toContain('backend review: no issues')
          expect(wakes.map(([, prompt]) => prompt).join('\n')).toContain('frontend review: no issues')
          expect(wakes.every(([, prompt]) => prompt.includes('settled as completed.'))).toBe(true)
          const parent = yield* store.readTaskSnapshot(task.id, 10)
          expect(parent.runs.map(run => run.status)).toEqual(['completed', 'completed', 'completed'])
          yield* executionService.stopAll()
        }),
      ),
    30_000,
  )
})
