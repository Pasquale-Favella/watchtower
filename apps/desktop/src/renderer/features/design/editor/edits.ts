import { ensureKeys, inlineStyle, KEY, layerOf } from './document.js'

/** The closed list of changes to the inside of a screen. Both copies of a screen change only through these. */
export type ScreenEdit =
  | StyleEdit
  | {
      readonly _tag: 'setAttribute'
      readonly key: string
      readonly name: string
      readonly value: string | null
    }
  | { readonly _tag: 'setContent'; readonly key: string; readonly html: string }
  /** The HTML of one element, which already carries its key. */
  | { readonly _tag: 'replace'; readonly key: string; readonly html: string }
  /** The HTML of the whole screen. */
  | { readonly _tag: 'setDocument'; readonly html: string }
  | { readonly _tag: 'insert'; readonly at: Place; readonly html: string }
  | { readonly _tag: 'move'; readonly key: string; readonly at: Place }
  | { readonly _tag: 'remove'; readonly key: string }

export interface StyleEdit {
  readonly _tag: 'setStyle'
  readonly key: string
  /** By CSS property name; null removes it. */
  readonly styles: Readonly<Record<string, string | null>>
}

/** Null means the top of the screen, and the end of the parent. */
export interface Place {
  readonly parentKey: string | null
  readonly beforeKey: string | null
  /** How much lies between the place and `beforeKey`: a letter of text counts one, any other node too. */
  readonly gap?: number
}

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

/** The node `gap` before `end`, or before the end of the parent. */
function nodeBefore(parent: Element, end: Node | null, gap: number): Node | null {
  let at = end
  for (let left = gap; left > 0;) {
    const previous: ChildNode | null = at ? at.previousSibling : parent.lastChild
    if (!previous) break
    const length = lengthOf(previous)
    if (length > left && isTextNode(previous)) return previous.splitText(length - left)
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
function put(document: Document, element: Element, { parentKey, beforeKey, gap = 0 }: Place): boolean {
  const parent = parentKey === null ? document.body : layerOf(document, parentKey)
  if (!parent || element.contains(parent)) return false
  const before = beforeKey === null ? null : layerOf(document, beforeKey)
  if (before === element) return true
  const end = before?.parentElement === parent ? before : null
  element.remove()
  // What the gap was counted from is gone, so it says nothing.
  parent.insertBefore(element, beforeKey !== null && !end ? null : nodeBefore(parent, end, gap))
  return true
}

/** Returns the edits that take this one back, or null when its element is gone. */
function applyEdit(document: Document, edit: ScreenEdit): ScreenEdit | null {
  if (edit._tag === 'insert') {
    const element = parse(document, edit.html)
    const key = element?.getAttribute(KEY)
    // A write whose answer was lost is applied again over its own result.
    if (key && layerOf(document, key)) return null
    return element && key && put(document, element, edit.at) ? { _tag: 'remove', key } : null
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
      return put(document, element, edit.at) ? { _tag: 'move', key, at: before } : null
    }
    case 'remove': {
      const before = placeOf(element)
      const html = element.outerHTML
      element.remove()
      return { _tag: 'insert', at: before, html }
    }
  }
}

const GIVES_LAYERS: ReadonlySet<ScreenEdit['_tag']> = new Set(['insert', 'replace', 'setContent', 'setDocument'])

/** Skips an edit whose element is gone. Returns the edits that undo the others, in the order to apply them. */
export function applyEdits(document: Document, edits: readonly ScreenEdit[]): readonly ScreenEdit[] {
  const undo: ScreenEdit[] = []
  for (const edit of edits) {
    const inverse = applyEdit(document, edit)
    if (!inverse) continue
    undo.unshift(inverse)
    // New HTML may hold layers without a key. They get the same one in every copy.
    if (GIVES_LAYERS.has(edit._tag)) ensureKeys(document.body)
  }
  return undo
}
