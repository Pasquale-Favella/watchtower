import { type ChildProcessWithoutNullStreams, execFile, spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Effect from 'effect/Effect'
import * as Fiber from 'effect/Fiber'
import * as TestClock from 'effect/testing/TestClock'
import { vi } from 'vitest'

import {
  coalescedListing,
  killProcessTree,
  killProcessTreeSync,
  liveWindowsProcesses,
  parseWindowsProcessTable,
  survivingTree,
  terminateWindowsTree,
  type WindowsProcessEntry,
  type WindowsProcesses,
} from '../src/agent-harnesses/process-tree.js'

const TASKKILL_COMMAND = 'taskkill'
const TASKKILL_ARGS = ['/pid', '4321', '/T', '/F']
const BUDGET_MS = 5_000
/** `taskkill`'s share of the budget before the PID sweep takes over. */
const TASKKILL_WAIT_MS = 2_000

interface FakeWindows {
  readonly processes: WindowsProcesses
  readonly taskkilled: number[]
  readonly terminated: number[]
  readonly listed: () => number
}

function fakeWindows(options: {
  readonly alive: Iterable<number>
  readonly taskkill?: (pid: number, alive: Set<number>) => Effect.Effect<boolean>
  readonly table?: ReadonlyArray<WindowsProcessEntry> | undefined
  readonly stubborn?: ReadonlySet<number>
  /** A process that starts the given child just before it is ended. */
  readonly startsBeforeEnd?: ReadonlyMap<number, number>
}): FakeWindows {
  const alive = new Set(options.alive)
  const taskkilled: number[] = []
  const terminated: number[] = []
  let listed = 0
  return {
    taskkilled,
    terminated,
    listed: () => listed,
    processes: {
      taskkill: pid =>
        Effect.suspend(() => {
          taskkilled.push(pid)
          return options.taskkill?.(pid, alive) ?? Effect.succeed(true)
        }),
      list: Effect.sync(() => {
        listed += 1
        return options.table === undefined ? undefined : options.table.filter(entry => alive.has(entry.pid))
      }),
      isAlive: pid => alive.has(pid),
      terminate: pid => {
        terminated.push(pid)
        const started = options.startsBeforeEnd?.get(pid)
        if (started !== undefined) alive.add(started)
        if (!options.stubborn?.has(pid)) alive.delete(pid)
      },
    },
  }
}

const shimTree: ReadonlyArray<WindowsProcessEntry> = [
  { pid: 4321, parentPid: 1000, createdAtMs: -3_000 },
  { pid: 4400, parentPid: 4321, createdAtMs: -2_900 },
  { pid: 4500, parentPid: 4400, createdAtMs: -2_800 },
  { pid: 9999, parentPid: 1000, createdAtMs: -5_000 },
]

describe('terminateWindowsTree', () => {
  it.effect('confirms on taskkill success once the leader is gone and the process table has nothing of its tree', () =>
    Effect.gen(function* () {
      const fake = fakeWindows({
        alive: [4321, 9999],
        taskkill: (pid, alive) => Effect.sync(() => alive.delete(pid)),
        table: shimTree,
      })
      expect(yield* terminateWindowsTree(4321, BUDGET_MS, fake.processes)).toEqual({ status: 'confirmed' })
      expect(fake.taskkilled).toEqual([4321])
      expect(fake.listed()).toBe(1)
      expect(fake.terminated).toEqual([])
    }),
  )

  it.effect('ends a child the leader started while a successful taskkill ran, and the child it started in turn', () =>
    Effect.gen(function* () {
      // Codex starts `git ls-remote` soon after launch: taskkill walked the tree before git (4800) existed, so it
      // reported success and left git running as an orphan, and git started its remote helper (4900) before it was ended.
      const table: ReadonlyArray<WindowsProcessEntry> = [
        { pid: 4321, parentPid: 1000, createdAtMs: -3_000 },
        { pid: 4800, parentPid: 4321, createdAtMs: 100 },
        { pid: 4900, parentPid: 4800, createdAtMs: 200 },
        { pid: 9999, parentPid: 1000, createdAtMs: -5_000 },
      ]
      const fake = fakeWindows({
        alive: [4321, 4800, 9999],
        taskkill: (pid, alive) => Effect.sync(() => alive.delete(pid)),
        table,
        startsBeforeEnd: new Map([[4800, 4900]]),
      })
      expect(yield* terminateWindowsTree(4321, BUDGET_MS, fake.processes)).toEqual({ status: 'confirmed' })
      expect(fake.terminated).toEqual([4800, 4900])
      expect(fake.processes.isAlive(9999)).toBe(true)
      // Found git, then its helper, then nothing: only the empty listing confirms.
      expect(fake.listed()).toBe(3)
    }),
  )

  it.effect('keeps a successful taskkill report when the listing after it does not answer by the deadline', () =>
    Effect.gen(function* () {
      const fake = fakeWindows({ alive: [4321], taskkill: (pid, alive) => Effect.sync(() => alive.delete(pid)) })
      const killing = yield* Effect.forkChild(
        terminateWindowsTree(4321, BUDGET_MS, { ...fake.processes, list: Effect.never }),
      )
      yield* TestClock.adjust(BUDGET_MS)
      expect(yield* Fiber.join(killing)).toEqual({ status: 'confirmed' })
    }),
  )

  it.effect('fails a successful taskkill when a child it missed cannot be ended by the deadline', () =>
    Effect.gen(function* () {
      const table: ReadonlyArray<WindowsProcessEntry> = [
        { pid: 4321, parentPid: 1000, createdAtMs: -3_000 },
        { pid: 4800, parentPid: 4321, createdAtMs: 100 },
      ]
      const fake = fakeWindows({
        alive: [4321, 4800],
        taskkill: (pid, alive) => Effect.sync(() => alive.delete(pid)),
        table,
        stubborn: new Set([4800]),
      })
      const killing = yield* Effect.forkChild(terminateWindowsTree(4321, BUDGET_MS, fake.processes))
      yield* TestClock.adjust(BUDGET_MS)
      expect(yield* Fiber.join(killing)).toEqual({ status: 'unconfirmed', reason: 'deadline' })
      // The sweep that starts beside a slow taskkill tries to end it too.
      expect(new Set(fake.terminated)).toEqual(new Set([4800]))
    }),
  )

  it.effect('leaves alone old processes that name the dead leader PID as parent after a successful taskkill', () =>
    Effect.gen(function* () {
      // 5100 and its child 5200 were started by an earlier process that held PID 4321 and died long ago.
      const table: ReadonlyArray<WindowsProcessEntry> = [
        { pid: 4321, parentPid: 1000, createdAtMs: -3_000 },
        { pid: 5100, parentPid: 4321, createdAtMs: -90_000 },
        { pid: 5200, parentPid: 5100, createdAtMs: -80_000 },
      ]
      const fake = fakeWindows({
        alive: [4321, 5100, 5200],
        taskkill: (pid, alive) => Effect.sync(() => alive.delete(pid)),
        table,
      })
      expect(yield* terminateWindowsTree(4321, BUDGET_MS, fake.processes)).toEqual({ status: 'confirmed' })
      expect(fake.terminated).toEqual([])
    }),
  )

  it.effect('counts a taskkill failure on processes that already exited as success, checked by PID', () =>
    Effect.gen(function* () {
      // taskkill exits 128/255 ("not found", "operation not supported") while the whole tree is in fact gone.
      const fake = fakeWindows({
        alive: [4321, 9999],
        taskkill: (_pid, alive) =>
          Effect.sync(() => {
            alive.delete(4321)
            return false
          }),
        table: shimTree,
      })
      expect(yield* terminateWindowsTree(4321, BUDGET_MS, fake.processes)).toEqual({ status: 'confirmed' })
      expect(fake.listed()).toBe(1)
      expect(fake.terminated).toEqual([])
    }),
  )

  it.effect('skips taskkill for a leader that already exited and still ends its orphaned descendants', () =>
    Effect.gen(function* () {
      const fake = fakeWindows({ alive: [4400, 4500, 9999], table: shimTree })
      expect(yield* terminateWindowsTree(4321, BUDGET_MS, fake.processes)).toEqual({ status: 'confirmed' })
      expect(fake.taskkilled).toEqual([])
      expect(fake.terminated).toEqual([4400, 4500])
    }),
  )

  it.effect('kills a real leftover the tree kill missed and confirms it is gone', () =>
    Effect.gen(function* () {
      // The shim died first and taskkill failed on the rest: node and its agent are still running, orphaned.
      const fake = fakeWindows({
        alive: [4321, 4400, 4500, 9999],
        taskkill: (_pid, alive) =>
          Effect.sync(() => {
            alive.delete(4321)
            return false
          }),
        table: shimTree,
      })
      expect(yield* terminateWindowsTree(4321, BUDGET_MS, fake.processes)).toEqual({ status: 'confirmed' })
      expect(fake.terminated).toEqual([4400, 4500])
      expect(fake.processes.isAlive(9999)).toBe(true)
    }),
  )

  it.effect('reports a leftover that outlives its kill as unconfirmed exactly at the deadline', () =>
    Effect.gen(function* () {
      const fake = fakeWindows({
        alive: [4321, 4400, 4500],
        taskkill: (_pid, alive) =>
          Effect.sync(() => {
            alive.delete(4321)
            return false
          }),
        table: shimTree,
        stubborn: new Set([4500]),
      })
      const killing = yield* Effect.forkChild(terminateWindowsTree(4321, BUDGET_MS, fake.processes))
      yield* TestClock.adjust(BUDGET_MS - 1)
      expect(killing.pollUnsafe()).toBeUndefined()
      yield* TestClock.adjust(1)
      expect(yield* Fiber.join(killing)).toEqual({ status: 'unconfirmed', reason: 'deadline' })
      expect(fake.terminated).toEqual([4400, 4500])
    }),
  )

  it.effect('stops waiting on a taskkill that does not answer and ends the tree by PID within the budget', () =>
    Effect.gen(function* () {
      const fake = fakeWindows({ alive: [4321, 4400, 4500], taskkill: () => Effect.never, table: shimTree })
      const killing = yield* Effect.forkChild(terminateWindowsTree(4321, BUDGET_MS, fake.processes))
      yield* TestClock.adjust(TASKKILL_WAIT_MS - 1)
      expect(fake.listed()).toBe(0)
      yield* TestClock.adjust(1)
      expect(yield* Fiber.join(killing)).toEqual({ status: 'confirmed' })
      expect(fake.terminated).toEqual([4321, 4400, 4500])
    }),
  )

  it.effect('confirms a late taskkill by its own listing while the earlier listing is still running', () =>
    Effect.gen(function* () {
      const alive = new Set([4321])
      const fake = fakeWindows({ alive, table: shimTree })
      let listings = 0
      const processes: WindowsProcesses = {
        ...fake.processes,
        taskkill: target =>
          Effect.sleep(TASKKILL_WAIT_MS + 1_000).pipe(
            Effect.andThen(Effect.sync(() => fake.processes.terminate(target))),
            Effect.as(true),
          ),
        // The listing the sweep starts beside the slow taskkill never answers; the one after taskkill does.
        list: Effect.suspend(() => (++listings === 1 ? Effect.never : fake.processes.list)),
      }
      const killing = yield* Effect.forkChild(terminateWindowsTree(4321, BUDGET_MS, processes))
      yield* TestClock.adjust(TASKKILL_WAIT_MS + 1_000)
      expect(yield* Fiber.join(killing)).toEqual({ status: 'confirmed' })
      expect(listings).toBe(2)
    }),
  )

  it.effect('reports a process table it cannot read as a failed confirmation once the deadline passes', () =>
    Effect.gen(function* () {
      const fake = fakeWindows({
        alive: [4321],
        taskkill: () => Effect.succeed(false),
        table: undefined,
      })
      const killing = yield* Effect.forkChild(terminateWindowsTree(4321, BUDGET_MS, fake.processes))
      // Until then a late taskkill could still confirm the kill.
      yield* TestClock.adjust(BUDGET_MS - 1)
      expect(killing.pollUnsafe()).toBeUndefined()
      yield* TestClock.adjust(1)
      expect(yield* Fiber.join(killing)).toEqual({ status: 'unconfirmed', reason: 'failed' })
    }),
  )
})

describe('survivingTree', () => {
  it('reaches the children of a member an earlier listing found, after that member died', () => {
    const git: WindowsProcessEntry = { pid: 4800, parentPid: 4321, createdAtMs: 100 }
    const table: ReadonlyArray<WindowsProcessEntry> = [
      { pid: 4900, parentPid: 4800, createdAtMs: 200 },
      // Older than the member it names as parent: a process that held the PID before, not its child.
      { pid: 4950, parentPid: 4800, createdAtMs: 50 },
    ]
    expect(survivingTree(4321, table, 0, { members: [git] }).map(entry => entry.pid)).toEqual([4900])
  })

  it('walks orphans through their dead parent and never takes a reused PID for a member', () => {
    const table: ReadonlyArray<WindowsProcessEntry> = [
      // The shim (4321) is gone; its node child (4400) is an orphan that still names it.
      { pid: 4400, parentPid: 4321, createdAtMs: -2_900 },
      { pid: 4500, parentPid: 4400, createdAtMs: -2_800 },
      // 4600 names 4500 as parent but predates it: 4500 is a reused PID for it, not its parent.
      { pid: 4600, parentPid: 4500, createdAtMs: -4_000 },
    ]
    expect(survivingTree(4321, table, 0).map(entry => entry.pid)).toEqual([4400, 4500])
  })

  it('leaves a newer process holding the root PID and its children alone', () => {
    const table: ReadonlyArray<WindowsProcessEntry> = [
      { pid: 4321, parentPid: 1000, createdAtMs: 500 },
      { pid: 4700, parentPid: 4321, createdAtMs: 600 },
      // Created before the newer 4321, so it is an orphan of the leader that held the PID before.
      { pid: 4400, parentPid: 4321, createdAtMs: -2_900 },
    ]
    expect(survivingTree(4321, table, 0).map(entry => entry.pid)).toEqual([4400])
  })
})

describe('coalescedListing', () => {
  it('gives callers that ask during a listing one shared listing started after it, never the one already running', async () => {
    const started: Array<(table: ReadonlyArray<WindowsProcessEntry>) => void> = []
    const list = coalescedListing(() => new Promise(resolve => started.push(resolve)))
    const first = list()
    const second = list()
    const third = list()
    expect(started).toHaveLength(1)
    started[0]?.([{ pid: 1, parentPid: 0, createdAtMs: 0 }])
    expect(await first).toEqual([{ pid: 1, parentPid: 0, createdAtMs: 0 }])
    await Promise.resolve()
    await Promise.resolve()
    expect(started).toHaveLength(2)
    started[1]?.([{ pid: 2, parentPid: 0, createdAtMs: 0 }])
    expect(await second).toEqual([{ pid: 2, parentPid: 0, createdAtMs: 0 }])
    expect(await third).toEqual([{ pid: 2, parentPid: 0, createdAtMs: 0 }])
    void list()
    expect(started).toHaveLength(3)
  })
})

describe('liveWindowsProcesses', () => {
  it.effect('runs taskkill /T /F hidden and reads any error as an unconfirmed report', () =>
    Effect.gen(function* () {
      const calls: unknown[][] = []
      let failure: Error | null = null
      const run = new Proxy(execFile, {
        apply(_target, _thisArg, args) {
          calls.push(args)
          Reflect.apply(args[3] as (...callbackArgs: unknown[]) => void, undefined, [failure, '', ''])
          return undefined
        },
      })
      expect(yield* liveWindowsProcesses(run).taskkill(4321)).toBe(true)
      failure = Object.assign(new Error('not found'), { code: 128 })
      expect(yield* liveWindowsProcesses(run).taskkill(4321)).toBe(false)
      expect(calls[0]?.slice(0, 3)).toEqual([
        TASKKILL_COMMAND,
        TASKKILL_ARGS,
        expect.objectContaining({ windowsHide: true, timeout: 30_000 }),
      ])
    }),
  )

  it.effect('reports a taskkill that cannot start as unconfirmed without failing', () =>
    Effect.gen(function* () {
      const run = new Proxy(execFile, {
        apply() {
          throw new Error('taskkill missing')
        },
      })
      expect(yield* liveWindowsProcesses(run).taskkill(4321)).toBe(false)
      expect(yield* liveWindowsProcesses(run).list).toBeUndefined()
    }),
  )

  it.effect('lists the process table through PowerShell as locale-free numbers', () =>
    Effect.gen(function* () {
      const run = new Proxy(execFile, {
        apply(_target, _thisArg, args) {
          Reflect.apply(args[3] as (...callbackArgs: unknown[]) => void, undefined, [
            null,
            '4 0 0\r\n4321 1000 1796000000000\r\nWARNING: ignored\r\n',
            '',
          ])
          return undefined
        },
      })
      expect(yield* liveWindowsProcesses(run).list).toEqual([
        { pid: 4, parentPid: 0, createdAtMs: 0 },
        { pid: 4321, parentPid: 1000, createdAtMs: 1_796_000_000_000 },
      ])
    }),
  )

  it('parses only lines of three integers', () => {
    expect(parseWindowsProcessTable('12 3 45\n\n x 1 2\n7 8 9 10\n')).toEqual([
      { pid: 12, parentPid: 3, createdAtMs: 45 },
    ])
  })
})

describe('killProcessTree on POSIX', () => {
  it.effect('swallows an already-exited process group', () =>
    Effect.gen(function* () {
      const kill = vi.spyOn(process, 'kill').mockImplementation(() => {
        throw Object.assign(new Error('no such process'), { code: 'ESRCH' })
      })
      try {
        expect(yield* killProcessTree(4321, { platform: 'linux' })).toEqual({ status: 'confirmed' })
        expect(kill).toHaveBeenCalledWith(-4321, 'SIGKILL')
      } finally {
        kill.mockRestore()
      }
    }),
  )
})

const isWindows = process.platform === 'win32'

/** `cmd.exe /c shim.cmd` -> node -> node, the shape of an npm-shimmed agent. */
function spawnShimTree(directory: string): {
  readonly leader: ChildProcessWithoutNullStreams
  readonly pids: Promise<readonly [number, number]>
} {
  const middle = join(directory, 'middle.js')
  writeFileSync(
    middle,
    [
      "const { spawn } = require('node:child_process')",
      "const agent = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore', windowsHide: true })",
      "console.log(process.pid + ' ' + agent.pid)",
      'setTimeout(() => {}, 60000)',
    ].join('\n'),
  )
  const shim = join(directory, 'agent.cmd')
  writeFileSync(shim, `@echo off\r\n"${process.execPath}" "${middle}"\r\n`)
  const leader = spawn('cmd.exe', ['/c', shim], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
  const pids = new Promise<readonly [number, number]>((resolve, reject) => {
    let output = ''
    leader.stdout.on('data', chunk => {
      output += String(chunk)
      const match = /(\d+) (\d+)/.exec(output)
      if (match) resolve([Number(match[1]), Number(match[2])])
    })
    leader.on('error', reject)
  })
  return { leader, pids }
}

const listProcesses = Effect.gen(function* () {
  const table = yield* liveWindowsProcesses().list
  if (table === undefined) return yield* Effect.die(new Error('The Windows process table could not be read'))
  return table
})

/**
 * Windows soon gives a freed PID to a new process, often one of another test file running beside this one, so only
 * the PID and creation time together name a process.
 */
const stillRunning = (started: ReadonlyArray<WindowsProcessEntry>) =>
  Effect.map(listProcesses, table =>
    started.filter(
      ({ pid, createdAtMs }) =>
        table.some(entry => entry.pid === pid && entry.createdAtMs === createdAtMs) &&
        liveWindowsProcesses().isAlive(pid),
    ),
  )

describe('killProcessTree on Windows processes', () => {
  it.live.skipIf(!isWindows)(
    'leaves nothing of a .cmd shim tree, also once the shim itself has died first',
    () =>
      Effect.gen(function* () {
        const directory = mkdtempSync(join(tmpdir(), 'watchtower-tree-kill-'))
        let started: ReadonlyArray<WindowsProcessEntry> = []
        try {
          for (const shimDiesFirst of [false, true]) {
            const { leader, pids } = spawnShimTree(directory)
            const tree = [leader.pid ?? 0, ...(yield* Effect.promise(() => pids))]
            started = (yield* listProcesses).filter(entry => tree.includes(entry.pid))
            expect(started).toHaveLength(tree.length)
            if (shimDiesFirst) {
              // The shim's death orphans node and its agent: `taskkill /T` can no longer reach them from the leader.
              const exited = new Promise(resolve => leader.once('exit', resolve))
              leader.kill('SIGKILL')
              yield* Effect.promise(() => exited)
            }
            expect(yield* killProcessTree(leader.pid ?? 0, { timeoutMs: 15_000 })).toEqual({ status: 'confirmed' })
            expect(yield* stillRunning(started)).toEqual([])
          }
        } finally {
          for (const { pid } of yield* stillRunning(started)) liveWindowsProcesses().terminate(pid)
          rmSync(directory, { recursive: true, force: true })
        }
      }),
    60_000,
  )
})

describe('killProcessTreeSync', () => {
  it('runs taskkill /T /F synchronously on Windows and swallows its failure', () => {
    const calls: unknown[][] = []
    const run = vi.fn((...args: unknown[]) => {
      calls.push(args)
      throw new Error('not found')
    })
    expect(() => killProcessTreeSync(4321, run as never, 'win32')).not.toThrow()
    expect(calls).toHaveLength(1)
    expect(calls[0]?.slice(0, 2)).toEqual([TASKKILL_COMMAND, TASKKILL_ARGS])
    expect(calls[0]?.[2]).toMatchObject({ windowsHide: true })
  })

  it('signals the process group on POSIX, then the root alone when there is no group', () => {
    const signals: Array<readonly [number, NodeJS.Signals]> = []
    const run = vi.fn()
    killProcessTreeSync(4321, run as never, 'linux', (target, signal) => {
      signals.push([target, signal])
      if (target < 0) throw Object.assign(new Error('no such process'), { code: 'ESRCH' })
    })
    expect(signals).toEqual([
      [-4321, 'SIGKILL'],
      [4321, 'SIGKILL'],
    ])
    expect(run).not.toHaveBeenCalled()
  })
})
