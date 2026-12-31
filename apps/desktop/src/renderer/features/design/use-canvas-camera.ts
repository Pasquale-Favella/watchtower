import { RegistryContext, useAtomValue } from '@effect/atom-react'
import type { DesignPageId, DesignScreen, DesignScreenId } from '@watchtower/shared/schemas/design'
import { useCallback, useContext, useMemo, useRef } from 'react'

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

/** The camera moves the DOM directly. React renders again only when it changes which screens are near or open as pages. */
export function useCanvasCamera({
  pageId,
  screens,
  onMissingImages,
  attachTools,
}: {
  readonly pageId: DesignPageId
  readonly screens: readonly DesignScreen[]
  /** Called when the camera rests over screens without an image, nearest first. Keep it stable. */
  readonly onMissingImages: (screenIds: readonly DesignScreenId[]) => void
  /** Listens before the camera does, so a tool can take an event. Returns its cleanup. Keep it stable. */
  readonly attachTools: (canvas: HTMLElement) => () => void
}) {
  const registry = useContext(RegistryContext)
  const cameraAtom = pageCameraAtom(pageId)
  const settledAtom = settledCameraAtom(pageId)
  const size = useAtomValue(canvasSizeAtom)
  const bounds = useMemo(() => boundsOf(screens), [screens])
  const fitted = useMemo(() => fitCamera(bounds, size), [bounds, size])
  const measured = size.width > 0
  const middle = { x: size.width / 2, y: size.height / 2 }
  const element = useRef<HTMLElement>(null)

  const move = (change: (camera: Camera) => Camera) => registry.update(cameraAtom, camera => change(camera ?? fitted))
  const zoomBy = (factor: number) => move(camera => zoomAt(camera, middle, factor))

  const attachCanvas = useCallback(
    (canvas: HTMLElement | null) => {
      element.current = canvas
      if (!canvas) return
      const detachTools = attachTools(canvas)

      const observer = new ResizeObserver(([entry]) => {
        if (!entry) return
        const { width, height } = entry.contentRect
        registry.update(canvasSizeAtom, current =>
          current.width === width && current.height === height ? current : { width, height },
        )
      })
      observer.observe(canvas)

      const moveCamera = (change: (camera: Camera) => Camera) =>
        registry.update(cameraAtom, camera => change(camera ?? fitCamera(null, registry.get(canvasSizeAtom))))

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

      let spaceHeld = false
      const holdSpace = (held: boolean) => {
        spaceHeld = held
        canvas.toggleAttribute('data-grab', held)
      }
      const onKeyDown = (event: KeyboardEvent) => {
        if (event.key !== ' ' || event.target !== canvas) return
        event.preventDefault()
        holdSpace(true)
      }
      const onKeyUp = (event: KeyboardEvent) => {
        if (event.key === ' ') holdSpace(false)
      }
      const onBlur = () => {
        holdSpace(false)
        // The window losing focus leaves the canvas the active element.
        if (document.activeElement !== canvas) canvas.removeAttribute('data-pointer')
      }

      // Only a press that starts and ends on the background, without a drag, clears the selection.
      let backgroundPress = false
      const onClick = (event: MouseEvent) => {
        if (event.target === canvas && !backgroundPress) event.stopPropagation()
      }

      const onPointerDown = (event: PointerEvent) => {
        canvas.focus({ preventScroll: true })
        // The browser shows the ring for a click too when a key was used before it.
        canvas.toggleAttribute('data-pointer', true)
        const onScreen = event.target instanceof Element && event.target.closest('[data-screen]') !== null
        const panning = spaceHeld || canvas.hasAttribute('data-hand')
        backgroundPress = event.button === 0 && !onScreen && !panning
        if (event.button !== 1 && !panning && !backgroundPress) return
        event.preventDefault()
        canvas.setPointerCapture(event.pointerId)
        const start = { x: event.clientX, y: event.clientY }
        let last = start
        let dragged = false
        const onMove = (next: PointerEvent) => {
          if (Math.hypot(next.clientX - start.x, next.clientY - start.y) >= DRAG_MIN) dragged = true
          if (!dragged) return
          backgroundPress = false
          const dx = next.clientX - last.x
          const dy = next.clientY - last.y
          last = { x: next.clientX, y: next.clientY }
          moveCamera(camera => panBy(camera, dx, dy))
        }
        const onEnd = () => {
          canvas.removeEventListener('pointermove', onMove)
          canvas.removeEventListener('lostpointercapture', onEnd)
        }
        canvas.addEventListener('pointermove', onMove)
        canvas.addEventListener('lostpointercapture', onEnd)
      }

      canvas.addEventListener('wheel', onWheel, { passive: false })
      canvas.addEventListener('pointerdown', onPointerDown)
      canvas.addEventListener('click', onClick, true)
      canvas.addEventListener('keydown', onKeyDown)
      canvas.addEventListener('keyup', onKeyUp)
      canvas.addEventListener('blur', onBlur)
      return () => {
        element.current = null
        detachTools()
        observer.disconnect()
        canvas.removeEventListener('wheel', onWheel)
        canvas.removeEventListener('pointerdown', onPointerDown)
        canvas.removeEventListener('click', onClick, true)
        canvas.removeEventListener('keydown', onKeyDown)
        canvas.removeEventListener('keyup', onKeyUp)
        canvas.removeEventListener('blur', onBlur)
      }
    },
    [registry, cameraAtom, attachTools],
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

  return {
    attachCanvas,
    attachWorld,
    bounds,
    fitted,
    nearIds: useMemo(() => new Set(nearKey.split(' ')), [nearKey]),
    liveIds: useMemo(() => new Set(liveKey.split(' ')), [liveKey]),
    zoomBy,
    zoomToActual: () => move(camera => zoomAt(camera, middle, 1 / camera.zoom)),
    fit: () => registry.set(cameraAtom, fitted),
    frame: useCallback((box: Box) => registry.set(cameraAtom, fitCamera(box, size)), [registry, cameraAtom, size]),
    reveal: (box: Box) => move(camera => revealCamera(box, camera, size)),
    pan: (dx: number, dy: number) => move(camera => panBy(camera, dx, dy)),
    nearestToMiddle: (): DesignScreen | undefined => nearestFirst(screens, registry.get(cameraAtom) ?? fitted, size)[0],
    focus: () => element.current?.focus({ preventScroll: true }),
  }
}

/** Keeps the dots between one and two steps apart at every zoom. */
function gridStep(zoom: number): number {
  let step = GRID * zoom
  while (step < GRID) step *= 2
  while (step >= GRID * 2) step /= 2
  return step
}

/** Apart from the canvas, so the label can change on every frame of a zoom without the screens rendering again. */
export const useZoomPercent = (pageId: DesignPageId, fitted: Camera): number =>
  useAtomValue(pageCameraAtom(pageId), camera => Math.round((camera ?? fitted).zoom * 100))
