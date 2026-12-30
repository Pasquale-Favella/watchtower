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
/** Of a side, so a narrow canvas still leaves room for the screens. */
const FIT_PADDING_MAX = 0.1
/** Fitting never enlarges a small design. */
const FIT_MAX_ZOOM = 1

const paddingOf = (side: number): number => Math.min(FIT_PADDING, side * FIT_PADDING_MAX)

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
      (viewport.width - 2 * paddingOf(viewport.width)) / bounds.width,
      (viewport.height - 2 * paddingOf(viewport.height)) / bounds.height,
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
const LIVE_SIDE_MIN = 240

/** Below this width, in pixels, a screen has no room for its name. */
const LABEL_WIDTH_MIN = 48

export const hidesLabels = (screens: readonly Size[], zoom: number): boolean =>
  screens.every(screen => screen.width * zoom < LABEL_WIDTH_MIN)

/** What a name and the space under it take, in pixels. */
export const LABEL_HEIGHT = 20

/** The free space above a screen, in page units. A screen that overlaps it from above does not count. */
export const gapAbove = (box: Box, others: readonly Box[]): number =>
  others.reduce((gap, other) => {
    const beside = other.x >= box.x + box.width || other.x + other.width <= box.x
    const distance = box.y - (other.y + other.height)
    return beside || distance < 0 ? gap : Math.min(gap, distance)
  }, Infinity)

interface LiveCandidate<Id extends string> extends Box {
  readonly id: Id
  /** False when only the page itself can show the screen. */
  readonly hasImage: boolean
}

const middleOf = (box: Box) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 })

export function nearestFirst<S extends Box>(screens: readonly S[], camera: Camera, viewport: Size): readonly S[] {
  const middle = { x: (viewport.width / 2 - camera.x) / camera.zoom, y: (viewport.height / 2 - camera.y) / camera.zoom }
  return screens
    .filter(screen => isNear(screen, camera, viewport, 0))
    .map(screen => ({ screen, distance: Math.hypot(middleOf(screen).x - middle.x, middleOf(screen).y - middle.y) }))
    .toSorted((a, b) => a.distance - b.distance)
    .map(({ screen }) => screen)
}

/** The screens to open as pages. */
export const liveScreens = <Id extends string>(
  screens: readonly LiveCandidate<Id>[],
  camera: Camera,
  viewport: Size,
): readonly Id[] =>
  nearestFirst(screens, camera, viewport)
    .filter(screen => !screen.hasImage || Math.max(screen.width, screen.height) * camera.zoom >= LIVE_SIDE_MIN)
    .slice(0, LIVE_MAX)
    .map(({ id }) => id)

/** Moves only as far as needed to show the whole box, and zooms out only when it does not fit. */
export function revealCamera(box: Box, camera: Camera, viewport: Size): Camera {
  const width = box.width * camera.zoom
  const height = box.height * camera.zoom
  const paddingX = paddingOf(viewport.width)
  const paddingY = paddingOf(viewport.height)
  const roomX = viewport.width - 2 * paddingX
  const roomY = viewport.height - 2 * paddingY
  if (width > roomX || height > roomY) return fitCamera(box, viewport)
  const left = box.x * camera.zoom + camera.x
  const top = box.y * camera.zoom + camera.y
  return panBy(
    camera,
    Math.max(paddingX - left, 0) + Math.min(paddingX + roomX - left - width, 0),
    Math.max(paddingY - top, 0) + Math.min(paddingY + roomY - top - height, 0),
  )
}

export interface Direction {
  readonly x: -1 | 0 | 1
  readonly y: -1 | 0 | 1
}

/** The closest screen in a direction, preferring one in the same row or column. */
export function screenToward<S extends Box>(screens: readonly S[], from: Box, { x, y }: Direction): S | undefined {
  const start = middleOf(from)
  return screens
    .map(screen => {
      const middle = middleOf(screen)
      const [dx, dy] = [middle.x - start.x, middle.y - start.y]
      return { screen, along: dx * x + dy * y, across: Math.abs(dx * y) + Math.abs(dy * x) }
    })
    .filter(({ along }) => along > 0)
    .toSorted((a, b) => a.along + 3 * a.across - (b.along + 3 * b.across))[0]?.screen
}
