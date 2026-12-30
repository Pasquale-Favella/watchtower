/** Names an element in every copy of a screen, so an edit finds it again in a newer version. */
export const KEY = 'data-el'
export const NAME = 'data-name'
export const LOCKED = 'data-locked'
/** Holds the inline `display` a hidden element had. */
export const HIDDEN = 'data-hidden'

/** Elements that hold no drawing of their own. */
const NOT_LAYERS = new Set(['script', 'style', 'template', 'link', 'meta', 'title', 'noscript', 'br', 'wbr'])
/** Their children belong to them and are not edited one by one. */
const WHOLE = new Set(['svg', 'select', 'video', 'audio', 'picture', 'iframe', 'object'])

/** Copies come from other windows, where `instanceof` does not hold. */
export type LayerElement = HTMLElement | SVGSVGElement

export const tagOf = (element: Element): string => element.localName

export const isLayer = (element: Element): element is LayerElement => !NOT_LAYERS.has(tagOf(element))

export const childLayers = (element: Element): readonly LayerElement[] =>
  WHOLE.has(tagOf(element)) ? [] : [...element.children].filter(isLayer)

/** Names the page itself, for changes to what surrounds its layers. */
export const BODY = 'body'

export const newKey = (): string => crypto.randomUUID().slice(0, 8)

/**
 * Gives every layer a key. A layer without one gets it from its place, so two versions that share a structure share the
 * keys too, even when an agent wrote both without them.
 */
export function ensureKeys(root: Element): void {
  const used = new Set([BODY])
  const visit = (parent: Element, path: string) => {
    for (const [index, element] of childLayers(parent).entries()) {
      const place = `${path}${path ? '-' : ''}${index}`
      const own = element.getAttribute(KEY)
      let key = own && !used.has(own) ? own : `${tagOf(element)}-${place}`
      while (used.has(key)) key = newKey()
      used.add(key)
      if (key !== own) element.setAttribute(KEY, key)
      visit(element, place)
    }
  }
  visit(root, '')
}

/** The parsed copy runs nothing and loads nothing. */
export function openDocument(html: string): Document {
  const document = new DOMParser().parseFromString(html, 'text/html')
  ensureKeys(document.body)
  return document
}

export const serializeDocument = (document: Document): string =>
  `<!doctype html>\n${document.documentElement.outerHTML}\n`

/** The same policy the server sends with a screen, for the copy that is edited in place. */
const POLICY =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'; base-uri 'none'"

export const editableHtml = (document: Document): string =>
  `<!doctype html><meta http-equiv="content-security-policy" content="${POLICY}">${document.documentElement.outerHTML}`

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
  const label = words(element.id || (element.getAttribute('class') ?? '').split(/\s/)[0] || '')
  // One or two letters are a shorthand of whoever wrote the page.
  return label.length > 2 ? label.charAt(0).toUpperCase() + label.slice(1) : 'Box'
}

/** The HTML of a layer, or of the whole screen, as a person would write it. */
export function readableHtml(document: Document, key: string | null): string {
  const element = key === null ? document.documentElement : layerOf(document, key)
  if (!element) return ''
  const copy = element.cloneNode(true) as Element
  for (const item of [copy, ...copy.querySelectorAll(`[${KEY}]`)]) item.removeAttribute(KEY)
  return copy.outerHTML
}

export const layerTree = (parent: Element): readonly Layer[] =>
  childLayers(parent).map(element => {
    const kind = kindOf(element)
    return {
      key: keyOf(element),
      name: layerName(element),
      kind,
      locked: element.hasAttribute(LOCKED),
      hidden: element.hasAttribute(HIDDEN),
      children: kind === 'text' ? [] : layerTree(element),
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
