import { isLedgerUnavailableStatus, type LedgerStatus } from '@watchtower/shared/schemas/ledger-status'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as Atom from 'effect/reactivity/Atom'
import * as Reactivity from 'effect/reactivity/Reactivity'

import { scanStateAtom } from '@/renderer/platform/atoms/scan-atoms.js'
import { ApplicationClient, ApplicationProtocolLayer } from '@/renderer/platform/lib/application-rpc.js'
import { type RoleConnectionReadiness, runRoleLifecycle } from '@/renderer/platform/lib/rpc-events.js'
import { runtime } from '@/renderer/platform/renderer-runtime.js'

export const ledgerStatusAtom = Atom.keepAlive(Atom.make<LedgerStatus | null>(null))
export const ledgerStatusReadinessAtom = Atom.keepAlive(Atom.make<RoleConnectionReadiness>('inactive'))

const ledgerRuntime = runtime(get => Layer.merge(get(ApplicationClient.runtime.layer), ApplicationProtocolLayer))

/** When the ledger comes back from damaged or rebuilding, every ledger read reloads. */
export const ledgerStatusSubscriptionAtom = ledgerRuntime.atom(get =>
  runRoleLifecycle(get, {
    readinessAtom: ledgerStatusReadinessAtom,
    events: () => Effect.map(ApplicationClient, rpc => rpc('ledger:status', undefined)),
    apply: (status, _cursor, registry) =>
      Effect.suspend(() => {
        const previous = registry.get(ledgerStatusAtom)
        registry.set(ledgerStatusAtom, status)
        const recovered = status._tag === 'ready' && previous !== null && isLedgerUnavailableStatus(previous)
        return recovered ? Effect.as(Reactivity.invalidate(['ledger', 'pricing']), true) : Effect.succeed(true)
      }),
  }),
)

/**
 * True from the outage until the scan after a rebuild hydrates the ledger, so a rebuild never drops the window back to
 * the splash.
 */
export const ledgerOutageHoldsShellAtom = Atom.keepAlive(
  Atom.make(get => {
    const status = get(ledgerStatusAtom)
    const unavailable = status !== null && isLedgerUnavailableStatus(status)
    const held = Option.getOrElse(get.self<boolean>(), () => false)
    return !get(scanStateAtom).hydrated && (unavailable || held)
  }),
)

export const rebuildLedgerAtom = Atom.keepAlive(
  ledgerRuntime.fn<undefined>()(() => Effect.flatMap(ApplicationClient, rpc => rpc('ledger:rebuild', undefined))),
)

export const revealLedgerAtom = Atom.keepAlive(
  ledgerRuntime.fn<undefined>()(() => Effect.flatMap(ApplicationClient, rpc => rpc('ledger:reveal', undefined))),
)
