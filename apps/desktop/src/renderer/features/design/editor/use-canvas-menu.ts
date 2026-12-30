import { RegistryContext, useAtomValue } from '@effect/atom-react'
import { useContext } from 'react'

import { showErrorToast } from '@/renderer/platform/lib/error-toast.js'

import { fitCamera } from '../camera.js'
import { canvasSizeAtom, pageCameraAtom } from '../canvas-atoms.js'
import { type CanvasPlace, duplicateScreen, targetOf } from './canvas-tools.js'
import { layerOf, LOCKED } from './document.js'
import { selectionAtom } from './editor-atoms.js'
import {
  duplicateLayers,
  groupLayers,
  layersHtml,
  orderLayers,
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
        .then(html => run(found => pasteLayers(found, html)))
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
      if (target) registry.set(pageCameraAtom(place.pageId), fitCamera(target.screen, registry.get(canvasSizeAtom)))
    },
  }
}
