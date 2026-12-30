import {
  DESIGN_NAME_MAX_CHARS,
  type DesignId,
  type DesignPageId,
  type DesignScreenId,
} from '@watchtower/shared/schemas/design'
import * as Option from 'effect/Option'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import type { AtomRegistry } from 'effect/reactivity/AtomRegistry'

import { boundsOf, type Box, type Camera, type Direction, fitCamera } from '../camera.js'
import { canvasSizeAtom, pageCameraAtom } from '../canvas-atoms.js'
import { addScreenOperation, copyName, type NewScreen } from '../new-screen.js'
import type { DesignEditor } from './design-editor.js'
import { childLayers, isText, keyOf, layerOf, parentLayer, serializeDocument } from './document.js'
import {
  designEditorAtom,
  feedbackAtom,
  hoveredAtom,
  NOTHING,
  pageScreensAtom,
  type Selection,
  selectionAtom,
  toolAtom,
} from './editor-atoms.js'
import { contains, distances, type Handle, HANDLES, type Point, shift } from './geometry.js'
import {
  duplicateLayers,
  groupLayers,
  layersHtml,
  NUDGE,
  NUDGE_FAR,
  nudgeLayers,
  orderLayers,
  pasteLayers,
  removeLayers,
  type Target,
  ungroupLayers,
} from './layer-commands.js'
import { boxOf, pickDeeper, pickLayer } from './picking.js'
import { guideBoxes, pageGuidesAtom, rulersShownAtom } from './ruler-atoms.js'
import { alignLayers, type Alignment } from './style-commands.js'
import { editText } from './text-editing.js'
import { type ToolId, toolOf, TOOLS } from './tools/registry.js'
import { type ActiveTool, type At, type Gesture, type Press, toLocal, type Workbench } from './tools/tool.js'

/** A press that moves less than this, on the display, is a click. */
const DRAG_MIN = 3

export interface CanvasPlace {
  readonly designId: DesignId
  readonly pageId: DesignPageId
}

export interface CanvasActions {
  readonly addScreen: (box: Box) => void
  readonly pickImage: Workbench['pickImage']
  readonly deleteScreens: (screenIds: readonly DesignScreenId[]) => void
}

const ARROWS: Readonly<Record<string, Direction>> = {
  ArrowLeft: { x: -1, y: 0 },
  ArrowRight: { x: 1, y: 0 },
  ArrowUp: { x: 0, y: -1 },
  ArrowDown: { x: 0, y: 1 },
}

const ALIGN_KEYS: Readonly<Record<string, Alignment>> = {
  A: 'left',
  H: 'center',
  D: 'right',
  W: 'top',
  V: 'middle',
  S: 'bottom',
}

const isHandle = (value: string | null | undefined): value is Handle => HANDLES.some(handle => handle === value)

const atOf = (event: Pick<MouseEvent, 'shiftKey' | 'altKey' | 'ctrlKey' | 'metaKey'>, point: Point): At => ({
  point,
  shift: event.shiftKey,
  alt: event.altKey,
  command: event.ctrlKey || event.metaKey,
})

export const editorOf = (registry: AtomRegistry, designId: DesignId): DesignEditor | null =>
  Option.getOrNull(AsyncResult.value(registry.get(designEditorAtom(designId))))

function select(registry: AtomRegistry, place: CanvasPlace, selection: Selection): void {
  registry.set(selectionAtom(place.designId), selection)
  registry.set(hoveredAtom, null)
}

/** What the layer commands act on, or null when no layer is selected. */
export function targetOf(registry: AtomRegistry, place: CanvasPlace): Target | null {
  const editor = editorOf(registry, place.designId)
  const { screenIds, keys } = registry.get(selectionAtom(place.designId))
  const screen = registry.get(pageScreensAtom(place)).find(({ id }) => id === screenIds[0])
  return editor && screen && screenIds.length === 1 ? { editor, screen, keys } : null
}

/** Adds a screen in a step the user can undo, and selects it. */
export function addScreen(registry: AtomRegistry, place: CanvasPlace, label: string, screen: NewScreen, at?: Point) {
  const operation = { ...addScreenOperation(place.pageId, registry.get(pageScreensAtom(place)), screen), ...at }
  editorOf(registry, place.designId)?.changeDesign({
    label,
    operations: [operation],
    undo: [{ _tag: 'removeScreen', screenId: operation.screenId }],
  })
  select(registry, place, { screenIds: [operation.screenId], keys: [] })
}

/** Copies the selected screen as it is now, once it can be edited. */
export function duplicateScreen(registry: AtomRegistry, place: CanvasPlace): void {
  const target = targetOf(registry, place)
  const document = target?.editor.documentOf(target.screen.id)
  if (!target || !document) return
  const { name, width, height } = target.screen
  addScreen(registry, place, 'Duplicated a screen', {
    name: copyName(name),
    width,
    height,
    html: serializeDocument(document),
    summary: `Copied from ${name}`.slice(0, DESIGN_NAME_MAX_CHARS),
  })
}

/** Goes back or forward one step and shows where it happened. */
export function travel(registry: AtomRegistry, designId: DesignId, direction: 'undo' | 'redo'): void {
  const editor = editorOf(registry, designId)
  const screenId = editor?.[direction]()
  const selectionOf = selectionAtom(designId)
  if (screenId && !registry.get(selectionOf).screenIds.includes(screenId))
    registry.set(selectionOf, { screenIds: [screenId], keys: [] })
}

/**
 * Turns pointer and keyboard events on the canvas into gestures of the current tool. What it does not take reaches the
 * camera and React as before.
 */
export function attachCanvasTools(
  canvas: HTMLElement,
  registry: AtomRegistry,
  place: CanvasPlace,
  actions: CanvasActions,
): () => void {
  const screensAtom = pageScreensAtom(place)
  const cameraAtom = pageCameraAtom(place.pageId)
  const selected = selectionAtom(place.designId)

  const screens = () => registry.get(screensAtom)
  const camera = (): Camera => registry.get(cameraAtom) ?? fitCamera(boundsOf(screens()), registry.get(canvasSizeAtom))
  const pointOf = (event: MouseEvent): Point => {
    const { left, top } = canvas.getBoundingClientRect()
    const { x, y, zoom } = camera()
    return { x: (event.clientX - left - x) / zoom, y: (event.clientY - top - y) / zoom }
  }
  const screenElement = (screenId: DesignScreenId) =>
    canvas.querySelector<HTMLElement>(`[data-screen="${CSS.escape(screenId)}"]`)
  const focusCanvas = () => canvas.focus({ preventScroll: true })

  const bench = (editor: DesignEditor): Workbench => ({
    editor,
    pageId: place.pageId,
    screens,
    guides: () => (registry.get(rulersShownAtom) ? guideBoxes(registry.get(pageGuidesAtom(place.pageId))) : []),
    selection: () => registry.get(selected),
    select: selection => select(registry, place, selection),
    pixels: count => count / camera().zoom,
    show: feedback => registry.set(feedbackAtom, feedback),
    showScreen: (screen, box) => {
      const element = screenElement(screen.id)
      if (!element) return
      const { x, y, width, height } = box ?? screen
      Object.assign(element.style, { left: `${x}px`, top: `${y}px`, width: `${width}px`, height: `${height}px` })
    },
    editText: editing => editText(registry, editor, editing, focusCanvas),
    use: tool => registry.set(toolAtom, tool),
    addScreen: actions.addScreen,
    pickImage: actions.pickImage,
  })

  let tool: { readonly id: ToolId; readonly editor: DesignEditor; readonly active: ActiveTool } | null = null
  const activeTool = (): ActiveTool | null => {
    const editor = editorOf(registry, place.designId)
    if (!editor) return null
    const id = registry.get(toolAtom)
    if (tool?.id !== id || tool.editor !== editor) {
      tool?.active.leave?.()
      tool = { id, editor, active: toolOf(id).start(bench(editor)) }
    }
    return tool.active
  }
  const stopFollowing = registry.subscribe(
    toolAtom,
    id => {
      if (tool && tool.id !== id) activeTool()
      canvas.toggleAttribute('data-hand', id === 'hand')
      canvas.style.cursor = toolOf(id).cursor
    },
    { immediate: true },
  )

  const pressOf = (event: MouseEvent): Press => {
    const point = pointOf(event)
    const target = event.target instanceof Element ? event.target : null
    const handle = target?.getAttribute('data-handle')
    const named = target?.closest('[data-screen-name]')?.closest('[data-screen]')?.getAttribute('data-screen')
    const page = screens()
    return {
      ...atOf(event, point),
      screen: page.find(({ id }) => id === named) ?? page.findLast(screen => contains(screen, point)) ?? null,
      on: isHandle(handle) ? { handle } : named ? 'name' : 'canvas',
    }
  }

  let gesture: { readonly cancel: () => void } | null = null
  /** A click follows a press that a tool took, and must not reach the canvas. */
  let taken = false
  /** Whether the screen under each of the last two presses was already the selected one. */
  let wasSelected: readonly boolean[] = []

  const follow = (event: PointerEvent, active: Gesture) => {
    canvas.setPointerCapture(event.pointerId)
    let moved = false
    const onMove = (next: PointerEvent) => {
      if (Math.hypot(next.clientX - event.clientX, next.clientY - event.clientY) >= DRAG_MIN) moved = true
      if (moved) active.move(atOf(next, pointOf(next)))
    }
    const stop = () => {
      gesture = null
      canvas.removeEventListener('pointermove', onMove)
      canvas.removeEventListener('pointerup', onUp)
      canvas.removeEventListener('pointercancel', cancel)
      if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId)
    }
    const onUp = (last: PointerEvent) => {
      stop()
      active.end(atOf(last, pointOf(last)), moved)
    }
    const cancel = () => {
      stop()
      active.cancel()
    }
    canvas.addEventListener('pointermove', onMove)
    canvas.addEventListener('pointerup', onUp)
    canvas.addEventListener('pointercancel', cancel)
    gesture = { cancel }
  }

  const onPointerDown = (event: PointerEvent) => {
    taken = false
    if (event.button !== 0 || canvas.hasAttribute('data-grab')) return
    const press = pressOf(event)
    const { screenIds } = registry.get(selected)
    wasSelected = [...wasSelected.slice(-1), press.screen !== null && screenIds.includes(press.screen.id)]
    const started = activeTool()?.press(press)
    if (!started) return
    taken = true
    event.stopImmediatePropagation()
    event.preventDefault()
    focusCanvas()
    canvas.toggleAttribute('data-pointer', true)
    registry.set(hoveredAtom, null)
    follow(event, started)
  }

  const onClick = (event: MouseEvent) => {
    // A click without a press comes from the keyboard or an assistive tool.
    if (taken && event.detail > 0) event.stopImmediatePropagation()
  }

  const hover = (event: PointerEvent) => {
    if (event.buttons !== 0) return
    const active = activeTool()
    const press = pressOf(event)
    active?.hover?.(press)
    if (registry.get(toolAtom) !== 'select') return
    const { screenIds, keys } = registry.get(selected)
    const { screen } = press
    const document =
      screen &&
      screenIds.length === 1 &&
      screenIds[0] === screen.id &&
      editorOf(registry, place.designId)?.liveOf(screen.id)
    const key =
      document && press.on === 'canvas'
        ? pickLayer(document, screen, toLocal(screen, press.point), keys, press.command)
        : null
    const before = registry.get(hoveredAtom)
    if (before?.key !== key || before?.screenId !== screen?.id)
      registry.set(hoveredAtom, screen && key ? { screenId: screen.id, key } : null)
    const from = document && keys.length === 1 && keys[0] ? layerOf(document, keys[0]) : null
    if (!press.alt || !document || !screen || !from) {
      if (registry.get(feedbackAtom)?.distances) registry.set(feedbackAtom, null)
      return
    }
    const other = key && key !== keys[0] ? layerOf(document, key) : null
    const around = other ? boxOf(other) : { x: 0, y: 0, width: screen.width, height: screen.height }
    registry.set(feedbackAtom, {
      distances: distances(shift(boxOf(from), screen.x, screen.y), shift(around, screen.x, screen.y)),
    })
  }
  const onLeave = () => registry.set(hoveredAtom, null)

  const onDoubleClick = (event: MouseEvent) => {
    if (registry.get(toolAtom) !== 'select') return
    const press = pressOf(event)
    const { screen } = press
    if (!screen) return
    event.stopImmediatePropagation()
    const editor = editorOf(registry, place.designId)
    const document = editor?.liveOf(screen.id)
    const { keys } = registry.get(selected)
    if (press.on === 'name' || !wasSelected[0] || !editor || !document || !keys[0]) {
      registry.set(cameraAtom, fitCamera(screen, registry.get(canvasSizeAtom)))
      return
    }
    const current = layerOf(document, keys[0])
    if (current && isText(current)) bench(editor).editText({ screenId: screen.id, key: keys[0] })
    else {
      const deeper = pickDeeper(document, toLocal(screen, press.point), keys[0])
      if (deeper) select(registry, place, { screenIds: [screen.id], keys: [deeper] })
    }
  }

  const selectKeys = ({ screen }: Target, keys: readonly string[] | null) => {
    if (keys) select(registry, place, { screenIds: [screen.id], keys })
  }

  /** Enter goes into a layer, or starts typing; Escape goes back out. */
  const goInside = (target: Target) => {
    const document = target.editor.liveOf(target.screen.id)
    const element = document && target.keys[0] ? layerOf(document, target.keys[0]) : null
    if (!element) return false
    if (isText(element)) bench(target.editor).editText({ screenId: target.screen.id, key: keyOf(element) })
    else selectKeys(target, childLayers(element).slice(0, 1).map(keyOf))
    return true
  }
  const goOutside = (target: Target) => {
    const document = target.editor.documentOf(target.screen.id)
    const element = document && target.keys[0] ? layerOf(document, target.keys[0]) : null
    const parent = element && parentLayer(element)
    selectKeys(target, parent ? [keyOf(parent)] : [])
  }

  const layerKey = (event: KeyboardEvent, target: Target): boolean => {
    const command = event.ctrlKey || event.metaKey
    const arrow = ARROWS[event.key]
    const letter = event.code.startsWith('Key') ? event.code.slice(3) : ''
    const alignment = event.altKey && !command ? ALIGN_KEYS[letter] : undefined
    if (alignment) alignLayers(target, alignment)
    else if (arrow && !event.altKey) nudgeLayers(target, arrow, event.shiftKey ? NUDGE_FAR : NUDGE)
    else if (event.key === 'Delete' || event.key === 'Backspace') selectKeys(target, removeLayers(target))
    else if (event.key === 'Enter') return goInside(target)
    else if (event.key === 'Escape') goOutside(target)
    else if (command && letter === 'D') selectKeys(target, duplicateLayers(target))
    else if (command && letter === 'G') selectKeys(target, event.shiftKey ? ungroupLayers(target) : groupLayers(target))
    else if (command && event.code === 'BracketRight') orderLayers(target, 1)
    else if (command && event.code === 'BracketLeft') orderLayers(target, -1)
    else return false
    return true
  }

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.target !== canvas) return
    const used = (): boolean => {
      if (gesture && event.key === 'Escape') {
        gesture.cancel()
        return true
      }
      if (gesture) return false
      if (activeTool()?.key?.(event.key)) return true
      const plain = !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey
      const chosen = plain ? TOOLS.find(({ shortcut }) => event.code === `Key${shortcut}`) : undefined
      if (chosen) {
        registry.set(toolAtom, chosen.id)
        return true
      }
      if (event.key === 'Escape' && registry.get(toolAtom) !== 'select') {
        registry.set(toolAtom, 'select')
        return true
      }
      const target = targetOf(registry, place)
      if (target && target.keys.length > 0) return layerKey(event, target)
      const { screenIds } = registry.get(selected)
      if (screenIds.length === 0) return false
      if (event.key === 'Delete' || event.key === 'Backspace') actions.deleteScreens(screenIds)
      else if ((event.ctrlKey || event.metaKey) && event.code === 'KeyD') duplicateScreen(registry, place)
      else return false
      return true
    }
    if (!used()) return
    event.preventDefault()
    event.stopImmediatePropagation()
  }

  /** The menu acts on the selection, so a press outside it selects first. */
  const onContextMenu = (event: MouseEvent) => {
    const press = pressOf(event)
    const { screen } = press
    const { screenIds, keys } = registry.get(selected)
    if (!screen) {
      select(registry, place, NOTHING)
      return
    }
    if (!screenIds.includes(screen.id)) {
      select(registry, place, { screenIds: [screen.id], keys: [] })
      return
    }
    const document = screenIds.length === 1 ? editorOf(registry, place.designId)?.liveOf(screen.id) : null
    if (!document) return
    const key =
      press.on === 'name' ? null : pickLayer(document, screen, toLocal(screen, press.point), keys, press.command)
    if (key === null || !keys.includes(key))
      select(registry, place, { screenIds: [screen.id], keys: key === null ? [] : [key] })
  }

  const onCopy = (event: ClipboardEvent) => {
    const target = targetOf(registry, place)
    if (event.target !== canvas || !target || target.keys.length === 0 || !event.clipboardData) return
    event.preventDefault()
    const html = layersHtml(target)
    event.clipboardData.setData('text/html', html)
    event.clipboardData.setData('text/plain', html)
    if (event.type === 'cut') selectKeys(target, removeLayers(target))
  }
  const onPaste = (event: ClipboardEvent) => {
    const target = targetOf(registry, place)
    if (event.target !== canvas || !target || !event.clipboardData) return
    event.preventDefault()
    const html = event.clipboardData.getData('text/html')
    const text = event.clipboardData.getData('text/plain')
    const paragraph = document.createElement('p')
    paragraph.textContent = text
    selectKeys(target, pasteLayers(target, html || (text.trim().startsWith('<') ? text : paragraph.outerHTML)))
  }

  canvas.addEventListener('pointerdown', onPointerDown, true)
  canvas.addEventListener('click', onClick, true)
  canvas.addEventListener('dblclick', onDoubleClick, true)
  canvas.addEventListener('pointermove', hover)
  canvas.addEventListener('pointerleave', onLeave)
  canvas.addEventListener('keydown', onKeyDown, true)
  canvas.addEventListener('contextmenu', onContextMenu, true)
  canvas.addEventListener('copy', onCopy)
  canvas.addEventListener('cut', onCopy)
  canvas.addEventListener('paste', onPaste)
  return () => {
    gesture?.cancel()
    tool?.active.leave?.()
    stopFollowing()
    registry.set(feedbackAtom, null)
    registry.set(hoveredAtom, null)
    canvas.removeEventListener('pointerdown', onPointerDown, true)
    canvas.removeEventListener('click', onClick, true)
    canvas.removeEventListener('dblclick', onDoubleClick, true)
    canvas.removeEventListener('pointermove', hover)
    canvas.removeEventListener('pointerleave', onLeave)
    canvas.removeEventListener('keydown', onKeyDown, true)
    canvas.removeEventListener('contextmenu', onContextMenu, true)
    canvas.removeEventListener('copy', onCopy)
    canvas.removeEventListener('cut', onCopy)
    canvas.removeEventListener('paste', onPaste)
  }
}

export const clearSelection = (registry: AtomRegistry, designId: DesignId): void =>
  registry.set(selectionAtom(designId), NOTHING)
