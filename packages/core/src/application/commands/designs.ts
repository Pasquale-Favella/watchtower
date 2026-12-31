import type { DesignChange } from '@watchtower/shared/rpc/design'
import {
  type DesignAuthor,
  type DesignDetail,
  type DesignId,
  designIdSchema,
  type DesignOperation,
  designPageIdSchema,
  type DesignScreen,
  type DesignScreenId,
  type DesignScreenVersion,
  type DesignScreenVersionRef,
  type DesignSummary,
  type SaveDesignThumbnail,
} from '@watchtower/shared/schemas/design'
import type {
  DesignComponentContent,
  DesignComponentRef,
  DesignLibrary,
  DesignLibraryOperation,
  DesignLibraryUse,
} from '@watchtower/shared/schemas/design-library'
import type { ProjectId } from '@watchtower/shared/schemas/workspace'
import type { WorkspaceStoreError } from '@watchtower/shared/schemas/workspace-store'
import * as Context from 'effect/Context'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as PubSub from 'effect/PubSub'
import * as Stream from 'effect/Stream'

import { IdGenerator } from '../../ports/id-generator.js'
import { WorkspaceStore } from '../../ports/workspace-store.js'

export class WorkspaceDesigns extends Context.Service<
  WorkspaceDesigns,
  {
    readonly list: (projectId: ProjectId) => Effect.Effect<readonly DesignSummary[], WorkspaceStoreError>
    readonly read: (designId: DesignId) => Effect.Effect<DesignDetail, WorkspaceStoreError>
    readonly create: (request: {
      readonly projectId: ProjectId
      readonly name: string
    }) => Effect.Effect<DesignDetail, WorkspaceStoreError>
    readonly apply: (request: {
      readonly designId: DesignId
      readonly author: DesignAuthor
      readonly operations: readonly DesignOperation[]
    }) => Effect.Effect<DesignDetail, WorkspaceStoreError>
    readonly remove: (designId: DesignId) => Effect.Effect<void, WorkspaceStoreError>
    readonly versions: (screenId: DesignScreenId) => Effect.Effect<readonly DesignScreenVersion[], WorkspaceStoreError>
    readonly html: (ref: DesignScreenVersionRef) => Effect.Effect<string, WorkspaceStoreError>
    readonly missingThumbnails: (designId: DesignId) => Effect.Effect<readonly DesignScreen[], WorkspaceStoreError>
    readonly saveThumbnail: (thumbnail: SaveDesignThumbnail) => Effect.Effect<void, WorkspaceStoreError>
    /** Base64 JPEG. */
    readonly thumbnail: (ref: DesignScreenVersionRef) => Effect.Effect<string, WorkspaceStoreError>
    readonly library: (projectId: ProjectId) => Effect.Effect<DesignLibrary, WorkspaceStoreError>
    readonly libraryUses: (projectId: ProjectId) => Effect.Effect<readonly DesignLibraryUse[], WorkspaceStoreError>
    readonly component: (ref: DesignComponentRef) => Effect.Effect<DesignComponentContent, WorkspaceStoreError>
    readonly applyLibrary: (request: {
      readonly projectId: ProjectId
      readonly author: DesignAuthor
      readonly operations: readonly DesignLibraryOperation[]
    }) => Effect.Effect<DesignLibrary, WorkspaceStoreError>
    /** Tells readers to read the design again. */
    readonly announce: (designId: DesignId) => Effect.Effect<void, WorkspaceStoreError>
    /** Every change made through this service, by the user or by an agent. */
    readonly changes: Stream.Stream<DesignChange>
  }
>()('watchtower/core/WorkspaceDesigns') {}

export const WorkspaceDesignsLive = Layer.effect(
  WorkspaceDesigns,
  Effect.gen(function* () {
    const store = yield* WorkspaceStore
    const ids = yield* IdGenerator
    const changes = yield* Effect.acquireRelease(PubSub.unbounded<DesignChange>(), PubSub.shutdown)
    const now = Effect.map(DateTime.now, DateTime.formatIso)
    const publish = ({ design }: DesignDetail) =>
      PubSub.publish(changes, { projectId: design.projectId, designId: design.id })

    return WorkspaceDesigns.of({
      list: store.listDesigns,
      read: store.readDesign,
      create: Effect.fn('WorkspaceDesigns.create')(function* ({ projectId, name }) {
        return yield* store
          .createDesign({
            id: designIdSchema.make(yield* ids.randomUuid),
            projectId,
            name,
            firstPageId: designPageIdSchema.make(yield* ids.randomUuid),
            createdAt: yield* now,
          })
          .pipe(Effect.tap(publish))
      }),
      apply: Effect.fn('WorkspaceDesigns.apply')(function* ({ designId, author, operations }) {
        return yield* store
          .applyDesign({ designId, author, operations, appliedAt: yield* now })
          .pipe(Effect.tap(publish))
      }),
      remove: Effect.fn('WorkspaceDesigns.remove')(function* (designId) {
        const projectId = yield* store.deleteDesign(designId)
        if (projectId !== null) yield* PubSub.publish(changes, { projectId, designId })
      }),
      versions: store.listDesignScreenVersions,
      html: store.readDesignScreenHtml,
      missingThumbnails: store.listMissingDesignThumbnails,
      saveThumbnail: store.saveDesignThumbnail,
      thumbnail: store.readDesignThumbnail,
      library: store.readDesignLibrary,
      libraryUses: store.listDesignLibraryUses,
      component: store.readDesignComponent,
      applyLibrary: Effect.fn('WorkspaceDesigns.applyLibrary')(function* ({ projectId, author, operations }) {
        return yield* store
          .applyDesignLibrary({ projectId, author, operations, appliedAt: yield* now })
          .pipe(Effect.tap(() => PubSub.publish(changes, { projectId, designId: null })))
      }),
      announce: designId => Effect.asVoid(Effect.flatMap(store.readDesign(designId), publish)),
      changes: Stream.fromPubSub(changes),
    })
  }),
)
