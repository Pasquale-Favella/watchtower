import { NodeServices } from '@effect/platform-node'
import { WorkspaceProjects } from '@watchtower/core/application/commands/workspace-projects'
import { WorkspaceSideChats } from '@watchtower/core/application/commands/workspace-side-chats'
import { CheckoutInspection, CheckoutInspectionError } from '@watchtower/core/ports/checkout-inspection'
import { CheckoutResolver } from '@watchtower/core/ports/checkout-resolver'
import { HarnessMaintenance, HarnessMaintenanceError } from '@watchtower/core/ports/harness-maintenance'
import { TerminalHost, TerminalHostError } from '@watchtower/core/ports/terminal-host'
import { WorkspaceDevices } from '@watchtower/core/ports/workspace-devices'
import { WorkspacePullRequestError, WorkspacePullRequests } from '@watchtower/core/ports/workspace-pull-requests'
import { AcpRegistry, AcpRegistryError } from '@watchtower/infrastructure/agent-harnesses/acp-registry/index'
import {
  operationalLogLoggerLayerWithSink,
  type OperationalLogSink,
} from '@watchtower/infrastructure/logging/operational-log'
import { AcpRegistryRpcGroup } from '@watchtower/shared/rpc/acp-registry'
import { CheckoutInspectionRpcGroup } from '@watchtower/shared/rpc/checkout-inspection'
import { HarnessMaintenanceRpcGroup } from '@watchtower/shared/rpc/harness-maintenance'
import { TerminalRpcGroup } from '@watchtower/shared/rpc/terminal'
import { WorkspaceRpcError, WorkspaceRpcGroup, workspaceRpcMessages } from '@watchtower/shared/rpc/workspace'
import { WorkspaceDelegationRpcGroup } from '@watchtower/shared/rpc/workspace-delegations'
import { WorkspaceDeviceRpcGroup } from '@watchtower/shared/rpc/workspace-devices'
import { WorkspacePullRequestRpcGroup } from '@watchtower/shared/rpc/workspace-pull-requests'
import { WorkspaceSideChatRpcGroup } from '@watchtower/shared/rpc/workspace-side-chats'
import { delegationIdSchema } from '@watchtower/shared/schemas/delegation'
import { projectIdSchema, taskIdSchema } from '@watchtower/shared/schemas/workspace'
import { WorkspaceDeviceError, workspaceDeviceMessages } from '@watchtower/shared/schemas/workspace-devices'
import { SideChatError } from '@watchtower/shared/schemas/workspace-side-chats'
import { WorkspaceStoreError } from '@watchtower/shared/schemas/workspace-store'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Layer from 'effect/Layer'
import type * as Rpc from 'effect/rpc/Rpc'
import type * as RpcGroup from 'effect/rpc/RpcGroup'
import * as RpcTest from 'effect/rpc/RpcTest'
import * as Stream from 'effect/Stream'
import * as SubscriptionRef from 'effect/SubscriptionRef'
import { vi } from 'vitest'

import { acpRegistryHandlers } from '@/platform/electron/main/rpc/acp-registry-handlers.js'
import { checkoutInspectionHandlers } from '@/platform/electron/main/rpc/checkout-inspection-handlers.js'
import { harnessMaintenanceHandlers } from '@/platform/electron/main/rpc/harness-maintenance-handlers.js'
import { rpcBoundary } from '@/platform/electron/main/rpc/rpc-boundary.js'
import { terminalHandlers } from '@/platform/electron/main/rpc/terminal-handlers.js'
import { workspaceDelegationHandlers } from '@/platform/electron/main/rpc/workspace-delegation-handlers.js'
import { workspaceDeviceHandlers } from '@/platform/electron/main/rpc/workspace-device-handlers.js'
import { workspaceHandlers } from '@/platform/electron/main/rpc/workspace-handlers.js'
import { workspacePullRequestHandlers } from '@/platform/electron/main/rpc/workspace-pull-request-handlers.js'
import { workspaceSideChatHandlers } from '@/platform/electron/main/rpc/workspace-side-chat-handlers.js'
import { ConnectionInspectionError } from '@/platform/electron/main/workspace/connection-inspection.js'
import {
  WorkspaceConnections,
  WorkspaceHost,
  type WorkspaceHostStatus,
} from '@/platform/electron/main/workspace/host.js'

vi.mock('electron', () => ({ dialog: {} }))

const secret = 'C:\\private\\secret stack'
type Mode = 'domain' | 'defect' | 'interrupt'

interface Captured {
  readonly level: string
  readonly event: string
  readonly fields: Record<string, unknown>
}

function capture() {
  const records: Captured[] = []
  const sink: OperationalLogSink = { emit: (level, event, fields) => records.push({ level, event, fields }) }
  return { records, layer: operationalLogLoggerLayerWithSink(sink, 'main') }
}

const boundaryRecords = (records: readonly Captured[]) => records.filter(record => record.event === 'rpc.boundary')

/** A service operation that fails with the given domain error, dies with a private defect, or is interrupted. */
const outcome =
  <E>(domain: () => E) =>
  (mode: Mode): Effect.Effect<never, E> => {
    switch (mode) {
      case 'domain':
        return Effect.fail(domain())
      case 'defect':
        return Effect.die(new TypeError(secret))
      case 'interrupt':
        return Effect.interrupt
    }
  }

/** Calls one RPC of a group through its real handler layer and returns the exit with the captured log records. */
function call<Rpcs extends Rpc.Any, A, E>(
  group: RpcGroup.RpcGroup<Rpcs>,
  handlers: Layer.Layer<Rpc.ToHandler<Rpcs>>,
  use: (client: Effect.Success<ReturnType<typeof RpcTest.makeClient<Rpcs>>>) => Effect.Effect<A, E>,
) {
  return Effect.suspend(() => {
    const { records, layer } = capture()
    return Effect.gen(function* () {
      const client = yield* RpcTest.makeClient(group)
      return yield* Effect.exit(use(client))
    }).pipe(
      Effect.scoped,
      Effect.provide(handlers),
      Effect.provide(layer),
      Effect.map(exit => ({ exit, records })),
    )
  })
}

function typedError(exit: Exit.Exit<unknown, unknown>): unknown {
  if (Exit.isSuccess(exit)) return undefined
  const found = Cause.findError(exit.cause)
  return found._tag === 'Success' ? found.success : undefined
}

/** Shared assertions: domain error maps silently, a defect is logged and generic, interruption as the group says. */
function expectBoundary(
  results: Record<Mode, Effect.Success<ReturnType<typeof call>>>,
  expected: { readonly domain: object; readonly generic: object; readonly interrupted: object | 'propagates' },
  op: string,
) {
  expect(typedError(results.domain.exit)).toMatchObject(expected.domain)
  expect(boundaryRecords(results.domain.records)).toEqual([])

  expect(typedError(results.defect.exit)).toMatchObject(expected.generic)
  expect(boundaryRecords(results.defect.records)).toEqual([
    { level: 'error', event: 'rpc.boundary', fields: expect.objectContaining({ op, kind: 'defect', code: 'type' }) },
  ])

  if (expected.interrupted === 'propagates') {
    const exit = results.interrupt.exit
    expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(true)
  } else {
    expect(typedError(results.interrupt.exit)).toMatchObject(expected.interrupted)
  }
  expect(boundaryRecords(results.interrupt.records)).toEqual([])
  for (const result of Object.values(results)) expect(JSON.stringify(result)).not.toContain('private')
}

function eachMode(run: (mode: Mode) => ReturnType<typeof call>) {
  return Effect.all({ domain: run('domain'), defect: run('defect'), interrupt: run('interrupt') })
}

const projectId = projectIdSchema.make('project-1')
const taskId = taskIdSchema.make('task-1')

function hostWith(store: Partial<WorkspaceHost['Service']['store']>, extra: Partial<WorkspaceHost['Service']> = {}) {
  return Layer.effect(
    WorkspaceHost,
    Effect.gen(function* () {
      return WorkspaceHost.of({
        ensureOpen: Effect.void,
        store: store as WorkspaceHost['Service']['store'],
        withExecution: () => Effect.die('unused'),
        eventHighWatermark: yield* SubscriptionRef.make(0),
        finishedRuns: yield* SubscriptionRef.make(0),
        deadOutboxEntries: yield* SubscriptionRef.make(0),
        status: yield* SubscriptionRef.make<WorkspaceHostStatus>({ state: 'ready', ownerEpoch: undefined }),
        ...extra,
      })
    }),
  )
}

/** The workspace handlers require these services; the RPCs under test never reach them. */
const unusedWorkspaceServices = Layer.mergeAll(
  Layer.succeed(WorkspaceProjects, { register: () => Effect.die('unused'), initializeGit: () => Effect.die('unused') }),
  Layer.succeed(CheckoutResolver, {
    resolve: () => Effect.die('unused'),
    createIsolatedWorktree: () => Effect.die('unused'),
    removeWorktree: () => Effect.die('unused'),
  }),
)

describe('rpcBoundary', () => {
  const boundary = rpcBoundary({
    op: 'rpc.test',
    expected: (error: string) => (error === 'known' ? 'mapped' : undefined),
    unexpected: () => 'generic',
    interrupted: () => 'cancelled',
  })
  const run = <A>(effect: Effect.Effect<A, string>) =>
    Effect.suspend(() => {
      const { records, layer } = capture()
      return Effect.exit(boundary.effect(effect)).pipe(
        Effect.provide(layer),
        Effect.map(exit => ({ exit, records: boundaryRecords(records) })),
      )
    })

  it.effect('maps an expected failure without a log record', () =>
    Effect.gen(function* () {
      const { exit, records } = yield* run(Effect.fail('known'))
      expect(exit).toEqual(Exit.fail('mapped'))
      expect(records).toEqual([])
    }),
  )

  it.effect('logs an unexpected failure with its code and maps it to the generic error', () =>
    Effect.gen(function* () {
      const { exit, records } = yield* run(Effect.fail('unknown'))
      expect(exit).toEqual(Exit.fail('generic'))
      expect(records).toEqual([
        {
          level: 'error',
          event: 'rpc.boundary',
          fields: expect.objectContaining({ op: 'rpc.test', kind: 'unexpected-failure' }),
        },
      ])
    }),
  )

  it.effect('logs a defect with its code, never its message, and maps it to the generic error', () =>
    Effect.gen(function* () {
      const { exit, records } = yield* run(Effect.die(new RangeError(secret)))
      expect(exit).toEqual(Exit.fail('generic'))
      expect(records).toEqual([
        {
          level: 'error',
          event: 'rpc.boundary',
          fields: expect.objectContaining({ op: 'rpc.test', kind: 'defect', code: 'range' }),
        },
      ])
      expect(JSON.stringify(records)).not.toContain('private')
    }),
  )

  it.effect('logs a defect that accompanies an expected failure but keeps the expected code', () =>
    Effect.gen(function* () {
      const { exit, records } = yield* run(
        Effect.failCause(Cause.combine(Cause.fail('known'), Cause.die(new Error(secret)))),
      )
      expect(exit).toEqual(Exit.fail('mapped'))
      expect(records).toHaveLength(1)
    }),
  )

  it.effect('maps interruption to its code, or lets it propagate when the contract has none', () =>
    Effect.gen(function* () {
      expect((yield* run(Effect.interrupt)).exit).toEqual(Exit.fail('cancelled'))
      const propagating = rpcBoundary({ op: 'rpc.test', expected: () => undefined, unexpected: () => 'generic' })
      const exit = yield* Effect.exit(propagating.effect(Effect.interrupt))
      expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(true)
    }),
  )

  it.effect('applies the same mapping to a stream failure', () =>
    Effect.gen(function* () {
      const { layer } = capture()
      const exit = yield* Effect.exit(
        Stream.runCollect(boundary.stream(Stream.concat(Stream.make(1), Stream.fail('known')))),
      ).pipe(Effect.provide(layer))
      expect(exit).toEqual(Exit.fail('mapped'))
    }),
  )
})

describe('RPC handler boundaries', () => {
  it.effect('workspace: maps a cleanup inspection failure by its typed message, logs defects, maps interruption', () =>
    Effect.gen(function* () {
      const results = yield* eachMode(mode =>
        call(
          WorkspaceRpcGroup,
          workspaceHandlers().pipe(
            Layer.provide(hostWith({})),
            Layer.provide(
              Layer.mock(WorkspaceConnections)({
                prewarm: Effect.void,
                inspect: () =>
                  outcome(
                    () => new ConnectionInspectionError({ message: 'Connection cleanup could not be confirmed.' }),
                  )(mode),
              }),
            ),
            Layer.provide(unusedWorkspaceServices),
            Layer.provide(NodeServices.layer),
          ),
          client => client['workspace:inspectConnection']({ connectionId: 'connection-1' }),
        ),
      )
      expectBoundary(
        results,
        {
          domain: {
            _tag: 'WorkspaceRpcError',
            code: 'cleanup-unconfirmed',
            message: workspaceRpcMessages['cleanup-unconfirmed'],
          },
          generic: { _tag: 'WorkspaceRpcError', code: 'failed', message: workspaceRpcMessages.failed },
          interrupted: { _tag: 'WorkspaceRpcError', code: 'failed' },
        },
        'rpc.workspace',
      )
    }),
  )

  it('workspace: derives every fixed message from its code', () => {
    for (const [code, message] of Object.entries(workspaceRpcMessages)) {
      expect(WorkspaceRpcError.of(code as keyof typeof workspaceRpcMessages)).toMatchObject({ code, message })
    }
  })

  it.effect('terminal: maps a host reason to its code', () =>
    Effect.gen(function* () {
      const results = yield* eachMode(mode =>
        call(
          TerminalRpcGroup,
          terminalHandlers({ resolveTaskCwd: () => Effect.succeed('C:/checkout') }).pipe(
            Layer.provide(
              Layer.succeed(TerminalHost, {
                list: () => outcome(() => new TerminalHostError({ reason: 'limit-reached' }))(mode),
              } as unknown as TerminalHost['Service']),
            ),
          ),
          client => client['terminal:list']({ taskId }),
        ),
      )
      expectBoundary(
        results,
        {
          domain: { _tag: 'TerminalRpcError', code: 'limit-reached', message: 'Terminal limit reached.' },
          generic: { _tag: 'TerminalRpcError', code: 'failed' },
          interrupted: { _tag: 'TerminalRpcError', code: 'failed' },
        },
        'rpc.terminal',
      )
    }),
  )

  it.effect('checkout inspection: maps a core code to its code', () =>
    Effect.gen(function* () {
      const results = yield* eachMode(mode =>
        call(
          CheckoutInspectionRpcGroup,
          checkoutInspectionHandlers({
            resolveCheckoutPath: () => Effect.succeed({ path: 'C:/checkout', directory: false }),
          }).pipe(
            Layer.provide(
              Layer.succeed(CheckoutInspection, {
                branches: () =>
                  outcome(() => new CheckoutInspectionError({ code: 'not-repository', message: secret }))(mode),
              } as unknown as CheckoutInspection['Service']),
            ),
          ),
          client => client['checkout:branches']({ projectId }),
        ),
      )
      expectBoundary(
        results,
        {
          domain: { _tag: 'CheckoutInspectionRpcError', code: 'not-repository', message: 'Not a Git repository.' },
          generic: { _tag: 'CheckoutInspectionRpcError', code: 'failed' },
          interrupted: { _tag: 'CheckoutInspectionRpcError', code: 'failed' },
        },
        'rpc.checkout-inspection',
      )
    }),
  )

  it.effect('pull requests: maps a forge code to its code', () =>
    Effect.gen(function* () {
      const results = yield* eachMode(mode =>
        call(
          WorkspacePullRequestRpcGroup,
          workspacePullRequestHandlers({ resolveCheckoutPath: () => Effect.succeed('C:/checkout') }).pipe(
            Layer.provide(
              Layer.succeed(WorkspacePullRequests, {
                list: () => outcome(() => new WorkspacePullRequestError({ code: 'timeout', message: secret }))(mode),
              } as unknown as WorkspacePullRequests['Service']),
            ),
          ),
          client => client['pull-requests:list']({ projectId }),
        ),
      )
      expectBoundary(
        results,
        {
          domain: { _tag: 'WorkspacePullRequestRpcError', code: 'timeout' },
          generic: { _tag: 'WorkspacePullRequestRpcError', code: 'failed' },
          interrupted: { _tag: 'WorkspacePullRequestRpcError', code: 'failed' },
        },
        'rpc.pull-requests',
      )
    }),
  )

  it.effect('side chats: keeps a side chat error, reports everything else as unavailable', () =>
    Effect.gen(function* () {
      const results = yield* eachMode(mode =>
        call(
          WorkspaceSideChatRpcGroup,
          workspaceSideChatHandlers.pipe(
            Layer.provide(
              Layer.succeed(WorkspaceSideChats, {
                get: () =>
                  outcome(() => new SideChatError({ code: 'not-found', message: 'Side chat was not found.' }))(mode),
              } as unknown as WorkspaceSideChats['Service']),
            ),
            Layer.provide(hostWith({})),
            Layer.provide(NodeServices.layer),
          ),
          client => client['sideChat:get']({ id: 'side-chat-1' }),
        ),
      )
      expectBoundary(
        results,
        {
          domain: { _tag: 'SideChatError', code: 'not-found' },
          generic: { _tag: 'SideChatError', code: 'unavailable', message: 'Side chats are unavailable.' },
          interrupted: { _tag: 'SideChatError', code: 'unavailable' },
        },
        'rpc.side-chats',
      )
    }),
  )

  it.effect('delegations: reports unknown failures as unavailable', () =>
    Effect.gen(function* () {
      const results = yield* eachMode(mode =>
        call(
          WorkspaceDelegationRpcGroup,
          workspaceDelegationHandlers.pipe(
            Layer.provide(
              hostWith({
                getDelegation: () =>
                  outcome(() => new WorkspaceStoreError({ code: 'database-unavailable', message: secret }))(mode),
              }),
            ),
            Layer.provide(NodeServices.layer),
          ),
          client => client['delegation:get']({ delegationId: delegationIdSchema.make('delegation-1') }),
        ),
      )
      // A store error is not part of the delegation contract, so even the "domain" case is unexpected and logged.
      expect(typedError(results.domain.exit)).toMatchObject({ _tag: 'DelegationError', code: 'unavailable' })
      expect(boundaryRecords(results.domain.records)).toMatchObject([{ fields: { kind: 'unexpected-failure' } }])
      expect(typedError(results.defect.exit)).toMatchObject({ _tag: 'DelegationError', code: 'unavailable' })
      expect(boundaryRecords(results.defect.records)).toMatchObject([{ fields: { kind: 'defect' } }])
      expect(typedError(results.interrupt.exit)).toMatchObject({ _tag: 'DelegationError', code: 'unavailable' })
    }),
  )

  it.effect('devices: keeps a device error, reports everything else as command-failed', () =>
    Effect.gen(function* () {
      const results = yield* eachMode(mode =>
        call(
          WorkspaceDeviceRpcGroup,
          workspaceDeviceHandlers().pipe(
            Layer.provide(
              Layer.succeed(WorkspaceDevices, {
                list: outcome(
                  () => new WorkspaceDeviceError({ code: 'timeout', message: workspaceDeviceMessages.timeout }),
                )(mode),
              } as unknown as WorkspaceDevices['Service']),
            ),
          ),
          client => client['devices:list']({}),
        ),
      )
      expectBoundary(
        results,
        {
          domain: { _tag: 'WorkspaceDeviceError', code: 'timeout' },
          generic: { _tag: 'WorkspaceDeviceError', code: 'command-failed' },
          interrupted: { _tag: 'WorkspaceDeviceError', code: 'command-failed' },
        },
        'rpc.devices',
      )
    }),
  )

  it.effect('ACP registry: maps a reason to its code, logs defects, lets interruption cancel', () =>
    Effect.gen(function* () {
      const results = yield* eachMode(mode =>
        call(
          AcpRegistryRpcGroup,
          acpRegistryHandlers().pipe(
            Layer.provide(
              Layer.succeed(AcpRegistry, {
                search: () => outcome(() => new AcpRegistryError({ reason: 'download-failed', detail: secret }))(mode),
              } as unknown as AcpRegistry['Service']),
            ),
          ),
          client => client['acpRegistry:search']({ query: 'agent' }),
        ),
      )
      expectBoundary(
        results,
        {
          domain: { _tag: 'AcpRegistryRpcError', code: 'install-failed' },
          generic: { _tag: 'AcpRegistryRpcError', code: 'unavailable' },
          interrupted: 'propagates',
        },
        'rpc.acp-registry',
      )
    }),
  )

  it.effect('harness maintenance: maps a maintenance code, reports a defect as check-failed', () =>
    Effect.gen(function* () {
      const results = yield* eachMode(mode =>
        call(
          HarnessMaintenanceRpcGroup,
          harnessMaintenanceHandlers().pipe(
            Layer.provide(
              Layer.succeed(HarnessMaintenance, {
                list: Effect.succeed([]),
                check: () => outcome(() => new HarnessMaintenanceError({ code: 'busy' }))(mode),
              } as unknown as HarnessMaintenance['Service']),
            ),
          ),
          client => client['harnessMaintenance:check']({}),
        ),
      )
      expectBoundary(
        results,
        {
          domain: { _tag: 'HarnessMaintenanceRpcError', code: 'busy' },
          generic: { _tag: 'HarnessMaintenanceRpcError', code: 'check-failed' },
          interrupted: 'propagates',
        },
        'rpc.harness-maintenance',
      )
    }),
  )
})
