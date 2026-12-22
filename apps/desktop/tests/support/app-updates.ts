import { join } from 'node:path'

import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem'
import { HarnessSettingsStore } from '@watchtower/core/ports/harness-settings'
import type { UpdateStatus } from '@watchtower/shared/schemas/updates'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as FileSystem from 'effect/FileSystem'
import * as Layer from 'effect/Layer'
import * as Queue from 'effect/Queue'
import * as Stream from 'effect/Stream'
import * as TestClock from 'effect/testing/TestClock'
import { vi } from 'vitest'
import { harnessSettingsMemoryLayer } from 'watchtower-server/harness-settings-store'

import { NetworkCost } from '../../src/platform/electron/main/network-cost.js'
import {
  AppUpdates,
  AutomaticUpdateChecks,
  type UpdateCheckResult,
  type UpdateDriver,
  UpdateError,
  updatesLayer,
} from '../../src/platform/electron/main/updates.js'

export const CURRENT_VERSION = '0.2.6'
export const NOTHING_NEW: UpdateCheckResult = { version: CURRENT_VERSION, available: false }
export const NEW_RELEASE: UpdateCheckResult = {
  version: '0.3.0',
  available: true,
  releaseName: 'Watchtower 0.3.0',
  releaseNotes: '- Faster scans',
  releaseDate: '2026-11-20T10:00:00.000Z',
}
/** What a defect carries that must never reach a log. */
export const PRIVATE_DEFECT = 'C:\\private\\update-cache'
export const AUTOMATIC_OFF = JSON.stringify({ version: 1, automaticUpdateChecks: false, harnesses: {} })

export type CheckOutcome = UpdateCheckResult | 'fail' | 'defect'

export interface UpdatesFixtureOptions {
  /** One outcome per check; the last one repeats. */
  readonly checks?: readonly CheckOutcome[]
  /** One outcome per download; the last one repeats. */
  readonly downloads?: readonly ('ok' | 'fail')[]
  readonly driver?: Partial<UpdateDriver> | null
  readonly unavailableReason?: string
  /** The stored Harness Settings document. */
  readonly settings?: string
  /** The install record an earlier run left behind. */
  readonly installRecord?: string
}

const outcomeAt = <A>(outcomes: readonly A[], call: number): A | undefined =>
  outcomes[Math.min(call, outcomes.length - 1)]

const buildUpdates = Effect.fn('buildUpdates')(function* (options: UpdatesFixtureOptions) {
  const fs = yield* FileSystem.FileSystem
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'watchtower-updates-' })
  const updateFile = join(directory, 'update.exe')
  const recordFile = join(directory, 'update-install.json')
  yield* fs.writeFileString(updateFile, '')
  if (options.installRecord !== undefined) yield* fs.writeFileString(recordFile, options.installRecord)

  const check = vi.fn()
  const download = vi.fn()
  const install = vi.fn()
  const unsubscribe = vi.fn()
  const requestInstall = vi.fn()
  const metered = vi.fn(() => false)
  const resumed = yield* Queue.unbounded<undefined>()
  let notify: (percent: number) => void = () => undefined
  const driver: UpdateDriver = {
    check: Effect.suspend(() => {
      const outcome = outcomeAt(options.checks ?? [NEW_RELEASE], check.mock.calls.length) ?? 'fail'
      check()
      if (outcome === 'defect') return Effect.die(new Error(PRIVATE_DEFECT))
      return outcome === 'fail' ? Effect.fail(new UpdateError({ code: 'check-failed' })) : Effect.succeed(outcome)
    }),
    download: Effect.suspend(() => {
      const outcome = outcomeAt(options.downloads ?? ['ok'], download.mock.calls.length)
      download()
      return outcome === 'fail' ? Effect.fail(new UpdateError({ code: 'download-failed' })) : Effect.succeed(updateFile)
    }),
    install,
    subscribeProgress: listener => {
      notify = listener
      return unsubscribe
    },
    ...options.driver,
  }
  const services = yield* Layer.build(
    updatesLayer({
      currentVersion: CURRENT_VERSION,
      source: Effect.succeed({
        driver: options.driver === null ? null : driver,
        unavailableReason: options.unavailableReason ?? null,
      }),
      installRecordPath: recordFile,
      resumed: Stream.fromQueue(resumed),
      requestInstall,
    }).pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          Layer.succeed(NetworkCost, NetworkCost.of({ metered: Effect.sync(metered) })),
          AutomaticUpdateChecks.fromHarnessSettings.pipe(
            Layer.provideMerge(harnessSettingsMemoryLayer(options.settings)),
          ),
        ),
      ),
    ),
  )
  const updates = Context.get(services, AppUpdates)
  const settings = Context.get(services, HarnessSettingsStore)
  const changed: UpdateStatus[] = []
  yield* Effect.forkScoped(Stream.runForEach(updates.changes, status => Effect.sync(() => changed.push(status))))
  yield* settle
  return {
    updates,
    check,
    download,
    install,
    unsubscribe,
    requestInstall,
    metered,
    changed,
    phases: () => changed.map(status => status.phase),
    progress: (percent: number) => notify(percent),
    updateFile,
    recordFile,
    resume: Effect.andThen(Queue.offer(resumed, undefined), settle),
    setAutomatic: (enabled: boolean) =>
      settings.apply({ _tag: 'set-automatic-update-checks', enabled }).pipe(Effect.orDie, Effect.andThen(settle)),
  }
}, Effect.provide(NodeFileSystem.layer))

/** The updater built in the test's scope: a scripted driver, in-memory settings and a temporary folder. */
export const makeUpdates = (options: UpdatesFixtureOptions = {}) => buildUpdates(options)

/** Lets forked fibers (the settings stream, the schedule) reach their next suspension. */
export const settle = Effect.repeat(Effect.yieldNow, { times: 50 })
export const advance = (...duration: Parameters<typeof TestClock.adjust>) =>
  TestClock.adjust(...duration).pipe(Effect.andThen(settle))
