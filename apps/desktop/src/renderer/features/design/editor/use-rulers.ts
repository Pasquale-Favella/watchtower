import { RegistryContext, useAtom, useAtomValue } from '@effect/atom-react'
import type { DesignPageId } from '@watchtower/shared/schemas/design'
import { useCallback, useContext } from 'react'

import type { Camera } from '../camera.js'
import { canvasSizeAtom, pageCameraAtom } from '../canvas-atoms.js'
import type { GuideAxis } from './geometry.js'
import { pageGuidesAtom, rulersShownAtom } from './ruler-atoms.js'

/** On the display. */
export const RULER_SIZE = 20
const LABEL_GAP = 64
const TICKS = 5
const STEPS = [5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10_000]

function drawRuler(canvas: HTMLCanvasElement, axis: GuideAxis, length: number, camera: Camera): void {
  const context = canvas.getContext('2d')
  if (!context) return
  const ratio = window.devicePixelRatio
  const [width, height] = axis === 'x' ? [length, RULER_SIZE] : [RULER_SIZE, length]
  canvas.width = Math.round(width * ratio)
  canvas.height = Math.round(height * ratio)
  context.scale(ratio, ratio)
  const style = getComputedStyle(canvas)
  context.strokeStyle = style.borderColor
  context.fillStyle = style.color
  context.font = `10px ${style.fontFamily}`
  const step = STEPS.find(size => size * camera.zoom >= LABEL_GAP) ?? 25_000
  const small = step / TICKS
  const first = Math.floor(-camera[axis] / camera.zoom / small)
  const last = Math.ceil((length - camera[axis]) / camera.zoom / small)
  context.beginPath()
  for (let index = first; index <= last; index += 1) {
    const at = Math.round(index * small * camera.zoom + camera[axis]) + 0.5
    const labelled = index % TICKS === 0
    const tick = labelled ? RULER_SIZE : 5
    if (axis === 'x') {
      context.moveTo(at, RULER_SIZE)
      context.lineTo(at, RULER_SIZE - tick)
    } else {
      context.moveTo(RULER_SIZE, at)
      context.lineTo(RULER_SIZE - tick, at)
    }
    if (!labelled) continue
    context.save()
    if (axis === 'x') context.translate(at + 3, 10)
    else {
      context.translate(10, at + 3)
      context.rotate(Math.PI / 2)
    }
    context.fillText(`${index * small}`, 0, 0)
    context.restore()
  }
  context.stroke()
}

export function useRulersShown() {
  const [shown, setShown] = useAtom(rulersShownAtom)
  return { shown, toggle: () => setShown(!shown) }
}

/** The rulers follow the camera without React, like the canvas. Guides follow it through CSS variables. */
export function useRulers(pageId: DesignPageId) {
  const registry = useContext(RegistryContext)
  const guidesAtom = pageGuidesAtom(pageId)
  const cameraAtom = pageCameraAtom(pageId)
  const attach = useCallback(
    (container: HTMLElement | null) => {
      if (!container) return
      let frame: number | undefined
      const draw = () => {
        frame = undefined
        const camera = registry.get(cameraAtom) ?? { x: 0, y: 0, zoom: 1 }
        const size = registry.get(canvasSizeAtom)
        container.style.setProperty('--camera-x', `${camera.x}px`)
        container.style.setProperty('--camera-y', `${camera.y}px`)
        container.style.setProperty('--camera-zoom', `${camera.zoom}`)
        for (const canvas of container.querySelectorAll('canvas'))
          if (canvas.dataset.axis === 'x') drawRuler(canvas, 'x', size.width, camera)
          else drawRuler(canvas, 'y', size.height, camera)
      }
      const drawSoon = () => {
        if (frame === undefined) frame = requestAnimationFrame(draw)
      }
      draw()
      const stops = [registry.subscribe(cameraAtom, drawSoon), registry.subscribe(canvasSizeAtom, drawSoon)]
      const theme = new MutationObserver(drawSoon)
      theme.observe(document.documentElement, { attributeFilter: ['class', 'style'] })
      return () => {
        theme.disconnect()
        if (frame !== undefined) cancelAnimationFrame(frame)
        for (const stop of stops) stop()
      }
    },
    [registry, cameraAtom],
  )
  const set = (axis: GuideAxis, change: (guides: readonly number[]) => readonly number[]) => {
    const guides = registry.get(guidesAtom)
    registry.set(guidesAtom, { ...guides, [axis]: change(guides[axis]) })
  }
  return {
    attach,
    guides: useAtomValue(guidesAtom),
    /** The place on the page for a distance from the edge of the canvas. */
    placeAt: (axis: GuideAxis, distance: number): number => {
      const camera = registry.get(cameraAtom) ?? { x: 0, y: 0, zoom: 1 }
      return Math.round((distance - camera[axis]) / camera.zoom)
    },
    add: (axis: GuideAxis, at: number) => set(axis, guides => (guides.includes(at) ? guides : [...guides, at])),
    /** Null takes the guide away. */
    move: (axis: GuideAxis, from: number, to: number | null) =>
      set(axis, guides =>
        guides.flatMap(guide => (guide !== from ? (guide === to ? [] : [guide]) : to === null ? [] : [to])),
      ),
  }
}
