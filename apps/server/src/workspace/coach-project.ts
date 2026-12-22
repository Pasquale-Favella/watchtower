import { CheckoutResolver } from '@watchtower/core/ports/checkout-resolver'
import type { WorkspaceStore } from '@watchtower/core/ports/workspace-store'
import { projectIdSchema, workspaceCheckoutIdSchema } from '@watchtower/shared/schemas/workspace'
import { WorkspaceStoreError } from '@watchtower/shared/schemas/workspace-store'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as FileSystem from 'effect/FileSystem'

export const COACH_PROJECT_ID = projectIdSchema.make('workspace-coach-project')
export const COACH_CHECKOUT_ID = workspaceCheckoutIdSchema.make('workspace-coach-checkout')

/**
 * Never runs Git: the folder is a plain directory checkout even inside a repository. A Git-backed
 * record from an older install is accepted as it is.
 */
export const ensureCoachProject = Effect.fn('ensureCoachProject')(function* (
  store: WorkspaceStore['Service'],
  directory: string,
) {
  const fs = yield* FileSystem.FileSystem
  const resolver = yield* CheckoutResolver
  const existing = yield* store
    .getProject(COACH_PROJECT_ID)
    .pipe(Effect.catch(error => (error.code === 'not-found' ? Effect.succeed(null) : Effect.fail(error))))
  const invalidIdentity = new WorkspaceStoreError({
    code: 'membership-conflict',
    message: 'Chat checkout identity is invalid.',
  })
  if (existing && (!existing.project.isCoach || existing.mainCheckout.id !== COACH_CHECKOUT_ID))
    return yield* invalidIdentity
  yield* fs.makeDirectory(directory, { recursive: true })
  // Directory mode canonicalizes without invoking Git.
  const root = (yield* resolver.resolve(directory, 'directory')).canonicalPath
  if (existing) {
    if (existing.mainCheckout.path !== root) return yield* invalidIdentity
    return {
      commandId: `internal:registerProject:${COACH_PROJECT_ID}`,
      project: existing.project,
      mainCheckout: existing.mainCheckout,
      replayed: true,
      reused: true,
    }
  }
  const at = DateTime.formatIso(yield* DateTime.now)
  return yield* store.registerProject({
    project: { id: COACH_PROJECT_ID, name: 'Coach', isCoach: true, createdAt: at, updatedAt: at },
    mainCheckout: { id: COACH_CHECKOUT_ID, kind: 'directory', path: root, createdAt: at },
  })
})

/** Call once at startup, before the first Workspace request. */
export const sweepCoachChats = (store: WorkspaceStore['Service']) => store.sweepCoachChats()
