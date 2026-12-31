import {
  COMPONENT_ATTRIBUTE,
  componentMark,
  type DesignComponentId,
  designComponentIdSchema,
  type DesignComponentProperty,
  type DesignLibrary,
} from '@watchtower/shared/schemas/design-library'
import type { AtomRegistry } from 'effect/reactivity/AtomRegistry'
import { toast } from 'sonner'

import { applyLibrary, readComponents } from '../library/use-library.js'
import { componentRefOf, instantiate, SLOT } from './component.js'
import { captureComponent, TEXT_PROPERTY, TOGGLE_PROPERTY, variantAttribute } from './component-capture.js'
import {
  type Addition,
  type Latest,
  missingSheets,
  refsIn,
  resetInstance,
  revise,
  settleInstance,
  updateEdits,
} from './component-revision.js'
import { BODY, HIDDEN, isLocked, keyOf, layerOf } from './document.js'
import { addedBy, type ScreenEdit } from './edits.js'
import { fontEdits } from './fonts.js'
import { pasteLayers, type Target } from './layer-commands.js'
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
const replaceIfSame = (target: Target, before: Element, html: string, label: string, edits: readonly ScreenEdit[]) => {
  const document = target.editor.liveOf(target.screen.id)
  const key = keyOf(before)
  const now = document && layerOf(document, key)
  if (now?.outerHTML !== before.outerHTML) {
    toast.info('The component was saved, but this layer changed meanwhile', {
      id: 'design:component',
      description: 'It stays as it is.',
    })
    return
  }
  target.editor.edit(target.screen.id, { label, edits: [{ _tag: 'replace', key, html }, ...edits] })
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
  if (saved) replaceIfSame(target, layer, instance.outerHTML, 'Made a component', [componentSheet(ref, content.css)])
}

/** The newest revisions of these components, for those the library still has. */
async function latestOf(
  { registry, library }: ComponentPlace,
  componentIds: readonly DesignComponentId[],
): Promise<ReadonlyMap<DesignComponentId, Latest>> {
  const refs = library.components
    .filter(({ id }) => componentIds.includes(id))
    .map(({ id, revision }) => ({ componentId: id, revision }))
  const contents = await readComponents(registry, refs)
  return new Map(
    refs.flatMap(ref => {
      const content = contents.get(componentMark(ref))
      return content ? [[ref.componentId, { revision: ref.revision, content }] as const] : []
    }),
  )
}

/** Writes what was changed in an instance back to its component, and brings the others on this screen along. */
export async function pushInstance(
  { registry, library }: ComponentPlace,
  target: Target,
  instance: Element,
  addition: Addition = {},
) {
  const ref = componentRefOf(instance)
  if (!ref) return
  const before = instance.cloneNode(true) as Element
  const contents = await readComponents(registry, [ref])
  const content = contents.get(componentMark(ref))
  const next = content && instance.isConnected ? revise(instance, content, addition) : null
  const source = before.cloneNode(true) as Element
  if (addition.variant) source.setAttribute(variantAttribute(addition.variant.name), addition.variant.option)
  if (!next) {
    toast.info("This component can't be updated", { id: 'design:component', description: GONE })
    return
  }
  const newRef = { ...ref, revision: ref.revision + 1 }
  const settled = settleInstance(source, next, newRef)
  if (!settled) return
  const saved = await applyLibrary(registry, library.projectId, "Couldn't update the component", [
    { _tag: 'writeComponent', componentId: ref.componentId, baseRevision: ref.revision, content: next },
  ])
  if (!saved) return
  const page = target.editor.documentOf(target.screen.id)
  if (!page) return
  const copy = page.cloneNode(true) as Document
  const others = await othersAfter(registry, copy, before, settled, {
    componentId: ref.componentId,
    revision: newRef.revision,
    content: next,
  })
  replaceIfSame(target, before, settled.outerHTML, 'Updated a component', [componentSheet(newRef, next.css), ...others])
}

/** The other instances of the screen, updated as if the pushed one were already in place. */
async function othersAfter(
  registry: AtomRegistry,
  page: Document,
  before: Element,
  settled: Element,
  { componentId, ...latest }: Latest & { readonly componentId: DesignComponentId },
): Promise<readonly ScreenEdit[]> {
  const twin = layerOf(page, keyOf(before))
  twin?.replaceWith(page.importNode(settled, true))
  const newest = new Map([[componentId, latest]])
  const contents = await readComponents(
    registry,
    refsIn(page).filter(ref => ref.componentId === componentId && ref.revision < latest.revision),
  )
  const edits = updateEdits(page, newest, contents)
  return edits.length > 0 ? edits : unusedSheets(page)
}

/** Brings every instance on the screen up to date, or only those of one component. */
export async function updateInstances(place: ComponentPlace, target: Target, only?: DesignComponentId) {
  const page = target.editor.documentOf(target.screen.id)
  if (!page) return
  const refs = refsIn(page)
  const [latest, contents] = await Promise.all([
    latestOf(place, only === undefined ? refs.map(({ componentId }) => componentId) : [only]),
    readComponents(place.registry, refs),
  ])
  const now = target.editor.documentOf(target.screen.id)
  const edits = now ? updateEdits(now, latest, contents) : []
  if (!now || edits.length === 0) return
  const fonts = fontEdits(place.library, now, edits.map(addedBy).join('\n'))
  target.editor.edit(target.screen.id, { label: 'Updated from the component', edits: [...edits, ...fonts] })
}

/** Returns the keys to select. */
export async function insertComponent(place: ComponentPlace, target: Target, componentId: DesignComponentId) {
  const latest = await latestOf(place, [componentId])
  const newest = latest.get(componentId)
  const page = target.editor.documentOf(target.screen.id)
  if (!newest || !page) return null
  const instance = instantiate(page, newest.content.html, { componentId, revision: newest.revision })
  if (!instance) return null
  const holder = page.createDocumentFragment()
  holder.append(instance)
  const contents = await readComponents(place.registry, refsIn(holder))
  const sheets = missingSheets(holder, latest, contents).flatMap(edit => {
    if (edit._tag !== 'setSheet') return []
    const sheet = page.createElement('style')
    sheet.setAttribute(SHEET, edit.name)
    sheet.textContent = edit.css
    return [sheet.outerHTML]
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
      : [
          { _tag: 'setAttribute', key, name: HIDDEN, value: property.value ? null : '' },
          { _tag: 'setStyle', key, styles: { display: property.value ? null : 'none' } },
        ]
  editor.edit(screen.id, { label, edits })
}

export const PROPERTY_KINDS = { text: TEXT_PROPERTY, toggle: TOGGLE_PROPERTY, slot: SLOT } as const
export type PropertyKind = keyof typeof PROPERTY_KINDS

/** What an instance shows of a variant that nobody chose. */
export const FIRST_OPTION = 'default'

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
