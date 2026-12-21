import { HarnessMaintenance, type HarnessMaintenanceService } from '@watchtower/core/ports/harness-maintenance'
import type { HarnessSettingsStoreService } from '@watchtower/core/ports/harness-settings'
import { harnessRuntimeKey } from '@watchtower/infrastructure/agent-harnesses/runtime-settings'
import type { HarnessSnapshotService } from '@watchtower/infrastructure/agent-harnesses/snapshot'
import type { CoachHarnessRow } from '@watchtower/shared/schemas/agents'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Fiber from 'effect/Fiber'
import * as FiberHandle from 'effect/FiberHandle'
import * as Option from 'effect/Option'
import * as Semaphore from 'effect/Semaphore'
import * as Stream from 'effect/Stream'

export const watchHarnessSettings = Effect.fn('watchHarnessSettings')(function* <E, R, RPath>(options: {
  readonly settings: HarnessSettingsStoreService
  readonly snapshot: HarnessSnapshotService
  readonly invalidateConnections: Effect.Effect<void>
  readonly reInspectConnections: Effect.Effect<void, E, R>
  readonly refreshPath: Effect.Effect<void, never, RPath>
  readonly publish: (rows: CoachHarnessRow[]) => void
}) {
  const maintenance: (HarnessMaintenanceService & { readonly invalidate?: () => Effect.Effect<void> }) | undefined =
    Option.getOrUndefined(yield* Effect.serviceOption(HarnessMaintenance))
  const gate = yield* Semaphore.make(1)
  const inspections = yield* FiberHandle.make()
  let applied = harnessRuntimeKey(yield* options.settings.get)
  const redetect = Effect.fn('redetectHarnessSettings')(function* () {
    yield* options.invalidateConnections
    yield* FiberHandle.clear(inspections)
    yield* options.snapshot.refresh({ afterInFlight: true })
    yield* options.invalidateConnections
    if (typeof maintenance?.invalidate === 'function') yield* maintenance.invalidate()
    // Publish again after invalidation so consumers always have a fresh catalog.
    const rows = yield* options.snapshot.current()
    yield* Effect.sync(() => options.publish(rows)).pipe(Effect.catchDefect(() => Effect.void))
  })
  const startInspections = FiberHandle.run(inspections, Effect.result(options.reInspectConnections))
  yield* options.settings.changes.pipe(
    Stream.runForEach(() =>
      gate
        .withPermit(
          Effect.gen(function* () {
            const next = harnessRuntimeKey(yield* options.settings.get)
            if (next === applied) return
            yield* redetect()
            applied = next
            yield* startInspections
          }),
        )
        .pipe(Effect.ignore),
    ),
    Effect.forkScoped({ startImmediately: true }),
  )
  return gate
    .withPermit(
      Effect.gen(function* () {
        yield* options.refreshPath
        const next = harnessRuntimeKey(yield* options.settings.get)
        yield* redetect()
        applied = next
        return yield* startInspections
      }),
    )
    .pipe(
      Effect.flatMap(Fiber.await),
      Effect.flatMap(exit => {
        if (Exit.isSuccess(exit)) return Effect.fromResult(exit.value)
        const cause = exit.cause
        return Exit.hasInterrupts(exit) ? Effect.void : Effect.failCause(cause)
      }),
    )
})
