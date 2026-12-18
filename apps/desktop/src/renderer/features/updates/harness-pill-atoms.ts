import type { HarnessKind } from '@watchtower/shared/schemas/harness-settings'
import * as Atom from 'effect/reactivity/Atom'
import type * as AtomRegistry from 'effect/reactivity/AtomRegistry'

export interface HarnessPillState {
  /** Results that finished before this time (ms since epoch) are stale and stay hidden. */
  readonly visibleAfter: number
  readonly dismissedKeys: ReadonlySet<string>
}

/** Per-window pill state: starts at renderer launch so earlier results never reappear. */
export const harnessPillStateAtom = Atom.keepAlive(
  Atom.make<HarnessPillState>({ visibleAfter: Date.now(), dismissedKeys: new Set<string>() }),
)

export const dismissHarnessPillAtom = Atom.writable(
  get => get(harnessPillStateAtom),
  (context, keys: readonly string[]) => {
    if (keys.length === 0) return
    const current = context.get(harnessPillStateAtom)
    context.set(harnessPillStateAtom, { ...current, dismissedKeys: new Set([...current.dismissedKeys, ...keys]) })
  },
)

/** The Harness Settings > Providers should open on; consumed by the Providers pane (null = no request). */
export const providersFocusAtom = Atom.keepAlive(Atom.make<HarnessKind | null>(null))

/** Hands a pending Providers focus to `select` and clears it, so the same request is never applied twice. */
export function consumeProvidersFocus(
  registry: AtomRegistry.AtomRegistry,
  select: (kind: HarnessKind) => void,
): boolean {
  const kind = registry.get(providersFocusAtom)
  if (kind === null) return false
  registry.set(providersFocusAtom, null)
  select(kind)
  return true
}
