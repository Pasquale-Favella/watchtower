import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'

import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { HarnessSettingsStore } from '@/core/ports/harness-settings.js'
import { HarnessSetupEvents } from '@/core/ports/harness-setup-events.js'
import {
  type HarnessInstallOptions,
  HarnessInstallService,
  harnessInstallServiceLayer,
} from '@/infrastructure/agent-harnesses/antigravity/install-service.js'
import { managedAntigravityDirectory } from '@/infrastructure/agent-harnesses/antigravity/launcher.js'
import { antigravityTarget, manifestBase } from '@/infrastructure/agent-harnesses/antigravity/release.js'
import {
  HarnessSetupActivity,
  harnessSetupActivityLayer,
} from '@/infrastructure/agent-harnesses/harness-auth/activity.js'
import { NodePlatformLive } from '@/infrastructure/platform/platform-live.js'
import { harnessSettingsMemoryLayer } from '@/platform/electron/main/harness-settings-store.js'
import type { HarnessInstallState } from '@/shared/schemas/harness-install.js'

let userData: string
beforeEach(async () => {
  userData = await mkdtemp(join(process.cwd(), '.antigravity-install-'))
})
afterEach(async () => {
  await rm(userData, { recursive: true, force: true })
})

const target = antigravityTarget('win32', 'x64')!
const version = '1.2.3'
const executableUrl =
  'https://storage.googleapis.com/antigravity-public/antigravity-cli/1.2.3-123/windows-x64/cli_windows_x64.exe'
const bytes = 'signed runtime fixture'
const sha512 = createHash('sha512').update(bytes).digest('hex')

function manifest(overrides: { url?: string; sha512?: string } = {}): Response {
  return Response.json({ version, url: executableUrl, sha512, ...overrides })
}

const complete = new Set(['succeeded', 'failed', 'cancelled'])

function fixture<A, E>(
  program: Effect.Effect<A, E, HarnessInstallService | HarnessSettingsStore | HarnessSetupActivity>,
  options: Partial<HarnessInstallOptions> = {},
) {
  const events: HarnessInstallState[] = []
  const fetch = vi.fn<typeof globalThis.fetch>(async url =>
    String(url).startsWith(manifestBase)
      ? manifest()
      : new Response(bytes, { headers: { 'Content-Length': String(bytes.length) } }),
  )
  const verify = vi.fn<NonNullable<HarnessInstallOptions['verify']>>(() => Effect.succeed(true))
  return Effect.runPromise(
    Effect.gen(function* () {
      const done = yield* Deferred.make<HarnessInstallState>()
      const dependencies = Layer.mergeAll(
        NodePlatformLive,
        harnessSetupActivityLayer,
        harnessSettingsMemoryLayer(JSON.stringify({ version: 2, automaticUpdateChecks: false, instances: {} })),
        HarnessSetupEvents.fromCallbacks({
          onInstallChange: state => {
            events.push(state)
            if (state.canInstall && complete.has(state.phase)) Deferred.doneUnsafe(done, Effect.succeed(state))
          },
          onAuthChange: () => undefined,
        }),
      )
      const layer = harnessInstallServiceLayer({
        userData,
        target,
        fetch,
        verify,
        freeBytes: async () => 3n * 1024n ** 3n,
        ...options,
      }).pipe(Layer.provideMerge(dependencies))
      return yield* program.pipe(
        Effect.flatMap(result =>
          Effect.gen(function* () {
            const final = yield* Deferred.await(done)
            return { result, final, events, fetch, verify }
          }),
        ),
        Effect.provide(layer),
      )
    }).pipe(Effect.timeout('5 seconds')),
  )
}

describe('managed Antigravity runtime', () => {
  it('checks the manifest, verifies a downloaded executable and activates it', async () => {
    const result = await fixture(
      Effect.gen(function* () {
        const service = yield* HarnessInstallService
        yield* service.check()
        return yield* service.start('antigravity')
      }),
    )
    expect(result.result).toMatchObject({ phase: 'downloading', canInstall: false })
    expect(result.final).toMatchObject({ phase: 'succeeded', installedVersion: version, canRemove: true })
    expect(result.events.map(state => state.phase)).toEqual(
      expect.arrayContaining(['idle', 'downloading', 'extracting', 'verifying', 'succeeded']),
    )
    expect(result.fetch.mock.calls.map(([url]) => url)).toEqual([
      `${manifestBase}/windows_amd64.json`,
      `${manifestBase}/windows_amd64.json`,
      executableUrl,
    ])
    expect(result.fetch.mock.calls[2]?.[1]).toMatchObject({ redirect: 'error' })
    expect(result.verify).toHaveBeenCalledWith(expect.stringContaining('agy.exe'), version, expect.any(String))
    const root = managedAntigravityDirectory(userData)
    const { releaseId } = JSON.parse(await readFile(join(root, 'active.json'), 'utf8')) as { releaseId: string }
    expect(await readFile(join(root, 'versions', releaseId, 'agy.exe'), 'utf8')).toBe(bytes)
  })

  it.each([
    ['manifest URL', { url: executableUrl.replace('storage.googleapis.com', 'storage.googleapis.com.example.org') }, 1],
    ['checksum', { sha512: '0'.repeat(128) }, 2],
  ] as const)('rejects an invalid %s before handshake or activation', async (_label, overrides, calls) => {
    const fetch = vi.fn<typeof globalThis.fetch>(async url =>
      String(url).startsWith(manifestBase) ? manifest(overrides) : new Response(bytes),
    )
    const result = await fixture(
      Effect.flatMap(HarnessInstallService, service => service.start('antigravity')),
      { fetch },
    )
    expect(result.final).toMatchObject({ phase: 'failed', installedVersion: null })
    expect(result.verify).not.toHaveBeenCalled()
    expect(fetch).toHaveBeenCalledTimes(calls)
    await expect(readFile(join(managedAntigravityDirectory(userData), 'active.json'))).rejects.toMatchObject({
      code: 'ENOENT',
    })
  })

  it('cancels only the matching operation and interrupts the download', async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const released = yield* Deferred.make()
        const started = yield* Deferred.make()
        const fetch: typeof globalThis.fetch = async (url, init) => {
          if (String(url).startsWith(manifestBase)) return manifest()
          return new Promise((_resolve, reject) => {
            Deferred.doneUnsafe(started, Effect.void)
            init?.signal?.addEventListener('abort', () => {
              Deferred.doneUnsafe(released, Effect.void)
              reject(new Error('aborted'))
            })
          })
        }
        return yield* Effect.promise(() =>
          fixture(
            Effect.gen(function* () {
              const service = yield* HarnessInstallService
              const state = yield* service.start('antigravity')
              yield* Deferred.await(started)
              const bad = yield* Effect.result(service.cancel({ driver: 'antigravity', operationId: 'wrong-id' }))
              expect(bad).toMatchObject({ _tag: 'Failure', failure: { code: 'unknown-operation' } })
              yield* service.cancel({ driver: 'antigravity', operationId: state.operationId! })
              yield* Deferred.await(released)
            }),
            { fetch },
          ),
        )
      }),
    )
    expect(result.final.phase).toBe('cancelled')
  })

  it('refuses removal while a configured override points into the managed directory', async () => {
    const results = await fixture(
      Effect.gen(function* () {
        const service = yield* HarnessInstallService
        const store = yield* HarnessSettingsStore
        yield* store.apply({
          _tag: 'set-runtime',
          instanceId: 'antigravity',
          binaryPath: join(managedAntigravityDirectory(userData), 'versions', 'agy.exe'),
          launchArgs: null,
        })
        const result = yield* Effect.result(service.remove('antigravity'))
        yield* service.start('antigravity')
        return result
      }),
    )
    expect(results.result).toMatchObject({ _tag: 'Failure', failure: { code: 'remove-failed' } })
  })

  it('refuses removal during an Antigravity session or sign-in', async () => {
    const results = await fixture(
      Effect.gen(function* () {
        const service = yield* HarnessInstallService
        const activity = yield* HarnessSetupActivity
        const session = yield* Effect.scoped(
          Effect.gen(function* () {
            yield* activity.trackSession('antigravity', 'antigravity', Effect.void)
            return yield* Effect.result(service.remove('antigravity'))
          }),
        )
        const release = activity.acquireAuth('antigravity', 'antigravity')!
        const auth = yield* Effect.ensuring(Effect.result(service.remove('antigravity')), Effect.sync(release))
        yield* service.start('antigravity')
        return [session, auth]
      }),
    )
    for (const result of results.result) expect(result).toMatchObject({ _tag: 'Failure', failure: { code: 'busy' } })
  })
})
