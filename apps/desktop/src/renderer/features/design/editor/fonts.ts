import type { DesignFont, DesignLibrary, DesignTokenSet } from '@watchtower/shared/schemas/design-library'

import type { SheetEdit } from './edits.js'
import { sheetOf, TOKENS_SHEET } from './sheets.js'
import { tokensEdit } from './tokens.js'

const SYSTEM_FAMILIES = [
  { value: 'system-ui, sans-serif', label: 'System' },
  { value: 'Inter, system-ui, sans-serif', label: 'Inter' },
  { value: 'Arial, Helvetica, sans-serif', label: 'Arial' },
  { value: 'Verdana, sans-serif', label: 'Verdana' },
  { value: 'Georgia, serif', label: 'Georgia' },
  { value: '"Times New Roman", Times, serif', label: 'Times New Roman' },
  { value: 'ui-monospace, Menlo, Consolas, monospace', label: 'Monospace' },
] as const

export interface FamilyOption {
  readonly value: string
  readonly label: string
}

export const firstFamily = (value: string): string => value.split(',')[0]?.trim().replaceAll(/["']/g, '') ?? value

/** The Project's fonts, then those most computers have. */
export function familyOptions({ fonts }: DesignTokenSet): readonly FamilyOption[] {
  const own = fonts.map(({ family }) => ({ value: `"${family}", sans-serif`, label: family }))
  const taken = new Set(fonts.map(({ family }) => family.toLowerCase()))
  return [...own, ...SYSTEM_FAMILIES.filter(({ label }) => !taken.has(label.toLowerCase()))]
}

const DECLARATIONS = /font(?:-family)?\s*:([^;}]*)/gi

const namesIn = (text: string): string =>
  [...text.replaceAll('&quot;', '"').matchAll(DECLARATIONS)]
    .map(([, value = '']) => value)
    .join(';')
    .toLowerCase()

const isIn =
  (names: string) =>
  ({ family }: DesignFont): boolean =>
    names.includes(family.toLowerCase())

/** Brings the Project's fonts to a page when what is added to it, HTML or CSS, uses one it does not have. */
export function fontEdits(library: DesignLibrary, page: Document, added: string): readonly SheetEdit[] {
  const { fonts } = library.tokens
  if (fonts.length === 0) return []
  const known = namesIn(sheetOf(page, TOKENS_SHEET)?.textContent ?? '')
  return fonts.filter(isIn(namesIn(added))).every(isIn(known)) ? [] : [tokensEdit(library)]
}
