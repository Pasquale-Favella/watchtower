import type { DesignScreen } from '@watchtower/shared/schemas/design'
import { PenTool } from 'lucide-react'

import { boundsOf } from '../../camera.js'
import { KEY, NAME } from '../document.js'
import type { Point } from '../geometry.js'
import { insertLayer } from './draw.js'
import { toLocal, type Tool, type Workbench } from './tool.js'

/** `out` is where the curve leaves the point; it arrives from the opposite side. */
interface Anchor {
  readonly point: Point
  readonly out: Point | null
}

const round = (value: number): number => Math.round(value * 10) / 10
const write = ({ x, y }: Point): string => `${round(x)} ${round(y)}`
const mirror = ({ point, out }: Anchor): Point => (out ? { x: 2 * point.x - out.x, y: 2 * point.y - out.y } : point)

const segment = (from: Anchor, to: Anchor): string =>
  from.out || to.out
    ? `C${write(from.out ?? from.point)} ${write(mirror(to))} ${write(to.point)}`
    : `L${write(to.point)}`

export function pathOf(anchors: readonly Anchor[], closed: boolean): string {
  const [first] = anchors
  if (!first) return ''
  const lines = anchors.slice(1).map((anchor, index) => segment(anchors[index] ?? first, anchor))
  const last = anchors.at(-1)
  const end = closed && last && anchors.length > 1 ? [segment(last, first), 'Z'] : []
  return [`M${write(first.point)}`, ...lines, ...end].join(' ')
}

const STROKE = 2
/** On the display. */
const CLOSE_REACH = 8

function insertPath(bench: Workbench, screen: DesignScreen, anchors: readonly Anchor[], closed: boolean) {
  const local = anchors.map(({ point, out }) => ({ point: toLocal(screen, point), out: out && toLocal(screen, out) }))
  const points = local.flatMap(anchor => [anchor.point, anchor.out, anchor.out && mirror(anchor)])
  const bounds = boundsOf(points.filter(point => point !== null).map(point => ({ ...point, width: 0, height: 0 })))
  if (!bounds) return
  const [x, y] = [Math.floor(bounds.x - STROKE), Math.floor(bounds.y - STROKE)]
  const width = Math.ceil(bounds.width + 2 * STROKE) + 1
  const height = Math.ceil(bounds.height + 2 * STROKE) + 1
  const moved = local.map(({ point, out }) => ({
    point: { x: point.x - x, y: point.y - y },
    out: out && { x: out.x - x, y: out.y - y },
  }))
  insertLayer(
    bench,
    screen,
    'Drew a path',
    (place, key) =>
      `<svg ${KEY}="${key}" ${NAME}="Path" viewBox="0 0 ${width} ${height}" style="${place};width:${width}px;height:${height}px;overflow:visible" fill="${closed ? '#d4d4d8' : 'none'}" stroke="#18181b" stroke-width="${STROKE}" stroke-linecap="round" stroke-linejoin="round"><path d="${pathOf(moved, closed)}"/></svg>`,
    { x, y },
  )
}

/** Click for a corner, drag for a curve, click the first point to close; Enter or Escape ends an open path. */
export const penTool: Tool<'pen'> = {
  id: 'pen',
  label: 'Pen',
  icon: PenTool,
  shortcut: 'P',
  cursor: 'crosshair',
  start: bench => {
    let screen: DesignScreen | null = null
    let anchors: readonly Anchor[] = []
    const draw = (next?: Point) =>
      bench.show({
        path: {
          d: pathOf(next ? [...anchors, { point: next, out: null }] : anchors, false),
          points: anchors.map(({ point }) => point),
        },
      })
    const finish = (closed: boolean) => {
      if (screen && anchors.length > 1) insertPath(bench, screen, anchors, closed)
      screen = null
      anchors = []
      bench.show(null)
    }
    return {
      press: at => {
        screen ??= at.screen
        if (!screen) return null
        bench.editor.open(screen)
        const [first] = anchors
        if (!first) bench.select({ screenIds: [screen.id], keys: [] })
        const closes =
          first !== undefined &&
          anchors.length > 1 &&
          Math.hypot(first.point.x - at.point.x, first.point.y - at.point.y) <= bench.pixels(CLOSE_REACH)
        const anchor: Anchor = closes ? first : { point: at.point, out: null }
        const before = anchors
        if (!closes) anchors = [...anchors, anchor]
        draw()
        return {
          move: ({ point }) => {
            anchors = closes ? [{ ...anchor, out: point }, ...before.slice(1)] : [...before, { ...anchor, out: point }]
            draw()
          },
          end: () => {
            if (!closes) return
            finish(true)
            bench.use('select')
          },
          cancel: () => {
            anchors = before
            draw()
          },
        }
      },
      hover: ({ point }) => {
        if (anchors.length > 0) draw(point)
      },
      key: key => {
        if (anchors.length === 0) return false
        if (key === 'Backspace') {
          anchors = anchors.slice(0, -1)
          draw()
          return true
        }
        if (key !== 'Enter' && key !== 'Escape') return false
        finish(false)
        bench.use('select')
        return true
      },
      leave: () => finish(false),
    }
  },
}
