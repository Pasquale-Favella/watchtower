import { chmod, mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import type { HarnessLauncherInput } from '@watchtower/core/ports/harness-launchers'
import type { AntigravityAuthMethod } from '@watchtower/shared/schemas/harness-driver-config'
import { it as itEffect } from '@watchtower/test-support/effect'
import * as Effect from 'effect/Effect'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { downloadedAntigravityDirectory } from '../src/agent-harnesses/antigravity/downloaded-runtime.js'
import {
  acquireAntigravityRunTemp,
  antigravityConfigIssue,
  type AntigravityOptions,
  makeAntigravityLauncher,
} from '../src/agent-harnesses/antigravity/launcher.js'
import { JsonRpcFailure } from '../src/agent-harnesses/drivers/json-rpc.js'
import { authError, setupProcessEnvironment } from '../src/agent-harnesses/harness-auth/setup-peer.js'
import { NodePlatformLive } from '../src/platform/platform-live.js'

let userData: string
beforeEach(async () => {
  userData = await mkdtemp(join(process.cwd(), '.antigravity-launcher-'))
  handshakes = []
})
afterEach(async () => {
  await rm(userData, { recursive: true, force: true })
})

const name = process.platform === 'win32' ? 'agy.exe' : 'agy'

type Behaviour = 'serves-acp' | 'needs-account' | 'refuses-acp' | 'hangs'
let handshakes: string[] = []

const connect: NonNullable<AntigravityOptions['connect']> = launch =>
  Effect.gen(function* () {
    handshakes.push(launch.command)
    const behaviour = yield* Effect.promise(() => readFile(launch.command, 'utf8'))
    if (behaviour === 'hangs') return yield* Effect.never
    if (behaviour !== 'serves-acp' && behaviour !== 'needs-account') return yield* authError('sign-in-failed')
    const request = () =>
      behaviour === 'needs-account' && launch.env.SSH_CONNECTION
        ? Effect.fail(new JsonRpcFailure({ reason: 'request-failed', code: -32000 }))
        : Effect.succeed({})
    return { rpc: { request }, initialized: { protocolVersion: 1 } }
  })

const resolveLaunch = (options: Partial<AntigravityOptions>, input: Partial<HarnessLauncherInput>) =>
  makeAntigravityLauncher({ userData, connect, handshakeTimeoutMs: 200, ...options }).pipe(
    Effect.flatMap(resolve =>
      resolve({
        instanceId: 'demo',
        instance: { driver: 'antigravity' },
        environment: {},
        secrets: {},
        ...input,
      }),
    ),
    Effect.provide(NodePlatformLive),
  )

async function createExecutable(file: string, content: Behaviour | (string & {}) = 'serves-acp'): Promise<string> {
  await writeFile(file, content)
  await chmod(file, 0o700)
  return file
}

/** Records the arguments and profile it was started with in `seen`. */
async function createAcpServer(seen: string): Promise<string> {
  const server = join(userData, 'server.cjs')
  await writeFile(
    server,
    `require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
      const { id } = JSON.parse(line)
      const started = { args: process.argv.slice(2), home: process.env.GEMINI_HOME }
      require('node:fs').writeFileSync(${JSON.stringify(seen)}, JSON.stringify(started))
      console.log(JSON.stringify({ jsonrpc: '2.0', id, result: { protocolVersion: 1 } }))
    })`,
  )
  const windows = process.platform === 'win32'
  return createExecutable(
    join(userData, windows ? 'agy.cmd' : 'agy'),
    windows ? `@"${process.execPath}" "${server}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${server}" "$@"\n`,
  )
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
      await writeFile(join(release, 'release.json'), JSON.stringify({ version: '1.5.2', bytes: 'serves-acp'.length }))
      return createExecutable(join(release, process.platform === 'win32' ? 'agy.exe' : 'antigravity'))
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

    it('skips a CLI that does not serve ACP and asks for an update', async () => {
      const old = await createExecutable(join(userData, name), 'refuses-acp')
      const outdated = {
        _tag: 'Failure',
        failure: { reason: 'invalid-config', message: expect.stringContaining('does not serve ACP') },
      }
      expect(await launch()).toMatchObject(outdated)
      expect(await launch(old)).toMatchObject(outdated)
      const downloaded = await createDownloadedCopy()
      expect(await launch()).toMatchObject({ _tag: 'Success', success: { command: downloaded } })
    })

    it('prefers a copy that is known to work over a CLI that did not answer in time', async () => {
      const slow = await createExecutable(join(userData, name), 'hangs')
      expect(await launch()).toMatchObject({ _tag: 'Success', success: { command: slow } })
      const downloaded = await createDownloadedCopy()
      expect(await launch()).toMatchObject({ _tag: 'Success', success: { command: downloaded } })
    })

    it('learns from a profile with no account whether the CLI needs one', async () => {
      await createExecutable(join(userData, name), 'needs-account')
      expect(await launch()).toMatchObject({ _tag: 'Success', success: { sessionNeedsAccount: true } })
      await createExecutable(join(userData, name), 'serves-acp')
      expect(await launch()).not.toHaveProperty('success.sessionNeedsAccount')
    })

    itEffect.live('asks a CLI that serves ACP once, and again after its file changes', () =>
      Effect.gen(function* () {
        const command = yield* Effect.promise(() => createExecutable(join(userData, name)))
        const input = { instanceId: 'demo', instance: { driver: 'antigravity' as const }, environment: {}, secrets: {} }
        const resolve = yield* makeAntigravityLauncher({ userData, connect, environment: { PATH: userData } })
        yield* resolve(input)
        yield* resolve(input)
        expect(handshakes).toEqual([command])
        yield* Effect.promise(() => utimes(command, new Date(0), new Date(0)))
        yield* resolve(input)
        expect(handshakes).toEqual([command, command])
      }).pipe(Effect.provide(NodePlatformLive)),
    )

    itEffect.live('performs the handshake with a real process in a profile that is removed afterwards', () =>
      Effect.gen(function* () {
        const seen = join(userData, 'seen.json')
        const command = yield* Effect.promise(() => createAcpServer(seen))
        const result = yield* resolveLaunch(
          { environment: { PATH: userData }, connect: undefined, handshakeTimeoutMs: undefined },
          {},
        )
        expect(result.command).toBe(command)
        const { args, home } = JSON.parse(yield* Effect.promise(() => readFile(seen, 'utf8')))
        expect(args).toEqual(['acp', '--gemini-dir', home, '--app-data-dir', 'antigravity-acp'])
        expect(result.args).not.toContain(home)
        yield* Effect.promise(() => expect(stat(home)).rejects.toMatchObject({ code: 'ENOENT' }))
      }),
    )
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
