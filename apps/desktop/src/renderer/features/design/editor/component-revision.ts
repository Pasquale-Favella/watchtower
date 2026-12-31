import {
  COMPONENT_ATTRIBUTE,
  componentMark,
  type DesignComponentContent,
  type DesignComponentId,
  type DesignComponentProperty,
  type DesignComponentRef,
} from '@watchtower/shared/schemas/design-library'

import { carryInstance, componentRefOf, instantiate, isClosed, parseOne, PART, SLOT, templateOf } from './component.js'
import {
  captureRules,
  mergeRule,
  ownSelector,
  propertiesIn,
  splitStyles,
  takeStyles,
  TEXT_PROPERTY,
  TOGGLE_PROPERTY,
  variantAttribute,
} from './component-capture.js'
import { ensureKeys, HIDDEN, inlineStyle, KEY, keyOf } from './document.js'
import type { ScreenEdit } from './edits.js'
import { componentSheet, SHEET, sheetsIn, unusedSheets } from './sheets.js'

/** The revision an instance should come from. */
export interface Latest {
  readonly revision: number
  readonly content: DesignComponentContent
}

const placeOf = (instance: Element): string => splitStyles(inlineStyle(instance).cssText).place
const setPlace = (instance: Element, place: string): void => {
  if (place === '') return
  const { look } = splitStyles(inlineStyle(instance).cssText)
  instance.setAttribute('style', [look, place].filter(text => text !== '').join(' '))
}

const slotsIn = (root: Element): readonly Element[] =>
  [root, ...root.querySelectorAll(`[${SLOT}]`)].filter(element => element.hasAttribute(SLOT))

/** Fills the slots of `to` with what those of `from` hold. */
function fillSlots(from: Element, to: Element): void {
  const filled = new Map(slotsIn(from).map(slot => [slot.getAttribute(SLOT), slot]))
  for (const slot of slotsIn(to)) {
    const own = filled.get(slot.getAttribute(SLOT))
    if (own) slot.innerHTML = own.innerHTML
  }
}

const variantsOf = (properties: readonly DesignComponentProperty[]) =>
  properties.filter(property => property._tag === 'variant')

/** The rules that hold an instance's look: those of its variants when it shows any. */
const variantOf = (instance: Element, properties: readonly DesignComponentProperty[]): string =>
  variantsOf(properties)
    .map(({ name, value }) => ({ attribute: variantAttribute(name), value }))
    .filter(({ attribute, value }) => (instance.getAttribute(attribute) ?? value) !== value)
    .map(({ attribute }) => `[${attribute}="${instance.getAttribute(attribute)}"]`)
    .join('')

/** Everything of an element that its component decides, in one text. */
function essence(element: Element, properties: readonly DesignComponentProperty[], isRoot = true): string {
  const ignored = new Set([KEY, COMPONENT_ATTRIBUTE, 'style'])
  if (isRoot) for (const { name } of variantsOf(properties)) ignored.add(variantAttribute(name))
  if (isRoot) ignored.add(PART)
  const text = isRoot ? splitStyles(inlineStyle(element).cssText).look : inlineStyle(element).cssText
  const toggles = element.hasAttribute(TOGGLE_PROPERTY)
  if (toggles) ignored.add(HIDDEN)
  const attributes = element
    .getAttributeNames()
    .filter(name => !ignored.has(name))
    .sort()
    .map(name => `${name}=${element.getAttribute(name)}`)
  const inside =
    element.hasAttribute(SLOT) || element.hasAttribute(TEXT_PROPERTY)
      ? ''
      : [...element.childNodes]
          .map(node =>
            node.nodeType === 1 ? essence(node as Element, properties, false) : (node.textContent ?? '').trim(),
          )
          .join('')
  return `<${[element.localName, ...attributes, toggles ? '' : text].join(' ')}>${inside}</>`
}

/** Whether the user changed more than what the component offers to change. */
export function isChanged(instance: Element, { html, properties }: DesignComponentContent): boolean {
  const template = parseOne(instance.ownerDocument, html)
  return template !== null && essence(instance, properties) !== essence(template, properties)
}

/** What a push may add to the component on the way. */
export interface Addition {
  readonly mark?: { readonly key: string; readonly attribute: string; readonly name: string }
  readonly properties?: (own: readonly DesignComponentProperty[]) => readonly DesignComponentProperty[]
  /** The option of a variant that the instance's look is for. */
  readonly variant?: { readonly name: string; readonly option: string }
}

/**
 * The next revision of a component, from an instance that was changed. The instance must be on the canvas, because the
 * page's rules are read for the layers that were added to it.
 */
export function revise(
  instance: Element,
  before: DesignComponentContent,
  { mark, variant: chosen, properties: change }: Addition = {},
): DesignComponentContent | null {
  const properties = change?.(before.properties) ?? before.properties
  const source = parseOne(instance.ownerDocument, before.html)
  const marked = instance.cloneNode(true) as Element
  if (mark) {
    const element = keyOf(marked) === mark.key ? marked : marked.querySelector(`[${KEY}="${CSS.escape(mark.key)}"]`)
    element?.setAttribute(mark.attribute, mark.name)
  }
  if (chosen) marked.setAttribute(variantAttribute(chosen.name), chosen.option)
  const template = parseOne(instance.ownerDocument, templateOf(marked))
  if (!source || !template) return null
  fillSlots(source, template)
  const added = captureRules(instance, template, element => !element.hasAttribute(PART))
  const variant = variantOf(marked, properties)
  let css = [before.css, ...added].join('\n')
  for (const { part, look } of takeStyles(template)) css = mergeRule(css, ownSelector(part, variant), look)
  for (const { name } of variantsOf(properties)) template.removeAttribute(variantAttribute(name))
  return { html: template.outerHTML, css, properties: propertiesIn(template, properties) }
}

/** Gives the parts their names in the instance too, so that the next revision finds them. */
function named(instance: Element, html: string): Element {
  const copy = instance.cloneNode(true) as Element
  const template = parseOne(instance.ownerDocument, html)
  const visit = (own: Element, twin: Element) => {
    if (own !== copy && isClosed(own)) return
    for (const [index, child] of [...own.children].entries()) {
      const other = twin.children[index]
      const part = other?.getAttribute(PART)
      if (!other || !part) continue
      child.setAttribute(PART, part)
      visit(child, other)
    }
  }
  if (template) visit(copy, template)
  return copy
}

/** The instance a component was made or revised from: nothing of its own but its place, its variant and its slots. */
export function settleInstance(
  instance: Element,
  { html, properties }: DesignComponentContent,
  ref: DesignComponentRef,
): Element | null {
  const own = named(instance, html)
  // Each element of its own look is in the component now, so there is nothing to carry over.
  const next = carryInstance(own, { from: own.outerHTML, to: html }, ref)
  if (!next) return null
  fillSlots(own, next)
  setPlace(next, placeOf(own))
  for (const { name } of variantsOf(properties)) {
    const value = own.getAttribute(variantAttribute(name))
    if (value !== null) next.setAttribute(variantAttribute(name), value)
  }
  ensureKeys(next)
  return next
}

/** As the component is, but in the same place, with the same variant and slots. */
export function resetInstance(instance: Element, content: DesignComponentContent): Element | null {
  const ref = componentRefOf(instance)
  const next = ref && instantiate(instance.ownerDocument, content.html, ref)
  if (!next) return null
  next.setAttribute(KEY, keyOf(instance))
  fillSlots(instance, next)
  setPlace(next, placeOf(instance))
  for (const { name } of variantsOf(content.properties)) {
    const value = instance.getAttribute(variantAttribute(name))
    if (value !== null) next.setAttribute(variantAttribute(name), value)
  }
  return next
}

/** Every revision that a page's instances come from, or that one of them would need. */
export const refsIn = (root: ParentNode): readonly DesignComponentRef[] => {
  const refs = [...root.querySelectorAll(`[${COMPONENT_ATTRIBUTE}]`)].map(componentRefOf).filter(ref => ref !== null)
  return [...new Map(refs.map(ref => [componentMark(ref), ref])).values()]
}

export type Contents = ReadonlyMap<string, DesignComponentContent>

const isNested = (element: Element, roots: ReadonlySet<Element>): boolean => {
  for (let at = element.parentElement; at; at = at.parentElement) if (roots.has(at)) return true
  return false
}

/** Brings the outdated instances of a page up to date. `contents` holds the revisions they were made from. */
export function updateEdits(
  document: Document,
  latest: ReadonlyMap<DesignComponentId, Latest>,
  contents: Contents,
): readonly ScreenEdit[] {
  const page = document.cloneNode(true) as Document
  const changed = new Set<Element>()
  // The inner ones first, so that an outer one takes them along.
  for (const instance of [...page.body.querySelectorAll(`[${COMPONENT_ATTRIBUTE}]`)].reverse()) {
    const ref = componentRefOf(instance)
    const to = ref && latest.get(ref.componentId)
    const from = ref && contents.get(componentMark(ref))
    if (!ref || !to || !from || to.revision <= ref.revision) continue
    const next = carryInstance(
      instance,
      { from: from.html, to: to.content.html },
      { componentId: ref.componentId, revision: to.revision },
    )
    if (!next) continue
    instance.replaceWith(next)
    changed.delete(instance)
    changed.add(next)
  }
  const roots = new Set([...changed].filter(element => page.contains(element) && !isNested(element, changed)))
  if (roots.size === 0) return []
  return [
    ...[...roots].map(element => ({ _tag: 'replace', key: keyOf(element), html: element.outerHTML }) as const),
    ...missingSheets(page, latest, contents),
    ...unusedSheets(page),
  ]
}

/** The sheets that the instances of a page need and it does not have. */
export function missingSheets(
  page: Document | DocumentFragment,
  latest: ReadonlyMap<DesignComponentId, Latest>,
  contents: Contents,
): readonly ScreenEdit[] {
  const known = new Set(sheetsIn(page).map(sheet => sheet.getAttribute(SHEET)))
  return refsIn(page).flatMap(ref => {
    const mark = componentMark(ref)
    if (known.has(mark)) return []
    const newest = latest.get(ref.componentId)
    const content = newest?.revision === ref.revision ? newest.content : contents.get(mark)
    return content ? [componentSheet(ref, content.css)] : []
  })
}
