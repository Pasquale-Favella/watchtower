import type { HarnessMaintenanceRows } from '@watchtower/shared/schemas/harness-maintenance'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'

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
