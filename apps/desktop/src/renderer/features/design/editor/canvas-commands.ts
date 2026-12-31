import {
  DESIGN_NAME_MAX_CHARS,
  DESIGN_SCREEN_SIZE_MAX,
  type DesignId,
  type DesignPageId,
  type DesignScreen,
  type DesignScreenId,
} from '@watchtower/shared/schemas/design'
import * as Option from 'effect/Option'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import type * as Atom from 'effect/reactivity/Atom'
import type { AtomRegistry } from 'effect/reactivity/AtomRegistry'
import { toast } from 'sonner'

import { boundsOf, type Box, type Camera, fitCamera, revealCamera } from '../camera.js'
import { canvasSizeAtom, pageCameraAtom } from '../canvas-atoms.js'
import { addScreenOperation, copyName, type NewScreen } from '../new-screen.js'
import type { DesignEditor, DesignStep } from './design-editor.js'
import { BODY, KEY, keyOf, layerOf, serializeDocument } from './document.js'
import {
  designEditorAtom,
  emptiedAtom,
  finishTyping,
  hoveredAtom,
  overlayAtom,
  pageScreensAtom,
  previewAtom,
  type Selection,
  selectionAtom,
} from './editor-atoms.js'
import type { ScreenEdit } from './edits.js'
import { overlaps, type Point } from './geometry.js'
import { removeLayers, type Target } from './layer-commands.js'
import { contentHeight, outermostLayers } from './picking.js'

export interface CanvasPlace {
  readonly designId: DesignId
  readonly pageId: DesignPageId
}

export const editorOf = (registry: AtomRegistry, designId: DesignId): DesignEditor | null =>
  Option.getOrNull(AsyncResult.value(registry.get(designEditorAtom(designId))))

export function selectOn(registry: AtomRegistry, { designId }: CanvasPlace, selection: Selection): void {
  registry.set(selectionAtom(designId), selection)
  registry.set(hoveredAtom, null)
}

/** Deletes the selected layers. */
export function removeSelected(registry: AtomRegistry, place: CanvasPlace): void {
  const target = targetOf(registry, place)
  const keys = target && removeLayers(target)
  if (!keys) return
  selectOn(registry, place, { screenIds: [target.screen.id], keys })
  registry.set(emptiedAtom, registry.get(selectionAtom(place.designId)))
}

/** What the layer commands act on. Null without one selected screen, or while it shows an older version. */
export function readTarget(get: <Value>(atom: Atom.Atom<Value>) => Value, place: CanvasPlace): Target | null {
  const editor = Option.getOrNull(AsyncResult.value(get(designEditorAtom(place.designId))))
  const { screenIds, keys } = get(selectionAtom(place.designId))
  const screen = get(pageScreensAtom(place)).find(({ id }) => id === screenIds[0])
  if (!editor || !screen || screenIds.length !== 1 || get(previewAtom(place.designId))) return null
  return { editor, screen, keys }
}
export const targetOf = (registry: AtomRegistry, place: CanvasPlace): Target | null =>
  readTarget(atom => registry.get(atom), place)

export const cameraOf = (registry: AtomRegistry, place: CanvasPlace): Camera =>
  registry.get(pageCameraAtom(place.pageId)) ??
  fitCamera(boundsOf(registry.get(pageScreensAtom(place))), registry.get(canvasSizeAtom))

/** Brings a box into view, moving as little as it takes. */
export const revealBox = (registry: AtomRegistry, place: CanvasPlace, box: Box): void =>
  registry.set(pageCameraAtom(place.pageId), revealCamera(box, cameraOf(registry, place), registry.get(canvasSizeAtom)))

export function revealScreen(registry: AtomRegistry, place: CanvasPlace, screenId: DesignScreenId): void {
  const screen = registry.get(pageScreensAtom(place)).find(({ id }) => id === screenId)
  if (screen) revealBox(registry, place, screen)
}

export const zoomToScreen = (registry: AtomRegistry, { pageId }: CanvasPlace, screen: DesignScreen): void =>
  registry.set(pageCameraAtom(pageId), fitCamera(screen, registry.get(canvasSizeAtom)))

/** The step that gives a screen another height. When it would cover another, all that is below it moves down. */
export function heightStep(screens: readonly DesignScreen[], screen: DesignScreen, to: number): DesignStep {
  const height = Math.min(to, DESIGN_SCREEN_SIZE_MAX)
  const below = screens.filter(({ id, y }) => id !== screen.id && y >= screen.y + screen.height)
  const pushed = below.some(other => overlaps(other, { ...screen, height })) ? below : []
  return {
    label: 'Resized a screen',
    operations: [
      { _tag: 'updateScreen', screenId: screen.id, height },
      ...pushed.map(({ id, y }) => ({ _tag: 'updateScreen', screenId: id, y: y + height - screen.height }) as const),
    ],
    undo: [
      { _tag: 'updateScreen', screenId: screen.id, height: screen.height },
      ...pushed.map(({ id, y }) => ({ _tag: 'updateScreen', screenId: id, y }) as const),
    ],
  }
}

/** Makes the selected screen as tall as what it holds, and shows the selection. */
export function fitHeight(registry: AtomRegistry, place: CanvasPlace): void {
  const target = targetOf(registry, place)
  const document = target?.editor.liveOf(target.screen.id)
  const height = document ? contentHeight(document) : 0
  if (!target || height === 0) return
  target.editor.changeDesign(heightStep(registry.get(pageScreensAtom(place)), target.screen, height))
  const [box] = registry.get(overlayAtom(place)).boxes
  if (box) revealBox(registry, place, box)
}

/** Adds a screen in a step the user can undo, and selects it. */
export function addScreen(registry: AtomRegistry, place: CanvasPlace, label: string, screen: NewScreen, at?: Point) {
  const operation = { ...addScreenOperation(place.pageId, registry.get(pageScreensAtom(place)), screen), ...at }
  editorOf(registry, place.designId)?.changeDesign({
    label,
    operations: [operation],
    undo: [{ _tag: 'removeScreen', screenId: operation.screenId }],
  })
  selectOn(registry, place, { screenIds: [operation.screenId], keys: [] })
  revealBox(registry, place, operation)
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

const insertedKey = (html: string): string | null =>
  new DOMParser().parseFromString(html, 'text/html').body.firstElementChild?.getAttribute(KEY) ?? null

const keyIn = (edit: ScreenEdit): string | null =>
  edit._tag === 'insert' ? insertedKey(edit.html) : 'key' in edit ? edit.key : null

/** Goes back or forward one step, and selects and shows what it changed. */
export function travel(registry: AtomRegistry, place: CanvasPlace, direction: 'undo' | 'redo'): void {
  finishTyping(registry)
  // What it says is about the step that goes away.
  toast.dismiss('design:nesting')
  const editor = editorOf(registry, place.designId)
  const travelled = editor?.[direction]()
  if (!editor) return
  const { screenIds, keys } = registry.get(selectionAtom(place.designId))
  const screenId = travelled?.screenId ?? screenIds[0]
  if (screenId === undefined) return
  const document = editor.documentOf(screenId)
  const touched = travelled?.edits.map(keyIn).filter(key => key !== null) ?? []
  const present = document ? outermostLayers(document, touched) : []
  const kept = document && screenIds[0] === screenId ? keys.filter(key => layerOf(document, key)) : []
  // What changed inside the selection leaves it as it is.
  const isInside = present.length > 0 && present.every(layer => kept.some(key => layer.closest(`[${KEY}="${key}"]`)))
  if (travelled || kept.length !== keys.length)
    selectOn(registry, place, {
      screenIds: travelled ? [screenId] : screenIds,
      keys: present.length > 0 && !isInside ? [...new Set(present.map(keyOf))].filter(key => key !== BODY) : kept,
    })
  if (travelled) revealScreen(registry, place, screenId)
}
