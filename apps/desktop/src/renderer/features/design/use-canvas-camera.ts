import { RegistryContext, useAtomValue } from '@effect/atom-react'
import type { DesignPageId, DesignScreen } from '@watchtower/shared/schemas/design'
import { useCallback, useContext, useMemo } from 'react'

import {
  boundsOf,
  type Box,
  type Camera,
  fitCamera,
  hidesLabels,
  isNear,
  liveScreens,
  panBy,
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
const KEY_ZOOM_STEP = 1.25
const LINE_HEIGHT = 16
const GRID = 24

const zoomKeys: Readonly<Record<string, number>> = {
  '=': KEY_ZOOM_STEP,
  '+': KEY_ZOOM_STEP,
  '-': 1 / KEY_ZOOM_STEP,
  _: 1 / KEY_ZOOM_STEP,
}

/**
 * The camera moves the DOM directly: React renders again only when the set of nearby screens or the zoom label
 * changes.
 */
export function useCanvasCamera(pageId: DesignPageId, screens: readonly DesignScreen[]) {
  const registry = useContext(RegistryContext)
  const cameraAtom = pageCameraAtom(pageId)
  const settledAtom = settledCameraAtom(pageId)
  const size = useAtomValue(canvasSizeAtom)
  const fitted = useMemo(() => fitCamera(boundsOf(screens), size), [screens, size])
  const measured = size.width > 0

  const move = useCallback(
    (change: (camera: Camera) => Camera) => registry.update(cameraAtom, camera => change(camera ?? fitted)),
    [registry, cameraAtom, fitted],
  )
  const zoomBy = useCallback(
    (factor: number) => move(camera => zoomAt(camera, { x: size.width / 2, y: size.height / 2 }, factor)),
    [move, size],
  )
  const fit = useCallback(() => registry.set(cameraAtom, null), [registry, cameraAtom])
  const zoomToActual = useCallback(
    () => move(camera => zoomAt(camera, { x: size.width / 2, y: size.height / 2 }, 1 / camera.zoom)),
    [move, size],
  )
  const frame = useCallback((box: Box) => registry.set(cameraAtom, fitCamera(box, size)), [registry, cameraAtom, size])

  const attachCanvas = useCallback(
    (canvas: HTMLElement | null) => {
      if (!canvas) return

      const observer = new ResizeObserver(([entry]) => {
        if (!entry) return
        const { width, height } = entry.contentRect
        // Observing reports once at the start, and a new size attaches the canvas again.
        registry.update(canvasSizeAtom, size =>
          size.width === width && size.height === height ? size : { width, height },
        )
      })
      observer.observe(canvas)

      // React's wheel listener is passive, so it cannot stop the window from zooming.
      const onWheel = (event: WheelEvent) => {
        event.preventDefault()
        const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? LINE_HEIGHT : 1
        const dx = event.deltaX * unit
        const dy = event.deltaY * unit
        if (event.ctrlKey || event.metaKey) {
          const bounds = canvas.getBoundingClientRect()
          const at = { x: event.clientX - bounds.left, y: event.clientY - bounds.top }
          const delta = Math.max(-WHEEL_DELTA_MAX, Math.min(WHEEL_DELTA_MAX, dy))
          move(camera => zoomAt(camera, at, Math.exp(-delta * WHEEL_ZOOM_SPEED)))
        } else if (event.shiftKey && dx === 0) move(camera => panBy(camera, -dy, 0))
        else move(camera => panBy(camera, -dx, -dy))
      }

      const onPointerDown = (event: PointerEvent) => {
        const onScreen = event.target instanceof Element && event.target.closest('[data-screen]') !== null
        if (event.button !== 1 && (event.button !== 0 || onScreen)) return
        event.preventDefault()
        canvas.focus({ preventScroll: true })
        canvas.setPointerCapture(event.pointerId)
        let last = { x: event.clientX, y: event.clientY }
        const onMove = (next: PointerEvent) => {
          const dx = next.clientX - last.x
          const dy = next.clientY - last.y
          last = { x: next.clientX, y: next.clientY }
          move(camera => panBy(camera, dx, dy))
        }
        const onEnd = () => {
          canvas.removeEventListener('pointermove', onMove)
          canvas.removeEventListener('lostpointercapture', onEnd)
        }
        canvas.addEventListener('pointermove', onMove)
        canvas.addEventListener('lostpointercapture', onEnd)
      }

      const onKeyDown = (event: KeyboardEvent) => {
        if (event.target !== canvas) return
        const command = event.ctrlKey || event.metaKey
        const factor = zoomKeys[event.key]
        if (factor !== undefined) zoomBy(factor)
        else if (event.key === '0' && command) zoomToActual()
        else if (event.code === 'Digit1' && event.shiftKey) fit()
        else return
        event.preventDefault()
      }

      canvas.addEventListener('wheel', onWheel, { passive: false })
      canvas.addEventListener('pointerdown', onPointerDown)
      canvas.addEventListener('keydown', onKeyDown)
      return () => {
        observer.disconnect()
        canvas.removeEventListener('wheel', onWheel)
        canvas.removeEventListener('pointerdown', onPointerDown)
        canvas.removeEventListener('keydown', onKeyDown)
      }
    },
    [registry, move, zoomBy, zoomToActual, fit],
  )

  const attachWorld = useCallback(
    (world: HTMLElement | null) => {
      if (!world) return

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
          }, SETTLE_MS)
        },
        { immediate: true },
      )
      return () => {
        window.clearTimeout(settle)
        stop()
      }
    },
    [registry, cameraAtom, settledAtom, fitted, screens],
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
            hasImage: screen.thumbnailVersion === screen.version,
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
    nearIds: useMemo(() => new Set(nearKey.split(' ')), [nearKey]),
    liveIds: useMemo(() => new Set(liveKey.split(' ')), [liveKey]),
    zoomPercent,
    zoomIn: () => zoomBy(KEY_ZOOM_STEP),
    zoomOut: () => zoomBy(1 / KEY_ZOOM_STEP),
    zoomToActual,
    fit,
    frame,
  }
}

/** Keeps the dots between one and two steps apart at every zoom. */
function gridStep(zoom: number): number {
  let step = GRID * zoom
  while (step < GRID) step *= 2
  while (step >= GRID * 2) step /= 2
  return step
}
