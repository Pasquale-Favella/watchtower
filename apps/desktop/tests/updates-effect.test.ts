import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Fiber from 'effect/Fiber'
import * as FileSystem from 'effect/FileSystem'
import * as Scope from 'effect/Scope'
import * as TestClock from 'effect/testing/TestClock'

import { UpdateError } from '../src/platform/electron/main/updates.js'
import {
  advance,
  AUTOMATIC_OFF,
  CURRENT_VERSION,
  makeUpdates,
  NEW_RELEASE,
  NOTHING_NEW,
  settle,
  type UpdatesFixtureOptions,
} from './support/app-updates.js'

const NEWER_RELEASE = { ...NEW_RELEASE, version: '0.4.0' }
/** The user's own clicks only: the schedule stays off. */
const makeManual = (options: UpdatesFixtureOptions = {}) => makeUpdates({ settings: AUTOMATIC_OFF, ...options })

/** An operation that reports when it starts and ends only when told to. */
const held = <A>(result: A) =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<undefined>()
    const finish = yield* Deferred.make<undefined>()
    const run = Deferred.succeed(started, undefined).pipe(Effect.andThen(Deferred.await(finish)), Effect.as(result))
    return { run, started: Deferred.await(started), finish: Deferred.succeed(finish, undefined) }
  })

describe('scoped app updates', () => {
  it.effect('does no network work at boot and guards download/install before a check', () =>
    Effect.gen(function* () {
      const scope = yield* Scope.make()
      const f = yield* makeUpdates().pipe(Scope.provide(scope))
      expect(yield* f.updates.status).toMatchObject({ phase: 'idle', installSupported: true })
      expect(yield* f.updates.download).toMatchObject({ phase: 'idle' })
      expect(yield* f.updates.install).toMatchObject({ phase: 'idle' })
      expect(f.check).not.toHaveBeenCalled()
      expect(f.download).not.toHaveBeenCalled()
      expect(f.requestInstall).not.toHaveBeenCalled()
      yield* Scope.close(scope, Exit.void)
      expect(f.unsubscribe).toHaveBeenCalledTimes(1)
    }),
  )

  it.effect('a manual check never downloads, progress is reported, and installing is explicit', () =>
    Effect.gen(function* () {
      const file = yield* held(process.execPath)
      const f = yield* makeManual({ driver: { download: file.run } })
      expect(yield* f.updates.check).toMatchObject({ phase: 'available', latestVersion: '0.3.0' })
      yield* settle
      expect((yield* f.updates.status).phase).toBe('available')
      const downloading = yield* Effect.forkChild(f.updates.download)
      yield* file.started
      f.progress(42)
      yield* settle
      expect(yield* f.updates.status).toMatchObject({ phase: 'downloading', progress: 42 })
      expect(yield* f.updates.install).toMatchObject({ phase: 'downloading' })
      yield* file.finish
      expect(yield* Fiber.join(downloading)).toMatchObject({ phase: 'ready', progress: 100 })
      expect(f.requestInstall).not.toHaveBeenCalled()
      expect(yield* f.updates.install).toMatchObject({ phase: 'installing' })
      yield* f.updates.install
      expect(f.requestInstall).toHaveBeenCalledExactlyOnceWith(f.install)
      expect(f.install).not.toHaveBeenCalled()
      f.progress(99)
      yield* settle
      expect(yield* f.updates.status).toMatchObject({ phase: 'installing', progress: 100 })
      const revisions = f.changed.map(status => status.revision)
      expect(revisions).toEqual([...new Set(revisions)].sort((a, b) => a - b))
    }),
  )

  it.effect('shares one check even when its original caller is interrupted', () =>
    Effect.gen(function* () {
      const result = yield* held(NEW_RELEASE)
      let checks = 0
      const f = yield* makeManual({ driver: { check: Effect.suspend(() => (checks++, result.run)) } })
      const first = yield* Effect.forkChild(f.updates.check)
      yield* result.started
      const second = yield* Effect.forkChild(f.updates.check, { startImmediately: true })
      yield* Fiber.interrupt(first)
      yield* result.finish
      expect(yield* Fiber.join(second)).toMatchObject({ phase: 'available' })
      expect(checks).toBe(1)
    }),
  )

  for (const offer of [NEW_RELEASE, NOTHING_NEW]) {
    it.effect(`queues and coalesces downloads behind a check when availability is ${offer.available}`, () =>
      Effect.gen(function* () {
        const result = yield* held(offer)
        const f = yield* makeManual({ driver: { check: result.run } })
        const check = yield* Effect.forkChild(f.updates.check)
        yield* result.started
        const first = yield* Effect.forkChild(f.updates.download, { startImmediately: true })
        const second = yield* Effect.forkChild(f.updates.download, { startImmediately: true })
        expect(f.download).not.toHaveBeenCalled()
        yield* result.finish
        expect(yield* Fiber.join(check)).toMatchObject({ phase: offer.available ? 'available' : 'current' })
        const downloaded = yield* Fiber.join(first)
        expect(downloaded.phase).toBe(offer.available ? 'ready' : 'current')
        expect(yield* Fiber.join(second)).toEqual(downloaded)
        expect(f.download).toHaveBeenCalledTimes(offer.available ? 1 : 0)
      }),
    )
  }

  it.effect('runs a requested check after an in-flight download', () =>
    Effect.gen(function* () {
      const file = yield* held(process.execPath)
      const f = yield* makeManual({ driver: { download: file.run } })
      yield* f.updates.check
      const download = yield* Effect.forkChild(f.updates.download)
      yield* file.started
      const check = yield* Effect.forkChild(f.updates.check, { startImmediately: true })
      expect(f.check).toHaveBeenCalledTimes(2)
      yield* file.finish
      expect(yield* Fiber.join(download)).toMatchObject({ phase: 'ready' })
      expect(yield* Fiber.join(check)).toMatchObject({ phase: 'ready' })
      expect(f.check).toHaveBeenCalledTimes(3)
    }),
  )

  it.effect('cancels owned work when its scope closes', () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<undefined>()
      let cancelled = 0
      const scope = yield* Scope.make()
      const f = yield* makeManual({
        driver: {
          download: Deferred.succeed(started, undefined).pipe(
            Effect.andThen(Effect.never),
            Effect.onInterrupt(() => Effect.sync(() => cancelled++)),
          ),
        },
      }).pipe(Scope.provide(scope))
      yield* f.updates.check
      const caller = Effect.forkChild(f.updates.download, { startImmediately: true })
      const callers = [yield* caller, yield* caller]
      yield* Deferred.await(started)
      yield* Scope.close(scope, Exit.void)
      yield* Effect.forEach(callers, Fiber.await)
      expect(cancelled).toBe(1)
      expect(f.unsubscribe).toHaveBeenCalledTimes(1)
      expect(f.requestInstall).not.toHaveBeenCalled()
    }),
  )

  it.effect('only offers the release page without a driver', () =>
    Effect.gen(function* () {
      const f = yield* makeUpdates({ driver: null, unavailableReason: 'Use the release page.' })
      const { status, check, download, install } = f.updates
      for (const result of yield* Effect.all([status, check, download, install])) {
        expect(result).toMatchObject({
          phase: 'unsupported',
          installSupported: false,
          message: 'Use the release page.',
        })
      }
      expect(f.requestInstall).not.toHaveBeenCalled()
    }),
  )

  it.effect('checks but never downloads or installs where the app cannot be replaced', () =>
    Effect.gen(function* () {
      const f = yield* makeUpdates({ unavailableReason: 'Use the release page.' })
      yield* advance('15 seconds')
      const offer = {
        phase: 'available',
        installSupported: false,
        updateAvailable: true,
        tag: 'v0.3.0',
        message: 'Use the release page.',
      }
      expect(yield* f.updates.status).toMatchObject(offer)
      expect(yield* f.updates.download).toMatchObject(offer)
      expect(yield* f.updates.install).toMatchObject(offer)
      expect(f.download).not.toHaveBeenCalled()
      expect(f.requestInstall).not.toHaveBeenCalled()
    }),
  )
})

describe('offers and failures', () => {
  it.effect('publishes release metadata and checkedAt on a completed check', () =>
    Effect.gen(function* () {
      const f = yield* makeManual()
      expect(yield* f.updates.status).toMatchObject({ releaseName: null, releaseNotes: null, checkedAt: null })
      yield* TestClock.setTime(Date.parse('2026-11-24T12:00:00.000Z'))
      const status = yield* f.updates.check
      expect(status).toMatchObject({
        phase: 'available',
        releaseName: 'Watchtower 0.3.0',
        releaseNotes: '- Faster scans',
        releaseDate: '2026-11-20T10:00:00.000Z',
        checkedAt: '2026-11-24T12:00:00.000Z',
      })
      yield* settle
      expect(f.changed.at(-1)).toEqual(status)
    }),
  )

  it.effect('clears release info when the newest check finds nothing, but still sets checkedAt', () =>
    Effect.gen(function* () {
      const f = yield* makeManual({ checks: [NEW_RELEASE, NOTHING_NEW] })
      yield* f.updates.check
      expect(yield* f.updates.check).toMatchObject({
        phase: 'current',
        updateAvailable: false,
        releaseName: null,
        releaseNotes: null,
        checkedAt: expect.any(String),
      })
    }),
  )

  it.effect('reports a failed check with nothing on offer, and can retry it', () =>
    Effect.gen(function* () {
      const f = yield* makeManual({ checks: ['fail', NOTHING_NEW] })
      expect(yield* f.updates.check).toMatchObject({
        phase: 'error',
        message: expect.any(String),
        checkedAt: expect.any(String),
      })
      expect(yield* f.updates.check).toMatchObject({ phase: 'current', message: null })
    }),
  )

  it.effect('a failed check keeps the offer on screen throughout', () =>
    Effect.gen(function* () {
      const f = yield* makeManual({ checks: [NEW_RELEASE, 'fail'] })
      yield* f.updates.check
      yield* settle
      f.changed.length = 0
      yield* advance('5 minutes')
      expect(yield* f.updates.check).toMatchObject({
        phase: 'available',
        latestVersion: '0.3.0',
        releaseNotes: '- Faster scans',
        message: null,
        checkedAt: '1970-01-01T00:05:00.000Z',
      })
      yield* settle
      expect(new Set(f.phases())).toEqual(new Set(['available']))
    }),
  )

  it.effect('a failed download returns to the offer with a message, and one click retries it', () =>
    Effect.gen(function* () {
      const f = yield* makeManual({ downloads: ['fail', 'ok'] })
      yield* f.updates.check
      expect(yield* f.updates.download).toMatchObject({
        phase: 'available',
        updateAvailable: true,
        latestVersion: '0.3.0',
        progress: null,
        message: expect.stringContaining('download failed'),
      })
      yield* f.updates.install
      expect(f.requestInstall).not.toHaveBeenCalled()
      expect(yield* f.updates.download).toMatchObject({ phase: 'ready', message: null })
    }),
  )

  it.effect('a clicked download checks again first and takes a newer release', () =>
    Effect.gen(function* () {
      const f = yield* makeManual({ checks: [NEW_RELEASE, NEWER_RELEASE] })
      yield* f.updates.check
      expect(yield* f.updates.download).toMatchObject({ phase: 'ready', latestVersion: '0.4.0' })
    }),
  )

  it.effect('a clicked download falls back to the known offer when that check fails', () =>
    Effect.gen(function* () {
      const f = yield* makeManual({ checks: [NEW_RELEASE, 'fail'] })
      yield* f.updates.check
      expect(yield* f.updates.download).toMatchObject({ phase: 'ready', latestVersion: '0.3.0' })
    }),
  )

  it.effect('a clicked download of a withdrawn release downloads nothing', () =>
    Effect.gen(function* () {
      const f = yield* makeManual({ checks: [NEW_RELEASE, NOTHING_NEW] })
      yield* f.updates.check
      expect(yield* f.updates.download).toMatchObject({ phase: 'current', updateAvailable: false })
      expect(f.download).not.toHaveBeenCalled()
    }),
  )

  it.effect('a clicked download never fetches a release the check rejected', () =>
    Effect.gen(function* () {
      let checks = 0
      const f = yield* makeManual({
        driver: {
          check: Effect.suspend(() =>
            ++checks === 1 ? Effect.succeed(NEW_RELEASE) : Effect.fail(new UpdateError({ code: 'invalid-update' })),
          ),
        },
      })
      yield* f.updates.check
      expect(yield* f.updates.download).toMatchObject({ phase: 'available', message: expect.any(String) })
      expect(f.download).not.toHaveBeenCalled()
    }),
  )

  for (const [name, later] of [
    ['fails', 'fail'],
    ['finds nothing', NOTHING_NEW],
    ['finds the same release', NEW_RELEASE],
  ] as const) {
    it.effect(`keeps a downloaded update, with its notes, when a later check ${name}`, () =>
      Effect.gen(function* () {
        const f = yield* makeManual({ checks: [NEW_RELEASE, NEW_RELEASE, later] })
        yield* f.updates.check
        const ready = yield* f.updates.download
        yield* settle
        f.changed.length = 0
        yield* advance('5 minutes')
        const rechecked = yield* f.updates.check
        expect(rechecked).toEqual({
          ...ready,
          revision: rechecked.revision,
          checkedAt: '1970-01-01T00:05:00.000Z',
        })
        yield* settle
        expect(new Set(f.phases())).toEqual(new Set(['ready']))
        expect((yield* f.updates.install).phase).toBe('installing')
      }),
    )
  }
})

describe('installing', () => {
  const at = Date.parse('2026-12-01T12:00:00.000Z')
  const record = (patch: object = {}) =>
    JSON.stringify({ fromVersion: CURRENT_VERSION, targetVersion: '0.3.0', startedAt: at, ...patch })

  it.effect('records the install before handing over to the installer', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const f = yield* makeManual()
      yield* TestClock.setTime(at)
      yield* f.updates.check
      yield* f.updates.download
      yield* f.updates.install
      expect(JSON.parse(yield* fs.readFileString(f.recordFile))).toEqual(JSON.parse(record()))
      expect(f.requestInstall).toHaveBeenCalledTimes(1)
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  )

  it.effect('downloads again, without quitting, when the downloaded file is gone', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const again = yield* held(undefined)
      let downloads = 0
      const f = yield* makeManual({
        driver: {
          download: Effect.suspend(() =>
            ++downloads === 1 ? Effect.succeed('/missing/update.exe') : Effect.as(again.run, process.execPath),
          ),
        },
      })
      yield* f.updates.check
      yield* f.updates.download
      expect((yield* f.updates.install).phase).toBe('downloading')
      yield* again.started
      yield* again.finish
      yield* settle
      expect((yield* f.updates.status).phase).toBe('ready')
      expect(f.requestInstall).not.toHaveBeenCalled()
      expect(yield* fs.exists(f.recordFile)).toBe(false)
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  )

  it.effect('says when the last install was not applied, and leaves that download to the user', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(at)
      const early = yield* makeManual({ installRecord: record() })
      yield* advance('4 minutes')
      // The installer may still be running.
      expect(yield* early.updates.check).toMatchObject({ phase: 'available', message: null })
      yield* advance('1 minute')
      expect(yield* early.updates.check).toMatchObject({ message: expect.stringContaining('was not applied') })

      const f = yield* makeUpdates({ installRecord: record() })
      yield* advance('15 seconds')
      expect(f.check).toHaveBeenCalledTimes(1)
      expect(yield* f.updates.status).toMatchObject({
        phase: 'available',
        message: expect.stringContaining('was not applied'),
      })
      expect(f.download).not.toHaveBeenCalled()
      expect(yield* f.updates.download).toMatchObject({ phase: 'ready', message: null })
    }),
  )

  it.effect('tolerates a corrupt record', () =>
    Effect.gen(function* () {
      const f = yield* makeManual({ installRecord: '{"fromVersion":' })
      expect(yield* f.updates.check).toMatchObject({ phase: 'available', message: null })
    }),
  )

  it.effect('deletes the record once the version changed', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const f = yield* makeManual({ installRecord: record({ fromVersion: '0.2.5', targetVersion: CURRENT_VERSION }) })
      expect(yield* fs.exists(f.recordFile)).toBe(false)
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  )
})
