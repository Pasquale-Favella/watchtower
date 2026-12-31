import type { Box } from '../camera.js'
import {
  childLayers,
  FRAME,
  isLocked,
  isText,
  KEY,
  keyOf,
  type LayerElement,
  nestingOf,
  parentLayer,
} from './document.js'
import type { Place, StyleEdit } from './edits.js'
import type { Point } from './geometry.js'
import { boxOf, isFree, sizeOf } from './picking.js'

export const styleOf = (element: Element): CSSStyleDeclaration | null =>
  element.ownerDocument.defaultView?.getComputedStyle(element) ?? null

const px = (value: number): string => `${Math.round(value * 100) / 100}px`
const number = (value: string | undefined): number => Number.parseFloat(value ?? '') || 0

/** What `width` and `height` must say for the element to measure this much. */
function sizeStyles(element: Element, { width, height }: { readonly width: number; readonly height: number }) {
  const style = styleOf(element)
  if (!style || style.boxSizing === 'border-box') return { width: px(width), height: px(height) }
  const sides = (a: 'Left' | 'Top', b: 'Right' | 'Bottom') =>
    number(style[`padding${a}`]) +
    number(style[`padding${b}`]) +
    number(style[`border${a}Width`]) +
    number(style[`border${b}Width`])
  return {
    width: px(Math.max(0, width - sides('Left', 'Right'))),
    height: px(Math.max(0, height - sides('Top', 'Bottom'))),
  }
}

/** `getComputedStyle` answers with the used value, which hides `auto`. */
const isAuto = (element: Element, property: string): boolean =>
  element.computedStyleMap().get(property)?.toString() === 'auto'

/** The `left` and `top` that keep a free element where it is. */
function ownPosition(element: LayerElement): Point {
  const style = styleOf(element)
  return { x: number(style?.left), y: number(style?.top) }
}

/** Read before the first preview, which would change the answer. */
export function freeMover(element: LayerElement): (dx: number, dy: number) => StyleEdit {
  const { x, y } = ownPosition(element)
  // Pinned to both sides, it would stretch instead of moving.
  const stretches = !isAuto(element, 'right') || !isAuto(element, 'bottom')
  const size = stretches && { right: 'auto', bottom: 'auto', ...sizeStyles(element, sizeOf(element)) }
  return (dx, dy) => ({
    _tag: 'setStyle',
    key: keyOf(element),
    styles: { left: px(x + dx), top: px(y + dy), ...size },
  })
}

/** Takes an element out of its parent's layout and moves it from where it is. */
export function freeingMover(element: LayerElement): (dx: number, dy: number) => StyleEdit {
  const container = positionedParent(element)
  const box = boxOf(element)
  const size = sizeStyles(element, sizeOf(element))
  return (dx, dy) => ({
    _tag: 'setStyle',
    key: keyOf(element),
    styles: {
      position: 'absolute',
      left: px(box.x - container.x + dx),
      top: px(box.y - container.y + dy),
      margin: '0',
      ...size,
    },
  })
}

/** Where `left: 0; top: 0` is for a free child of the element's parent. */
function positionedParent(element: Element): Point {
  return styleOf(element)?.position === 'fixed' ? { x: 0, y: 0 } : freeOriginIn(element.parentElement)
}

function freeOriginIn(container: Element | null): Point {
  for (let parent = container; parent; parent = parent.parentElement) {
    const style = styleOf(parent)
    if (style && (style.position !== 'static' || style.transform !== 'none')) return originOf(parent)
  }
  return { x: 0, y: 0 }
}

function originOf(element: Element): Point {
  const style = styleOf(element)
  const { x, y } = boxOf(element)
  return { x: x + number(style?.borderLeftWidth), y: y + number(style?.borderTopWidth) }
}

const bodyOrigin = (document: Document): Point =>
  (styleOf(document.body)?.position ?? 'static') === 'static' ? { x: 0, y: 0 } : originOf(document.body)

/** The styles that place something new on a screen or in a frame. */
export function placedAt(document: Document, { x, y }: Point, frame: Element | null = null): string {
  const origin = frame ? originOf(frame) : bodyOrigin(document)
  return `position:absolute;left:${px(x - origin.x)};top:${px(y - origin.y)}`
}

/** The styles of a box that takes the place of free layers. */
export function coveringStyle(container: Element, { x, y, width, height }: Box): string {
  const origin = freeOriginIn(container)
  return `position:absolute;left:${px(x - origin.x)};top:${px(y - origin.y)};width:${px(width)};height:${px(height)}`
}

const distinct = (values: readonly number[]): number => new Set(values.map(Math.round)).size

/** The styles that let a box stand for neighbours in a layout, and lay them out inside as they were. */
export function wrappingStyle(container: Element, layers: readonly LayerElement[]): string {
  const style = styleOf(container)
  const [first, last] = [layers[0], layers.at(-1)]
  if (!style || !first || !last) return ''
  if (style.display.endsWith('grid')) {
    const boxes = layers.map(boxOf)
    const [columns, rows] = [distinct(boxes.map(({ x }) => x)), distinct(boxes.map(({ y }) => y))]
    return `display:grid;grid-template-columns:subgrid;grid-template-rows:subgrid;grid-column:span ${columns};grid-row:span ${rows}`
  }
  if (!style.display.endsWith('flex')) return ''
  const row = style.flexDirection.startsWith('row')
  const items = layers.map(styleOf).filter(item => item !== null)
  const sum = (values: readonly string[]) => values.reduce((total, value) => total + number(value), 0)
  const grow = sum(items.map(({ flexGrow }) => flexGrow))
  const shrink = sum(items.map(({ flexShrink }) => flexShrink))
  // Layers that share the room from nothing leave only their gaps to count.
  const fromNothing = items.every(({ flexBasis }) => flexBasis !== 'auto' && number(flexBasis) === 0)
  const gaps = number(row ? style.columnGap : style.rowGap) * (layers.length - 1)
  // A margin that takes the free room, to push a layer to the end, has to push the box.
  const [before, after] = row ? ['margin-left', 'margin-right'] : ['margin-top', 'margin-bottom']
  return [
    `display:flex;flex-direction:${style.flexDirection};gap:${style.gap};align-items:${style.alignItems}`,
    ...(grow > 0 ? [`flex:${grow} ${shrink} ${fromNothing ? px(gaps) : 'auto'}`] : []),
    ...(before && isAuto(first, before) ? [`${before}:auto`] : []),
    ...(after && isAuto(last, after) ? [`${after}:auto`] : []),
  ].join(';')
}

export function resizer(element: LayerElement): (to: Box) => StyleEdit {
  const from = boxOf(element)
  const free = isFree(element)
  const { x, y } = ownPosition(element)
  const parent = element.parentElement && styleOf(element.parentElement)
  const alongRow = parent?.display.endsWith('flex') && parent.flexDirection.startsWith('row')
  const alongColumn = parent?.display.endsWith('flex') && parent.flexDirection.startsWith('column')
  const limited = styleOf(element)?.maxWidth !== 'none'
  return to => {
    const size = sizeStyles(element, to)
    const [wider, taller] = [to.width !== from.width, to.height !== from.height]
    return {
      _tag: 'setStyle',
      key: keyOf(element),
      styles: {
        ...(wider && { width: size.width, ...(limited && { 'max-width': 'none' }) }),
        ...(taller && { height: size.height }),
        // Its container would otherwise stretch or shrink it again.
        ...(((wider && alongRow) || (taller && alongColumn)) && { flex: '0 0 auto' }),
        ...(free && { left: px(x + to.x - from.x), top: px(y + to.y - from.y) }),
      },
    }
  }
}

export interface Drop {
  readonly at: Place
  /** Where the line that marks the place goes. */
  readonly line: Box
  /** The box that takes the layers in, or null for the screen itself. */
  readonly into: Box | null
}

/** On a sibling, the part at each end that means beside it rather than inside. */
const BESIDE = 0.3
/** On any other box, in pixels of the screen. */
const EDGE = 12

const isAcross = (container: Element): boolean => {
  const style = styleOf(container)
  if (style?.display.endsWith('flex')) return style.flexDirection.startsWith('row')
  if (!style?.display.endsWith('grid')) return false
  const columns = style.gridTemplateColumns.replace(/\[[^\]]*\]/g, ' ').trim()
  return columns.split(/\s+/).length > 1
}

const isAlike = (first: Element, second: Element | undefined): boolean =>
  second !== undefined &&
  first.localName === second.localName &&
  (first.getAttribute('class') ?? '') === (second.getAttribute('class') ?? '') &&
  childLayers(first).length > 0 &&
  childLayers(second).length > 0

/** Finds where layers in a layout would go when they are dropped at a point. */
export function dropFinder(document: Document, dragged: readonly LayerElement[]): (point: Point) => Drop | null {
  const canHold = nestingOf(dragged)
  const home = dragged[0]?.parentElement ?? null
  const isContainer = (element: LayerElement) =>
    !isLocked(element) &&
    !isText(element) &&
    !dragged.includes(element) &&
    (childLayers(element).length > 0 || element.localName === 'div')

  /** Passing over a box means going past it; only its middle means going in. */
  const enters = (element: LayerElement, point: Point): boolean => {
    if (home && element.contains(home)) return true
    if (isAlike(element, dragged[0])) return false
    const parent = element.parentElement
    const { x, y, width, height } = boxOf(element)
    const across = parent !== null && isAcross(parent)
    const [at, length] = across ? [point.x - x, width] : [point.y - y, height]
    const edge = parent === home ? length * BESIDE : Math.min(EDGE, length * BESIDE)
    return at >= edge && at <= length - edge
  }

  return point => {
    const chain: LayerElement[] = []
    const hit = document.elementFromPoint(point.x, point.y)?.closest<LayerElement>(`[${KEY}]`) ?? null
    for (let element = hit; element; element = parentLayer(element)) chain.unshift(element)
    let parent: LayerElement = document.body
    for (const element of chain) {
      if (!isContainer(element) || !enters(element, point)) break
      parent = element
    }
    while (parent !== document.body && !canHold(parent)) parent = parentLayer(parent) ?? document.body
    if (!canHold(parent)) return null

    const siblings = childLayers(parent).filter(element => !dragged.includes(element) && !isFree(element))
    const across = isAcross(parent)
    const before = siblings.find(element => {
      const { x, y, width, height } = boxOf(element)
      if (!across) return point.y < y + height / 2
      return point.y < y + height && point.x < x + width / 2
    })
    const at: Place = {
      parentKey: parent === document.body ? null : keyOf(parent),
      beforeKey: before ? keyOf(before) : null,
    }
    const box = boxOf(parent)
    const into = parent === document.body ? null : box
    const near = before ?? siblings.at(-1)
    if (!near) return { at, into, line: { ...box, height: 0 } }
    const edge = boxOf(near)
    return {
      at,
      into,
      line: across
        ? { x: before ? edge.x : edge.x + edge.width, y: edge.y, width: 0, height: edge.height }
        : { x: edge.x, y: before ? edge.y : edge.y + edge.height, width: edge.width, height: 0 },
    }
  }
}

/** The frame under a point, for what is drawn or dropped there. */
export function frameAt(document: Document, point: Point, dragged: readonly Element[] = []): LayerElement | null {
  for (const element of document.elementsFromPoint(point.x, point.y)) {
    const frame = element.closest<LayerElement>(`[${FRAME}]`)
    if (frame && !isLocked(frame) && !dragged.some(item => item.contains(frame))) return frame
  }
  return null
}

/** The outermost layers that lie wholly in a box. */
export const layersInside = (parent: Element, box: Box): readonly LayerElement[] =>
  childLayers(parent).flatMap(element => {
    if (isLocked(element)) return []
    const { x, y, width, height } = boxOf(element)
    const inside = x >= box.x && y >= box.y && x + width <= box.x + box.width && y + height <= box.y + box.height
    if (inside) return width > 0 && height > 0 ? [element] : []
    return isText(element) ? [] : layersInside(element, box)
  })

const isRelative = (element: Element, side: 'width' | 'height'): boolean =>
  element.computedStyleMap().get(side)?.toString().includes('%') === true

/** What a layer needs to look the same in another parent. */
export const settledStyles = (element: LayerElement): StyleEdit['styles'] => ({
  position: 'absolute',
  ...((isRelative(element, 'width') || isRelative(element, 'height')) && sizeStyles(element, sizeOf(element))),
})

/** Keeps a free layer where it is when it goes into a new box without a border. */
export function movedInto(element: LayerElement, box: Point): StyleEdit {
  const from = positionedParent(element)
  const { styles, ...edit } = freeMover(element)(from.x - box.x, from.y - box.y)
  return { ...edit, styles: { ...styles, ...settledStyles(element) } }
}

/** How far a free layer's own coordinates shift when it goes to another parent without moving on the screen. */
export function shiftBetween(element: LayerElement, parent: LayerElement | null): Point {
  const from = positionedParent(element)
  const to = parent ? originOf(parent) : bodyOrigin(element.ownerDocument)
  return { x: from.x - to.x, y: from.y - to.y }
}
