import { AgentDriver } from '@watchtower/core/ports/agent-driver'
import { AgentDriverRegistry } from '@watchtower/core/ports/agent-driver-registry'
import { NodePlatformLive } from '@watchtower/infrastructure/platform/platform-live'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Cause from 'effect/Cause'
import * as Context from 'effect/Context'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Fiber from 'effect/Fiber'
import * as Layer from 'effect/Layer'

import { ShutdownGate } from '@/platform/electron/main/shutdown-gate.js'
import { WorkspaceConnections, WorkspaceHostLive } from '@/platform/electron/main/workspace/host.js'

const interruptedOnly = <A, E>(exit: Exit.Exit<A, E>): boolean =>
  Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)

describe('connection inspection during quit', () => {
  it.effect('interrupts an inspection in flight when the quit begins and starts no agent after it', () =>
    Effect.gen(function* () {
      const connecting = yield* Deferred.make<undefined>()
      const agents: string[] = []
      const drivers = AgentDriverRegistry.fromDrivers([
        AgentDriver.of({
          driverId: 'acp',
          // Connecting is where the agent process starts.
          connect: () =>
            Effect.sync(() => agents.push('spawn')).pipe(
              Effect.andThen(Deferred.succeed(connecting, undefined)),
              Effect.andThen(Effect.never),
              Effect.onInterrupt(() => Effect.sync(() => agents.push('stopped'))),
            ),
        }),
      ])
      const context = yield* Layer.build(
        WorkspaceHostLive({
          filename: 'unused.db',
          workerPath: 'unused-worker.js',
          loadConnections: () =>
            Effect.succeed([{ id: 'test-connection', driverId: 'acp', command: 'fake-agent', args: [] }]),
          loadDrivers: () => Effect.succeed(drivers),
        }).pipe(Layer.provideMerge(ShutdownGate.layer), Layer.provide(NodePlatformLive)),
      )
      const connections = Context.get(context, WorkspaceConnections)
      const gate = Context.get(context, ShutdownGate)

      const inspecting = yield* Effect.forkChild(connections.inspect('test-connection'))
      yield* Deferred.await(connecting)
      yield* gate.begin
      expect(interruptedOnly(yield* Fiber.await(inspecting))).toBe(true)
      expect(agents).toEqual(['spawn', 'stopped'])

      // A picker opened, or a refresh requested, after the quit began starts no agent process.
      expect(interruptedOnly(yield* Effect.exit(connections.inspect('test-connection', { refresh: true })))).toBe(true)
      expect(agents).toEqual(['spawn', 'stopped'])
    }).pipe(Effect.provide(NodePlatformLive)),
  )
})
