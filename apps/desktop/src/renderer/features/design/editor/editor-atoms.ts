import { DesignRpcError } from '@watchtower/shared/rpc/design'
import {
  designHtmlFits,
  type DesignId,
  type DesignPageId,
  type DesignScreen,
  type DesignScreenId,
} from '@watchtower/shared/schemas/design'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Atom from 'effect/reactivity/Atom'
import type { AtomRegistry } from 'effect/reactivity/AtomRegistry'

import { ApplicationClient } from '@/renderer/platform/lib/application-rpc.js'
import { errorMessage } from '@/renderer/platform/lib/error-message.js'
import { showErrorToast } from '@/renderer/platform/lib/error-toast.js'

import type { Box } from '../camera.js'
import { settledCameraAtom } from '../canvas-atoms.js'
import { designAtom, designRuntime } from '../design-atoms.js'
import { type EditorState, EMPTY_STATE, makeDesignEditor } from './design-editor.js'
import { type LayerElement, layerOf } from './document.js'
import { type Guide, type Handle, HANDLES, type Point, shift } from './geometry.js'
import { boxOf, displayOf, isFree, isRotated } from './picking.js'
import { ScreenFiles, ScreenWriteError } from './screen-session.js'
import type { ToolId } from './tools/registry.js'
import { keepUnsaved, takeUnsaved } from './unsaved-changes.js'

const REASON = {
  conflict: 'conflict',
  'not-found': 'gone',
  'invalid-request': 'too-large',
  full: 'too-large',
  'unsupported-file': 'unavailable',
  unavailable: 'unavailable',
} as const
const TOO_LARGE = 'This screen holds too much to save. Remove or shrink an image.'

/** A lost connection counts as an unavailable server. */
const toWriteError = (cause: unknown): ScreenWriteError => {
  const reason = cause instanceof DesignRpcError ? REASON[cause.code] : 'unavailable'
  return new ScreenWriteError({
    reason,
    message: reason === 'too-large' ? TOO_LARGE : errorMessage(cause, 'Designs are unavailable right now. Try again.'),
  })
}

const tooLarge = Effect.fail(new ScreenWriteError({ reason: 'too-large', message: TOO_LARGE }))

/** The client refuses a request that breaks a rule of the schema with a defect, which nobody would hear of. */
const asWriteError = <Success, Failure, Services>(request: Effect.Effect<Success, Failure, Services>) =>
  request.pipe(
    Effect.catchDefect(cause => Effect.fail(cause)),
    Effect.mapError(toWriteError),
  )

const filesOf = (designId: DesignId) =>
  Layer.effect(
    ScreenFiles,
    Effect.gen(function* () {
      const rpc = yield* ApplicationClient
      const versionIn = (
        screens: readonly { readonly id: DesignScreenId; readonly version: number }[],
        screenId: DesignScreenId,
      ) => {
        const screen = screens.find(({ id }) => id === screenId)
        return screen
          ? Effect.succeed(screen.version)
          : Effect.fail(new ScreenWriteError({ reason: 'gone', message: 'This screen no longer exists.' }))
      }
      return ScreenFiles.of({
        newestVersion: screenId =>
          rpc('design:read', { designId }).pipe(
            asWriteError,
            Effect.flatMap(({ screens }) => versionIn(screens, screenId)),
          ),
        html: (screenId, version) => rpc('design:html', { screenId, version }).pipe(asWriteError),
        write: write =>
          designHtmlFits(write.html)
            ? rpc('design:apply', { designId, operations: [{ _tag: 'writeScreen', ...write }] }).pipe(
                asWriteError,
                Effect.flatMap(({ screens }) => versionIn(screens, write.screenId)),
              )
            : tooLarge,
      })
    }),
  )

export const editorStateAtom = Atom.family((designId: DesignId) =>
  Atom.make<EditorState>(EMPTY_STATE).pipe(Atom.keepAlive, Atom.withLabel(`design-editor:${designId}`)),
)

/** Kept a while after the design closes, so coming back finds the history. */
export const designEditorAtom = Atom.family((designId: DesignId) =>
  designRuntime
    .atom(get =>
      Effect.gen(function* () {
        const rpc = yield* ApplicationClient
        const stateAtom = editorStateAtom(designId)
        // An atom that reads the editor and its state would build again, and the editor with it, if the state changed
        // while the editor is being read. A yield is not enough: atoms run those at once.
        yield* Effect.promise(() => Promise.resolve())
        get.set(stateAtom, EMPTY_STATE)
        const editor = yield* makeDesignEditor({
          publish: state => get.set(stateAtom, state),
          applyOperations: operations =>
            rpc('design:apply', { designId, operations }).pipe(asWriteError, Effect.asVoid),
          report: (title, message) => showErrorToast(`design:apply:${designId}`, title, message),
          restored: takeUnsaved(designId),
          keep: unsaved => keepUnsaved(designId, unsaved),
        })
        /** The selected screen is read at once, so its layers are ready. */
        const openSelected = () => {
          const [only, ...others] = get.once(selectionAtom(designId)).screenIds
          const design = Option.getOrNull(AsyncResult.value(get.once(designAtom(designId))))
          const screen = design?.screens.find(({ id }) => id === only)
          if (screen && others.length === 0) editor.open(screen)
        }
        get.subscribe(
          designAtom(designId),
          design => {
            if (!AsyncResult.isSuccess(design) || design.waiting) return
            editor.follow(design.value.screens)
            openSelected()
          },
          { immediate: true },
        )
        get.subscribe(selectionAtom(designId), openSelected)
        return editor
      }).pipe(Effect.provide(filesOf(designId))),
    )
    .pipe(Atom.setIdleTTL('5 minutes')),
)

/** Several screens, or the layers of one. */
export interface Selection {
  readonly screenIds: readonly DesignScreenId[]
  /** Holds something only with exactly one screen. */
  readonly keys: readonly string[]
}
export const NOTHING: Selection = { screenIds: [], keys: [] }
export const selectionAtom = Atom.family((designId: DesignId) =>
  Atom.make<Selection>(NOTHING).pipe(Atom.keepAlive, Atom.withLabel(`design-selection:${designId}`)),
)

/** What is selected after layers were deleted. Another Delete must not go on to the whole screen. */
export const emptiedAtom = Atom.keepAlive(Atom.make<Selection | null>(null))

export interface ShownVersion {
  readonly screenId: DesignScreenId
  readonly version: number
  /** Of the screen when the user chose the version. */
  readonly revision: number | null
}
export const shownVersionAtom = Atom.family((designId: DesignId) =>
  Atom.make<ShownVersion | null>(null).pipe(Atom.keepAlive, Atom.withLabel(`design-shown-version:${designId}`)),
)
/** The older version on the canvas. Selecting something else or editing goes back to the newest. */
export const previewAtom = Atom.family((designId: DesignId) =>
  Atom.make((get): ShownVersion | null => {
    const shown = get(shownVersionAtom(designId))
    const { screenIds } = get(selectionAtom(designId))
    if (!shown || screenIds.length !== 1 || screenIds[0] !== shown.screenId) return null
    const revision = get(editorStateAtom(designId)).screens.get(shown.screenId)?.revision ?? null
    return revision === shown.revision ? shown : null
  }),
)

const zoomAtom = Atom.family((pageId: DesignPageId) => Atom.map(settledCameraAtom(pageId), camera => camera?.zoom ?? 1))

export const toolAtom = Atom.keepAlive(Atom.make<ToolId>('select'))

export interface TextEditing {
  readonly screenId: DesignScreenId
  readonly key: string
  /** Ends the typing and keeps the words. */
  readonly finish: () => void
  /** Takes the keys while the page is still opening; afterwards the page gets them itself. */
  readonly type: ((key: string) => void) | null
}
export const textEditingAtom = Atom.keepAlive(Atom.make<TextEditing | null>(null))
/** Ends what is being typed and keeps it. */
export const finishTyping = (registry: AtomRegistry): void => registry.get(textEditingAtom)?.finish()

/** What the canvas does with the keyboard and the clipboard, for the panels that act on the same selection. */
export interface CanvasInput {
  /** True when the key did something. */
  readonly key: (event: KeyboardEvent) => boolean
  readonly copy: (event: ClipboardEvent) => void
  readonly paste: (event: ClipboardEvent) => void
  readonly focus: () => void
}
export const canvasInputAtom = Atom.keepAlive(Atom.make<CanvasInput | null>(null))

/** What the canvas draws over the screens during a gesture, in page units. */
export interface Feedback {
  /** Shown in place of the selection. */
  readonly boxes?: readonly Box[]
  readonly guides?: readonly Guide[]
  /** Guides that show their length. */
  readonly distances?: readonly Guide[]
  readonly marquee?: Box
  readonly drop?: Box
  /** The box that would take in what is dragged. */
  readonly into?: Box
  readonly label?: string
  /** An SVG path, and the points to show on it. */
  readonly path?: { readonly d: string; readonly points: readonly Point[] }
}
export const feedbackAtom = Atom.keepAlive(Atom.make<Feedback | null>(null))

export interface Hovered {
  readonly screenId: DesignScreenId
  readonly key: string
}
export const hoveredAtom = Atom.keepAlive(Atom.make<Hovered | null>(null))

/** A page's screens where the user last put them, bottom to top. */
export const pageScreensAtom = Atom.family(
  ({ designId, pageId }: { readonly designId: DesignId; readonly pageId: DesignPageId }) =>
    Atom.make((get): readonly DesignScreen[] => {
      const design = Option.getOrNull(AsyncResult.value(get(designAtom(designId))))
      const { placements } = get(editorStateAtom(designId))
      return (design?.screens ?? [])
        .filter(screen => screen.pageId === pageId)
        .map(screen => {
          const placement = placements.get(screen.id)
          return placement ? { ...screen, ...placement } : screen
        })
    }),
)

export interface Overlay {
  readonly boxes: readonly Box[]
  readonly handles: readonly Handle[]
  readonly hovered: Box | null
  readonly feedback: Feedback | null
}

/** Everything drawn over the screens, in page units. Read again after each edit, because the layout may have moved. */
export const overlayAtom = Atom.family((key: { readonly designId: DesignId; readonly pageId: DesignPageId }) =>
  Atom.make((get): Overlay => {
    const screens = get(pageScreensAtom(key))
    const { screenIds, keys } = get(selectionAtom(key.designId))
    const feedback = get(feedbackAtom)
    const hovered = get(hoveredAtom)
    const editor = Option.getOrNull(AsyncResult.value(get(designEditorAtom(key.designId))))
    get(editorStateAtom(key.designId))
    const layerBox = (screenId: DesignScreenId, layer: string): Box | null => {
      const screen = screens.find(({ id }) => id === screenId)
      const document = editor?.liveOf(screenId)
      const element = document && layerOf(document, layer)
      return screen && element ? shift(boxOf(element), screen.x, screen.y) : null
    }
    const [screenId] = screenIds
    if (screenId === undefined) return { boxes: [], handles: [], hovered: null, feedback }
    const boxes =
      keys.length > 0
        ? keys
            .map(layer => layerBox(screenId, layer))
            // A hidden layer has no place.
            .filter(box => box !== null)
            .filter(({ width, height }) => width > 0 || height > 0)
        : screens.filter(({ id }) => screenIds.includes(id))
    const document = editor?.liveOf(screenId)
    const only = keys.length === 1 && keys[0] && document ? layerOf(document, keys[0]) : null
    return {
      boxes,
      handles: get(textEditingAtom)
        ? []
        : fitting(boxes, keys.length === 0 ? HANDLES : only ? handlesOf(only) : [], get(zoomAtom(key.pageId))),
      hovered: hovered && !keys.includes(hovered.key) ? layerBox(hovered.screenId, hovered.key) : null,
      feedback,
    }
  }),
)

/** On a small box the handles in the middle would cover the ones in the corners. */
const SIDE_MIN = 32
function fitting([box, ...others]: readonly Box[], handles: readonly Handle[], zoom: number): readonly Handle[] {
  if (!box || others.length > 0) return []
  return handles.filter(
    handle => handle.length === 2 || (handle === 'e' || handle === 'w' ? box.height : box.width) * zoom >= SIDE_MIN,
  )
}

/** A layer in a layout grows only away from its place, and words in a line have no size of their own. */
const handlesOf = (element: LayerElement): readonly Handle[] =>
  isRotated(element) ? [] : isFree(element) ? HANDLES : displayOf(element) === 'inline' ? [] : ['e', 'se', 's']
