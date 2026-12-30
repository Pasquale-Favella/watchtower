import { SCRATCH_PROJECT_ID } from '@watchtower/core/application/commands/scratch-checkouts'
import type { CheckoutScope } from '@watchtower/shared/schemas/checkout-inspection'
import type { ProjectId, TaskId, WorkspaceCheckoutId } from '@watchtower/shared/schemas/workspace'
import * as Effect from 'effect/Effect'

import { COACH_PROJECT_ID } from './coach-project.js'
import { DIRECTOR_PROJECT_ID } from './director-project.js'
import { WorkspaceHost } from './host.js'

const MANAGED_PROJECT_IDS: ReadonlySet<ProjectId> = new Set([SCRATCH_PROJECT_ID, COACH_PROJECT_ID, DIRECTOR_PROJECT_ID])

export type CheckoutPathFailure = 'not-found' | 'unavailable'

export function guardGitCheckoutPath<R>(
  resolve: (request: CheckoutScope) => Effect.Effect<string, CheckoutPathFailure, R>,
): (request: CheckoutScope) => Effect.Effect<string, CheckoutPathFailure, R> {
  return request => (MANAGED_PROJECT_IDS.has(request.projectId) ? Effect.fail('unavailable') : resolve(request))
}

/** The main checkout when unnamed. Archived records do not resolve. */
export const resolveCheckoutPath = Effect.fnUntraced(function* (request: {
  readonly projectId: ProjectId
  readonly checkoutId?: WorkspaceCheckoutId | undefined
}) {
  const host = yield* WorkspaceHost
  const detail = yield* host.ensureOpen.pipe(
    Effect.andThen(Effect.suspend(() => host.store.getProject(request.projectId))),
    Effect.mapError((): CheckoutPathFailure => 'unavailable'),
  )
  if (!detail || detail.project.archivedAt) return yield* Effect.fail<CheckoutPathFailure>('not-found')
  const checkoutId = request.checkoutId ?? detail.mainCheckout.id
  const checkout = [detail.mainCheckout, ...detail.otherCheckouts].find(
    item => item.id === checkoutId && !item.archivedAt,
  )
  if (!checkout) return yield* Effect.fail<CheckoutPathFailure>('not-found')
  return checkout.path
})

/** The requested checkout during the first submission, then the latest Run's. */
export const resolveTaskCheckoutPath = Effect.fnUntraced(function* (
  taskId: TaskId,
  requestedCheckoutId?: WorkspaceCheckoutId,
) {
  const host = yield* WorkspaceHost
  const detail = yield* host.ensureOpen.pipe(
    Effect.andThen(Effect.suspend(() => host.store.readTaskDetail(taskId, { limit: 1 }))),
    Effect.mapError((): CheckoutPathFailure => 'unavailable'),
  )
  if (!detail || detail.task.archivedAt) return yield* Effect.fail<CheckoutPathFailure>('not-found')
  let checkoutId = requestedCheckoutId
  if (!checkoutId) {
    const snapshot = yield* host.store
      .readTaskSnapshot(taskId, 1)
      .pipe(Effect.mapError((): CheckoutPathFailure => 'unavailable'))
    const lastRun = snapshot.runs[0]
    checkoutId = snapshot.runContexts?.find(context => context.runId === lastRun?.id)?.checkoutId
  }
  return yield* resolveCheckoutPath({ projectId: detail.task.projectId, ...(checkoutId ? { checkoutId } : {}) })
})
