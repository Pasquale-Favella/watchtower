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
import type { PlatformError } from 'effect/PlatformError'
import * as ChildProcess from 'effect/process/ChildProcess'
import * as ChildProcessSpawner from 'effect/process/ChildProcessSpawner'
import * as Ref from 'effect/Ref'
import * as Result from 'effect/Result'
import * as Schema from 'effect/Schema'
import type * as Scope from 'effect/Scope'
import * as Stream from 'effect/Stream'

/** Time to open the endpoint; the db-worker boots after that. */
const START_TIMEOUT = Duration.seconds(30)
/** Applies after a server outlives its stop budget and is killed. */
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

export class ServerProcessError extends Schema.TaggedError<ServerProcessError>()('ServerProcessError', {
  code: Schema.Literals(['spawn-failed', 'start-timeout', 'exited', 'fatal']),
  fatal: Schema.optional(serverFatalCodeSchema),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return serverProcessMessages[this.code]
  }
}

export interface ServerExit {
  /** Undefined when a signal ended it. */
  readonly code: number | undefined
  readonly signal: string | undefined
  readonly fatal: ServerFatalCode | undefined
}

/** A log code for how a server was lost; without an exit, its connection closed while the process lived on. */
export function serverLostCode(exit: ServerExit | undefined): string {
  if (!exit) return 'connection-closed'
  return exit.fatal ?? exit.signal ?? `exit-${exit.code ?? 'unknown'}`
}

/** The spawner names the signal only in the message of its error. */
const signalOf = (error: PlatformError): string | undefined =>
  /signal: '(SIG[A-Z0-9]+)'/.exec(String(error.reason.cause))?.[1]

export interface ServerProcess {
  readonly port: number
  readonly exited: Effect.Effect<ServerExit>
  /** Ending its stdin asks the server to shut down; it is killed after `budget`. */
  readonly stop: (budget: Duration.Duration) => Effect.Effect<void>
}

export interface LaunchServerOptions {
  readonly entry: string
  /** Electron's own binary run as Node: the native modules are built for its ABI. */
  readonly execPath: string
  readonly bootstrap: ServerBootstrap
  /** Receives stderr; packaged builds discard it. */
  readonly log?: ((chunk: Uint8Array) => Effect.Effect<void>) | undefined
  readonly startTimeout?: Duration.Input | undefined
}

/**
 * Succeeds once the server listens (ADR 0060). The bootstrap holds tokens, so it goes over stdin: every agent process
 * would inherit the environment. Stdin stays open because its end is the shutdown request, so an exiting shell never
 * leaves the server behind.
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

    // A Fatal line precedes the exit, so read the exit once stdout ended.
    const exited: Effect.Effect<ServerExit> = Effect.gen(function* () {
      const code = yield* Effect.result(handle.exitCode)
      yield* Fiber.await(reader)
      return {
        code: Result.isSuccess(code) ? Number(code.success) : undefined,
        signal: Result.isFailure(code) ? signalOf(code.failure) : undefined,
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
