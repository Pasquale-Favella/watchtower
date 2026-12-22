import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Option from 'effect/Option'

export interface QuitCoordinatorOptions {
  readonly markQuitting: () => void
  readonly cleanup: () => Promise<void>
  readonly quit: () => void
  readonly installFailed: () => void
  /** Runs after the cleanup settled, right before the quit or install is handed back to Electron. */
  readonly released?: () => void
}

export interface MainResourceClosures {
  readonly stopLedgerMcp: () => Promise<unknown>
  readonly harnessSnapshot: Promise<MainResourcePhaseReport>
  readonly stopWorker: () => Promise<unknown>
  readonly disposeRuntime: () => Promise<unknown>
}

export interface MainResourceBudgets {
  /** Per producer; producers stop in parallel. */
  readonly producersMs: number
  /** One budget for the whole chain, because the runtime disposes its layers in sequence. */
  readonly runtimeMs: number
}

/** Never rejects. */
export function settleWithin(work: Promise<unknown>, deadlineMs: number): Promise<void> {
  return new Promise(resolve => {
    const timer = setTimeout(resolve, deadlineMs)
    const done = (): void => {
      clearTimeout(timer)
      resolve()
    }
    work.then(done, done)
  })
}

export type MainResourcePhase = 'ledger-mcp' | 'harness-snapshot' | 'worker' | 'runtime'

/** After `deadline` the close keeps running unobserved. */
export interface MainResourcePhaseReport {
  readonly phase: MainResourcePhase
  readonly outcome: 'confirmed' | 'deadline' | 'failed'
  readonly durationMs: number
  readonly error?: unknown
}

export class MainResourcesUnconfirmed extends Error {
  constructor(readonly phases: ReadonlyArray<MainResourcePhaseReport>) {
    super('Shutdown failed')
  }

  get unconfirmed(): ReadonlyArray<MainResourcePhaseReport> {
    return this.phases.filter(report => report.outcome !== 'confirmed')
  }
}

export const closePhase = Effect.fnUntraced(function* (
  phase: MainResourcePhase,
  close: Effect.Effect<unknown, unknown>,
  budgetMs: number,
): Effect.fn.Return<MainResourcePhaseReport> {
  const started = yield* Clock.currentTimeMillis
  const exit = yield* Effect.exit(Effect.timeoutOption(close, Duration.millis(budgetMs)))
  const durationMs = (yield* Clock.currentTimeMillis) - started
  if (Exit.isFailure(exit)) return { phase, outcome: 'failed', durationMs, error: Cause.squash(exit.cause) }
  return { phase, outcome: Option.isSome(exit.value) ? 'confirmed' : 'deadline', durationMs }
})

/** Both budgets sit inside the 15-second quit ceiling that the e2e harness enforces. */
export const MAIN_RESOURCE_BUDGETS: MainResourceBudgets = { producersMs: 4_000, runtimeMs: 6_000 }

export interface MainResourceStops {
  readonly ledgerMcp: Effect.Effect<unknown, unknown>
  /** Settles to the report of a stop that is already running. */
  readonly harnessSnapshot: Effect.Effect<MainResourcePhaseReport>
  readonly worker: Effect.Effect<unknown, unknown>
  readonly runtime: Effect.Effect<unknown, unknown>
}

/**
 * Producers may publish final events until they have drained, so the runtime closes only after each has settled or
 * run out of budget.
 */
export const closeMainResourcesEffect = Effect.fnUntraced(function* (
  stops: MainResourceStops,
  budgets: MainResourceBudgets = MAIN_RESOURCE_BUDGETS,
): Effect.fn.Return<ReadonlyArray<MainResourcePhaseReport>> {
  const producers = yield* Effect.all(
    [
      closePhase('ledger-mcp', stops.ledgerMcp, budgets.producersMs),
      stops.harnessSnapshot,
      closePhase('worker', stops.worker, budgets.producersMs),
    ],
    { concurrency: 'unbounded' },
  )
  const runtime = yield* closePhase('runtime', stops.runtime, budgets.runtimeMs)
  return [...producers, runtime]
})

const fromPromise = (close: () => Promise<unknown>): Effect.Effect<unknown, unknown> =>
  Effect.tryPromise({ try: () => close(), catch: error => error })

/**
 * Starts when the quit begins, not in the producers phase: on Windows each `taskkill` takes one to three seconds,
 * so the stop can outlast a producer budget.
 */
export function startHarnessSnapshotStop(
  stop: () => Promise<unknown>,
  budgetMs: number,
): Promise<MainResourcePhaseReport> {
  return Effect.runPromise(closePhase('harness-snapshot', fromPromise(stop), budgetMs))
}

export async function closeMainResources(
  closures: MainResourceClosures,
  budgets: MainResourceBudgets = MAIN_RESOURCE_BUDGETS,
): Promise<ReadonlyArray<MainResourcePhaseReport>> {
  const phases = await Effect.runPromise(
    closeMainResourcesEffect(
      {
        ledgerMcp: fromPromise(closures.stopLedgerMcp),
        harnessSnapshot: Effect.promise(() => closures.harnessSnapshot),
        worker: fromPromise(closures.stopWorker),
        runtime: fromPromise(closures.disposeRuntime),
      },
      budgets,
    ),
  )
  if (phases.some(report => report.outcome !== 'confirmed')) throw new MainResourcesUnconfirmed(phases)
  return phases
}

export function shutdownPhaseRecord(
  report: MainResourcePhaseReport,
  codeFor: (error: unknown) => string,
): { readonly level: 'debug' | 'error'; readonly fields: Record<string, unknown> } {
  const base = { op: report.phase, durationMs: report.durationMs }
  switch (report.outcome) {
    case 'confirmed':
      return { level: 'debug', fields: { ...base, outcome: 'success' } }
    case 'deadline':
      return { level: 'error', fields: { ...base, outcome: 'failed', code: 'deadline' } }
    case 'failed':
      return { level: 'error', fields: { ...base, outcome: 'failed', code: codeFor(report.error) } }
  }
}

/** The updater may start an artifact only after every app-owned resource closes. */
export function createQuitCoordinator(options: QuitCoordinatorOptions): {
  requestInstall: (install: () => void) => void
  beforeQuit: (event: { preventDefault: () => void }) => void
} {
  let state: 'running' | 'closing' | 'closed' = 'running'
  let install: (() => void) | null = null
  return {
    requestInstall: next => {
      if (state !== 'running') return
      install = next
      options.quit()
    },
    beforeQuit: event => {
      if (state === 'closed') return
      event.preventDefault()
      if (state === 'closing') return
      state = 'closing'
      options.markQuitting()
      const release = (): void => {
        state = 'closed'
        try {
          options.released?.()
        } catch {
          /* Diagnostics must never hold the quit. */
        }
      }
      void options.cleanup().then(
        () => {
          release()
          if (install) {
            try {
              install()
            } catch {
              options.installFailed()
            }
          } else options.quit()
        },
        () => {
          release()
          if (install) options.installFailed()
          else options.quit()
        },
      )
    },
  }
}
