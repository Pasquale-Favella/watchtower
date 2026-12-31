import * as Schema from 'effect/Schema'

import { projectIdSchema } from './workspace.js'

export const DESIGN_NAME_MAX_CHARS = 120
/** Of all the HTML in one change, as JSON; the worker's requests hold up to 1 MiB. */
export const DESIGN_HTML_MAX_BYTES = 900_000
const encodedBytes = (value: string): number => new TextEncoder().encode(JSON.stringify(value)).length
export const designHtmlFits = (value: string): boolean => encodedBytes(value) <= DESIGN_HTML_MAX_BYTES
export const DESIGN_OPERATIONS_MAX = 100
export const DESIGN_SCREENS_MAX = 1000
export const DESIGN_PAGES_MAX = 50
export const DESIGN_SCREEN_SIZE_MAX = 10_000
/** The longer side of a screen's small image, in pixels. */
export const DESIGN_THUMBNAIL_SIDE = 480
export const DESIGN_COORDINATE_MAX = 1_000_000

const text = Schema.String.check(Schema.isTrimmed(), Schema.isMinLength(1))
/** These ids travel in URLs. */
const id = text.check(Schema.isMaxLength(64), Schema.isPattern(/^[A-Za-z0-9_-]+$/))
const name = text.check(Schema.isMaxLength(DESIGN_NAME_MAX_CHARS))
const timestamp = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/),
)
const count = Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0))
const coordinate = Schema.Number.check(
  Schema.isFinite(),
  Schema.isGreaterThanOrEqualTo(-DESIGN_COORDINATE_MAX),
  Schema.isLessThanOrEqualTo(DESIGN_COORDINATE_MAX),
)
const size = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(1),
  Schema.isLessThanOrEqualTo(DESIGN_SCREEN_SIZE_MAX),
)
const html = Schema.String.check(Schema.makeFilter(designHtmlFits, { expected: 'HTML that fits one screen' }))
const summary = text.check(Schema.isMaxLength(300))

export const designIdSchema = id.pipe(Schema.brand('DesignId'))
export type DesignId = Schema.Schema.Type<typeof designIdSchema>
export const designPageIdSchema = id.pipe(Schema.brand('DesignPageId'))
export type DesignPageId = Schema.Schema.Type<typeof designPageIdSchema>
export const designScreenIdSchema = id.pipe(Schema.brand('DesignScreenId'))
export type DesignScreenId = Schema.Schema.Type<typeof designScreenIdSchema>

export const designVersionNumberSchema = Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1))

export const designScreenStatusSchema = Schema.Literals(['draft', 'review', 'approved', 'implemented'])
export type DesignScreenStatus = Schema.Schema.Type<typeof designScreenStatusSchema>

export const designAuthorSchema = Schema.Union([
  Schema.TaggedStruct('user', {}),
  Schema.TaggedStruct('agent', { name }),
])
export type DesignAuthor = Schema.Schema.Type<typeof designAuthorSchema>

export const designSchema = Schema.Struct({
  id: designIdSchema,
  projectId: projectIdSchema,
  name,
  createdAt: timestamp,
  updatedAt: timestamp,
})
export type Design = Schema.Schema.Type<typeof designSchema>

export const designPageSchema = Schema.Struct({ id: designPageIdSchema, name })
export type DesignPage = Schema.Schema.Type<typeof designPageSchema>

export const designScreenSchema = Schema.Struct({
  id: designScreenIdSchema,
  pageId: designPageIdSchema,
  name,
  x: coordinate,
  y: coordinate,
  width: size,
  height: size,
  status: designScreenStatusSchema,
  version: designVersionNumberSchema,
  /** The version the user approved, kept when a newer one is written. */
  approvedVersion: Schema.NullOr(designVersionNumberSchema),
  /** The version its small image shows, which can be an older one; null when there is no image. */
  thumbnailVersion: Schema.NullOr(designVersionNumberSchema),
  updatedAt: timestamp,
})
export type DesignScreen = Schema.Schema.Type<typeof designScreenSchema>

export const designDetailSchema = Schema.Struct({
  design: designSchema,
  pages: Schema.Array(designPageSchema),
  /** Bottom to top. */
  screens: Schema.Array(designScreenSchema),
})
export type DesignDetail = Schema.Schema.Type<typeof designDetailSchema>

export const DESIGN_COVER_SCREENS = 3
export const designSummarySchema = Schema.Struct({
  ...designSchema.fields,
  screenCount: count,
  reviewCount: count,
  /** Approved or implemented screens with a newer version. */
  changedCount: count,
  approvedCount: count,
  implementedCount: count,
  cover: Schema.Array(designScreenSchema),
})
export type DesignSummary = Schema.Schema.Type<typeof designSummarySchema>

export const designScreenVersionSchema = Schema.Struct({
  number: designVersionNumberSchema,
  author: designAuthorSchema,
  summary,
  createdAt: timestamp,
})
export type DesignScreenVersion = Schema.Schema.Type<typeof designScreenVersionSchema>

export const createDesignCommandSchema = Schema.Struct({
  id: designIdSchema,
  projectId: projectIdSchema,
  name,
  firstPageId: designPageIdSchema,
  createdAt: timestamp,
})
export type CreateDesignCommand = Schema.Schema.Type<typeof createDesignCommandSchema>

/** The version the author saw; a newer one refuses the operation. */
const baseVersion = designVersionNumberSchema

/** The editor and the agents change a design only through these. */
export const designOperationSchema = Schema.Union([
  Schema.TaggedStruct('renameDesign', { name }),
  Schema.TaggedStruct('addPage', { pageId: designPageIdSchema, name }),
  Schema.TaggedStruct('renamePage', { pageId: designPageIdSchema, name }),
  /** Removes its screens too. A design keeps at least one page. */
  Schema.TaggedStruct('removePage', { pageId: designPageIdSchema }),
  Schema.TaggedStruct('addScreen', {
    screenId: designScreenIdSchema,
    pageId: designPageIdSchema,
    name,
    x: coordinate,
    y: coordinate,
    width: size,
    height: size,
    html,
    summary,
  }),
  Schema.TaggedStruct('updateScreen', {
    screenId: designScreenIdSchema,
    pageId: Schema.optional(designPageIdSchema),
    name: Schema.optional(name),
    x: Schema.optional(coordinate),
    y: Schema.optional(coordinate),
    width: Schema.optional(size),
    height: Schema.optional(size),
  }),
  Schema.TaggedStruct('removeScreen', { screenId: designScreenIdSchema }),
  Schema.TaggedStruct('writeScreen', {
    screenId: designScreenIdSchema,
    baseVersion,
    html,
    summary,
    /**
     * Takes the place of the base version in the history, so a stretch of small edits leaves one version. Ignored when
     * someone else wrote that version or it is approved.
     */
    replacesBase: Schema.optional(Schema.Boolean),
  }),
  /** Writes an earlier version again as the newest. */
  Schema.TaggedStruct('restoreVersion', {
    screenId: designScreenIdSchema,
    baseVersion,
    version: designVersionNumberSchema,
  }),
  /** The size is the one the author saw, like `baseVersion`: nobody approves what they have not seen. */
  Schema.TaggedStruct('setStatus', {
    screenId: designScreenIdSchema,
    baseVersion,
    width: size,
    height: size,
    status: designScreenStatusSchema,
  }),
])
export type DesignOperation = Schema.Schema.Type<typeof designOperationSchema>

/** All operations apply, or none. */
export const applyDesignCommandSchema = Schema.Struct({
  designId: designIdSchema,
  author: designAuthorSchema,
  operations: Schema.Array(designOperationSchema).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(DESIGN_OPERATIONS_MAX),
    Schema.makeFilter(
      operations =>
        operations.reduce((total, operation) => total + ('html' in operation ? encodedBytes(operation.html) : 0), 0) <=
        DESIGN_HTML_MAX_BYTES,
    ),
  ),
  appliedAt: timestamp,
})
export type ApplyDesignCommand = Schema.Schema.Type<typeof applyDesignCommandSchema>

export const designScreenVersionRefSchema = Schema.Struct({
  screenId: designScreenIdSchema,
  version: designVersionNumberSchema,
})
export type DesignScreenVersionRef = Schema.Schema.Type<typeof designScreenVersionRefSchema>

/** The size it was drawn at; a screen resized meanwhile drops the image. */
export const saveDesignThumbnailSchema = Schema.Struct({
  ...designScreenVersionRefSchema.fields,
  width: size,
  height: size,
  /** Base64. */
  jpeg: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(600_000)),
})
export type SaveDesignThumbnail = Schema.Schema.Type<typeof saveDesignThumbnailSchema>

/** An approved or implemented screen that was edited afterwards. */
export const designScreenChanged = (screen: Pick<DesignScreen, 'status' | 'version' | 'approvedVersion'>): boolean =>
  (screen.status === 'approved' || screen.status === 'implemented') && screen.approvedVersion !== screen.version
