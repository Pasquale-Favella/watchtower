import type { DesignScreenId } from '@watchtower/shared/schemas/design'
import * as Clock from 'effect/Clock'
import * as Context from 'effect/Context'
import * as Data from 'effect/Data'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Schedule from 'effect/Schedule'
import * as Semaphore from 'effect/Semaphore'

import { openDocument, serializeDocument } from './document.js'
import { applyEdits, type ScreenEdit } from './edits.js'

/** A stretch of edits by hand leaves one version, until it has lasted this long. */
const STRETCH = Duration.minutes(10)

export class ScreenWriteError extends Data.TaggedError('ScreenWriteError')<{
  readonly reason: 'conflict' | 'gone' | 'too-large' | 'unavailable'
  readonly message: string
}> {}

export interface ScreenWrite {
  readonly screenId: DesignScreenId
  readonly baseVersion: number
  readonly html: string
  readonly summary: string
  readonly replacesBase: boolean
}

/** What a session needs from the server. */
export class ScreenFiles extends Context.Service<
  ScreenFiles,
  {
    readonly newestVersion: (screenId: DesignScreenId) => Effect.Effect<number, ScreenWriteError>
    readonly html: (screenId: DesignScreenId, version: number) => Effect.Effect<string, ScreenWriteError>
    /** Succeeds with the new version. */
    readonly write: (write: ScreenWrite) => Effect.Effect<number, ScreenWriteError>
  }
>()('watchtower/renderer/ScreenFiles') {}

/** One step the user can undo. */
export interface ScreenChange {
  readonly label: string
  readonly edits: readonly ScreenEdit[]
}

export interface AppliedChange extends ScreenChange {
  readonly undo: readonly ScreenEdit[]
}

const RETRY = Schedule.exponential('500 millis')
const RETRIES = 5

const summaryOf = (labels: ReadonlySet<string>, count: number): string =>
  labels.size === 1 ? [...labels].join() : `${count} edits by hand`

/**
 * The working copy of one screen. Edits apply at once; saving follows on its own, and edits that an agent overtook are
 * applied again to its version.
 */
export const makeScreenSession = Effect.fn('ScreenSession.make')(function* ({
  screenId,
  version,
  onReopened,
}: {
  readonly screenId: DesignScreenId
  readonly version: number
  /** The document is now someone else's version, with the unsaved changes that still fit applied to it again. */
  readonly onReopened: (kept: readonly AppliedChange[]) => void
}) {
  const files = yield* ScreenFiles
  const saving = yield* Semaphore.make(1)

  /** A write can take the place of the newest version before its HTML is read. */
  const readNewest = Effect.gen(function* () {
    const newest = yield* files.newestVersion(screenId)
    const html = yield* files.html(screenId, newest).pipe(
      Effect.catchIf(
        ({ reason }) => reason === 'gone',
        () => Effect.fail(new ScreenWriteError({ reason: 'conflict', message: 'This screen keeps changing.' })),
      ),
    )
    return { version: newest, html }
  }).pipe(Effect.retry({ times: RETRIES, while: ({ reason }) => reason === 'conflict' }))

  const first = yield* files.html(screenId, version).pipe(
    Effect.map(html => ({ version, html })),
    Effect.catchIf(
      ({ reason }) => reason === 'gone',
      () => readNewest,
    ),
  )
  let document = openDocument(first.html)
  let base = first.version
  /** The last version that was not written here. */
  let foreign = first.version
  let unsaved: readonly ScreenChange[] = []
  let stretch = { version: 0, startedAt: 0, count: 0, labels: new Set<string>() }

  const reopen = (newest: { readonly version: number; readonly html: string }) => {
    document = openDocument(newest.html)
    base = newest.version
    foreign = newest.version
    const kept = unsaved
      .map((change): AppliedChange => ({ ...change, undo: applyEdits(document, change.edits, false) }))
      .filter(({ undo }) => undo.length > 0)
    unsaved = kept
    onReopened(kept)
  }

  const saveNow = Effect.gen(function* () {
    while (unsaved.length > 0) {
      const batch = unsaved
      const now = yield* Clock.currentTimeMillis
      const continues = stretch.version === base && now - stretch.startedAt < Duration.toMillis(STRETCH)
      const labels = new Set([...(continues ? stretch.labels : []), ...batch.map(({ label }) => label)])
      const count = (continues ? stretch.count : 0) + batch.length
      const html = serializeDocument(document)
      const write = files.write({
        screenId,
        baseVersion: base,
        html,
        summary: summaryOf(labels, count),
        replacesBase: continues,
      })
      let written = yield* write.pipe(
        Effect.retry({ schedule: RETRY, times: RETRIES, while: ({ reason }) => reason === 'unavailable' }),
        Effect.catchIf(
          ({ reason }) => reason === 'conflict',
          () => Effect.succeed(null),
        ),
      )
      if (written === null) {
        const newest = yield* readNewest
        // The write arrived and only its answer was lost.
        if (newest.html === html) written = newest.version
        else {
          reopen(newest)
          continue
        }
      }
      base = written
      stretch = { version: written, startedAt: continues ? stretch.startedAt : now, count, labels }
      unsaved = unsaved.slice(batch.length)
    }
  })

  return {
    screenId,
    get document() {
      return document
    },
    get version() {
      return base
    },
    get foreignVersion() {
      return foreign
    },
    get unsaved() {
      return unsaved
    },
    /** `splits` is false for a change made over another version. */
    apply: (change: ScreenChange, splits: boolean): AppliedChange => {
      const applied = { ...change, undo: applyEdits(document, change.edits, splits) }
      if (applied.undo.length > 0) unsaved = [...unsaved, change]
      return applied
    },
    save: saving.withPermits(1)(saveNow),
    /** Opens a version someone else wrote. Unsaved changes reach it when they are saved. */
    follow: (newest: number) =>
      saving.withPermits(1)(
        Effect.suspend(() =>
          newest <= base || unsaved.length > 0
            ? Effect.void
            : Effect.map(readNewest, read => {
                if (read.version > base) reopen(read)
              }),
        ),
      ),
  }
})
export type ScreenSession = Effect.Success<ReturnType<typeof makeScreenSession>>
