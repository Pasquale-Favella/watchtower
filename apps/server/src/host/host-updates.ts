import type { UpdateStatus } from '@watchtower/shared/schemas/updates'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Ref from 'effect/Ref'

import { LifecycleEvents } from '../lifecycle-events.js'

/**
 * Reported by the desktop shell, which owns the updater; without a shell it stays idle (ADR 0060).
 */
export class HostUpdateStatus extends Context.Service<
  HostUpdateStatus,
  {
    readonly current: Effect.Effect<UpdateStatus>
    readonly publish: (status: UpdateStatus) => Effect.Effect<void>
  }
>()('watchtower/server/HostUpdateStatus') {
  static layer(currentVersion: string): Layer.Layer<HostUpdateStatus, never, LifecycleEvents> {
    return Layer.effect(
      HostUpdateStatus,
      Effect.gen(function* () {
        const lifecycle = yield* LifecycleEvents
        const status = yield* Ref.make<UpdateStatus>({
          revision: 0,
          currentVersion,
          latestVersion: null,
          updateAvailable: false,
          tag: null,
          phase: 'idle',
          installSupported: false,
          progress: null,
          message: null,
          releaseName: null,
          releaseNotes: null,
          releaseDate: null,
          checkedAt: null,
        })
        return HostUpdateStatus.of({
          current: Ref.get(status),
          publish: next =>
            Ref.set(status, next).pipe(Effect.andThen(lifecycle.publish({ _tag: 'UpdateChanged', status: next }))),
        })
      }),
    )
  }
}
