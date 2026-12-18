import type { HarnessMaintenanceRows } from '@watchtower/shared/schemas/harness-maintenance'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'

/** Pushes Harness Maintenance rows to the app windows (lifecycle `HarnessMaintenanceChanged`).
 *  The maintenance service (S2) calls `publish` after every advisory or update-state change. */
export class HarnessMaintenanceEvents extends Context.Service<
  HarnessMaintenanceEvents,
  { readonly publish: (rows: HarnessMaintenanceRows) => Effect.Effect<void> }
>()('watchtower/core/HarnessMaintenanceEvents') {
  static readonly fromCallback = (
    onChange: (rows: HarnessMaintenanceRows) => void,
  ): Layer.Layer<HarnessMaintenanceEvents> =>
    Layer.succeed(
      HarnessMaintenanceEvents,
      HarnessMaintenanceEvents.of({
        publish: rows => Effect.sync(() => onChange(rows)).pipe(Effect.catchDefect(() => Effect.void)),
      }),
    )

  static readonly noop: Layer.Layer<HarnessMaintenanceEvents> = HarnessMaintenanceEvents.fromCallback(() => undefined)
}
