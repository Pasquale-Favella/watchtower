import type { DesignId, DesignScreenId } from '@watchtower/shared/schemas/design'
import * as Option from 'effect/Option'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Atom from 'effect/reactivity/Atom'

import { type CanvasPlace, readTarget } from './canvas-commands.js'
import {
  BODY,
  keyOf,
  type Layer,
  layerOf,
  type LayerRow,
  layerTree,
  LOCKED,
  parentLayer,
  readableHtml,
} from './document.js'
import { designEditorAtom, editorStateAtom, hoveredAtom, selectionAtom } from './editor-atoms.js'
import { colorsIn, inspect, type Inspected } from './inspect.js'
import { canUngroup } from './layer-commands.js'

interface ScreenKey {
  readonly designId: DesignId
  readonly screenId: DesignScreenId
}

const editorIn = (get: Atom.AtomContext, designId: DesignId) =>
  Option.getOrNull(AsyncResult.value(get(designEditorAtom(designId))))

/** Changes with every edit of the screen, and only then. Null until it can be edited. */
export const revisionAtom = Atom.family(({ designId, screenId }: ScreenKey) =>
  Atom.make((get): number | null => {
    const screen = get(editorStateAtom(designId)).screens.get(screenId)
    return screen?.status === 'ready' ? screen.revision : null
  }),
)

/** Its elements have a size only once the canvas shows the page. */
const liveDocumentAtom = Atom.family((key: ScreenKey) =>
  Atom.make((get): { readonly document: Document; readonly revision: number } | null => {
    const revision = get(revisionAtom(key))
    const live = get(editorStateAtom(key.designId)).screens.get(key.screenId)?.live
    const document = live ? editorIn(get, key.designId)?.liveOf(key.screenId) : null
    return document && revision !== null ? { document, revision } : null
  }),
)

export const layersAtom = Atom.family((key: ScreenKey) =>
  Atom.make((get): readonly Layer[] | null => {
    if (get(revisionAtom(key)) === null) return null
    const document = editorIn(get, key.designId)?.documentOf(key.screenId)
    return document ? layerTree(document.body) : null
  }),
)

/** Layers the user opened in the list. */
export const openLayersAtom = Atom.family(({ screenId }: ScreenKey) =>
  Atom.make<readonly string[]>([]).pipe(Atom.keepAlive, Atom.withLabel(`design-open-layers:${screenId}`)),
)

/** The list as it shows, from top to bottom. What holds a selected layer is always open. */
export const layerRowsAtom = Atom.family((key: ScreenKey) =>
  Atom.make((get): readonly LayerRow[] | null => {
    const layers = get(layersAtom(key))
    if (!layers) return null
    const document = editorIn(get, key.designId)?.documentOf(key.screenId)
    const opened = new Set(get(openLayersAtom(key)))
    for (const selected of get(selectionAtom(key.designId)).keys) {
      let element = document && layerOf(document, selected)
      while (element && (element = parentLayer(element))) opened.add(keyOf(element))
    }
    const rows: LayerRow[] = []
    const visit = (items: readonly Layer[], depth: number, parentKey: string | null) => {
      for (const layer of items) {
        const open = layer.children.length === 0 ? null : opened.has(layer.key)
        rows.push({ layer, depth, open, parentKey })
        if (open) visit(layer.children, depth + 1, layer.key)
      }
    }
    visit(layers, 0, null)
    return rows
  }),
)

export const hoveredKeyAtom = Atom.make((get): string | null => get(hoveredAtom)?.key ?? null)

/** The selected layers, or the page itself when none is selected. Null until the canvas shows the screen. */
export const inspectedAtom = Atom.family((key: ScreenKey) =>
  Atom.make((get): readonly Inspected[] | null => {
    const live = get(liveDocumentAtom(key))
    if (!live) return null
    const { keys } = get(selectionAtom(key.designId))
    return (keys.length === 0 ? [BODY] : keys)
      .map(item => layerOf(live.document, item))
      .filter(element => element !== null)
      .map(inspect)
      .filter(item => item !== null)
  }),
)

export const screenColorsAtom = Atom.family((key: ScreenKey) =>
  Atom.make((get): readonly string[] => {
    const live = get(liveDocumentAtom(key))
    return live ? colorsIn(live.document) : []
  }),
)

/** The HTML of the selected layer, or of the whole screen. */
export const htmlAtom = Atom.family((key: ScreenKey) =>
  Atom.make((get): string | null => {
    if (get(revisionAtom(key)) === null) return null
    const document = editorIn(get, key.designId)?.documentOf(key.screenId)
    const { keys } = get(selectionAtom(key.designId))
    return document ? readableHtml(document, keys[0] ?? null) : null
  }),
)

interface HtmlDraft {
  /** The HTML it started from. */
  readonly from: string
  readonly text: string
  /** HTML does not allow it where the layer is. */
  readonly refused: boolean
}
/** What the user typed and has not applied. It waits while other layers are selected. */
export const htmlDraftAtom = Atom.family(
  ({ screenId, layer }: { readonly screenId: DesignScreenId; readonly layer: string | null }) =>
    Atom.make<HtmlDraft | null>(null).pipe(Atom.keepAlive, Atom.withLabel(`design-html-draft:${screenId}:${layer}`)),
)

export type PanelTab = 'style' | 'html' | 'versions'
export const panelTabAtom = Atom.keepAlive(Atom.make<PanelTab>('style'))

/** What the menu of the canvas can do with the selection. */
export const menuOffersAtom = Atom.family(({ designId, pageId }: CanvasPlace) =>
  Atom.make(get => {
    const target = readTarget(get, { designId, pageId })
    if (target) get(editorStateAtom(designId))
    const document = target?.editor.documentOf(target.screen.id) ?? null
    const [key] = target?.keys ?? []
    return {
      /** The selected screen can be edited. */
      ready: document !== null,
      locked: key !== undefined && document !== null && layerOf(document, key)?.hasAttribute(LOCKED) === true,
      canUngroup: target !== null && key !== undefined && canUngroup(target),
    }
  }),
)
