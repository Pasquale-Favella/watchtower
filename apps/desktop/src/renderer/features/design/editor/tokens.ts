import {
  type DesignLibrary,
  type DesignToken,
  type DesignTokenKind,
  type DesignTokenSet,
  tokenCss,
  tokenVariable,
} from '@watchtower/shared/schemas/design-library'

import type { SheetEdit } from './edits.js'
import { TOKENS_SHEET } from './sheets.js'

/** With the value of today, which stays when the token is deleted or the layer is pasted into another project. */
export const tokenReference = (token: DesignToken, { themes: [first = ''] }: DesignTokenSet): string =>
  `var(${tokenVariable(token.name)}, ${token.values[first] ?? 'initial'})`

const REFERENCE = /^var\(\s*--token-([a-z0-9-]+)\s*(?:,|\))/

/** The variable a style takes its whole value from. */
export const referencedToken = (value: string): string | null => REFERENCE.exec(value.trim())?.[1] ?? null

/** A screen may still know a token by a name it had before. */
export const tokenNamed = ({ tokens }: DesignTokenSet, name: string): DesignToken | null =>
  tokens.find(token => token.name === name || token.formerNames?.includes(name)) ?? null

export const tokensOf = ({ tokens }: DesignTokenSet, kind: DesignTokenKind): readonly DesignToken[] =>
  tokens.filter(token => token.kind === kind)

/** Gives a screen the tokens as they are now. */
export const tokensEdit = ({ tokenRevision, tokens }: DesignLibrary): SheetEdit => ({
  _tag: 'setSheet',
  name: TOKENS_SHEET,
  revision: tokenRevision,
  css: tokenCss(tokens),
})
