/** The axis a resizable panel grows along: horizontal resizes its width, vertical its height. */
export type ResizableOrientation = 'horizontal' | 'vertical'
/** The panel edge that carries the handle: start is the left (or top) edge, end the right (or bottom) edge. */
export type ResizableEdge = 'start' | 'end'

export interface ResizeKeyOptions {
  readonly orientation: ResizableOrientation
  readonly edge: ResizableEdge
  readonly step: number
  readonly minSize: number
  readonly maxSize?: number | undefined
}

/** +1 when moving the pointer towards larger coordinates grows the panel, -1 when it shrinks it. */
function growDirection(edge: ResizableEdge): 1 | -1 {
  return edge === 'start' ? -1 : 1
}

/**
 * The size a key press on the handle asks for, before clamping, or null for a key that does not resize. The arrow
 * keys of the panel's axis move the handle one step the way the arrow points; Home asks for the minimum and End for
 * the maximum, which is unbounded until the panel clamps it.
 */
export function keyboardResizeTarget(key: string, size: number, options: ResizeKeyOptions): number | null {
  const [towardsStart, towardsEnd] =
    options.orientation === 'horizontal' ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown']
  const direction = growDirection(options.edge)
  if (key === towardsEnd) return size + direction * options.step
  if (key === towardsStart) return size - direction * options.step
  if (key === 'Home') return options.minSize
  if (key === 'End') return options.maxSize ?? Number.POSITIVE_INFINITY
  return null
}

/** The size a pointer drag asks for, before clamping, from where the drag started. */
export function dragResizeTarget(
  startSize: number,
  startCoordinate: number,
  coordinate: number,
  edge: ResizableEdge,
): number {
  return startSize + growDirection(edge) * (coordinate - startCoordinate)
}

/** Keeps a size within the bounds; a missing maximum leaves it unbounded above. */
export function clampResizableSize(size: number, minSize: number, maxSize: number | undefined): number {
  return Math.min(maxSize ?? Number.POSITIVE_INFINITY, Math.max(minSize, Math.round(size)))
}
