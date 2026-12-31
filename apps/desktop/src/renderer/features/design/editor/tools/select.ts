import type { DesignScreen, DesignScreenId } from '@watchtower/shared/schemas/design'
import { MousePointer2 } from 'lucide-react'

import { boundsOf, type Box } from '../../camera.js'
import { copyHtml, FRAME, isText, keyOf, type LayerElement, layerOf, parentLayer } from '../document.js'
import type { Selection } from '../editor-atoms.js'
import { placeOf, type ScreenEdit } from '../edits.js'
import {
  boxBetween,
  distances,
  type Guide,
  type Handle,
  overlaps,
  type Point,
  resizeBox,
  roundBox,
  shift,
  snapMove,
  snapResize,
} from '../geometry.js'
import {
  type Drop,
  dropFinder,
  frameAt,
  freeingMover,
  freeMover,
  resizer,
  settledStyles,
  shiftBetween,
} from '../layout-edits.js'
import { boxOf, isFree, layersIn, outermostLayers, pickDeeper, pickLayer, snapTargets } from '../picking.js'
import { sizeLabel } from './draw.js'
import { type At, type Gesture, type Press, toLocal, type Tool, type Workbench } from './tool.js'

/** On the display. */
const SNAP_REACH = 6

const IDLE: Gesture = { move: () => undefined, end: () => undefined, cancel: () => undefined }

const toggle = <Item>(items: readonly Item[], item: Item): readonly Item[] =>
  items.includes(item) ? items.filter(other => other !== item) : [...items, item]

const toPage = (screen: Box, guides: readonly Guide[]): readonly Guide[] =>
  guides.map(guide => {
    const [along, across] = guide.axis === 'x' ? [screen.x, screen.y] : [screen.y, screen.x]
    return { ...guide, at: guide.at + along, from: guide.from + across, to: guide.to + across }
  })

const guidesOn = (bench: Workbench, screen: Box): readonly Box[] =>
  bench.guides().map(guide => shift(guide, -screen.x, -screen.y))

const isOnly = ({ screenIds }: Selection, screenId: DesignScreenId): boolean =>
  screenIds.length === 1 && screenIds[0] === screenId

/** The straight way there while Shift is held. */
const travelled = (start: Point, { point, shift: straight }: At) => {
  const [dx, dy] = [point.x - start.x, point.y - start.y]
  if (!straight) return { dx, dy }
  return Math.abs(dx) > Math.abs(dy) ? { dx, dy: 0 } : { dx: 0, dy }
}

function moveScreens(bench: Workbench, start: Point, screens: readonly DesignScreen[]): Gesture {
  const others = [...bench.screens().filter(screen => !screens.includes(screen)), ...bench.guides()]
  const bounds = boundsOf(screens)
  const put = (at: At): { readonly dx: number; readonly dy: number; readonly guides: readonly Guide[] } => {
    const { dx, dy } = travelled(start, at)
    if (at.command || !bounds) return { dx: Math.round(dx), dy: Math.round(dy), guides: [] }
    const snapped = snapMove(shift(bounds, dx, dy), others, bench.pixels(SNAP_REACH))
    return { dx: Math.round(dx + snapped.dx), dy: Math.round(dy + snapped.dy), guides: snapped.guides }
  }
  const restore = () => {
    bench.show(null)
    for (const screen of screens) bench.showScreen(screen, null)
  }
  return {
    move: at => {
      const { dx, dy, guides } = put(at)
      const moved = screens.map(screen => ({ screen, box: shift(screen, dx, dy) }))
      for (const { screen, box } of moved) bench.showScreen(screen, box)
      bench.show({ boxes: moved.map(({ box }) => box), guides })
    },
    end: (at, moved) => {
      const { dx, dy } = put(at)
      restore()
      if (!moved || (dx === 0 && dy === 0)) return
      const place = (box: (screen: DesignScreen) => Point) =>
        screens.map(screen => ({ _tag: 'updateScreen', screenId: screen.id, ...box(screen) }) as const)
      bench.editor.changeDesign({
        label: screens.length === 1 ? 'Moved a screen' : 'Moved screens',
        operations: place(({ x, y }) => ({ x: x + dx, y: y + dy })),
        undo: place(({ x, y }) => ({ x, y })),
      })
    },
    cancel: restore,
  }
}

function resizeScreen(bench: Workbench, start: Point, screen: DesignScreen, handle: Handle): Gesture {
  const others = [...bench.screens().filter(other => other !== screen), ...bench.guides()]
  const size = (at: At) => {
    const options = { square: at.shift, centered: at.alt }
    const [dx, dy] = [at.point.x - start.x, at.point.y - start.y]
    const box = resizeBox(screen, handle, dx, dy, options)
    if (at.command) return { box: roundBox(box), guides: [] }
    const snapped = snapResize(box, handle, others, bench.pixels(SNAP_REACH))
    return {
      box: roundBox(resizeBox(screen, handle, dx + snapped.dx, dy + snapped.dy, options)),
      guides: snapped.guides,
    }
  }
  const restore = () => {
    bench.show(null)
    bench.showScreen(screen, null)
  }
  return {
    move: at => {
      const { box, guides } = size(at)
      bench.showScreen(screen, box)
      bench.show({ boxes: [box], guides, label: sizeLabel(box) })
    },
    end: (at, moved) => {
      restore()
      if (!moved) return
      const { x, y, width, height } = screen
      bench.editor.changeDesign({
        label: 'Resized a screen',
        operations: [{ _tag: 'updateScreen', screenId: screen.id, ...size(at).box }],
        undo: [{ _tag: 'updateScreen', screenId: screen.id, x, y, width, height }],
      })
    },
    cancel: restore,
  }
}

function resizeLayer(
  bench: Workbench,
  start: Point,
  screen: DesignScreen,
  element: LayerElement,
  handle: Handle,
): Gesture {
  const from = boxOf(element)
  const targets = [...snapTargets([element], screen), ...guidesOn(bench, screen)]
  const editFor = resizer(element)
  const free = isFree(element)
  const size = (at: At) => {
    // A layer in a layout keeps its place, so it cannot grow around its middle.
    const options = { square: at.shift, centered: at.alt && free }
    const [dx, dy] = [at.point.x - start.x, at.point.y - start.y]
    const box = resizeBox(from, handle, dx, dy, options)
    if (at.command) return { box: roundBox(box), guides: [] }
    const snapped = snapResize(box, handle, targets, bench.pixels(SNAP_REACH))
    return { box: resizeBox(from, handle, dx + snapped.dx, dy + snapped.dy, options), guides: snapped.guides }
  }
  const restore = () => {
    bench.show(null)
    bench.editor.preview(screen.id, null)
  }
  return {
    move: at => {
      const { box, guides } = size(at)
      bench.editor.preview(screen.id, [editFor(box)])
      // Its container has the last word on the size.
      const shown = boxOf(element)
      bench.show({
        boxes: [shift(shown, screen.x, screen.y)],
        guides: toPage(screen, guides),
        label: sizeLabel(shown),
      })
    },
    end: (at, moved) => {
      restore()
      if (moved) bench.editor.edit(screen.id, { label: 'Resized a layer', edits: [editFor(size(at).box)] })
    },
    cancel: restore,
  }
}

/** Copies stay where the layers were taken from, so what moves is always the original. */
const copyOf = (element: LayerElement) => {
  const { key, html } = copyHtml(element)
  const at = { parentKey: placeOf(element).parentKey, beforeKey: keyOf(element) }
  return { key, insert: { _tag: 'insert', at, html } as const }
}
const copyEdits = (elements: readonly LayerElement[]): readonly ScreenEdit[] =>
  elements.map(element => copyOf(element).insert)

/** Copies that fill the places of the layers while those are dragged, and take no room of their own. */
const standIns = (elements: readonly LayerElement[]): readonly ScreenEdit[] =>
  elements.flatMap(element => {
    const { key, insert } = copyOf(element)
    const { styles } = freeingMover(element)(0, 0)
    return [insert, { _tag: 'setStyle', key, styles: { ...styles, 'pointer-events': 'none' } }]
  })

/** Free layers join the frame they are dropped on, and leave the one they are dragged out of. */
function reframe(document: Document | null, elements: readonly LayerElement[], point: Point) {
  const held = elements.map(parentLayer)
  if (!document || !held.every(parent => parent === null || parent.hasAttribute(FRAME))) return null
  const frame = frameAt(document, point, elements)
  if (held.every(parent => parent === frame)) return null
  return {
    frame,
    moves: elements.map(element => ({
      by: shiftBetween(element, frame),
      styles: settledStyles(element),
      edit: { _tag: 'move', key: keyOf(element), at: { parentKey: frame && keyOf(frame), beforeKey: null } } as const,
    })),
  }
}

function moveFree(bench: Workbench, start: Point, screen: DesignScreen, elements: readonly LayerElement[]): Gesture {
  const boxes = elements.map(boxOf)
  const bounds = boundsOf(boxes)
  const targets = [...snapTargets(elements, screen), ...guidesOn(bench, screen)]
  const movers = elements.map(element => (isFree(element) ? freeMover(element) : freeingMover(element)))
  const put = (at: At) => {
    const { dx, dy } = travelled(start, at)
    if (at.command || !bounds) return { dx: Math.round(dx), dy: Math.round(dy), guides: [] }
    const snapped = snapMove(shift(bounds, dx, dy), targets, bench.pixels(SNAP_REACH))
    return { dx: Math.round(dx + snapped.dx), dy: Math.round(dy + snapped.dy), guides: snapped.guides }
  }
  const restore = () => {
    bench.show(null)
    bench.editor.preview(screen.id, null)
  }
  const copies = once(() => {
    // Alt may come late, when the layers already show the last preview.
    bench.editor.preview(screen.id, null)
    return copyEdits(elements)
  })
  return {
    move: at => {
      const { dx, dy, guides } = put(at)
      const into = reframe(bench.editor.liveOf(screen.id), elements, toLocal(screen, at.point))?.frame
      bench.editor.preview(screen.id, [...(at.alt ? copies() : []), ...movers.map(move => move(dx, dy))])
      bench.show({
        boxes: boxes.map(box => shift(box, screen.x + dx, screen.y + dy)),
        guides: toPage(screen, guides),
        ...(into && { into: shift(boxOf(into), screen.x, screen.y) }),
      })
    },
    end: (at, moved) => {
      restore()
      if (!moved) return
      const { dx, dy } = put(at)
      const joined = reframe(bench.editor.liveOf(screen.id), elements, toLocal(screen, at.point))
      const moves = movers.map((move, index) => {
        const into = joined?.moves[index]
        if (!into) return move(dx, dy)
        const { styles, ...edit } = move(dx + into.by.x, dy + into.by.y)
        return { ...edit, styles: { ...styles, ...into.styles } }
      })
      bench.editor.edit(screen.id, {
        label: at.alt ? 'Copied a layer' : 'Moved a layer',
        edits: [...(at.alt ? copies() : []), ...moves, ...(joined?.moves.map(({ edit }) => edit) ?? [])],
      })
    },
    cancel: restore,
  }
}

/** Copying writes out the HTML of the layers, too slow for every step of a drag. */
function once<Value>(make: () => Value): () => Value {
  let made: { readonly value: Value } | null = null
  return () => (made ??= { value: make() }).value
}

/** Layers in a layout change their order instead of their coordinates. */
function reorder(bench: Workbench, start: Point, screen: DesignScreen, elements: readonly LayerElement[]): Gesture {
  const boxes = elements.map(boxOf)
  const document = bench.editor.liveOf(screen.id)
  const findDrop = document && dropFinder(document, elements)
  const copies = once(() => {
    bench.editor.preview(screen.id, null)
    return standIns(elements)
  })
  let drop: Drop | null = null
  const restore = () => {
    bench.show(null)
    bench.editor.preview(screen.id, null)
  }
  return {
    move: at => {
      const [dx, dy] = [at.point.x - start.x, at.point.y - start.y]
      bench.editor.preview(screen.id, [
        ...(at.alt ? copies() : []),
        ...elements.map(
          element =>
            ({
              _tag: 'setStyle',
              key: keyOf(element),
              styles: { translate: `${dx}px ${dy}px`, opacity: '0.7', 'pointer-events': 'none', 'z-index': '9999' },
            }) as const,
        ),
      ])
      drop = findDrop && findDrop(toLocal(screen, at.point))
      bench.show({
        boxes: boxes.map(box => shift(box, screen.x + dx, screen.y + dy)),
        ...(drop && { drop: shift(drop.line, screen.x, screen.y) }),
        ...(drop?.into && { into: shift(drop.into, screen.x, screen.y) }),
      })
    },
    end: (at, moved) => {
      restore()
      const [first] = elements
      if (!moved || !drop || !first) return
      const before = placeOf(first)
      const stays = before.parentKey === drop.at.parentKey && before.beforeKey === drop.at.beforeKey
      if (stays && elements.length === 1 && !at.alt) return
      const place = drop.at
      bench.editor.edit(screen.id, {
        label: at.alt ? 'Copied a layer' : 'Moved a layer',
        edits: [
          ...(at.alt ? copyEdits(elements) : []),
          ...elements.map(element => ({ _tag: 'move', key: keyOf(element), at: place }) as const),
        ],
      })
    },
    cancel: restore,
  }
}

function marquee(bench: Workbench, start: Point, finish: (box: Box) => Selection, click: () => void): Gesture {
  return {
    move: ({ point }) => {
      const box = boxBetween(start, point)
      bench.select(finish(box))
      bench.show({ marquee: box })
    },
    end: (_at, moved) => {
      bench.show(null)
      if (!moved) click()
    },
    cancel: () => bench.show(null),
  }
}

function pressHandle(bench: Workbench, { point }: Press, handle: Handle): Gesture | null {
  const { screenIds, keys } = bench.selection()
  const screen = bench.screens().find(({ id }) => id === screenIds[0])
  if (!screen) return null
  if (keys.length === 0) return resizeScreen(bench, point, screen, handle)
  const document = bench.editor.liveOf(screen.id)
  const element = document && outermostLayers(document, keys)[0]
  return element ? resizeLayer(bench, point, screen, element, handle) : null
}

function pressName(bench: Workbench, { point, shift: adds }: Press, screen: DesignScreen): Gesture {
  const { screenIds } = bench.selection()
  if (adds) {
    bench.select({ screenIds: toggle(screenIds, screen.id), keys: [] })
    return IDLE
  }
  const ids = screenIds.includes(screen.id) ? screenIds : [screen.id]
  bench.select({ screenIds: ids, keys: [] })
  return moveScreens(
    bench,
    point,
    bench.screens().filter(({ id }) => ids.includes(id)),
  )
}

function pressScreen(bench: Workbench, at: Press, screen: DesignScreen): Gesture {
  // Without a name to hold, the screen itself is the handle.
  if (bench.overview()) return pressName(bench, at, screen)
  const selection = bench.selection()
  const document = bench.editor.liveOf(screen.id)
  const active = isOnly(selection, screen.id)
  if (!document || (!active && !at.command)) {
    const screenIds = at.shift ? toggle(selection.screenIds, screen.id) : [screen.id]
    bench.select({ screenIds, keys: [] })
    return IDLE
  }
  const local = toLocal(screen, at.point)
  const keys = active ? selection.keys : []
  const key = pickLayer(document, screen, local, keys, at.command)
  const selectOnly = (chosen: readonly string[]) => bench.select({ screenIds: [screen.id], keys: chosen })
  if (key === null)
    return marquee(
      bench,
      at.point,
      box => ({ screenIds: [screen.id], keys: layersIn(document, screen, shift(box, -screen.x, -screen.y)) }),
      () => selectOnly([]),
    )
  if (at.shift) {
    selectOnly(toggle(keys, key))
    return IDLE
  }
  const kept = keys.includes(key) ? keys : [key]
  selectOnly(kept)
  const elements = outermostLayers(document, kept)
  let gesture: Gesture | null = null
  return {
    move: next => {
      gesture ??=
        next.command || elements.every(isFree)
          ? moveFree(bench, at.point, screen, elements)
          : reorder(
              bench,
              at.point,
              screen,
              elements.filter(element => !isFree(element)),
            )
      gesture.move(next)
    },
    end: (next, moved) => {
      if (moved) gesture?.end(next, moved)
      else if (kept.length > 1) selectOnly([key])
    },
    cancel: () => gesture?.cancel(),
  }
}

/** Shows what a press would select, and with Alt the distances from the selected layer. */
function hover(bench: Workbench, press: Press): void {
  const { screen } = press
  const selection = bench.selection()
  const document = screen && isOnly(selection, screen.id) ? bench.editor.liveOf(screen.id) : null
  if (!screen || !document) {
    bench.hover(null)
    bench.show(null)
    return
  }
  const { keys } = selection
  const key =
    press.on === 'canvas' ? pickLayer(document, screen, toLocal(screen, press.point), keys, press.command) : null
  bench.hover(key === null ? null : { screenId: screen.id, key })
  const from = press.alt && keys.length === 1 && keys[0] !== undefined ? layerOf(document, keys[0]) : null
  if (!from) {
    bench.show(null)
    return
  }
  const other = key !== null && key !== keys[0] ? layerOf(document, key) : null
  const around = other ? boxOf(other) : { x: 0, y: 0, width: screen.width, height: screen.height }
  bench.show({ distances: distances(shift(boxOf(from), screen.x, screen.y), shift(around, screen.x, screen.y)) })
}

/** Goes to the screen first, then a level deeper each time, and types into a text. */
function doubleClick(bench: Workbench, press: Press, again: boolean): void {
  const { screen } = press
  if (!screen) return
  const document = bench.editor.liveOf(screen.id)
  const [key] = bench.selection().keys
  if (press.on === 'name' || !again || !document || key === undefined) {
    bench.zoomTo(screen)
    return
  }
  const current = layerOf(document, key)
  if (current && isText(current)) bench.editText({ screenId: screen.id, key })
  else {
    const deeper = pickDeeper(document, toLocal(screen, press.point), key)
    if (deeper !== null) bench.select({ screenIds: [screen.id], keys: [deeper] })
  }
}

export const selectTool: Tool<'select'> = {
  id: 'select',
  label: 'Select',
  icon: MousePointer2,
  shortcut: 'V',
  cursor: 'default',
  start: bench => ({
    hover: at => hover(bench, at),
    doubleClick: (at, again) => doubleClick(bench, at, again),
    press: at => {
      if (typeof at.on === 'object') return pressHandle(bench, at, at.on.handle)
      if (at.screen) return at.on === 'name' ? pressName(bench, at, at.screen) : pressScreen(bench, at, at.screen)
      if (!at.shift) return null
      return marquee(
        bench,
        at.point,
        box => ({
          screenIds: bench
            .screens()
            .filter(screen => overlaps(screen, box))
            .map(({ id }) => id),
          keys: [],
        }),
        () => undefined,
      )
    },
  }),
}
