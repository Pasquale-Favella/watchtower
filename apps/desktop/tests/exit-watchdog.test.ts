import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  closeOperationalLog,
  initOperationalLog,
  logOperationalEventAfterClose,
  OPERATIONAL_LOG_FILE,
} from '@watchtower/infrastructure/logging/operational-log'
import { createQuitCoordinator } from '@watchtower/infrastructure/runtime/quit-coordinator'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Clock from 'effect/Clock'
import * as Deferred from 'effect/Deferred'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Fiber from 'effect/Fiber'
import * as TestClock from 'effect/testing/TestClock'

import {
  EXIT_STALL_MS,
  type ExitProbe,
  exitQuitRecord,
  exitStallRecord,
  type ExitState,
  ownedChildren,
  pageOf,
  trackLiveWorkers,
  unrefSleepClock,
  watchExit,
} from '../src/platform/electron/main/exit-watchdog.js'

const stalledState: ExitState = {
  stage: 'will-quit',
  windows: [
    { id: 1, page: 'file:index.html', destroyed: false, crashed: false, visible: true },
    { id: 2, page: 'file:orb.html', destroyed: true, crashed: false, visible: false },
  ],
  webContents: [{ id: 1, type: 'window', page: 'file:index.html', destroyed: false, crashed: true }],
  workers: [3],
  processes: ['GPU', 'Utility', 'Utility', 'Tab'],
  resources: ['PipeWrap', 'Timeout', 'PipeWrap', 'ProcessWrap'],
  children: [{ pid: 712, file: 'git.exe' }],
}

const recordingProbe = () => {
  const records: Array<{ readonly state: ExitState; readonly stalledMs: number }> = []
  const probe: ExitProbe = { read: () => stalledState }
  const record = (state: ExitState, stalledMs: number): void => {
    records.push({ state, stalledMs })
  }
  return { probe, record, records }
}

/** Timers that keep the event loop alive right now. */
const refTimers = (): number => process.getActiveResourcesInfo().filter(type => type === 'Timeout').length

describe('exit watchdog', () => {
  it.effect('records the stalled state once, after the stall delay', () =>
    Effect.gen(function* () {
      const { probe, record, records } = recordingProbe()
      const watchdog = yield* Effect.forkChild(watchExit(probe, record, Effect.never), { startImmediately: true })
      yield* TestClock.adjust(Duration.millis(EXIT_STALL_MS - 1))
      expect(records).toEqual([])
      yield* TestClock.adjust(Duration.millis(1))
      yield* Fiber.join(watchdog)
      yield* TestClock.adjust(Duration.minutes(1))
      expect(records).toEqual([{ state: stalledState, stalledMs: EXIT_STALL_MS }])
    }),
  )

  it.effect('records nothing when the process exits first', () =>
    Effect.gen(function* () {
      const { probe, record, records } = recordingProbe()
      const exited = yield* Deferred.make<undefined>()
      const watchdog = yield* Effect.forkChild(watchExit(probe, record, Deferred.await(exited)), {
        startImmediately: true,
      })
      yield* TestClock.adjust(Duration.seconds(1))
      yield* Deferred.succeed(exited, undefined)
      yield* Fiber.join(watchdog)
      yield* TestClock.adjust(Duration.minutes(1))
      expect(records).toEqual([])
    }),
  )

  it.live('never keeps the event loop alive while it waits', () =>
    Clock.clockWith(clock =>
      Effect.gen(function* () {
        const { probe, record } = recordingProbe()
        const before = refTimers()
        // The live clock's sleep holds a ref'd timer: the measurement can see one.
        const refSleep = yield* Effect.forkChild(Effect.sleep(Duration.minutes(1)), { startImmediately: true })
        expect(refTimers()).toBe(before + 1)
        yield* Fiber.interrupt(refSleep)
        expect(refTimers()).toBe(before)
        const watchdog = yield* Effect.forkChild(
          watchExit(probe, record, Effect.never).pipe(Effect.provideService(Clock.Clock, unrefSleepClock(clock))),
          { startImmediately: true },
        )
        expect(refTimers()).toBe(before)
        yield* Fiber.interrupt(watchdog)
      }),
    ),
  )

  it('summarizes windows, web contents, handles, workers and processes in allowlisted fields', () => {
    expect(exitStallRecord(stalledState, EXIT_STALL_MS)).toEqual({
      level: 'warn',
      event: 'app.exit.stalled',
      fields: {
        op: 'exit-watchdog',
        code: 'will-quit',
        durationMs: EXIT_STALL_MS,
        count: 4,
        label:
          'windows=2[1:file:index.html:visible 2:file:orb.html:destroyed] webContents=1[1:window:file:index.html:crashed]',
        kind: 'resources=PipeWrap:2,Timeout:1,ProcessWrap:1',
        location: 'workers=1[3] children=1[712:git.exe] processes=GPU:1,Utility:2,Tab:1',
      },
    })
  })

  it('names the workers and child processes still alive when Electron reaches quit', () => {
    expect(exitQuitRecord({ ...stalledState, stage: 'quit' }, 24)).toEqual({
      level: 'debug',
      event: 'app.exit.quit',
      fields: {
        op: 'exit-watchdog',
        code: 'quit',
        durationMs: 24,
        count: 2,
        kind: 'resources=PipeWrap:2,Timeout:1,ProcessWrap:1',
        location: 'workers=1[3] children=1[712:git.exe] processes=GPU:1,Utility:2,Tab:1',
      },
    })
  })

  it('names a page by host or bundled file, never by its full URL', () => {
    expect(pageOf('http://localhost:5173/settings?token=secret')).toBe('localhost:5173')
    expect(pageOf('file:///C:/Program%20Files/Watchtower/resources/out/renderer/index.html')).toBe('file:index.html')
    expect(pageOf('about:blank')).toBe('about')
    expect(pageOf('')).toBe('none')
  })

  it('tracks worker threads until they exit', () => {
    const source = new EventEmitter()
    const workers = trackLiveWorkers(source as never)
    const first = Object.assign(new EventEmitter(), { threadId: 1 })
    const second = Object.assign(new EventEmitter(), { threadId: 2 })
    source.emit('worker', first)
    source.emit('worker', second)
    first.emit('exit')
    expect(workers.threadIds()).toEqual([2])
  })

  it('reads owned child processes from the active handles, executable names only', () => {
    const handles = [
      { pid: 712, spawnfile: 'C:\\Program Files\\Git\\cmd\\git.exe' },
      { pid: 713, spawnfile: '/usr/bin/git' },
      { fd: 3 },
      null,
    ]
    expect(ownedChildren(() => handles)).toEqual([
      { pid: 712, file: 'git.exe' },
      { pid: 713, file: 'git' },
    ])
    expect(
      ownedChildren(() => {
        throw new Error('unavailable')
      }),
    ).toEqual([])
  })

  it('writes a record after the operational log was closed, without keeping it open', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'watchtower-exit-'))
    try {
      const logDir = join(dir, 'logs')
      await initOperationalLog({ logDir, isPackaged: true })
      closeOperationalLog()
      logOperationalEventAfterClose('warn', 'app.exit.stalled', { op: 'exit-watchdog', code: 'released' })
      const lines = readFileSync(join(logDir, OPERATIONAL_LOG_FILE), 'utf8').trim().split('\n')
      expect(lines.map(line => JSON.parse(line) as Record<string, unknown>)).toMatchObject([
        { level: 'warn', event: 'app.exit.stalled', op: 'exit-watchdog', code: 'released' },
      ])
    } finally {
      closeOperationalLog()
      // Fails on Windows while a descriptor is still open.
      rmSync(dir, { recursive: true })
    }
  })

  it.effect('arms once the cleanup settled, before the quit is handed back', () =>
    Effect.gen(function* () {
      const order: string[] = []
      let finishCleanup!: () => void
      const cleaned = new Promise<void>(resolve => {
        finishCleanup = resolve
      })
      let handedBack!: () => void
      const quitting = new Promise<void>(resolve => {
        handedBack = resolve
      })
      const coordinator = createQuitCoordinator({
        markQuitting: () => order.push('mark'),
        cleanup: () => cleaned,
        quit: () => {
          order.push('quit')
          handedBack()
        },
        installFailed: () => order.push('install-failed'),
        released: () => order.push('released'),
      })
      coordinator.beforeQuit({ preventDefault: () => order.push('prevented') })
      expect(order).toEqual(['prevented', 'mark'])
      finishCleanup()
      yield* Effect.promise(() => quitting)
      expect(order).toEqual(['prevented', 'mark', 'released', 'quit'])
      coordinator.beforeQuit({ preventDefault: () => order.push('prevented') })
      expect(order).toEqual(['prevented', 'mark', 'released', 'quit'])
    }),
  )
})
