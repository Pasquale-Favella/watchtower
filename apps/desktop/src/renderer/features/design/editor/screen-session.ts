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
export const makeScreenSession = Effect.fn('ScreenSession.make')(function* (screenId: DesignScreenId, version: number) {
  const files = yield* ScreenFiles
  const saving = yield* Semaphore.make(1)
  let document = openDocument(yield* files.html(screenId, version))
  let base = version
  let unsaved: readonly ScreenChange[] = []
  let stretch = { version: 0, startedAt: 0, count: 0, labels: new Set<string>() }

  const open = Effect.fnUntraced(function* (newest: number) {
    document = openDocument(yield* files.html(screenId, newest))
    base = newest
    const kept = unsaved.map((change): AppliedChange => ({ ...change, undo: applyEdits(document, change.edits) }))
    return kept.filter(({ undo }) => undo.length > 0)
  })

  /** Writes what is unsaved. Succeeds with the changes that survived, when an agent wrote first. */
  const saveNow = Effect.gen(function* () {
    let reopened: readonly AppliedChange[] | null = null
    while (unsaved.length > 0) {
      const batch = unsaved
      const now = yield* Clock.currentTimeMillis
      const continues = stretch.version === base && now - stretch.startedAt < Duration.toMillis(STRETCH)
      const labels = new Set([...(continues ? stretch.labels : []), ...batch.map(({ label }) => label)])
      const count = (continues ? stretch.count : 0) + batch.length
      const write = files.write({
        screenId,
        baseVersion: base,
        html: serializeDocument(document),
        summary: summaryOf(labels, count),
        replacesBase: continues,
      })
      const written = yield* write.pipe(
        Effect.retry({ schedule: RETRY, times: RETRIES, while: ({ reason }) => reason === 'unavailable' }),
        Effect.catchIf(
          ({ reason }) => reason === 'conflict',
          () => Effect.succeed(null),
        ),
      )
      if (written === null) {
        reopened = yield* open(yield* files.newestVersion(screenId))
        unsaved = reopened
        continue
      }
      base = written
      stretch = { version: written, startedAt: continues ? stretch.startedAt : now, count, labels }
      unsaved = unsaved.slice(batch.length)
    }
    return reopened
  })

  return {
    screenId,
    get document() {
      return document
    },
    get version() {
      return base
    },
    get hasUnsaved() {
      return unsaved.length > 0
    },
    apply: (change: ScreenChange): AppliedChange => {
      const applied = { ...change, undo: applyEdits(document, change.edits) }
      if (applied.undo.length > 0) unsaved = [...unsaved, change]
      return applied
    },
    save: saving.withPermits(1)(saveNow),
    /** Opens a version someone else wrote. False when there was nothing to do. */
    follow: (newest: number) =>
      saving.withPermits(1)(
        Effect.suspend(() =>
          newest <= base || unsaved.length > 0 ? Effect.succeed(false) : Effect.as(open(newest), true),
        ),
      ),
  }
})
export type ScreenSession = Effect.Success<ReturnType<typeof makeScreenSession>>
