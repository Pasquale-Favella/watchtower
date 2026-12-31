import { Rpc, RpcGroup } from 'effect/rpc'
import * as Schema from 'effect/Schema'

import * as Design from '../schemas/design.js'
import { addedDesignFileSchema, DESIGN_FILE_MAX_BYTES, type DesignFileName } from '../schemas/design-file.js'
import * as Library from '../schemas/design-library.js'
import { projectIdSchema } from '../schemas/workspace.js'

const messages = {
  'not-found': 'This no longer exists.',
  conflict: 'Someone changed this first. Look at the new version and try again.',
  'invalid-request': 'This change is not valid.',
  full: 'There is no room for more here. Remove something first.',
  'unsupported-file': 'It is not an image or a font this app can use.',
  unavailable: 'Designs are unavailable right now. Try again.',
} as const

export class DesignRpcError extends Schema.TaggedError<DesignRpcError>()('DesignRpcError', {
  code: Schema.Literals(['not-found', 'conflict', 'invalid-request', 'full', 'unsupported-file', 'unavailable']),
  message: Schema.Literals(Object.values(messages)),
}) {
  static of(code: keyof typeof messages): DesignRpcError {
    return new DesignRpcError({ code, message: messages[code] })
  }
}

/** Where screens are served from; it changes when the server restarts. See `designScreenUrl`. */
const screensUrl = Schema.String

export const designListSchema = Schema.Struct({ screensUrl, designs: Schema.Array(Design.designSummarySchema) })
export type DesignList = Schema.Schema.Type<typeof designListSchema>

export const designViewSchema = Schema.Struct({ screensUrl, ...Design.designDetailSchema.fields })
export type DesignView = Schema.Schema.Type<typeof designViewSchema>

export const designLibraryViewSchema = Schema.Struct({ screensUrl, ...Library.designLibrarySchema.fields })
export type DesignLibraryView = Schema.Schema.Type<typeof designLibraryViewSchema>

/** `designId` is null when the whole list may have changed, as it may have after a reconnection. */
export const designChangeSchema = Schema.Struct({
  projectId: Schema.NullOr(projectIdSchema),
  designId: Schema.NullOr(Design.designIdSchema),
})
export type DesignChange = Schema.Schema.Type<typeof designChangeSchema>

export const applyDesignRequestSchema = Schema.Struct({
  designId: Design.designIdSchema,
  operations: Design.applyDesignCommandSchema.fields.operations,
})

export const applyDesignLibraryRequestSchema = Schema.Struct({
  projectId: projectIdSchema,
  operations: Library.applyDesignLibraryCommandSchema.fields.operations,
})

export const DESIGN_DRAW_FIRST_MAX = 200
const designDrawFirstSchema = Schema.Struct({
  designId: Design.designIdSchema,
  screenIds: Schema.Array(Design.designScreenIdSchema).check(Schema.isMaxLength(DESIGN_DRAW_FIRST_MAX)),
})

const error = DesignRpcError

export const DesignRpcGroup = RpcGroup.make(
  Rpc.make('design:list', { payload: { projectId: projectIdSchema }, success: designListSchema, error }),
  Rpc.make('design:read', { payload: { designId: Design.designIdSchema }, success: designViewSchema, error }),
  /** Asks for the small images of these screens before the others, such as those in view. */
  Rpc.make('design:drawFirst', { payload: designDrawFirstSchema, success: Schema.Void, error }),
  Rpc.make('design:create', {
    payload: { projectId: projectIdSchema, name: Design.designSchema.fields.name },
    success: designViewSchema,
    error,
  }),
  Rpc.make('design:apply', { payload: applyDesignRequestSchema, success: designViewSchema, error }),
  Rpc.make('design:delete', { payload: { designId: Design.designIdSchema }, success: Schema.Void, error }),
  Rpc.make('design:versions', {
    payload: { screenId: Design.designScreenIdSchema },
    success: Schema.Array(Design.designScreenVersionSchema),
    error,
  }),
  Rpc.make('design:html', { payload: Design.designScreenVersionRefSchema, success: Schema.String, error }),
  Rpc.make('design:library', { payload: { projectId: projectIdSchema }, success: designLibraryViewSchema, error }),
  Rpc.make('design:libraryUses', {
    payload: { projectId: projectIdSchema },
    success: Schema.Array(Library.designLibraryUseSchema),
    error,
  }),
  Rpc.make('design:component', {
    payload: Library.designComponentRefSchema,
    success: Library.designComponentContentSchema,
    error,
  }),
  Rpc.make('design:applyLibrary', {
    payload: applyDesignLibraryRequestSchema,
    success: designLibraryViewSchema,
    error,
  }),
  Rpc.make('design:addFile', {
    /** Base64. */
    payload: { data: Schema.String.check(Schema.isMaxLength(Math.ceil(DESIGN_FILE_MAX_BYTES / 3) * 4)) },
    success: addedDesignFileSchema,
    error,
  }),
  /** Starts with one change that names nothing, so a reader that reconnects refreshes. */
  Rpc.make('design:changes', { success: designChangeSchema, error, stream: true }),
)

export const designThumbnailUrl = (
  base: string,
  screen: Pick<Design.DesignScreen, 'id' | 'width' | 'height'>,
  version: number,
): string => `${designScreenUrl(base, screen.id, version)}/thumbnail?${screen.width}x${screen.height}`

/** The only place besides itself that a screen may load something from. */
export const designFilesUrl = (base: string): string => `${base}/files/`
export const designFileUrl = (base: string, name: DesignFileName): string => `${designFilesUrl(base)}${name}`

/** A version never changes, so its address can be cached. */
export const designScreenUrl = (base: string, screenId: Design.DesignScreenId, version: number): string =>
  `${base}/${screenId}/${version}`
