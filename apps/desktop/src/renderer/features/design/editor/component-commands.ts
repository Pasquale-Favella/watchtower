import {
  COMPONENT_ATTRIBUTE,
  componentMark,
  type DesignComponentContent,
  type DesignComponentId,
  designComponentIdSchema,
  type DesignComponentProperty,
  type DesignComponentRef,
  type DesignLibrary,
} from '@watchtower/shared/schemas/design-library'
import type { AtomRegistry } from 'effect/reactivity/AtomRegistry'
import { toast } from 'sonner'

import { designNavigationAtom } from '../design-navigation-atoms.js'
import { refsOfHtml } from '../library/component-contents.js'
import { applyLibrary, readComponents } from '../library/use-library.js'
import { carryInstance, componentRefOf, instantiate, SLOT } from './component.js'
import { captureComponent, TEXT_PROPERTY, TOGGLE_PROPERTY, variantAttribute } from './component-capture.js'
import {
  type Addition,
  FIRST_OPTION,
  latestIn,
  missingSheets,
  pushEdits,
  refsIn,
  type Removal,
  resetInstance,
  revise,
  settleInstance,
  updateEdits,
  withoutPart,
} from './component-revision.js'
import { BODY, isLocked, keyOf, layerOf } from './document.js'
import { addedBy, type ScreenEdit } from './edits.js'
import { hiddenEdits, pasteLayers, type Target } from './layer-commands.js'
import { libraryEdits } from './library-edits.js'
import { componentSheet, DETACHED, SHEET, unusedSheets } from './sheets.js'

/** What the commands on components need beside the selection. */
export interface ComponentPlace {
  readonly registry: AtomRegistry
  readonly library: DesignLibrary
}

const GONE = 'The component was deleted, or this revision of it is no longer kept.'

/** The only selected layer, on the canvas. */
const selectedOn = ({ editor, screen, keys }: Target): Element | null => {
  const document = editor.liveOf(screen.id)
  const [key] = keys
  return document && key !== undefined && key !== BODY && keys.length === 1 ? layerOf(document, key) : null
}

export const canMakeComponent = (target: Target): boolean => {
  const layer = selectedOn(target)
  return layer !== null && componentRefOf(layer) === null && !isLocked(layer)
}

/** Another edit may have changed the layer while the library was being written. */
const replaceIfSame = (
  target: Target,
  before: Element,
  label: string,
  edits: (page: Document) => readonly ScreenEdit[],
) => {
  const page = target.editor.documentOf(target.screen.id)
  const now = target.editor.liveOf(target.screen.id)
  if (page && now && layerOf(now, keyOf(before))?.outerHTML === before.outerHTML) {
    target.editor.edit(target.screen.id, { label, edits: edits(page) })
    return true
  }
  toast.info('The component was saved, but this layer changed meanwhile', {
    id: 'design:component',
    description: 'It stays as it is.',
  })
  return false
}

/** The page as it will be once the instance is in place. */
const replaced = (page: Document, instance: Element): Document => {
  const next = page.cloneNode(true) as Document
  layerOf(next, keyOf(instance))?.replaceWith(next.importNode(instance, true))
  return next
}

export async function makeComponent({ registry, library }: ComponentPlace, target: Target, name: string) {
  const layer = selectedOn(target)?.cloneNode(true) as Element | undefined
  const live = selectedOn(target)
  const content = live && captureComponent(live, name)
  if (!layer || !content) return
  const ref = { componentId: designComponentIdSchema.make(crypto.randomUUID()), revision: 1 }
  const instance = settleInstance(layer, content, ref)
  if (!instance) return
  const saved = await applyLibrary(registry, library.projectId, "Couldn't make the component", [
    { _tag: 'addComponent', componentId: ref.componentId, name, content },
  ])
  if (!saved) return
  replaceIfSame(target, layer, 'Made a component', page => [
    { _tag: 'replace', key: keyOf(layer), html: instance.outerHTML },
    componentSheet(ref, content.css),
    ...unusedSheets(replaced(page, instance)),
  ])
}

const refuse = (description: string) =>
  void toast.info("This component can't be updated", { id: 'design:component', description })

const outdatedIn = (page: Document, { componentId, revision }: DesignComponentRef): number =>
  [...page.querySelectorAll(`[${COMPONENT_ATTRIBUTE}]`)].filter(item => {
    const own = componentRefOf(item)
    return own?.componentId === componentId && own.revision < revision
  }).length

/** Says how many copies stay behind, because nothing on this screen shows it. */
function reportPush({ registry }: ComponentPlace, { projectId, components }: DesignLibrary, id: string, here: number) {
  const component = components.find(item => item.id === id)
  if (!component) return
  const behind = component.outdatedCount - here
  toast.success(`Updated ${component.name}`, {
    id: 'design:component',
    ...(behind > 0 && {
      description: `${behind} ${behind === 1 ? 'copy on another screen shows' : 'copies on other screens show'} the old one.`,
      action: {
        label: 'Review',
        onClick: () => registry.set(designNavigationAtom, { projectId, designId: null, pageId: null, shared: true }),
      },
    }),
  })
}

/** Writes the next revision of the instance's component, and brings the copies on this screen along. */
async function push(
  place: ComponentPlace,
  target: Target,
  selected: Element,
  revised: (instance: Element, content: DesignComponentContent) => DesignComponentContent | null,
  /** The instance as it belongs to the revision `to`. */
  settle: (
    copy: Element,
    from: DesignComponentContent,
    to: DesignComponentContent,
    ref: DesignComponentRef,
  ) => Element | null,
) {
  const { registry, library } = place
  const ref = componentRefOf(selected)
  const known = target.editor.documentOf(target.screen.id)
  if (!ref || !known) return
  const read = await readComponents(registry, refsIn(known), library)
  // The page may have loaded again while the library was read.
  const live = target.editor.liveOf(target.screen.id)
  const instance = live && layerOf(live, keyOf(selected))
  const content = read?.get(componentMark(ref))
  if (!read || !instance || componentRefOf(instance)?.revision !== ref.revision) return
  const next = content ? revised(instance, content) : null
  if (!content || !next) return refuse(GONE)
  const before = instance.cloneNode(true) as Element
  const settled = settle(instance.cloneNode(true) as Element, content, next, { ...ref, revision: ref.revision + 1 })
  if (!settled) return
  if (await holdsItself(place, next, ref)) return refuse('It would hold a copy of itself.')
  const saved = await applyLibrary(registry, library.projectId, "Couldn't update the component", [
    { _tag: 'writeComponent', componentId: ref.componentId, baseRevision: ref.revision, content: next },
  ])
  if (!saved) return
  const pushed = { componentId: ref.componentId, revision: ref.revision + 1, content: next }
  const page = target.editor.documentOf(target.screen.id)
  // Before the edit, which changes this very page.
  const here = page ? outdatedIn(page, pushed) : 0
  const isDone = replaceIfSame(target, before, 'Updated a component', now => [
    { _tag: 'replace', key: keyOf(before), html: settled.outerHTML },
    ...pushEdits(now, settled, pushed, read),
  ])
  if (isDone) reportPush(place, saved, ref.componentId, here)
}

/** Its own copies would never be up to date. */
async function holdsItself(
  { registry }: ComponentPlace,
  { html }: DesignComponentContent,
  { componentId }: DesignComponentRef,
): Promise<boolean> {
  const inside = refsOfHtml(html)
  const contents = await readComponents(registry, inside)
  const all = [...inside, ...[...(contents?.values() ?? [])].flatMap(content => refsOfHtml(content.html))]
  return all.some(ref => ref.componentId === componentId)
}

/** Writes what was changed in an instance back to its component. */
export const pushInstance = (place: ComponentPlace, target: Target, instance: Element, addition: Addition = {}) =>
  push(
    place,
    target,
    instance,
    (live, content) => revise(live, content, addition),
    (copy, _, to, ref) => {
      if (addition.variant) copy.setAttribute(variantAttribute(addition.variant.name), addition.variant.option)
      return settleInstance(copy, to, ref)
    },
  )

/** Takes a property away, or an option of a variant. What an instance changed stays its own. */
export const removeFrom = (place: ComponentPlace, target: Target, instance: Element, removal: Removal) =>
  push(
    place,
    target,
    instance,
    (_, content) => withoutPart(content, removal),
    (copy, from, to, ref) => {
      const attribute = variantAttribute(removal.name)
      if (removal.option === null || copy.getAttribute(attribute) === removal.option) copy.removeAttribute(attribute)
      return carryInstance(copy, { from: from.html, to: to.html }, ref)
    },
  )

/** Brings every instance on the screen up to date, or only those of one component. */
export async function updateInstances({ registry, library }: ComponentPlace, target: Target, only?: DesignComponentId) {
  const page = target.editor.documentOf(target.screen.id)
  const contents = page && (await readComponents(registry, refsIn(page), library))
  const now = target.editor.documentOf(target.screen.id)
  if (!contents || !now) return
  const latest = new Map([...latestIn(library, contents)].filter(([id]) => only === undefined || id === only))
  const edits = updateEdits(now, latest, contents)
  if (edits.length === 0) return
  const added = libraryEdits(library, now, edits.map(addedBy).join('\n'))
  target.editor.edit(target.screen.id, { label: 'Updated from the component', edits: [...edits, ...added] })
}

/** Returns the keys to select. */
export async function insertComponent(place: ComponentPlace, target: Target, componentId: DesignComponentId) {
  const newest = place.library.components.find(({ id }) => id === componentId)
  if (!newest) return null
  const ref = { componentId, revision: newest.revision }
  const contents = await readComponents(place.registry, [ref])
  const page = target.editor.documentOf(target.screen.id)
  const content = contents?.get(componentMark(ref))
  if (!contents || !content || !page) return null
  const instance = instantiate(page, content.html, ref)
  if (!instance) return null
  const holder = page.createDocumentFragment()
  holder.append(instance)
  const sheets = missingSheets(holder, contents).map(({ name, css }) => {
    const sheet = page.createElement('style')
    sheet.setAttribute(SHEET, name)
    sheet.textContent = css
    return sheet.outerHTML
  })
  return pasteLayers(target, place.library, [...sheets, instance.outerHTML].join(''), 'Inserted')
}

/** Its words, styles and parts are the user's from now on. */
export function detachInstance({ editor, screen }: Target, instance: Element): void {
  const ref = componentRefOf(instance)
  if (!ref) return
  const key = keyOf(instance)
  editor.edit(screen.id, {
    label: 'Detached from the component',
    edits: [
      { _tag: 'setAttribute', key, name: COMPONENT_ATTRIBUTE, value: null },
      { _tag: 'setAttribute', key, name: DETACHED, value: componentMark(ref) },
    ],
  })
}

export async function restoreInstance({ registry }: ComponentPlace, target: Target, instance: Element) {
  const ref = componentRefOf(instance)
  const contents = ref && (await readComponents(registry, [ref]))
  const content = ref && contents?.get(componentMark(ref))
  const next = content && resetInstance(instance, content)
  if (!next) return
  target.editor.edit(target.screen.id, {
    label: 'Reset to the component',
    edits: [{ _tag: 'replace', key: keyOf(instance), html: next.outerHTML }],
  })
}

const escaped = (text: string): string => {
  const holder = document.createElement('p')
  holder.textContent = text
  return holder.innerHTML
}

export function setProperty({ editor, screen }: Target, instance: Element, property: DesignComponentProperty): void {
  const label = 'Changed a property'
  if (property._tag === 'variant') {
    const edit = {
      _tag: 'setAttribute',
      key: keyOf(instance),
      name: variantAttribute(property.name),
      value: property.value,
    } as const
    editor.edit(screen.id, { label, edits: [edit] })
    return
  }
  const attribute = property._tag === 'text' ? TEXT_PROPERTY : TOGGLE_PROPERTY
  const selector = `[${attribute}="${CSS.escape(property.name)}"]`
  const element = instance.matches(selector) ? instance : instance.querySelector(selector)
  if (!element) return
  const key = keyOf(element)
  const edits: readonly ScreenEdit[] =
    property._tag === 'text'
      ? [{ _tag: 'setContent', key, html: escaped(property.value) }]
      : hiddenEdits(element, !property.value)
  if (edits.length > 0) editor.edit(screen.id, { label, edits })
}

export const PROPERTY_KINDS = { text: TEXT_PROPERTY, toggle: TOGGLE_PROPERTY, slot: SLOT } as const
export type PropertyKind = keyof typeof PROPERTY_KINDS

/** Adds an option to a variant, or a variant with its first two options, and gives it the look of the instance. */
export function addVariant(place: ComponentPlace, target: Target, instance: Element, name: string, option: string) {
  return pushInstance(place, target, instance, {
    variant: { name, option },
    properties: own => {
      const known = own.find(property => property.name === name)
      return known?._tag === 'variant'
        ? own.map(property => (property === known ? { ...known, options: [...known.options, option] } : property))
        : [...own, { _tag: 'variant', name, options: [FIRST_OPTION, option], value: FIRST_OPTION }]
    },
  })
}

/** Lets each instance choose the words, the presence or the content of a layer. */
export function addProperty(
  place: ComponentPlace,
  target: Target,
  instance: Element,
  layer: Element,
  kind: PropertyKind,
  name: string,
) {
  const added: readonly DesignComponentProperty[] =
    kind === 'slot' ? [] : [kind === 'text' ? { _tag: kind, name, value: '' } : { _tag: kind, name, value: true }]
  return pushInstance(place, target, instance, {
    mark: { key: keyOf(layer), attribute: PROPERTY_KINDS[kind], name },
    properties: own => [...own, ...added],
  })
}
