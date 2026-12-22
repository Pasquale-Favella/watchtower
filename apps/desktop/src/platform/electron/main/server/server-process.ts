import {
  type ServerBootstrap,
  serverBootstrapSchema,
  type ServerFatalCode,
  serverFatalCodeSchema,
  serverProcessLineSchema,
} from '@watchtower/shared/rpc/host'
import * as Deferred from 'effect/Deferred'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Fiber from 'effect/Fiber'
import * as Option from 'effect/Option'
import * as ChildProcess from 'effect/process/ChildProcess'
import * as ChildProcessSpawner from 'effect/process/ChildProcessSpawner'
import * as Ref from 'effect/Ref'
import * as Schema from 'effect/Schema'
import type * as Scope from 'effect/Scope'
import * as Stream from 'effect/Stream'

/** The Watchtower server has this long to open its endpoint; the db-worker boots after it listens. */
const START_TIMEOUT = Duration.seconds(30)
/** A server that outlives its stop budget is killed; the kill itself waits this long before escalating. */
const KILL_GRACE = Duration.seconds(1)

const encodeBootstrap = Schema.encodeSync(Schema.fromJsonString(serverBootstrapSchema))
const decodeLine = Schema.decodeUnknownOption(Schema.fromJsonString(serverProcessLineSchema))
const encoder = new TextEncoder()

const serverProcessMessages = {
  'spawn-failed': 'The Watchtower server could not be started.',
  'start-timeout': 'The Watchtower server did not start in time.',
  exited: 'The Watchtower server exited.',
  fatal: 'The Watchtower server stopped on a failure it cannot recover from.',
} as const

/** The server process could not start, or stopped. `fatal` is the code the server reported before it exited. */
export class ServerProcessError extends Schema.TaggedError<ServerProcessError>()('ServerProcessError', {
  code: Schema.Literals(['spawn-failed', 'start-timeout', 'exited', 'fatal']),
  fatal: Schema.optional(serverFatalCodeSchema),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return serverProcessMessages[this.code]
  }
}

/** How a server process ended. */
export interface ServerExit {
  /** The exit code; undefined when a signal ended it. */
  readonly code: number | undefined
  /** The failure the server reported on stdout before it exited, if any. */
  readonly fatal: ServerFatalCode | undefined
}

export interface ServerProcess {
  readonly port: number
  /** Completes once the process exits. */
  readonly exited: Effect.Effect<ServerExit>
  /** Asks the server to shut down (the end of its stdin) and waits up to `budget` for it to exit, then kills it. */
  readonly stop: (budget: Duration.Duration) => Effect.Effect<void>
}

export interface LaunchServerOptions {
  /** The bundled server entry (`out/server/bin.js`). */
  readonly entry: string
  /** Electron's own binary: run as Node, it carries the native modules built for Electron's ABI. */
  readonly execPath: string
  readonly bootstrap: ServerBootstrap
  /** Echoes the server's development log (its stderr); packaged builds discard it. */
  readonly log?: ((chunk: Uint8Array) => Effect.Effect<void>) | undefined
  readonly startTimeout?: Duration.Input | undefined
}

/**
 * Starts one Watchtower server process (ADR 0060) and succeeds once it listens. The bootstrap, with its connection
 * tokens, goes over stdin and never through the environment, which every agent process would inherit; stdin then
 * stays open, and its end is the server's shutdown request, so an exiting shell never leaves it behind. Stdout carries
 * only the server's JSON lines. Closing the scope kills a process that is still running.
 */
export const launchServer: (
  options: LaunchServerOptions,
) => Effect.Effect<ServerProcess, ServerProcessError, ChildProcessSpawner.ChildProcessSpawner | Scope.Scope> =
  Effect.fn('ServerProcess.launch')(function* (options: LaunchServerOptions) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const stopRequested = yield* Deferred.make<undefined>()
    const listening = yield* Deferred.make<number>()
    const fatal = yield* Ref.make<Option.Option<ServerFatalCode>>(Option.none())

    const stdin = Stream.concat(
      Stream.succeed(encoder.encode(`${encodeBootstrap(options.bootstrap)}\n`)),
      Stream.fromEffectDrain(Deferred.await(stopRequested)),
    )
    const handle = yield* spawner
      .spawn(
        ChildProcess.make(options.execPath, [options.entry, '--stdio-bootstrap'], {
          env: { ELECTRON_RUN_AS_NODE: '1' },
          extendEnv: true,
          stdin,
          stdout: 'pipe',
          stderr: options.log ? 'pipe' : 'ignore',
          windowsHide: true,
          forceKillAfter: KILL_GRACE,
        }),
      )
      .pipe(Effect.mapError(cause => new ServerProcessError({ code: 'spawn-failed', cause })))

    const reader = yield* handle.stdout.pipe(
      Stream.decodeText,
      Stream.splitLines,
      Stream.runForEach(line => {
        const decoded = decodeLine(line)
        if (Option.isNone(decoded)) return Effect.void
        const message = decoded.value
        return message._tag === 'Listening'
          ? Deferred.succeed(listening, message.port)
          : Ref.set(fatal, Option.some(message.code))
      }),
      Effect.ignore,
      Effect.forkScoped,
    )
    const log = options.log
    if (log) yield* handle.stderr.pipe(Stream.runForEach(log), Effect.ignore, Effect.forkScoped)

    // A Fatal line precedes the exit, so the exit is read once stdout ended.
    const exited: Effect.Effect<ServerExit> = Effect.gen(function* () {
      const code = yield* handle.exitCode.pipe(Effect.option)
      yield* Fiber.await(reader)
      return {
        code: Option.isSome(code) ? Number(code.value) : undefined,
        fatal: Option.getOrUndefined(yield* Ref.get(fatal)),
      }
    })

    const exitedDuringStart = Effect.flatMap(exited, exit =>
      Effect.fail(
        exit.fatal
          ? new ServerProcessError({ code: 'fatal', fatal: exit.fatal })
          : new ServerProcessError({ code: 'exited' }),
      ),
    )
    const port = yield* Effect.raceFirst(Deferred.await(listening), exitedDuringStart).pipe(
      Effect.timeoutOrElse({
        duration: options.startTimeout ?? START_TIMEOUT,
        orElse: () => Effect.fail(new ServerProcessError({ code: 'start-timeout' })),
      }),
    )

    const stop = Effect.fn('ServerProcess.stop')(function* (budget: Duration.Duration) {
      yield* Deferred.succeed(stopRequested, undefined)
      const ended = yield* Effect.timeoutOption(exited, budget)
      if (Option.isNone(ended)) yield* Effect.ignore(handle.kill({ forceKillAfter: KILL_GRACE }))
    })

    return { port, exited, stop } satisfies ServerProcess
  })
