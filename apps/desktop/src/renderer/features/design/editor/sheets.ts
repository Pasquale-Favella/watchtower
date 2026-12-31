import {
  COMPONENT_ATTRIBUTE,
  componentMark,
  type DesignComponentRef,
  TOKENS_ATTRIBUTE,
} from '@watchtower/shared/schemas/design-library'

import type { SheetEdit } from './edits.js'

/** Names a style element that holds what the screen took from the library. */
export const SHEET = 'data-sheet'
export const TOKENS_SHEET = 'tokens'
/** On a former instance, whose look still comes from the component it was made from. */
export const DETACHED = 'data-component-detached'

export const sheetsIn = (root: ParentNode): readonly Element[] => [...root.querySelectorAll(`style[${SHEET}]`)]

export const sheetOf = (document: Document, name: string): Element | null =>
  sheetsIn(document).find(sheet => sheet.getAttribute(SHEET) === name) ?? null

/** Reaches the instances of one revision only, so a screen can hold several. */
export function componentSheet(ref: DesignComponentRef, css: string): SheetEdit {
  const mark = componentMark(ref)
  // Single quotes, because uses are counted in the text by the attribute as HTML writes it.
  const scope = [COMPONENT_ATTRIBUTE, DETACHED].map(name => `[${name}='${mark}']`).join(', ')
  return { _tag: 'setSheet', name: mark, revision: null, css: `@scope (${scope}) {\n${css}\n}` }
}

const usersOf = (name: string): string =>
  [COMPONENT_ATTRIBUTE, DETACHED].map(attribute => `[${attribute}="${CSS.escape(name)}"]`).join()

export const usesSheet = (element: Element, name: string): boolean =>
  element.matches(usersOf(name)) || element.querySelector(usersOf(name)) !== null

export const sheetEditOf = (sheet: Element): SheetEdit => {
  const revision = sheet.getAttribute(TOKENS_ATTRIBUTE)
  return {
    _tag: 'setSheet',
    name: sheet.getAttribute(SHEET) ?? '',
    revision: revision === null ? null : Number(revision),
    css: sheet.textContent,
  }
}

/** The sheets that no element of the page needs any more. */
export const unusedSheets = (document: Document): readonly SheetEdit[] =>
  sheetsIn(document)
    .map(sheet => sheet.getAttribute(SHEET) ?? '')
    .filter(name => name !== TOKENS_SHEET && !usesSheet(document.body, name))
    .map(name => ({ _tag: 'setSheet', name, revision: null, css: null }))
