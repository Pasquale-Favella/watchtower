import { CommandError, CommandRunner } from '@watchtower/core/ports/process'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'

import { CommandRunnerLiveLayer } from './command-runner-live.js'
import type { HarnessAuthStatus } from './detect.js'

/**
 * The CLI prints valid JSON on stdout even when it exits non-zero (logged out exits 1), so the exit code is
 * ignored. Only `loggedIn` is read: no token material is parsed or stored.
 */

/** Matches `AUTH_STATUS_PROBE_TIMEOUT_MS` in claude-agent-acp, so a hung CLI cannot wedge harness detection. */
export const CLAUDE_AUTH_PROBE_TIMEOUT_MS = 5000

/** Must resolve with stdout even on a non-zero exit; rejects only when nothing could run. */
export type AuthProbeExec = (command: string, args: readonly string[]) => Promise<{ stdout: string }>

const PROBE_COMMAND = 'claude'
const PROBE_ARGS: readonly string[] = ['auth', 'status', '--json']

function statusFromStdout(stdout: string): HarnessAuthStatus {
  let parsed: unknown
  try {
    parsed = JSON.parse(stdout)
  } catch {
    return 'unknown'
  }
  if (typeof parsed !== 'object' || parsed === null) return 'unknown'
  const record = parsed as Record<string, unknown>
  if (record.loggedIn === true) return 'configured'
  if (record.loggedIn === false) return 'unauthenticated'
  return 'unknown'
}

/** The outer deadline holds even behind a runner that ignores `timeoutMs`. */
function captureStdout(
  command: string,
  args: readonly string[],
  env?: Record<string, string>,
): Effect.Effect<string, CommandError, CommandRunner> {
  return Effect.gen(function* () {
    const runner = yield* CommandRunner
    const outcome = yield* runner
      .run(command, args, { timeoutMs: CLAUDE_AUTH_PROBE_TIMEOUT_MS, ...(env ? { env } : {}) })
      .pipe(Effect.timeoutOption(Duration.millis(CLAUDE_AUTH_PROBE_TIMEOUT_MS)))
    if (Option.isNone(outcome)) {
      return yield* new CommandError({
        reason: 'timeout',
        message: `auth probe timed out after ${CLAUDE_AUTH_PROBE_TIMEOUT_MS}ms`,
        command,
      })
    }
    return outcome.value.stdout
  })
}

export function runClaudeAuthProbe(
  command: string,
  args: readonly string[],
  env?: Record<string, string>,
): Effect.Effect<HarnessAuthStatus, never, CommandRunner> {
  return captureStdout(command, args, env).pipe(
    Effect.map(statusFromStdout),
    Effect.catchTag('CommandError', (): Effect.Effect<HarnessAuthStatus> => Effect.succeed('unknown')),
  )
}

/**
 * Promise boundary: using the main runtime here would be an import cycle (MainLive, HarnessProbe, probeHarness,
 * this module).
 */
function defaultExec(command: string, args: readonly string[]): Promise<{ stdout: string }> {
  return Effect.runPromise(
    captureStdout(command, args).pipe(
      Effect.map(stdout => ({ stdout })),
      Effect.provide(CommandRunnerLiveLayer),
    ),
  )
}

/** Never rejects. */
export async function probeClaudeAuthStatus(exec: AuthProbeExec = defaultExec): Promise<HarnessAuthStatus> {
  try {
    const { stdout } = await exec(PROBE_COMMAND, PROBE_ARGS)
    return statusFromStdout(stdout)
  } catch {
    return 'unknown'
  }
}
