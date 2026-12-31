import {
  SupervisedRpcWorker,
  type SupervisedRpcWorkerStatus,
  type SupervisedRpcWorkerUseOptions,
} from '@watchtower/infrastructure/runtime/supervised-rpc-worker'
import type { HostCapabilityRpcGroup } from '@watchtower/shared/rpc/host'
import type { ServerConnectionError } from '@watchtower/shared/rpc/server-socket'
import * as Context from 'effect/Context'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as ChildProcessSpawner from 'effect/process/ChildProcessSpawner'
import * as Ref from 'effect/Ref'
import type * as Rpc from 'effect/rpc/Rpc'
import type * as RpcGroup from 'effect/rpc/RpcGroup'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import * as SubscriptionRef from 'effect/SubscriptionRef'

import { connectServerHost, type ServerHostClient } from './server-host.js'
import { launchServer, type LaunchServerOptions, type ServerExit, type ServerProcessError } from './server-process.js'

const serverUnavailableMessages = {
  unavailable: 'The Watchtower server is not serving.',
  overloaded: 'The Watchtower server is busy.',
} as const

export class ServerUnavailableError extends Schema.TaggedError<ServerUnavailableError>()('ServerUnavailableError', {
  reason: Schema.Literals(['unavailable', 'overloaded']),
}) {
  override get message(): string {
    return serverUnavailableMessages[this.reason]
  }
}

export interface ServerGeneration {
  readonly port: number
  readonly host: ServerHostClient
}

export interface ServerSupervisorService {
  /** Refused while the server starts, restarts or stops. */
  readonly use: <A, E, R>(
    call: (host: ServerHostClient) => Effect.Effect<A, E, R>,
    options?: SupervisedRpcWorkerUseOptions,
  ) => Effect.Effect<A, E | ServerUnavailableError, R>
  /** None while the server starts or restarts. */
  readonly current: Effect.Effect<Option.Option<ServerGeneration>>
  /** The current one first, so a subscription to the server re-subscribes on each. */
  readonly generations: Stream.Stream<ServerGeneration>
  readonly status: SubscriptionRef.SubscriptionRef<SupervisedRpcWorkerStatus>
  /** How the last generation's process ended, once one did. */
  readonly lastExit: Effect.Effect<Option.Option<ServerExit>>
}

/**
 * One generation at a time (ADR 0060). Tokens stay the same across restarts, so windows can reconnect to the new port.
 */
export class ServerSupervisor extends Context.Service<ServerSupervisor, ServerSupervisorService>()(
  'watchtower/main/ServerSupervisor',
) {}

export interface ServerSupervisorOptions<R> {
  readonly launch: LaunchServerOptions
  readonly hostToken: string
  readonly capabilities: Layer.Layer<Rpc.ToHandler<RpcGroup.Rpcs<typeof HostCapabilityRpcGroup>>, never, R>
  /** Bounds the whole stop: draining calls, the shutdown request and the process exit. */
  readonly stopBudget: Duration.Input
}

/** A handful of tray, preview and updater calls at most. */
const CAPACITY = 32
/** How long to wait for the process exit that usually follows a dropped connection. */
const EXIT_GRACE = Duration.seconds(2)

export const ServerSupervisorLive = <R>(
  options: ServerSupervisorOptions<R>,
): Layer.Layer<
  ServerSupervisor,
  ServerProcessError | ServerConnectionError,
  ChildProcessSpawner.ChildProcessSpawner | R
> =>
  Layer.effect(
    ServerSupervisor,
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      // The handlers hold no per-connection state, so one build serves every generation.
      const capabilities = Layer.succeedContext(yield* Layer.build(options.capabilities))
      const current = yield* SubscriptionRef.make<Option.Option<ServerGeneration>>(Option.none())
      const lastExit = yield* Ref.make<Option.Option<ServerExit>>(Option.none())

      const spawn = Effect.gen(function* () {
        yield* Ref.set(lastExit, Option.none())
        const server = yield* launchServer(options.launch)
        const connection = yield* connectServerHost(server.port, options.hostToken, capabilities)
        const generation: ServerGeneration = { port: server.port, host: connection.client }
        yield* SubscriptionRef.set(current, Option.some(generation))
        const exited = Effect.flatMap(server.exited, exit => Ref.set(lastExit, Option.some(exit)))
        // Record the exit and any reported failure before the supervisor decides on a restart.
        const failed = Effect.raceFirst(Effect.asVoid(server.exited), connection.closed).pipe(
          Effect.andThen(Effect.timeoutOption(exited, EXIT_GRACE)),
          Effect.andThen(
            SubscriptionRef.update(current, serving =>
              Option.isSome(serving) && serving.value === generation ? Option.none() : serving,
            ),
          ),
        )
        return { client: generation, failed, close: (remaining: Duration.Duration) => server.stop(remaining) }
      }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner))

      const supervisor = yield* SupervisedRpcWorker.make({
        spawn: () => spawn,
        capacity: CAPACITY,
        respawn: true,
        drainTimeout: options.stopBudget,
        // The end of stdin is the backstop.
        shutdown: generation => generation.host['host:shutdown'](),
        refused: reason => new ServerUnavailableError({ reason }),
      })

      return ServerSupervisor.of({
        use: <A, E, R>(
          call: (host: ServerHostClient) => Effect.Effect<A, E, R>,
          useOptions?: SupervisedRpcWorkerUseOptions,
        ) => supervisor.use(generation => call(generation.host), useOptions),
        current: SubscriptionRef.get(current),
        generations: SubscriptionRef.changes(current).pipe(
          Stream.flatMap(serving => (Option.isSome(serving) ? Stream.succeed(serving.value) : Stream.empty)),
        ),
        status: supervisor.status,
        lastExit: Ref.get(lastExit),
      })
    }),
  )
