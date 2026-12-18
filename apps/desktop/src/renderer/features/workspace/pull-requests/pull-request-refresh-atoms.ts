import type { CheckoutScope } from '@watchtower/shared/schemas/checkout-inspection'
import * as Layer from 'effect/Layer'
import * as Atom from 'effect/reactivity/Atom'
import * as Reactivity from 'effect/reactivity/Reactivity'
import * as Stream from 'effect/Stream'

import { runtime } from '@/renderer/platform/renderer-runtime.js'

import { windowFocusEvents } from '../window-focus-events.js'

/** Reactivity key shared by every pull request read. */
export const PULL_REQUESTS_KEY = 'pull-requests'

/** The reactivity key of one checkout's pull request reads: its list, details, checks, threads and diffs. */
export function pullRequestsKey(scope: Pick<CheckoutScope, 'projectId' | 'checkoutId'>): string {
  return JSON.stringify([PULL_REQUESTS_KEY, scope.projectId, scope.checkoutId ?? null])
}

/** The forge changes without telling the app, so a visible pull request view polls. */
const POLL_INTERVAL = '30 seconds'

export interface PullRequestRefreshSources {
  /** One element per poll; the first comes one interval after the view becomes visible. */
  readonly ticks: Stream.Stream<unknown>
  /** One element per window focus. */
  readonly windowFocus: Stream.Stream<unknown>
  /** False while the window is hidden, when polls and focus events are skipped. */
  readonly documentVisible: () => boolean
}

export function createPullRequestRefreshAtoms(factory: Atom.RuntimeFactory, sources: PullRequestRefreshSources) {
  const refreshRuntime = factory(Layer.empty)

  /** Refreshes every pull request read of one key. */
  const refreshPullRequestsAtom = refreshRuntime.fn<string>()(key => Reactivity.invalidate([key]))

  /** While mounted, refreshes the key on every poll and window focus, unless the window is hidden. */
  const pullRequestPollAtom = Atom.family((key: string) =>
    refreshRuntime.atom(
      Stream.merge(sources.ticks, sources.windowFocus).pipe(
        Stream.filter(() => sources.documentVisible()),
        Stream.runForEach(() => Reactivity.invalidate([key])),
      ),
    ),
  )

  return { refreshPullRequestsAtom, pullRequestPollAtom }
}

export const { refreshPullRequestsAtom, pullRequestPollAtom } = createPullRequestRefreshAtoms(runtime, {
  ticks: Stream.tick(POLL_INTERVAL).pipe(Stream.drop(1)),
  windowFocus: windowFocusEvents,
  documentVisible: () => typeof document === 'undefined' || document.visibilityState !== 'hidden',
})
