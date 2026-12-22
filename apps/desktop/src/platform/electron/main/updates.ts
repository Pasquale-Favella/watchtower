import { HarnessSettingsStore } from '@watchtower/core/ports/harness-settings'
import type { UpdateStatus } from '@watchtower/shared/schemas/updates'
import * as Clock from 'effect/Clock'
import * as Context from 'effect/Context'
import * as Data from 'effect/Data'
import * as Deferred from 'effect/Deferred'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as FileSystem from 'effect/FileSystem'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as Queue from 'effect/Queue'
import * as Ref from 'effect/Ref'
import * as Schedule from 'effect/Schedule'
import * as Schema from 'effect/Schema'
import * as Semaphore from 'effect/Semaphore'
import * as Stream from 'effect/Stream'
import * as SubscriptionRef from 'effect/SubscriptionRef'

import { NetworkCost } from '@/platform/electron/main/network-cost.js'
import { NO_RELEASE_INFO, type ReleaseInfo } from '@/platform/electron/main/release-notes.js'
import {
  installNotApplied,
  readInstallRecord,
  writeInstallRecord,
} from '@/platform/electron/main/update-install-record.js'

/** Automatic checks run this long after the service starts or the machine resumes, then every interval (ADR 0061). */
export const AUTOMATIC_CHECK_STARTUP_DELAY = Duration.seconds(15)
export const AUTOMATIC_CHECK_INTERVAL = Duration.hours(1)
/** A failed automatic check is tried once more after this long. */
export const AUTOMATIC_CHECK_RETRY_DELAY = Duration.minutes(2)

const updateErrorMessages = {
  'check-failed': 'The update check failed.',
  'download-failed': 'The update download failed.',
  'invalid-update': 'The published update has an unsupported version.',
} as const

export class UpdateError extends Schema.TaggedError<UpdateError>()('UpdateError', {
  code: Schema.Literals(['check-failed', 'download-failed', 'invalid-update']),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return updateErrorMessages[this.code]
  }
}

/** A completed check. The release fields are already sanitized by the adapter (see release-notes.ts). */
export interface UpdateCheckResult extends Partial<ReleaseInfo> {
  readonly version: string
  readonly available: boolean
}

/** The library adapter owns transport, checksums, signatures and cancellation. */
export interface UpdateDriver {
  readonly check: Effect.Effect<UpdateCheckResult, UpdateError>
  /** Downloads the release the last check found; succeeds with the path of the verified file. */
  readonly download: Effect.Effect<string, UpdateError>
  readonly subscribeProgress: (notify: (percent: number) => void) => () => void
  readonly install: () => void
}

export interface UpdateSource {
  /** Null when this installation cannot even check. */
  readonly driver: UpdateDriver | null
  /** Why updates cannot be installed in the app. With a driver, the app still checks and points to the release page. */
  readonly unavailableReason: string | null
}

export interface UpdatesOptions {
  readonly currentVersion: string
  readonly source: Effect.Effect<UpdateSource, never, FileSystem.FileSystem>
  /** Where the record of a started install is kept. */
  readonly installRecordPath: string
  /** Emits each time the machine resumes from sleep. */
  readonly resumed: Stream.Stream<unknown>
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
    /** The current status, then every change. */
    readonly changes: Stream.Stream<UpdateStatus>
    readonly check: Effect.Effect<UpdateStatus>
    readonly download: Effect.Effect<UpdateStatus>
    readonly install: Effect.Effect<UpdateStatus>
  }
>()('watchtower/main/AppUpdates') {}

interface Release extends ReleaseInfo {
  readonly version: string
  /** An earlier install of this version ended without changing the running version. */
  readonly notApplied: boolean
}

type UpdatePhase = Data.TaggedEnum<{
  Unsupported: Record<never, never>
  Idle: Record<never, never>
  Checking: Record<never, never>
  Current: Record<never, never>
  CheckFailed: Record<never, never>
  Available: { readonly release: Release; readonly downloadFailed: boolean }
  Downloading: { readonly release: Release; readonly percent: number }
  Ready: { readonly release: Release; readonly file: string }
  Installing: { readonly release: Release }
}>
const UpdatePhase = Data.taggedEnum<UpdatePhase>()

interface UpdateState {
  readonly revision: number
  readonly phase: UpdatePhase
  readonly checkedAt: string | null
}

const wirePhases = {
  Unsupported: 'unsupported',
  Idle: 'idle',
  Checking: 'checking',
  Current: 'current',
  CheckFailed: 'error',
  Available: 'available',
  Downloading: 'downloading',
  Ready: 'ready',
  Installing: 'installing',
} as const satisfies Record<UpdatePhase['_tag'], UpdateStatus['phase']>

function messageOf(phase: UpdatePhase, unavailableReason: string | null): string | null {
  switch (phase._tag) {
    case 'Unsupported':
      return unavailableReason
    case 'CheckFailed':
      return 'Unable to check for updates. Try again or open the release page.'
    case 'Available':
      if (phase.downloadFailed) return 'The download failed. Try again or open the release page.'
      if (phase.release.notApplied)
        return `The update to ${phase.release.version} was not applied. Download it again or install it from the release page.`
      return unavailableReason
    default:
      return null
  }
}

/** What the windows see of the updater's state. */
function statusOf(
  { revision, phase, checkedAt }: UpdateState,
  currentVersion: string,
  { driver, unavailableReason }: UpdateSource,
): UpdateStatus {
  const release = 'release' in phase ? phase.release : null
  const { releaseName, releaseNotes, releaseDate } = release ?? NO_RELEASE_INFO
  const downloaded = phase._tag === 'Ready' || phase._tag === 'Installing'
  return {
    revision,
    currentVersion,
    latestVersion: release?.version ?? (phase._tag === 'Current' ? currentVersion : null),
    updateAvailable: release !== null,
    tag: release && `v${release.version}`,
    phase: wirePhases[phase._tag],
    installSupported: driver !== null && unavailableReason === null,
    progress: phase._tag === 'Downloading' ? phase.percent : downloaded ? 100 : null,
    message: messageOf(phase, unavailableReason),
    releaseName,
    releaseNotes,
    releaseDate,
    checkedAt,
  }
}

/** A completed check never replaces an install, nor a downloaded build unless a newer release is out. */
function phaseAfterCheck(phase: UpdatePhase, offer: Release | null): UpdatePhase {
  if (phase._tag === 'Installing') return phase
  if (phase._tag === 'Ready' && (offer === null || offer.version === phase.release.version)) return phase
  if (offer === null) return UpdatePhase.Current()
  const downloadFailed = phase._tag === 'Available' && phase.downloadFailed && phase.release.version === offer.version
  return UpdatePhase.Available({ release: offer, downloadFailed })
}

/**
 * Needs the automatic-check toggle (AutomaticUpdateChecks): a change restarts or stops the schedule.
 */
export function updatesLayer(
  options: UpdatesOptions,
): Layer.Layer<AppUpdates, never, FileSystem.FileSystem | AutomaticUpdateChecks | NetworkCost> {
  return Layer.effect(
    AppUpdates,
    Effect.gen(function* () {
      const scope = yield* Effect.scope
      const fs = yield* FileSystem.FileSystem
      const automaticChecks = yield* AutomaticUpdateChecks
      const networkCost = yield* NetworkCost
      const source = yield* options.source
      const { driver } = source
      const state = yield* SubscriptionRef.make<UpdateState>({
        revision: 0,
        phase: driver ? UpdatePhase.Idle() : UpdatePhase.Unsupported(),
        checkedAt: null,
      })
      const project = (current: UpdateState) => statusOf(current, options.currentVersion, source)
      const status = Effect.map(SubscriptionRef.get(state), project)
      const changes = Stream.map(SubscriptionRef.changes(state), project)
      if (!driver) return AppUpdates.of({ status, changes, check: status, download: status, install: status })

      const phase = Effect.map(SubscriptionRef.get(state), current => current.phase)
      const transition = (change: (phase: UpdatePhase) => UpdatePhase, checkedAt?: number) =>
        Effect.map(
          SubscriptionRef.updateAndGet(state, current => ({
            revision: current.revision + 1,
            phase: change(current.phase),
            checkedAt: checkedAt === undefined ? current.checkedAt : new Date(checkedAt).toISOString(),
          })),
          project,
        )

      const installRecord = yield* readInstallRecord(options.installRecordPath, options.currentVersion)
      const offerOf = (result: UpdateCheckResult, now: number): Release | null =>
        result.available
          ? {
              version: result.version,
              releaseName: result.releaseName ?? null,
              releaseNotes: result.releaseNotes ?? null,
              releaseDate: result.releaseDate ?? null,
              notApplied: installNotApplied(installRecord, result.version, now),
            }
          : null

      const progress = yield* Queue.sliding<number>(1)
      yield* Effect.acquireRelease(
        Effect.sync(() => driver.subscribeProgress(percent => void Queue.offerUnsafe(progress, percent))),
        unsubscribe => Effect.sync(unsubscribe),
      )
      yield* Stream.fromQueue(progress).pipe(
        Stream.filter(Number.isFinite),
        Stream.runForEach(value =>
          SubscriptionRef.updateSome(state, current => {
            if (current.phase._tag !== 'Downloading') return Option.none()
            const percent = Math.min(100, Math.max(0, value))
            const phase = UpdatePhase.Downloading({ release: current.phase.release, percent })
            return Option.some({ ...current, revision: current.revision + 1, phase })
          }),
        ),
        Effect.forkScoped,
      )

      const gate = yield* Semaphore.make(1)
      const flights = yield* Ref.make<ReadonlyMap<string, Deferred.Deferred<UpdateStatus, UpdateError>>>(new Map())
      /** Runs one action at a time, in the layer's scope; callers of an action already asked for share its result. */
      const shared = (op: 'check' | 'download', work: Effect.Effect<UpdateStatus, UpdateError>) =>
        Effect.uninterruptibleMask(restore =>
          Effect.gen(function* () {
            const started = yield* Deferred.make<UpdateStatus, UpdateError>()
            const flight = yield* Ref.modify(flights, current => {
              const existing = current.get(op)
              return existing ? [existing, current] : [started, new Map(current).set(op, started)]
            })
            if (flight === started) {
              const landed = Ref.update(flights, current => new Map([...current].filter(([key]) => key !== op)))
              yield* gate.withPermit(work).pipe(
                Effect.tapError(error =>
                  Effect.logWarning('update.failed').pipe(
                    Effect.annotateLogs({
                      event: 'update.failed',
                      context: 'main',
                      op: `updates:${op}`,
                      code: error.code,
                    }),
                  ),
                ),
                Effect.onExit(exit => Effect.andThen(landed, Deferred.done(started, exit))),
                Effect.interruptible,
                Effect.forkIn(scope, { startImmediately: true }),
              )
            }
            return yield* restore(Deferred.await(flight))
          }),
        ).pipe(Effect.withSpan(`AppUpdates.${op}`))

      const check = shared(
        'check',
        Effect.gen(function* () {
          // An offer stays on screen while it is checked again.
          yield* transition(current => ('release' in current ? current : UpdatePhase.Checking()))
          const result = yield* driver.check
          const now = yield* Clock.currentTimeMillis
          return yield* transition(current => phaseAfterCheck(current, offerOf(result, now)), now)
        }).pipe(
          Effect.onError(() =>
            Effect.flatMap(Clock.currentTimeMillis, now =>
              transition(current => (current._tag === 'Checking' ? UpdatePhase.CheckFailed() : current), now),
            ),
          ),
        ),
      )

      const downloadOffer = (recheck: boolean) =>
        shared(
          'download',
          Effect.gen(function* () {
            const offered = yield* phase
            if (offered._tag !== 'Available') return yield* status
            let release = offered.release
            return yield* Effect.gen(function* () {
              yield* transition(() => UpdatePhase.Downloading({ release, percent: 0 }))
              if (recheck) {
                // The offer may be hours old. Without an answer, the known one is still worth downloading.
                const result = yield* driver.check.pipe(
                  Effect.asSome,
                  Effect.catchIf(
                    error => error.code === 'check-failed',
                    () => Effect.succeedNone,
                  ),
                )
                if (Option.isSome(result)) {
                  const now = yield* Clock.currentTimeMillis
                  const latest = offerOf(result.value, now)
                  if (latest === null) return yield* transition(() => UpdatePhase.Current(), now)
                  release = latest
                  yield* transition(() => UpdatePhase.Downloading({ release, percent: 0 }), now)
                }
              }
              const file = yield* driver.download
              return yield* transition(() => UpdatePhase.Ready({ release, file }))
            }).pipe(Effect.onError(() => transition(() => UpdatePhase.Available({ release, downloadFailed: true }))))
          }),
        )
      const download = downloadOffer(true)

      /** The last version a background download was tried for: one attempt per version and run. */
      const attempted = yield* Ref.make<string | null>(null)
      const downloadInBackground = Effect.gen(function* () {
        const offered = yield* phase
        if (offered._tag !== 'Available' || offered.release.notApplied) return
        const { version } = offered.release
        if ((yield* Ref.get(attempted)) === version || (yield* networkCost.metered)) return
        yield* Ref.set(attempted, version)
        yield* downloadOffer(false)
      })

      const canInstall = source.unavailableReason === null
      const automaticUpdate = check.pipe(
        Effect.retry({ schedule: Schedule.spaced(AUTOMATIC_CHECK_RETRY_DELAY), times: 1 }),
        Effect.andThen(canInstall ? downloadInBackground : Effect.void),
        // The failure is logged and in the status already; the next tick tries again.
        Effect.catchTag('UpdateError', () => Effect.void),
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
        Effect.andThen(Effect.repeat(automaticUpdate, Schedule.spaced(AUTOMATIC_CHECK_INTERVAL))),
      )
      // Switching on and each resume start the schedule afresh; switching off stops it.
      yield* automaticChecks.enabled.pipe(
        // Other settings changes must not restart the schedule.
        Stream.changes,
        Stream.switchMap(enabled =>
          enabled
            ? Stream.succeed(undefined).pipe(
                Stream.concat(options.resumed),
                Stream.switchMap(() => Stream.fromEffectDrain(schedule)),
              )
            : Stream.empty,
        ),
        Stream.runDrain,
        Effect.forkScoped,
      )

      const install = Effect.gen(function* () {
        const ready = yield* phase
        if (ready._tag !== 'Ready') return yield* status
        const { release, file } = ready
        const downloaded = yield* fs.exists(file).pipe(Effect.orElseSucceed(() => false))
        const next = downloaded
          ? UpdatePhase.Installing({ release })
          : UpdatePhase.Available({ release, downloadFailed: false })
        // A second click, or a check that found a newer release, may have moved on meanwhile.
        yield* transition(current => (current === ready ? next : current))
        if ((yield* phase) !== next) return yield* status
        if (!downloaded) {
          yield* Effect.forkIn(download, scope, { startImmediately: true })
          return yield* status
        }
        const startedAt = yield* Clock.currentTimeMillis
        yield* writeInstallRecord(options.installRecordPath, {
          fromVersion: options.currentVersion,
          targetVersion: release.version,
          startedAt,
        }).pipe(
          Effect.provideService(FileSystem.FileSystem, fs),
          // The record only explains a failed install later; it never holds one back.
          Effect.catch(() =>
            Effect.logWarning('update.install-record').pipe(
              Effect.annotateLogs({ event: 'update.install-record', context: 'main', code: 'write-failed' }),
            ),
          ),
        )
        yield* Effect.sync(() => options.requestInstall(driver.install))
        return yield* status
      }).pipe(Effect.uninterruptible, Effect.withSpan('AppUpdates.install'))

      /** A failure is in the status already. */
      const settled = (action: Effect.Effect<UpdateStatus, UpdateError>) =>
        Effect.catchTag(action, 'UpdateError', () => status)
      return AppUpdates.of({
        status,
        changes,
        check: settled(check),
        download: canInstall ? settled(download) : status,
        install: canInstall ? install : status,
      })
    }),
  )
}
