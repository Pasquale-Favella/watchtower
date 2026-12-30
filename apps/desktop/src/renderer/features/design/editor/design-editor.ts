import type { DesignOperation, DesignScreen, DesignScreenId } from '@watchtower/shared/schemas/design'
import * as Effect from 'effect/Effect'
import * as FiberMap from 'effect/FiberMap'
import * as Semaphore from 'effect/Semaphore'

import type { Box } from '../camera.js'
import { editableHtml } from './document.js'
import { applyEdits, type ScreenEdit } from './edits.js'
import {
  type AppliedChange,
  makeScreenSession,
  type ScreenChange,
  ScreenFiles,
  type ScreenSession,
  type ScreenWriteError,
} from './screen-session.js'

const SAVE_AFTER = '500 millis'
/** Steps of one kind closer than this, such as nudges, undo together. */
const MERGE_MS = 1000
const HISTORY_MAX = 200
/** Each is a page in memory. */
const LOADED_MAX = 4

export interface OpenScreen {
  readonly status: 'opening' | 'ready' | 'failed'
  /** Rises with every edit. */
  readonly revision: number
  /** Rises when the copy on the canvas must load again. */
  readonly load: number
  /** The canvas shows the copy that is edited. */
  readonly live: boolean
}

/** The page that shows a screen while it is edited. */
export interface ScreenCopy {
  readonly load: number
  readonly revision: number
  readonly html: string
}

export interface EditorState {
  readonly screens: ReadonlyMap<DesignScreenId, OpenScreen>
  /** The screens whose page the canvas loads, the last opened at the end. */
  readonly loaded: readonly DesignScreenId[]
  /** Where screens were just put, until the design that is read says the same. */
  readonly placements: ReadonlyMap<DesignScreenId, Box>
  readonly undoLabel: string | null
  readonly redoLabel: string | null
  readonly saving: 'saved' | 'saving' | { readonly failed: string }
}

export const EMPTY_STATE: EditorState = {
  screens: new Map(),
  loaded: [],
  placements: new Map(),
  undoLabel: null,
  redoLabel: null,
  saving: 'saved',
}

/** A change to the design itself, such as moving a screen, with the operations that take it back. */
export interface DesignStep {
  readonly label: string
  readonly operations: readonly DesignOperation[]
  readonly undo: readonly DesignOperation[]
}

type Step =
  | { readonly _tag: 'screen'; readonly screenId: DesignScreenId; readonly change: AppliedChange }
  | { readonly _tag: 'design'; readonly step: DesignStep }

interface Merge {
  readonly kind: string
  readonly at: number
}

export interface EditorOptions {
  readonly publish: (state: EditorState) => void
  readonly applyOperations: (operations: readonly DesignOperation[]) => Effect.Effect<void, ScreenWriteError>
  readonly report: (title: string, error: ScreenWriteError) => void
}

/** Edits one design. Everything the user can undo goes through here; it applies at once and saves on its own. */
export const makeDesignEditor = Effect.fn('DesignEditor.make')(function* ({
  publish,
  applyOperations,
  report,
}: EditorOptions) {
  const run = yield* FiberMap.makeRuntimePromise<ScreenFiles, string>()
  const designWrites = yield* Semaphore.make(1)
  let designWriteCount = 0
  const sessions = new Map<DesignScreenId, ScreenSession>()
  /** The copies on the canvas. They take previews too, which the sessions never see. */
  const live = new Map<DesignScreenId, Document>()
  const copies = new Map<DesignScreenId, ScreenCopy>()
  /** Edits made while a screen is still being read. */
  const early = new Map<DesignScreenId, readonly ScreenChange[]>()
  let previewed: { readonly screenId: DesignScreenId; readonly undo: readonly ScreenEdit[] } | null = null
  let screens: readonly DesignScreen[] = []
  let done: readonly Step[] = []
  let undone: readonly Step[] = []
  let merge: Merge | null = null
  let state = EMPTY_STATE

  const set = (change: Partial<EditorState>) => {
    state = {
      ...state,
      ...change,
      undoLabel: labelOf(done.at(-1)),
      redoLabel: labelOf(undone.at(-1)),
    }
    publish(state)
  }
  const setScreen = (screenId: DesignScreenId, change: (screen: OpenScreen) => OpenScreen) =>
    set({
      screens: new Map(state.screens).set(
        screenId,
        change(state.screens.get(screenId) ?? { status: 'opening', revision: 0, load: 0, live: false }),
      ),
    })
  const close = (screenId: DesignScreenId) => {
    sessions.delete(screenId)
    live.delete(screenId)
    copies.delete(screenId)
    const open = new Map(state.screens)
    open.delete(screenId)
    const belongs = (step: Step) => step._tag === 'screen' && step.screenId === screenId
    done = done.filter(step => !belongs(step))
    undone = undone.filter(step => !belongs(step))
    set({ screens: open, loaded: state.loaded.filter(id => id !== screenId) })
  }
  /** The history of a screen that someone else changed no longer fits it, except for what was applied again. */
  const reopen = (screenId: DesignScreenId, kept: readonly AppliedChange[]) => {
    const others = (step: Step) => step._tag !== 'screen' || step.screenId !== screenId
    done = [...done.filter(others), ...kept.map(change => ({ _tag: 'screen', screenId, change }) as const)]
    undone = undone.filter(others)
    merge = null
    if (previewed?.screenId === screenId) previewed = null
    live.delete(screenId)
    setScreen(screenId, screen => ({ ...screen, revision: screen.revision + 1, load: screen.load + 1, live: false }))
  }

  const settleSaving = () => {
    if (typeof state.saving === 'string')
      set({ saving: [...sessions.values()].some(session => session.hasUnsaved) ? 'saving' : 'saved' })
  }
  const save = (session: ScreenSession) =>
    session.save.pipe(
      Effect.tap(kept =>
        Effect.sync(() => {
          if (kept) reopen(session.screenId, kept)
          if (state.saving !== 'saving') set({ saving: 'saving' })
          settleSaving()
        }),
      ),
      Effect.tapError(error =>
        Effect.sync(() => {
          if (error.reason === 'gone') close(session.screenId)
          else set({ saving: { failed: error.message } })
        }),
      ),
      // An interrupted write may still have reached the server.
      Effect.uninterruptible,
    )
  const saveSoon = (session: ScreenSession) => {
    set({ saving: 'saving' })
    run(`save:${session.screenId}`, Effect.andThen(Effect.sleep(SAVE_AFTER), save(session))).catch(() => undefined)
  }
  yield* Effect.addFinalizer(() =>
    Effect.forEach(sessions.values(), session => Effect.ignore(session.save), { discard: true }),
  )

  const endPreview = () => {
    if (!previewed) return
    const document = live.get(previewed.screenId)
    if (document) applyEdits(document, previewed.undo)
    previewed = null
  }

  const applyChange = (session: ScreenSession, change: ScreenChange): AppliedChange => {
    endPreview()
    const applied = session.apply(change)
    if (applied.undo.length === 0) return applied
    const document = live.get(session.screenId)
    if (document) applyEdits(document, change.edits)
    setScreen(session.screenId, screen => ({ ...screen, revision: screen.revision + 1 }))
    saveSoon(session)
    return applied
  }

  const applyDesign = (operations: readonly DesignOperation[], onFailed: () => void) => {
    const placements = new Map(state.placements)
    for (const operation of operations) {
      if (operation._tag !== 'updateScreen') continue
      const screen = placements.get(operation.screenId) ?? screens.find(({ id }) => id === operation.screenId)
      if (screen)
        placements.set(operation.screenId, {
          x: operation.x ?? screen.x,
          y: operation.y ?? screen.y,
          width: operation.width ?? screen.width,
          height: operation.height ?? screen.height,
        })
    }
    set({ placements })
    designWriteCount += 1
    run(
      `design:${designWriteCount}`,
      designWrites
        .withPermits(1)(applyOperations(operations))
        .pipe(
          Effect.tapError(error =>
            Effect.sync(() => {
              set({ placements: new Map() })
              onFailed()
              report("Couldn't change the design", error)
            }),
          ),
        ),
    ).catch(() => undefined)
  }

  const record = (step: Step) => {
    done = [...done, step].slice(-HISTORY_MAX)
    undone = []
  }

  const travel = (from: 'undo' | 'redo') => {
    endPreview()
    merge = null
    const step = from === 'undo' ? done.at(-1) : undone.at(-1)
    if (!step) return null
    if (from === 'undo') {
      done = done.slice(0, -1)
      undone = [...undone, step]
    } else {
      undone = undone.slice(0, -1)
      done = [...done, step]
    }
    if (step._tag === 'design') applyDesign(from === 'undo' ? step.step.undo : step.step.operations, () => undefined)
    else {
      const session = sessions.get(step.screenId)
      if (session)
        applyChange(session, from === 'undo' ? { label: step.change.label, edits: step.change.undo } : step.change)
    }
    set({})
    return step._tag === 'screen' ? step.screenId : null
  }

  /** `kind` joins steps that follow each other quickly, such as nudges. */
  const edit = (screenId: DesignScreenId, change: ScreenChange, kind?: string) => {
    const session = sessions.get(screenId)
    if (!session) {
      if (state.screens.get(screenId)?.status === 'opening')
        early.set(screenId, [...(early.get(screenId) ?? []), change])
      return
    }
    const applied = applyChange(session, change)
    if (applied.undo.length === 0) return
    const last = done.at(-1)
    const now = Date.now()
    const joins =
      kind !== undefined &&
      merge?.kind === kind &&
      now - merge.at < MERGE_MS &&
      last?._tag === 'screen' &&
      last.screenId === screenId
    if (joins) done = done.slice(0, -1)
    record({
      _tag: 'screen',
      screenId,
      change: joins
        ? {
            label: change.label,
            edits: [...last.change.edits, ...change.edits],
            undo: [...applied.undo, ...last.change.undo],
          }
        : applied,
    })
    merge = kind === undefined ? null : { kind, at: now }
    set({})
  }

  return {
    /** Reads the screen once, so its elements can be selected and edited. */
    open: ({ id, version }: Pick<DesignScreen, 'id' | 'version'>) => {
      if (state.loaded.at(-1) !== id)
        set({ loaded: [...state.loaded.filter(item => item !== id), id].slice(-LOADED_MAX) })
      if (sessions.has(id) || state.screens.get(id)?.status === 'opening') return
      setScreen(id, screen => ({ ...screen, status: 'opening' }))
      run(
        `open:${id}`,
        makeScreenSession(id, version).pipe(
          Effect.tap(session =>
            Effect.sync(() => {
              sessions.set(id, session)
              setScreen(id, screen => ({ ...screen, status: 'ready' }))
              const waiting = early.get(id) ?? []
              early.delete(id)
              for (const change of waiting) edit(id, change)
            }),
          ),
          Effect.tapError(() => Effect.sync(() => setScreen(id, screen => ({ ...screen, status: 'failed' })))),
        ),
      ).catch(() => undefined)
    },
    /** The copy that is saved. */
    documentOf: (screenId: DesignScreenId): Document | null => sessions.get(screenId)?.document ?? null,
    /** The same one until the screen must load again. */
    copyOf: (screenId: DesignScreenId): ScreenCopy | null => {
      const session = sessions.get(screenId)
      const screen = state.screens.get(screenId)
      if (!session || !screen || !state.loaded.includes(screenId)) return null
      const known = copies.get(screenId)
      if (known?.load === screen.load) return known
      const copy = { load: screen.load, revision: screen.revision, html: editableHtml(session.document) }
      copies.set(screenId, copy)
      return copy
    },
    liveOf: (screenId: DesignScreenId): Document | null => live.get(screenId) ?? null,
    /** Takes the page the canvas loaded, or null when it is gone. */
    attach: (screenId: DesignScreenId, copy: ScreenCopy, document: Document | null) => {
      const screen = state.screens.get(screenId)
      if (!screen || screen.load !== copy.load) return
      // Edited while its page loaded, so it must load again.
      const late = document !== null && screen.revision !== copy.revision
      if (document && !late) live.set(screenId, document)
      else live.delete(screenId)
      if (late) setScreen(screenId, current => ({ ...current, load: current.load + 1, live: false }))
      else if (screen.live !== (document !== null))
        setScreen(screenId, current => ({ ...current, live: document !== null }))
    },
    /** Shows edits on the canvas without keeping them. Replaces the last preview; null only ends it. */
    preview: (screenId: DesignScreenId, edits: readonly ScreenEdit[] | null) => {
      endPreview()
      const document = live.get(screenId)
      if (edits && document) previewed = { screenId, undo: applyEdits(document, edits) }
    },
    edit,
    changeDesign: (step: DesignStep) => {
      const recorded: Step = { _tag: 'design', step }
      record(recorded)
      merge = null
      applyDesign(step.operations, () => {
        done = done.filter(item => item !== recorded)
      })
    },
    /** Returns the screen it changed, for the canvas to show. */
    undo: () => travel('undo'),
    redo: () => travel('redo'),
    /** The version the edited copy was last saved as. */
    versionOf: (screenId: DesignScreenId): number | null => sessions.get(screenId)?.version ?? null,
    /** Saves now. `changed` means that an agent wrote first, so the user has yet to see the result. */
    flush: async (): Promise<'saved' | 'changed' | 'failed'> => {
      const results = await Promise.allSettled(
        [...sessions.values()]
          .filter(session => session.hasUnsaved)
          .map(session => run(`save:${session.screenId}`, save(session))),
      )
      if (results.some(({ status }) => status === 'rejected')) return 'failed'
      return results.some(result => result.status === 'fulfilled' && result.value !== null) ? 'changed' : 'saved'
    },
    /** Takes in what was read from the server, where an agent may have written meanwhile. */
    follow: (read: readonly DesignScreen[]) => {
      screens = read
      const placements = new Map(state.placements)
      for (const screen of read) {
        const placed = placements.get(screen.id)
        if (placed && (['x', 'y', 'width', 'height'] as const).every(side => placed[side] === screen[side]))
          placements.delete(screen.id)
      }
      if (placements.size !== state.placements.size) set({ placements })
      for (const session of sessions.values()) {
        const screen = read.find(({ id }) => id === session.screenId)
        if (!screen) close(session.screenId)
        else
          run(
            `follow:${screen.id}`,
            Effect.tap(session.follow(screen.version), changed =>
              Effect.sync(() => {
                if (changed) reopen(screen.id, [])
              }),
            ),
          ).catch(() => undefined)
      }
    },
  }
})
export type DesignEditor = Effect.Success<ReturnType<typeof makeDesignEditor>>

const labelOf = (step: Step | undefined): string | null =>
  step === undefined ? null : step._tag === 'screen' ? step.change.label : step.step.label
