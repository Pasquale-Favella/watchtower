import { basename, win32 } from 'node:path'

import * as Clock from 'effect/Clock'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'

/**
 * The exit watchdog: a diagnostic for a process that stays alive after the quit released it.
 *
 * Once the quit coordinator has closed every owned resource and handed the quit back to Electron, the process should be
 * gone well inside a second. If it is still alive {@link EXIT_STALL_MS} later, one `app.exit.stalled` record lists what
 * could hold it: windows and web contents, worker threads, Chromium child processes, the active Node handles by type
 * and the child processes Node still owns. It never forces the exit (that would skip Chromium's flush of saved data),
 * and its timer is unref'd, so the watchdog itself never keeps the process alive.
 *
 * Its timer only fires while the main event loop still runs. After Electron's `quit` event the loop stops and the
 * process tears down native state (worker threads are joined there), so a stall in that teardown leaves no stall
 * record: the `app.exit.quit` record written at `quit` is what marks it.
 */

/** Below the 15-second close limit of the e2e harness, so a stalled launch is recorded before it is killed. */
export const EXIT_STALL_MS = 5_000

/** How far Electron's own quit got after the coordinator released it. */
export type QuitStage = 'released' | 'will-quit' | 'quit'

export interface ExitWindow {
  readonly id: number
  /** The page's host, or `file:<name>` for a bundled page: never a full URL. */
  readonly page: string
  readonly destroyed: boolean
  readonly crashed: boolean
  readonly visible: boolean
}

export interface ExitWebContents {
  readonly id: number
  readonly type: string
  readonly page: string
  readonly destroyed: boolean
  readonly crashed: boolean
}

export interface ExitChild {
  readonly pid: number
  /** The executable's name, without its directory. */
  readonly file: string
}

/** What could still hold the process, read when the watchdog fires. */
export interface ExitState {
  readonly stage: QuitStage
  readonly windows: ReadonlyArray<ExitWindow>
  readonly webContents: ReadonlyArray<ExitWebContents>
  /** Thread ids of the worker threads that have not exited. */
  readonly workers: ReadonlyArray<number>
  /** Chromium's own child processes by type (`GPU`, `Utility`, `Tab`, ...), the browser process excluded. */
  readonly processes: ReadonlyArray<string>
  /** `process.getActiveResourcesInfo()`: the handles and requests that keep the event loop alive. */
  readonly resources: ReadonlyArray<string>
  readonly children: ReadonlyArray<ExitChild>
}

/** Reads the live state when the watchdog fires; a seam so tests read fakes. */
export interface ExitProbe {
  readonly read: () => ExitState
}

/** The executable's file name: `win32.basename` splits on both separators, so a Windows path reads the same on every OS. */
const executableName = (path: string): string => win32.basename(path)

/** The page a URL shows, without its path or query: a host, `file:<name>` for a bundled page, else the scheme. */
export function pageOf(url: string): string {
  try {
    const parsed = new URL(url)
    if (parsed.protocol === 'file:') return `file:${basename(parsed.pathname)}`
    return parsed.host || parsed.protocol.replace(/:$/, '')
  } catch {
    return url ? 'invalid' : 'none'
  }
}

/** `A:2,B:1` in first-seen order. */
function tally(values: ReadonlyArray<string>): string {
  const counts = new Map<string, number>()
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1)
  return [...counts].map(([value, count]) => `${value}:${count}`).join(',')
}

function flags(item: { readonly destroyed: boolean; readonly crashed: boolean; readonly visible?: boolean }): string {
  return `${item.destroyed ? ':destroyed' : ''}${item.crashed ? ':crashed' : ''}${item.visible ? ':visible' : ''}`
}

function processSummary(state: ExitState): string {
  const children = state.children.map(child => `${child.pid}:${child.file}`)
  return (
    `workers=${state.workers.length}[${state.workers.join(',')}] children=${children.length}[${children.join(' ')}] ` +
    `processes=${tally(state.processes)}`
  )
}

/**
 * The `app.exit.quit` record, written when Electron emits `quit`: the last moment JavaScript runs. Its `location`
 * names the worker threads and child processes still alive then. A child that outlives Electron keeps the handles it
 * inherited (stdio pipes, sockets) open, so a parent waiting for them (the e2e harness) can wait well past the exit.
 */
export function exitQuitRecord(
  state: ExitState,
  sinceReleaseMs: number,
): { readonly level: 'debug'; readonly event: 'app.exit.quit'; readonly fields: Record<string, unknown> } {
  return {
    level: 'debug',
    event: 'app.exit.quit',
    fields: {
      op: 'exit-watchdog',
      code: state.stage,
      durationMs: sinceReleaseMs,
      count: state.workers.length + state.children.length,
      kind: `resources=${tally(state.resources)}`,
      location: processSummary(state),
    },
  }
}

/**
 * The one `app.exit.stalled` record. The operational log keeps allowlisted fields only (ADR 0012), so the summary
 * rides three of them, each capped at 200 characters: `label` holds the windows and web contents, `kind` the Node
 * handles by type, `location` the workers and processes. `count` is how many of those are still alive.
 */
export function exitStallRecord(
  state: ExitState,
  stalledMs: number,
): { readonly level: 'warn'; readonly event: 'app.exit.stalled'; readonly fields: Record<string, unknown> } {
  const windows = state.windows.map(window => `${window.id}:${window.page}${flags(window)}`)
  const contents = state.webContents.map(
    contents => `${contents.id}:${contents.type}:${contents.page}${flags(contents)}`,
  )
  const live =
    state.windows.filter(window => !window.destroyed).length +
    state.webContents.filter(contents => !contents.destroyed).length +
    state.workers.length +
    state.children.length
  return {
    level: 'warn',
    event: 'app.exit.stalled',
    fields: {
      op: 'exit-watchdog',
      code: state.stage,
      durationMs: stalledMs,
      count: live,
      label: `windows=${windows.length}[${windows.join(' ')}] webContents=${contents.length}[${contents.join(' ')}]`,
      kind: `resources=${tally(state.resources)}`,
      location: processSummary(state),
    },
  }
}

/**
 * Waits {@link EXIT_STALL_MS} on the Effect Clock and, unless `exited` completes first, records the probe's state once.
 */
export const watchExit = Effect.fnUntraced(function* (
  probe: ExitProbe,
  record: (state: ExitState, stalledMs: number) => void,
  exited: Effect.Effect<void>,
  stallMs: number = EXIT_STALL_MS,
) {
  const stalled = yield* Effect.raceFirst(
    Effect.as(Effect.sleep(Duration.millis(stallMs)), true),
    Effect.as(exited, false),
  )
  if (stalled) yield* Effect.sync(() => record(probe.read(), stallMs))
})

/**
 * The live clock with an unref'd sleep: a pending sleep never keeps the event loop alive, so the watchdog cannot be
 * the reason the process stays up.
 */
export const unrefSleepClock = (clock: Clock.Clock): Clock.Clock => ({
  ...clock,
  sleep: duration =>
    Effect.callback<undefined>(resume => {
      const timer = setTimeout(() => resume(Effect.succeed(undefined)), Duration.toMillis(duration))
      timer.unref()
      return Effect.sync(() => clearTimeout(timer))
    }),
})

/** Completes when Node emits `exit`: the process is going away, so there is nothing left to watch. */
const processExit = Effect.callback<undefined>(resume => {
  const onExit = (): void => resume(Effect.succeed(undefined))
  process.once('exit', onExit)
  return Effect.sync(() => {
    process.removeListener('exit', onExit)
  })
})

/**
 * Starts the watchdog outside any runtime (the main runtime is already disposed when the quit releases), on the live
 * clock with an unref'd sleep. Never throws.
 */
export function startExitWatchdog(probe: ExitProbe, record: (state: ExitState, stalledMs: number) => void): void {
  try {
    Effect.runFork(
      Clock.clockWith(clock =>
        watchExit(probe, record, processExit).pipe(Effect.provideService(Clock.Clock, unrefSleepClock(clock))),
      ).pipe(Effect.catchCause(() => Effect.void)),
    )
  } catch {
    /* diagnostics must never break the quit */
  }
}

/** Live worker threads, tracked from Node's `worker` event: neither Node nor Electron can list them. */
export interface LiveWorkers {
  readonly threadIds: () => ReadonlyArray<number>
}

interface WorkerLike {
  readonly threadId: number
  once(event: 'exit', listener: () => void): unknown
}

interface WorkerSource {
  on(event: 'worker', listener: (worker: WorkerLike) => void): unknown
}

/** Tracks every worker thread created after this call until it exits. Call it before the first worker starts. */
export function trackLiveWorkers(source: WorkerSource = process): LiveWorkers {
  const live = new Set<WorkerLike>()
  source.on('worker', worker => {
    live.add(worker)
    worker.once('exit', () => {
      live.delete(worker)
    })
  })
  return { threadIds: () => [...live].map(worker => worker.threadId) }
}

/**
 * The child processes Node still owns: the ChildProcess objects among the active handles. `_getActiveHandles` is
 * undocumented, so anything unexpected reads as no children rather than failing the record.
 */
export function ownedChildren(handles: () => ReadonlyArray<unknown>): ReadonlyArray<ExitChild> {
  try {
    const children: ExitChild[] = []
    for (const handle of handles()) {
      if (!handle || typeof handle !== 'object') continue
      const { pid, spawnfile } = handle as { pid?: unknown; spawnfile?: unknown }
      if (typeof pid === 'number' && typeof spawnfile === 'string')
        children.push({ pid, file: executableName(spawnfile) })
    }
    return children
  } catch {
    return []
  }
}
