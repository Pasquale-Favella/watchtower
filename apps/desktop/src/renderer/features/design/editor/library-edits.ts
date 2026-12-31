import { type DesignFont, type DesignLibrary, tokenVariable } from '@watchtower/shared/schemas/design-library'

import type { SheetEdit } from './edits.js'
import { sheetOf, TOKENS_SHEET } from './sheets.js'
import { tokenNamed, tokensEdit } from './tokens.js'

const DECLARATIONS = /font(?:-family)?\s*:([^;}]*)/gi

const namesIn = (text: string): string =>
  [...text.replaceAll('&quot;', '"').matchAll(DECLARATIONS)]
    .map(([, value = '']) => value)
    .join(';')
    .toLowerCase()

const namesFont =
  (names: string) =>
  ({ family }: DesignFont): boolean =>
    names.includes(family.toLowerCase())

const REFERENCES = /var\(\s*--token-([a-z0-9-]+)/g

/** Brings the Project's tokens and fonts to a page when what is added to it, HTML or CSS, uses one it does not have. */
export function libraryEdits(library: DesignLibrary, page: Document, added: string): readonly SheetEdit[] {
  const { fonts } = library.tokens
  const sheet = sheetOf(page, TOKENS_SHEET)?.textContent ?? ''
  const known = namesIn(sheet)
  const lacksFont = fonts.filter(namesFont(namesIn(added))).some(font => !namesFont(known)(font))
  const lacksToken = [...added.matchAll(REFERENCES)].some(
    ([, name = '']) => !sheet.includes(`${tokenVariable(name)}:`) && tokenNamed(library.tokens, name) !== null,
  )
  return lacksFont || lacksToken ? [tokensEdit(library)] : []
}
