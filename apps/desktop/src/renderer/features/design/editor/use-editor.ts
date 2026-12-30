import { RegistryContext, useAtomMount, useAtomSet, useAtomValue } from '@effect/atom-react'
import type {
  DesignId,
  DesignOperation,
  DesignPageId,
  DesignScreen,
  DesignScreenId,
} from '@watchtower/shared/schemas/design'
import { useCallback, useContext } from 'react'

import { showErrorToast } from '@/renderer/platform/lib/error-toast.js'

import { blankScreen } from '../new-screen.js'
import { addScreen, type CanvasPlace, duplicateScreen, editorOf, revealScreen, travel } from './canvas-commands.js'
import { attachCanvasTools } from './canvas-tools.js'
import type { ScreenCopy } from './design-editor.js'
import {
  designEditorAtom,
  editorStateAtom,
  finishTyping,
  type Overlay,
  overlayAtom,
  pageScreensAtom,
  previewAtom,
  type Selection,
  selectionAtom,
  shownVersionAtom,
  textEditingAtom,
  toolAtom,
} from './editor-atoms.js'
import { pickImageFile, readImage } from './image-file.js'

/** Listens on the canvas for the current tool. */
export function useCanvasTools(
  designId: DesignId,
  pageId: DesignPageId,
  /** Asks first, because the versions go too. Keep it stable. */
  onDeleteScreens: (screenIds: readonly DesignScreenId[]) => void,
): (canvas: HTMLElement) => () => void {
  const registry = useContext(RegistryContext)
  return useCallback(
    canvas => {
      const place = { designId, pageId }
      return attachCanvasTools(canvas, registry, place, {
        addScreen: box =>
          addScreen(registry, place, 'Added a screen', blankScreen(box, registry.get(pageScreensAtom(place))), {
            x: box.x,
            y: box.y,
          }),
        deleteScreens: onDeleteScreens,
        duplicateScreen: () => duplicateScreen(registry, place),
        pickImage: async () => {
          const file = await pickImageFile()
          if (!file) return null
          try {
            return await readImage(file)
          } catch {
            showErrorToast('design:image', "Couldn't add the image", `${file.name} is not an image this app can read.`)
            return null
          }
        },
      })
    },
    [registry, designId, pageId, onDeleteScreens],
  )
}

export function useSelection(designId: DesignId) {
  return {
    selection: useAtomValue(selectionAtom(designId)),
    select: useAtomSet(selectionAtom(designId)) as (selection: Selection) => void,
  }
}

/** The older version of the selected screen on the canvas, or null for the newest. */
export function usePreview(designId: DesignId) {
  const registry = useContext(RegistryContext)
  return {
    preview: useAtomValue(previewAtom(designId)),
    /** Layers of the newest version mean nothing on an older one, so none stays selected. */
    show: (screenId: DesignScreenId, version: number | null) => {
      const revision = registry.get(editorStateAtom(designId)).screens.get(screenId)?.revision ?? null
      registry.set(shownVersionAtom(designId), version === null ? null : { screenId, version, revision })
      if (version !== null) registry.set(selectionAtom(designId), { screenIds: [screenId], keys: [] })
    },
  }
}

/** Why the panels of a screen cannot show it yet. */
export function useScreenOpening(place: CanvasPlace, screen: DesignScreen) {
  const registry = useContext(RegistryContext)
  const state = useAtomValue(editorStateAtom(place.designId), ({ screens }) => {
    const open = screens.get(screen.id)
    if (open?.status === 'failed') return 'failed'
    return open?.status === 'ready' && !open.mounted ? 'hidden' : 'opening'
  })
  return {
    state,
    retry: () => editorOf(registry, place.designId)?.open(screen),
    reveal: () => revealScreen(registry, place, screen.id),
  }
}

export const usePageScreens = (designId: DesignId, pageId: DesignPageId): readonly DesignScreen[] =>
  useAtomValue(pageScreensAtom({ designId, pageId }))

export const useOverlay = (designId: DesignId, pageId: DesignPageId): Overlay =>
  useAtomValue(overlayAtom({ designId, pageId }))

export function useTool() {
  return { tool: useAtomValue(toolAtom), setTool: useAtomSet(toolAtom) }
}

/** The page that shows an open screen while it is edited, or null while the screen only shows. */
export function useScreenCopy(designId: DesignId, screenId: DesignScreenId) {
  const registry = useContext(RegistryContext)
  const open = useAtomValue(editorStateAtom(designId), ({ screens }) => screens.get(screenId))
  const typing = useAtomValue(textEditingAtom, editing => editing?.screenId === screenId)
  const attach = useCallback(
    (copy: ScreenCopy, document: Document) => {
      // A link in the page would otherwise open inside it.
      document.addEventListener('click', event => event.preventDefault())
      editorOf(registry, designId)?.attach(screenId, copy, document)
    },
    [registry, designId, screenId],
  )
  /** For as long as the page is on the canvas. */
  const mount = useCallback(
    (copy: ScreenCopy) => {
      editorOf(registry, designId)?.mount(screenId, copy, true)
      return () => {
        // The page takes what is being typed away with it.
        const editing = registry.get(textEditingAtom)
        if (editing?.screenId === screenId && !editing.type) finishTyping(registry)
        editorOf(registry, designId)?.mount(screenId, copy, false)
      }
    },
    [registry, designId, screenId],
  )
  return { copy: open?.copy ?? null, live: open?.live === true, typing, attach, mount }
}

/** Keeps the editor of an open design alive. */
export const useKeepEditor = (designId: DesignId): void => useAtomMount(designEditorAtom(designId))

export function useEditorActions(designId: DesignId, pageId: DesignPageId) {
  const registry = useContext(RegistryContext)
  const { undoLabel, redoLabel, saving } = useAtomValue(editorStateAtom(designId))
  return {
    undoLabel,
    redoLabel,
    saving,
    undo: () => travel(registry, { designId, pageId }, 'undo'),
    redo: () => travel(registry, { designId, pageId }, 'redo'),
    /** Saves again what failed. */
    save: () => void editorOf(registry, designId)?.flush(),
    discard: (screenIds: readonly DesignScreenId[]) => editorOf(registry, designId)?.discard(screenIds),
    /**
     * Saves what is pending, then names the versions that saving wrote in operations made for the ones before. Null when
     * the user must look again first.
     */
    settle: async (operations: readonly DesignOperation[]): Promise<readonly DesignOperation[] | null> => {
      const editor = editorOf(registry, designId)
      if (!editor) return operations
      finishTyping(registry)
      // Only these depend on what a screen holds.
      const versioned = operations.filter(operation => 'baseVersion' in operation)
      const refuse = (title: string, message: string) => {
        showErrorToast(`design:apply:${designId}`, title, message)
        return null
      }
      if (!(await editor.flush(versioned.map(({ screenId }) => screenId))))
        return refuse("Couldn't save your last changes", 'Try again.')
      const unseen = versioned.some(
        ({ screenId, baseVersion }) => (editor.versionsOf(screenId)?.foreign ?? 0) > baseVersion,
      )
      if (unseen)
        return refuse(
          'An agent changed this screen meanwhile',
          'Your changes are in its new version. Look at it and try again.',
        )
      return operations.map(operation =>
        'baseVersion' in operation
          ? { ...operation, baseVersion: editor.versionsOf(operation.screenId)?.saved ?? operation.baseVersion }
          : operation,
      )
    },
  }
}
