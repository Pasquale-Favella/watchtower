import type { CheckoutScope } from '@watchtower/shared/schemas/checkout-inspection'
import * as Atom from 'effect/reactivity/Atom'
import type * as AtomRegistry from 'effect/reactivity/AtomRegistry'

import { runIsolatedCommand } from '@/renderer/platform/atoms/rpc-command.js'

/** `number: null` targets the checkout itself (create). */
export interface PullRequestWriteTarget extends Pick<CheckoutScope, 'projectId' | 'checkoutId'> {
  readonly number: number | null
}

export function pullRequestWriteKey(target: PullRequestWriteTarget): string {
  return JSON.stringify([target.projectId, target.checkoutId ?? null, target.number])
}

/** Keyed by `pullRequestWriteKey`. */
export const pullRequestWritesInFlightAtom = Atom.family((key: string) =>
  Atom.keepAlive(Atom.make(0)).pipe(Atom.withLabel(`pull-request-writes-in-flight:${key}`)),
)

/** Single-use atom per write, so concurrent writes never resolve with each other's result. */
export function runPullRequestWrite<Arg, Success, Failure>(
  registry: AtomRegistry.AtomRegistry,
  target: PullRequestWriteTarget,
  create: () => Atom.AtomResultFn<Arg, Success, Failure>,
  arg: Arg,
): Promise<Success> {
  const inFlight = pullRequestWritesInFlightAtom(pullRequestWriteKey(target))
  registry.update(inFlight, count => count + 1)
  return runIsolatedCommand(registry, create, arg).finally(() => {
    registry.update(inFlight, count => count - 1)
  })
}
