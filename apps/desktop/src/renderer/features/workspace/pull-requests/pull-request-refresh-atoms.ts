import type { CheckoutScope } from '@watchtower/shared/schemas/checkout-inspection'
import * as Layer from 'effect/Layer'
import * as Atom from 'effect/reactivity/Atom'
import * as Reactivity from 'effect/reactivity/Reactivity'
import * as Stream from 'effect/Stream'

import { runtime } from '@/renderer/platform/renderer-runtime.js'

import { windowFocusEvents } from '../window-focus-events.js'

/** Shared by every pull request read. */
export const PULL_REQUESTS_KEY = 'pull-requests'

/** Covers list, details, checks, threads and diffs of one checkout. */
export function pullRequestsKey(scope: Pick<CheckoutScope, 'projectId' | 'checkoutId'>): string {
  return JSON.stringify([PULL_REQUESTS_KEY, scope.projectId, scope.checkoutId ?? null])
}

/** The forge changes without telling the app, so a visible view polls. */
const POLL_INTERVAL = '30 seconds'

export interface PullRequestRefreshSources {
  /** The first tick comes one interval after the view becomes visible. */
  readonly ticks: Stream.Stream<unknown>
  readonly windowFocus: Stream.Stream<unknown>
  /** Polls and focus events are skipped while the window is hidden. */
  readonly documentVisible: () => boolean
}

export function createPullRequestRefreshAtoms(factory: Atom.RuntimeFactory, sources: PullRequestRefreshSources) {
  const refreshRuntime = factory(Layer.empty)

  const refreshPullRequestsAtom = refreshRuntime.fn<string>()(key => Reactivity.invalidate([key]))

  /** While mounted, refreshes on every poll and window focus, unless the window is hidden. */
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
