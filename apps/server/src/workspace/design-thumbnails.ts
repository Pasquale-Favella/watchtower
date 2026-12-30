import { WorkspaceDesigns } from '@watchtower/core/application/commands/designs'
import { designScreenUrl } from '@watchtower/shared/rpc/design'
import {
  DESIGN_THUMBNAIL_SIDE,
  type DesignId,
  type DesignScreen,
  type DesignScreenId,
} from '@watchtower/shared/schemas/design'
import * as Clock from 'effect/Clock'
import * as Context from 'effect/Context'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as FiberMap from 'effect/FiberMap'
import * as Layer from 'effect/Layer'
import * as Queue from 'effect/Queue'
import * as Stream from 'effect/Stream'

import { HostCapabilities } from '../host/host-capabilities.js'
import { DesignScreens } from '../transport/design-screens.js'

/** Each batch refreshes the open design once. */
const BATCH = 50
/** The shell keeps this many windows to draw in. */
const AT_ONCE = 2
/** Doubled after each failure of the same version, so a short outage heals and a screen that never draws costs little. */
const RETRY_AFTER = Duration.seconds(30)
/** A screen is taken as blank only after it showed nothing this many times. */
const BLANK_AFTER = 2

interface Failure {
  readonly count: number
  /** How many of them showed nothing. */
  readonly blanks: number
  readonly retryAt: number
}

const attempt = ({ id, version, width, height }: DesignScreen) => `${id}/${version}/${width}x${height}`

/**
 * Keeps a small image of the newest version of each screen, so a canvas with hundreds of them stays fluid. Without a
 * desktop shell there are none and the canvas shows the screens themselves.
 */
export class DesignThumbnails extends Context.Service<
  DesignThumbnails,
  {
    /** `first` names the screens to draw before the others, and replaces what was named earlier. */
    readonly request: (designId: DesignId, first?: readonly DesignScreenId[]) => Effect.Effect<void>
  }
>()('watchtower/server/DesignThumbnails') {
  static readonly layer = Layer.effect(
    DesignThumbnails,
    Effect.gen(function* () {
      const designs = yield* WorkspaceDesigns
      const screens = yield* DesignScreens
      const host = yield* HostCapabilities
      const queue = yield* Queue.unbounded<DesignId>()
      const waiting = new Set<DesignId>()
      let wanted: { readonly designId: DesignId; readonly screenIds: ReadonlySet<DesignScreenId> } | null = null
      const failures = new Map<DesignId, Map<string, Failure>>()

      const request = (designId: DesignId, first?: readonly DesignScreenId[]) =>
        Effect.suspend(() => {
          if (first) wanted = { designId, screenIds: new Set(first) }
          if (waiting.has(designId)) return Effect.void
          waiting.add(designId)
          return Effect.asVoid(Queue.offer(queue, designId))
        })

      /** Designs with a retry under way, so each has one timer. */
      const retrying = yield* FiberMap.make<DesignId>()
      const retryLater = (designId: DesignId, wait: number) =>
        Effect.asVoid(
          FiberMap.run(retrying, designId, Effect.andThen(Effect.sleep(Duration.millis(wait)), request(designId))),
        )

      const nextBatch = Effect.fnUntraced(function* (designId: DesignId) {
        const now = yield* Clock.currentTimeMillis
        const missing = yield* designs.missingThumbnails(designId)
        const failed = failures.get(designId)
        const attempts = new Set(missing.map(attempt))
        for (const key of failed?.keys() ?? []) if (!attempts.has(key)) failed?.delete(key)
        const failureOf = (screen: DesignScreen) =>
          failed?.get(attempt(screen)) ?? { count: 0, blanks: 0, retryAt: now }
        const first = wanted?.designId === designId ? wanted.screenIds : new Set<DesignScreenId>()
        const batch = missing
          .filter(screen => failureOf(screen).retryAt <= now)
          // A screen that hangs must not hold up those that never failed.
          .toSorted(
            (a, b) => failureOf(a).count - failureOf(b).count || Number(first.has(b.id)) - Number(first.has(a.id)),
          )
          .slice(0, BATCH)
        const nextWait =
          missing.length === 0 ? null : Math.min(...missing.map(screen => failureOf(screen).retryAt - now))
        return { batch, nextWait }
      })

      const draw = Effect.fn('DesignThumbnails.draw')(function* (designId: DesignId) {
        const { batch, nextWait } = yield* nextBatch(designId)
        if (batch.length === 0) {
          if (nextWait !== null) yield* retryLater(designId, nextWait)
          return
        }
        const base = yield* screens.url
        const failed = failures.get(designId) ?? new Map<string, Failure>()
        failures.set(designId, failed)
        let saved = 0
        const drawScreen = Effect.fnUntraced(
          function* (screen: DesignScreen) {
            const { id: screenId, version, width, height } = screen
            const url = designScreenUrl(base, screenId, version)
            const acceptBlank = (failed.get(attempt(screen))?.blanks ?? 0) >= BLANK_AFTER
            const jpeg = yield* host.captureDesignScreen({
              url,
              width,
              height,
              longSide: DESIGN_THUMBNAIL_SIDE,
              acceptBlank,
            })
            yield* designs.saveThumbnail({ screenId, version, width, height, jpeg })
            saved += 1
          },
          (effect, screen) =>
            Effect.catch(
              effect,
              Effect.fnUntraced(function* (error) {
                if (error._tag === 'HostCapabilityError' && error.code === 'unavailable') return yield* error
                const before = failed.get(attempt(screen))
                const count = (before?.count ?? 0) + 1
                const blanks = (before?.blanks ?? 0) + (error.code === 'blank' ? 1 : 0)
                const wait = Duration.toMillis(RETRY_AFTER) * 2 ** (count - 1)
                failed.set(attempt(screen), { count, blanks, retryAt: (yield* Clock.currentTimeMillis) + wait })
                yield* Effect.logWarning('design.thumbnail').pipe(Effect.annotateLogs({ code: error.code }))
              }),
            ),
        )
        // Without a shell the rest would fail too, so nothing more is drawn until the next request.
        const attached = yield* Effect.forEach(batch, drawScreen, { concurrency: AT_ONCE, discard: true }).pipe(
          Effect.as(true),
          Effect.catch(() => Effect.succeed(false)),
        )
        if (saved > 0) yield* designs.announce(designId)
        if (attached) yield* request(designId)
      })

      yield* designs.changes.pipe(
        Stream.runForEach(({ designId }) => (designId === null ? Effect.void : request(designId))),
        Effect.forkScoped({ startImmediately: true }),
      )
      yield* Queue.take(queue).pipe(
        Effect.tap(designId => Effect.sync(() => waiting.delete(designId))),
        Effect.flatMap(designId =>
          draw(designId).pipe(
            Effect.catchCause(() =>
              Effect.logWarning('design.thumbnails').pipe(Effect.annotateLogs({ code: 'failed' })),
            ),
          ),
        ),
        Effect.forever,
        Effect.forkScoped,
      )
      return DesignThumbnails.of({ request })
    }),
  )
}
