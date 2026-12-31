import * as Schema from 'effect/Schema'

export const DESIGN_FILE_MAX_BYTES = 10 * 1024 * 1024

const named = (extensions: string) =>
  Schema.String.check(Schema.isPattern(new RegExp(`^[0-9a-f]{64}\\.(?:${extensions})$`)))

/** Its content's hash, so a file never changes and the same one is kept once. */
export const designFileNameSchema = named('png|jpg|gif|webp|avif|svg|woff2|woff|ttf|otf')
export type DesignFileName = Schema.Schema.Type<typeof designFileNameSchema>
export const designFontFileNameSchema = named('woff2|woff|ttf|otf')

/** How a screen names a file, whatever address screens are served from. */
export const designFileReference = (name: DesignFileName): string => `../files/${name}`

/** Written into a screen's CSS between quotes. */
export const designFontFamilySchema = Schema.String.check(
  Schema.isTrimmed(),
  Schema.isMinLength(1),
  Schema.isMaxLength(100),
  Schema.isPattern(/^[^"'\\;,{}<>\p{Cc}]*$/u),
)

export const designFontFaceSchema = Schema.Struct({
  file: designFontFileNameSchema,
  /** Two numbers when the file holds every weight between them. */
  weight: Schema.String.check(Schema.isPattern(/^[1-9]\d{0,3}(?: [1-9]\d{0,3})?$/)),
  style: Schema.Literals(['normal', 'italic']),
})
export type DesignFontFace = Schema.Schema.Type<typeof designFontFaceSchema>

export const addedDesignFileSchema = Schema.Struct({
  name: designFileNameSchema,
  /** What a font file says about itself. Null for an image. */
  font: Schema.NullOr(Schema.Struct({ family: designFontFamilySchema, face: designFontFaceSchema })),
})
export type AddedDesignFile = Schema.Schema.Type<typeof addedDesignFileSchema>
