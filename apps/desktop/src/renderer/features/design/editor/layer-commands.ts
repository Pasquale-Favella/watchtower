import type { DesignScreen } from '@watchtower/shared/schemas/design'

import { boundsOf, type Direction } from '../camera.js'
import type { DesignEditor } from './design-editor.js'
import {
  childLayers,
  copyHtml,
  HIDDEN,
  isLayer,
  KEY,
  keyOf,
  type LayerElement,
  layerOf,
  LOCKED,
  NAME,
  newKey,
  parentLayer,
} from './document.js'
import { type Place, placeOf, type ScreenEdit } from './edits.js'
import { freeMover, placedAt } from './layout-edits.js'
import { boxOf, isFree, outermostLayers } from './picking.js'

/** What the commands act on. Each returns the keys to select afterwards, or null when it did nothing. */
export interface Target {
  readonly editor: DesignEditor
  readonly screen: DesignScreen
  readonly keys: readonly string[]
}
type Command = (target: Target) => readonly string[] | null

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
  const at: Place = { ...placeOf(element), beforeKey: before ? keyOf(before) : null }
  editor.edit(screen.id, { label: 'Changed the order', edits: [{ _tag: 'move', key: keyOf(element), at }] })
}

/** Later layers show over earlier ones. */
export const orderLayers = (target: Target, by: 1 | -1): void => {
  const [only] = elementsOf(target)
  if (only) orderLayer(target, only, by)
}

/** Wraps layers of one parent in a box that takes their place. */
export const groupLayers: Command = target => {
  const elements = elementsOf(target)
  const [first] = elements
  if (!first || elements.some(element => element.parentElement !== first.parentElement)) return null
  const ordered = childLayers(first.parentElement ?? first).filter(element => elements.includes(element))
  const [top] = ordered
  if (!top) return null
  const key = newKey()
  const free = ordered.every(isFree)
  const bounds = boundsOf(ordered.map(boxOf))
  const parentKey = parentLayer(top) ? keyOf(parentLayer(top) as Element) : null
  const origin = parentLayer(top) ? boxOf(parentLayer(top) as Element) : { x: 0, y: 0 }
  const style =
    free && bounds
      ? `${placedAt(top.ownerDocument, { x: bounds.x - origin.x, y: bounds.y - origin.y })};width:${bounds.width}px;height:${bounds.height}px`
      : ''
  target.editor.edit(target.screen.id, {
    label: 'Grouped layers',
    edits: [
      {
        _tag: 'insert',
        at: { parentKey, beforeKey: keyOf(top) },
        html: `<div ${KEY}="${key}" ${NAME}="Group"${style && ` style="${style}"`}></div>`,
      },
      ...ordered.flatMap((element): readonly ScreenEdit[] => [
        ...(free && bounds ? [freeMover(element)(origin.x - bounds.x, origin.y - bounds.y)] : []),
        { _tag: 'move', key: keyOf(element), at: { parentKey: key, beforeKey: null } },
      ]),
    ],
  })
  return [key]
}

/** Puts what a box holds in its place. */
export const ungroupLayers: Command = target => {
  const [group] = elementsOf(target)
  const children = group ? childLayers(group) : []
  if (!group || children.length === 0) return null
  const box = boxOf(group)
  const parent = parentLayer(group)
  const origin = parent ? boxOf(parent) : { x: 0, y: 0 }
  const positioned = isFree(group)
  target.editor.edit(target.screen.id, {
    label: 'Ungrouped layers',
    edits: [
      ...children.flatMap((element): readonly ScreenEdit[] => [
        { _tag: 'move', key: keyOf(element), at: { ...placeOf(group), beforeKey: keyOf(group) } },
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

export function toggleHidden({ editor, screen }: Target, key: string): void {
  const document = editor.documentOf(screen.id)
  const element = document && layerOf(document, key)
  if (!element) return
  const hidden = element.getAttribute(HIDDEN)
  editor.edit(screen.id, {
    label: hidden === null ? 'Hid a layer' : 'Showed a layer',
    edits: [
      { _tag: 'setAttribute', key, name: HIDDEN, value: hidden === null ? element.style.display : null },
      { _tag: 'setStyle', key, styles: { display: hidden === null ? 'none' : hidden || null } },
    ],
  })
}

/** The HTML of the layers, for the clipboard. */
export const layersHtml = (target: Target): string => {
  const document = target.editor.documentOf(target.screen.id)
  const elements = document ? outermostLayers(document, target.keys) : []
  return elements.map(element => element.outerHTML).join('\n')
}

/** Pastes into the selected box, or after the selected layer. Plain text becomes a text layer. */
export function pasteLayers(target: Target, html: string): readonly string[] | null {
  const document = target.editor.documentOf(target.screen.id)
  if (!document) return null
  const template = document.createElement('template')
  template.innerHTML = html
  const copies = [...template.content.children].filter(isLayer).map(copyHtml)
  if (copies.length === 0) return null
  const selected = target.keys[0] === undefined ? null : layerOf(document, target.keys[0])
  target.editor.edit(target.screen.id, {
    label: plural(copies.length, 'Pasted a layer', 'Pasted layers'),
    edits: copies.map(copy => ({
      _tag: 'insert',
      at: selected ? placeOf(selected) : { parentKey: null, beforeKey: null },
      html: copy.html,
    })),
  })
  return copies.map(({ key }) => key)
}
