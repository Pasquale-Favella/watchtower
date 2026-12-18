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
  /** Called once the cleanup settled, right before the quit (or the install) is handed back to Electron. */
  readonly released?: () => void
}

export interface MainResourceClosures {
  /** The app-owned ledger MCP endpoint (Coach's attachment). */
  readonly stopLedgerMcp: () => Promise<unknown>
  /** The harness snapshot's stop, started by {@link startHarnessSnapshotStop} when the quit began. */
  readonly harnessSnapshot: Promise<MainResourcePhaseReport>
  readonly stopWorker: () => Promise<unknown>
  readonly disposeRuntime: () => Promise<unknown>
}

export interface MainResourceBudgets {
  /** Producers (ledger MCP, data worker) run in parallel; each may take up to this long to stop. */
  readonly producersMs: number
  /** The runtime disposes its layers in sequence, so it gets one budget for the whole chain. */
  readonly runtimeMs: number
}

/** Resolves once the work settles or the deadline passes, whichever comes first. Never rejects. */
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

/** The owned resources the quit sequence closes, as the operational log names them. */
export type MainResourcePhase = 'ledger-mcp' | 'harness-snapshot' | 'worker' | 'runtime'

/**
 * How one phase ended: `confirmed` once its close settled, `deadline` when the budget ran out first (the close keeps
 * running unobserved), `failed` when the close failed inside the budget.
 */
export interface MainResourcePhaseReport {
  readonly phase: MainResourcePhase
  readonly outcome: 'confirmed' | 'deadline' | 'failed'
  /** Milliseconds from the phase's start until it settled or its deadline passed. */
  readonly durationMs: number
  /** The failure of a `failed` phase. */
  readonly error?: unknown
}

/** Rejection of {@link closeMainResources}: at least one phase did not confirm, and every phase's report. */
export class MainResourcesUnconfirmed extends Error {
  constructor(readonly phases: ReadonlyArray<MainResourcePhaseReport>) {
    super('Shutdown failed')
  }

  /** The phases that did not confirm, in quit order. */
  get unconfirmed(): ReadonlyArray<MainResourcePhaseReport> {
    return this.phases.filter(report => report.outcome !== 'confirmed')
  }
}

/** Runs one phase's close under its budget on the Effect Clock and reports how it ended. Never fails. */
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
  /** Settles to the report of a stop that is already running (see {@link startHarnessSnapshotStop}). */
  readonly harnessSnapshot: Effect.Effect<MainResourcePhaseReport>
  readonly worker: Effect.Effect<unknown, unknown>
  readonly runtime: Effect.Effect<unknown, unknown>
}

/**
 * Producers may publish their final events until they have drained, so the runtime closes only after every producer
 * settled or ran out of budget. Returns every phase's report; a phase that overran its budget is `deadline`.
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
 * Starts stopping the harness snapshot when the quit begins, beside the renderer drain, rather than in the producers
 * phase. An interrupted probe tears down its ACP child and its auth-status child side by side, each kill bounded (on
 * Windows each `taskkill` takes one to three seconds), so the stop can still outlast a producer budget; the steps before
 * the producers phase give it that time without lengthening the quit's worst case.
 */
export function startHarnessSnapshotStop(
  stop: () => Promise<unknown>,
  budgetMs: number,
): Promise<MainResourcePhaseReport> {
  return Effect.runPromise(closePhase('harness-snapshot', fromPromise(stop), budgetMs))
}

/** Resolves with every phase's report; rejects with {@link MainResourcesUnconfirmed} when any phase did not confirm. */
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

/** One operational record per phase: an unconfirmed phase is an error naming its budget overrun or failure code. */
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
          /* diagnostics must never hold the quit */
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
