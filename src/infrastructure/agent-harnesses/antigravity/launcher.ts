import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { access, chmod, lstat, mkdir, realpath, rm, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, delimiter, isAbsolute, join, resolve } from 'node:path'

import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'

import {
  type HarnessLaunch,
  type HarnessLauncherInput,
  type HarnessLaunchers,
  HarnessLaunchUnavailable,
} from '@/core/ports/harness-launchers.js'
import { writeFileAtomic } from '@/infrastructure/filesystem/atomic-write.js'
import { executablePathEnv, which } from '@/infrastructure/process/executable.js'
import { DEFAULT_ANTIGRAVITY_AUTH_METHOD } from '@/shared/schemas/harness-driver-config.js'

import { antigravityProfileDirectory } from './profiles.js'
import { decodeActiveRecord, decodeReleaseRecord, readSmallFile } from './release.js'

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
const noInstall = 'Antigravity is not installed. Install it in Providers settings.'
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
}

export function managedAntigravityDirectory(userData: string): string {
  return resolve(userData, 'harnesses', 'antigravity-runtime')
}

export async function readManagedAntigravity(
  userData: string,
  executable = process.platform === 'win32' ? 'agy.exe' : 'antigravity',
) {
  const root = managedAntigravityDirectory(userData)
  const active = decodeActiveRecord(await readSmallFile(join(root, 'active.json')))
  if (active._tag === 'None') return undefined
  const releaseDir = join(root, 'versions', active.value.releaseId)
  const record = decodeReleaseRecord(await readSmallFile(join(releaseDir, 'release.json')))
  if (record._tag === 'None' || !(await lstat(releaseDir)).isDirectory()) return undefined
  const command = join(releaseDir, executable)
  const info = await lstat(command)
  if (!info.isFile() || info.size !== record.value.bytes) return undefined
  await access(command, executable === 'agy.exe' ? constants.F_OK : constants.X_OK)
  return { command, version: record.value.version, releaseId: active.value.releaseId }
}

export function expandAntigravityPath(path: string): string {
  return /^~[\\/]/.test(path) ? resolve(homedir(), path.slice(2)) : resolve(path)
}

export function resolveAntigravityOverride(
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

export const probeAntigravity = Effect.fn('probeAntigravity')(function* (
  options: AntigravityOptions,
  input: HarnessLauncherInput,
) {
  const platform = options.platform ?? process.platform
  const environment = { ...(options.environment ?? process.env), ...input.environment }
  const pathEnv = executablePathEnv(environment, platform)
  const override = input.instance.config?.binaryPath
  const binary = yield* Effect.promise(async (): Promise<Binary | undefined> => {
    if (override) {
      const candidate = resolveAntigravityOverride(override, environment, platform)
      if (candidate && (await externalCli(candidate, platform))) return { command: candidate }
      return undefined
    }
    const managed = await readManagedAntigravity(
      options.userData,
      platform === 'win32' ? 'agy.exe' : 'antigravity',
    ).catch(() => undefined)
    if (managed) return managed
    for (const directory of pathEnv.split(delimiter).filter(Boolean)) {
      const candidate = which('agy', directory, platform)
      if (candidate && (await externalCli(candidate, platform))) return { command: candidate }
    }
    return undefined
  })
  if (!binary)
    return yield* override ? unavailable('invalid-config', invalidOverride) : unavailable('not-installed', noInstall)
  return binary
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

/** Apply the same case-insensitive removal to instance overrides and the inherited environment. */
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

/** Scope this with the native process. A catalog resolution must not create a run directory. */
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

export function makeAntigravityLauncher(options: AntigravityOptions): HarnessLaunchers['Service']['antigravity'] {
  return Effect.fn('AntigravityLauncher.resolve')(function* (input) {
    const binary = yield* probeAntigravity(options, input)
    const issue = antigravityConfigIssue(input)
    if (issue) return yield* unavailable('invalid-config', issue)
    const auth = antigravityAuthConfig(input)
    const platform = options.platform ?? process.platform
    const profile = antigravityProfileDirectory(options.userData, input.instanceId)
    const env = Object.fromEntries(Object.entries(input.environment).filter(([key]) => !removed.has(key.toUpperCase())))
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
      // Each process gets its own temp directory, created when it starts and removed when it exits.
      prepareSession: acquireAntigravityRunTemp(options.userData, platform),
      env: {
        ...env,
        GEMINI_HOME: profile,
        AGY_ACP_FORCE_FILE_STORAGE: '1',
        AGY_CLI_DISABLE_AUTO_UPDATE: '1',
        ...(auth.method === 'oauth-personal' ? { SSH_CONNECTION: '127.0.0.1 0 127.0.0.1 0' } : {}),
        ...(auth.method === 'gemini-api-key' && auth.key ? { GEMINI_API_KEY: auth.key } : {}),
        ...(auth.method === 'agent-platform' && auth.key ? { GOOGLE_API_KEY: auth.key } : {}),
        ...(auth.method === 'agent-platform' && !auth.key && auth.project && auth.location
          ? { GOOGLE_CLOUD_PROJECT: auth.project, GOOGLE_CLOUD_LOCATION: auth.location }
          : {}),
      },
    }
  })
}

export class AntigravityLauncher extends Context.Service<
  AntigravityLauncher,
  HarnessLaunchers['Service']['antigravity']
>()('watchtower/infrastructure/AntigravityLauncher') {}

export function antigravityLauncherLayer(options: AntigravityOptions): Layer.Layer<AntigravityLauncher> {
  return Layer.succeed(AntigravityLauncher, makeAntigravityLauncher(options))
}
