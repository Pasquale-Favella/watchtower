import { WorkspaceStore } from '@watchtower/core/ports/workspace-store'
import { operationalLogLoggerLayerWithSink } from '@watchtower/infrastructure/logging/operational-log'
import { safeError, withCause } from '@watchtower/infrastructure/sqlite/workspace/store-support'
import { WorkspaceStoreLive } from '@watchtower/infrastructure/sqlite/workspace/workspace-store'
import { sanitizeOperationalRecord } from '@watchtower/shared/logging'
import { WorkspaceWorkerRpcGroup } from '@watchtower/shared/rpc/workspace-worker'
import type { BeginRunCommand, WorkspaceExecutionEvent } from '@watchtower/shared/schemas/workspace-store'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Context from 'effect/Context'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Layer from 'effect/Layer'
import type { RpcClient, RpcGroup } from 'effect/rpc'
import * as RpcTest from 'effect/rpc/RpcTest'
import * as Schema from 'effect/Schema'
import * as Scope from 'effect/Scope'

import {
  listenForWorkspaceWorkerFailures,
  reportWorkspaceWorkerFailure,
  type WorkspaceWorkerFailure,
} from '@/platform/electron/workers/workspace/failure-report.js'
import { workspaceWorkerRpcServerLayer } from '@/platform/electron/workers/workspace/rpc-server.js'

const ts = '2026-10-29T10:00:00Z'
const project = {
  id: 'project-1' as never,
  name: 'Project',
  repositoryIdentity: 'repo:one',
  createdAt: ts,
  updatedAt: ts,
}
const checkout = { id: 'checkout-1' as never, kind: 'main' as const, path: 'C:/repo', createdAt: ts }
const task = { id: 'task-1' as never, projectId: project.id, title: 'Task', description: '', createdAt: ts }
const conversation = { id: 'conversation-1' as never, title: 'Conversation', createdAt: ts }
const command: BeginRunCommand = {
  commandId: 'command-1',
  issuedAt: ts,
  runId: 'run-1' as never,
  taskId: task.id,
  conversationId: conversation.id,
  checkoutId: checkout.id,
  provisionalAgentSessionId: 'session-1',
  generation: 1,
  driverId: 'claude-agent-sdk',
  connectionId: 'connection-1',
  prompt: 'Review the frontend changes',
}

const recordDriverEventRpc = WorkspaceWorkerRpcGroup.requests.get('workspace-worker:recordDriverEvent')
if (!recordDriverEventRpc) throw new Error('workspace-worker:recordDriverEvent contract is missing')
/** The codec the worker protocol sends a response with. RpcTest skips serialization, so the tests apply it here. */
const encodeCommittedEvent = Schema.encodeUnknownResult(
  Schema.toCodecJson(recordDriverEventRpc.successSchema) as unknown as Schema.Codec<unknown, unknown>,
)

type WorkerClient = RpcClient.RpcClient<RpcGroup.Rpcs<typeof WorkspaceWorkerRpcGroup>>

/** A real in-memory store behind the real worker handlers, reached through an in-process RPC client. */
const withWorker = <A, E>(
  use: (client: WorkerClient, failures: Array<WorkspaceWorkerFailure>) => Effect.Effect<A, E>,
  wrap: (store: WorkspaceStore['Service']) => WorkspaceStore['Service'] = store => store,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const sqlScope = yield* Scope.fork(yield* Effect.scope)
      const context = yield* Layer.buildWithScope(WorkspaceStoreLive({ filename: ':memory:' }), sqlScope)
      const store = wrap(Context.get(context, WorkspaceStore))
      const failures: Array<WorkspaceWorkerFailure> = []
      const handlers = workspaceWorkerRpcServerLayer({
        store,
        onShutdown: Scope.close(sqlScope, Exit.void),
        onFailure: failure => failures.push(failure),
      })
      return yield* Effect.flatMap(RpcTest.makeClient(WorkspaceWorkerRpcGroup), client => use(client, failures)).pipe(
        Effect.provide(handlers),
      )
    }),
  )

/** Seeds a Run whose native turn is accepted, the state in which driver events are recorded. */
const acceptedRun = (client: WorkerClient) =>
  Effect.gen(function* () {
    yield* client['workspace-worker:registerProject']({ project, mainCheckout: checkout })
    yield* client['workspace-worker:createTask']({ task, conversation })
    yield* client['workspace-worker:beginRun'](command)
    yield* client['workspace-worker:claimDispatch']({ runId: command.runId, ownerEpoch: 7, claimedAt: ts })
    yield* client['workspace-worker:acknowledgeDispatch']({
      runId: command.runId,
      acknowledgement: { ownerEpoch: 7, nativeSessionId: 'native-1', nativeTurnId: 'turn-1', acknowledgedAt: ts },
    })
  })

describe('workspace worker driver events', () => {
  it.effect('answers a driver event with an optional field set to undefined in the shape its codec sends', () =>
    withWorker(client =>
      Effect.gen(function* () {
        yield* acceptedRun(client)
        // The Claude driver used to complete every successful tool with `error: undefined`. The protocol turns that
        // key into null and back, so the store received it, and answering with the command's own copy of the event
        // made the response fail the protocol's JSON codec.
        const committed = yield* client['workspace-worker:recordDriverEvent']({
          runId: command.runId,
          command: {
            ownerEpoch: 7,
            generation: 1,
            eventId: 'event-tool-completed',
            occurredAt: ts,
            event: { kind: 'toolCompleted', toolCallId: 'tool-1', output: 'ok', error: undefined },
          },
        })
        expect(committed.data['event']).toEqual({ kind: 'toolCompleted', toolCallId: 'tool-1', output: 'ok' })
        expect(encodeCommittedEvent(committed)._tag).toBe('Success')

        const replayed = yield* client['workspace-worker:recordDriverEvent']({
          runId: command.runId,
          command: {
            ownerEpoch: 7,
            generation: 1,
            eventId: 'event-tool-completed',
            occurredAt: ts,
            event: { kind: 'toolCompleted', toolCallId: 'tool-1', output: 'ok', error: undefined },
          },
        })
        expect(replayed).toEqual(committed)
      }),
    ),
  )

  it.effect('fails only the request whose response cannot be encoded, and reports where it broke', () =>
    withWorker(
      (client, failures) =>
        Effect.gen(function* () {
          const failed = yield* Effect.flip(
            client['workspace-worker:recordDriverEvent']({
              runId: command.runId,
              command: {
                ownerEpoch: 7,
                generation: 1,
                eventId: 'event-1',
                occurredAt: ts,
                event: { kind: 'textDelta', text: 'private text' },
              },
            }),
          )
          expect(failed).toMatchObject({
            _tag: 'WorkspaceStoreError',
            code: 'database-unavailable',
            message: 'Workspace database operation failed.',
          })
          expect(failures).toEqual([
            {
              op: 'workspace-worker:recordDriverEvent',
              kind: 'response-encode',
              code: 'schema',
              label: 'InvalidType',
              location: 'data.event',
            },
          ])
          expect(JSON.stringify(failures)).not.toContain('private text')
          // The worker still serves.
          expect((yield* client['workspace-worker:listProjects']({ options: { limit: 1 } })).items).toEqual([])
        }),
      store => ({
        ...store,
        recordDriverEvent: (runId, input) =>
          Effect.succeed<WorkspaceExecutionEvent>({
            sequence: 1,
            schemaVersion: 1,
            kind: 'driverEvent',
            runId,
            taskId: task.id,
            generation: 1,
            occurredAt: ts,
            data: { eventId: input.eventId, event: { ...input.event, itemId: undefined } },
          }),
      }),
    ),
  )

  it.effect('reports the class and SQLite result of a store failure, never its message', () =>
    withWorker(
      (client, failures) =>
        Effect.gen(function* () {
          const failed = yield* Effect.flip(client['workspace-worker:listProjects']({ options: { limit: 1 } }))
          expect(failed).toMatchObject({
            code: 'database-unavailable',
            message: 'Workspace database operation failed.',
          })
          expect(failures).toEqual([
            {
              op: 'workspace-worker:listProjects',
              kind: 'store-error',
              code: 'database-unavailable',
              label: 'database is locked',
            },
          ])
          expect(JSON.stringify(failures)).not.toContain('C:/private')
        }),
      store => ({
        ...store,
        listProjects: () =>
          // What the store's guard makes of a native SQLite failure: a fixed error carrying its cause.
          Effect.fail(
            withCause(
              safeError('database-unavailable', 'Workspace database operation failed'),
              Object.assign(new Error('SELECT * FROM C:/private/workspace.db'), {
                code: 'ERR_SQLITE_ERROR',
                errstr: 'database is locked',
              }),
            ),
          ),
      }),
    ),
  )

  it.live('logs a failure a worker reports in the main process, through the allowlist', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const logged = yield* Deferred.make<Record<string, unknown>>()
        const sink = operationalLogLoggerLayerWithSink(
          {
            emit: (level, event, fields, context) => {
              if (event === 'workspace-worker.request-failed')
                Deferred.doneUnsafe(
                  logged,
                  Exit.succeed({ level, ...sanitizeOperationalRecord(event, fields, context) }),
                )
            },
          },
          'main',
        )
        yield* listenForWorkspaceWorkerFailures.pipe(Effect.provide(sink))
        reportWorkspaceWorkerFailure({
          op: 'workspace-worker:recordDriverEvent',
          kind: 'response-encode',
          code: 'schema',
          label: 'InvalidType',
          location: 'data.event',
        })
        expect(yield* Deferred.await(logged).pipe(Effect.timeout('5 seconds'))).toEqual({
          level: 'warn',
          context: 'worker',
          event: 'workspace-worker.request-failed',
          op: 'workspace-worker:recordDriverEvent',
          kind: 'response-encode',
          code: 'schema',
          label: 'InvalidType',
          location: 'data.event',
        })
      }),
    ),
  )
})
