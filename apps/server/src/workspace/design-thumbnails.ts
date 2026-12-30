import { WorkspaceDesigns } from '@watchtower/core/application/commands/designs'
import { designScreenUrl } from '@watchtower/shared/rpc/design'
import { DESIGN_THUMBNAIL_SIDE, type DesignId } from '@watchtower/shared/schemas/design'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Queue from 'effect/Queue'
import * as Stream from 'effect/Stream'

import { HostCapabilities } from '../host/host-capabilities.js'
import { DesignScreens } from '../transport/design-screens.js'

/** Each batch refreshes the open design once. */
const BATCH = 25

/**
 * Keeps a small image of the newest version of each screen, so a canvas with hundreds of them stays fluid. Without a
 * desktop shell there are none and the canvas shows the screens themselves.
 */
export class DesignThumbnails extends Context.Service<
  DesignThumbnails,
  { readonly request: (designId: DesignId) => Effect.Effect<void> }
>()('watchtower/server/DesignThumbnails') {
  static readonly layer = Layer.effect(
    DesignThumbnails,
    Effect.gen(function* () {
      const designs = yield* WorkspaceDesigns
      const screens = yield* DesignScreens
      const host = yield* HostCapabilities
      const queue = yield* Queue.unbounded<DesignId>()
      const waiting = new Set<DesignId>()
      /** Screens that could not be drawn are not tried again until the next start. */
      const failed = new Set<string>()

      const request = (designId: DesignId) =>
        Effect.suspend(() => {
          if (waiting.has(designId)) return Effect.void
          waiting.add(designId)
          return Effect.asVoid(Queue.offer(queue, designId))
        })

      const draw = Effect.fn('DesignThumbnails.draw')(function* (designId: DesignId) {
        const missing = yield* designs.missingThumbnails(designId)
        const batch = missing.filter(screen => !failed.has(`${screen.id}/${screen.version}`)).slice(0, BATCH)
        if (batch.length === 0) return
        const base = yield* screens.url
        for (const { id, version, width, height } of batch) {
          const url = designScreenUrl(base, id, version)
          const webp = yield* host.captureDesignScreen({ url, width, height, longSide: DESIGN_THUMBNAIL_SIDE }).pipe(
            Effect.catchIf(
              error => error.code === 'failed',
              () => Effect.sync(() => void failed.add(`${id}/${version}`)),
            ),
          )
          if (webp !== undefined) yield* designs.saveThumbnail({ screenId: id, version, width, height, webp })
        }
        // The change below comes back here and asks for the next batch.
        yield* designs.announce(designId)
      })

      yield* designs.changes.pipe(
        Stream.runForEach(({ designId }) => (designId === null ? Effect.void : request(designId))),
        Effect.forkScoped({ startImmediately: true }),
      )
      yield* Queue.take(queue).pipe(
        Effect.tap(designId => Effect.sync(() => waiting.delete(designId))),
        Effect.flatMap(designId => Effect.ignoreCause(draw(designId))),
        Effect.forever,
        Effect.forkScoped,
      )
      return DesignThumbnails.of({ request })
    }),
  )
}
