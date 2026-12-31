import {
  DESIGN_COORDINATE_MAX,
  DESIGN_OPERATIONS_MAX,
  DESIGN_SCREEN_SIZE_MAX,
  type DesignOperation,
  type DesignScreen,
  type DesignScreenId,
} from '@watchtower/shared/schemas/design'
import * as Clock from 'effect/Clock'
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
  ScreenWriteError,
} from './screen-session.js'

const SAVE_AFTER = '500 millis'
/** Steps of one kind closer than this, such as nudges, undo together. */
const MERGE_MS = 1000
const HISTORY_MAX = 200
/** Each is a page in memory. */
const LOADED_MAX = 4

export interface OpenScreen {
  readonly status: 'opening' | 'ready' | 'failed'
  /** Null until the canvas may load it. */
  readonly copy: ScreenCopy | null
  /** Rises with every edit. */
  readonly revision: number
  /** The canvas holds the page of the copy. */
  readonly mounted: boolean
  /** That page has loaded and takes edits. */
  readonly live: boolean
}

const OPENING: OpenScreen = { status: 'opening', copy: null, revision: 0, mounted: false, live: false }

/** The page that shows a screen while it is edited. */
export interface ScreenCopy {
  /** Another number means another page. */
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
  | {
      readonly _tag: 'screen'
      readonly screenId: DesignScreenId
      readonly change: AppliedChange
      /** False when its edits were made over another version than the one they are in. */
      readonly current: boolean
    }
  | { readonly _tag: 'design'; readonly step: DesignStep }

/** What a step touched, for the canvas to show. */
export interface Travelled {
  readonly screenId: DesignScreenId
  readonly edits: readonly ScreenEdit[]
}

/** A change made while its screen is still being read. */
interface Early {
  readonly change: ScreenChange
  /** Undo already knows it. */
  readonly recorded: boolean
  /** Made over the version that is read now, not one an earlier window showed. */
  readonly current: boolean
}

/** Changes that have not reached the server, by screen. */
export type Unsaved = ReadonlyMap<DesignScreenId, readonly ScreenChange[]>

interface Merge {
  readonly kind: string
  readonly at: number
}

export interface EditorOptions {
  readonly publish: (state: EditorState) => void
  readonly applyOperations: (operations: readonly DesignOperation[]) => Effect.Effect<void, ScreenWriteError>
  readonly report: (title: string, message: string) => void
  /** What the last editor of this design could not save. */
  readonly restored: Unsaved
  /** Called when the editor closes, and again with what it could not save even then. */
  readonly keep: (unsaved: Unsaved) => void
}

const NEWER_WORK = 'It changed since you added it. Delete it from the canvas instead.'

const between = (value: number, min: number, max: number) => Math.min(max, Math.max(min, Math.round(value)))
const near = (value: number) => between(value, -DESIGN_COORDINATE_MAX, DESIGN_COORDINATE_MAX)
const sized = (value: number) => between(value, 1, DESIGN_SCREEN_SIZE_MAX)

/** Gestures know no limits, and the server refuses what is beyond them. */
const withinLimits = (operation: DesignOperation): DesignOperation =>
  operation._tag !== 'updateScreen' && operation._tag !== 'addScreen'
    ? operation
    : {
        ...operation,
        ...(operation.x !== undefined && { x: near(operation.x) }),
        ...(operation.y !== undefined && { y: near(operation.y) }),
        ...(operation.width !== undefined && { width: sized(operation.width) }),
        ...(operation.height !== undefined && { height: sized(operation.height) }),
      }

const batches = <Item>(items: readonly Item[], size: number): readonly (readonly Item[])[] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, index) => items.slice(index * size, (index + 1) * size))

/** Edits one design. Everything the user can undo goes through here; it applies at once and saves on its own. */
export const makeDesignEditor = Effect.fn('DesignEditor.make')(function* ({
  publish,
  applyOperations,
  report,
  restored,
  keep,
}: EditorOptions) {
  const clock = yield* Clock.Clock
  const run = yield* FiberMap.makeRuntimePromise<ScreenFiles, string>()
  const designWrites = yield* Semaphore.make(1)
  let designWriteCount = 0
  let designWritesPending = 0
  const sessions = new Map<DesignScreenId, ScreenSession>()
  /** The copies on the canvas. They take previews too, which the sessions never see. */
  const live = new Map<DesignScreenId, Document>()
  /** Changes made while a screen is still being read. */
  const early = new Map<DesignScreenId, readonly Early[]>()
  const openings = new Map<DesignScreenId, Promise<unknown>>()
  const failures = new Map<DesignScreenId, string>()
  /** Screens whose adding was undone. Their steps stay, to be redone. */
  const withdrawn = new Set<DesignScreenId>()
  let toRestore = new Map(restored)
  let previewed: { readonly screenId: DesignScreenId; readonly undo: readonly ScreenEdit[] } | null = null
  let screens: readonly DesignScreen[] = []
  let done: readonly Step[] = []
  let undone: readonly Step[] = []
  let merge: Merge | null = null
  let loads = 0
  let closed = false
  let state = EMPTY_STATE

  const savingNow = (): EditorState['saving'] => {
    const [failed] = failures.values()
    if (failed !== undefined) return { failed }
    const waits = designWritesPending > 0 || early.size > 0
    return waits || [...sessions.values()].some(({ unsaved }) => unsaved.length > 0) ? 'saving' : 'saved'
  }
  const set = (change: Partial<EditorState>) => {
    state = {
      ...state,
      ...change,
      undoLabel: labelOf(done.at(-1)),
      redoLabel: labelOf(undone.at(-1)),
      saving: savingNow(),
    }
    publish(state)
  }
  const setScreen = (screenId: DesignScreenId, change: (screen: OpenScreen) => OpenScreen) =>
    set({ screens: new Map(state.screens).set(screenId, change(state.screens.get(screenId) ?? OPENING)) })

  /** Gives the canvas a page to load, or takes it away from a screen that should not keep one. */
  const renewCopy = (screenId: DesignScreenId) => {
    const session = sessions.get(screenId)
    if (previewed?.screenId === screenId) previewed = null
    live.delete(screenId)
    loads += 1
    const html = session && state.loaded.includes(screenId) ? editableHtml(session.document) : null
    setScreen(screenId, screen => ({
      ...screen,
      copy: html === null ? null : { load: loads, revision: screen.revision, html },
      mounted: false,
      live: false,
    }))
  }

  const ofScreen = (screenId: DesignScreenId) => (step: Step) => step._tag === 'screen' && step.screenId === screenId
  /** Leaves its steps alone; see `forget`. */
  const close = (screenId: DesignScreenId) => {
    sessions.delete(screenId)
    live.delete(screenId)
    early.delete(screenId)
    failures.delete(screenId)
    if (previewed?.screenId === screenId) previewed = null
    const open = new Map(state.screens)
    open.delete(screenId)
    set({ screens: open, loaded: state.loaded.filter(id => id !== screenId) })
  }
  /** A screen that is gone takes its steps with it. */
  const forget = (screenId: DesignScreenId) => {
    const without = (step: Step): readonly Step[] => {
      if (step._tag === 'screen') return step.screenId === screenId ? [] : [step]
      const others = (operation: DesignOperation) => !('screenId' in operation) || operation.screenId !== screenId
      const operations = step.step.operations.filter(others)
      return operations.length === 0
        ? []
        : [{ _tag: 'design', step: { ...step.step, operations, undo: step.step.undo.filter(others) } }]
    }
    done = done.flatMap(without)
    undone = undone.flatMap(without)
    close(screenId)
  }

  /** The history of a screen that someone else changed no longer fits it, except for what was applied again. */
  const onReopened = (screenId: DesignScreenId, kept: readonly AppliedChange[]) => {
    const others = (step: Step) => !ofScreen(screenId)(step)
    done = [
      ...done.filter(others),
      ...kept.map(change => ({ _tag: 'screen', screenId, change, current: false }) as const),
    ]
    undone = undone.filter(others)
    merge = null
    setScreen(screenId, screen => ({ ...screen, revision: screen.revision + 1 }))
    renewCopy(screenId)
  }

  const save = (session: ScreenSession) =>
    session.save.pipe(
      // Whoever waits for the save must hear that it ended.
      Effect.catchDefect(() =>
        Effect.fail(new ScreenWriteError({ reason: 'unavailable', message: "Your changes couldn't be saved." })),
      ),
      Effect.tap(() => Effect.sync(() => set({}))),
      Effect.tapError(error =>
        Effect.sync(() => {
          if (sessions.get(session.screenId) !== session) return
          if (error.reason === 'gone') {
            forget(session.screenId)
            report("Your last changes weren't saved", 'This screen no longer exists.')
            return
          }
          failures.set(session.screenId, error.message)
          set({})
        }),
      ),
      // An interrupted write may still have reached the server.
      Effect.uninterruptible,
    )
  const saveSoon = (session: ScreenSession) => {
    failures.delete(session.screenId)
    set({})
    run(`save:${session.screenId}`, Effect.andThen(Effect.sleep(SAVE_AFTER), save(session))).catch(() => undefined)
  }
  const unsaved = (): Unsaved => {
    const kept = new Map(toRestore)
    for (const [screenId, waiting] of early)
      kept.set(
        screenId,
        waiting.map(({ change }) => change),
      )
    for (const session of sessions.values()) if (session.unsaved.length > 0) kept.set(session.screenId, session.unsaved)
    return kept
  }
  yield* Effect.addFinalizer(() =>
    // First of all, because a closing window does not wait for the server.
    Effect.sync(() => {
      closed = true
      keep(unsaved())
    }).pipe(
      Effect.andThen(Effect.forEach(sessions.values(), session => Effect.ignore(session.save), { discard: true })),
      Effect.andThen(Effect.sync(() => keep(unsaved()))),
    ),
  )

  const endPreview = () => {
    if (!previewed) return
    const document = live.get(previewed.screenId)
    if (document) applyEdits(document, previewed.undo)
    previewed = null
  }

  const applyChange = (session: ScreenSession, change: ScreenChange, current: boolean): AppliedChange => {
    endPreview()
    const applied = session.apply(change, current)
    if (applied.undo.length === 0) return applied
    const document = live.get(session.screenId)
    if (document) applyEdits(document, change.edits, current)
    setScreen(session.screenId, screen => ({ ...screen, revision: screen.revision + 1 }))
    saveSoon(session)
    return applied
  }

  const applyDesign = (asked: readonly DesignOperation[], onFailed: () => void) => {
    const operations = asked.map(withinLimits)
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
    designWriteCount += 1
    designWritesPending += 1
    set({ placements })
    let sent = 0
    run(
      `design:${designWriteCount}`,
      Effect.forEach(
        batches(operations, DESIGN_OPERATIONS_MAX),
        batch => Effect.tap(applyOperations(batch), () => Effect.sync(() => (sent += 1))),
        {
          discard: true,
        },
      ).pipe(
        designWrites.withPermits(1),
        Effect.ensuring(
          Effect.sync(() => {
            designWritesPending -= 1
            set({})
          }),
        ),
        Effect.tapError(error =>
          Effect.sync(() => {
            // Undoing the step puts back the part that did arrive.
            if (sent === 0) onFailed()
            set({ placements: new Map() })
            report("Couldn't change the design", error.message)
          }),
        ),
      ),
    ).catch(() => undefined)
  }

  const record = (step: Step) => {
    done = [...done, step].slice(-HISTORY_MAX)
    undone = []
  }

  /** Reads a screen once. A screen added here must first reach the server. */
  const read = (screenId: DesignScreenId, version: number) => {
    if (sessions.has(screenId) || state.screens.get(screenId)?.status === 'opening') return
    failures.delete(screenId)
    setScreen(screenId, screen => ({ ...screen, status: 'opening' }))
    let own: ScreenSession | null = null
    const opening = run(
      `open:${screenId}`,
      designWrites
        .withPermits(1)(Effect.void)
        .pipe(
          Effect.andThen(
            makeScreenSession({
              screenId,
              version,
              onReopened: kept => {
                // A save may end after its screen was closed.
                if (own && sessions.get(screenId) === own) onReopened(screenId, kept)
              },
            }).pipe(
              Effect.tap(session =>
                Effect.sync(() => {
                  own = session
                  sessions.set(screenId, session)
                  setScreen(screenId, screen => ({ ...screen, status: 'ready' }))
                  const waiting = early.get(screenId) ?? []
                  early.delete(screenId)
                  for (const { change, recorded, current } of waiting)
                    if (recorded) applyChange(session, change, current)
                    else edit(screenId, change, undefined, current)
                  renewCopy(screenId)
                }),
              ),
            ),
          ),
          // A page this app cannot read must not look like one that is still opening.
          Effect.tapCause(() =>
            Effect.sync(() => {
              if (early.has(screenId)) failures.set(screenId, "This screen couldn't be opened.")
              setScreen(screenId, screen => ({ ...screen, status: 'failed' }))
            }),
          ),
        ),
    ).catch(() => undefined)
    openings.set(screenId, opening)
  }

  const versionOf = (screenId: DesignScreenId): number => screens.find(({ id }) => id === screenId)?.version ?? 1
  /** Applies a change once the screen has been read. */
  const applyLater = (screenId: DesignScreenId, change: ScreenChange, recorded: boolean, current = true) => {
    early.set(screenId, [...(early.get(screenId) ?? []), { change, recorded, current }])
    read(screenId, versionOf(screenId))
    set({})
  }

  /** Undoing an added screen deletes it for good, so it must hold nothing but the user's own undone work. */
  const isOwn = (screenId: DesignScreenId): boolean => {
    const own = sessions.get(screenId)
    const known = screens.find(({ id }) => id === screenId)
    if (known && known.approvedVersion !== null) return false
    return own ? own.foreignVersion === 1 && versionOf(screenId) <= own.version : versionOf(screenId) === 1
  }

  const travelDesign = (step: DesignStep, from: 'undo' | 'redo'): Travelled | null => {
    const operations = from === 'undo' ? step.undo : step.operations
    const removed = operations.flatMap(operation => (operation._tag === 'removeScreen' ? [operation.screenId] : []))
    if (!removed.every(isOwn)) {
      undone = undone.slice(0, -1)
      report("Couldn't undo the added screen", NEWER_WORK)
      return null
    }
    for (const screenId of removed) {
      run(`save:${screenId}`, Effect.void).catch(() => undefined)
      close(screenId)
      withdrawn.add(screenId)
      // Added again, it starts from its first version.
      screens = screens.filter(({ id }) => id !== screenId)
    }
    for (const operation of operations) if (operation._tag === 'addScreen') withdrawn.delete(operation.screenId)
    applyDesign(operations, () => undefined)
    const [shown] = operations.flatMap(operation =>
      operation._tag === 'updateScreen' || operation._tag === 'addScreen' ? [operation.screenId] : [],
    )
    return shown === undefined ? null : { screenId: shown, edits: [] }
  }

  const travel = (from: 'undo' | 'redo'): Travelled | null => {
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
    if (step._tag === 'design') {
      const shown = travelDesign(step.step, from)
      set({})
      return shown
    }
    const { screenId } = step
    const { label } = step.change
    const edits = from === 'undo' ? step.change.undo : step.change.edits
    const session = sessions.get(screenId)
    const current = from === 'undo' || step.current
    if (session) applyChange(session, { label, edits }, current)
    else applyLater(screenId, { label, edits }, true, current)
    set({})
    return { screenId, edits }
  }

  /** `kind` joins steps that follow each other quickly, such as nudges. */
  const edit = (screenId: DesignScreenId, change: ScreenChange, kind?: string, current = true) => {
    const session = sessions.get(screenId)
    if (!session) {
      applyLater(screenId, change, false)
      return
    }
    const applied = applyChange(session, change, current)
    if (applied.undo.length === 0) return
    const last = done.at(-1)
    const now = clock.currentTimeMillisUnsafe()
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
      current: current && (!joins || last.current),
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

  /** Saves these screens now, or all of them. False when something is still not saved. */
  const flush = async (screenIds?: readonly DesignScreenId[]): Promise<boolean> => {
    const asked = (screenId: DesignScreenId) => screenIds?.includes(screenId) ?? true
    const waiting = () =>
      [...sessions.values()].filter(({ screenId, unsaved: changes }) => changes.length > 0 && asked(screenId))
    const unread = () => [...early.keys()].filter(asked)
    await Promise.all(
      unread().map(screenId => {
        read(screenId, versionOf(screenId))
        return openings.get(screenId)
      }),
    )
    for (const { screenId } of waiting()) failures.delete(screenId)
    // An edit made meanwhile starts a save of its own, which takes the place of this one.
    while (!closed && waiting().some(({ screenId }) => !failures.has(screenId)))
      await Promise.allSettled(waiting().map(session => run(`save:${session.screenId}`, save(session))))
    return waiting().length === 0 && unread().length === 0
  }

  return {
    /** Reads the screen once, so its elements can be selected and edited. */
    open: ({ id, version }: Pick<DesignScreen, 'id' | 'version'>) => {
      if (state.loaded.at(-1) !== id) {
        const before = state.loaded
        set({ loaded: [...before.filter(item => item !== id), id].slice(-LOADED_MAX) })
        for (const dropped of before.filter(item => !state.loaded.includes(item))) renewCopy(dropped)
        if (sessions.has(id) && !before.includes(id)) renewCopy(id)
      }
      read(id, version)
    },
    /** The copy that is saved. */
    documentOf: (screenId: DesignScreenId): Document | null => sessions.get(screenId)?.document ?? null,
    liveOf: (screenId: DesignScreenId): Document | null => live.get(screenId) ?? null,
    /** The canvas put the page of a copy in place, or took it away. */
    mount: (screenId: DesignScreenId, copy: ScreenCopy, mounted: boolean) => {
      const screen = state.screens.get(screenId)
      if (screen?.copy?.load !== copy.load || screen.mounted === mounted) return
      if (!mounted) live.delete(screenId)
      setScreen(screenId, current => ({ ...current, mounted, live: mounted && current.live }))
    },
    /** Takes the page the canvas loaded. */
    attach: (screenId: DesignScreenId, copy: ScreenCopy, document: Document) => {
      const screen = state.screens.get(screenId)
      if (screen?.copy?.load !== copy.load) return
      // Edited since the copy was made, so another one must load.
      if (screen.revision !== copy.revision) {
        renewCopy(screenId)
        return
      }
      live.set(screenId, document)
      setScreen(screenId, current => ({ ...current, live: true }))
    },
    /** Shows edits on the canvas without keeping them. Replaces the last preview; null only ends it. */
    preview: (screenId: DesignScreenId, edits: readonly ScreenEdit[] | null) => {
      endPreview()
      const document = live.get(screenId)
      if (edits && document) previewed = { screenId, undo: applyEdits(document, edits) }
    },
    edit: (screenId: DesignScreenId, change: ScreenChange, kind?: string) => edit(screenId, change, kind),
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
    flush,
    /**
     * Saves what is pending, then names the versions that saving wrote in operations made for the ones before. A version
     * someone else wrote meanwhile is not named: the user has not seen it.
     */
    settle: async (
      operations: readonly DesignOperation[],
    ): Promise<readonly DesignOperation[] | 'unsaved' | 'overtaken'> => {
      // Only these depend on what a screen holds.
      const versioned = operations.filter(operation => 'baseVersion' in operation)
      if (!(await flush(versioned.map(({ screenId }) => screenId)))) return 'unsaved'
      if (versioned.some(({ screenId, baseVersion }) => (sessions.get(screenId)?.foreignVersion ?? 0) > baseVersion))
        return 'overtaken'
      return operations.map(operation =>
        'baseVersion' in operation
          ? { ...operation, baseVersion: sessions.get(operation.screenId)?.version ?? operation.baseVersion }
          : operation,
      )
    },
    /** The user deleted these screens, so what was not saved goes too. */
    discard: (screenIds: readonly DesignScreenId[]) => screenIds.forEach(forget),
    /** Takes in what was read from the server, where an agent may have written meanwhile. */
    follow: (known: readonly DesignScreen[]) => {
      const gone = screens.filter(({ id }) => !known.some(screen => screen.id === id))
      screens = known
      for (const { id } of gone) if (!withdrawn.has(id)) forget(id)
      const placements = new Map(state.placements)
      for (const screen of known) {
        const placed = placements.get(screen.id)
        if (placed && (['x', 'y', 'width', 'height'] as const).every(side => placed[side] === screen[side]))
          placements.delete(screen.id)
      }
      if (placements.size !== state.placements.size) set({ placements })
      for (const session of sessions.values()) {
        const screen = known.find(({ id }) => id === session.screenId)
        if (screen) run(`follow:${screen.id}`, session.follow(screen.version)).catch(() => undefined)
      }
      for (const [screenId, changes] of toRestore)
        if (known.some(({ id }) => id === screenId))
          for (const change of changes) applyLater(screenId, change, false, false)
      toRestore = new Map()
    },
  }
})
export type DesignEditor = Effect.Success<ReturnType<typeof makeDesignEditor>>

const labelOf = (step: Step | undefined): string | null =>
  step === undefined ? null : step._tag === 'screen' ? step.change.label : step.step.label
