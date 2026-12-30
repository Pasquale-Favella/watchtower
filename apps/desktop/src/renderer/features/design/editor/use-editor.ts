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
import { addScreen, attachCanvasTools, editorOf, targetOf, travel } from './canvas-tools.js'
import type { DesignStep, ScreenCopy } from './design-editor.js'
import {
  designEditorAtom,
  editorStateAtom,
  type Overlay,
  overlayAtom,
  pageScreensAtom,
  type Selection,
  selectionAtom,
  textEditingAtom,
  toolAtom,
} from './editor-atoms.js'
import { pickImageFile, readImage } from './image-file.js'
import type { Target } from './layer-commands.js'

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

/** Changes with every edit of the screen. */
export const useScreenRevision = (designId: DesignId, screenId: DesignScreenId | null): number | null =>
  useAtomValue(editorStateAtom(designId), ({ screens }) =>
    screenId === null ? null : (screens.get(screenId)?.revision ?? null),
  )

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
    (copy: ScreenCopy, document: Document | null) => {
      // A link in the page would otherwise open inside it.
      document?.addEventListener('click', event => event.preventDefault())
      editorOf(registry, designId)?.attach(screenId, copy, document)
    },
    [registry, designId, screenId],
  )
  const copy = open?.status === 'ready' ? (editorOf(registry, designId)?.copyOf(screenId) ?? null) : null
  return { copy, live: open?.live === true, typing, attach }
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
    undo: () => travel(registry, designId, 'undo'),
    redo: () => travel(registry, designId, 'redo'),
    changeDesign: (step: DesignStep) => editorOf(registry, designId)?.changeDesign(step),
    /**
     * Saves what is pending, then names the versions that saving wrote in operations made for the ones before. Null when
     * the user must look again first.
     */
    settle: async (operations: readonly DesignOperation[]): Promise<readonly DesignOperation[] | null> => {
      const editor = editorOf(registry, designId)
      if (!editor) return operations
      const saved = await editor.flush()
      if (saved !== 'saved') {
        showErrorToast(
          `design:apply:${designId}`,
          saved === 'changed' ? 'An agent changed this screen meanwhile' : "Couldn't save your last changes",
          saved === 'changed' ? 'Your changes are in its new version. Look at it and try again.' : 'Try again.',
        )
        return null
      }
      return operations.map(operation =>
        'baseVersion' in operation
          ? { ...operation, baseVersion: editor.versionOf(operation.screenId) ?? operation.baseVersion }
          : operation,
      )
    },
    /** What the layer commands act on right now. */
    target: (): Target | null => targetOf(registry, { designId, pageId }),
  }
}
