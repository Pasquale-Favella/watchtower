import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import * as Effect from 'effect/Effect'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  acquireAntigravityRunTemp,
  antigravityConfigIssue,
  makeAntigravityLauncher,
  managedAntigravityDirectory,
  setupProcessEnvironment,
} from '@/infrastructure/agent-harnesses/antigravity/launcher.js'
import type { AntigravityAuthMethod } from '@/shared/schemas/harness-driver-config.js'

let userData: string
beforeEach(async () => {
  userData = await mkdtemp(join(process.cwd(), '.antigravity-launcher-'))
})
afterEach(async () => {
  await rm(userData, { recursive: true, force: true })
})

const name = process.platform === 'win32' ? 'agy.exe' : 'agy'

async function createExecutable(file: string): Promise<string> {
  await writeFile(file, 'cli')
  await chmod(file, 0o700)
  return file
}

describe('Antigravity launch resolver', () => {
  it.each<{
    method: AntigravityAuthMethod
    key?: string
    project?: string
    location?: string
    expected: Record<string, string | undefined>
  }>([
    { method: 'oauth-personal', expected: { GEMINI_API_KEY: undefined, GOOGLE_API_KEY: undefined } },
    {
      method: 'oauth-business',
      project: 'test-project',
      location: 'global',
      expected: { GOOGLE_CLOUD_PROJECT: undefined },
    },
    {
      method: 'gemini-api-key',
      key: 'gemini-secret',
      expected: { GEMINI_API_KEY: 'gemini-secret', GOOGLE_API_KEY: undefined },
    },
    {
      method: 'agent-platform',
      key: 'agent-secret',
      expected: { GOOGLE_API_KEY: 'agent-secret', GOOGLE_CLOUD_PROJECT: undefined },
    },
    {
      method: 'agent-platform',
      project: 'test-project',
      location: 'global',
      expected: {
        GOOGLE_API_KEY: undefined,
        GOOGLE_CLOUD_PROJECT: 'test-project',
        GOOGLE_CLOUD_LOCATION: 'global',
      },
    },
  ])('isolates the profile and environment for $method', async ({ method, key, project, location, expected }) => {
    const command = await createExecutable(join(userData, name))
    const host = {
      gemini_api_key: 'inherited',
      GOOGLE_API_KEY: 'inherited',
      GOOGLE_CLOUD_PROJECT: 'inherited',
      GOOGLE_APPLICATION_CREDENTIALS: 'inherited',
      GEMINI_HOME: 'inherited',
      BROWSER: 'inherited',
      HTTPS_PROXY: 'proxy',
    }
    const launch = await Effect.runPromise(
      makeAntigravityLauncher({ userData })({
        instanceId: 'abc',
        instance: {
          driver: 'antigravity',
          config: {
            binaryPath: command,
            authMethod: method,
            ...(project ? { gcpProject: project } : {}),
            ...(location ? { gcpLocation: location } : {}),
          },
        },
        environment: { GoOgLe_ApI_KeY: 'override' },
        secrets: key ? { apiKey: key } : {},
      }),
    )
    const profile = join(
      userData,
      'harnesses',
      'antigravity',
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    )
    expect(launch.args).toEqual(['acp', '--gemini-dir', profile, '--app-data-dir', 'antigravity-acp'])
    const env = setupProcessEnvironment(launch, host)
    expect(env).toMatchObject({
      GEMINI_HOME: profile,
      AGY_ACP_FORCE_FILE_STORAGE: '1',
      AGY_CLI_DISABLE_AUTO_UPDATE: '1',
      HTTPS_PROXY: 'proxy',
    })
    for (const [property, value] of Object.entries(expected)) expect(env[property]).toBe(value)
    expect(env['gemini_api_key']).toBeUndefined()
    expect(env['GoOgLe_ApI_KeY']).toBeUndefined()
    expect(env['GOOGLE_APPLICATION_CREDENTIALS']).toBeUndefined()
    expect(env['BROWSER']).toBeUndefined()
    const settings = await readFile(join(profile, 'antigravity-acp', 'settings.json'), 'utf8')
    expect(JSON.parse(settings)).toEqual({ auth: { type: method }, gcp: project ? { project, location } : {} })
    expect(settings).not.toContain('secret')
  })

  it.each<{ method: AntigravityAuthMethod; config?: Record<string, string>; key?: string; issue: boolean }>([
    { method: 'oauth-personal', issue: false },
    { method: 'oauth-business', issue: true },
    { method: 'oauth-business', config: { gcpProject: 'p', gcpLocation: 'global' }, issue: false },
    { method: 'gemini-api-key', issue: true },
    { method: 'gemini-api-key', key: '  ', issue: true },
    { method: 'gemini-api-key', key: 'k', issue: false },
    { method: 'agent-platform', config: { gcpProject: 'p' }, issue: true },
    { method: 'agent-platform', key: 'k', issue: false },
    { method: 'agent-platform', config: { gcpProject: 'p', gcpLocation: 'global' }, issue: false },
  ])('validates the $method configuration', ({ method, config, key, issue }) => {
    const result = antigravityConfigIssue({
      instanceId: 'abc',
      instance: { driver: 'antigravity', config: { authMethod: method, ...config } },
      environment: {},
      secrets: key === undefined ? {} : { apiKey: key },
    })
    expect(result === undefined).toBe(!issue)
  })

  it('prefers the custom path, then the active managed release, then PATH', async () => {
    const pathBin = await createExecutable(join(userData, name))
    const overrideDir = join(userData, 'custom')
    await mkdir(overrideDir)
    const override = await createExecutable(join(overrideDir, name))
    const wrongName = await createExecutable(join(overrideDir, 'other.exe'))
    const root = managedAntigravityDirectory(userData)
    const releaseId = 'a'.repeat(64)
    const release = join(root, 'versions', releaseId)
    await mkdir(release, { recursive: true })
    const managed = await createExecutable(join(release, process.platform === 'win32' ? 'agy.exe' : 'antigravity'))
    await writeFile(join(root, 'active.json'), JSON.stringify({ releaseId }))
    await writeFile(join(release, 'release.json'), JSON.stringify({ version: '1.2.3', bytes: 3 }))
    const launch = (binaryPath?: string) =>
      Effect.runPromise(
        Effect.result(
          makeAntigravityLauncher({
            userData,
            environment: { PATH: userData },
          })({
            instanceId: 'demo',
            instance: { driver: 'antigravity', config: binaryPath ? { binaryPath } : {} },
            environment: {},
            secrets: {},
          }),
        ),
      )
    expect(await launch(override)).toMatchObject({ _tag: 'Success', success: { command: override } })
    expect(await launch(wrongName)).toMatchObject({ _tag: 'Failure', failure: { reason: 'invalid-config' } })
    expect(await launch()).toMatchObject({ _tag: 'Success', success: { command: managed, version: '1.2.3' } })
    await rm(join(root, 'active.json'))
    expect(await launch()).toMatchObject({ _tag: 'Success', success: { command: pathBin } })
    await rm(pathBin)
    expect(await launch()).toMatchObject({ _tag: 'Failure', failure: { reason: 'not-installed' } })
  })

  it('reports missing credentials for an API-key instance', async () => {
    const binaryPath = await createExecutable(join(userData, name))
    const result = await Effect.runPromise(
      Effect.result(
        makeAntigravityLauncher({ userData })({
          instanceId: 'demo',
          instance: { driver: 'antigravity', config: { binaryPath, authMethod: 'gemini-api-key' } },
          secrets: {},
          environment: {},
        }),
      ),
    )
    expect(result).toMatchObject({ _tag: 'Failure', failure: { reason: 'invalid-config' } })
  })

  it('creates a separate temp directory for every process scope and removes it on close', async () => {
    const paths = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const paths: string[] = []
          for (const env of [yield* acquireAntigravityRunTemp(userData), yield* acquireAntigravityRunTemp(userData)]) {
            const path = env.TEMP ?? env.TMPDIR
            expect(path).toBeTypeOf('string')
            expect((yield* Effect.promise(() => stat(path!))).isDirectory()).toBe(true)
            paths.push(path!)
          }
          return paths
        }),
      ),
    )
    expect(new Set(paths).size).toBe(2)
    for (const path of paths) await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('never creates or fixes a temp directory at resolution; each session acquires and removes its own', async () => {
    const binaryPath = await createExecutable(join(userData, name))
    const resolve = () =>
      Effect.runPromise(
        makeAntigravityLauncher({ userData })({
          instanceId: 'demo',
          instance: { driver: 'antigravity', config: { binaryPath } },
          environment: {},
          secrets: {},
        }),
      )
    const [first, second] = [await resolve(), await resolve()]
    for (const launch of [first, second]) {
      expect(Object.keys(launch.env).filter(key => /^(TEMP|TMP|TMPDIR)$/i.test(key))).toEqual([])
      expect(launch.prepareSession).toBeDefined()
    }
    await expect(stat(join(userData, 'harnesses', 'antigravity-temp'))).rejects.toMatchObject({ code: 'ENOENT' })
    const sessions = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const paths: string[] = []
          for (const launch of [first, second]) {
            const env = yield* launch.prepareSession!
            const path = env.TEMP ?? env.TMPDIR
            expect((yield* Effect.promise(() => stat(path!))).isDirectory()).toBe(true)
            paths.push(path!)
          }
          return paths
        }),
      ),
    )
    expect(new Set(sessions).size).toBe(2)
    for (const path of sessions) await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' })
  })
})
