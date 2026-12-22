import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { access, chmod, lstat, mkdir, realpath, rm, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, delimiter, isAbsolute, join, resolve } from 'node:path'

import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem'
import {
  type HarnessLaunch,
  type HarnessLauncherInput,
  type HarnessLaunchers,
  HarnessLaunchUnavailable,
} from '@watchtower/core/ports/harness-launchers'
import { CommandRunner } from '@watchtower/core/ports/process'
import { DEFAULT_ANTIGRAVITY_AUTH_METHOD } from '@watchtower/shared/schemas/harness-driver-config'
import * as Effect from 'effect/Effect'

import { writeFileAtomic } from '../../filesystem/atomic-write.js'
import { executablePathEnv, which } from '../../process/executable.js'
import { liveMaintenanceHost } from '../maintenance/host.js'
import { probeMaintenanceCommand } from '../maintenance/launcher.js'
import { compareVersions, parseVersion } from '../maintenance/versions.js'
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
/** The first release with a documented `agy acp`. */
const MINIMUM_ANTIGRAVITY_VERSION = '1.5.0'
const notInstalled = 'The Antigravity CLI was not found on PATH. Install it, then refresh providers.'
const outdated = `This Antigravity CLI is too old. Run "agy update" to get version ${MINIMUM_ANTIGRAVITY_VERSION} or later.`
const downloadedCopy =
  'Runs the copy Watchtower downloaded earlier, which gets no more updates. Install the Antigravity CLI to replace it.'
const invalidOverride = 'The custom Antigravity executable is missing, is not executable, or is not the agy CLI.'
const executableName = /^(?:agy|antigravity)(?:\.(?:exe|cmd|bat))?$/i

export interface AntigravityOptions {
  readonly userData: string
  readonly environment?: NodeJS.ProcessEnv
  readonly platform?: NodeJS.Platform
}

interface Binary {
  readonly command: string
  readonly version?: string
  readonly warning?: string
}

function expandAntigravityPath(path: string): string {
  return /^~[\\/]/.test(path) ? resolve(homedir(), path.slice(2)) : resolve(path)
}

function resolveAntigravityOverride(
  override: string,
  environment: NodeJS.ProcessEnv,
  platform = process.platform,
): string | null {
  if (isAbsolute(override) || /[\\/]/.test(override)) return expandAntigravityPath(override)
  return which(override, executablePathEnv(environment, platform), platform)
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

/** True when the CLI is new enough, or does not say: the ACP handshake then decides. */
const supportsAcp = Effect.fn('AntigravityLauncher.supportsAcp')(function* (command: string) {
  const result = yield* probeMaintenanceCommand(liveMaintenanceHost(), command, ['--version'], {
    env: { AGY_CLI_DISABLE_AUTO_UPDATE: 'true' },
    timeoutMs: 10_000,
  })
  const version = result?.exitCode === 0 ? parseVersion(result.stdout) : null
  return version === null || compareVersions(version, MINIMUM_ANTIGRAVITY_VERSION) >= 0
})

const resolveBinary = Effect.fn('AntigravityLauncher.resolveBinary')(function* (
  options: AntigravityOptions,
  input: HarnessLauncherInput,
) {
  const platform = options.platform ?? process.platform
  const environment = { ...(options.environment ?? process.env), ...input.environment }
  const isCli = (path: string) => Effect.promise(() => externalCli(path, platform))
  const override = input.instance.config?.binaryPath
  if (override) {
    const command = resolveAntigravityOverride(override, environment, platform)
    if (!command || !(yield* isCli(command))) return yield* unavailable('invalid-config', invalidOverride)
    if (!(yield* supportsAcp(command))) return yield* unavailable('invalid-config', outdated)
    return { command } satisfies Binary
  }
  let foundOutdated = false
  for (const directory of executablePathEnv(environment, platform).split(delimiter).filter(Boolean)) {
    const command = which('agy', directory, platform)
    if (!command || !(yield* isCli(command))) continue
    if (yield* supportsAcp(command)) return { command } satisfies Binary
    foundOutdated = true
  }
  const downloaded = yield* Effect.promise(() =>
    readDownloadedAntigravity(options.userData, platform).catch(() => undefined),
  )
  if (downloaded) return { ...downloaded, warning: downloadedCopy } satisfies Binary
  return yield* foundOutdated ? unavailable('invalid-config', outdated) : unavailable('not-installed', notInstalled)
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

/** Names match case-insensitively in both the instance overrides and the inherited environment. */
export function setupProcessEnvironment(
  launch: HarnessLaunch,
  base: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const scrub = new Set(launch.scrubEnv?.map(key => key.toUpperCase()))
  const safe = Object.entries(base).filter(
    (entry): entry is [string, string] => typeof entry[1] === 'string' && !scrub.has(entry[0].toUpperCase()),
  )
  return { ...Object.fromEntries(safe), ...launch.env }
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
  const runner = yield* CommandRunner
  const resolveLaunch: HarnessLaunchers['Service']['antigravity'] = Effect.fn('AntigravityLauncher.resolve')(
    function* (input) {
      const binary = yield* resolveBinary(options, input).pipe(Effect.provideService(CommandRunner, runner))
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
        args: ['acp', '--gemini-dir', profile, '--app-data-dir', appData],
        scrubEnv: antigravityScrubEnvironment,
        prepareSession: acquireAntigravityRunTemp(options.userData, platform),
        env: {
          ...env,
          GEMINI_HOME: profile,
          AGY_ACP_FORCE_FILE_STORAGE: '1',
          // Releases before 1.6.2 accept only the exact value "true".
          AGY_CLI_DISABLE_AUTO_UPDATE: 'true',
          ...(auth.method === 'oauth-personal' ? { SSH_CONNECTION: '127.0.0.1 0 127.0.0.1 0' } : {}),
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
