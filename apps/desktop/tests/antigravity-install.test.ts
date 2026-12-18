import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { HarnessSettingsStore } from '@watchtower/core/ports/harness-settings'
import { HarnessSetupEvents } from '@watchtower/core/ports/harness-setup-events'
import {
  type HarnessInstallOptions,
  HarnessInstallService,
  harnessInstallServiceLayer,
  MANIFEST_CHECK_INTERVAL,
} from '@watchtower/infrastructure/agent-harnesses/antigravity/install-service'
import { managedAntigravityDirectory } from '@watchtower/infrastructure/agent-harnesses/antigravity/launcher'
import { antigravityProfileDirectory } from '@watchtower/infrastructure/agent-harnesses/antigravity/profiles'
import { antigravityTarget, manifestBase } from '@watchtower/infrastructure/agent-harnesses/antigravity/release'
import {
  HarnessSetupActivity,
  harnessSetupActivityLayer,
} from '@watchtower/infrastructure/agent-harnesses/harness-auth/activity'
import { NodePlatformLive } from '@watchtower/infrastructure/platform/platform-live'
import type { HarnessInstallState } from '@watchtower/shared/schemas/harness-install'
import { describe, expect, it, observeSleeps } from '@watchtower/test-support/effect'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Queue from 'effect/Queue'
import * as TestClock from 'effect/testing/TestClock'
import { afterEach, beforeEach, vi } from 'vitest'

import { harnessSettingsMemoryLayer } from '@/platform/electron/main/harness-settings-store.js'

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
  return Effect.gen(function* () {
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
  })
}

describe('managed Antigravity runtime', () => {
  it.effect('checks the manifest, verifies a downloaded executable and activates it', () =>
    Effect.gen(function* () {
      const result = yield* fixture(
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
      const active = yield* Effect.promise(() => readFile(join(root, 'active.json'), 'utf8'))
      const { releaseId } = JSON.parse(active) as { releaseId: string }
      expect(yield* Effect.promise(() => readFile(join(root, 'versions', releaseId, 'agy.exe'), 'utf8'))).toBe(bytes)
    }),
  )

  it.effect.each([
    ['manifest URL', { url: executableUrl.replace('storage.googleapis.com', 'storage.googleapis.com.example.org') }, 1],
    ['checksum', { sha512: '0'.repeat(128) }, 2],
  ] as const)('rejects an invalid %s before handshake or activation', ([, overrides, calls]) =>
    Effect.gen(function* () {
      const fetch = vi.fn<typeof globalThis.fetch>(async url =>
        String(url).startsWith(manifestBase) ? manifest(overrides) : new Response(bytes),
      )
      const result = yield* fixture(
        Effect.flatMap(HarnessInstallService, service => service.start('antigravity')),
        { fetch },
      )
      expect(result.final).toMatchObject({ phase: 'failed', installedVersion: null })
      expect(result.verify).not.toHaveBeenCalled()
      expect(fetch).toHaveBeenCalledTimes(calls)
      const active = yield* Effect.flip(
        Effect.tryPromise({
          try: () => readFile(join(managedAntigravityDirectory(userData), 'active.json')),
          catch: error => error,
        }),
      )
      expect(active).toMatchObject({ code: 'ENOENT' })
    }),
  )

  it.effect('cancels only the matching operation and interrupts the download', () =>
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
      const result = yield* fixture(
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
      )
      expect(result.final.phase).toBe('cancelled')
    }),
  )

  it.effect('refuses removal while a configured override points into the managed directory', () =>
    Effect.gen(function* () {
      const results = yield* fixture(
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
    }),
  )

  it.effect('refuses removal during an Antigravity session or sign-in', () =>
    Effect.gen(function* () {
      const results = yield* fixture(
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
    }),
  )
})

interface BackgroundProbes {
  /** Waits until the manifest-check loop has finished a pass and parked on its next interval. */
  readonly checked: Effect.Effect<void>
  /** Waits until a removed instance's profile cleanup has finished and released its sign-in slot. */
  readonly removed: Effect.Effect<string>
}

/** The service over a settings document, without waiting for an install. */
function background<A, E>(
  instances: Record<string, unknown>,
  program: (
    probes: BackgroundProbes,
    fetch: ReturnType<typeof vi.fn<typeof globalThis.fetch>>,
  ) => Effect.Effect<A, E, HarnessInstallService | HarnessSettingsStore | HarnessSetupActivity>,
) {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => manifest())
  return observeSleeps(sleeps =>
    Effect.gen(function* () {
      const released = yield* Queue.unbounded<string>()
      // Profile removal holds the instance's sign-in slot until its files are gone.
      const activityLayer = Layer.effect(
        HarnessSetupActivity,
        Effect.map(Effect.service(HarnessSetupActivity), activity =>
          HarnessSetupActivity.of({
            ...activity,
            acquireAuth: (instanceId, driver) => {
              const release = activity.acquireAuth(instanceId, driver)
              return (
                release &&
                (() => {
                  release()
                  Queue.offerUnsafe(released, instanceId)
                })
              )
            },
          }),
        ),
      ).pipe(Layer.provide(harnessSetupActivityLayer))
      const dependencies = Layer.mergeAll(
        NodePlatformLive,
        activityLayer,
        harnessSettingsMemoryLayer(JSON.stringify({ version: 2, automaticUpdateChecks: true, instances })),
        HarnessSetupEvents.fromCallbacks({ onInstallChange: () => undefined, onAuthChange: () => undefined }),
      )
      const layer = harnessInstallServiceLayer({ userData, target, fetch, verify: () => Effect.succeed(true) }).pipe(
        Layer.provideMerge(dependencies),
      )
      const probes: BackgroundProbes = {
        checked: sleeps.awaitSleep(MANIFEST_CHECK_INTERVAL),
        removed: Queue.take(released),
      }
      return yield* Effect.gen(function* () {
        yield* probes.checked
        const result = yield* program(probes, fetch)
        return { result, fetch }
      }).pipe(Effect.provide(layer))
    }),
  )
}

describe('automatic Antigravity manifest check', () => {
  it.effect('stays off the network when no instance is enabled and no runtime is installed', () =>
    Effect.gen(function* () {
      const { fetch } = yield* background({}, ({ checked }) =>
        Effect.gen(function* () {
          yield* TestClock.adjust('8 hours')
          yield* checked
        }),
      )
      expect(fetch).not.toHaveBeenCalled()
    }),
  )

  it.effect('checks at start and then every 4 hours while an instance is enabled', () =>
    Effect.gen(function* () {
      const { fetch } = yield* background(
        { antigravity: { driver: 'antigravity', enabled: true } },
        ({ checked }, fetch) =>
          Effect.gen(function* () {
            expect(fetch).toHaveBeenCalledTimes(1)
            // Nothing is due before the interval, so no pass runs.
            yield* TestClock.adjust('3 hours')
            expect(fetch).toHaveBeenCalledTimes(1)
            yield* TestClock.adjust('1 hour')
            yield* checked
            expect(fetch).toHaveBeenCalledTimes(2)
          }),
      )
      expect(fetch.mock.calls[0]?.[0]).toBe(`${manifestBase}/${target.manifest}`)
    }),
  )
})

describe('Antigravity profile removal', () => {
  const profileFile = (instanceId: string) =>
    Effect.promise(async () => {
      const directory = antigravityProfileDirectory(userData, instanceId)
      await mkdir(directory, { recursive: true })
      await writeFile(join(directory, 'token.json'), '{}')
      return directory
    })
  const gone = (path: string) =>
    Effect.promise(() =>
      stat(path).then(
        () => false,
        () => true,
      ),
    )

  it.effect('stops the sessions of a removed extra instance, then deletes its profile and nothing else', () =>
    Effect.gen(function* () {
      const work = yield* profileFile('agy_work')
      const other = yield* profileFile('agy_other')
      const stopped: string[] = []
      yield* background(
        {
          agy_work: { driver: 'antigravity', enabled: true },
          agy_other: { driver: 'antigravity', enabled: true },
          codex_work: { driver: 'codex' },
        },
        ({ removed }) =>
          Effect.scoped(
            Effect.gen(function* () {
              const store = yield* HarnessSettingsStore
              const activity = yield* HarnessSetupActivity
              yield* activity.trackSession(
                'agy_work',
                'antigravity',
                gone(work).pipe(Effect.map(deleted => stopped.push(deleted ? 'late' : 'stopped'))),
              )
              yield* store.apply({ _tag: 'remove', instanceId: 'codex_work' })
              yield* store.apply({ _tag: 'remove', instanceId: 'agy_work' })
              expect(yield* removed).toBe('agy_work')
            }),
          ),
      )
      expect(stopped).toEqual(['stopped'])
      expect(yield* gone(work)).toBe(true)
      expect(yield* gone(other)).toBe(false)
    }),
  )

  it.effect('deletes the profile when the default instance is reset', () =>
    Effect.gen(function* () {
      const profile = yield* profileFile('antigravity')
      yield* background({ antigravity: { driver: 'antigravity', enabled: true } }, ({ removed }) =>
        Effect.gen(function* () {
          yield* (yield* HarnessSettingsStore).apply({ _tag: 'remove', instanceId: 'antigravity' })
          expect(yield* removed).toBe('antigravity')
        }),
      )
      expect(yield* gone(profile)).toBe(true)
    }),
  )
})
