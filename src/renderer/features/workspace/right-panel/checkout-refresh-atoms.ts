import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as Atom from 'effect/reactivity/Atom'
import type * as AtomRegistry from 'effect/reactivity/AtomRegistry'
import * as Reactivity from 'effect/reactivity/Reactivity'
import * as Stream from 'effect/Stream'

import { runtime } from '@/renderer/platform/renderer-runtime.js'
import type { CheckoutScope } from '@/shared/schemas/checkout-inspection.js'

import { workspaceProjectionAtom } from '../workspace-atoms.js'
import { windowFocusEvents } from '../window-focus-events.js'

/** Reactivity key shared by every checkout's inspection reads: window focus refreshes them all. */
export const CHECKOUT_INSPECTION_KEY = 'checkout-inspection'

type CheckoutKeyParts = readonly [typeof CHECKOUT_INSPECTION_KEY, CheckoutScope['projectId'], string | null]

/** The reactivity key of one checkout's inspection reads (diff, files, Git status). */
export function checkoutInspectionKey(scope: CheckoutScope): string {
  return JSON.stringify([CHECKOUT_INSPECTION_KEY, scope.projectId, scope.checkoutId ?? null] satisfies CheckoutKeyParts)
}

export function parseCheckoutInspectionKey(key: string): CheckoutScope {
  const [, projectId, checkoutId] = JSON.parse(key) as CheckoutKeyParts
  return checkoutId ? { projectId, checkoutId: checkoutId as NonNullable<CheckoutScope['checkoutId']> } : { projectId }
}

/** Inspection reads wait this long after a burst of focus events or Run changes before they refresh. */
const SETTLE_DELAY = Duration.millis(250)

export interface CheckoutRefreshSources {
  /** One element per window focus. */
  readonly windowFocus: Stream.Stream<unknown>
  /** A value that changes whenever one of the Task's Runs changes status. */
  readonly taskRuns: (taskId: string) => Atom.Atom<string>
  readonly settleDelay: Duration.Input
}

/** Counts refreshes of its own node: 0 on the first read, one more after each refresh. */
function nextRevision(get: Atom.AtomContext): number {
  return Option.match(get.self<number>(), { onNone: () => 0, onSome: revision => revision + 1 })
}

/**
 * Checkout inspection reads refresh through Reactivity keys: a write, a Run settling, a saved file or window focus
 * invalidates a checkout's key, and each reader follows that checkout's revision.
 */
export function createCheckoutRefreshAtoms(factory: Atom.RuntimeFactory, sources: CheckoutRefreshSources) {
  const refreshRuntime = factory(Layer.empty)

  /** The checkout's inspection revision; it moves whenever its key or the shared key is invalidated. */
  const checkoutRevisionAtom = Atom.family((checkoutKey: string) =>
    factory.withReactivity([CHECKOUT_INSPECTION_KEY, checkoutKey])(Atom.readable(nextRevision)),
  )

  /** Invalidates one key: a checkout's key, or the shared key for every checkout. */
  const refreshCheckoutAtom = refreshRuntime.fn<string>()(key => Reactivity.invalidate([key]))

  /** While mounted, each window focus refreshes every checkout's inspection reads once the focus burst settles. */
  const checkoutFocusRefreshAtom = refreshRuntime.atom(
    Stream.runForEach(sources.windowFocus.pipe(Stream.debounce(sources.settleDelay)), () =>
      Reactivity.invalidate([CHECKOUT_INSPECTION_KEY]),
    ),
  )

  /** While mounted, refreshes one checkout after the Task's Runs change status, so finished Runs show their changes. */
  const checkoutRunRefreshAtom = Atom.family((key: string) => {
    const [taskId, checkoutKey] = JSON.parse(key) as readonly [string, string]
    return refreshRuntime.atom(get =>
      get.stream(sources.taskRuns(taskId)).pipe(
        Stream.changes,
        Stream.drop(1),
        Stream.debounce(sources.settleDelay),
        Stream.runForEach(() => Reactivity.invalidate([checkoutKey])),
      ),
    )
  })

  return { checkoutRevisionAtom, refreshCheckoutAtom, checkoutFocusRefreshAtom, checkoutRunRefreshAtom }
}

/** Every Run of the Task with its status, from the window's event projection. */
const taskRunsAtom = Atom.family((taskId: string) =>
  Atom.readable(get =>
    Object.values(get(workspaceProjectionAtom).tasks[taskId]?.runs ?? {})
      .map(run => `${run.runId}:${run.status}`)
      .sort()
      .join(','),
  ),
)

export const { checkoutRevisionAtom, refreshCheckoutAtom, checkoutFocusRefreshAtom, checkoutRunRefreshAtom } =
  createCheckoutRefreshAtoms(runtime, {
    windowFocus: windowFocusEvents,
    taskRuns: taskRunsAtom,
    settleDelay: SETTLE_DELAY,
  })

export const checkoutRunRefreshKey = (taskId: string, scope: CheckoutScope): string =>
  JSON.stringify([taskId, checkoutInspectionKey(scope)])

/** Refreshes a checkout from outside a hook (a confirmed file write); the command runs synchronously. */
export function refreshCheckout(registry: AtomRegistry.AtomRegistry, scope: CheckoutScope): void {
  const release = registry.mount(refreshCheckoutAtom)
  registry.set(refreshCheckoutAtom, checkoutInspectionKey(scope))
  release()
}

/** Runs a checkout change and refreshes the checkout once it succeeds. */
export const runCheckoutCommand = <A, E, R>(scope: CheckoutScope, command: Effect.Effect<A, E, R>) =>
  Reactivity.mutation(command, [checkoutInspectionKey(scope)])
