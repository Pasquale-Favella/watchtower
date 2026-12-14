import { closeSync, openSync, readSync, realpathSync, statSync } from 'node:fs'
import { posix, win32 } from 'node:path'

import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as ChildProcess from 'effect/process/ChildProcess'
import * as ChildProcessSpawner from 'effect/process/ChildProcessSpawner'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'

import { executablePathEnv, which } from '@/infrastructure/agent-harnesses/detect.js'
import { platformSpawnCommand } from '@/infrastructure/process/executable.js'

import { harnessSpawnEnvironment, sameHarnessExecutable } from './runtime-settings.js'

const validated = Symbol('validated-native-harness-executable')
const MAX_OUTPUT_BYTES = 4_096
const NATIVE_BINARY_SIGNATURES: readonly string[] = [
  '7f454c46',
  'feedface',
  'cefaedfe',
  'feedfacf',
  'cffaedfe',
  'cafebabe',
  'bebafeca',
  'cafebabf',
  'bfbafeca',
]
const versionOutput = Schema.String.pipe(
  Schema.check(Schema.isPattern(/^codex-cli \d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/)),
)
const decodeUnknownEffectVersionOutput = Schema.decodeUnknownEffect(versionOutput)

export interface ValidatedNativeHarnessExecutable {
  readonly [validated]: true
  readonly instanceId: string
  readonly harnessKind: 'codex'
  readonly driverId: 'codex-app-server'
  readonly displayName: string
  readonly validatedExecutable: string
  readonly binaryOverride?: string
  readonly version: string
  /** CLI identity evidence only: authentication and runtime capabilities remain unknown. */
  readonly validation: {
    readonly kind: 'version'
    readonly args: readonly ['--version']
    readonly stdout: string
    readonly exitCode: 0
  }
}

/** Claude runs on the SDK's bundled CLI, signed in with the user's Claude Code login or ANTHROPIC_API_KEY.
 *  It is offered whenever Claude Code is detected; no host executable is launched for it. */
export const claudeNativeAvailability = Object.freeze({
  driverId: 'claude-agent-sdk',
  availability: 'available',
  distribution: 'bundled-sdk-cli',
  requiresHostExecutable: false,
  reason: 'Uses the Claude Code login; ANTHROPIC_API_KEY takes precedence when set.',
} as const)

export interface NativeExecutableDiscoveryOptions {
  readonly platform?: NodeJS.Platform
  readonly pathEnv?: string
  /** Filesystem/PATH boundary overrides for deterministic tests, never a launch command. */
  readonly commandExists?: (command: string) => string | null
  readonly resolveNativeExecutable?: (path: string) => string | undefined
  readonly realpath?: (path: string) => string
  readonly timeoutMs?: number
  readonly binaryOverride?: string
  readonly environment?: Readonly<Record<string, string>>
}

function absolutePath(path: string, platform: NodeJS.Platform): boolean {
  return platform === 'win32'
    ? win32.isAbsolute(path) && /^(?:[a-z]:[\\/]|\\\\[^\\]+\\[^\\]+\\)/i.test(path)
    : posix.isAbsolute(path)
}

/** Follow symlinks, then accept binary headers only, not extensionless npm/shell launchers. */
function resolveNativeExecutable(path: string): string | undefined {
  const resolved = realpathSync(path)
  if (!statSync(resolved).isFile()) return undefined
  const fd = openSync(resolved, 'r')
  try {
    const header = Buffer.alloc(4)
    if (readSync(fd, header, 0, 4, 0) !== 4) return undefined
    const magic = header.toString('hex')
    return magic.startsWith('4d5a') || NATIVE_BINARY_SIGNATURES.includes(magic) ? resolved : undefined
  } finally {
    closeSync(fd)
  }
}

export function isValidatedNativeHarnessExecutable(value: ValidatedNativeHarnessExecutable): boolean {
  return value[validated] === true
}

const probeExecutable = Effect.fnUntraced(function* (
  executable: string,
  timeoutMs: number,
  options: NativeExecutableDiscoveryOptions,
): Effect.fn.Return<ValidatedNativeHarnessExecutable | undefined, never, ChildProcessSpawner.ChildProcessSpawner> {
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const spawn = platformSpawnCommand(executable, ['--version'], options.platform ?? process.platform)
      const child = yield* spawner.spawn(
        ChildProcess.make(spawn.command, spawn.args, {
          shell: false,
          extendEnv: false,
          env: harnessSpawnEnvironment(['OPENAI_API_KEY'], options.environment ?? {}),
          windowsHide: true,
          stdin: 'ignore',
          stdout: 'pipe',
          stderr: 'pipe',
          additionalFds: {},
          forceKillAfter: Duration.millis(250),
        }),
      )
      let totalBytes = 0
      const stdout: Uint8Array[] = []
      const collect = (stream: typeof child.stdout, capture: boolean) =>
        Stream.runForEach(stream, chunk => {
          totalBytes += chunk.byteLength
          if (totalBytes > MAX_OUTPUT_BYTES) return Effect.fail('output-limit' as const)
          if (capture && chunk.byteLength > 0) stdout.push(chunk)
          return Effect.void
        })
      const [, , exitCode] = yield* Effect.all(
        [collect(child.stdout, true), collect(child.stderr, false), child.exitCode],
        { concurrency: 'unbounded' },
      )
      if (Number(exitCode) !== 0) return yield* Effect.fail('non-zero-exit' as const)
      const output = yield* decodeUnknownEffectVersionOutput(Buffer.concat(stdout).toString('utf8').trim())
      return Object.freeze({
        [validated]: true as const,
        instanceId: 'codex:path',
        harnessKind: 'codex' as const,
        driverId: 'codex-app-server' as const,
        displayName: 'Codex',
        validatedExecutable: executable,
        version: output.slice('codex-cli '.length),
        validation: Object.freeze({
          kind: 'version' as const,
          args: Object.freeze(['--version'] as const),
          stdout: output,
          exitCode: 0 as const,
        }),
      })
    }),
  ).pipe(
    Effect.timeoutOption(timeoutMs),
    Effect.map(Option.getOrUndefined),
    Effect.catch(() => Effect.succeed(undefined)),
  )
})

const nativePathCandidates = Effect.fnUntraced(function* (options: NativeExecutableDiscoveryOptions) {
  const platform = options.platform ?? process.platform
  const command = 'codex'
  const candidates = yield* Effect.try(() => {
    if (options.commandExists) return [options.commandExists(command)]
    const separator = platform === 'win32' ? ';' : ':'
    return (options.pathEnv ?? executablePathEnv())
      .split(separator)
      .filter(dir => absolutePath(dir, platform))
      .map(dir => which(command, dir, platform))
  }).pipe(Effect.catch(() => Effect.succeed([])))
  const seen = new Set<string>()
  for (const candidate of candidates) {
    if (!candidate || !absolutePath(candidate, platform)) continue
    const executable = yield* Effect.try(() =>
      (options.resolveNativeExecutable ?? resolveNativeExecutable)(candidate),
    ).pipe(Effect.catch(() => Effect.succeed(undefined)))
    if (!executable || !absolutePath(executable, platform) || seen.has(executable)) continue
    if (
      platform === 'win32'
        ? !executable.toLowerCase().endsWith('.exe')
        : /\.(?:cmd|bat|ps1|sh|js|mjs|cjs)$/i.test(executable)
    )
      continue
    seen.add(executable)
  }
  return [...seen]
})

/** Discover the first validated native PATH slot, or validate an explicit override. */
export const discoverNativeHarnessExecutables = Effect.fn('discoverNativeHarnessExecutables')(function* (
  options: NativeExecutableDiscoveryOptions = {},
): Effect.fn.Return<ReadonlyArray<ValidatedNativeHarnessExecutable>, never, ChildProcessSpawner.ChildProcessSpawner> {
  const timeoutMs = options.timeoutMs ?? 3_000
  const platform = options.platform ?? process.platform
  const override = options.binaryOverride
  if (override !== undefined) {
    if (!absolutePath(override, platform)) return []
    const result = yield* probeExecutable(override, timeoutMs, options)
    if (!result) return []
    const candidates = yield* nativePathCandidates(options)
    const equivalent = candidates.findIndex(candidate =>
      sameHarnessExecutable(candidate, override, platform, options.realpath),
    )
    let instanceId = `codex:override:${override}`
    if (equivalent >= 0) {
      // Only a validated PATH executable can claim the existing slot.
      for (const candidate of candidates.slice(0, equivalent + 1)) {
        const detected = candidate === override ? result : yield* probeExecutable(candidate, timeoutMs, options)
        if (!detected) continue
        if (candidate === candidates[equivalent]) instanceId = detected.instanceId
        break
      }
    }
    return [Object.freeze({ ...result, instanceId, binaryOverride: override })]
  }
  for (const executable of yield* nativePathCandidates(options)) {
    const result = yield* probeExecutable(executable, timeoutMs, options)
    if (result) return [result]
  }
  return []
})
