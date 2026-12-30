import { boundsOf } from '../camera.js'
import { childLayers, keyOf, type LayerElement, layerOf } from './document.js'
import type { ScreenEdit } from './edits.js'
import type { Flow, SizeMode } from './inspect.js'
import type { Target } from './layer-commands.js'
import { freeingMover, freeMover } from './layout-edits.js'
import { boxOf, isFree, outermostLayers } from './picking.js'

export type Styles = Readonly<Record<string, string | null>>
/** The styles may depend on the layer, when several are selected. */
export type StylesOf = Styles | ((element: LayerElement) => Styles)

const layersOf = ({ editor, screen, keys }: Target): readonly LayerElement[] => {
  const document = editor.liveOf(screen.id)
  return document ? keys.map(key => layerOf(document, key)).filter(element => element !== null) : []
}

const styleEdits = (target: Target, styles: StylesOf): readonly ScreenEdit[] =>
  layersOf(target).map(element => ({
    _tag: 'setStyle',
    key: keyOf(element),
    styles: typeof styles === 'function' ? styles(element) : styles,
  }))

/** Shows the styles without keeping them, while the user still drags a value. */
export function previewStyles(target: Target, styles: StylesOf | null): void {
  // The styles are worked out from the layer as it is, not as the last preview left it.
  target.editor.preview(target.screen.id, null)
  if (styles) target.editor.preview(target.screen.id, styleEdits(target, styles))
}

/** Repeated changes of one kind undo together. */
export function setStyles(target: Target, label: string, styles: StylesOf): void {
  target.editor.preview(target.screen.id, null)
  const edits = styleEdits(target, styles)
  if (edits.length > 0) target.editor.edit(target.screen.id, { label, edits }, `${label} ${target.keys.join()}`)
}

export const FLOW_STYLES: Readonly<Record<Flow, Styles>> = {
  block: { display: 'block', 'flex-direction': null },
  row: { display: 'flex', 'flex-direction': 'row' },
  column: { display: 'flex', 'flex-direction': 'column' },
  grid: { display: 'grid', 'flex-direction': null },
}

export function sizeModeStyles(element: LayerElement, side: 'width' | 'height', mode: SizeMode): Styles {
  const length = { fixed: `${Math.round(boxOf(element)[side])}px`, fill: '100%', fit: 'fit-content', auto: null }[mode]
  return { [side]: length }
}

/** Takes a layer out of its container's layout, where it is, or puts it back. */
export function toggleFree(target: Target): void {
  const [first] = layersOf(target)
  if (!first) return
  const free = isFree(first)
  setStyles(target, free ? 'Put a layer back in the layout' : 'Freed a layer from the layout', element =>
    free
      ? { position: null, left: null, top: null, right: null, bottom: null, margin: null }
      : freeingMover(element)(0, 0).styles,
  )
}

export type Alignment = 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom'

const freeLayers = (target: Target): readonly LayerElement[] => {
  const document = target.editor.liveOf(target.screen.id)
  return document ? outermostLayers(document, target.keys).filter(isFree) : []
}

/** Lines free layers up with each other, or a single one with its container. */
export function alignLayers(target: Target, to: Alignment): void {
  const elements = freeLayers(target)
  const [only] = elements
  if (!only) return
  const parent = only.parentElement
  const around =
    elements.length > 1
      ? boundsOf(elements.map(boxOf))
      : parent && parent !== only.ownerDocument.body
        ? boxOf(parent)
        : { x: 0, y: 0, width: target.screen.width, height: target.screen.height }
  if (!around) return
  target.editor.edit(target.screen.id, {
    label: elements.length === 1 ? 'Aligned a layer' : 'Aligned layers',
    edits: elements.map(element => {
      const box = boxOf(element)
      const [dx, dy] = {
        left: [around.x - box.x, 0],
        center: [around.x + around.width / 2 - box.x - box.width / 2, 0],
        right: [around.x + around.width - box.x - box.width, 0],
        top: [0, around.y - box.y],
        middle: [0, around.y + around.height / 2 - box.y - box.height / 2],
        bottom: [0, around.y + around.height - box.y - box.height],
      }[to]
      return freeMover(element)(dx ?? 0, dy ?? 0)
    }),
  })
}

/** Makes the gaps between free layers equal; the outer two stay. */
export function distributeLayers(target: Target, axis: 'x' | 'y'): void {
  const length = axis === 'x' ? 'width' : 'height'
  const items = freeLayers(target)
    .map(element => ({ element, box: boxOf(element) }))
    .sort((a, b) => a.box[axis] - b.box[axis])
  const [first, last] = [items[0], items.at(-1)]
  if (!first || !last || items.length < 3) return
  const total = items.reduce((sum, { box }) => sum + box[length], 0)
  const gap = (last.box[axis] + last.box[length] - first.box[axis] - total) / (items.length - 1)
  let next = first.box[axis]
  target.editor.edit(target.screen.id, {
    label: 'Distributed layers',
    edits: items.map(({ element, box }) => {
      const by = next - box[axis]
      next += box[length] + gap
      return axis === 'x' ? freeMover(element)(by, 0) : freeMover(element)(0, by)
    }),
  })
}

export const holdsLayers = (target: Target): boolean =>
  layersOf(target).some(element => childLayers(element).length > 0)
