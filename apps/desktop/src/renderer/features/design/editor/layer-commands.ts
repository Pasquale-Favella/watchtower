import type { DesignScreen } from '@watchtower/shared/schemas/design'
import type { DesignLibrary } from '@watchtower/shared/schemas/design-library'
import { toast } from 'sonner'

import { boundsOf, type Direction } from '../camera.js'
import type { DesignEditor } from './design-editor.js'
import {
  adoptStyles,
  childLayers,
  copyHtml,
  FRAME,
  HIDDEN,
  inlineStyle,
  isLocked,
  isText,
  KEY,
  keyOf,
  type LayerElement,
  layerOf,
  LOCKED,
  NAME,
  nestingOf,
  newKey,
  onlyRoot,
  parentLayer,
} from './document.js'
import { type Place, placeOf, type ScreenEdit } from './edits.js'
import { coveringStyle, freeMover, movedInto, styleOf, wrappingStyles } from './layout-edits.js'
import { libraryEdits } from './library-edits.js'
import { boxOf, isFree, outermostLayers } from './picking.js'
import { SHEET, sheetEditOf, sheetOf, sheetsIn, usesSheet } from './sheets.js'

/** What the commands act on. */
export interface Target {
  readonly editor: DesignEditor
  readonly screen: DesignScreen
  readonly keys: readonly string[]
}
/** Returns the keys to select afterwards, or null when it did nothing. */
type Command = (target: Target) => readonly string[] | null

/** Every layer beside the selected ones, or at the top of the screen. */
export const siblingLayers: Command = ({ editor, screen, keys }) => {
  const document = editor.documentOf(screen.id)
  if (!document) return null
  const [first] = outermostLayers(document, keys)
  return childLayers(first?.parentElement ?? document.body)
    .filter(element => !isLocked(element))
    .map(keyOf)
}

const plural = (count: number, one: string, many: string): string => (count === 1 ? one : many)

const elementsOf = ({ editor, screen, keys }: Target): readonly LayerElement[] => {
  const document = editor.liveOf(screen.id) ?? editor.documentOf(screen.id)
  return document ? outermostLayers(document, keys) : []
}

export const removeLayers: Command = target => {
  const elements = elementsOf(target)
  if (elements.length === 0) return null
  target.editor.edit(target.screen.id, {
    label: plural(elements.length, 'Deleted a layer', 'Deleted layers'),
    edits: elements.map(element => ({ _tag: 'remove', key: keyOf(element) })),
  })
  return []
}

const COPY_OFFSET = 10

/** Puts copies right after what they copy; free ones a little aside, so they show. */
export const duplicateLayers: Command = target => {
  const elements = elementsOf(target)
  const copies = elements.map(element => ({ element, ...copyHtml(element) }))
  if (copies.length === 0) return null
  target.editor.edit(target.screen.id, {
    label: plural(copies.length, 'Duplicated a layer', 'Duplicated layers'),
    edits: copies.flatMap(({ element, key, html }): readonly ScreenEdit[] => [
      { _tag: 'insert', at: placeOf(element), html },
      ...(isFree(element) ? [{ ...freeMover(element)(COPY_OFFSET, COPY_OFFSET), key }] : []),
    ]),
  })
  return copies.map(({ key }) => key)
}

export const NUDGE = 1
export const NUDGE_FAR = 10

/** Free layers move by pixels; one in a layout changes places with its neighbour. */
export function nudgeLayers(target: Target, { x, y }: Direction, distance: number): void {
  const elements = elementsOf(target)
  const free = elements.filter(isFree)
  if (free.length > 0) {
    target.editor.edit(
      target.screen.id,
      { label: 'Moved a layer', edits: free.map(element => freeMover(element)(x * distance, y * distance)) },
      'nudge',
    )
    return
  }
  const [only] = elements
  if (only && elements.length === 1) orderLayer(target, only, x + y > 0 ? 1 : -1)
}

function orderLayer({ editor, screen }: Target, element: LayerElement, by: 1 | -1): void {
  const siblings = element.parentElement ? childLayers(element.parentElement) : []
  const index = siblings.indexOf(element)
  const before = by === 1 ? siblings[index + 2] : siblings[index - 1]
  if (by === 1 ? index === siblings.length - 1 : index === 0) return
  const at: Place = { parentKey: placeOf(element).parentKey, beforeKey: before ? keyOf(before) : null }
  editor.edit(screen.id, { label: 'Changed the order', edits: [{ _tag: 'move', key: keyOf(element), at }] })
}

/** Later layers show over earlier ones. */
export const orderLayers = (target: Target, by: 1 | -1): void => {
  const [only] = elementsOf(target)
  if (only) orderLayer(target, only, by)
}

const notAllowed = (title = "These layers can't go there"): null => {
  toast.info(title, { id: 'design:nesting', description: 'HTML does not allow it.' })
  return null
}

/** Between words only a `span` may stand, and between table cells nothing. */
function wrapperOf(elements: readonly LayerElement[]): string | null {
  const parent = elements[0]?.parentElement
  if (!parent) return null
  const fits = (tag: string) => {
    const wrapper = parent.ownerDocument.createElement(tag)
    wrapper.append(...elements.map(element => element.cloneNode(true)))
    return nestingOf([wrapper])(parent)
  }
  return ['div', 'span'].find(fits) ?? null
}

interface Wrapper {
  readonly name: string
  readonly mark?: string
  readonly style?: string
}

interface Wrapped {
  readonly key: string
  readonly edits: readonly ScreenEdit[]
}

/** The ways to wrap layers of one parent in a box that takes their place, best first. None when HTML forbids it. */
function wrappings(ordered: readonly LayerElement[], { name, mark = '', style: own = '' }: Wrapper) {
  const [top] = ordered
  const parent = top?.parentElement
  const bounds = boundsOf(ordered.map(boxOf))
  const tag = wrapperOf(ordered)
  if (!top || !parent || !bounds || tag === null) return []
  const free = ordered.every(isFree)
  return (free ? [coveringStyle(parent, bounds)] : wrappingStyles(parent, ordered)).map((place): Wrapped => {
    const key = newKey()
    const style = [own, place].filter(Boolean).join(';')
    return {
      key,
      edits: [
        {
          _tag: 'insert',
          at: { parentKey: placeOf(top).parentKey, beforeKey: keyOf(top) },
          html: `<${tag} ${KEY}="${key}" ${NAME}="${name}"${mark}${style && ` style="${style}"`}></${tag}>`,
        },
        ...ordered.flatMap((element): readonly ScreenEdit[] => [
          ...(free ? [movedInto(element, bounds)] : []),
          { _tag: 'move', key: keyOf(element), at: { parentKey: key, beforeKey: null } },
        ]),
      ],
    }
  })
}

/** The selected layers in the order of the page, when they have the same parent. */
function neighbours(target: Target): readonly LayerElement[] {
  const elements = elementsOf(target)
  const parent = elements[0]?.parentElement
  if (!parent || elements.some(element => element.parentElement !== parent)) return []
  return childLayers(parent).filter(element => elements.includes(element))
}

const SIDES = ['x', 'y', 'width', 'height'] as const
/** What a layer can lose when the page styles it by its parent or its place. */
const LOOK = [
  ...['background-color', 'background-image', 'box-shadow', 'opacity', 'filter', 'visibility', 'transform'],
  ...['color', 'font-family', 'font-size', 'font-weight', 'font-style', 'line-height', 'letter-spacing'],
  ...['text-align', 'text-transform', 'text-decoration-line', 'text-shadow', 'list-style-type', 'fill', 'stroke'],
  ...['display', 'align-items', 'justify-content', 'gap', 'white-space'],
  ...['top', 'right', 'bottom', 'left'].flatMap(side => [
    `padding-${side}`,
    ...['width', 'style', 'color'].map(part => `border-${side}-${part}`),
  ]),
  ...['top-left', 'top-right', 'bottom-right', 'bottom-left'].map(corner => `border-${corner}-radius`),
]

const lookOf = (element: Element): string => {
  const style = styleOf(element)
  const added = ['::before', '::after'].map(
    pseudo => element.ownerDocument.defaultView?.getComputedStyle(element, pseudo).content,
  )
  return [...LOOK.map(name => style?.getPropertyValue(name)), ...added].join()
}

/**
 * In the middle of a transition a layer still answers with how it was, and a moved one starts its animations again. In
 * a layer, `!important` wins over that of the page. An animation without a duration keeps its progress.
 */
const STILL =
  '@layer still{*,::before,::after{transition:none!important;animation-duration:0s!important;animation-delay:0s!important}}'

/** Tries edits on the canvas, to know whether every layer would stay where and as it is. */
function changesNothing({ editor, screen }: Target, edits: readonly ScreenEdit[]): boolean {
  const document = editor.liveOf(screen.id)
  if (!document) return false
  const layers = () => [...document.body.querySelectorAll(`[${KEY}]`)]
  editor.preview(screen.id, null)
  const move = adoptStyles(document, STILL)
  const before = new Map(layers().map(layer => [layer.getAttribute(KEY), { box: boxOf(layer), look: lookOf(layer) }]))
  editor.preview(screen.id, edits)
  const same = layers().filter(layer => {
    const was = before.get(layer.getAttribute(KEY))
    const box = boxOf(layer)
    return was && was.look === lookOf(layer) && SIDES.every(side => Math.abs(box[side] - was.box[side]) < 1)
  })
  editor.preview(screen.id, null)
  // Read once more, so that nothing is left to animate when transitions are back.
  layers().forEach(lookOf)
  move()
  return same.length === before.size
}

const sayChanged = (layers: readonly LayerElement[]): void => {
  const siblings = layers[0]?.parentElement ? childLayers(layers[0].parentElement) : []
  const from = layers[0] ? siblings.indexOf(layers[0]) : 0
  const together = layers.every((layer, index) => siblings[from + index] === layer)
  toast.info(together ? 'Grouping changed how these layers look' : 'Grouping moved these layers', {
    id: 'design:nesting',
    description: together
      ? 'The page styles them by the box they were in. Undo brings them back.'
      : 'They were not next to each other. Undo puts them back.',
  })
}

/** Puts layers in a box. When that cannot leave them as they are, it says so. */
export const groupLayers: Command = target => {
  const layers = neighbours(target)
  if (layers.length === 0) return null
  const ways = wrappings(layers, { name: 'Group' })
  const exact = ways.find(({ edits }) => changesNothing(target, edits))
  const wrapped = exact ?? ways[0]
  if (!wrapped) return notAllowed("These layers can't share a box")
  if (!exact && target.editor.liveOf(target.screen.id)) sayChanged(layers)
  target.editor.edit(target.screen.id, { label: 'Grouped layers', edits: wrapped.edits })
  return [wrapped.key]
}

/** Puts a frame around layers in a layout. Null, and nothing done, when that would change something. */
export const frameLayers: Command = target => {
  const ways = wrappings(neighbours(target), { name: 'Frame', mark: ` ${FRAME}`, style: 'position:relative' })
  const wrapped = ways.find(({ edits }) => changesNothing(target, edits))
  if (!wrapped) return null
  target.editor.edit(target.screen.id, { label: 'Drew a frame', edits: wrapped.edits })
  return [wrapped.key]
}

/** Taking apart a box that shows something, such as a card, would lose what it shows. */
export function canUngroup(target: Target): boolean {
  const [group, ...others] = elementsOf(target)
  if (!group || others.length > 0 || isText(group) || childLayers(group).length === 0) return false
  if (group.hasAttribute(FRAME)) return false
  const style = group.ownerDocument.defaultView?.getComputedStyle(group)
  return (
    style !== undefined &&
    style.backgroundColor === 'rgba(0, 0, 0, 0)' &&
    style.backgroundImage === 'none' &&
    style.boxShadow === 'none' &&
    Number.parseFloat(style.borderWidth || '0') === 0 &&
    Number.parseFloat(style.padding || '0') === 0
  )
}

/** Puts what a box holds in its place. */
export const ungroupLayers: Command = target => {
  const [group] = elementsOf(target)
  if (!group || !canUngroup(target)) return null
  const children = childLayers(group)
  const box = boxOf(group)
  const parent = parentLayer(group)
  const origin = parent ? boxOf(parent) : { x: 0, y: 0 }
  const positioned = isFree(group)
  target.editor.edit(target.screen.id, {
    label: 'Ungrouped layers',
    edits: [
      ...children.flatMap((element): readonly ScreenEdit[] => [
        { _tag: 'move', key: keyOf(element), at: { parentKey: placeOf(group).parentKey, beforeKey: keyOf(group) } },
        ...(positioned && isFree(element) ? [freeMover(element)(box.x - origin.x, box.y - origin.y)] : []),
      ]),
      { _tag: 'remove', key: keyOf(group) },
    ],
  })
  return children.map(keyOf)
}

export function renameLayer({ editor, screen }: Target, key: string, name: string): void {
  editor.edit(screen.id, {
    label: 'Renamed a layer',
    edits: [{ _tag: 'setAttribute', key, name: NAME, value: name.trim() || null }],
  })
}

export function toggleLock({ editor, screen }: Target, key: string): void {
  const document = editor.documentOf(screen.id)
  const locked = document && layerOf(document, key)?.hasAttribute(LOCKED)
  editor.edit(screen.id, {
    label: locked ? 'Unlocked a layer' : 'Locked a layer',
    edits: [{ _tag: 'setAttribute', key, name: LOCKED, value: locked ? null : '' }],
  })
}

/** Remembers how the layer is laid out, for when it shows again. */
export function hiddenEdits(element: Element, isHidden: boolean): readonly ScreenEdit[] {
  const hidden = element.getAttribute(HIDDEN)
  if ((hidden !== null) === isHidden) return []
  const key = keyOf(element)
  return [
    { _tag: 'setAttribute', key, name: HIDDEN, value: isHidden ? inlineStyle(element).display : null },
    { _tag: 'setStyle', key, styles: { display: isHidden ? 'none' : hidden || null } },
  ]
}

export function toggleHidden({ editor, screen }: Target, key: string): void {
  const document = editor.documentOf(screen.id)
  const element = document && layerOf(document, key)
  if (!element) return
  const isHidden = element.hasAttribute(HIDDEN)
  editor.edit(screen.id, {
    label: isHidden ? 'Showed a layer' : 'Hid a layer',
    edits: hiddenEdits(element, !isHidden),
  })
}

/** The HTML of the layers, for the clipboard. */
export const layersHtml = (target: Target): string => {
  const document = target.editor.documentOf(target.screen.id)
  const elements = document ? outermostLayers(document, target.keys) : []
  if (!document) return ''
  // An instance of a component takes the look it has with it.
  const sheets = sheetsIn(document).filter(sheet => {
    const name = sheet.getAttribute(SHEET) ?? ''
    return elements.some(element => usesSheet(element, name))
  })
  return [...sheets, ...elements].map(element => element.outerHTML).join('\n')
}

/** What the clipboard holds as HTML; plain words become a paragraph. */
export function pastedHtml(html: string, text: string): string {
  if (html.trim()) return html
  if (text.trim() === '' || text.trim().startsWith('<')) return text
  const paragraph = document.createElement('p')
  paragraph.textContent = text
  return paragraph.outerHTML
}

/** A free copy beside its original would hide it. */
function asideOf(document: Document, element: LayerElement): void {
  const key = element.getAttribute(KEY)
  const style = inlineStyle(element)
  if (key === null || !layerOf(document, key) || style.position !== 'absolute') return
  for (const side of ['left', 'top'] as const)
    if (style[side].endsWith('px')) style[side] = `${Number.parseFloat(style[side]) + COPY_OFFSET}px`
  element.setAttribute('style', style.cssText)
}

/** Pastes after the selected layer, or on top of the screen. Goes outwards until HTML allows the layers there. */
export function pasteLayers(
  target: Target,
  library: DesignLibrary | null,
  html: string,
  name = 'Pasted',
): readonly string[] | null {
  const page = target.editor.documentOf(target.screen.id)
  if (!page) return null
  // A template takes any element, where a page drops a table row without its table.
  const template = page.createElement('template')
  template.innerHTML = html
  const pasted = childLayers(template.content)
  if (pasted.length === 0) return null
  const canHold = nestingOf(pasted)
  let after = target.keys[0] === undefined ? null : layerOf(page, target.keys[0])
  while (after?.parentElement && !canHold(after.parentElement)) after = parentLayer(after)
  if (!after && !canHold(page.body)) return notAllowed()
  for (const element of pasted) asideOf(page, element)
  const copies = pasted.map(copyHtml)
  const at = after ? placeOf(after) : { parentKey: null, beforeKey: null }
  target.editor.edit(target.screen.id, {
    label: `${name} ${plural(copies.length, 'a layer', 'layers')}`,
    edits: [
      ...sheetsIn(template.content)
        .filter(sheet => !sheetOf(page, sheet.getAttribute(SHEET) ?? ''))
        .map(sheetEditOf),
      ...(library ? libraryEdits(library, page, html) : []),
      ...copies.map(copy => ({ _tag: 'insert', at, html: copy.html }) as const),
    ],
  })
  return copies.map(({ key }) => key)
}

/** Moves layers to a place in the list. */
export function moveLayers({ editor, screen, keys }: Target, at: Place): readonly string[] | null {
  const document = editor.documentOf(screen.id)
  if (!document) return null
  const elements = outermostLayers(document, keys)
  const parent = at.parentKey === null ? document.body : layerOf(document, at.parentKey)
  if (!parent) return null
  if (!nestingOf(elements)(parent)) return notAllowed()
  editor.edit(screen.id, {
    label: plural(elements.length, 'Moved a layer', 'Moved layers'),
    edits: elements.map(element => ({ _tag: 'move', key: keyOf(element), at })),
  })
  return keys
}

/** Replaces a layer, or the whole screen without a key, with HTML the user wrote. False when it cannot stand there. */
export function writeHtml({ editor, screen }: Target, key: string | null, html: string): boolean {
  if (key !== null) {
    const document = editor.documentOf(screen.id)
    const parent = document && layerOf(document, key)?.parentElement
    const root = onlyRoot(html)
    if (!parent || !root) return false
    if (!nestingOf([root])(parent)) return false
  }
  editor.edit(screen.id, {
    label: 'Edited the HTML',
    edits: [key === null ? { _tag: 'setDocument', html } : { _tag: 'replace', key, html }],
  })
  return true
}
