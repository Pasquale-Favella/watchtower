import { Rpc } from 'effect/rpc'
import * as Schema from 'effect/Schema'

import * as Design from '../schemas/design.js'
import * as Library from '../schemas/design-library.js'
import { projectIdSchema } from '../schemas/workspace.js'
import * as Store from '../schemas/workspace-store.js'

const error = Store.WorkspaceStoreError

export const workspaceDesignWorkerRpcs = [
  Rpc.make('workspace-worker:listDesigns', {
    payload: Schema.Struct({ projectId: projectIdSchema }),
    success: Schema.Array(Design.designSummarySchema),
    error,
  }),
  Rpc.make('workspace-worker:readDesign', {
    payload: Schema.Struct({ designId: Design.designIdSchema }),
    success: Design.designDetailSchema,
    error,
  }),
  Rpc.make('workspace-worker:createDesign', {
    payload: Design.createDesignCommandSchema,
    success: Design.designDetailSchema,
    error,
  }),
  Rpc.make('workspace-worker:applyDesign', {
    payload: Design.applyDesignCommandSchema,
    success: Design.designDetailSchema,
    error,
  }),
  Rpc.make('workspace-worker:deleteDesign', {
    payload: Schema.Struct({ designId: Design.designIdSchema }),
    success: Schema.NullOr(projectIdSchema),
    error,
  }),
  Rpc.make('workspace-worker:listDesignScreenVersions', {
    payload: Schema.Struct({ screenId: Design.designScreenIdSchema }),
    success: Schema.Array(Design.designScreenVersionSchema),
    error,
  }),
  Rpc.make('workspace-worker:readDesignScreenHtml', {
    payload: Design.designScreenVersionRefSchema,
    success: Schema.String,
    error,
  }),
  Rpc.make('workspace-worker:listMissingDesignThumbnails', {
    payload: Schema.Struct({ designId: Design.designIdSchema }),
    success: Schema.Array(Design.designScreenSchema),
    error,
  }),
  Rpc.make('workspace-worker:saveDesignThumbnail', {
    payload: Design.saveDesignThumbnailSchema,
    success: Schema.Void,
    error,
  }),
  Rpc.make('workspace-worker:readDesignThumbnail', {
    payload: Design.designScreenVersionRefSchema,
    success: Schema.String,
    error,
  }),
  Rpc.make('workspace-worker:readDesignLibrary', {
    payload: Schema.Struct({ projectId: projectIdSchema }),
    success: Library.designLibrarySchema,
    error,
  }),
  Rpc.make('workspace-worker:listDesignLibraryUses', {
    payload: Schema.Struct({ projectId: projectIdSchema }),
    success: Schema.Array(Library.designLibraryUseSchema),
    error,
  }),
  Rpc.make('workspace-worker:readDesignComponent', {
    payload: Library.designComponentRefSchema,
    success: Library.designComponentContentSchema,
    error,
  }),
  Rpc.make('workspace-worker:applyDesignLibrary', {
    payload: Library.applyDesignLibraryCommandSchema,
    success: Library.designLibrarySchema,
    error,
  }),
] as const
