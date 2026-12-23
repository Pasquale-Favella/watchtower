import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { access, chmod, lstat, mkdir, mkdtemp, realpath, rm, stat } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, delimiter, isAbsolute, join, resolve } from 'node:path'

import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem'
import {
  type HarnessLauncherInput,
  type HarnessLaunchers,
  HarnessLaunchUnavailable,
} from '@watchtower/core/ports/harness-launchers'
import { DEFAULT_ANTIGRAVITY_AUTH_METHOD } from '@watchtower/shared/schemas/harness-driver-config'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import { ChildProcessSpawner } from 'effect/process'

import { writeFileAtomic } from '../../filesystem/atomic-write.js'
import { executablePathEnv, which } from '../../process/executable.js'
import { ACP_AUTHENTICATION_REQUIRED } from '../drivers/json-rpc.js'
import { setupPeer } from '../harness-auth/setup-peer.js'
import { HARNESS_HANDSHAKE_TIMEOUT_MS } from '../harness-timeouts.js'
import { readDownloadedAntigravity } from './downloaded-runtime.js'
import { antigravityProfileDirectory } from './profiles.js'

export const antigravityScrubEnvironment = [
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'GOOGLE_APPLICATION_CREDENTIALS',
  'GOOGLE_CLOUD_PROJECT',
  'GOOGLE_CLOUD_LOCATION',
  'GOOGLE_CLOUD_QUOTA_PROJECT',
  'GOOGLE_GENAI_USE_VERTEXAI',
  'GCLOUD_PROJECT',
  'CLOUDSDK_CORE_PROJECT',
  'AGY_ACP_CCPA_PROJECT',
  'AGY_ACP_ENABLE_OAUTH',
  'GEMINI_HOME',
  'AGY_ACP_FORCE_FILE_STORAGE',
  'AGY_CLI_DISABLE_AUTO_UPDATE',
  'BROWSER',
  'PYTHONUNBUFFERED',
  'ELECTRON_RUN_AS_NODE',
  'CHROME_CRASHPAD_PIPE_NAME',
  'TEMP',
  'TMP',
  'TMPDIR',
] as const
const removed = new Set<string>(antigravityScrubEnvironment)
const appData = 'antigravity-acp'
const notInstalled = 'The Antigravity CLI was not found on PATH. Install it, then refresh providers.'
const doesNotServeAcp = 'The Antigravity CLI on this computer does not serve ACP. Update it, then refresh providers.'
const downloadedCopy =
  'Runs the copy Watchtower downloaded earlier, which gets no more updates. Install the Antigravity CLI to replace it.'
const invalidOverride = 'The custom Antigravity executable is missing, is not executable, or is not the agy CLI.'
const executableName = /^(?:agy|antigravity)(?:\.(?:exe|cmd|bat))?$/i

export interface AntigravityOptions {
  readonly userData: string
  readonly environment?: NodeJS.ProcessEnv
  readonly platform?: NodeJS.Platform
  readonly connect?: typeof setupPeer
  readonly handshakeTimeoutMs?: number
}

interface Binary {
  readonly command: string
  readonly version?: string
  readonly warning?: string
  readonly sessionNeedsAccount?: boolean
}

function expandAntigravityPath(path: string): string {
  return /^~[\\/]/.test(path) ? resolve(homedir(), path.slice(2)) : resolve(path)
}

function resolveAntigravityOverride(override: string, searchPath: string, platform: NodeJS.Platform): string | null {
  if (isAbsolute(override) || /[\\/]/.test(override)) return expandAntigravityPath(override)
  return which(override, searchPath, platform)
}

async function externalCli(path: string, platform: NodeJS.Platform): Promise<boolean> {
  try {
    if (!(await stat(path)).isFile()) return false
    await access(path, platform === 'win32' ? constants.F_OK : constants.X_OK)
    return executableName.test(basename(path)) || executableName.test(basename(await realpath(path)))
  } catch {
    return false
  }
}

const unavailable = (reason: HarnessLaunchUnavailable['reason'], message: string) =>
  new HarnessLaunchUnavailable({ reason, message })

const acpArguments = (profile: string) => ['acp', '--gemini-dir', profile, '--app-data-dir', appData]
const acpEnvironment = (profile: string) => ({
  GEMINI_HOME: profile,
  AGY_ACP_FORCE_FILE_STORAGE: '1',
  // A self-update would replace the binary under the sessions that are running it.
  AGY_CLI_DISABLE_AUTO_UPDATE: 'true',
})

/** Without it the CLI also uses an account kept outside the profile, such as the terminal's. */
const profileAccountOnly = { SSH_CONNECTION: '127.0.0.1 0 127.0.0.1 0' }

interface AcpAnswer {
  readonly support: 'served' | 'refused' | 'unanswered'
  readonly sessionNeedsAccount?: boolean
}

/** Runs in a throwaway profile, so the answer depends on the CLI alone and not on an instance's sign-in. */
const askForAcp = Effect.fn('AntigravityLauncher.askForAcp')(function* (
  options: AntigravityOptions,
  command: string,
  platform: NodeJS.Platform,
): Effect.fn.Return<AcpAnswer, never, ChildProcessSpawner.ChildProcessSpawner> {
  const timeout = options.handshakeTimeoutMs ?? HARNESS_HANDSHAKE_TIMEOUT_MS
  return yield* Effect.gen(function* () {
    const profile = yield* Effect.acquireRelease(
      Effect.promise(() => mkdtemp(join(tmpdir(), 'watchtower-antigravity-'))),
      path => Effect.promise(() => rm(path, { recursive: true, force: true }).catch(() => undefined)),
    )
    const peer = yield* (options.connect ?? setupPeer)({
      command,
      args: acpArguments(profile),
      scrubEnv: antigravityScrubEnvironment,
      env: { ...acpEnvironment(profile), ...profileAccountOnly, ...tempEnvironment(profile, platform) },
    }).pipe(
      Effect.map(({ rpc }) => rpc),
      Effect.catch(() => Effect.succeed('refused' as const)),
      Effect.timeoutOption(timeout),
      Effect.map(Option.getOrElse(() => 'unanswered' as const)),
    )
    if (typeof peer === 'string') return { support: peer }
    // This profile has no account, so the refusal is the CLI's own rule and not an instance's sign-in.
    const sessionNeedsAccount = yield* peer.request('session/new', { cwd: profile, mcpServers: [] }).pipe(
      Effect.as(false),
      Effect.catch(error => Effect.succeed(error.code === ACP_AUTHENTICATION_REQUIRED)),
      Effect.timeoutOption(timeout),
      Effect.map(Option.getOrElse(() => false)),
    )
    return { support: 'served' as const, sessionNeedsAccount }
  }).pipe(Effect.scoped)
})

/** Changes when the CLI updates itself in place. */
async function fileIdentity(command: string): Promise<string> {
  const target = await realpath(command)
  const { size, mtimeMs } = await stat(target)
  return [target, size, mtimeMs].join('|')
}

type ProbeAcp = (command: string) => Effect.Effect<AcpAnswer>

/** Only a served handshake is remembered: a refusal can be transient. */
function rememberServed(probe: ProbeAcp): ProbeAcp {
  const served = new Map<string, AcpAnswer>()
  return Effect.fn('AntigravityLauncher.rememberServed')(function* (command) {
    const identity = yield* Effect.promise(() => fileIdentity(command).catch(() => command))
    const known = served.get(identity)
    if (known) return known
    const answer = yield* probe(command)
    if (answer.support === 'served') served.set(identity, answer)
    return answer
  })
}

const resolveBinary = Effect.fn('AntigravityLauncher.resolveBinary')(function* (
  options: AntigravityOptions,
  input: HarnessLauncherInput,
  probeAcp: ProbeAcp,
) {
  const platform = options.platform ?? process.platform
  const searchPath = executablePathEnv(input.environment, platform) || executablePathEnv(options.environment, platform)
  const isCli = (path: string) => Effect.promise(() => externalCli(path, platform))
  const override = input.instance.config?.binaryPath
  if (override) {
    const command = resolveAntigravityOverride(override, searchPath, platform)
    if (!command || !(yield* isCli(command))) return yield* unavailable('invalid-config', invalidOverride)
    const { support, sessionNeedsAccount } = yield* probeAcp(command)
    if (support === 'refused') return yield* unavailable('invalid-config', doesNotServeAcp)
    return { command, ...(sessionNeedsAccount ? { sessionNeedsAccount } : {}) } satisfies Binary
  }
  let refused = false
  let unanswered: string | undefined
  for (const directory of new Set(searchPath.split(delimiter).filter(Boolean))) {
    const command = which('agy', directory, platform)
    if (!command || !(yield* isCli(command))) continue
    const { support, sessionNeedsAccount } = yield* probeAcp(command)
    if (support === 'served')
      return { command, ...(sessionNeedsAccount ? { sessionNeedsAccount } : {}) } satisfies Binary
    if (support === 'refused') refused = true
    else unanswered ??= command
  }
  const downloaded = yield* Effect.promise(() =>
    readDownloadedAntigravity(options.userData, platform).catch(() => undefined),
  )
  if (downloaded) {
    const { sessionNeedsAccount } = yield* probeAcp(downloaded.command)
    return {
      ...downloaded,
      warning: downloadedCopy,
      ...(sessionNeedsAccount ? { sessionNeedsAccount } : {}),
    } satisfies Binary
  }
  if (unanswered) return { command: unanswered } satisfies Binary
  return yield* refused ? unavailable('invalid-config', doesNotServeAcp) : unavailable('not-installed', notInstalled)
})

export function antigravityAuthConfig(input: HarnessLauncherInput) {
  return {
    method: input.instance.config?.authMethod ?? DEFAULT_ANTIGRAVITY_AUTH_METHOD,
    key: input.secrets.apiKey?.trim(),
    project: input.instance.config?.gcpProject?.trim(),
    location: input.instance.config?.gcpLocation?.trim(),
  }
}

export function antigravityConfigIssue(input: HarnessLauncherInput): string | undefined {
  const { method, key, project, location } = antigravityAuthConfig(input)
  switch (method) {
    case 'oauth-personal':
      return undefined
    case 'oauth-business':
      return project && location ? undefined : 'Gemini Enterprise needs a GCP project and location.'
    case 'gemini-api-key':
      return key ? undefined : 'Enter a Gemini API key in Providers settings.'
    case 'agent-platform':
      return key || (project && location) ? undefined : 'Agent Platform needs an API key or a GCP project and location.'
  }
}

export async function privateDirectory(path: string, platform: NodeJS.Platform): Promise<void> {
  await mkdir(path, { recursive: true, mode: 0o700 })
  if (!(await lstat(path)).isDirectory()) throw new Error('Expected a private directory.')
  if (platform !== 'win32') await chmod(path, 0o700)
}

function tempEnvironment(path: string, platform: NodeJS.Platform): Record<string, string> {
  return platform === 'win32' ? { TEMP: path, TMP: path } : { TMPDIR: path }
}

/** Scope this with the native process: resolving the catalog must not create a run directory. */
export const acquireAntigravityRunTemp = Effect.fn('acquireAntigravityRunTemp')(function* (
  userData: string,
  platform: NodeJS.Platform = process.platform,
) {
  const root = resolve(userData, 'harnesses', 'antigravity-temp')
  const path = join(root, randomUUID())
  yield* Effect.acquireRelease(
    Effect.tryPromise({
      try: async () => {
        await privateDirectory(root, platform)
        await privateDirectory(path, platform)
      },
      catch: () => unavailable('unavailable', 'The Antigravity run directory could not be prepared.'),
    }),
    () => Effect.promise(() => rm(path, { recursive: true, force: true }).catch(() => undefined)),
  )
  return tempEnvironment(path, platform)
})

export const makeAntigravityLauncher = Effect.fn('makeAntigravityLauncher')(function* (options: AntigravityOptions) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const probeAcp = rememberServed(command =>
    askForAcp(options, command, options.platform ?? process.platform).pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    ),
  )
  const resolveLaunch: HarnessLaunchers['Service']['antigravity'] = Effect.fn('AntigravityLauncher.resolve')(
    function* (input) {
      const binary = yield* resolveBinary(options, input, probeAcp)
      const issue = antigravityConfigIssue(input)
      if (issue) return yield* unavailable('invalid-config', issue)
      const auth = antigravityAuthConfig(input)
      const platform = options.platform ?? process.platform
      const profile = antigravityProfileDirectory(options.userData, input.instanceId)
      const env = Object.fromEntries(
        Object.entries(input.environment).filter(([key]) => !removed.has(key.toUpperCase())),
      )
      const gcp = { project: auth.project || undefined, location: auth.location || undefined }
      const directory = join(profile, appData)
      const profileFailed = () => unavailable('unavailable', 'The Antigravity profile could not be prepared.')
      yield* Effect.tryPromise({
        try: async () => {
          await privateDirectory(profile, platform)
          await privateDirectory(directory, platform)
        },
        catch: profileFailed,
      })
      yield* writeFileAtomic(
        join(directory, 'settings.json'),
        JSON.stringify({ auth: { type: auth.method }, gcp }) + '\n',
        {
          mode: 0o600,
        },
      ).pipe(Effect.provide(NodeFileSystem.layer), Effect.mapError(profileFailed))
      return {
        ...binary,
        args: acpArguments(profile),
        scrubEnv: antigravityScrubEnvironment,
        prepareSession: acquireAntigravityRunTemp(options.userData, platform),
        env: {
          ...env,
          ...acpEnvironment(profile),
          ...(auth.method === 'oauth-personal' ? profileAccountOnly : {}),
          ...(auth.method === 'gemini-api-key' && auth.key ? { GEMINI_API_KEY: auth.key } : {}),
          ...(auth.method === 'agent-platform' && auth.key ? { GOOGLE_API_KEY: auth.key } : {}),
          ...(auth.method === 'agent-platform' && !auth.key && auth.project && auth.location
            ? { GOOGLE_CLOUD_PROJECT: auth.project, GOOGLE_CLOUD_LOCATION: auth.location }
            : {}),
        },
      }
    },
  )
  return resolveLaunch
})
