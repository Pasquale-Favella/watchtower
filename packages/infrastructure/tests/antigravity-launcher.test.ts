import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import type { HarnessLauncherInput } from '@watchtower/core/ports/harness-launchers'
import { CommandRunner } from '@watchtower/core/ports/process'
import type { AntigravityAuthMethod } from '@watchtower/shared/schemas/harness-driver-config'
import * as Effect from 'effect/Effect'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { downloadedAntigravityDirectory } from '../src/agent-harnesses/antigravity/downloaded-runtime.js'
import {
  acquireAntigravityRunTemp,
  antigravityConfigIssue,
  type AntigravityOptions,
  makeAntigravityLauncher,
  setupProcessEnvironment,
} from '../src/agent-harnesses/antigravity/launcher.js'

let userData: string
beforeEach(async () => {
  userData = await mkdtemp(join(process.cwd(), '.antigravity-launcher-'))
})
afterEach(async () => {
  await rm(userData, { recursive: true, force: true })
})

const name = process.platform === 'win32' ? 'agy.exe' : 'agy'

const versionRunner = CommandRunner.of({
  run: (command, args) =>
    Effect.promise(async () => ({
      stdout: await readFile([command, ...args].find(word => /[\\/]agy(?:\.exe)?$/.test(word)) ?? command, 'utf8'),
      exitCode: 0,
    })),
  start: () => Effect.die('The launcher starts no process.'),
})

const resolveLaunch = (options: Partial<AntigravityOptions>, input: Partial<HarnessLauncherInput>) =>
  makeAntigravityLauncher({ userData, ...options }).pipe(
    Effect.flatMap(resolve =>
      resolve({
        instanceId: 'demo',
        instance: { driver: 'antigravity' },
        environment: {},
        secrets: {},
        ...input,
      }),
    ),
    Effect.provideService(CommandRunner, versionRunner),
  )

async function createExecutable(file: string, version = '1.5.0'): Promise<string> {
  await writeFile(file, version)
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
      resolveLaunch(
        {},
        {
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
        },
      ),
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
      AGY_CLI_DISABLE_AUTO_UPDATE: 'true',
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

  describe('binary choice', () => {
    const launch = (binaryPath?: string) =>
      Effect.runPromise(
        Effect.result(
          resolveLaunch(
            { environment: { PATH: userData } },
            { instance: { driver: 'antigravity', config: binaryPath ? { binaryPath } : {} } },
          ),
        ),
      )
    async function createDownloadedCopy(): Promise<string> {
      const root = downloadedAntigravityDirectory(userData)
      const releaseId = 'a'.repeat(64)
      const release = join(root, 'versions', releaseId)
      await mkdir(release, { recursive: true })
      await writeFile(join(root, 'active.json'), JSON.stringify({ releaseId }))
      await writeFile(join(release, 'release.json'), JSON.stringify({ version: '1.5.2', bytes: 5 }))
      return createExecutable(join(release, process.platform === 'win32' ? 'agy.exe' : 'antigravity'), '1.5.2')
    }

    it('prefers the custom path, then PATH, then the copy downloaded by an earlier version', async () => {
      const pathBin = await createExecutable(join(userData, name))
      await mkdir(join(userData, 'custom'))
      const override = await createExecutable(join(userData, 'custom', name))
      const wrongName = await createExecutable(join(userData, 'custom', 'other.exe'))
      const downloaded = await createDownloadedCopy()

      expect(await launch(override)).toMatchObject({ _tag: 'Success', success: { command: override } })
      expect(await launch(wrongName)).toMatchObject({ _tag: 'Failure', failure: { reason: 'invalid-config' } })
      const onPath = await launch()
      expect(onPath).toMatchObject({ _tag: 'Success', success: { command: pathBin } })
      expect(onPath).not.toHaveProperty('success.warning')
      await rm(pathBin)
      expect(await launch()).toMatchObject({
        _tag: 'Success',
        success: { command: downloaded, version: '1.5.2', warning: expect.stringContaining('no more updates') },
      })
      await rm(downloaded)
      expect(await launch()).toMatchObject({ _tag: 'Failure', failure: { reason: 'not-installed' } })
    })

    it('skips a CLI that is too old for ACP and says how to update it', async () => {
      const old = await createExecutable(join(userData, name), '1.4.12')
      const outdated = {
        _tag: 'Failure',
        failure: { reason: 'invalid-config', message: expect.stringContaining('agy update') },
      }
      expect(await launch()).toMatchObject(outdated)
      expect(await launch(old)).toMatchObject(outdated)
      const downloaded = await createDownloadedCopy()
      expect(await launch()).toMatchObject({ _tag: 'Success', success: { command: downloaded } })
    })

    it('leaves a CLI that does not report a version to the ACP handshake', async () => {
      const unknown = await createExecutable(join(userData, name), 'development build')
      expect(await launch()).toMatchObject({ _tag: 'Success', success: { command: unknown } })
    })
  })

  it('reports missing credentials for an API-key instance', async () => {
    const binaryPath = await createExecutable(join(userData, name))
    const result = await Effect.runPromise(
      Effect.result(
        resolveLaunch(
          {},
          { instance: { driver: 'antigravity', config: { binaryPath, authMethod: 'gemini-api-key' } } },
        ),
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
      Effect.runPromise(resolveLaunch({}, { instance: { driver: 'antigravity', config: { binaryPath } } }))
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
