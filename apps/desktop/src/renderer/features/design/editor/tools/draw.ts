import type { DesignScreen } from '@watchtower/shared/schemas/design'
import { Circle, Frame, type LucideIcon, Square } from 'lucide-react'
import { toast } from 'sonner'

import { boundsOf, type Box } from '../../camera.js'
import { FRAME, KEY, keyOf, type LayerElement, NAME, newKey } from '../document.js'
import type { ScreenEdit } from '../edits.js'
import { boxBetween, type Point, roundBox, shift } from '../geometry.js'
import { frameLayers } from '../layer-commands.js'
import { coversLayers, frameAt, layersInside, movedInto, placedAt } from '../layout-edits.js'
import { boxOf, isFree } from '../picking.js'
import { type At, type Gesture, type Tool, type Workbench } from './tool.js'

/** The box between two points: Shift makes it square, Alt grows it from the first point. */
function drawnBox(start: Point, { point, shift: square, alt }: At): Box {
  let [dx, dy] = [point.x - start.x, point.y - start.y]
  if (square) {
    const side = Math.max(Math.abs(dx), Math.abs(dy))
    dx = dx < 0 ? -side : side
    dy = dy < 0 ? -side : side
  }
  const end = { x: start.x + dx, y: start.y + dy }
  return roundBox(boxBetween(alt ? { x: start.x - dx, y: start.y - dy } : start, end))
}

export const sizeLabel = ({ width, height }: Box): string => `${Math.round(width)} × ${Math.round(height)}`

export function drawGesture(bench: Workbench, start: Point, finish: (box: Box | null) => void): Gesture {
  return {
    move: at => {
      const box = drawnBox(start, at)
      bench.show({ boxes: [box], label: sizeLabel(box) })
    },
    end: (at, moved) => {
      bench.show(null)
      finish(moved ? drawnBox(start, at) : null)
    },
    cancel: () => bench.show(null),
  }
}

/**
 * Puts a new element on a screen, or in the frame under its corner, on top of the others. Selects it. `inside` are
 * free layers that go into it.
 */
export function insertLayer(
  bench: Workbench,
  screen: DesignScreen,
  label: string,
  html: (style: string, key: string) => string,
  at: Point,
  inside: readonly LayerElement[] = [],
): string {
  const document = bench.editor.liveOf(screen.id)
  const frame = document && frameAt(document, at)
  const key = newKey()
  bench.editor.edit(screen.id, {
    label,
    edits: [
      {
        _tag: 'insert',
        at: { parentKey: frame && keyOf(frame), beforeKey: null },
        html: html(document ? placedAt(document, at, frame) : `position:absolute;left:${at.x}px;top:${at.y}px`, key),
      },
      ...inside.flatMap((element): readonly ScreenEdit[] => [
        movedInto(element, at),
        { _tag: 'move', key: keyOf(element), at: { parentKey: key, beforeKey: null } },
      ]),
    ],
  })
  bench.select({ screenIds: [screen.id], keys: [key] })
  return key
}

interface Enclosed {
  /** Free layers move into the frame, and it wraps those in a layout where they are. It only lies over the rest. */
  readonly kind: 'free' | 'laid-out' | 'mixed'
  readonly layers: readonly LayerElement[]
  /** It lies over something that stays under it, which a fill would hide. */
  readonly covers: boolean
}
const NOTHING_INSIDE: Enclosed = { kind: 'free', layers: [], covers: false }

/** What a new frame was drawn around, in units of the screen. */
function enclosed(bench: Workbench, screen: DesignScreen, box: Box): Enclosed {
  const document = bench.editor.liveOf(screen.id)
  if (!document) return NOTHING_INSIDE
  const holder = frameAt(document, box) ?? document.body
  const layers = layersInside(holder, box)
  const parent = layers[0]?.parentElement
  if (parent && layers.some(layer => layer.parentElement !== parent)) return { kind: 'mixed', layers, covers: true }
  if (!parent || (parent === holder && layers.every(isFree)))
    return { kind: 'free', layers, covers: coversLayers(holder, box, layers) }
  // Much wider or taller than those layers, it was not drawn to hold them.
  const held = boundsOf(layers.map(boxOf))
  if (held && (held.width < box.width / 2 || held.height < box.height / 2))
    return { kind: 'free', layers: [], covers: true }
  return { kind: layers.some(isFree) ? 'mixed' : 'laid-out', layers, covers: true }
}

function shapeTool<Id extends string>(
  id: Id,
  label: string,
  icon: LucideIcon,
  shortcut: string,
  { size, style, mark = '' }: { readonly size: number; readonly style: string; readonly mark?: string },
): Tool<Id> {
  return {
    id,
    label,
    icon,
    shortcut,
    cursor: 'crosshair',
    start: bench => ({
      press: ({ screen, point }) => {
        if (!screen) return id === 'frame' ? newScreenGesture(bench, point) : null
        bench.editor.open(screen)
        return drawGesture(bench, point, drawn => {
          const box = drawn ?? { ...point, width: size, height: size }
          const { x, y } = shift(box, -screen.x, -screen.y)
          const at = { x: Math.round(x), y: Math.round(y) }
          const around = id === 'frame' && drawn ? enclosed(bench, screen, { ...drawn, ...at }) : NOTHING_INSIDE
          if (around.kind === 'laid-out') {
            const target = { editor: bench.editor, screen, keys: around.layers.map(keyOf) }
            const keys = frameLayers(target)
            if (keys) {
              bench.select({ screenIds: [screen.id], keys })
              bench.leaveTool()
              return
            }
          }
          if (around.kind !== 'free')
            toast.info('The frame lies over these layers', {
              id: 'design:nesting',
              description: 'Holding them would move them or change how they look.',
            })
          insertLayer(
            bench,
            screen,
            `Drew a ${label.toLowerCase()}`,
            (place, key) =>
              `<div ${KEY}="${key}" ${NAME}="${label}"${mark} style="${place};width:${box.width}px;height:${box.height}px;box-sizing:border-box;${around.covers ? '' : style}"></div>`,
            at,
            around.kind === 'free' ? around.layers : [],
          )
          bench.leaveTool()
        })
      },
    }),
  }
}

const SCREEN_MIN = 40

function newScreenGesture(bench: Workbench, start: Point): Gesture {
  return drawGesture(bench, start, box => {
    if (box && box.width >= SCREEN_MIN && box.height >= SCREEN_MIN) bench.addScreen(box)
    bench.leaveTool()
  })
}

export const frameTool = shapeTool('frame', 'Frame', Frame, 'F', {
  size: 160,
  style: 'background:#fff',
  mark: ` ${FRAME}`,
})
export const rectangleTool = shapeTool('rectangle', 'Rectangle', Square, 'R', {
  size: 100,
  style: 'background:#d4d4d8',
})
export const ellipseTool = shapeTool('ellipse', 'Ellipse', Circle, 'O', {
  size: 100,
  style: 'background:#d4d4d8;border-radius:50%',
})
