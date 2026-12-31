import { RegistryContext, useAtom, useAtomSet, useAtomValue } from '@effect/atom-react'
import type { DesignId, DesignScreen } from '@watchtower/shared/schemas/design'
import { useContext } from 'react'

import { showErrorToast } from '@/renderer/platform/lib/error-toast.js'

import type { Box } from '../camera.js'
import { type CanvasPlace, removeSelected, revealBox, targetOf } from './canvas-commands.js'
import { BODY, onlyRoot } from './document.js'
import { canvasInputAtom, hoveredAtom, overlayAtom, pageScreensAtom, selectionAtom } from './editor-atoms.js'
import type { Place } from './edits.js'
import { overlaps } from './geometry.js'
import { pickImageFile, readImage } from './image-file.js'
import { moveLayers, renameLayer, type Target, toggleHidden, toggleLock, writeHtml } from './layer-commands.js'
import {
  hoveredKeyAtom,
  htmlAtom,
  htmlDraftAtom,
  inspectedAtom,
  layerRowsAtom,
  openLayersAtom,
  panelTabAtom,
  screenColorsAtom,
} from './panel-atoms.js'
import { contentHeight } from './picking.js'
import {
  alignLayers,
  type Alignment,
  distributeLayers,
  previewStyles,
  setStyles,
  type StylesOf,
  toggleFree,
} from './style-commands.js'

export function useLayers({ designId, pageId }: CanvasPlace, screen: DesignScreen) {
  const registry = useContext(RegistryContext)
  const key = { designId, screenId: screen.id }
  const rows = useAtomValue(layerRowsAtom(key))
  const { keys } = useAtomValue(selectionAtom(designId))
  const hoveredKey = useAtomValue(hoveredKeyAtom)
  const select = (next: readonly string[]) =>
    registry.set(selectionAtom(designId), { screenIds: [screen.id], keys: next })
  /** Runs on the given layers, whatever is selected. */
  const run = (layers: readonly string[], command: (target: Target) => readonly string[] | null) => {
    const target = targetOf(registry, { designId, pageId })
    const next = target && command({ ...target, keys: layers })
    if (next) select(next)
  }
  return {
    rows,
    keys,
    hoveredKey,
    select,
    hover: (layer: string | null) =>
      registry.set(hoveredAtom, layer === null ? null : { screenId: screen.id, key: layer }),
    toggle: (layer: string, open: boolean) => {
      registry.update(openLayersAtom(key), opened =>
        open ? [...opened, layer] : opened.filter(item => item !== layer),
      )
      // A selected layer keeps what holds it open.
      const from = rows?.findIndex(row => row.layer.key === layer) ?? -1
      const depth = rows?.[from]?.depth ?? 0
      const after = rows?.slice(from + 1) ?? []
      const end = after.findIndex(row => row.depth <= depth)
      const inside = end === -1 ? after : after.slice(0, end)
      if (!open && inside.some(row => keys.includes(row.layer.key))) select([layer])
    },
    rename: (layer: string, name: string) =>
      run([layer], target => {
        renameLayer(target, layer, name)
        return null
      }),
    toggleLock: (layer: string) =>
      run([layer], target => {
        toggleLock(target, layer)
        return null
      }),
    toggleHidden: (layer: string) =>
      run([layer], target => {
        toggleHidden(target, layer)
        return null
      }),
    remove: () => removeSelected(registry, { designId, pageId }),
    /** Hands a key or a clipboard event to the canvas, which knows what to do with the selection. */
    key: (event: KeyboardEvent) => registry.get(canvasInputAtom)?.key(event) ?? false,
    copy: (event: ClipboardEvent) => registry.get(canvasInputAtom)?.copy(event),
    paste: (event: ClipboardEvent) => registry.get(canvasInputAtom)?.paste(event),
    move: (layers: readonly string[], at: Place) => run(layers, target => moveLayers(target, at)),
  }
}

export function useInspector({ designId, pageId }: CanvasPlace, screen: DesignScreen) {
  const registry = useContext(RegistryContext)
  const items = useAtomValue(inspectedAtom({ designId, screenId: screen.id }))
  const target = (): Target | null => {
    const found = targetOf(registry, { designId, pageId })
    return found && found.keys.length === 0 ? { ...found, keys: [BODY] } : found
  }
  const run = (command: (target: Target) => void) => {
    const found = target()
    if (found) command(found)
  }
  const placeScreen = (label: string, change: Partial<Box>) =>
    run(({ editor }) => {
      const { id: screenId, x, y, width, height } = screen
      editor.changeDesign({
        label,
        operations: [{ _tag: 'updateScreen', screenId, ...change }],
        undo: [{ _tag: 'updateScreen', screenId, x, y, width, height }],
      })
    })
  return {
    items,
    preview: (styles: StylesOf | null) => run(found => previewStyles(found, styles)),
    set: (label: string, styles: StylesOf) => run(found => setStyles(found, label, styles)),
    align: (to: Alignment) => run(found => alignLayers(found, to)),
    distribute: (axis: 'x' | 'y') => run(found => distributeLayers(found, axis)),
    toggleFree: () => run(toggleFree),
    placeScreen,
    /** Makes the screen as tall as what it holds, pushes down the screens it would cover, and shows the selection. */
    fitHeight: () =>
      run(({ editor }) => {
        const document = editor.liveOf(screen.id)
        const height = document ? contentHeight(document) : 0
        if (height === 0) return
        const place = { designId, pageId }
        const bottom = screen.y + screen.height
        const added = height - screen.height
        const below = registry.get(pageScreensAtom(place)).filter(({ id, y }) => id !== screen.id && y >= bottom)
        const covered = below.some(other => overlaps(other, { ...screen, height }))
        const pushed = covered ? below : []
        editor.changeDesign({
          label: 'Resized a screen',
          operations: [
            { _tag: 'updateScreen', screenId: screen.id, height },
            ...pushed.map(({ id, y }) => ({ _tag: 'updateScreen', screenId: id, y: y + added }) as const),
          ],
          undo: [screen, ...pushed].map(({ id, x, y, width, height: before }) => ({
            _tag: 'updateScreen',
            screenId: id,
            x,
            y,
            width,
            height: before,
          })),
        })
        const [box] = registry.get(overlayAtom(place)).boxes
        if (box) revealBox(registry, place, box)
        // The button that asked for it may be gone now.
        registry.get(canvasInputAtom)?.focus()
      }),
    setAttribute: (label: string, name: string, value: string) =>
      run(({ editor, keys }) =>
        editor.edit(screen.id, { label, edits: keys.map(key => ({ _tag: 'setAttribute', key, name, value })) }),
      ),
    replaceImage: async () => {
      const found = target()
      const file = found && (await pickImageFile())
      if (!file) return
      try {
        const { source } = await readImage(file)
        found.editor.edit(screen.id, {
          label: 'Replaced an image',
          edits: found.keys.map(key => ({ _tag: 'setAttribute', key, name: 'src', value: source })),
        })
      } catch {
        showErrorToast('design:image', "Couldn't replace the image", `${file.name} is not an image this app can read.`)
      }
    },
  }
}
export type InspectorActions = ReturnType<typeof useInspector>

/** Worked out only while something shows them. */
export const useScreenColors = (designId: DesignId, screenId: DesignScreen['id']): readonly string[] =>
  useAtomValue(screenColorsAtom({ designId, screenId }))

export function useHtml({ designId, pageId }: CanvasPlace, screen: DesignScreen, selectedKey: string | null) {
  const registry = useContext(RegistryContext)
  const [draft, setDraft] = useAtom(htmlDraftAtom({ screenId: screen.id, layer: selectedKey }))
  const html = useAtomValue(htmlAtom({ designId, screenId: screen.id }))
  const changed = draft !== null && draft.text !== html
  const fits = !changed || selectedKey === null || onlyRoot(draft.text) !== null
  return {
    html,
    text: draft?.text ?? html,
    changed,
    /** Null when the draft can be applied. */
    problem: !fits
      ? 'A layer is one element. Put everything inside it.'
      : draft?.refused
        ? 'HTML does not allow this element here.'
        : null,
    /** The screen changed since the user started to type. */
    outdated: changed && draft.from !== html,
    write: (text: string) => setDraft({ from: draft?.from ?? html ?? '', text, refused: false }),
    discard: () => setDraft(null),
    apply: () => {
      const target = targetOf(registry, { designId, pageId })
      if (!target || !changed || !fits) return
      setDraft(writeHtml(target, selectedKey, draft.text) ? null : { ...draft, refused: true })
    },
  }
}

export const usePanelTab = () => ({ tab: useAtomValue(panelTabAtom), setTab: useAtomSet(panelTabAtom) })
