import { designFilesUrl } from '@watchtower/shared/rpc/design'
import { COMPONENT_ATTRIBUTE } from '@watchtower/shared/schemas/design-library'

/** Names an element in every copy of a screen, so an edit finds it again in a newer version. */
export const KEY = 'data-el'
export const NAME = 'data-name'
export const LOCKED = 'data-locked'
/** Marks a box that takes in what is drawn or dropped on it. */
export const FRAME = 'data-frame'

/** Shows, only while editing, where a frame without a fill is. */
export const FRAME_OUTLINES = `:where([${FRAME}]:not([style*="background"])){outline:1px dashed rgb(113 113 122/60%);outline-offset:-1px}`

/** Adds styles to a page on the canvas without touching its elements. Returns how to take them away. */
export function adoptStyles(document: Document, css: string): () => void {
  const view = document.defaultView
  if (!view) return () => {}
  const sheet = new view.CSSStyleSheet()
  sheet.replaceSync(css)
  document.adoptedStyleSheets = [sheet, ...document.adoptedStyleSheets]
  return () => {
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter(item => item !== sheet)
  }
}
/** Holds the inline `display` a hidden element had. */
export const HIDDEN = 'data-hidden'

/** Elements that hold no drawing of their own. */
const NOT_LAYERS = new Set(['script', 'style', 'template', 'link', 'meta', 'title', 'noscript', 'br', 'wbr'])
/** Their children belong to them and are not edited one by one. */
const WHOLE = new Set(['svg', 'select', 'video', 'audio', 'picture', 'iframe', 'object'])

/** Copies come from other windows, where `instanceof` does not hold. */
export type LayerElement = HTMLElement | SVGSVGElement

export const tagOf = (element: Element): string => element.localName

const isLayer = (element: Element): element is LayerElement => !NOT_LAYERS.has(tagOf(element))

/** Not `children`, which an input of that name hides in a form. */
function childElements(element: Element | DocumentFragment): readonly Element[] {
  const children: Element[] = []
  for (let child = element.firstElementChild; child; child = child.nextElementSibling) children.push(child)
  return children
}

export const childLayers = (element: Element | DocumentFragment): readonly LayerElement[] =>
  'localName' in element && WHOLE.has(tagOf(element)) ? [] : childElements(element).filter(isLayer)

/** Names the page itself, for changes to what surrounds its layers. */
export const BODY = 'body'

export const newKey = (): string => crypto.randomUUID().slice(0, 8)

/**
 * Gives every layer a key. A layer without one gets it from its place, so two versions that share a structure share the
 * keys too, even when an agent wrote both without them.
 */
export function ensureKeys(root: Element): void {
  const used = new Set([BODY])
  const nameless: { readonly element: Element; readonly name: string }[] = []
  const visit = (parent: Element, path: string) => {
    for (const [index, element] of childLayers(parent).entries()) {
      const place = `${path}${path ? '-' : ''}${index}`
      const own = element.getAttribute(KEY)
      if (own && !used.has(own)) used.add(own)
      else nameless.push({ element, name: `${tagOf(element)}-${place}` })
      visit(element, place)
    }
  }
  visit(root, '')
  // After the keys that exist, so none of those has to change.
  for (const { element, name } of nameless) {
    let key = name
    for (let count = 2; used.has(key); count += 1) key = `${name}_${count}`
    used.add(key)
    element.setAttribute(KEY, key)
  }
}

/** The parsed copy runs nothing and loads nothing. */
export function openDocument(html: string): Document {
  const document = new DOMParser().parseFromString(html, 'text/html')
  ensureKeys(document.body)
  return document
}

export const serializeDocument = (document: Document): string =>
  `<!doctype html>\n${document.documentElement.outerHTML}\n`

/**
 * A page the app shows itself, with the policy and the address it would have if the server sent it. `screensUrl` is
 * where the server sends screens from.
 */
export function guardedHtml(html: string, screensUrl: string): string {
  const files = designFilesUrl(screensUrl)
  const policy = `default-src 'none'; style-src 'unsafe-inline'; img-src data: ${files}; font-src data: ${files}; form-action 'none'; base-uri ${screensUrl}/screen/`
  return `<!doctype html><meta http-equiv="content-security-policy" content="${policy}"><base href="${screensUrl}/screen/">${html}`
}

/** The HTML of a copy, which gets keys of its own. */
export function copyHtml(element: Element): { readonly key: string; readonly html: string } {
  const copy = element.cloneNode(true) as Element
  for (const item of [copy, ...copy.querySelectorAll(`[${KEY}]`)]) item.setAttribute(KEY, newKey())
  return { key: keyOf(copy), html: copy.outerHTML }
}

export const layerOf = (document: Document, key: string): LayerElement | null =>
  key === BODY ? document.body : document.body.querySelector<LayerElement>(`[${KEY}="${CSS.escape(key)}"]`)

export const keyOf = (element: Element): string =>
  element === element.ownerDocument.body ? BODY : (element.getAttribute(KEY) ?? '')

export const isLocked = (element: Element): boolean => element.closest(`[${LOCKED}]`) !== null

/** Null at the top of the screen. */
export const parentLayer = (element: Element): LayerElement | null =>
  element.parentElement && element.parentElement !== element.ownerDocument.body
    ? (element.parentElement as LayerElement)
    : null

const INLINE = new Set(['a', 'abbr', 'b', 'code', 'em', 'i', 'mark', 's', 'small', 'span', 'strong', 'sub', 'sup', 'u'])

/** True when the element holds words and nothing but words, so it can be typed into. */
export const isText = (element: Element): boolean =>
  (element.textContent ?? '').trim() !== '' &&
  !WHOLE.has(tagOf(element)) &&
  [...element.querySelectorAll('*')].every(child => tagOf(child) === 'br' || INLINE.has(tagOf(child)))

export type LayerKind = 'box' | 'text' | 'image' | 'vector'

export interface Layer {
  readonly key: string
  readonly name: string
  readonly kind: LayerKind
  readonly locked: boolean
  readonly hidden: boolean
  /** Made from a component. */
  readonly instance: boolean
  readonly children: readonly Layer[]
}

export const kindOf = (element: Element): LayerKind => {
  const tag = tagOf(element)
  if (tag === 'svg') return 'vector'
  if (tag === 'img' || tag === 'picture' || tag === 'video') return 'image'
  return isText(element) ? 'text' : 'box'
}

const TAG_NAMES: Readonly<Record<string, string>> = {
  a: 'Link',
  article: 'Article',
  aside: 'Aside',
  button: 'Button',
  footer: 'Footer',
  form: 'Form',
  header: 'Header',
  img: 'Image',
  input: 'Input',
  li: 'Item',
  main: 'Main',
  nav: 'Navigation',
  ol: 'List',
  section: 'Section',
  select: 'Select',
  svg: 'Vector',
  table: 'Table',
  textarea: 'Text area',
  ul: 'List',
}
const NAME_MAX_CHARS = 60

const words = (value: string): string => value.replace(/[-_\s]+/g, ' ').trim()

export function layerName(element: Element): string {
  const own = element.getAttribute(NAME) ?? element.getAttribute('aria-label') ?? element.getAttribute('alt')
  if (own?.trim()) return own.trim().slice(0, NAME_MAX_CHARS)
  if (isText(element)) return words(element.textContent ?? '').slice(0, NAME_MAX_CHARS)
  const known = TAG_NAMES[tagOf(element)]
  if (known) return known
  const label = words(element.getAttribute('id') || (element.getAttribute('class') ?? '').split(/\s/)[0] || '')
  // One or two letters are a shorthand of whoever wrote the page.
  if (label.length > 2) return label.charAt(0).toUpperCase() + label.slice(1)
  return firstWords(element) || 'Box'
}

const TEXT_NODES = 4

function firstWords(element: Element): string {
  const texts = element.ownerDocument.createTreeWalker(element, TEXT_NODES)
  while (texts.nextNode()) {
    const text = words(texts.currentNode.textContent ?? '')
    if (text && isLayer(texts.currentNode.parentElement ?? element)) return text.slice(0, NAME_MAX_CHARS)
  }
  return ''
}

/** The inline styles. Not `element.style`, which an input of that name hides in a form. */
export function inlineStyle(element: Element): CSSStyleDeclaration {
  const { style } = element.ownerDocument.createElement('div')
  style.cssText = element.getAttribute('style') ?? ''
  return style
}

const tagsOnly = (document: Document, element: Element): Element => {
  const copy = document.createElement(tagOf(element))
  if (tagOf(element) !== 'svg') copy.append(...childElements(element).map(child => tagsOnly(document, child)))
  return copy
}

/** Whether HTML can hold the layers in a place: a link in a link, for one, would leave it when the page loads again. */
export function nestingOf(layers: readonly Element[]): (parent: Element) => boolean {
  const known = new Map<Element, boolean>()
  return parent => {
    const answer = known.get(parent)
    if (answer !== undefined) return answer
    const document = new DOMParser().parseFromString('', 'text/html')
    let tree: readonly Element[] = layers.map(layer => tagsOnly(document, layer))
    for (let at: Element | null = parent; at && tagOf(at) !== BODY; at = at.parentElement) {
      const holder = document.createElement(tagOf(at))
      holder.append(...tree)
      tree = [holder]
    }
    document.body.append(...tree)
    const html = document.body.innerHTML
    const fits = new DOMParser().parseFromString(html, 'text/html').body.innerHTML === html
    known.set(parent, fits)
    return fits
  }
}

/** The element that HTML describes, or null when it is not one, with nothing beside it. */
export function onlyRoot(html: string): Element | null {
  const template = document.createElement('template')
  template.innerHTML = html
  const [root, ...others] = [...template.content.childNodes].filter(
    node => node.nodeType !== 3 || (node.textContent ?? '').trim() !== '',
  )
  return others.length === 0 && root?.nodeType === 1 ? (root as Element) : null
}

/** The HTML of a layer, or of the whole screen, as a person would write it. */
export function readableHtml(document: Document, key: string | null): string {
  const element = key === null ? document.documentElement : layerOf(document, key)
  if (!element) return ''
  const copy = element.cloneNode(true) as Element
  for (const item of [copy, ...copy.querySelectorAll(`[${KEY}]`)]) item.removeAttribute(KEY)
  return copy.outerHTML
}

export const layerTree = (parent: Element, parentName = ''): readonly Layer[] =>
  childLayers(parent).map(element => {
    const kind = kindOf(element)
    const own = layerName(element)
    // Boxes around the same first words would all have the same name.
    const name = kind === 'box' && own === parentName && !element.hasAttribute(NAME) ? 'Box' : own
    return {
      key: keyOf(element),
      name,
      kind,
      locked: element.hasAttribute(LOCKED),
      hidden: element.hasAttribute(HIDDEN),
      instance: element.hasAttribute(COMPONENT_ATTRIBUTE),
      children: kind === 'text' ? [] : layerTree(element, own),
    }
  })

/** One line of the layer list. */
export interface LayerRow {
  readonly layer: Layer
  readonly depth: number
  /** Null when it holds nothing. */
  readonly open: boolean | null
  readonly parentKey: string | null
}
