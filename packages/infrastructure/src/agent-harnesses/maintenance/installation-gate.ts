import { HarnessInstallationGate, type HarnessSessionAdmission } from '@watchtower/core/ports/harness-maintenance'
import type { HarnessKind } from '@watchtower/shared/schemas/harness-settings'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Semaphore from 'effect/Semaphore'

// Sessions share `room`; an update takes every room permit, so it waits for them to drain. A semaphore
// lets a small request overtake a waiting large one, so the update first holds `turnstile`, which new
// sessions pass through, and they queue behind it.
interface KindGate {
  readonly turnstile: Semaphore.Semaphore
  readonly room: Semaphore.Semaphore
  readonly admissions: Set<HarnessSessionAdmission>
}

const ROOM_PERMITS = Number.MAX_SAFE_INTEGER

// A fork can inherit an admission, but only while the session that provided it is still active.
const Admissions = Context.Reference<ReadonlyMap<KindGate, HarnessSessionAdmission>>(
  'watchtower/HarnessInstallationGate/Admissions',
  { defaultValue: () => new Map() },
)

export function makeHarnessInstallationGate(): HarnessInstallationGate['Service'] {
  const gates = new Map<HarnessKind, KindGate>()
  const gateFor = (kind: HarnessKind) =>
    Effect.sync(() => {
      const existing = gates.get(kind)
      if (existing) return existing
      const gate: KindGate = {
        turnstile: Semaphore.makeUnsafe(1),
        room: Semaphore.makeUnsafe(ROOM_PERMITS),
        admissions: new Set(),
      }
      gates.set(kind, gate)
      return gate
    })
  return HarnessInstallationGate.of({
    withSession: (kind, session, parentAdmission) =>
      Effect.gen(function* () {
        const gate = yield* gateFor(kind)
        const inherited = yield* Admissions
        const parent = parentAdmission ?? inherited.get(gate)
        const admission: HarnessSessionAdmission = Symbol()
        const runSession = Effect.sync(() => gate.admissions.add(admission)).pipe(
          Effect.andThen(Effect.suspend(() => (typeof session === 'function' ? session(admission) : session))),
          Effect.provideService(Admissions, new Map(inherited).set(gate, admission)),
          Effect.ensuring(Effect.sync(() => gate.admissions.delete(admission))),
        )
        return yield* Effect.uninterruptibleMask(restore => {
          let admitted = false
          const enterRoom = Effect.map(gate.room.takeIfAvailable(1), acquired => {
            admitted = acquired
            return acquired
          })
          return Effect.gen(function* () {
            if (parent !== undefined && gate.admissions.has(parent) && (yield* enterRoom)) {
              // The parent may have exited while this fiber acquired its own permit.
              if (gate.admissions.has(parent)) return yield* restore(runSession)
              yield* gate.room.release(1)
              admitted = false
            }
            yield* restore(gate.turnstile.withPermit(Effect.uninterruptible(enterRoom)))
            return yield* restore(runSession)
          }).pipe(Effect.ensuring(Effect.suspend(() => (admitted ? gate.room.release(1) : Effect.void))))
        })
      }),
    exclusive: (kind, effect) =>
      Effect.flatMap(gateFor(kind), gate => gate.turnstile.withPermits(1)(gate.room.withPermits(ROOM_PERMITS)(effect))),
  })
}

export const harnessInstallationGateLayer: Layer.Layer<HarnessInstallationGate> = Layer.sync(
  HarnessInstallationGate,
  makeHarnessInstallationGate,
)
