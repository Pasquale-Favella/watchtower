/** The axis the panel grows along. */
export type ResizableOrientation = 'horizontal' | 'vertical'
/** The edge that carries the handle: start is left or top, end right or bottom. */
export type ResizableEdge = 'start' | 'end'

export interface ResizeKeyOptions {
  readonly orientation: ResizableOrientation
  readonly edge: ResizableEdge
  readonly step: number
  readonly minSize: number
  readonly maxSize?: number | undefined
}

/** +1 when larger pointer coordinates grow the panel, -1 when they shrink it. */
function growDirection(edge: ResizableEdge): 1 | -1 {
  return edge === 'start' ? -1 : 1
}

/** Before clamping; null for a key that does not resize. End asks for an unbounded size until the panel clamps it. */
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

export function dragResizeTarget(
  startSize: number,
  startCoordinate: number,
  coordinate: number,
  edge: ResizableEdge,
): number {
  return startSize + growDirection(edge) * (coordinate - startCoordinate)
}

export function clampResizableSize(size: number, minSize: number, maxSize: number | undefined): number {
  return Math.min(maxSize ?? Number.POSITIVE_INFINITY, Math.max(minSize, Math.round(size)))
}
