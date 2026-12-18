import { type ChildProcessWithoutNullStreams, spawn as spawnProcess } from 'node:child_process'
import { tmpdir } from 'node:os'
import { Readable, Writable } from 'node:stream'

import {
  type Client,
  ClientSideConnection,
  type InitializeResponse,
  ndJsonStream,
  PROTOCOL_VERSION,
} from '@agentclientprotocol/sdk'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Fiber from 'effect/Fiber'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import * as Scope from 'effect/Scope'

import type { CommandRunner } from '@/core/ports/process.js'
import { probeClaudeAuthStatus, runClaudeAuthProbe } from '@/infrastructure/agent-harnesses/auth-probe.js'
import type { HarnessInfo } from '@/infrastructure/agent-harnesses/detect.js'
import { probeTimeoutFor } from '@/infrastructure/agent-harnesses/harness-timeouts.js'
import { harnessSpecs } from '@/infrastructure/agent-harnesses/harnesses/index.js'
import {
  killProcessTree,
  PROBE_TEARDOWN_TIMEOUT_MS,
  type ProcessTreeTermination,
  type WindowsProcesses,
} from '@/infrastructure/agent-harnesses/process-tree.js'
import { forkWithBoundedStop } from '@/infrastructure/process/bounded-release.js'
import { platformSpawnCommand } from '@/infrastructure/process/executable.js'

import {
  harnessSpawnEnvironment,
  shimLaunchArgs,
  STALE_HARNESS_RUNTIME,
  UNAVAILABLE_ENVIRONMENT,
} from './runtime-settings.js'

export interface HarnessSpawn {
  command: string
  args: string[]
  env: Record<string, string>
  cwd: string
  windowsHide: boolean
}

/** Builds the exact scrubbed ACP process descriptor the probe spawns.
 *  A BUNDLED ACP server runs through the app's own Node (`process.execPath` +
 *  ELECTRON_RUN_AS_NODE, the ledger-mcp pattern); PATH-resolved harnesses
 *  spawn the spec command through the win32 shim handling. */
export function createHarnessSpawn(
  harness: HarnessInfo,
  cwd: string,
  platform: NodeJS.Platform = process.platform,
  environment: Readonly<Record<string, string>> = {},
): HarnessSpawn {
  if (harness.resolvedLaunch) {
    const launch = harness.resolvedLaunch
    const spawn = platformSpawnCommand(launch.command, launch.args, platform)
    return {
      ...spawn,
      env: harnessSpawnEnvironment([...harness.scrubEnv, ...(launch.scrubEnv ?? [])], launch.env),
      cwd: launch.cwd ?? process.cwd(),
      windowsHide: true,
    }
  }
  const spec = harnessSpecs.find(candidate => candidate.kind === harness.kind)
  if (!spec || spec.adapter.kind !== 'acp') throw new Error(`harness ${harness.kind} has no ACP adapter`)
  const acp = spec.adapter.acpConfig
  const command = harness.binaryOverride ?? (harness.resolveEnvironment ? harness.bin : acp.command)
  const args = [
    ...(acp.args ?? []),
    ...shimLaunchArgs(harness.bundledEntry ? process.execPath : harness.bin, harness.launchArgs ?? [], platform),
  ]
  const spawn = harness.bundledEntry
    ? { command: process.execPath, args: [harness.bundledEntry, ...args] }
    : platformSpawnCommand(command, args, platform)
  // Inert under real Node, so tests are unaffected.
  const env = harnessSpawnEnvironment(harness.scrubEnv, {
    ...(harness.bundledEntry ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
    ...environment,
  })
  return { command: spawn.command, args: spawn.args, env, cwd, windowsHide: true }
}

export type ProbeStatus = 'pending' | 'ready' | 'warning' | 'error' | 'disabled'
export type ProbeAuthStatus = 'configured' | 'unauthenticated' | 'unknown'

export interface ProbeResult {
  status: Exclude<ProbeStatus, 'pending'>
  auth: { status: ProbeAuthStatus; label?: string }
  version?: string
  message?: string
}

export interface ProbeChild {
  pid?: number
  stdin?: Writable
  stdout?: Readable
  stderr?: Readable
  on(event: 'error', listener: (error: Error) => void): ProbeChild
  on(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): ProbeChild
  kill: (signal?: NodeJS.Signals) => boolean
}

export interface ProbeConnection {
  initialize: (params: {
    protocolVersion: number
    clientInfo: { name: string; version: string }
    clientCapabilities: Record<string, never>
  }) => Promise<InitializeResponse>
}

export type ProbeSpawn = (
  command: string,
  args: readonly string[],
  options: HarnessSpawn & { stdio: ['pipe', 'pipe', 'pipe']; detached?: boolean },
) => ProbeChild
export type ProbeConnectionFactory = (child: ProbeChild) => ProbeConnection

export interface ProbeDeps {
  spawn?: ProbeSpawn
  connectionFactory?: ProbeConnectionFactory
  claudeAuthProbe?: () => Promise<ProbeAuthStatus>
  kill?:
    | ((child: ProbeChild, platform: NodeJS.Platform) => void)
    | ((
        child: ProbeChild,
        platform: NodeJS.Platform,
      ) => ProcessTreeTermination | Promise<ProcessTreeTermination> | Promise<void>)
  /** The Windows primitives of the default tree kill. */
  windowsProcesses?: WindowsProcesses
  clientVersion?: string
  timeoutMs?: number
  teardownTimeoutMs?: number
  platform?: NodeJS.Platform
}

/** Expected transport outcomes that can safely cross the Coach probe boundary. */
export class ProbeOperationalFailure extends Schema.TaggedError<ProbeOperationalFailure>()('ProbeOperationalFailure', {
  reason: Schema.Literals(['spawn', 'connect', 'handshake', 'child-exit', 'deadline', 'auth', 'teardown']),
  timeoutMs: Schema.optional(Schema.Number),
}) {}

function defaultSpawn(
  command: string,
  args: readonly string[],
  options: HarnessSpawn & { stdio: ['pipe', 'pipe', 'pipe']; detached?: boolean },
): ChildProcessWithoutNullStreams {
  return spawnProcess(command, [...args], options)
}

function defaultConnectionFactory(child: ProbeChild): ProbeConnection {
  if (!child.stdin || !child.stdout) throw new Error('ACP child did not expose stdio pipes')
  const client: Client = {
    requestPermission: async () => {
      throw new Error('permissions are unavailable during a harness probe')
    },
    sessionUpdate: async () => {},
  }
  // Node's declaration adds iterator members the ACP SDK's DOM stream type omits.
  const stream = ndJsonStream(
    Writable.toWeb(child.stdin),
    Readable.toWeb(child.stdout) as Parameters<typeof ndJsonStream>[1],
  )
  return new ClientSideConnection(() => client, stream)
}

/** The ACP child's tree kill. The caller bounds the wait on the Effect Clock; the default kill also bounds itself and
 *  confirms the tree is gone by PID, never by `taskkill`'s report alone. */
function teardownProbe(
  child: ProbeChild,
  platform: NodeJS.Platform,
  deps: ProbeDeps,
  timeoutMs: number,
): Effect.Effect<ProcessTreeTermination> {
  const kill = deps.kill
  if (!kill) {
    if (child.pid !== undefined)
      return killProcessTree(child.pid, {
        platform,
        timeoutMs,
        ...(deps.windowsProcesses ? { windows: deps.windowsProcesses } : {}),
      })
    return Effect.sync((): ProcessTreeTermination => {
      child.kill('SIGKILL')
      return { status: 'confirmed' }
    })
  }
  return Effect.promise(() =>
    Promise.resolve()
      .then(() => kill(child, platform))
      .then((result): ProcessTreeTermination => (typeof result === 'object' ? result : { status: 'confirmed' })),
  )
}

function failureMessage(info: HarnessInfo, failure: ProbeOperationalFailure): string {
  switch (failure.reason) {
    case 'teardown':
      return `${info.displayName} process tree termination could not be confirmed.`
    case 'spawn':
      return `${info.displayName} could not be started. Check that it is installed and available on PATH.`
    case 'connect':
      return `${info.displayName} could not connect to its ACP process. Check the installation and try again.`
    case 'handshake':
      return `${info.displayName} did not complete the ACP handshake. Check the installation and try again.`
    case 'child-exit':
      return `${info.displayName} exited before completing the ACP handshake. Try restarting it.`
    case 'deadline':
      return `${info.displayName} did not answer the ACP handshake within ${(failure.timeoutMs ?? 0) / 1000}s.`
    case 'auth':
      return `${info.displayName} sign-in could not be verified. Run \`claude auth status\` and sign in if needed.`
  }
}

function errorResult(info: HarnessInfo, failure: ProbeOperationalFailure): ProbeResult {
  return {
    status: 'error',
    auth: { status: 'unknown' },
    message: failureMessage(info, failure),
  }
}

function handshakeResult(info: HarnessInfo, auth: ProbeAuthStatus, version?: string): ProbeResult {
  // Only a probe that can actually tell (Claude) marks a harness signed out; an unverifiable
  // sign-in stays ready and is learned from the first run (snapshot `reportAuth`).
  return {
    status: auth === 'unauthenticated' ? 'warning' : 'ready',
    auth: { status: auth },
    ...(version ? { version } : {}),
    ...(auth === 'unauthenticated' ? { message: `${info.displayName} is not signed in` } : {}),
  }
}

function authFromInitialize(
  info: HarnessInfo,
  deps: ProbeDeps,
): Effect.Effect<ProbeAuthStatus, ProbeOperationalFailure> {
  if (info.kind === 'claude') {
    return Effect.tryPromise({
      try: () => (deps.claudeAuthProbe ?? probeClaudeAuthStatus)(),
      catch: () => new ProbeOperationalFailure({ reason: 'auth' }),
    })
  }
  // ACP agents advertise `authMethods` whether or not the user is signed in, so it proves nothing.
  return Effect.succeed('unknown')
}

/** The ACP initialize probe with an injectable auth step; exported for the teardown tests. */
export function initializeProbe<R = never>(
  info: HarnessInfo,
  deps: ProbeDeps,
  authenticate: (
    info: HarnessInfo,
    deps: ProbeDeps,
  ) => Effect.Effect<ProbeAuthStatus, ProbeOperationalFailure, R> = authFromInitialize,
  environment?: Readonly<Record<string, string>>,
): Effect.Effect<ProbeResult, ProbeOperationalFailure, R> {
  const timeoutMs = deps.timeoutMs ?? probeTimeoutFor(info.kind)
  const teardownTimeoutMs = deps.teardownTimeoutMs ?? PROBE_TEARDOWN_TIMEOUT_MS
  const platform = deps.platform ?? process.platform
  return Effect.suspend(() => {
    let termination: ProcessTreeTermination | undefined
    // A parallel scope: the ACP child's tree kill and the auth-status child's kill run side by side when the probe ends,
    // each bounded by the teardown deadline (on Windows each `taskkill` can take seconds).
    return Effect.acquireUseRelease(
      Scope.make('parallel'),
      scope =>
        Effect.acquireRelease(
          Effect.try({
            try: () => {
              const descriptor = createHarnessSpawn(info, tmpdir(), platform, environment)
              return (deps.spawn ?? defaultSpawn)(descriptor.command, descriptor.args, {
                ...descriptor,
                stdio: ['pipe', 'pipe', 'pipe'],
                windowsHide: true,
                detached: platform !== 'win32',
              })
            },
            catch: () => new ProbeOperationalFailure({ reason: 'spawn' }),
          }),
          child =>
            teardownProbe(child, platform, deps, teardownTimeoutMs).pipe(
              Effect.timeoutOption(Duration.millis(teardownTimeoutMs)),
              Effect.map(
                Option.getOrElse((): ProcessTreeTermination => ({ status: 'unconfirmed', reason: 'deadline' })),
              ),
              Effect.tap(result => {
                termination = result
                return result.status === 'unconfirmed'
                  ? Effect.logError('harness.probe.teardown').pipe(
                      // `code` is the field the operational log files: whether the kill overran or failed outright.
                      Effect.annotateLogs({ kind: info.kind, code: result.reason }),
                    )
                  : Effect.void
              }),
              Effect.ensuring(
                Effect.sync(() => {
                  child.stdin?.destroy()
                  child.stdout?.destroy()
                  child.stderr?.destroy()
                }),
              ),
            ),
        ).pipe(
          Effect.flatMap(child => {
            child.stderr?.resume()
            child.stdin?.on('error', () => {})
            let settled = false
            const childFailure = new Promise<never>((_, reject) => {
              child.on('error', () => reject(new ProbeOperationalFailure({ reason: 'spawn' })))
              child.on('exit', () => {
                if (!settled) reject(new ProbeOperationalFailure({ reason: 'child-exit' }))
              })
            })
            // Late child errors (after success, timeout, or teardown) must never surface as unhandled rejections.
            childFailure.catch(() => {})
            return Effect.try({
              try: () => (deps.connectionFactory ?? defaultConnectionFactory)(child),
              catch: () => new ProbeOperationalFailure({ reason: 'connect' }),
            }).pipe(
              Effect.flatMap(connection =>
                Effect.tryPromise({
                  try: () =>
                    Promise.race([
                      connection.initialize({
                        protocolVersion: PROTOCOL_VERSION,
                        clientInfo: { name: 'watchtower', version: deps.clientVersion ?? '0.0.0' },
                        clientCapabilities: {},
                      }),
                      childFailure,
                    ]),
                  catch: error =>
                    error instanceof ProbeOperationalFailure
                      ? error
                      : new ProbeOperationalFailure({ reason: 'handshake' }),
                }).pipe(
                  Effect.tap(() =>
                    Effect.sync(() => {
                      settled = true
                    }),
                  ),
                ),
              ),
              Effect.flatMap(response =>
                // The auth probe owns its own child: its stop is a finalizer of the parallel scope, beside the ACP kill.
                forkWithBoundedStop(authenticate(info, deps), scope, teardownTimeoutMs).pipe(
                  Effect.flatMap(Fiber.join),
                  Effect.map(auth =>
                    handshakeResult(
                      info,
                      auth,
                      info.resolvedLaunch?.version ?? response.agentInfo?.version ?? undefined,
                    ),
                  ),
                ),
              ),
              Effect.timeoutOption(Duration.millis(timeoutMs)),
              Effect.flatMap(outcome =>
                Option.match(outcome, {
                  onNone: () => Effect.fail(new ProbeOperationalFailure({ reason: 'deadline', timeoutMs })),
                  onSome: Effect.succeed,
                }),
              ),
            )
          }),
          Scope.provide(scope),
        ),
      (scope, exit) => Scope.close(scope, exit),
    ).pipe(
      Effect.catchTag('ProbeOperationalFailure', failure =>
        Effect.fail(
          termination?.status === 'unconfirmed' ? new ProbeOperationalFailure({ reason: 'teardown' }) : failure,
        ),
      ),
      Effect.flatMap(result =>
        termination?.status === 'unconfirmed'
          ? Effect.fail(new ProbeOperationalFailure({ reason: 'teardown' }))
          : Effect.succeed(result),
      ),
    )
  })
}

/** Runs ACP initialize and maps expected operational failures to a probe row. */
export function probeHarness(info: HarnessInfo, deps: ProbeDeps = {}): Effect.Effect<ProbeResult, never> {
  return initializeProbe(info, deps).pipe(
    Effect.catchTag('ProbeOperationalFailure', failure => Effect.succeed(errorResult(info, failure))),
  )
}

/** Live main-root path: auth probing stays in the supplied CommandRunner graph. */
export const probeHarnessWithCommandRunner: (
  info: HarnessInfo,
  clientVersion: string,
) => Effect.Effect<ProbeResult, never, CommandRunner> = Effect.fn('Probe.probeHarnessWithCommandRunner')(
  function* (info: HarnessInfo, clientVersion: string) {
    if (info.nativeExecutable) return handshakeResult(info, 'unknown', info.nativeExecutable.version)
    const environment = yield* info.resolveEnvironment ?? Effect.succeed({})
    if (info.isRuntimeCurrent && !(yield* info.isRuntimeCurrent)) {
      return { status: 'error' as const, auth: { status: 'unknown' as const }, message: STALE_HARNESS_RUNTIME }
    }
    const probeAuth = runClaudeAuthProbe(
      info.binaryOverride ?? 'claude',
      ['auth', 'status', '--json'],
      info.resolveEnvironment ? harnessSpawnEnvironment(info.scrubEnv, environment) : undefined,
    )
    if (info.kind === 'claude' && info.binaryOverride) return handshakeResult(info, yield* probeAuth)
    const acpInfo = info.kind === 'claude' && info.launchArgs ? { ...info, launchArgs: [] } : info
    return yield* initializeProbe(
      acpInfo,
      { clientVersion },
      harness => (harness.kind === 'claude' ? probeAuth : Effect.succeed('unknown')),
      environment,
    )
  },
  (effect, info) =>
    effect.pipe(
      Effect.catchTag('ProbeOperationalFailure', failure => Effect.succeed(errorResult(info, failure))),
      Effect.catchTag('HarnessSettingsError', () =>
        Effect.succeed<ProbeResult>({ status: 'error', auth: { status: 'unknown' }, message: UNAVAILABLE_ENVIRONMENT }),
      ),
    ),
)
