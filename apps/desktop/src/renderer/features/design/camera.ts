/** Screen pixels: a point `p` of the page shows at `p * zoom + (x, y)`. */
export interface Camera {
  readonly x: number
  readonly y: number
  readonly zoom: number
}

export interface Size {
  readonly width: number
  readonly height: number
}

export interface Box extends Size {
  readonly x: number
  readonly y: number
}

export const MIN_ZOOM = 0.02
export const MAX_ZOOM = 16
const FIT_PADDING = 72
/** Fitting never enlarges a small design. */
const FIT_MAX_ZOOM = 1

const clampZoom = (zoom: number): number => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom))

/** The page point under `at` stays there. */
export function zoomAt(camera: Camera, at: { readonly x: number; readonly y: number }, factor: number): Camera {
  const zoom = clampZoom(camera.zoom * factor)
  const ratio = zoom / camera.zoom
  return { x: at.x - (at.x - camera.x) * ratio, y: at.y - (at.y - camera.y) * ratio, zoom }
}

export const panBy = (camera: Camera, dx: number, dy: number): Camera => ({
  ...camera,
  x: camera.x + dx,
  y: camera.y + dy,
})

/** Null when there is nothing to enclose. */
export function boundsOf(boxes: readonly Box[]): Box | null {
  if (boxes.length === 0) return null
  const x = Math.min(...boxes.map(box => box.x))
  const y = Math.min(...boxes.map(box => box.y))
  return {
    x,
    y,
    width: Math.max(...boxes.map(box => box.x + box.width)) - x,
    height: Math.max(...boxes.map(box => box.y + box.height)) - y,
  }
}

export function fitCamera(bounds: Box | null, viewport: Size): Camera {
  if (bounds === null) return { x: viewport.width / 2, y: viewport.height / 2, zoom: 1 }
  const zoom = clampZoom(
    Math.min(
      FIT_MAX_ZOOM,
      (viewport.width - 2 * FIT_PADDING) / bounds.width,
      (viewport.height - 2 * FIT_PADDING) / bounds.height,
    ),
  )
  return {
    x: viewport.width / 2 - (bounds.x + bounds.width / 2) * zoom,
    y: viewport.height / 2 - (bounds.y + bounds.height / 2) * zoom,
    zoom,
  }
}

/** `margin` is in viewport sizes: 0.5 also keeps what is half a viewport away. */
export function isNear(box: Box, camera: Camera, viewport: Size, margin: number): boolean {
  const left = box.x * camera.zoom + camera.x
  const top = box.y * camera.zoom + camera.y
  return (
    left < viewport.width * (1 + margin) &&
    top < viewport.height * (1 + margin) &&
    left + box.width * camera.zoom > -viewport.width * margin &&
    top + box.height * camera.zoom > -viewport.height * margin
  )
}

/** Each live screen is a page of its own, so only this many are open at once. */
export const LIVE_MAX = 40
/** Shown smaller than this, in pixels of its longer side, a screen looks the same as its small image. */
export const LIVE_SIDE_MIN = 240

/** Below this width, in pixels, a screen has no room for its name. */
const LABEL_WIDTH_MIN = 48

/** Whether the zoom hides the name of every screen. */
export const hidesLabels = (screens: readonly Size[], zoom: number): boolean =>
  screens.every(screen => screen.width * zoom < LABEL_WIDTH_MIN)

export interface LiveCandidate<Id extends string> extends Box {
  readonly id: Id
  /** False when only the page itself can show the screen. */
  readonly hasImage: boolean
}

/** The screens to open as pages, nearest to the middle of the viewport first. */
export function liveScreens<Id extends string>(
  screens: readonly LiveCandidate<Id>[],
  camera: Camera,
  viewport: Size,
): readonly Id[] {
  const middle = { x: (viewport.width / 2 - camera.x) / camera.zoom, y: (viewport.height / 2 - camera.y) / camera.zoom }
  const distance = (box: Box) => Math.hypot(box.x + box.width / 2 - middle.x, box.y + box.height / 2 - middle.y)
  return screens
    .filter(
      screen =>
        isNear(screen, camera, viewport, 0) &&
        (!screen.hasImage || Math.max(screen.width, screen.height) * camera.zoom >= LIVE_SIDE_MIN),
    )
    .map(screen => ({ id: screen.id, distance: distance(screen) }))
    .toSorted((a, b) => a.distance - b.distance)
    .slice(0, LIVE_MAX)
    .map(({ id }) => id)
}
