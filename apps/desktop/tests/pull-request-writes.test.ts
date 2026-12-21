import type { ProjectId } from '@watchtower/shared/schemas/workspace'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Atom from 'effect/reactivity/Atom'
import * as AtomRegistry from 'effect/reactivity/AtomRegistry'

import {
  pullRequestWriteKey,
  pullRequestWritesInFlightAtom,
  type PullRequestWriteTarget,
  runPullRequestWrite,
} from '@/renderer/features/workspace/pull-requests/pull-request-writes.js'

const projectId = 'project-1' as ProjectId
const first: PullRequestWriteTarget = { projectId, number: 1 }
const second: PullRequestWriteTarget = { projectId, number: 2 }
const create: PullRequestWriteTarget = { projectId, number: null }

const gated = () => Atom.fn((gate: Deferred.Deferred<string>) => Deferred.await(gate))

const registryScoped = Effect.acquireRelease(
  Effect.sync(() => AtomRegistry.make()),
  registry => Effect.sync(() => registry.dispose()),
)

describe('pull request writes', () => {
  it.effect('counts a write only against its own pull request, not the others of the checkout', () =>
    Effect.gen(function* () {
      const registry = yield* registryScoped
      const inFlight = (target: PullRequestWriteTarget) =>
        registry.get(pullRequestWritesInFlightAtom(pullRequestWriteKey(target)))
      const gate = yield* Deferred.make<string>()

      const write = runPullRequestWrite(registry, first, gated, gate)
      expect([inFlight(first), inFlight(second), inFlight(create)]).toEqual([1, 0, 0])

      yield* Deferred.succeed(gate, 'done')
      expect(yield* Effect.promise(() => write)).toBe('done')
      expect(inFlight(first)).toBe(0)
    }),
  )

  it.effect('keys a target by its checkout and number, ignoring other scope fields', () =>
    Effect.sync(() => {
      expect(pullRequestWriteKey({ projectId, checkoutId: undefined, number: 3 })).toBe(
        pullRequestWriteKey({ projectId, number: 3 }),
      )
      expect(pullRequestWriteKey({ projectId, number: 3 })).not.toBe(pullRequestWriteKey({ projectId, number: null }))
    }),
  )

  it.effect('releases the count when the write fails', () =>
    Effect.gen(function* () {
      const registry = yield* registryScoped
      const failing = () => Atom.fn((reason: string) => Effect.fail(new Error(reason)))
      const outcome = yield* Effect.promise(() =>
        runPullRequestWrite(registry, second, failing, 'rejected').then(
          () => 'resolved',
          () => 'rejected',
        ),
      )
      expect(outcome).toBe('rejected')
      expect(registry.get(pullRequestWritesInFlightAtom(pullRequestWriteKey(second)))).toBe(0)
    }),
  )
})
