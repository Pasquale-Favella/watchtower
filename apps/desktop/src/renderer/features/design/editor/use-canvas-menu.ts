import { RegistryContext, useAtomValue } from '@effect/atom-react'
import { useContext } from 'react'

import { showErrorToast } from '@/renderer/platform/lib/error-toast.js'

import { libraryOfDesignAtom } from '../design-atoms.js'
import { type CanvasPlace, duplicateScreen, removeSelected, targetOf, zoomToScreen } from './canvas-commands.js'
import { selectionAtom } from './editor-atoms.js'
import {
  duplicateLayers,
  groupLayers,
  layersHtml,
  orderLayers,
  pastedHtml,
  pasteLayers,
  type Target,
  toggleHidden,
  toggleLock,
  ungroupLayers,
} from './layer-commands.js'
import { menuOffersAtom } from './panel-atoms.js'

/** What the menu of the canvas offers for the selection. */
export function useCanvasMenu(place: CanvasPlace) {
  const registry = useContext(RegistryContext)
  const { screenIds, keys } = useAtomValue(selectionAtom(place.designId))
  const offers = useAtomValue(menuOffersAtom(place))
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
    ...offers,
    copy: () =>
      run(found => {
        copy(found)
        return null
      }),
    cut: () => {
      const found = targetOf(registry, place)
      if (!found) return
      copy(found)
      removeSelected(registry, place)
    },
    paste: () =>
      void navigator.clipboard
        .readText()
        .then(text =>
          run(found => pasteLayers(found, registry.get(libraryOfDesignAtom(place.designId)), pastedHtml('', text))),
        )
        .catch(() => showErrorToast('design:paste', "Couldn't read the clipboard", 'Try again.')),
    duplicate: () => run(duplicateLayers),
    group: () => run(groupLayers),
    ungroup: () => run(ungroupLayers),
    remove: () => removeSelected(registry, place),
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
      const target = targetOf(registry, place)
      if (target) zoomToScreen(registry, place, target.screen)
    },
  }
}
