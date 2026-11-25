import { NodeServices } from '@effect/platform-node'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Fiber from 'effect/Fiber'
import * as Layer from 'effect/Layer'
import * as ManagedRuntime from 'effect/ManagedRuntime'
import * as RpcTest from 'effect/rpc/RpcTest'
import * as Schema from 'effect/Schema'
import * as SubscriptionRef from 'effect/SubscriptionRef'
import { describe, expect, it } from 'vitest'

import { WorkspaceProjects } from '@/core/application/commands/workspace-projects.js'
import { type AgentCatalogProbe, AgentDriver, AgentDriverError } from '@/core/ports/agent-driver.js'
import { AgentDriverRegistry } from '@/core/ports/agent-driver-registry.js'
import { CheckoutResolver } from '@/core/ports/checkout-resolver.js'
import { workspaceHandlers } from '@/platform/electron/main/rpc/workspace-handlers.js'
import { inspectWorkspaceConnection } from '@/platform/electron/main/workspace/connection-inspection.js'
import { WorkspaceHost, WorkspaceHostLive, type WorkspaceHostStatus } from '@/platform/electron/main/workspace/host.js'
import { WorkspaceRpcGroup } from '@/shared/rpc/workspace.js'
import type { AgentCapabilities } from '@/shared/schemas/execution.js'
import { workspaceConnectionListSchema } from '@/shared/schemas/workspace-connections.js'

const workspaceHost = (options: Parameters<typeof WorkspaceHostLive>[0]) =>
  WorkspaceHostLive(options).pipe(Layer.provide(NodeServices.layer))

const rows = [
  {
    connectionId: 'harness-acp-a1b2c3',
    label: 'Code Assistant',
    harnessKind: 'code-assistant',
    driverId: 'acp' as const,
    provenance: 'path' as const,
    availability: 'available' as const,
    capabilities: 'unknown' as const,
  },
]

const unusedProjects = Layer.succeed(WorkspaceProjects, {
  register: () => Effect.die('unused'),
  initializeGit: () => Effect.die('unused'),
})
const unusedCheckoutResolver = Layer.succeed(CheckoutResolver, {
  resolve: () => Effect.die('unused'),
  createIsolatedWorktree: () => Effect.die('unused'),
  removeWorktree: () => Effect.die('unused'),
})

const inspectedCapabilities: AgentCapabilities = {
  openSession: { support: 'supported', restrictions: [], evidence: [{ source: 'protocol', detail: 'fixture' }] },
  loadSession: { support: 'unknown', restrictions: [], evidence: [] },
  submit: { support: 'supported', restrictions: [], evidence: [{ source: 'protocol', detail: 'fixture' }] },
  interrupt: { support: 'unknown', restrictions: [], evidence: [] },
  steer: { support: 'unsupported', restrictions: [], evidence: [{ source: 'driver', detail: 'fixture' }] },
  respond: { support: 'unknown', restrictions: [], evidence: [] },
  reconcile: { support: 'unknown', restrictions: [], evidence: [] },
  models: [],
  modes: [],
}

function makeInspectionRegistry(
  close: () => Effect.Effect<void, AgentDriverError>,
  probe?: AgentCatalogProbe,
  capabilities: AgentCapabilities = inspectedCapabilities,
) {
  let connects = 0
  let discoveries = 0
  const driver = AgentDriver.of({
    driverId: 'acp',
    connect: options => {
      connects += 1
      return Effect.succeed({
        identity: { id: options.connectionId, driverId: 'acp', protocolVersion: '1', authentication: 'unknown' },
        discover: () =>
          Effect.sync(() => {
            discoveries += 1
            return capabilities
          }),
        openSession: () => Effect.die('inspection must not open a native session'),
        loadSession: () => Effect.die('inspection must not load a native session'),
        ...(probe ? { probeCatalog: () => Effect.succeed(probe) } : {}),
        close,
      })
    },
  })
  return { registry: AgentDriverRegistry.fromDrivers([driver]), counts: () => ({ connects, discoveries }) }
}

const harnessConnection = {
  id: rows[0]!.connectionId,
  driverId: 'acp' as const,
  command: 'unused-agent',
  args: [],
}

describe('workspace connection catalog RPC', () => {
  it('probes session configuration even when passive discovery already lists models and modes', async () => {
    const models = [{ id: 'model', label: 'Model' }]
    const modes = [{ id: 'agent', label: 'Agent' }]
    const configOptions = [
      {
        id: 'effort',
        label: 'Effort',
        category: 'thought_level',
        currentValue: 'medium',
        options: [
          { id: 'medium', label: 'Medium' },
          { id: 'high', label: 'High' },
        ],
      },
    ]
    const fixture = makeInspectionRegistry(
      () => Effect.void,
      { models, modes, configOptions },
      { ...inspectedCapabilities, models, modes },
    )
    const inspected = await Effect.runPromise(
      inspectWorkspaceConnection([harnessConnection], fixture.registry, harnessConnection.id),
    )
    expect(inspected.capabilities.configOptions).toEqual(configOptions)
    expect(inspected.capabilities.models.items).toEqual(models)
    expect(inspected.capabilities.modes.items).toEqual(modes)
  })

  it('preserves independent ACP configuration choices discovered by a disposable catalog probe', async () => {
    const configOptions = [
      {
        id: 'effort',
        label: 'Effort',
        category: 'thought_level',
        currentValue: 'medium',
        options: [
          { id: 'medium', label: 'Medium' },
          { id: 'high', label: 'High' },
        ],
      },
      {
        id: 'mode',
        label: 'Mode',
        category: 'mode',
        currentValue: 'agent',
        options: [
          { id: 'agent', label: 'Agent' },
          { id: 'plan', label: 'Plan' },
        ],
      },
    ]
    const fixture = makeInspectionRegistry(() => Effect.void, {
      models: [{ id: 'model', label: 'Model' }],
      modes: [{ id: 'high', label: 'High' }],
      configOptions,
    })
    const inspected = await Effect.runPromise(
      Effect.scoped(inspectWorkspaceConnection([harnessConnection], fixture.registry, rows[0]!.connectionId)),
    )
    expect(inspected.capabilities.configOptions).toEqual(configOptions)
    expect(inspected.capabilities.models.items).toEqual([{ id: 'model', label: 'Model' }])
  })

  it('returns safe catalog rows without opening workspace storage or execution', async () => {
    let opens = 0
    let executions = 0
    const host = Effect.gen(function* () {
      return WorkspaceHost.of({
        ensureOpen: Effect.sync(() => {
          opens += 1
        }),
        store: {} as WorkspaceHost['Service']['store'],
        withExecution: <A>() =>
          Effect.sync(() => {
            executions += 1
            return undefined as A
          }),
        listConnections: Effect.succeed(rows),
        eventHighWatermark: yield* SubscriptionRef.make(0),
        status: yield* SubscriptionRef.make<WorkspaceHostStatus>({ state: 'not-started', ownerEpoch: undefined }),
      })
    })
    const runtime = ManagedRuntime.make(
      workspaceHandlers().pipe(
        Layer.provide(Layer.effect(WorkspaceHost, host)),
        Layer.provide(unusedProjects),
        Layer.provide(unusedCheckoutResolver),
        Layer.provide(NodeServices.layer),
      ),
    )
    try {
      const result = await runtime.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const client = yield* RpcTest.makeClient(WorkspaceRpcGroup)
            return yield* client['workspace:listConnections']({})
          }),
        ),
      )
      expect(result).toEqual({ items: rows })
      expect(opens).toBe(0)
      expect(executions).toBe(0)
      expect(JSON.stringify(result)).not.toMatch(/command|args|secret|credential|environment/i)
    } finally {
      await runtime.dispose()
    }
  })

  it('validates the bounded display contract and keeps capabilities unknown', () => {
    expect(Schema.decodeUnknownSync(workspaceConnectionListSchema)({ items: rows })).toEqual({ items: rows })
    expect(() =>
      Schema.decodeUnknownSync(workspaceConnectionListSchema)({
        items: [{ ...rows[0], capabilities: ['submit', 'interrupt'] }],
      }),
    ).toThrow()
    expect(() =>
      Schema.decodeUnknownSync(workspaceConnectionListSchema)({
        items: [{ ...rows[0], label: 'x'.repeat(257) }],
      }),
    ).toThrow()
  })

  it('shares one inspection per connection, inspects again on refresh, and prewarms when asked', async () => {
    const fixture = makeInspectionRegistry(() => Effect.void)
    const runtime = ManagedRuntime.make(
      Layer.mergeAll(
        workspaceHost({
          filename: 'unused-workspace.db',
          workerPath: 'unused-workspace-worker.js',
          workerFactory: () => {
            throw new Error('Inspection must not open workspace storage')
          },
          loadConnectionCatalog: () => Effect.succeed({ connections: [harnessConnection], rows }),
          loadDrivers: () => Effect.succeed(fixture.registry),
          prewarmConnections: true,
        }),
        NodeServices.layer,
      ),
    )
    try {
      await runtime.runPromise(
        Effect.gen(function* () {
          const host = yield* WorkspaceHost
          if (!host.inspectConnection || !host.prewarmConnections)
            return yield* Effect.die(new Error('The host must inspect and prewarm connections'))
          yield* host.prewarmConnections
          const warmed = yield* host.inspectConnection(rows[0]!.connectionId)
          yield* host.inspectConnection(rows[0]!.connectionId)
          expect(warmed.connectionId).toBe(rows[0]!.connectionId)
          expect(fixture.counts().connects).toBe(1)
          yield* host.inspectConnection(rows[0]!.connectionId, { refresh: true })
          expect(fixture.counts().connects).toBe(2)
        }),
      )
    } finally {
      await runtime.dispose()
    }
  })

  it('reloads the catalog and clears inspections when runtime settings invalidate connections', async () => {
    const fixture = makeInspectionRegistry(() => Effect.void)
    let enabled = true
    let loads = 0
    const runtime = ManagedRuntime.make(
      Layer.mergeAll(
        workspaceHost({
          filename: 'unused-workspace.db',
          workerPath: 'unused-workspace-worker.js',
          workerFactory: () => {
            throw new Error('Connection refresh must not open workspace storage')
          },
          loadConnectionCatalog: () =>
            Effect.sync(() => {
              loads += 1
              return enabled ? { connections: [harnessConnection], rows } : { connections: [], rows: [] }
            }),
          loadDrivers: () => Effect.succeed(fixture.registry),
        }),
        NodeServices.layer,
      ),
    )
    try {
      await runtime.runPromise(
        Effect.gen(function* () {
          const host = yield* WorkspaceHost
          if (
            !host.listConnections ||
            !host.reInspectConnections ||
            !host.invalidateConnections ||
            !host.observedConnectionInspections
          ) {
            return yield* Effect.die(new Error('The host must support catalog invalidation'))
          }
          yield* host.reInspectConnections
          expect(yield* host.listConnections).toEqual(rows)
          expect(yield* host.observedConnectionInspections).toHaveLength(1)
          expect(loads).toBe(1)
          enabled = false
          yield* host.invalidateConnections
          yield* host.reInspectConnections
          expect(yield* host.listConnections).toEqual([])
          expect(yield* host.observedConnectionInspections).toEqual([])
          expect(loads).toBe(2)
          expect(fixture.counts().connects).toBe(1)
        }),
      )
    } finally {
      await runtime.dispose()
    }
  })

  it('inspects only the selected connection, without opening the worker or a native session', async () => {
    let workerStarts = 0
    let closes = 0
    const fixture = makeInspectionRegistry(() =>
      Effect.sync(() => {
        closes += 1
      }),
    )
    const runtime = ManagedRuntime.make(
      workspaceHandlers().pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            workspaceHost({
              filename: 'unused-workspace.db',
              workerPath: 'unused-workspace-worker.js',
              workerFactory: () => {
                workerStarts += 1
                throw new Error('Inspection must not open workspace storage')
              },
              loadConnectionCatalog: () => Effect.succeed({ connections: [harnessConnection], rows }),
              loadDrivers: () => Effect.succeed(fixture.registry),
            }),
            unusedProjects,
            unusedCheckoutResolver,
            NodeServices.layer,
          ),
        ),
      ),
    )
    try {
      const result = await runtime.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const client = yield* RpcTest.makeClient(WorkspaceRpcGroup)
            return yield* client['workspace:inspectConnection']({ connectionId: rows[0]!.connectionId })
          }),
        ),
      )
      expect(result.protocol).toEqual({ state: 'initialized', version: '1' })
      expect(result.authentication).toBe('unknown')
      expect(result.capabilities.models).toEqual({ state: 'session-scoped', items: [] })
      expect(result.capabilities.modes).toEqual({ state: 'session-scoped', items: [] })
      expect(fixture.counts()).toEqual({ connects: 1, discoveries: 1 })
      expect(closes).toBe(1)
      expect(workerStarts).toBe(0)
      expect(JSON.stringify(result)).not.toMatch(/command|args|secret|credential|environment/i)
    } finally {
      await runtime.dispose()
    }
  })

  it('returns an explicit cleanup failure when the native connection cannot be closed', async () => {
    const fixture = makeInspectionRegistry(() =>
      Effect.fail(new AgentDriverError({ code: 'timeout', message: 'fixture cleanup failure' })),
    )
    const runtime = ManagedRuntime.make(
      workspaceHandlers().pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            workspaceHost({
              filename: 'unused-workspace.db',
              workerPath: 'unused-workspace-worker.js',
              loadConnectionCatalog: () => Effect.succeed({ connections: [harnessConnection], rows }),
              loadDrivers: () => Effect.succeed(fixture.registry),
            }),
            unusedProjects,
            unusedCheckoutResolver,
            NodeServices.layer,
          ),
        ),
      ),
    )
    try {
      const error = await runtime.runPromiseExit(
        Effect.scoped(
          Effect.gen(function* () {
            const client = yield* RpcTest.makeClient(WorkspaceRpcGroup)
            return yield* client['workspace:inspectConnection']({ connectionId: rows[0]!.connectionId })
          }),
        ),
      )
      expect(error._tag).toBe('Failure')
      expect(JSON.stringify(error)).toContain('cleanup-unconfirmed')
    } finally {
      await runtime.dispose()
    }
  })

  it('keeps the loader inert until first list and coalesces concurrent catalog reads', async () => {
    let loads = 0
    let workerStarts = 0
    const started = Effect.runSync(Deferred.make<undefined>())
    const release = Effect.runSync(Deferred.make<undefined>())
    const runtime = ManagedRuntime.make(
      workspaceHost({
        filename: 'unused-workspace.db',
        workerPath: 'unused-workspace-worker.js',
        workerFactory: () => {
          workerStarts += 1
          throw new Error('The catalog must not start the worker')
        },
        loadConnections: () => Effect.succeed([]),
        loadConnectionCatalog: () =>
          Effect.gen(function* () {
            loads += 1
            yield* Deferred.succeed(started, undefined)
            yield* Deferred.await(release)
            return { connections: [], rows }
          }),
      }),
    )
    try {
      expect(loads).toBe(0)
      const host = await runtime.runPromise(WorkspaceHost)
      expect(workerStarts).toBe(0)
      const [left, right] = await runtime.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const first = yield* Effect.forkScoped(host.listConnections!)
            const second = yield* Effect.forkScoped(host.listConnections!)
            yield* Deferred.await(started)
            yield* Deferred.succeed(release, undefined)
            return [yield* Fiber.join(first), yield* Fiber.join(second)] as const
          }),
        ),
      )
      expect(left).toEqual(rows)
      expect(right).toEqual(rows)
      expect(loads).toBe(1)
      expect(workerStarts).toBe(0)
    } finally {
      await runtime.dispose()
    }
  })

  it('retries a catalog load interrupted by its only waiter', async () => {
    let loads = 0
    const started = Effect.runSync(Deferred.make<undefined>())
    const runtime = ManagedRuntime.make(
      workspaceHost({
        filename: 'unused-workspace.db',
        workerPath: 'unused-workspace-worker.js',
        loadConnections: () => Effect.succeed([]),
        loadConnectionCatalog: () =>
          Effect.gen(function* () {
            loads += 1
            if (loads === 1) {
              yield* Deferred.succeed(started, undefined)
              return yield* Effect.never
            }
            return { connections: [], rows }
          }),
      }),
    )
    try {
      const result = await runtime.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const host = yield* WorkspaceHost
            const waiting = yield* Effect.forkScoped(host.listConnections!)
            yield* Deferred.await(started)
            yield* Fiber.interrupt(waiting)
            return yield* host.listConnections!
          }),
        ),
      )
      expect(result).toEqual(rows)
      expect(loads).toBe(2)
    } finally {
      await runtime.dispose()
    }
  })
})
