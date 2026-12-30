import { RegistryContext, useAtomValue } from '@effect/atom-react'
import type { DesignPageId, DesignScreen, DesignScreenId } from '@watchtower/shared/schemas/design'
import { useCallback, useContext, useMemo } from 'react'

import {
  boundsOf,
  type Box,
  type Camera,
  fitCamera,
  hidesLabels,
  isNear,
  liveScreens,
  nearestFirst,
  panBy,
  revealCamera,
  zoomAt,
} from './camera.js'
import { canvasSizeAtom, pageCameraAtom, settledCameraAtom } from './canvas-atoms.js'

/** Lets a small pan reveal screens that are already loaded. */
const NEAR_MARGIN = 0.5
/** After this much stillness the screens are drawn again at the new zoom, and pages open or close. */
const SETTLE_MS = 160
const WHEEL_ZOOM_SPEED = 0.0025
/** A mouse notch reports a large delta; a trackpad pinch many small ones. */
const WHEEL_DELTA_MAX = 120
export const ZOOM_STEP = 1.25
const LINE_HEIGHT = 16
const GRID = 24
/** A press that moves less than this is a click. */
const DRAG_MIN = 3

const hasImage = (screen: DesignScreen) => screen.thumbnailVersion === screen.version

/**
 * The camera moves the DOM directly. React renders again only when it changes which screens are near or open as pages,
 * or the zoom label.
 */
export function useCanvasCamera({
  pageId,
  screens,
  covered,
  onMissingImages,
}: {
  readonly pageId: DesignPageId
  readonly screens: readonly DesignScreen[]
  /** Pixels at the right edge that a panel covers. */
  readonly covered: number
  /** Called when the camera rests over screens without an image, nearest first. Keep it stable. */
  readonly onMissingImages: (screenIds: readonly DesignScreenId[]) => void
}) {
  const registry = useContext(RegistryContext)
  const cameraAtom = pageCameraAtom(pageId)
  const settledAtom = settledCameraAtom(pageId)
  const size = useAtomValue(canvasSizeAtom)
  const bounds = useMemo(() => boundsOf(screens), [screens])
  const fitted = useMemo(() => fitCamera(bounds, size), [bounds, size])
  const measured = size.width > 0
  const open = { width: Math.max(size.width - covered, 1), height: size.height }

  const move = (change: (camera: Camera) => Camera) => registry.update(cameraAtom, camera => change(camera ?? fitted))
  const zoomBy = (factor: number) => move(camera => zoomAt(camera, { x: open.width / 2, y: open.height / 2 }, factor))

  const attachCanvas = useCallback(
    (canvas: HTMLElement | null) => {
      if (!canvas) return

      const observer = new ResizeObserver(([entry]) => {
        if (!entry) return
        const { width, height } = entry.contentRect
        registry.update(canvasSizeAtom, current =>
          current.width === width && current.height === height ? current : { width, height },
        )
      })
      observer.observe(canvas)

      const moveCamera = (change: (camera: Camera) => Camera) =>
        registry.update(cameraAtom, camera => (camera ? change(camera) : camera))

      // React's wheel listener is passive, so it cannot stop the window from zooming.
      const onWheel = (event: WheelEvent) => {
        event.preventDefault()
        const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? LINE_HEIGHT : 1
        const dx = event.deltaX * unit
        const dy = event.deltaY * unit
        if (event.ctrlKey || event.metaKey) {
          const edges = canvas.getBoundingClientRect()
          const at = { x: event.clientX - edges.left, y: event.clientY - edges.top }
          const delta = Math.max(-WHEEL_DELTA_MAX, Math.min(WHEEL_DELTA_MAX, dy))
          moveCamera(camera => zoomAt(camera, at, Math.exp(-delta * WHEEL_ZOOM_SPEED)))
        } else if (event.shiftKey && dx === 0) moveCamera(camera => panBy(camera, -dy, 0))
        else moveCamera(camera => panBy(camera, -dx, -dy))
      }

      const onPointerDown = (event: PointerEvent) => {
        if (event.button === 0) canvas.focus({ preventScroll: true })
        const onScreen = event.target instanceof Element && event.target.closest('[data-screen]') !== null
        if (event.button !== 1 && (event.button !== 0 || onScreen)) return
        event.preventDefault()
        canvas.setPointerCapture(event.pointerId)
        const start = { x: event.clientX, y: event.clientY }
        let last = start
        let dragged = false
        const onMove = (next: PointerEvent) => {
          if (Math.hypot(next.clientX - start.x, next.clientY - start.y) >= DRAG_MIN) dragged = true
          if (!dragged) return
          const dx = next.clientX - last.x
          const dy = next.clientY - last.y
          last = { x: next.clientX, y: next.clientY }
          moveCamera(camera => panBy(camera, dx, dy))
        }
        // The click that ends a drag must not clear the selection.
        const onClick = (click: MouseEvent) => {
          if (dragged) click.stopPropagation()
        }
        const onEnd = () => {
          canvas.removeEventListener('pointermove', onMove)
          canvas.removeEventListener('lostpointercapture', onEnd)
          window.setTimeout(() => canvas.removeEventListener('click', onClick, true))
        }
        canvas.addEventListener('pointermove', onMove)
        canvas.addEventListener('lostpointercapture', onEnd)
        canvas.addEventListener('click', onClick, true)
      }

      canvas.addEventListener('wheel', onWheel, { passive: false })
      canvas.addEventListener('pointerdown', onPointerDown)
      return () => {
        observer.disconnect()
        canvas.removeEventListener('wheel', onWheel)
        canvas.removeEventListener('pointerdown', onPointerDown)
      }
    },
    [registry, cameraAtom],
  )

  const attachWorld = useCallback(
    (world: HTMLElement | null) => {
      if (!world) return

      // Later changes to the screens or the window leave the view where it is.
      if (measured && screens.length > 0) registry.update(cameraAtom, camera => camera ?? fitted)
      const canvas = world.parentElement
      let settle: number | undefined
      const stop = registry.subscribe(
        cameraAtom,
        stored => {
          const camera = stored ?? fitted
          world.style.transform = `translate(${camera.x}px, ${camera.y}px) scale(${camera.zoom})`
          // The unit restyles every screen, so an overview, where nothing readable uses it, waits for stillness.
          const overview = hidesLabels(screens, camera.zoom)
          world.toggleAttribute('data-overview', overview)
          const setUnit = () => world.style.setProperty('--canvas-unit', `${1 / camera.zoom}`)
          if (!overview) setUnit()
          canvas?.style.setProperty('background-position', `${camera.x}px ${camera.y}px`)
          canvas?.style.setProperty('background-size', `${gridStep(camera.zoom)}px ${gridStep(camera.zoom)}px`)
          world.style.willChange = 'transform'
          window.clearTimeout(settle)
          settle = window.setTimeout(() => {
            world.style.willChange = ''
            setUnit()
            registry.set(settledAtom, stored)
            const missing = nearestFirst(screens, camera, size).filter(screen => !hasImage(screen))
            if (missing.length > 0) onMissingImages(missing.map(screen => screen.id))
          }, SETTLE_MS)
        },
        { immediate: true },
      )
      return () => {
        window.clearTimeout(settle)
        stop()
      }
    },
    [registry, cameraAtom, settledAtom, fitted, measured, screens, size, onMissingImages],
  )

  const nearKey = useAtomValue(cameraAtom, camera =>
    measured
      ? screens
          .filter(screen => isNear(screen, camera ?? fitted, size, NEAR_MARGIN))
          .map(screen => screen.id)
          .join(' ')
      : '',
  )
  const liveKey = useAtomValue(settledAtom, camera =>
    measured
      ? liveScreens(
          screens.map(screen => ({
            id: screen.id,
            x: screen.x,
            y: screen.y,
            width: screen.width,
            height: screen.height,
            hasImage: hasImage(screen),
          })),
          camera ?? fitted,
          size,
        ).join(' ')
      : '',
  )
  const zoomPercent = useAtomValue(cameraAtom, camera => Math.round((camera ?? fitted).zoom * 100))

  return {
    attachCanvas,
    attachWorld,
    bounds,
    nearIds: useMemo(() => new Set(nearKey.split(' ')), [nearKey]),
    liveIds: useMemo(() => new Set(liveKey.split(' ')), [liveKey]),
    zoomPercent,
    zoomBy,
    zoomToActual: () => move(camera => zoomAt(camera, { x: open.width / 2, y: open.height / 2 }, 1 / camera.zoom)),
    fit: () => registry.set(cameraAtom, fitCamera(bounds, open)),
    frame: (box: Box) => registry.set(cameraAtom, fitCamera(box, open)),
    reveal: (box: Box) => move(camera => revealCamera(box, camera, open)),
    pan: (dx: number, dy: number) => move(camera => panBy(camera, dx, dy)),
    nearestToMiddle: (): DesignScreen | undefined => nearestFirst(screens, registry.get(cameraAtom) ?? fitted, open)[0],
  }
}

/** Keeps the dots between one and two steps apart at every zoom. */
function gridStep(zoom: number): number {
  let step = GRID * zoom
  while (step < GRID) step *= 2
  while (step >= GRID * 2) step /= 2
  return step
}

export function useFrameScreen(pageId: DesignPageId): (box: Box, covered: number) => void {
  const registry = useContext(RegistryContext)
  return (box, covered) => {
    const { width, height } = registry.get(canvasSizeAtom)
    registry.set(pageCameraAtom(pageId), fitCamera(box, { width: Math.max(width - covered, 1), height }))
  }
}
