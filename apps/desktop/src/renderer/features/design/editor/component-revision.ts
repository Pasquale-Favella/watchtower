import {
  COMPONENT_ATTRIBUTE,
  componentMark,
  type DesignComponentContent,
  type DesignComponentId,
  type DesignComponentProperty,
  type DesignComponentRef,
  type DesignLibrary,
} from '@watchtower/shared/schemas/design-library'

import {
  carryInstance,
  componentRefOf,
  instantiate,
  isClosed,
  type Lift,
  ownElements,
  parseOne,
  PART,
  SLOT,
  templateOf,
} from './component.js'
import {
  captureRules,
  dropUnknownVariants,
  mergeRule,
  ownSelector,
  partOf,
  propertiesIn,
  splitStyles,
  takeStyles,
  TEXT_PROPERTY,
  TOGGLE_PROPERTY,
  variantAttribute,
  withoutVariant,
} from './component-capture.js'
import { ensureKeys, HIDDEN, inlineStyle, KEY, keyOf, layerOf } from './document.js'
import type { ScreenEdit, SheetEdit } from './edits.js'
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

const slotsIn = (root: Element): readonly Element[] => ownElements(root).filter(element => element.hasAttribute(SLOT))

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
    .map(({ name, options, value }) => {
      const own = instance.getAttribute(variantAttribute(name)) ?? value
      return own !== value && options.includes(own) ? `[${variantAttribute(name)}="${own}"]` : ''
    })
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
  if (!template) return false
  const own = instance.cloneNode(true) as Element
  for (const inner of own.querySelectorAll(`[${COMPONENT_ATTRIBUTE}][${PART}]`)) {
    // One that came along with a later revision of its own component is not a change to this one.
    const twin = template.querySelector(`[${PART}="${CSS.escape(inner.getAttribute(PART) ?? '')}"]`)
    const [ref, other] = [componentRefOf(inner), twin && componentRefOf(twin)]
    if (twin && ref && ref.componentId === other?.componentId && ref.revision !== other.revision)
      inner.replaceWith(twin.cloneNode(true))
  }
  return essence(own, properties) !== essence(template, properties)
}

/** What an instance shows of a variant that nobody chose. */
export const FIRST_OPTION = 'default'

/** What a push may add to the component on the way. */
export interface Addition {
  readonly mark?: { readonly key: string; readonly attribute: string; readonly name: string }
  readonly properties?: (own: readonly DesignComponentProperty[]) => readonly DesignComponentProperty[]
  /** The option of a variant that the instance's look is for. */
  readonly variant?: { readonly name: string; readonly option: string }
}

/** What a push takes away: a property, or one option of a variant. */
export interface Removal {
  readonly name: string
  readonly option: string | null
}

const NAMING = [SLOT, TEXT_PROPERTY, TOGGLE_PROPERTY]

const withoutProperty = (
  properties: readonly DesignComponentProperty[],
  { name, option }: Removal,
): readonly DesignComponentProperty[] =>
  option === null
    ? properties.filter(property => property.name !== name)
    : properties.map(property =>
        property._tag === 'variant' && property.name === name
          ? { ...property, options: property.options.filter(item => item !== option) }
          : property,
      )

/** The next revision of a component without one of its properties, whatever the copies on the page look like. */
export function withoutPart(content: DesignComponentContent, removal: Removal): DesignComponentContent | null {
  const template = parseOne(document, content.html)
  if (!template) return null
  const { name, option } = removal
  if (option === null) for (const attribute of NAMING) partOf(template, attribute, name)?.removeAttribute(attribute)
  return {
    // What was in a slot has no names yet.
    html: templateOf(template),
    css: content.properties.some(property => property._tag === 'variant' && property.name === name)
      ? withoutVariant(content.css, name, option)
      : content.css,
    properties: withoutProperty(content.properties, removal),
  }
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

/** Every revision that the instances in it come from. */
export const refsIn = (root: ParentNode): readonly DesignComponentRef[] => {
  const refs = [...root.querySelectorAll(`[${COMPONENT_ATTRIBUTE}]`)].map(componentRefOf).filter(ref => ref !== null)
  return [...new Map(refs.map(ref => [componentMark(ref), ref])).values()]
}

const refsOf = (element: Element): readonly DesignComponentRef[] => {
  const own = componentRefOf(element)
  return own ? [own, ...refsIn(element)] : refsIn(element)
}

/** Revisions by their marks. */
export type Contents = ReadonlyMap<string, DesignComponentContent>

/** The revisions that the library has now, as far as `contents` holds them. */
export const latestIn = (
  { components }: Pick<DesignLibrary, 'components'>,
  contents: Contents,
): ReadonlyMap<DesignComponentId, Latest> =>
  new Map(
    components.flatMap(({ id, revision }) => {
      const content = contents.get(componentMark({ componentId: id, revision }))
      return content ? [[id, { revision, content }] as const] : []
    }),
  )

const liftFrom = (contents: Contents): Lift => {
  const lift: Lift = (instance, ref) => {
    const own = componentRefOf(instance)
    if (own?.revision === ref.revision) return instance
    const [from, to] = [own && contents.get(componentMark(own)), contents.get(componentMark(ref))]
    const next = from && to ? carryInstance(instance, { from: from.html, to: to.html }, ref, lift) : null
    if (next && to) dropUnknownVariants(next, to.properties)
    return next
  }
  return lift
}

/** Ends an update of components that hold each other. */
const DEPTH_MAX = 20

/** Brings the outdated instances of a page up to date. Refuses one whose new look is not in `contents`. */
export function updateEdits(
  document: Document,
  latest: ReadonlyMap<DesignComponentId, Latest>,
  contents: Contents,
): readonly ScreenEdit[] {
  const page = document.cloneNode(true) as Document
  const lift = liftFrom(contents)
  const hasSheets = (root: Element) => {
    const known = new Set(sheetsIn(page).map(sheet => sheet.getAttribute(SHEET)))
    return refsOf(root).every(ref => known.has(componentMark(ref)) || contents.has(componentMark(ref)))
  }
  const updated = (instance: Element, ref: DesignComponentRef): Element | null => {
    const to = latest.get(ref.componentId)
    if (!to || to.revision <= ref.revision || !contents.has(componentMark(ref))) return null
    const next = lift(instance, { ...ref, revision: to.revision })
    return next && hasSheets(next) ? next : null
  }
  const changed: Element[] = []
  // From the outside in, because an outer one may bring along another revision of those inside.
  const visit = (parent: Element, isInside: boolean, depth: number) => {
    for (const child of [...parent.children]) {
      const ref = componentRefOf(child)
      const next = ref && depth < DEPTH_MAX ? updated(child, ref) : null
      if (next) {
        child.replaceWith(next)
        if (!isInside) changed.push(next)
      }
      visit(next ?? child, isInside || next !== null, ref ? depth + 1 : depth)
    }
  }
  visit(page.body, false, 0)
  if (changed.length === 0) return []
  return [
    ...changed.map(element => ({ _tag: 'replace', key: keyOf(element), html: element.outerHTML }) as const),
    ...missingSheets(page, contents),
    ...unusedSheets(page),
  ]
}

/** The sheets that the instances of a page need and it does not have. */
export function missingSheets(page: Document | DocumentFragment, contents: Contents): readonly SheetEdit[] {
  const known = new Set(sheetsIn(page).map(sheet => sheet.getAttribute(SHEET)))
  return refsIn(page).flatMap(ref => {
    const content = known.has(componentMark(ref)) ? undefined : contents.get(componentMark(ref))
    return content ? [componentSheet(ref, content.css)] : []
  })
}

/** What a page needs after one of its instances was pushed: its sheet, and the same revision in the other instances. */
export function pushEdits(
  document: Document,
  settled: Element,
  { componentId, ...latest }: Latest & { readonly componentId: DesignComponentId },
  contents: Contents,
): readonly ScreenEdit[] {
  const page = document.cloneNode(true) as Document
  layerOf(page, keyOf(settled))?.replaceWith(page.importNode(settled, true))
  const ref = { componentId, revision: latest.revision }
  const known = new Map([...contents, [componentMark(ref), latest.content]])
  const edits = updateEdits(page, new Map([[componentId, latest]]), known)
  return [componentSheet(ref, latest.content.css), ...(edits.length > 0 ? edits : unusedSheets(page))]
}
