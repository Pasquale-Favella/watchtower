import type { Box } from '../camera.js'
import { childLayers, isLocked, isText, keyOf, type LayerElement, parentLayer } from './document.js'
import type { Place, StyleEdit } from './edits.js'
import type { Point } from './geometry.js'
import { boxOf, isFree, sizeOf } from './picking.js'

const styleOf = (element: Element): CSSStyleDeclaration | null =>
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
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    const style = styleOf(parent)
    if (style && (style.position !== 'static' || style.transform !== 'none')) {
      const { x, y } = boxOf(parent)
      return { x: x + number(style.borderLeftWidth), y: y + number(style.borderTopWidth) }
    }
  }
  return { x: 0, y: 0 }
}

/** The styles that place something new on a screen, at the top of its layers. */
export function placedAt(document: Document, { x, y }: Point): string {
  const body = styleOf(document.body)
  const origin = body && body.position !== 'static' ? boxOf(document.body) : { x: 0, y: 0 }
  return `position:absolute;left:${px(x - origin.x)};top:${px(y - origin.y)}`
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
}

/** The place among the children of the container under the point. */
export function dropAt(document: Document, dragged: readonly LayerElement[], point: Point): Drop | null {
  let container = document.elementFromPoint(point.x, point.y) as LayerElement | null
  const isTarget = (element: LayerElement) =>
    !isLocked(element) &&
    !isText(element) &&
    !dragged.some(item => item.contains(element)) &&
    (childLayers(element).length > 0 || element.localName === 'div')
  while (container && container !== document.body && !isTarget(container)) container = parentLayer(container)
  const parent = container ?? document.body
  const box = boxOf(parent)
  const siblings = childLayers(parent).filter(element => !dragged.includes(element) && !isFree(element))
  const style = styleOf(parent)
  const across =
    (style?.display.endsWith('flex') && style.flexDirection.startsWith('row')) ||
    (style?.display.endsWith('grid') && isRow(siblings))
  const before = siblings.find(element => {
    const { x, y, width, height } = boxOf(element)
    if (!across) return point.y < y + height / 2
    return point.y < y + height && point.x < x + width / 2
  })
  const place = { parentKey: parent === document.body ? null : keyOf(parent), beforeKey: before ? keyOf(before) : null }
  const near = before ?? siblings.at(-1)
  if (!near) return { at: place, line: { ...box, height: 0 } }
  const edge = boxOf(near)
  return {
    at: place,
    line: across
      ? { x: before ? edge.x : edge.x + edge.width, y: edge.y, width: 0, height: edge.height }
      : { x: edge.x, y: before ? edge.y : edge.y + edge.height, width: edge.width, height: 0 },
  }
}

const isRow = ([first, second]: readonly Element[]): boolean =>
  first !== undefined && second !== undefined && boxOf(second).x > boxOf(first).x
