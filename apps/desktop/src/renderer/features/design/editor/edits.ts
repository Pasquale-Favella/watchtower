import { TOKENS_ATTRIBUTE } from '@watchtower/shared/schemas/design-library'
import * as Schema from 'effect/Schema'

import { ensureKeys, inlineStyle, KEY, layerOf } from './document.js'
import { SHEET, sheetOf, TOKENS_SHEET } from './sheets.js'

/** Null means the top of the screen, and the end of the parent. */
const placeSchema = Schema.Struct({
  parentKey: Schema.NullOr(Schema.String),
  beforeKey: Schema.NullOr(Schema.String),
  /** How much lies between the place and `beforeKey`: a letter of text counts one, any other node too. */
  gap: Schema.optionalKey(Schema.Finite),
})
export type Place = typeof placeSchema.Type

const styleEditSchema = Schema.TaggedStruct('setStyle', {
  key: Schema.String,
  /** By CSS property name; null removes it. */
  styles: Schema.Record(Schema.String, Schema.NullOr(Schema.String)),
})
export type StyleEdit = typeof styleEditSchema.Type

const sheetEditSchema = Schema.TaggedStruct('setSheet', {
  name: Schema.String,
  /** Null for a sheet that has none. */
  revision: Schema.NullOr(Schema.Finite),
  /** Null removes the sheet. */
  css: Schema.NullOr(Schema.String),
})
export type SheetEdit = typeof sheetEditSchema.Type

/** The closed list of changes to the inside of a screen. Both copies of a screen change only through these. */
export const screenEditSchema = Schema.Union([
  styleEditSchema,
  Schema.TaggedStruct('setAttribute', {
    key: Schema.String,
    name: Schema.String,
    value: Schema.NullOr(Schema.String),
  }),
  Schema.TaggedStruct('setContent', { key: Schema.String, html: Schema.String }),
  /** The HTML of one element, which already carries its key. */
  Schema.TaggedStruct('replace', { key: Schema.String, html: Schema.String }),
  /** The HTML of the whole screen. */
  Schema.TaggedStruct('setDocument', { html: Schema.String }),
  /** What the screen took from the library, in a style element of its own. */
  sheetEditSchema,
  Schema.TaggedStruct('insert', { at: placeSchema, html: Schema.String }),
  Schema.TaggedStruct('move', { key: Schema.String, at: placeSchema }),
  Schema.TaggedStruct('remove', { key: Schema.String }),
])
export type ScreenEdit = typeof screenEditSchema.Type

/** The HTML or CSS an edit brings to the page. */
export const addedBy = (edit: ScreenEdit): string =>
  edit._tag === 'setSheet' ? (edit.css ?? '') : 'html' in edit ? edit.html : ''

const isTextNode = (node: Node): node is Text => node.nodeType === 3
const lengthOf = (node: Node): number => (isTextNode(node) ? node.data.length : 1)
const keyed = (node: Node): string | null => (node.nodeType === 1 ? (node as Element).getAttribute(KEY) : null)

/** Counts letters, because parsing the page again joins texts that lie side by side. */
export const placeOf = (element: Element): Place => {
  let gap = 0
  let next = element.nextSibling
  while (next && keyed(next) === null) {
    gap += lengthOf(next)
    next = next.nextSibling
  }
  const parent = element.parentElement
  return {
    parentKey: parent && parent !== element.ownerDocument.body ? parent.getAttribute(KEY) : null,
    beforeKey: next && keyed(next),
    ...(gap > 0 && { gap }),
  }
}

/** Not a call on the element, because a button named `remove` hides it in a form. */
const detach = (element: Element): void => void element.parentNode?.removeChild(element)

/** The node `gap` before `end`, or before the end of the parent. */
function nodeBefore(parent: Element, end: Node | null, gap: number, splits: boolean): Node | null {
  let at = end
  for (let left = gap; left > 0;) {
    const previous: ChildNode | null = at ? at.previousSibling : parent.lastChild
    if (!previous) break
    const length = lengthOf(previous)
    if (length > left && isTextNode(previous)) return splits ? previous.splitText(length - left) : at
    at = previous
    left -= length
  }
  return at
}

const parse = (document: Document, html: string): Element | null => {
  const template = document.createElement('template')
  template.innerHTML = html
  return template.content.firstElementChild
}

/** False when the place is gone or lies inside the element itself. */
function put(document: Document, element: Element, { parentKey, beforeKey, gap = 0 }: Place, splits: boolean): boolean {
  const parent = parentKey === null ? document.body : layerOf(document, parentKey)
  if (!parent || element.contains(parent)) return false
  const before = beforeKey === null ? null : layerOf(document, beforeKey)
  if (before === element) return true
  const end = before?.parentElement === parent ? before : null
  detach(element)
  // What the gap was counted from is gone, so it says nothing.
  parent.insertBefore(element, beforeKey !== null && !end ? null : nodeBefore(parent, end, gap, splits))
  return true
}

function applySheet(document: Document, { name, revision, css }: SheetEdit): SheetEdit | null {
  const sheet = sheetOf(document, name)
  const own = sheet?.getAttribute(TOKENS_ATTRIBUTE)
  const before: SheetEdit = {
    _tag: 'setSheet',
    name,
    revision: own ? Number(own) : null,
    css: sheet?.textContent ?? null,
  }
  if (before.css === css && before.revision === revision) return null
  if (css === null) {
    if (sheet) detach(sheet)
    return before
  }
  const next = sheet ?? document.createElement('style')
  next.setAttribute(SHEET, name)
  if (name === TOKENS_SHEET && revision !== null) next.setAttribute(TOKENS_ATTRIBUTE, `${revision}`)
  next.textContent = css
  // After the page's own rules, so a component looks the same on every page.
  if (!sheet) document.head.append(next)
  return before
}

/** Returns the edits that take this one back, or null when its element is gone. */
function applyEdit(document: Document, edit: ScreenEdit, splits: boolean): ScreenEdit | null {
  if (edit._tag === 'insert') {
    const element = parse(document, edit.html)
    const key = element?.getAttribute(KEY)
    // A write whose answer was lost is applied again over its own result.
    if (key && layerOf(document, key)) return null
    return element && key && put(document, element, edit.at, splits) ? { _tag: 'remove', key } : null
  }
  if (edit._tag === 'setDocument') {
    const root = document.documentElement
    const before = root.outerHTML
    const next = new DOMParser().parseFromString(edit.html, 'text/html').documentElement
    for (const name of root.getAttributeNames()) root.removeAttribute(name)
    for (const { name, value } of next.attributes) root.setAttribute(name, value)
    root.innerHTML = next.innerHTML
    return { _tag: 'setDocument', html: before }
  }
  if (edit._tag === 'setSheet') return applySheet(document, edit)
  const { key } = edit
  const element = layerOf(document, key)
  if (!element) return null
  switch (edit._tag) {
    case 'setStyle': {
      const before = element.getAttribute('style')
      const style = inlineStyle(element)
      for (const [name, value] of Object.entries(edit.styles))
        if (value === null) style.removeProperty(name)
        else style.setProperty(name, value)
      if (style.cssText === '') element.removeAttribute('style')
      else element.setAttribute('style', style.cssText)
      return { _tag: 'setAttribute', key, name: 'style', value: before }
    }
    case 'setAttribute': {
      const before = element.getAttribute(edit.name)
      if (edit.value === null) element.removeAttribute(edit.name)
      else element.setAttribute(edit.name, edit.value)
      return { _tag: 'setAttribute', key, name: edit.name, value: before }
    }
    case 'setContent': {
      const before = element.innerHTML
      element.innerHTML = edit.html
      return { _tag: 'setContent', key, html: before }
    }
    case 'replace': {
      const next = parse(document, edit.html)
      if (!next) return null
      next.setAttribute(KEY, key)
      const before = element.outerHTML
      element.replaceWith(next)
      return { _tag: 'replace', key, html: before }
    }
    case 'move': {
      const before = placeOf(element)
      return put(document, element, edit.at, splits) ? { _tag: 'move', key, at: before } : null
    }
    case 'remove': {
      const before = placeOf(element)
      const html = element.outerHTML
      detach(element)
      return { _tag: 'insert', at: before, html }
    }
  }
}

const GIVES_LAYERS: ReadonlySet<ScreenEdit['_tag']> = new Set(['insert', 'replace', 'setContent', 'setDocument'])

/**
 * Skips an edit whose element is gone. Returns the edits that undo the others, in the order to apply them. Over a version
 * the edits were not made for, `splits` must be false: counted letters could then end up inside a word.
 */
export function applyEdits(document: Document, edits: readonly ScreenEdit[], splits = true): readonly ScreenEdit[] {
  const undo: ScreenEdit[] = []
  for (const edit of edits) {
    const inverse = applyEdit(document, edit, splits)
    if (!inverse) continue
    undo.unshift(inverse)
    // New HTML may hold layers without a key. They get the same one in every copy.
    if (GIVES_LAYERS.has(edit._tag)) ensureKeys(document.body)
  }
  return undo
}
