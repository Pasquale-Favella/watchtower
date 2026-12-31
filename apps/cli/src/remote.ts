import * as Effect from 'effect/Effect'
import * as ChildProcess from 'effect/process/ChildProcess'
import * as Runtime from 'effect/Runtime'
import * as Schema from 'effect/Schema'
import * as Stdio from 'effect/Stdio'

import { SSH_NAME_VARIABLE } from './command-name.js'
import { CliFailure } from './failure.js'

export interface RemoteInvocation {
  readonly host: string
  /** The command as typed, without its `--on`. */
  readonly args: readonly string[]
}

/** Where `service install` puts the command: an SSH command does not read the profile that extends PATH. */
const REMOTE_COMMAND = '~/.local/bin/watchtower'

const SSH_FAILED = 255
const COMMAND_NOT_FOUND = 127

/** The command on the other machine failed and has already said why. */
class RemoteFailure extends Schema.TaggedError<RemoteFailure>()('RemoteFailure', { code: Schema.Int }) {
  override readonly [Runtime.errorReported] = false

  override get [Runtime.errorExitCode](): number {
    return this.code
  }
}

/** Null when the command is for this machine. Read before parsing, since the other machine's version parses it. */
export function remoteInvocation(args: readonly string[]): RemoteInvocation | null {
  const end = args.indexOf('--')
  const index = args.findIndex((arg, at) => (end < 0 || at < end) && (arg === '--on' || arg.startsWith('--on=')))
  const flag = args[index]
  if (flag === undefined) return null
  const separate = flag === '--on'
  const host = separate ? args[index + 1] : flag.slice('--on='.length)
  // An empty host, as from an unset variable, must not run the command here.
  return { host: host ?? '', args: args.toSpliced(index, separate ? 2 : 1) }
}

/** Literal in sh and in fish, which reads a backslash inside single quotes. */
const quoted = (arg: string): string => `'${arg.replace(/['\\]/g, char => `'\\${char}'`)}'`

export function sshArguments({ host, args }: RemoteInvocation, terminal: boolean): readonly string[] {
  return [
    terminal ? '-t' : '-T',
    '--',
    host,
    [`${SSH_NAME_VARIABLE}=${quoted(host)}`, REMOTE_COMMAND, ...args.map(quoted)].join(' '),
  ]
}

/** Runs the command on another machine through the user's own SSH setup: its names, keys and known hosts. */
export const runRemote = Effect.fn('Remote.run')(function* (invocation: RemoteInvocation) {
  const { host, args } = invocation
  if (!host) return yield* CliFailure.failed('Write the machine after --on, as you would after ssh.')
  const stdio = yield* Stdio.Stdio
  const terminal = (yield* stdio.stdinIsTerminal) && (yield* stdio.stdoutIsTerminal)
  const ssh = yield* ChildProcess.make('ssh', sshArguments(invocation, terminal), {
    extendEnv: true,
    // Otherwise SSH would swallow the input of a script that calls this in a loop.
    stdin: terminal || args.includes('--stdin') ? 'inherit' : 'ignore',
    stdout: 'inherit',
    stderr: 'inherit',
    // In a session of its own SSH could not ask for a password.
    detached: false,
  }).pipe(Effect.mapError(() => CliFailure.failed('The ssh command was not found on this machine.')))
  const code = yield* ssh.exitCode.pipe(Effect.orElseSucceed(() => SSH_FAILED))
  if (code === SSH_FAILED)
    return yield* CliFailure.failed(`The SSH connection to ${host} failed or was cut. Agents there keep working.`)
  if (code === COMMAND_NOT_FOUND)
    return yield* CliFailure.failed(
      `Watchtower is not installed on ${host}. On that machine, run "pnpm cli service install" in the Watchtower repository.`,
    )
  if (code !== 0) return yield* new RemoteFailure({ code })
}, Effect.scoped)
