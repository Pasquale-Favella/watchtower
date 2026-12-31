import {
  COMPONENT_ATTRIBUTE,
  componentMark,
  type DesignComponentRef,
  designComponentRefSchema,
  SLOT_ATTRIBUTE,
} from '@watchtower/shared/schemas/design-library'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'

import { ensureKeys, inlineStyle, KEY, newKey } from './document.js'
import { DETACHED } from './sheets.js'

/** Names an element of a component in every revision and every instance. The root has none of its own. */
export const PART = 'data-component-part'
/** Marks the element whose content belongs to the instance. */
export const SLOT = SLOT_ATTRIBUTE

const decodeRef = Schema.decodeUnknownOption(designComponentRefSchema)

export function componentRefOf(element: Element): DesignComponentRef | null {
  const [componentId, revision] = element.getAttribute(COMPONENT_ATTRIBUTE)?.split(':') ?? []
  return Option.getOrNull(decodeRef({ componentId, revision: Number(revision) }))
}

/** The instance an element is in, or is. */
export const instanceOf = (element: Element): Element | null => element.closest(`[${COMPONENT_ATTRIBUTE}]`)

/** What belongs to the component itself: not what its slots hold, nor the components inside it. The root is first. */
export function ownElements(root: Element): readonly Element[] {
  if (root.hasAttribute(SLOT)) return [root]
  const visit = (parent: Element): readonly Element[] =>
    [...parent.children].flatMap(child => {
      if (child.hasAttribute(COMPONENT_ATTRIBUTE)) return []
      return child.hasAttribute(SLOT) ? [child] : [child, ...visit(child)]
    })
  return [root, ...visit(root)]
}

/** What an instance and its component have in common, without the parts of the components they hold. */
function partsOf(root: Element): ReadonlyMap<string, Element> {
  const parts = new Map([['', root]])
  const visit = (parent: Element) => {
    for (const child of parent.children) {
      const part = child.getAttribute(PART)
      if (part && !parts.has(part)) parts.set(part, child)
      if (!isClosed(child)) visit(child)
    }
  }
  if (!root.hasAttribute(SLOT)) visit(root)
  return parts
}

/** Its content is one thing: a slot's, or that of another component. */
export const isClosed = (element: Element): boolean =>
  element.hasAttribute(SLOT) || element.hasAttribute(COMPONENT_ATTRIBUTE)

/** The HTML of a component made from a layer, or from an instance that was changed. */
export function templateOf(element: Element): string {
  const template = element.cloneNode(true) as Element
  template.removeAttribute(COMPONENT_ATTRIBUTE)
  template.removeAttribute(PART)
  template.removeAttribute(DETACHED)
  const used = new Set<string>()
  const visit = (parent: Element) => {
    for (const child of parent.children) {
      const part = child.getAttribute(PART)
      // It goes into selectors as it is.
      const own = part && /^[\w-]+$/.test(part) && !used.has(part) ? part : newKey()
      used.add(own)
      child.setAttribute(PART, own)
      child.removeAttribute(DETACHED)
      if (!isClosed(child)) visit(child)
      // The page may give a look to what the slots of a component inside hold.
      else if (child.hasAttribute(COMPONENT_ATTRIBUTE))
        for (const slot of ownElements(child).filter(item => item.hasAttribute(SLOT))) visit(slot)
    }
  }
  if (!template.hasAttribute(SLOT)) visit(template)
  for (const item of [template, ...template.querySelectorAll(`[${KEY}]`)]) item.removeAttribute(KEY)
  return template.outerHTML
}

export function parseOne(document: Document, html: string): Element | null {
  const holder = document.createElement('template')
  holder.innerHTML = html
  return holder.content.firstElementChild
}

/** A new instance, with keys of its own. */
export function instantiate(document: Document, html: string, ref: DesignComponentRef): Element | null {
  const root = parseOne(document, html)
  if (!root) return null
  root.setAttribute(COMPONENT_ATTRIBUTE, componentMark(ref))
  for (const item of [root, ...root.querySelectorAll('*')]) item.setAttribute(KEY, newKey())
  return root
}

const bare = (element: Element): string => {
  const copy = element.cloneNode(true) as Element
  for (const item of copy.querySelectorAll(`[${KEY}]`)) item.removeAttribute(KEY)
  return copy.innerHTML
}
const ownText = (element: Element): string =>
  [...element.childNodes]
    .filter(node => node.nodeType === 3)
    .map(node => node.textContent?.trim())
    .join('\n')

export const namesIn = (style: CSSStyleDeclaration): readonly string[] =>
  Array.from({ length: style.length }, (_, index) => style.item(index))

/** Carries over the attributes and inline styles that the instance changed. */
function carryAttributes(own: Element, before: Element, next: Element): void {
  const names = new Set([...own.getAttributeNames(), ...before.getAttributeNames()])
  for (const kept of [KEY, PART, COMPONENT_ATTRIBUTE, 'style']) names.delete(kept)
  for (const name of names) {
    const value = own.getAttribute(name)
    if (value === before.getAttribute(name)) continue
    if (value === null) next.removeAttribute(name)
    else next.setAttribute(name, value)
  }
  const [mine, theirs, target] = [inlineStyle(own), inlineStyle(before), inlineStyle(next)]
  for (const name of new Set([mine, theirs].flatMap(namesIn))) {
    const [value, priority] = [mine.getPropertyValue(name), mine.getPropertyPriority(name)]
    if (value === theirs.getPropertyValue(name) && priority === theirs.getPropertyPriority(name)) continue
    if (value === '') target.removeProperty(name)
    else target.setProperty(name, value, priority)
  }
  if (target.length > 0) next.setAttribute('style', target.cssText)
  else next.removeAttribute('style')
  const key = own.getAttribute(KEY)
  if (key) next.setAttribute(KEY, key)
}

/** The child parts in order. What the user added has none, and stands for itself. */
const childrenOf = (element: Element, parts: ReadonlyMap<string, Element>): readonly (string | Element)[] =>
  [...element.children].map(child => {
    const part = child.getAttribute(PART)
    return part && parts.get(part) === child ? part : child
  })

/** Turns an instance that is part of another into one of this revision. Null when a revision it needs is not known. */
export type Lift = (instance: Element, ref: DesignComponentRef) => Element | null

/** Knows no revision but the one an instance already has. */
export const sameRevision: Lift = (instance, { revision }) =>
  componentRefOf(instance)?.revision === revision ? instance : null

/** An instance inside another has changes of its own, which are told apart in the newest of the three revisions. */
function mergeInner(own: Element, before: Element, next: Element, lift: Lift): Element {
  const sides = [own, before, next]
  const refs = sides.map(componentRefOf)
  const [first] = refs
  if (first && refs.every(ref => ref?.componentId === first.componentId)) {
    const revision = Math.max(...refs.map(ref => ref?.revision ?? 0))
    const [mine, theirs, target] = sides.map(side => lift(side, { ...first, revision }))
    if (mine && theirs && target) return merge(mine, theirs, target, lift)
  }
  const isSame =
    own.getAttribute(COMPONENT_ATTRIBUTE) === before.getAttribute(COMPONENT_ATTRIBUTE) && bare(own) === bare(before)
  if (!isSame) return own.cloneNode(true) as Element
  carryAttributes(own, before, next)
  return next
}

/** Writes to `next` what `own` changed since `before`: words, styles, attributes, slots, and layers added, removed or moved. */
function merge(instance: Element, before: Element, next: Element, lift: Lift): Element {
  const [own, old, result] = [partsOf(instance), partsOf(before), new Map(partsOf(next))]
  // The root carries the mark of its own component, which does not close it.
  const isOpen = (part: string, element: Element) => (part === '' ? !element.hasAttribute(SLOT) : !isClosed(element))
  const holdsParts = (part: string, element: Element) =>
    isOpen(part, element) && element.querySelector(`[${PART}]`) !== null
  /** Those that hold what the instance holds, in its order. */
  const taken = new Set<string>()

  for (const [part, target] of result) {
    const [mine, theirs] = [own.get(part), old.get(part)]
    if (!mine || !theirs) continue
    if (part !== '' && [mine, theirs, target].some(side => side.hasAttribute(COMPONENT_ATTRIBUTE))) {
      const merged = mergeInner(mine, theirs, target, lift)
      if (merged !== target) target.replaceWith(merged)
      result.set(part, merged)
      continue
    }
    carryAttributes(mine, theirs, target)
    // What the new revision has no parts for can only be taken as a whole.
    const whole = !holdsParts(part, target) || (!holdsParts(part, mine) && !holdsParts(part, theirs))
    const reworded = whole ? bare(mine) !== bare(theirs) : ownText(mine) !== ownText(theirs)
    if (!reworded) continue
    target.innerHTML = mine.innerHTML
    taken.add(part)
  }

  for (const [part, theirs] of old) if (theirs !== before && !own.has(part)) result.get(part)?.remove()

  for (const [part, mine] of own) {
    const [theirs, target] = [old.get(part), result.get(part)]
    if (taken.has(part) || !theirs || !target || !next.contains(target) || !isOpen(part, mine)) continue
    const now = childrenOf(mine, own)
    const then = childrenOf(theirs, old).filter(child => typeof child === 'string' && own.has(child))
    if (now.length === then.length && now.every((child, index) => child === then[index])) continue
    let last: Element | null = null
    for (const child of now) {
      const item = typeof child === 'string' ? result.get(child) : (child.cloneNode(true) as Element)
      if (!item || item.contains(target)) continue
      if (typeof child !== 'string') item.removeAttribute(PART)
      if (last) last.after(item)
      else target.prepend(item)
      last = item
    }
  }
  return next
}

/** An instance made again from another revision of its component, with what the user changed in it. Returns a new element. */
export function carryInstance(
  instance: Element,
  html: { readonly from: string; readonly to: string },
  ref: DesignComponentRef,
  lift: Lift = sameRevision,
): Element | null {
  const document = instance.ownerDocument
  const before = parseOne(document, html.from)
  const next = instantiate(document, html.to, ref)
  if (!before || !next) return null
  merge(instance, before, next, lift)
  const place = instance.getAttribute(PART)
  if (place !== null) next.setAttribute(PART, place)
  // Whatever is new in this revision gets a key, and the rest keeps its own.
  ensureKeys(next)
  return next
}
