import { MAX_FRAME_CHARS, type RpcMessagePort, RpcPortError } from '@watchtower/shared/rpc/port-protocol'
import { sshCommandLine } from '@watchtower/shared/rpc/ssh-command'
import { bridgeGreetingSchema, type MachineProblem, machineProblemSchema } from '@watchtower/shared/schemas/machines'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as ChildProcess from 'effect/process/ChildProcess'
import * as Queue from 'effect/Queue'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'

export class MachineConnectionError extends Schema.TaggedError<MachineConnectionError>()('MachineConnectionError', {
  problem: machineProblemSchema,
}) {}

/** Covers the SSH sign-in and the remote command's start. */
const GREETING_TIMEOUT = '30 seconds'
const OUTBOX_CAPACITY = 64

const SSH_OPTIONS = [
  // Nobody is there to answer a prompt.
  'BatchMode=yes',
  'ConnectTimeout=15',
  // Notices a machine that went to sleep within a minute.
  'ServerAliveInterval=15',
  'ServerAliveCountMax=3',
].flatMap(option => ['-o', option])

/** What the exit code of `ssh`, or of the command it ran, says. */
const PROBLEM_OF_EXIT: Readonly<Record<number, MachineProblem>> = {
  4: 'not-running',
  // PowerShell and cmd, when they do not find the command.
  0: 'not-installed',
  1: 'not-installed',
  127: 'not-installed',
  255: 'unreachable',
}

const decodeGreeting = Schema.decodeUnknownEffect(Schema.fromJsonString(bridgeGreetingSchema))

/**
 * One connection to another machine's server, through `watchtower bridge` over the user's SSH: the other side's token
 * stays there and no port is opened on either. Lives as long as the scope.
 */
export const connectMachine = Effect.fn('MachineConnection.connect')(function* (host: string, appVersion: string) {
  const outbox = yield* Queue.bounded<string>(OUTBOX_CAPACITY)
  const inbox = yield* Queue.bounded<string>(1)
  const closed = yield* Deferred.make<undefined>()
  const failWith = (problem: MachineProblem) => new MachineConnectionError({ problem })
  const ssh = yield* ChildProcess.make('ssh', [...SSH_OPTIONS, '-T', '--', host, sshCommandLine({ host, args: ['bridge'] })], {
    extendEnv: true,
    stdin: Stream.fromQueue(outbox).pipe(
      Stream.map(frame => `${frame}\n`),
      Stream.encodeText,
    ),
    stderr: 'ignore',
  }).pipe(Effect.mapError(() => failWith('unreachable')))
  let unfinished = 0
  yield* ssh.stdout.pipe(
    Stream.decodeText(),
    Stream.tap(chunk => {
      const lastBreak = chunk.lastIndexOf('\n')
      unfinished = lastBreak < 0 ? unfinished + chunk.length : chunk.length - lastBreak - 1
      return unfinished > MAX_FRAME_CHARS ? Effect.fail('frame-too-large' as const) : Effect.void
    }),
    Stream.splitLines,
    Stream.runForEach(line => Queue.offer(inbox, line)),
    Effect.ignore,
    Effect.andThen(Effect.sync(() => Deferred.doneUnsafe(closed, Exit.succeed(undefined)))),
    Effect.forkScoped,
  )
  const ended = Deferred.await(closed).pipe(
    Effect.andThen(ssh.exitCode),
    Effect.orElseSucceed(() => 255),
    Effect.flatMap(code => Effect.fail(failWith(PROBLEM_OF_EXIT[code] ?? 'different-version'))),
  )
  const greeting = yield* Queue.take(inbox).pipe(
    Effect.flatMap(decodeGreeting),
    Effect.mapError(() => failWith('different-version')),
    Effect.raceFirst(ended),
    Effect.timeoutOrElse({ duration: GREETING_TIMEOUT, orElse: () => Effect.fail(failWith('unreachable')) }),
  )
  if (greeting.appVersion !== appVersion) return yield* failWith('different-version')

  const close = Effect.asVoid(Deferred.succeed(closed, undefined))
  const scope = yield* Effect.scope
  return {
    send: frame =>
      Deferred.isDone(closed).pipe(
        Effect.flatMap(isClosed =>
          isClosed ? Effect.fail(new RpcPortError({ code: 'closed' })) : Queue.offer(outbox, frame),
        ),
        Effect.asVoid,
      ),
    subscribe: (_receive, offer) =>
      Queue.take(inbox).pipe(
        Effect.flatMap(offer),
        Effect.forever,
        Effect.forkIn(scope),
        Effect.map(reader => () => reader.interruptUnsafe()),
      ),
    subscribeClose: onClose =>
      Deferred.await(closed).pipe(
        Effect.andThen(Effect.sync(onClose)),
        Effect.forkIn(scope),
        Effect.map(watcher => () => watcher.interruptUnsafe()),
      ),
    close: () => close,
  } satisfies RpcMessagePort
})
