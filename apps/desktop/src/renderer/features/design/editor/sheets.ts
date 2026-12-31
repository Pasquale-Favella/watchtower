/** Names a style element that holds what the screen took from the library. */
export const SHEET = 'data-sheet'
export const TOKENS_SHEET = 'tokens'

export const sheetsIn = (document: Document): readonly Element[] => [...document.querySelectorAll(`style[${SHEET}]`)]

export const sheetOf = (document: Document, name: string): Element | null =>
  sheetsIn(document).find(sheet => sheet.getAttribute(SHEET) === name) ?? null
