import { CheckoutResolver } from '@watchtower/core/ports/checkout-resolver'
import type { WorkspaceStore } from '@watchtower/core/ports/workspace-store'
import type { ProjectId, WorkspaceCheckoutId } from '@watchtower/shared/schemas/workspace'
import { WorkspaceStoreError } from '@watchtower/shared/schemas/workspace-store'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as FileSystem from 'effect/FileSystem'

/**
 * Registers a hidden Project in a folder Watchtower owns. Never runs Git: the folder is a plain
 * directory checkout even inside a repository. A Git-backed record from an older install is
 * accepted as it is.
 */
export const managedDirectoryProject = (identity: {
  readonly projectId: ProjectId
  readonly checkoutId: WorkspaceCheckoutId
  readonly name: string
  readonly flag: 'isCoach' | 'isDirector'
}) =>
  Effect.fn('ensureManagedDirectoryProject')(function* (store: WorkspaceStore['Service'], directory: string) {
    const { projectId, checkoutId, name, flag } = identity
    const fs = yield* FileSystem.FileSystem
    const resolver = yield* CheckoutResolver
    const existing = yield* store
      .getProject(projectId)
      .pipe(Effect.catch(error => (error.code === 'not-found' ? Effect.succeed(null) : Effect.fail(error))))
    const invalidIdentity = new WorkspaceStoreError({
      code: 'membership-conflict',
      message: 'Chat checkout identity is invalid.',
    })
    if (existing && (!existing.project[flag] || existing.mainCheckout.id !== checkoutId)) return yield* invalidIdentity
    yield* fs.makeDirectory(directory, { recursive: true })
    // Directory mode canonicalizes without invoking Git.
    const root = (yield* resolver.resolve(directory, 'directory')).canonicalPath
    if (existing) {
      if (existing.mainCheckout.path !== root) return yield* invalidIdentity
      return {
        commandId: `internal:registerProject:${projectId}`,
        project: existing.project,
        mainCheckout: existing.mainCheckout,
        replayed: true,
        reused: true,
      }
    }
    const at = DateTime.formatIso(yield* DateTime.now)
    return yield* store.registerProject({
      project: { id: projectId, name, [flag]: true, createdAt: at, updatedAt: at },
      mainCheckout: { id: checkoutId, kind: 'directory', path: root, createdAt: at },
    })
  })
