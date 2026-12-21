import { HarnessSettingsStore } from '@watchtower/core/ports/harness-settings'
import { type UpdateStatus, updateStatusSchema } from '@watchtower/shared/schemas/updates'
import * as Clock from 'effect/Clock'
import * as Context from 'effect/Context'
import * as Deferred from 'effect/Deferred'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as FiberHandle from 'effect/FiberHandle'
import type * as FileSystem from 'effect/FileSystem'
import * as Layer from 'effect/Layer'
import * as Queue from 'effect/Queue'
import * as Ref from 'effect/Ref'
import * as Schedule from 'effect/Schedule'
import * as Schema from 'effect/Schema'
import * as Semaphore from 'effect/Semaphore'
import * as Stream from 'effect/Stream'

import { NO_RELEASE_INFO, type ReleaseInfo } from '@/platform/electron/main/release-notes.js'

const decodeUpdateStatus = Schema.decodeUnknownEffect(updateStatusSchema)

/** Automatic checks run this long after the service starts, then every interval (ADR 0048). */
export const AUTOMATIC_CHECK_STARTUP_DELAY = Duration.seconds(15)
export const AUTOMATIC_CHECK_INTERVAL = Duration.hours(4)

export class UpdateError extends Schema.TaggedError<UpdateError>()('UpdateError', {
  code: Schema.Literals(['check-failed', 'download-failed', 'invalid-update']),
}) {}

/** A completed check. The release fields are already sanitized by the adapter (see release-notes.ts). */
export interface UpdateCheckResult extends Partial<ReleaseInfo> {
  readonly version: string
  readonly available: boolean
}

/** The library adapter owns transport, checksums, signatures and cancellation. */
export interface UpdateDriver {
  readonly check: Effect.Effect<UpdateCheckResult, UpdateError>
  readonly download: Effect.Effect<void, UpdateError>
  readonly subscribeProgress: (notify: (percent: number) => void) => () => void
  readonly install: () => void
}

export interface UpdateSource {
  readonly driver: UpdateDriver | null
  readonly unavailableReason: string | null
}

export interface UpdatesOptions {
  readonly currentVersion: string
  readonly source: Effect.Effect<UpdateSource, never, FileSystem.FileSystem>
  readonly onChange: (status: UpdateStatus) => void
  readonly requestInstall: (install: () => void) => void
}

/**
 * Whether automatic update checks are on, as it changes. The toggle is a Harness Setting the server owns (ADR 0060);
 * the shell reads it over its host connection.
 */
export class AutomaticUpdateChecks extends Context.Service<
  AutomaticUpdateChecks,
  { readonly enabled: Stream.Stream<boolean> }
>()('watchtower/main/AutomaticUpdateChecks') {
  /** Reads the toggle from a Harness Settings store in the same process. */
  static readonly fromHarnessSettings: Layer.Layer<AutomaticUpdateChecks, never, HarnessSettingsStore> = Layer.effect(
    AutomaticUpdateChecks,
    Effect.map(HarnessSettingsStore, settings =>
      AutomaticUpdateChecks.of({
        enabled: Stream.fromEffect(Effect.map(settings.get, stored => stored.automaticUpdateChecks)).pipe(
          Stream.concat(Stream.map(settings.changes, view => view.automaticUpdateChecks)),
        ),
      }),
    ),
  )
}

export class AppUpdates extends Context.Service<
  AppUpdates,
  {
    readonly status: Effect.Effect<UpdateStatus>
    readonly check: Effect.Effect<UpdateStatus>
    readonly download: Effect.Effect<UpdateStatus>
    readonly install: Effect.Effect<UpdateStatus>
  }
>()('watchtower/main/AppUpdates') {}

type UpdateAction = 'check' | 'download'

interface UpdateState {
  readonly status: UpdateStatus
  readonly flights: ReadonlyMap<UpdateAction, Deferred.Deferred<UpdateStatus>>
}

const releaseInfoOf = (result: UpdateCheckResult): ReleaseInfo => ({
  releaseName: result.releaseName ?? null,
  releaseNotes: result.releaseNotes ?? null,
  releaseDate: result.releaseDate ?? null,
})

/**
 * The status after a completed check: a downloaded build survives a
 * check that finds nothing newer; only a newer release replaces it.
 */
function statusAfterCheck(current: UpdateStatus, result: UpdateCheckResult, checkedAt: string): UpdateStatus {
  if (current.phase === 'ready' && (!result.available || result.version === current.latestVersion)) {
    const offered = result.available ? releaseInfoOf(result) : NO_RELEASE_INFO
    return {
      ...current,
      checkedAt,
      releaseName: offered.releaseName ?? current.releaseName,
      releaseNotes: offered.releaseNotes ?? current.releaseNotes,
      releaseDate: offered.releaseDate ?? current.releaseDate,
    }
  }
  return {
    ...current,
    ...(result.available ? releaseInfoOf(result) : NO_RELEASE_INFO),
    latestVersion: result.version,
    updateAvailable: result.available,
    tag: result.available ? `v${result.version}` : null,
    phase: result.available ? 'available' : 'current',
    progress: null,
    message: null,
    checkedAt,
  }
}

const isoNow = Effect.map(Clock.currentTimeMillis, millis => new Date(millis).toISOString())

/**
 * Needs the automatic-check toggle (AutomaticUpdateChecks): a change restarts or stops the schedule.
 */
export function updatesLayer(
  options: UpdatesOptions,
): Layer.Layer<AppUpdates, never, FileSystem.FileSystem | AutomaticUpdateChecks> {
  return Layer.effect(
    AppUpdates,
    Effect.gen(function* () {
      const scope = yield* Effect.scope
      const automaticChecks = yield* AutomaticUpdateChecks
      const { driver, unavailableReason } = yield* options.source
      const state = yield* Ref.make<UpdateState>({
        status: {
          revision: 0,
          currentVersion: options.currentVersion,
          latestVersion: null,
          updateAvailable: false,
          tag: null,
          phase: driver ? 'idle' : 'unsupported',
          installSupported: driver !== null,
          progress: null,
          message: unavailableReason,
          releaseName: null,
          releaseNotes: null,
          releaseDate: null,
          checkedAt: null,
        },
        flights: new Map(),
      })
      const gate = yield* Semaphore.make(1)
      const status = Ref.get(state).pipe(Effect.map(state => state.status))

      const publish = Effect.fn('AppUpdates.publish')(function* (next: UpdateStatus) {
        const validated = yield* decodeUpdateStatus(next).pipe(Effect.orDie)
        const published = yield* Ref.modify(state, current => {
          const status = { ...validated, revision: current.status.revision + 1 }
          return [status, { ...current, status }]
        })
        yield* Effect.sync(() => options.onChange(published))
        return published
      })

      if (driver) {
        const progress = yield* Queue.sliding<number>(1)
        yield* Effect.acquireRelease(
          Effect.sync(() =>
            driver.subscribeProgress(percent => {
              Queue.offerUnsafe(progress, percent)
            }),
          ),
          unsubscribe => Effect.sync(unsubscribe),
        )
        yield* Effect.forkScoped(
          Effect.gen(function* () {
            while (true) {
              const percent = yield* Queue.take(progress)
              const current = yield* status
              if (current.phase === 'downloading' && Number.isFinite(percent)) {
                yield* publish({ ...current, progress: Math.min(100, Math.max(0, percent)) })
              }
            }
          }),
        )
      }

      const run = Effect.fn('AppUpdates.run')(function* (action: UpdateAction) {
        return yield* Effect.uninterruptibleMask(restore =>
          Effect.gen(function* () {
            if (!driver) return yield* status
            const deferred = yield* Deferred.make<UpdateStatus>()
            const flight = yield* Ref.modify(state, current => {
              const existing = current.flights.get(action)
              if (existing) return [existing, current]
              return [deferred, { ...current, flights: new Map(current.flights).set(action, deferred) }]
            })
            if (flight === deferred) {
              const work = Effect.gen(function* () {
                const before = yield* status
                if (
                  before.phase === 'installing' ||
                  (action === 'download' && (before.phase === 'ready' || !before.updateAvailable))
                ) {
                  return before
                }
                const quiet = action === 'check' && before.phase === 'ready'
                if (!quiet) {
                  yield* publish({
                    ...before,
                    phase: action === 'check' ? 'checking' : 'downloading',
                    progress: action === 'download' ? 0 : null,
                    message: null,
                  })
                }
                const perform = Effect.gen(function* () {
                  if (action === 'check') {
                    const result = yield* driver.check
                    const checkedAt = yield* isoNow
                    const current = yield* status
                    if (current.phase === 'installing') return current
                    return yield* publish(statusAfterCheck(current, result, checkedAt))
                  }
                  yield* driver.download
                  const current = yield* status
                  return yield* publish({ ...current, phase: 'ready', progress: 100 })
                })
                return yield* perform.pipe(
                  Effect.catch(error =>
                    Effect.gen(function* () {
                      yield* Effect.logWarning('update.failed').pipe(
                        Effect.annotateLogs({
                          event: 'update.failed',
                          context: 'main',
                          op: `updates:${action}`,
                          code: error.code,
                        }),
                      )
                      const current = yield* status
                      if (action === 'check') {
                        const checkedAt = yield* isoNow
                        // A failed check never clobbers the downloaded update.
                        if (quiet)
                          return current.phase === 'ready' ? yield* publish({ ...current, checkedAt }) : current
                        return yield* publish({
                          ...current,
                          ...NO_RELEASE_INFO,
                          phase: 'error',
                          progress: null,
                          message: 'Unable to check for updates. Try again or open the release page.',
                          updateAvailable: false,
                          latestVersion: null,
                          tag: null,
                          checkedAt,
                        })
                      }
                      return yield* publish({
                        ...current,
                        phase: 'error',
                        progress: null,
                        message: 'Download failed. Try again or open the release page.',
                      })
                    }),
                  ),
                  Effect.tapDefect(() => (quiet ? Effect.void : Effect.asVoid(publish(before)))),
                )
              })
              const finish = (exit: Exit.Exit<UpdateStatus>) =>
                Effect.gen(function* () {
                  yield* Ref.update(state, current => {
                    const flights = new Map(current.flights)
                    flights.delete(action)
                    return { ...current, flights }
                  })
                  if (Exit.isSuccess(exit)) yield* Deferred.succeed(deferred, exit.value)
                  else yield* Deferred.failCause(deferred, exit.cause)
                })
              yield* Effect.forkIn(Effect.interruptible(gate.withPermit(work).pipe(Effect.onExit(finish))), scope, {
                startImmediately: true,
              })
            }
            return yield* restore(Deferred.await(flight))
          }),
        )
      })

      const check = run('check')

      if (driver) {
        /** Checks quietly while a downloaded update waits for installation. */
        const automaticCheck = Effect.gen(function* () {
          const { phase } = yield* status
          if (phase === 'checking' || phase === 'downloading' || phase === 'installing') return
          yield* check
        }).pipe(
          Effect.catchDefect(() =>
            Effect.logWarning('update.automatic-check.defect').pipe(
              Effect.annotateLogs({
                event: 'update.automatic-check.defect',
                context: 'main',
                code: 'unexpected-check-failure',
              }),
            ),
          ),
        )
        const schedule = Effect.sleep(AUTOMATIC_CHECK_STARTUP_DELAY).pipe(
          Effect.andThen(Effect.repeat(automaticCheck, Schedule.spaced(AUTOMATIC_CHECK_INTERVAL))),
          Effect.asVoid,
        )
        const handle = yield* FiberHandle.make<unknown>()
        // Other settings changes must not restart the schedule.
        const enabled = automaticChecks.enabled.pipe(Stream.changes)
        yield* Effect.forkScoped(
          Stream.runForEach(enabled, on =>
            on ? Effect.asVoid(FiberHandle.run(handle, schedule)) : FiberHandle.clear(handle),
          ),
        )
      }

      const install = Effect.gen(function* () {
        const current = yield* status
        if (!driver || current.phase !== 'ready') return current
        const next = yield* publish({ ...current, phase: 'installing', message: null })
        yield* Effect.sync(() => options.requestInstall(driver.install))
        return next
      })
      return AppUpdates.of({ status, check, download: run('download'), install })
    }),
  )
}
