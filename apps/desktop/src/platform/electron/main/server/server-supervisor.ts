import {
  SupervisedRpcWorker,
  type SupervisedRpcWorkerStatus,
  type SupervisedRpcWorkerUseOptions,
} from '@watchtower/infrastructure/runtime/supervised-rpc-worker'
import type { HostCapabilityRpcGroup } from '@watchtower/shared/rpc/host'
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

import { connectServerHost, type ServerConnectionError, type ServerHostClient } from './server-host.js'
import { launchServer, type LaunchServerOptions, type ServerExit, type ServerProcessError } from './server-process.js'

const serverUnavailableMessages = {
  unavailable: 'The Watchtower server is not serving.',
  overloaded: 'The Watchtower server is busy.',
} as const

/** The supervisor refused a call: the server is starting, restarting or stopping, or too many calls are open. */
export class ServerUnavailableError extends Schema.TaggedError<ServerUnavailableError>()('ServerUnavailableError', {
  reason: Schema.Literals(['unavailable', 'overloaded']),
}) {
  override get message(): string {
    return serverUnavailableMessages[this.reason]
  }
}

/** One running server: its port and the shell's host client of it. */
export interface ServerGeneration {
  readonly port: number
  readonly host: ServerHostClient
}

export interface ServerSupervisorService {
  /** Runs one call on the serving generation's host client. Refused while the server starts, restarts or stops. */
  readonly use: <A, E, R>(
    call: (host: ServerHostClient) => Effect.Effect<A, E, R>,
    options?: SupervisedRpcWorkerUseOptions,
  ) => Effect.Effect<A, E | ServerUnavailableError, R>
  /** The serving generation; none while the server starts or restarts. */
  readonly current: Effect.Effect<Option.Option<ServerGeneration>>
  /** Each generation once it serves, the current one first: a subscription to the server re-subscribes on it. */
  readonly generations: Stream.Stream<ServerGeneration>
  readonly status: SubscriptionRef.SubscriptionRef<SupervisedRpcWorkerStatus>
  /** How the last generation's process ended, once one did. */
  readonly lastExit: Effect.Effect<Option.Option<ServerExit>>
}

/**
 * The Watchtower server process, supervised by the shell (ADR 0060): one generation at a time, each a server process
 * and the shell's two connections to it (its host client, and its native capabilities served back). A generation that
 * fails after it served (the process exits or a connection drops) is replaced with the shared crash-respawn backoff;
 * the tokens stay the same, and windows reconnect to the new port. Closing the layer asks the server to shut down,
 * waits for it within the stop budget and kills it after.
 */
export class ServerSupervisor extends Context.Service<ServerSupervisor, ServerSupervisorService>()(
  'watchtower/main/ServerSupervisor',
) {}

export interface ServerSupervisorOptions<R> {
  readonly launch: LaunchServerOptions
  /** The host role's connection token. */
  readonly hostToken: string
  /** What the shell serves on its capability connection. */
  readonly capabilities: Layer.Layer<Rpc.ToHandler<RpcGroup.Rpcs<typeof HostCapabilityRpcGroup>>, never, R>
  /** Bounds the whole stop: draining calls, the shutdown request and the process exit. */
  readonly stopBudget: Duration.Input
}

/** Concurrent shell calls to the server: a handful of tray, preview and updater calls at most. */
const CAPACITY = 32
/** A dropped connection is read with the process exit that usually follows it, when it comes this soon. */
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
      // The handlers hold no per-connection state: they are built once and serve every generation.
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
        // The generation ends with its process or either connection; the exit, and any failure the server reported,
        // is recorded before the supervisor decides on a restart.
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
        // The server drains its sessions, workers and agents; the end of its stdin is the backstop.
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
