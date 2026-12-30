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
      const failures = new Map<string, { readonly count: number; readonly retryAt: number }>()

      const request = (designId: DesignId, first?: readonly DesignScreenId[]) =>
        Effect.suspend(() => {
          if (first) wanted = { designId, screenIds: new Set(first) }
          if (waiting.has(designId)) return Effect.void
          waiting.add(designId)
          return Effect.asVoid(Queue.offer(queue, designId))
        })

      const nextBatch = Effect.fnUntraced(function* (designId: DesignId) {
        const now = yield* Clock.currentTimeMillis
        const missing = (yield* designs.missingThumbnails(designId)).filter(
          screen => (failures.get(attempt(screen))?.retryAt ?? 0) <= now,
        )
        const first = wanted?.designId === designId ? wanted.screenIds : new Set<DesignScreenId>()
        return [
          ...missing.filter(screen => first.has(screen.id)),
          ...missing.filter(screen => !first.has(screen.id)),
        ].slice(0, BATCH)
      })

      const draw = Effect.fn('DesignThumbnails.draw')(function* (designId: DesignId) {
        const batch = yield* nextBatch(designId)
        if (batch.length === 0) return
        const base = yield* screens.url
        let saved = 0
        const drawScreen = Effect.fnUntraced(
          function* (screen: DesignScreen) {
            const { id: screenId, version, width, height } = screen
            const url = designScreenUrl(base, screenId, version)
            const webp = yield* host.captureDesignScreen({ url, width, height, longSide: DESIGN_THUMBNAIL_SIDE })
            yield* designs.saveThumbnail({ screenId, version, width, height, webp })
            failures.delete(attempt(screen))
            saved += 1
          },
          (effect, screen) =>
            Effect.catch(
              effect,
              Effect.fnUntraced(function* (error) {
                if (error._tag === 'HostCapabilityError' && error.code === 'unavailable') return yield* error
                const count = (failures.get(attempt(screen))?.count ?? 0) + 1
                const wait = Duration.toMillis(RETRY_AFTER) * 2 ** (count - 1)
                failures.set(attempt(screen), { count, retryAt: (yield* Clock.currentTimeMillis) + wait })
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
