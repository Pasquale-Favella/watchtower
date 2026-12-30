import { RegistryContext, useAtomValue } from '@effect/atom-react'
import { useContext } from 'react'

import { showErrorToast } from '@/renderer/platform/lib/error-toast.js'

import { type CanvasPlace, duplicateScreen, targetOf, zoomToScreen } from './canvas-commands.js'
import { layerOf, LOCKED } from './document.js'
import { editorStateAtom, selectionAtom } from './editor-atoms.js'
import {
  canUngroup,
  duplicateLayers,
  groupLayers,
  layersHtml,
  orderLayers,
  pastedHtml,
  pasteLayers,
  removeLayers,
  type Target,
  toggleHidden,
  toggleLock,
  ungroupLayers,
} from './layer-commands.js'

/** What the menu of the canvas offers for the selection. */
export function useCanvasMenu(place: CanvasPlace) {
  const registry = useContext(RegistryContext)
  const { screenIds, keys } = useAtomValue(selectionAtom(place.designId))
  // What the menu says depends on the page, which changes without the selection.
  useAtomValue(editorStateAtom(place.designId))
  const target = targetOf(registry, place)
  const document = target?.editor.documentOf(target.screen.id)
  const [key] = keys
  const run = (command: (target: Target) => readonly string[] | null) => {
    const found = targetOf(registry, place)
    const next = found && command(found)
    if (next) registry.set(selectionAtom(place.designId), { screenIds, keys: next })
  }
  const copy = (found: Target) =>
    void navigator.clipboard
      .writeText(layersHtml(found))
      .catch(() => showErrorToast('design:copy', "Couldn't copy the layer", 'Try again.'))
  return {
    screenIds,
    layerCount: keys.length,
    /** The selected screen can be edited. */
    ready: document !== null && document !== undefined,
    locked: key !== undefined && document ? (layerOf(document, key)?.hasAttribute(LOCKED) ?? false) : false,
    canUngroup: target !== null && keys.length > 0 && canUngroup(target),
    copy: () =>
      run(found => {
        copy(found)
        return null
      }),
    cut: () =>
      run(found => {
        copy(found)
        return removeLayers(found)
      }),
    paste: () =>
      void navigator.clipboard
        .readText()
        .then(text => run(found => pasteLayers(found, pastedHtml('', text))))
        .catch(() => showErrorToast('design:paste', "Couldn't read the clipboard", 'Try again.')),
    duplicate: () => run(duplicateLayers),
    group: () => run(groupLayers),
    ungroup: () => run(ungroupLayers),
    remove: () => run(removeLayers),
    order: (by: 1 | -1) =>
      run(found => {
        orderLayers(found, by)
        return null
      }),
    toggleLock: () =>
      run(found => {
        if (key !== undefined) toggleLock(found, key)
        return null
      }),
    hide: () =>
      run(found => {
        if (key !== undefined) toggleHidden(found, key)
        return null
      }),
    duplicateScreen: () => duplicateScreen(registry, place),
    zoomToScreen: () => {
      if (target) zoomToScreen(registry, place, target.screen)
    },
  }
}
