import { execFile, execFileSync } from 'node:child_process'
import { win32 } from 'node:path'

import * as Clock from 'effect/Clock'
import * as Deferred from 'effect/Deferred'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'

import { which } from '@/infrastructure/process/executable.js'

/**
 * Upper bound on a probe's tree kill. On Windows `taskkill /T` alone takes about a second on an idle machine and two to
 * three under load, and a kill it cannot confirm is then checked PID by PID, so the bound covers both steps.
 */
export const PROBE_TEARDOWN_TIMEOUT_MS = 5_000

/** POSIX: how long a SIGKILLed process group may take to empty. */
const GROUP_KILL_TIMEOUT_MS = 2_000

/** Share of a Windows kill's budget `taskkill` gets alone before its tree is also checked PID by PID. Most kills end
 *  well within it; the check costs a PowerShell process listing, so it starts only for the slow ones. */
const TASKKILL_SHARE = 0.4

/** A `taskkill` or process listing that outlives the wait on it keeps running (an interrupted kill would leave part of
 *  the tree), but not forever. */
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

/** One row of the Windows process table: enough to walk a tree and to tell a reused PID from the process it named. */
export interface WindowsProcessEntry {
  readonly pid: number
  readonly parentPid: number
  /** Creation time in Unix milliseconds (the Effect Clock's scale). */
  readonly createdAtMs: number
}

/** The Windows process primitives a tree kill uses, injectable so its decisions are testable without real processes. */
export interface WindowsProcesses {
  /** Runs `taskkill /pid <pid> /T /F`: true when it reported every process of the tree killed. Interrupting the wait
   *  leaves `taskkill` running to its end. */
  readonly taskkill: (pid: number) => Effect.Effect<boolean>
  /** The whole process table, or `undefined` when it cannot be read. */
  readonly list: Effect.Effect<ReadonlyArray<WindowsProcessEntry> | undefined>
  readonly isAlive: (pid: number) => boolean
  /** Ends one process (TerminateProcess); a process that already exited is not an error. */
  readonly terminate: (pid: number) => void
}

/** Windows PowerShell from PATH, else at its fixed install path (a test or a scrubbed PATH may leave it out). */
const windowsPowerShell = (): string =>
  which('powershell') ?? win32.join('C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')

/** One line per process, `pid parentPid createdAtMs`: numbers only, so the output reads the same in every locale. */
const LIST_PROCESSES_SCRIPT =
  "Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate | ForEach-Object { '{0} {1} {2}' -f " +
  '$_.ProcessId, $_.ParentProcessId, $(if ($_.CreationDate) { ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() } else { 0 }) }'

/** Parses {@link LIST_PROCESSES_SCRIPT}'s output; lines that are not three integers are skipped. */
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
 * Shares process listings among the kills that need one at the same time: every kill reads the table, and a Refresh ends
 * a dozen probes together, so one PowerShell each would load the machine enough to push kills past their deadline. A
 * caller is only ever given a listing that started after it asked, since an earlier one can miss a process its kill
 * left; callers that ask while a listing runs share the next one.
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

/** The live Windows primitives, with `run` injectable for the command tests. */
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
 * What is left of the tree rooted at `rootPid` in `table`. A Windows orphan keeps its dead parent's PID as its
 * `parentPid`, so the walk reaches descendants whose parent already died. A child counts only when it was created after
 * its parent, and the root only when it existed when the kill began: a PID reused by a newer process is never taken
 * for a member of the tree. `members` are processes an earlier listing found in the tree: a member that died since still
 * leads the walk to the children it started, which name it as their parent. A process whose parent is gone and was never
 * listed is taken only when it was created at `orphansFromMs` or later, when given: without the parent's creation time,
 * an old process that names a since-reused PID as its parent would pass for its child.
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

/** Waits on the Effect Clock until none of `pids` is alive; false when one still is at `deadlineMs`. */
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
 * Ends what is left of the tree, checked against the process table; the result at `deadlineMs` at the latest. Only a
 * listing that finds nothing of the tree confirms the kill: a survivor can start a child before it is ended, so every
 * round of kills is followed by another listing. `after` names what ran before the sweep, for the survivors record;
 * `observed.survivors` turns true once a listing finds anything of the tree.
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
    // `taskkill` ended everything of the tree that existed when it ran, so after its success only a process created
    // since the kill began can be left of it.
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
 * Windows tree kill, confirmed by PID within `timeoutMs`. `taskkill /T /F` runs first, and the process table decides
 * whether the tree is gone, whatever `taskkill` reports. Its success does not prove it: it walks the tree once, so a
 * child the agent starts while the kill runs (Codex starts `git ls-remote` for its plugins soon after launch) outlives
 * it as an orphan, holding what it has open, such as its working directory. Its failure is usually about a process
 * that was already exiting, and a leader that died first leaves its descendants out of its reach. So after it, whatever
 * is left of the tree is ended process by process and must be gone by the deadline. The same check starts beside a
 * `taskkill` that has not answered within its share of the budget; whichever confirms first wins. A listing costs about
 * two seconds of PowerShell under load, so after a successful `taskkill` a listing that cannot be read or does not
 * answer by the deadline leaves `taskkill`'s report standing; only a survivor it found and could not end fails the kill.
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
  // Completes only with a confirmation; anything else hands over to the sweep and keeps waiting on it.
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
  /** Windows primitives; the live ones by default. */
  readonly windows?: WindowsProcesses
}

/**
 * Kills the process tree led by `pid` and confirms it is gone within the timeout, on the Effect Clock. Probe leaders
 * must be spawned detached on POSIX to own their process group.
 */
export const killProcessTree = Effect.fn('ProcessTree.killProcessTree')(function* (
  pid: number,
  options: KillProcessTreeOptions = {},
): Effect.fn.Return<ProcessTreeTermination> {
  const timeoutMs = options.timeoutMs ?? PROBE_TEARDOWN_TIMEOUT_MS
  if ((options.platform ?? process.platform) !== 'win32') return yield* terminatePosixTree(pid, timeoutMs)
  return yield* terminateWindowsTree(pid, timeoutMs, options.windows ?? liveWindowsProcesses())
})

/** Tree kill that returns only once the tree is gone — for callers that kill the
 *  root right after (a dead root orphans its descendants). Stays sync on
 *  purpose: the caller kills the root immediately after, so an async tree kill
 *  would race the root kill and orphan descendants. No Effect here — `run*`
 *  would defer the kill past the root kill. On POSIX the root leads its own
 *  process group (spawned detached), so the group id is the tree. */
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
  /** Whether any member of the group (`-pgid`) is still alive. */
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

/** POSIX: SIGTERM the whole process group, wait up to `graceMs` for it to empty, then SIGKILL it. */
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
