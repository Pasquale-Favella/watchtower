import * as Schema from 'effect/Schema'

import { designAuthorSchema, designIdSchema, designSchema, designScreenIdSchema } from './design.js'
import {
  designFileReference,
  type DesignFontFace,
  designFontFaceSchema,
  designFontFamilySchema,
} from './design-file.js'
import { projectIdSchema } from './workspace.js'

export const DESIGN_TOKENS_MAX = 500
export const DESIGN_THEMES_MAX = 8
export const DESIGN_FONTS_MAX = 50
export const DESIGN_FONT_FACES_MAX = 40
export const DESIGN_COMPONENTS_MAX = 500
export const DESIGN_COMPONENT_PROPERTIES_MAX = 40
/** Of one component's HTML and CSS together. */
export const DESIGN_COMPONENT_MAX_CHARS = 200_000

const name = designSchema.fields.name
const timestamp = designSchema.fields.updatedAt
const count = Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0))
/** Zero before the first change. */
const revision = count
const writtenRevision = Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1))
/** Part of a CSS variable's name or of an attribute's. */
const slug = Schema.String.check(Schema.isMaxLength(60), Schema.isPattern(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/))
const unique = <Value>(read: (value: Value) => string) =>
  Schema.makeFilter<readonly Value[]>(values => new Set(values.map(read)).size === values.length, {
    expected: 'names used once',
  })

export const designTokenKindSchema = Schema.Literals(['color', 'size', 'font', 'shadow'])
export type DesignTokenKind = Schema.Schema.Type<typeof designTokenKindSchema>

const CLOSING: Readonly<Record<string, string>> = { '(': ')', '[': ']' }

/** Whether nothing in the text stays open, which would take in the CSS after it. */
function isClosedCss(text: string): boolean {
  if (text.includes('/*')) return false
  const open: string[] = []
  let quote = ''
  for (const char of text) {
    if (quote !== '') {
      if (char === quote) quote = ''
    } else if (char === '"' || char === "'") quote = char
    else if (CLOSING[char]) open.push(CLOSING[char])
    else if ((char === ')' || char === ']') && open.pop() !== char) return false
  }
  return quote === '' && open.length === 0
}

/** Written into a screen's CSS, so it may not end a declaration, a rule or the style element. */
const tokenText = Schema.String.check(
  Schema.isTrimmed(),
  Schema.isMinLength(1),
  Schema.isMaxLength(300),
  Schema.isPattern(/^[^;{}<>\\\n]*$/),
  Schema.makeFilter(isClosedCss, { expected: 'brackets and quotes that are closed, and no comments' }),
)

export const designTokenSchema = Schema.Struct({
  name: slug,
  kind: designTokenKindSchema,
  /** By theme. A theme without a value takes that of the first one. */
  values: Schema.Record(slug, tokenText),
  /** Names it had before, which screens may still use. */
  formerNames: Schema.optionalKey(Schema.Array(slug).check(Schema.isMaxLength(20))),
})
export type DesignToken = Schema.Schema.Type<typeof designTokenSchema>

/** A font the Project brings along as files. */
export const designFontSchema = Schema.Struct({
  family: designFontFamilySchema,
  faces: Schema.Array(designFontFaceSchema).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(DESIGN_FONT_FACES_MAX),
    unique<DesignFontFace>(({ weight, style }) => `${weight} ${style}`),
  ),
})
export type DesignFont = Schema.Schema.Type<typeof designFontSchema>

const tokenSetFields = {
  /** The first one is what a screen shows when it names no theme. */
  themes: Schema.Array(slug).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(DESIGN_THEMES_MAX),
    unique<string>(theme => theme),
  ),
  tokens: Schema.Array(designTokenSchema).check(
    Schema.isMaxLength(DESIGN_TOKENS_MAX),
    Schema.makeFilter<readonly DesignToken[]>(
      tokens => {
        const names = tokens.flatMap(({ name: own, formerNames = [] }) => [own, ...formerNames])
        return new Set(names).size === names.length
      },
      { expected: 'names used once' },
    ),
  ),
  fonts: Schema.Array(designFontSchema).check(
    Schema.isMaxLength(DESIGN_FONTS_MAX),
    unique<DesignFont>(({ family }) => family.toLowerCase()),
  ),
}
interface TokenSet {
  readonly themes: readonly string[]
  readonly tokens: readonly DesignToken[]
}
const knownThemes = Schema.makeFilter<TokenSet>(
  ({ themes, tokens }) =>
    tokens.every(
      ({ values }) =>
        themes[0] !== undefined && themes[0] in values && Object.keys(values).every(theme => themes.includes(theme)),
    ),
  { expected: 'a value for the first theme, and only for known themes' },
)
export const designTokenSetSchema = Schema.Struct(tokenSetFields).check(knownThemes)
export type DesignTokenSet = Schema.Schema.Type<typeof designTokenSetSchema>

export const NO_TOKENS: DesignTokenSet = { themes: ['light'], tokens: [], fonts: [] }

/** What a token is in a theme, which is what it is in the first one when it has no value of its own. */
export const tokenValue = ({ values }: DesignToken, themes: readonly string[], theme: string): string =>
  values[theme] ?? values[themes[0] ?? ''] ?? 'initial'

const tokenValues = ({ themes: [first = ''], tokens }: DesignTokenSet) => {
  const known = new Map(
    tokens.flatMap(({ name: own, formerNames = [], values }) =>
      [own, ...formerNames].map(item => [item, values] as const),
    ),
  )
  return (token: string, theme: string) => known.get(token)?.[theme] ?? known.get(token)?.[first]
}

/** Whether a screen with the tokens `before` would look the same with the ones `after`. */
export function tokensLookSame(before: DesignTokenSet, after: DesignTokenSet): boolean {
  const [was, is] = [tokenValues(before), tokenValues(after)]
  const facesOf = ({ family, faces }: DesignFont) =>
    [...faces]
      .map(face => fontFaceCss(family, face))
      .sort()
      .join()
  const fonts = new Set(after.fonts.map(facesOf))
  return (
    before.fonts.every(font => fonts.has(facesOf(font))) &&
    before.tokens.every(({ name: own, formerNames = [] }) =>
      [own, ...formerNames].every(item => before.themes.every(theme => was(item, theme) === is(item, theme))),
    )
  )
}

/** On any element: the theme that it and what it holds show. */
export const THEME_ATTRIBUTE = 'data-theme'
/** Set apart from the variables a page brings along, which may have the same name and another value. */
export const tokenVariable = (token: string): string => `--token-${token}`

/** Waits for the file instead of showing another font first, because the file is on this computer. */
const fontFaceCss = (family: string, { file, weight, style }: DesignFontFace): string =>
  `@font-face { font-family: "${family}"; src: url("${designFileReference(file)}"); font-weight: ${weight}; font-style: ${style}; font-display: block; }`

/** The CSS that gives a screen its tokens and fonts. */
export function tokenCss({ themes, tokens, fonts }: DesignTokenSet): string {
  const [first] = themes
  const faces = fonts.flatMap(({ family, faces: files }) => files.map(face => fontFaceCss(family, face)))
  const values = themes.map(theme => {
    const lines = tokens.flatMap(token =>
      [token.name, ...(token.formerNames ?? [])].map(
        item => `  ${tokenVariable(item)}: ${tokenValue(token, themes, theme)};`,
      ),
    )
    const selector = `[${THEME_ATTRIBUTE}="${theme}"]`
    return `${theme === first ? `:root, ${selector}` : selector} {\n${lines.join('\n')}\n}`
  })
  return [...faces, ...values].join('\n')
}

export const designComponentIdSchema = designIdSchema.pipe(Schema.brand('DesignComponentId'))
export type DesignComponentId = Schema.Schema.Type<typeof designComponentIdSchema>

const propertyValue = Schema.String.check(Schema.isMaxLength(2000))
export const designComponentPropertySchema = Schema.Union([
  /** The words of the element that names it. */
  Schema.TaggedStruct('text', { name: slug, value: propertyValue }),
  /** Shows or hides the element that names it. */
  Schema.TaggedStruct('toggle', { name: slug, value: Schema.Boolean }),
  /** An attribute on the root, which the component's CSS reads. */
  Schema.TaggedStruct('variant', {
    name: slug,
    options: Schema.Array(slug).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(40),
      unique<string>(option => option),
    ),
    value: slug,
  }).check(Schema.makeFilter(({ options, value }) => options.includes(value), { expected: 'one of the options' })),
])
export type DesignComponentProperty = Schema.Schema.Type<typeof designComponentPropertySchema>

export const designComponentContentSchema = Schema.Struct({
  /** One element. */
  html: Schema.String.check(Schema.isMinLength(1)),
  css: Schema.String.check(
    Schema.makeFilter(css => !/<\/style/i.test(css), { expected: 'CSS that does not end its element' }),
  ),
  properties: Schema.Array(designComponentPropertySchema).check(
    Schema.isMaxLength(DESIGN_COMPONENT_PROPERTIES_MAX),
    unique<DesignComponentProperty>(property => property.name),
  ),
}).check(
  Schema.makeFilter(({ html, css }) => html.length + css.length <= DESIGN_COMPONENT_MAX_CHARS, {
    expected: 'a component that fits many screens',
  }),
)
export type DesignComponentContent = Schema.Schema.Type<typeof designComponentContentSchema>

/** What the user calls a property, or one option of a variant, when that is not the name in the HTML. */
const label = Schema.String.check(Schema.isTrimmed(), Schema.isMinLength(1), Schema.isMaxLength(60))
export const designPropertyLabelsSchema = Schema.Record(Schema.String, label)
const labelKey = (property: string, option: string | null): string =>
  option === null ? property : `${property}=${option}`

export const designComponentSchema = Schema.Struct({
  id: designComponentIdSchema,
  name,
  labels: designPropertyLabelsSchema,
  revision: writtenRevision,
  updatedAt: timestamp,
  /** Its instances on every screen of the Project, and those made from an older revision. */
  useCount: count,
  outdatedCount: count,
})
export type DesignComponent = Schema.Schema.Type<typeof designComponentSchema>
type Labels = DesignComponent['labels']

export const propertyLabel = (labels: Labels, property: string, option: string | null = null): string =>
  labels[labelKey(property, option)] ?? option ?? property

export const withPropertyLabel = (labels: Labels, property: string, option: string | null, label: string): Labels => ({
  ...labels,
  [labelKey(property, option)]: label,
})

/** Only those that something in the component still answers to. Slots are named in the HTML alone. */
export function knownLabels(labels: Labels, { html, properties }: DesignComponentContent): Labels {
  const known = new Set(
    properties.flatMap(property => [
      property.name,
      ...(property._tag === 'variant' ? property.options.map(option => labelKey(property.name, option)) : []),
    ]),
  )
  return Object.fromEntries(
    Object.entries(labels).filter(([key]) => known.has(key) || html.includes(`${SLOT_ATTRIBUTE}="${key}"`)),
  )
}

/** What the designs of a Project share. */
export const designLibrarySchema = Schema.Struct({
  projectId: projectIdSchema,
  tokenRevision: revision,
  /** The oldest revision whose tokens still have the same values. A screen from an earlier one is outdated. */
  tokenSameSince: revision,
  tokens: designTokenSetSchema,
  components: Schema.Array(designComponentSchema),
})
export type DesignLibrary = Schema.Schema.Type<typeof designLibrarySchema>

export const designLibraryOperationSchema = Schema.Union([
  Schema.TaggedStruct('writeTokens', { baseRevision: revision, tokens: designTokenSetSchema }),
  Schema.TaggedStruct('addComponent', {
    componentId: designComponentIdSchema,
    name,
    content: designComponentContentSchema,
  }),
  Schema.TaggedStruct('renameComponent', { componentId: designComponentIdSchema, name }),
  Schema.TaggedStruct('writeComponent', {
    componentId: designComponentIdSchema,
    baseRevision: writtenRevision,
    content: designComponentContentSchema,
  }),
  /** Changes what the user reads, and leaves every screen as it is. */
  Schema.TaggedStruct('renameProperty', {
    componentId: designComponentIdSchema,
    property: slug,
    /** Null for the property itself. */
    option: Schema.NullOr(slug),
    label,
  }),
  /** Its instances keep their look, and components that hold one still work. */
  Schema.TaggedStruct('removeComponent', { componentId: designComponentIdSchema }),
])
export type DesignLibraryOperation = Schema.Schema.Type<typeof designLibraryOperationSchema>

/** All operations apply, or none. */
export const applyDesignLibraryCommandSchema = Schema.Struct({
  projectId: projectIdSchema,
  author: designAuthorSchema,
  operations: Schema.Array(designLibraryOperationSchema).check(Schema.isMinLength(1), Schema.isMaxLength(20)),
  appliedAt: timestamp,
})
export type ApplyDesignLibraryCommand = Schema.Schema.Type<typeof applyDesignLibraryCommandSchema>

export const designComponentRefSchema = Schema.Struct({
  componentId: designComponentIdSchema,
  revision: writtenRevision,
})
export type DesignComponentRef = Schema.Schema.Type<typeof designComponentRefSchema>

/** What a screen's newest version took from the library, and from which revision. */
export const designLibraryUseSchema = Schema.Struct({
  designId: designIdSchema,
  screenId: designScreenIdSchema,
  /** Null for the tokens. */
  componentId: Schema.NullOr(designComponentIdSchema),
  revision: writtenRevision,
  count: writtenRevision,
})
export type DesignLibraryUse = Schema.Schema.Type<typeof designLibraryUseSchema>

/** On an instance's root: the component and the revision it was made from. */
export const COMPONENT_ATTRIBUTE = 'data-component'
/** Marks the element whose content belongs to the instance, with a name. */
export const SLOT_ATTRIBUTE = 'data-component-slot'
/** On the style element that holds the tokens of a screen: their revision. */
export const TOKENS_ATTRIBUTE = 'data-design-tokens'
export const componentMark = ({ componentId, revision: from }: DesignComponentRef): string => `${componentId}:${from}`

/** Counted from the text, because the server has no page to look into. */
export function libraryUsesOf(html: string): readonly Omit<DesignLibraryUse, 'designId' | 'screenId'>[] {
  const counts = new Map<string, number>()
  const marks = new RegExp(
    `\\b(?:${COMPONENT_ATTRIBUTE}="([A-Za-z0-9_-]{1,64}):|${TOKENS_ATTRIBUTE}=")([1-9]\\d{0,8})"`,
    'g',
  )
  for (const [, id = '', from = ''] of html.matchAll(marks)) {
    const mark = `${id}:${from}`
    counts.set(mark, (counts.get(mark) ?? 0) + 1)
  }
  return [...counts].map(([mark, total]) => {
    const [id = '', from] = mark.split(':')
    return { componentId: id === '' ? null : designComponentIdSchema.make(id), revision: Number(from), count: total }
  })
}
