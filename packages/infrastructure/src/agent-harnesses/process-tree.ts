import { execFile, execFileSync } from 'node:child_process'
import { win32 } from 'node:path'

import * as Clock from 'effect/Clock'
import * as Deferred from 'effect/Deferred'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'

import { which } from '../process/executable.js'

/**
 * On Windows `taskkill /T` alone takes about a second idle and two to three under load, and an unconfirmed kill is
 * then checked PID by PID; the bound covers both.
 */
export const PROBE_TEARDOWN_TIMEOUT_MS = 5_000

const GROUP_KILL_TIMEOUT_MS = 2_000

/**
 * Share of a Windows kill's budget `taskkill` gets alone. Most kills end well within it; the PID check costs a
 * PowerShell process listing, so it starts only for slow ones.
 */
const TASKKILL_SHARE = 0.4

/**
 * A command that outlives the wait on it keeps running, since an interrupted kill would leave part of the tree, but
 * not forever.
 */
const WINDOWS_COMMAND_HARD_TIMEOUT_MS = 30_000

const EXIT_POLL_MS = 25

export type ProcessTreeTermination =
  { readonly status: 'confirmed' } | { readonly status: 'unconfirmed'; readonly reason: 'deadline' | 'failed' }

const CONFIRMED: ProcessTreeTermination = { status: 'confirmed' }

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH'
  }
}

export interface WindowsProcessEntry {
  readonly pid: number
  readonly parentPid: number
  /** Unix milliseconds. */
  readonly createdAtMs: number
}

export interface WindowsProcesses {
  /**
   * True when it reported every process of the tree killed. Interrupting the wait leaves `taskkill` running to its
   * end.
   */
  readonly taskkill: (pid: number) => Effect.Effect<boolean>
  /** `undefined` when the process table cannot be read. */
  readonly list: Effect.Effect<ReadonlyArray<WindowsProcessEntry> | undefined>
  readonly isAlive: (pid: number) => boolean
  /** A process that already exited is not an error. */
  readonly terminate: (pid: number) => void
}

/** A test or a scrubbed PATH may leave PowerShell out, hence the fixed install path. */
const windowsPowerShell = (): string =>
  which('powershell') ?? win32.join('C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')

/** Numbers only, so the output reads the same in every locale. */
const LIST_PROCESSES_SCRIPT =
  "Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate | ForEach-Object { '{0} {1} {2}' -f " +
  '$_.ProcessId, $_.ParentProcessId, $(if ($_.CreationDate) { ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() } else { 0 }) }'

export function parseWindowsProcessTable(output: string): ReadonlyArray<WindowsProcessEntry> {
  const entries: WindowsProcessEntry[] = []
  for (const line of output.split(/\r?\n/)) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s*$/.exec(line)
    if (match) entries.push({ pid: Number(match[1]), parentPid: Number(match[2]), createdAtMs: Number(match[3]) })
  }
  return entries
}

type ProcessTable = ReadonlyArray<WindowsProcessEntry> | undefined

/**
 * A Refresh ends a dozen probes together, and one PowerShell each would push kills past their deadline, so listings
 * are shared. A caller only gets a listing that started after it asked: an earlier one can miss a process its kill
 * left.
 */
export function coalescedListing(start: () => Promise<ProcessTable>): () => Promise<ProcessTable> {
  let running: Promise<ProcessTable> | undefined
  let next: Promise<ProcessTable> | undefined
  const launch = (): Promise<ProcessTable> => {
    const current: Promise<ProcessTable> = start().finally(() => {
      if (running === current) running = undefined
    })
    running = current
    return current
  }
  return () => {
    if (running === undefined) return launch()
    next ??= running
      .then(
        () => undefined,
        () => undefined,
      )
      .then(() => {
        next = undefined
        return launch()
      })
    return next
  }
}

const listings = new WeakMap<typeof execFile, () => Promise<ProcessTable>>()

export function liveWindowsProcesses(run: typeof execFile = execFile): WindowsProcesses {
  let listing = listings.get(run)
  if (listing === undefined) {
    listing = coalescedListing(
      () =>
        new Promise<ProcessTable>(resolve => {
          try {
            run(
              windowsPowerShell(),
              ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', LIST_PROCESSES_SCRIPT],
              { windowsHide: true, timeout: WINDOWS_COMMAND_HARD_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 },
              (error, stdout) => {
                const table = error ? [] : parseWindowsProcessTable(String(stdout))
                resolve(table.length > 0 ? table : undefined)
              },
            )
          } catch {
            resolve(undefined)
          }
        }),
    )
    listings.set(run, listing)
  }
  const list = listing
  return {
    taskkill: pid =>
      Effect.callback<boolean>(resume => {
        try {
          run(
            'taskkill',
            ['/pid', String(pid), '/T', '/F'],
            { windowsHide: true, timeout: WINDOWS_COMMAND_HARD_TIMEOUT_MS },
            error => resume(Effect.succeed(!error)),
          )
        } catch {
          resume(Effect.succeed(false))
        }
      }),
    list: Effect.promise(() => list()),
    isAlive: processExists,
    terminate: pid => {
      try {
        process.kill(pid, 'SIGKILL')
      } catch {
        // Already exited.
      }
    },
  }
}

/**
 * A Windows orphan keeps its dead parent's PID as `parentPid`, so the walk reaches descendants whose parent already
 * died. PIDs are reused: a child counts only when created after its parent, and the root only when it existed when
 * the kill began. `members` (from an earlier listing) lead the walk even after they died. Unlisted orphans count
 * only when created at or after `orphansFromMs`.
 */
export function survivingTree(
  rootPid: number,
  table: ReadonlyArray<WindowsProcessEntry>,
  killStartedAtMs: number,
  options: { readonly members?: ReadonlyArray<WindowsProcessEntry>; readonly orphansFromMs?: number } = {},
): ReadonlyArray<WindowsProcessEntry> {
  const { members = [], orphansFromMs } = options
  const byPid = new Map(table.map(entry => [entry.pid, entry]))
  const root = byPid.get(rootPid)
  const rootIsOurs = root !== undefined && root.createdAtMs <= killStartedAtMs
  const survivors: WindowsProcessEntry[] = rootIsOurs ? [root] : []
  const seen = new Set<number>([rootPid])
  const queue: Array<{
    readonly pid: number
    readonly entry: WindowsProcessEntry | undefined
    readonly ours: boolean
  }> = [{ pid: rootPid, entry: root, ours: rootIsOurs }]
  for (const member of members) {
    if (seen.has(member.pid)) continue
    seen.add(member.pid)
    const current = byPid.get(member.pid)
    if (current === undefined) {
      queue.push({ pid: member.pid, entry: member, ours: true })
    } else if (current.createdAtMs === member.createdAtMs) {
      survivors.push(current)
      queue.push({ pid: member.pid, entry: current, ours: true })
    } else {
      // The member died and a newer process holds its PID: only children older than that process are the member's.
      queue.push({ pid: member.pid, entry: current, ours: false })
    }
  }
  for (let node = queue.shift(); node !== undefined; node = queue.shift()) {
    const parent = node
    for (const entry of table) {
      if (entry.parentPid !== parent.pid || seen.has(entry.pid)) continue
      // A live parent must predate its child; children of a newer process holding a reused root PID belong to it.
      const belongs =
        parent.entry === undefined
          ? orphansFromMs === undefined || entry.createdAtMs >= orphansFromMs
          : parent.ours
            ? entry.createdAtMs >= parent.entry.createdAtMs
            : entry.createdAtMs < parent.entry.createdAtMs
      if (!belongs) continue
      seen.add(entry.pid)
      survivors.push(entry)
      queue.push({ pid: entry.pid, entry, ours: true })
    }
  }
  return survivors
}

const awaitExited = Effect.fnUntraced(function* (
  pids: ReadonlyArray<number>,
  isAlive: (pid: number) => boolean,
  deadlineMs: number,
): Effect.fn.Return<boolean> {
  while (pids.some(isAlive)) {
    const remaining = deadlineMs - (yield* Clock.currentTimeMillis)
    if (remaining <= 0) return false
    yield* Effect.sleep(Duration.millis(Math.min(EXIT_POLL_MS, remaining)))
  }
  return true
})

/**
 * Only a listing that finds nothing of the tree confirms the kill: a survivor can start a child before it is ended,
 * so every round of kills is followed by another listing.
 */
const sweepWindowsTree = Effect.fnUntraced(function* (
  pid: number,
  killStartedAtMs: number,
  deadlineMs: number,
  processes: WindowsProcesses,
  after: 'taskkill-confirmed' | 'taskkill-unconfirmed',
  observed: { survivors: boolean },
): Effect.fn.Return<ProcessTreeTermination> {
  const members: WindowsProcessEntry[] = []
  while ((yield* Clock.currentTimeMillis) < deadlineMs) {
    const table = yield* processes.list
    if (table === undefined) return { status: 'unconfirmed', reason: 'failed' }
    // After a successful `taskkill` only a process created since the kill began can be left.
    const survivors = survivingTree(pid, table, killStartedAtMs, {
      members,
      ...(after === 'taskkill-confirmed' ? { orphansFromMs: killStartedAtMs } : {}),
    }).filter(entry => processes.isAlive(entry.pid))
    if (survivors.length === 0) return CONFIRMED
    observed.survivors = true
    for (const survivor of survivors) if (!members.some(member => member.pid === survivor.pid)) members.push(survivor)
    yield* Effect.logWarning('process.tree.survivors').pipe(
      Effect.annotateLogs({ count: survivors.length, code: after }),
    )
    for (const survivor of survivors) processes.terminate(survivor.pid)
    const gone = yield* awaitExited(
      survivors.map(entry => entry.pid),
      processes.isAlive,
      deadlineMs,
    )
    if (!gone) return { status: 'unconfirmed', reason: 'deadline' }
  }
  return { status: 'unconfirmed', reason: 'deadline' }
})

/**
 * `taskkill` success does not prove the tree is gone: it walks the tree once, so a child started during the kill
 * (Codex starts `git ls-remote` soon after launch) survives as an orphan holding its working directory open. A
 * leader that died first also leaves its descendants out of reach. So the process table decides. A listing can take
 * seconds under load: after a successful `taskkill`, one that fails or misses the deadline leaves that success
 * standing.
 */
export const terminateWindowsTree = Effect.fnUntraced(function* (
  pid: number,
  timeoutMs: number,
  processes: WindowsProcesses,
): Effect.fn.Return<ProcessTreeTermination> {
  const startedAt = yield* Clock.currentTimeMillis
  const deadline = startedAt + timeoutMs
  const sweepNow = yield* Deferred.make<undefined>()
  const startSweep = Deferred.succeed(sweepNow, undefined)
  let sweepResult: ProcessTreeTermination | undefined
  let taskkillConfirmed = false
  const afterTaskkill = { survivors: false }
  // Completes only with a confirmation; anything else hands over to the sweep.
  const byTaskkill: Effect.Effect<ProcessTreeTermination> = processes.isAlive(pid)
    ? processes.taskkill(pid).pipe(
        Effect.flatMap(reported =>
          reported ? awaitExited([pid], processes.isAlive, deadline) : Effect.succeed(false),
        ),
        Effect.flatMap(gone =>
          gone
            ? Effect.suspend(() => {
                taskkillConfirmed = true
                return sweepWindowsTree(pid, startedAt, deadline, processes, 'taskkill-confirmed', afterTaskkill)
              }).pipe(
                Effect.flatMap(result => {
                  if (result.status === 'confirmed' || !afterTaskkill.survivors) return Effect.succeed(CONFIRMED)
                  sweepResult ??= result
                  return Effect.never
                }),
              )
            : Effect.andThen(startSweep, Effect.never),
        ),
      )
    : Effect.andThen(startSweep, Effect.never)
  // An unconfirmed sweep never wins the race: a late `taskkill` may still confirm before the deadline.
  const bySweep: Effect.Effect<ProcessTreeTermination> = Deferred.await(sweepNow).pipe(
    Effect.timeoutOption(Duration.millis(Math.round(timeoutMs * TASKKILL_SHARE))),
    Effect.andThen(sweepWindowsTree(pid, startedAt, deadline, processes, 'taskkill-unconfirmed', { survivors: false })),
    Effect.flatMap(result => {
      sweepResult = result
      return result.status === 'confirmed' ? Effect.succeed(result) : Effect.never
    }),
  )
  const settled = yield* Effect.raceFirst(byTaskkill, bySweep).pipe(Effect.timeoutOption(Duration.millis(timeoutMs)))
  return Option.getOrElse(settled, (): ProcessTreeTermination =>
    taskkillConfirmed && !afterTaskkill.survivors
      ? CONFIRMED
      : (sweepResult ?? { status: 'unconfirmed', reason: 'deadline' }),
  )
})

const terminatePosixTree = Effect.fnUntraced(function* (
  pid: number,
  timeoutMs: number,
): Effect.fn.Return<ProcessTreeTermination> {
  const deadline = (yield* Clock.currentTimeMillis) + timeoutMs
  try {
    process.kill(-pid, 'SIGKILL')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') return { status: 'unconfirmed', reason: 'failed' }
  }
  return (yield* awaitExited([-pid], processExists, deadline))
    ? CONFIRMED
    : { status: 'unconfirmed', reason: 'deadline' }
})

export interface KillProcessTreeOptions {
  readonly platform?: NodeJS.Platform
  readonly timeoutMs?: number
  readonly windows?: WindowsProcesses
}

/** On POSIX the leader must be spawned detached so it owns its process group. */
export const killProcessTree = Effect.fn('ProcessTree.killProcessTree')(function* (
  pid: number,
  options: KillProcessTreeOptions = {},
): Effect.fn.Return<ProcessTreeTermination> {
  const timeoutMs = options.timeoutMs ?? PROBE_TEARDOWN_TIMEOUT_MS
  if ((options.platform ?? process.platform) !== 'win32') return yield* terminatePosixTree(pid, timeoutMs)
  return yield* terminateWindowsTree(pid, timeoutMs, options.windows ?? liveWindowsProcesses())
})

/**
 * Synchronous on purpose: callers kill the root right after, and an async tree kill would race it and orphan
 * descendants. On POSIX the root must be spawned detached so its group is the tree.
 */
export function killProcessTreeSync(
  pid: number,
  run: typeof execFileSync = execFileSync,
  platform: NodeJS.Platform = process.platform,
  kill: (target: number, signal: NodeJS.Signals) => void = process.kill,
): void {
  if (platform !== 'win32') {
    try {
      kill(-pid, 'SIGKILL')
      return
    } catch {
      // No group led by this pid (already exited, or not detached): signal the root alone.
    }
    try {
      kill(pid, 'SIGKILL')
    } catch {
      // Already exited — nothing left to kill.
    }
    return
  }
  try {
    run('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 3000 })
  } catch {
    // Already exited, or taskkill unavailable — the root kill still follows.
  }
}

export interface ProcessGroupSignals {
  readonly kill: (target: number, signal: NodeJS.Signals) => void
  /** Takes a negative PID (`-pgid`) for the whole group. */
  readonly isAlive: (target: number) => boolean
  readonly now: () => number
  readonly sleep: (ms: number) => Promise<void>
}

const defaultProcessGroupSignals: ProcessGroupSignals = {
  kill: (target, signal) => {
    process.kill(target, signal)
  },
  isAlive: target => {
    try {
      process.kill(target, 0)
      return true
    } catch (error) {
      return (error as NodeJS.ErrnoException).code !== 'ESRCH'
    }
  },
  now: () => performance.now(),
  sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
}

export async function terminateProcessGroup(
  pid: number,
  graceMs: number,
  signals: ProcessGroupSignals = defaultProcessGroupSignals,
): Promise<ProcessTreeTermination> {
  const group = -pid
  try {
    signals.kill(group, 'SIGTERM')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return { status: 'confirmed' }
    return { status: 'unconfirmed', reason: 'failed' }
  }
  const graceDeadline = signals.now() + graceMs
  while (signals.isAlive(group)) {
    if (signals.now() >= graceDeadline) break
    await signals.sleep(10)
  }
  if (!signals.isAlive(group)) return { status: 'confirmed' }
  try {
    signals.kill(group, 'SIGKILL')
  } catch {
    return { status: 'unconfirmed', reason: 'failed' }
  }
  const killDeadline = signals.now() + GROUP_KILL_TIMEOUT_MS
  while (signals.isAlive(group)) {
    if (signals.now() >= killDeadline) return { status: 'unconfirmed', reason: 'deadline' }
    await signals.sleep(10)
  }
  return { status: 'confirmed' }
}
