import { findProjectCheckout, SCRATCH_PROJECT_ID } from '@watchtower/core/application/commands/scratch-checkouts'
import { TerminalRpcError, terminalRpcMessages } from '@watchtower/shared/rpc/terminal'
import type { CheckoutScope } from '@watchtower/shared/schemas/checkout-inspection'
import { isHiddenProject, type TaskId, type WorkspaceCheckoutId } from '@watchtower/shared/schemas/workspace'
import * as Effect from 'effect/Effect'

import { type CheckoutPathFailure, guardGitCheckoutPath, resolveTaskCheckoutPath } from './checkout-paths.js'
import { WorkspaceHost } from './host.js'

/**
 * The main checkout when unnamed. Archived Projects and checkouts do not resolve. `directory` marks
 * a plain folder where Git must not run.
 */
export const resolveRegisteredCheckout = Effect.fnUntraced(function* (request: CheckoutScope) {
  const host = yield* WorkspaceHost
  const detail = yield* host.ensureOpen.pipe(
    Effect.andThen(Effect.suspend(() => host.store.getProject(request.projectId, { checkoutId: request.checkoutId }))),
    Effect.mapError((error): CheckoutPathFailure => (error.code === 'not-found' ? 'not-found' : 'unavailable')),
  )
  const checkout = findProjectCheckout(detail, request.checkoutId ?? detail.mainCheckout.id)
  if (!checkout || detail.project.archivedAt) return yield* Effect.fail<CheckoutPathFailure>('not-found')
  return {
    path: checkout.path,
    directory: checkout.kind === 'directory' || isHiddenProject(detail.project) || detail.project.isScratch === true,
  }
})

export const resolveRegisteredCheckoutPath = (request: CheckoutScope) =>
  resolveRegisteredCheckout(request).pipe(Effect.map(checkout => checkout.path))

/** Coach, Director and No project never resolve: Git does not run there. */
export const resolveGitCheckoutPath = guardGitCheckoutPath(resolveRegisteredCheckoutPath)

/** A No project Task uses the folder of its latest Run or draft. */
export const resolveWorkspaceTerminalTaskCwd = Effect.fnUntraced(function* (
  taskId: TaskId,
  requestedCheckoutId?: WorkspaceCheckoutId,
) {
  const host = yield* WorkspaceHost
  yield* host.ensureOpen
  const snapshot = yield* host.store.readTaskSnapshot(taskId, 1)
  if (snapshot.task.projectId !== SCRATCH_PROJECT_ID) return yield* resolveTaskCheckoutPath(taskId, requestedCheckoutId)
  if (snapshot.task.status === 'archived') return yield* Effect.fail('unavailable' as const)
  const latest = snapshot.runContexts?.[0]?.checkoutId
  const checkoutId =
    latest ?? (yield* host.store.readTaskDetail(taskId, { limit: 1 })).conversations[0]?.inheritedCheckoutId
  // An unsent scratch draft uses the root; its Task will get a folder of its own.
  if (!checkoutId && requestedCheckoutId)
    return yield* new TerminalRpcError({ code: 'conflict', message: terminalRpcMessages.conflict })
  if (!checkoutId) return yield* Effect.fail('unavailable' as const)
  return yield* resolveRegisteredCheckoutPath({ projectId: SCRATCH_PROJECT_ID, checkoutId })
})
