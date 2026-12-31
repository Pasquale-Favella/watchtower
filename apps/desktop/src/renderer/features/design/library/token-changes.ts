import type { DesignFontFace } from '@watchtower/shared/schemas/design-file'
import {
  DESIGN_THEMES_MAX,
  DESIGN_TOKENS_MAX,
  type DesignFont,
  type DesignToken,
  type DesignTokenKind,
  type DesignTokenSet,
} from '@watchtower/shared/schemas/design-library'

export interface AddedFont {
  readonly family: string
  readonly face: DesignFontFace
}

export type TokenChange = (set: DesignTokenSet) => DesignTokenSet

export const NAME_MAX_CHARS = 60

/** What the user typed, as a name that CSS can hold. Empty when nothing of it can stay. */
export const nameFrom = (text: string): string =>
  text
    .normalize('NFD')
    .toLowerCase()
    .replaceAll(/\p{M}/gu, '')
    .replaceAll(/[^a-z0-9]+/g, '-')
    .replaceAll(/^[-0-9]+|-+$/g, '')
    .slice(0, NAME_MAX_CHARS)
    .replace(/-+$/, '')

export const nameProblem = (name: string, taken: readonly string[]): string | null =>
  name === '' ? 'Start with a letter.' : taken.includes(name) ? `${name} already exists.` : null

export const roomForTokens = ({ tokens }: DesignTokenSet): boolean => tokens.length < DESIGN_TOKENS_MAX
export const roomForThemes = ({ themes }: DesignTokenSet): boolean => themes.length < DESIGN_THEMES_MAX

const TOKEN_PROPERTY: Readonly<Record<DesignTokenKind, string>> = {
  color: 'color',
  size: 'width',
  font: 'font-family',
  shadow: 'box-shadow',
}

/** What the user typed as CSS for this kind, where a bare number means pixels. Null when it is none. */
export function tokenValueFrom(kind: DesignTokenKind, text: string): string | null {
  const typed = text.trim()
  const value = kind === 'size' && /^-?\d*\.?\d+$/.test(typed) ? `${typed}px` : typed
  return value !== '' && CSS.supports(TOKEN_PROPERTY[kind], value) ? value : null
}

/** A name that is used again no longer stands for the token that had it before. */
const freeName = (tokens: readonly DesignToken[], name: string): readonly DesignToken[] =>
  tokens.map(token =>
    token.formerNames?.includes(name)
      ? { ...token, formerNames: token.formerNames.filter(former => former !== name) }
      : token,
  )

export const addToken =
  (name: string, kind: DesignTokenKind, value: string): TokenChange =>
  set => ({
    ...set,
    tokens: [...freeName(set.tokens, name), { name, kind, values: { [set.themes[0] ?? '']: value } }],
  })

const FORMER_NAMES_MAX = 20

export const renameToken =
  (from: string, to: string): TokenChange =>
  set => ({
    ...set,
    tokens: freeName(set.tokens, to).map(token =>
      token.name === from
        ? { ...token, name: to, formerNames: [from, ...(token.formerNames ?? [])].slice(0, FORMER_NAMES_MAX) }
        : token,
    ),
  })

export const removeToken =
  (name: string): TokenChange =>
  set => ({ ...set, tokens: set.tokens.filter(token => token.name !== name) })

const withoutTheme = (values: DesignToken['values'], theme: string): DesignToken['values'] =>
  Object.fromEntries(Object.entries(values).filter(([name]) => name !== theme))

/** Null makes a theme take the value of the first one again. */
export const setTokenValue =
  (name: string, theme: string, value: string | null): TokenChange =>
  set => ({
    ...set,
    tokens: set.tokens.map(token => {
      if (token.name !== name) return token
      const others = withoutTheme(token.values, theme)
      return { ...token, values: value === null ? others : { ...others, [theme]: value } }
    }),
  })

export const addTheme =
  (theme: string): TokenChange =>
  set => ({ ...set, themes: [...set.themes, theme] })

export const removeTheme =
  (theme: string): TokenChange =>
  set => ({
    ...set,
    themes: set.themes.filter(item => item !== theme),
    tokens: set.tokens.map(token => ({ ...token, values: withoutTheme(token.values, theme) })),
  })

/** A file takes the place of one with the same weight and style. */
const withFace = (fonts: DesignTokenSet['fonts'], { family, face }: AddedFont): DesignTokenSet['fonts'] => {
  const isSame = (font: DesignFont) => font.family.toLowerCase() === family.toLowerCase()
  if (!fonts.some(isSame)) return [...fonts, { family, faces: [face] }]
  return fonts.map(font =>
    isSame(font)
      ? {
          ...font,
          faces: [...font.faces.filter(({ weight, style }) => weight !== face.weight || style !== face.style), face],
        }
      : font,
  )
}

export const addFonts =
  (added: readonly AddedFont[]): TokenChange =>
  set => ({ ...set, fonts: added.reduce(withFace, set.fonts) })

export const removeFont =
  (family: string): TokenChange =>
  set => ({ ...set, fonts: set.fonts.filter(font => font.family !== family) })
