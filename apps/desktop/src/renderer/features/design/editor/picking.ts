import type { Box, Size } from '../camera.js'
import { childLayers, isLocked, isText, KEY, keyOf, type LayerElement, layerOf, parentLayer } from './document.js'
import { overlaps, type Point } from './geometry.js'

/** In pixels of the screen, whatever the canvas zoom. */
export function boxOf(element: Element): Box {
  const { x, y, width, height } = element.getBoundingClientRect()
  return { x, y, width, height }
}

/** Without the rotation, which makes the box around an element larger than the element. */
export function sizeOf(element: LayerElement): Size {
  if (!('offsetWidth' in element) || !isRotated(element)) {
    const { width, height } = boxOf(element)
    return { width: Math.round(width * 100) / 100, height: Math.round(height * 100) / 100 }
  }
  return { width: element.offsetWidth, height: element.offsetHeight }
}

export const isRotated = (element: Element): boolean =>
  (element.ownerDocument.defaultView?.getComputedStyle(element).rotate ?? 'none') !== 'none'

/** From the outermost layer to the innermost one under the point that can be selected. */
function layersAt(document: Document, { x, y }: Point): readonly LayerElement[] {
  const hit = document.elementFromPoint(x, y)?.closest<LayerElement>(`[${KEY}]`)
  const chain: LayerElement[] = []
  for (let element: LayerElement | null = hit ?? null; element; element = parentLayer(element)) chain.unshift(element)
  const locked = chain.findIndex(isLocked)
  const open = locked === -1 ? chain : chain.slice(0, locked)
  const text = open.findIndex(isText)
  return text === -1 ? open : open.slice(0, text + 1)
}

const COVERS = 0.95

/** A layer as large as the screen is its background: a press on it starts a marquee. */
const isBackground = (element: Element, screen: Size): boolean => {
  const { width, height } = boxOf(element)
  return width >= screen.width * COVERS && height >= screen.height * COVERS && childLayers(element).length > 0
}

/**
 * What a press selects: the outermost layer, or one beside the current selection once the user went deeper. `deepest`
 * goes straight to the innermost.
 */
export function pickLayer(
  document: Document,
  screen: Size,
  point: Point,
  selected: readonly string[],
  deepest: boolean,
): string | null {
  const chain = layersAt(document, point)
  const innermost = chain.at(-1)
  if (!innermost) return null
  if (deepest) return keyOf(innermost)
  const current = selected[0] === undefined ? null : layerOf(document, selected[0])
  const parent = current && parentLayer(current)
  const beside = parent && chain[chain.indexOf(parent) + 1]
  if (beside && chain.includes(parent)) return keyOf(beside)
  const outermost = chain.find(element => !isBackground(element, screen))
  return outermost ? keyOf(outermost) : null
}

/** The layer inside the selected one under the point, or null when there is none. */
export function pickDeeper(document: Document, point: Point, selected: string): string | null {
  const chain = layersAt(document, point)
  const next = chain[chain.findIndex(element => keyOf(element) === selected) + 1]
  return next ? keyOf(next) : null
}

/** The layers a marquee touches, all with the same parent. */
export function layersIn(document: Document, screen: Size, marquee: Box): readonly string[] {
  let siblings = childLayers(document.body)
  while (siblings.length === 1 && siblings[0] && isBackground(siblings[0], screen)) siblings = childLayers(siblings[0])
  return siblings.filter(element => !isLocked(element) && overlaps(boxOf(element), marquee)).map(keyOf)
}

/** Drops keys whose element is gone, and layers inside another selected one. */
export function outermostLayers(document: Document, keys: readonly string[]): readonly LayerElement[] {
  const elements = keys.map(key => layerOf(document, key)).filter(element => element !== null)
  return elements.filter(element => !elements.some(other => other !== element && other.contains(element)))
}

/** Boxes an edge can line up with: the siblings, the parent and the screen. */
export function snapTargets(elements: readonly LayerElement[], screen: Size): readonly Box[] {
  const [first] = elements
  const parent = first && parentLayer(first)
  const siblings = first?.parentElement
    ? childLayers(first.parentElement).filter(element => !elements.includes(element))
    : []
  return [
    { x: 0, y: 0, width: screen.width, height: screen.height },
    ...(parent ? [boxOf(parent)] : []),
    ...siblings.map(boxOf),
  ].filter(({ width, height }) => width > 0 && height > 0)
}

/** How far down the content of a screen goes. */
export function contentHeight(document: Document): number {
  const bottoms = childLayers(document.body).map(element => {
    const { y, height } = boxOf(element)
    const margin = document.defaultView?.getComputedStyle(element).marginBottom
    return y + height + (isFree(element) ? 0 : Number.parseFloat(margin ?? '') || 0)
  })
  const padding = document.defaultView?.getComputedStyle(document.body).paddingBottom
  return Math.ceil(Math.max(0, ...bottoms) + (Number.parseFloat(padding ?? '') || 0))
}

export const displayOf = (element: Element): string | undefined =>
  element.ownerDocument.defaultView?.getComputedStyle(element).display

export const isFree = (element: Element): boolean => {
  const position = element.ownerDocument.defaultView?.getComputedStyle(element).position
  return position === 'absolute' || position === 'fixed'
}
