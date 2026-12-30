import type { Box } from '../camera.js'

export interface Point {
  readonly x: number
  readonly y: number
}

export const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as const
export type Handle = (typeof HANDLES)[number]

export type GuideAxis = 'x' | 'y'

/** A guide line; `at` is its place on the axis it crosses. */
export interface Guide {
  readonly axis: GuideAxis
  readonly at: number
  readonly from: number
  readonly to: number
}

export const contains = (box: Box, { x, y }: Point): boolean =>
  x >= box.x && y >= box.y && x <= box.x + box.width && y <= box.y + box.height

export const overlaps = (a: Box, b: Box): boolean =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height

export const boxBetween = (a: Point, b: Point): Box => ({
  x: Math.min(a.x, b.x),
  y: Math.min(a.y, b.y),
  width: Math.abs(a.x - b.x),
  height: Math.abs(a.y - b.y),
})

export const shift = (box: Box, dx: number, dy: number): Box => ({ ...box, x: box.x + dx, y: box.y + dy })

export const roundBox = (box: Box): Box => ({
  x: Math.round(box.x),
  y: Math.round(box.y),
  width: Math.round(box.width),
  height: Math.round(box.height),
})

/** Drags one handle. `square` keeps the proportions and `centered` keeps the middle. */
export function resizeBox(
  box: Box,
  handle: Handle,
  dx: number,
  dy: number,
  { square, centered }: { readonly square: boolean; readonly centered: boolean },
): Box {
  const horizontal = handle.includes('e') ? 1 : handle.includes('w') ? -1 : 0
  const vertical = handle.includes('s') ? 1 : handle.includes('n') ? -1 : 0
  const factor = centered ? 2 : 1
  let width = Math.max(1, box.width + dx * horizontal * factor)
  let height = Math.max(1, box.height + dy * vertical * factor)
  if (square && box.width > 0 && box.height > 0) {
    const ratio = box.width / box.height
    if (vertical === 0 || (horizontal !== 0 && width / height > ratio)) height = width / ratio
    else width = height * ratio
  }
  const place = (start: number, before: number, after: number, side: number) =>
    centered || side === 0 ? start + (before - after) / 2 : side === -1 ? start + before - after : start
  return {
    x: place(box.x, box.width, width, horizontal),
    y: place(box.y, box.height, height, vertical),
    width,
    height,
  }
}

type Edge = 'start' | 'middle' | 'end'
const EDGES: readonly Edge[] = ['start', 'middle', 'end']

const edgeOf = (start: number, length: number, edge: Edge): number =>
  edge === 'start' ? start : edge === 'end' ? start + length : start + length / 2

const span = (axis: 'x' | 'y', box: Box) =>
  axis === 'x' ? { start: box.x, length: box.width } : { start: box.y, length: box.height }

interface Snapped {
  readonly offset: number
  readonly guides: readonly Guide[]
}

/** The smallest move that lines an edge of the box up with one of the others. */
function snapAxis(axis: 'x' | 'y', box: Box, others: readonly Box[], reach: number, edges: readonly Edge[]): Snapped {
  const own = span(axis, box)
  let best: number | null = null
  for (const other of others) {
    const theirs = span(axis, other)
    for (const edge of edges)
      for (const target of EDGES) {
        const offset = edgeOf(theirs.start, theirs.length, target) - edgeOf(own.start, own.length, edge)
        if (Math.abs(offset) <= reach && (best === null || Math.abs(offset) < Math.abs(best))) best = offset
      }
  }
  if (best === null) return { offset: 0, guides: [] }
  const moved = axis === 'x' ? shift(box, best, 0) : shift(box, 0, best)
  const mine = span(axis, moved)
  const across = axis === 'x' ? 'y' : 'x'
  const guides = new Map<number, Guide>()
  for (const other of others) {
    const theirs = span(axis, other)
    for (const edge of edges)
      for (const target of EDGES) {
        const at = edgeOf(theirs.start, theirs.length, target)
        if (Math.abs(at - edgeOf(mine.start, mine.length, edge)) > 0.01) continue
        const [a, b, known] = [span(across, moved), span(across, other), guides.get(at)]
        guides.set(at, {
          axis,
          at,
          from: Math.min(a.start, b.start, known?.from ?? Infinity),
          to: Math.max(a.start + a.length, b.start + b.length, known?.to ?? -Infinity),
        })
      }
  }
  return { offset: best, guides: [...guides.values()] }
}

export function snapMove(box: Box, others: readonly Box[], reach: number) {
  const x = snapAxis('x', box, others, reach, EDGES)
  const y = snapAxis('y', box, others, reach, EDGES)
  return { dx: x.offset, dy: y.offset, guides: [...x.guides, ...y.guides] }
}

/** Only the dragged sides may move. */
export function snapResize(box: Box, handle: Handle, others: readonly Box[], reach: number) {
  const side = (start: string, end: string): readonly Edge[] =>
    handle.includes(start) ? ['start'] : handle.includes(end) ? ['end'] : []
  const x = snapAxis('x', box, others, reach, side('w', 'e'))
  const y = snapAxis('y', box, others, reach, side('n', 's'))
  return { dx: x.offset, dy: y.offset, guides: [...x.guides, ...y.guides] }
}

/** The free distances from one box to another, or to the sides of a box around it. */
export function distances(from: Box, to: Box): readonly Guide[] {
  const inside = contains(to, from) && contains(to, { x: from.x + from.width, y: from.y + from.height })
  const [right, bottom] = [from.x + from.width, from.y + from.height]
  const [otherRight, otherBottom] = [to.x + to.width, to.y + to.height]
  const middle = { x: from.x + from.width / 2, y: from.y + from.height / 2 }
  const lines: Guide[] = inside
    ? [
        { axis: 'y', at: middle.y, from: to.x, to: from.x },
        { axis: 'y', at: middle.y, from: right, to: otherRight },
        { axis: 'x', at: middle.x, from: to.y, to: from.y },
        { axis: 'x', at: middle.x, from: bottom, to: otherBottom },
      ]
    : [
        to.x >= right
          ? { axis: 'y', at: middle.y, from: right, to: to.x }
          : { axis: 'y', at: middle.y, from: otherRight, to: from.x },
        to.y >= bottom
          ? { axis: 'x', at: middle.x, from: bottom, to: to.y }
          : { axis: 'x', at: middle.x, from: otherBottom, to: from.y },
      ]
  return lines.filter(line => line.to - line.from >= 1)
}
