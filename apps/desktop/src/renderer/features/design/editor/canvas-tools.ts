import type { DesignScreenId } from '@watchtower/shared/schemas/design'
import type { AtomRegistry } from 'effect/reactivity/AtomRegistry'
import { toast } from 'sonner'

import { showErrorToast } from '@/renderer/platform/lib/error-toast.js'

import type { Box, Direction } from '../camera.js'
import { libraryOfDesignAtom } from '../design-atoms.js'
import { addImage, fileProblem } from '../design-files.js'
import {
  cameraOf,
  type CanvasPlace,
  editorOf,
  removeSelected,
  selectOn,
  targetOf,
  zoomToScreen,
} from './canvas-commands.js'
import type { DesignEditor } from './design-editor.js'
import { childLayers, isText, KEY, keyOf, layerOf, NAME, newKey, parentLayer } from './document.js'
import {
  canvasInputAtom,
  editorStateAtom,
  emptiedAtom,
  feedbackAtom,
  finishTyping,
  hoveredAtom,
  NOTHING,
  overlayAtom,
  pageScreensAtom,
  previewAtom,
  selectionAtom,
  textEditingAtom,
  toolAtom,
} from './editor-atoms.js'
import { contains, type Handle, HANDLES, type Point } from './geometry.js'
import {
  duplicateLayers,
  groupLayers,
  layersHtml,
  NUDGE,
  NUDGE_FAR,
  nudgeLayers,
  orderLayers,
  pastedHtml,
  pasteLayers,
  siblingLayers,
  type Target,
  ungroupLayers,
} from './layer-commands.js'
import { pickLayer } from './picking.js'
import { guideBoxes, pageGuidesAtom, rulersShownAtom } from './ruler-atoms.js'
import { alignLayers, type Alignment } from './style-commands.js'
import { editText } from './text-editing.js'
import { type ToolId, toolOf, TOOLS } from './tools/registry.js'
import { type ActiveTool, type At, type Gesture, type Press, toLocal, type Workbench } from './tools/tool.js'

/** A press that moves less than this, on the display, is a click. */
const DRAG_MIN = 3
/** How far from the edge of the canvas the keyboard opens the menu. */
const MENU_EDGE = 16

export interface CanvasActions {
  readonly addScreen: (box: Box) => void
  readonly pickImage: Workbench['pickImage']
  readonly deleteScreens: (screenIds: readonly DesignScreenId[]) => void
  readonly duplicateScreen: () => void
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
  const selected = selectionAtom(place.designId)

  const screens = () => registry.get(screensAtom)
  const camera = () => cameraOf(registry, place)
  const pointOf = (event: MouseEvent): Point => {
    const { left, top } = canvas.getBoundingClientRect()
    const { x, y, zoom } = camera()
    return { x: (event.clientX - left - x) / zoom, y: (event.clientY - top - y) / zoom }
  }
  const screenElement = (screenId: DesignScreenId) =>
    canvas.querySelector<HTMLElement>(`[data-screen="${CSS.escape(screenId)}"]`)
  const focusCanvas = () => canvas.focus({ preventScroll: true })

  const startTyping = (editor: DesignEditor, target: { readonly screenId: DesignScreenId; readonly key: string }) =>
    editText(registry, editor, target, {
      focusCanvas,
      onPressBeside: ({ screenId, key }, at) => {
        const document = editor.liveOf(screenId)
        const screen = screens().find(({ id }) => id === screenId)
        const beside = document && screen ? pickLayer(document, screen, at, [key], false) : null
        selectOn(registry, place, { screenIds: [screenId], keys: beside === null ? [] : [beside] })
      },
      whenLive: (screenId, run) =>
        registry.subscribe(editorStateAtom(place.designId), () => {
          if (editor.liveOf(screenId)) run()
        }),
    })

  const bench = (editor: DesignEditor): Workbench => ({
    editor,
    screens,
    guides: () => (registry.get(rulersShownAtom) ? guideBoxes(registry.get(pageGuidesAtom(place.pageId))) : []),
    selection: () => registry.get(selected),
    select: selection => selectOn(registry, place, selection),
    pixels: count => count / camera().zoom,
    show: feedback => registry.set(feedbackAtom, feedback),
    showScreen: (screen, box) => {
      const element = screenElement(screen.id)
      if (!element) return
      const { x, y, width, height } = box ?? screen
      Object.assign(element.style, { left: `${x}px`, top: `${y}px`, width: `${width}px`, height: `${height}px` })
    },
    hover: hovered => {
      const before = registry.get(hoveredAtom)
      if (before?.key !== hovered?.key || before?.screenId !== hovered?.screenId) registry.set(hoveredAtom, hovered)
    },
    overview: () => canvas.querySelector('[data-overview]') !== null,
    zoomTo: screen => zoomToScreen(registry, place, screen),
    editText: target => startTyping(editor, target),
    leaveTool: () => registry.set(toolAtom, 'select'),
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
    finishTyping(registry)
    const press = pressOf(event)
    const { screenIds } = registry.get(selected)
    const chosen = registry.get(toolAtom)
    const older = registry.get(previewAtom(place.designId))
    if (older && older.screenId === press.screen?.id && chosen !== 'select' && chosen !== 'hand') {
      taken = true
      event.stopImmediatePropagation()
      sayOlder()
      return
    }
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

  /** Pressing or letting go of a key changes what the pointer shows, without moving it. */
  let lastHover: PointerEvent | null = null
  const hover = (event: PointerEvent) => {
    if (event.buttons !== 0) return
    lastHover = event
    activeTool()?.hover?.(pressOf(event))
  }
  const onAlt = (event: KeyboardEvent) => {
    if (event.key !== 'Alt' || !lastHover || gesture) return
    activeTool()?.hover?.({ ...pressOf(lastHover), alt: event.type === 'keydown' })
  }
  const onLeave = () => {
    lastHover = null
    registry.set(hoveredAtom, null)
  }

  const onDoubleClick = (event: MouseEvent) => {
    const active = activeTool()
    if (!active?.doubleClick) return
    event.stopImmediatePropagation()
    active.doubleClick(pressOf(event), wasSelected[0] === true)
  }

  const sayOlder = () =>
    toast.info('This is an older version', {
      id: 'design:older',
      description: 'Show the newest one to edit it, or restore this one.',
    })

  const selectKeys = ({ screen }: Target, keys: readonly string[] | null) => {
    if (keys) selectOn(registry, place, { screenIds: [screen.id], keys })
  }

  /** Enter goes into a layer, or starts typing; Escape goes back out. */
  const goInside = (target: Target) => {
    const document = target.editor.liveOf(target.screen.id)
    const element = document && target.keys[0] ? layerOf(document, target.keys[0]) : null
    if (!element) return false
    if (isText(element)) startTyping(target.editor, { screenId: target.screen.id, key: keyOf(element) })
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
    else if (event.key === 'Delete' || event.key === 'Backspace') removeSelected(registry, place)
    else if (event.key === 'Enter') return goInside(target)
    else if (event.key === 'Escape') goOutside(target)
    else if (command && letter === 'D') selectKeys(target, duplicateLayers(target))
    else if (command && letter === 'G') selectKeys(target, event.shiftKey ? ungroupLayers(target) : groupLayers(target))
    else if (command && event.code === 'BracketRight') orderLayers(target, 1)
    else if (command && event.code === 'BracketLeft') orderLayers(target, -1)
    else return false
    return true
  }

  /** True when the key did something. */
  const handleKey = (event: KeyboardEvent): boolean => {
    if (gesture) {
      if (event.key !== 'Escape') return false
      gesture.cancel()
      return true
    }
    if (activeTool()?.key?.(event.key)) return true
    const command = event.ctrlKey || event.metaKey
    const plain = !command && !event.altKey && !event.shiftKey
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
    if (command && event.code === 'KeyA') {
      if (target) selectKeys(target, siblingLayers(target))
      else selectOn(registry, place, { screenIds: screens().map(({ id }) => id), keys: [] })
      return true
    }
    if (target && target.keys.length > 0) return layerKey(event, target)
    const { screenIds } = registry.get(selected)
    if (screenIds.length === 0) return false
    if (event.key === 'Delete' || event.key === 'Backspace') {
      if (registry.get(previewAtom(place.designId))) sayOlder()
      else if (registry.get(selected) !== registry.get(emptiedAtom)) actions.deleteScreens(screenIds)
    } else if (command && event.code === 'KeyD') actions.duplicateScreen()
    else return false
    return true
  }

  const takeKey = (event: KeyboardEvent) => {
    const typing = registry.get(textEditingAtom)
    if (typing?.type && !event.ctrlKey && !event.metaKey) {
      if (event.key === 'Escape') typing.finish()
      else typing.type(event.key)
    } else if (!handleKey(event)) return
    event.preventDefault()
    event.stopImmediatePropagation()
  }
  const onKeyDown = (event: KeyboardEvent) => {
    onAlt(event)
    if (event.target === canvas) takeKey(event)
  }
  /** A button that goes away with what it did leaves the focus nowhere, and the next key is meant for the canvas. */
  const onStrayKey = (event: KeyboardEvent) => {
    if (event.target !== canvas.ownerDocument.body || event.key === 'Tab') return
    focusCanvas()
    takeKey(event)
  }

  /** Asks for the menu beside a box, or at the nearest place the canvas shows. */
  const menuAt = (box: Box) => {
    const { left, top, width, height } = canvas.getBoundingClientRect()
    const { x, y, zoom } = camera()
    const within = (value: number, length: number) => Math.min(Math.max(value, MENU_EDGE), length - MENU_EDGE)
    return new PointerEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      button: -1,
      clientX: left + within(box.x * zoom + x, width),
      clientY: top + within((box.y + box.height) * zoom + y, height),
    })
  }

  /** The menu acts on the selection, so a press outside it selects first. */
  const onContextMenu = (event: MouseEvent) => {
    // The keyboard opens it for what is selected. Electron says so with a button that does not exist.
    if (event.button === -1 || (event instanceof PointerEvent && event.pointerType === '')) {
      const [box] = registry.get(overlayAtom(place)).boxes
      if (!event.isTrusted || !box) return
      event.preventDefault()
      event.stopImmediatePropagation()
      canvas.dispatchEvent(menuAt(box))
      return
    }
    finishTyping(registry)
    const press = pressOf(event)
    const { screen } = press
    const { screenIds, keys } = registry.get(selected)
    if (!screen) {
      selectOn(registry, place, NOTHING)
      return
    }
    if (!screenIds.includes(screen.id)) {
      selectOn(registry, place, { screenIds: [screen.id], keys: [] })
      return
    }
    const document = screenIds.length === 1 ? editorOf(registry, place.designId)?.liveOf(screen.id) : null
    if (!document) return
    const key =
      press.on === 'name' ? null : pickLayer(document, screen, toLocal(screen, press.point), keys, press.command)
    if (key === null || !keys.includes(key))
      selectOn(registry, place, { screenIds: [screen.id], keys: key === null ? [] : [key] })
  }

  const copy = (event: ClipboardEvent) => {
    const target = targetOf(registry, place)
    if (!target || target.keys.length === 0 || !event.clipboardData) return
    event.preventDefault()
    const html = layersHtml(target)
    event.clipboardData.setData('text/html', html)
    event.clipboardData.setData('text/plain', html)
    if (event.type === 'cut') removeSelected(registry, place)
  }
  const pasteImage = async (target: Target, file: File) => {
    try {
      const { source, width } = await addImage(registry, file)
      const style = `width:${Math.min(width, Math.round(target.screen.width / 2))}px;height:auto`
      selectKeys(
        target,
        pasteLayers(target, null, `<img ${KEY}="${newKey()}" ${NAME}="Image" alt="" src="${source}" style="${style}">`),
      )
    } catch (cause) {
      showErrorToast('design:image', "Couldn't paste the image", fileProblem(cause))
    }
  }
  const paste = (event: ClipboardEvent) => {
    const target = targetOf(registry, place)
    if (!target || !event.clipboardData) return
    event.preventDefault()
    const image = [...event.clipboardData.files].find(({ type }) => type.startsWith('image/'))
    if (image) void pasteImage(target, image)
    else {
      const html = pastedHtml(event.clipboardData.getData('text/html'), event.clipboardData.getData('text/plain'))
      selectKeys(target, pasteLayers(target, registry.get(libraryOfDesignAtom(place.designId)), html))
    }
  }
  const onCopy = (event: ClipboardEvent) => {
    if (event.target === canvas) copy(event)
  }
  const onPaste = (event: ClipboardEvent) => {
    if (event.target === canvas) paste(event)
  }
  registry.set(canvasInputAtom, { key: handleKey, copy, paste, focus: focusCanvas })

  canvas.addEventListener('pointerdown', onPointerDown, true)
  canvas.addEventListener('click', onClick, true)
  canvas.addEventListener('dblclick', onDoubleClick, true)
  canvas.addEventListener('pointermove', hover)
  canvas.addEventListener('pointerleave', onLeave)
  canvas.addEventListener('keydown', onKeyDown, true)
  canvas.addEventListener('keyup', onAlt)
  window.addEventListener('keydown', onStrayKey)
  canvas.addEventListener('contextmenu', onContextMenu, true)
  canvas.addEventListener('copy', onCopy)
  canvas.addEventListener('cut', onCopy)
  canvas.addEventListener('paste', onPaste)
  return () => {
    gesture?.cancel()
    tool?.active.leave?.()
    stopFollowing()
    finishTyping(registry)
    registry.set(canvasInputAtom, null)
    registry.set(feedbackAtom, null)
    registry.set(hoveredAtom, null)
    canvas.removeEventListener('pointerdown', onPointerDown, true)
    canvas.removeEventListener('click', onClick, true)
    canvas.removeEventListener('dblclick', onDoubleClick, true)
    canvas.removeEventListener('pointermove', hover)
    canvas.removeEventListener('pointerleave', onLeave)
    canvas.removeEventListener('keydown', onKeyDown, true)
    canvas.removeEventListener('keyup', onAlt)
    window.removeEventListener('keydown', onStrayKey)
    canvas.removeEventListener('contextmenu', onContextMenu, true)
    canvas.removeEventListener('copy', onCopy)
    canvas.removeEventListener('cut', onCopy)
    canvas.removeEventListener('paste', onPaste)
  }
}
