import { HarnessSettingsStore } from '@watchtower/core/ports/harness-settings'
import { ServerHostRpcGroup } from '@watchtower/shared/rpc/host'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Stream from 'effect/Stream'

import { HostUpdateStatus } from '../host/host-updates.js'
import { WorkspaceHost } from '../workspace/host.js'

export interface HostHandlerOptions {
  /** Starts the server's graceful shutdown without waiting for it. */
  readonly shutdown: Effect.Effect<void>
}

/** What the desktop shell asks of the server (ADR 0060). `scan:start` is the application's own handler. */
export function hostHandlers(options: HostHandlerOptions) {
  return Layer.unwrap(
    Effect.gen(function* () {
      const updates = yield* HostUpdateStatus
      const workspace = yield* WorkspaceHost
      const settings = yield* HarnessSettingsStore
      return ServerHostRpcGroup.omit('scan:start').toLayer({
        'host:task:exists': ({ taskId }) =>
          workspace.store.readTaskDetail(taskId, { limit: 1 }).pipe(
            Effect.as(true),
            Effect.catchCause(() => Effect.succeed(false)),
          ),
        'host:updates:automatic-checks': () =>
          Stream.fromEffect(Effect.map(settings.get, stored => stored.automaticUpdateChecks)).pipe(
            Stream.concat(Stream.map(settings.changes, view => view.automaticUpdateChecks)),
            Stream.changes,
          ),
        'host:updates:publish': ({ status }) => updates.publish(status),
        'host:shutdown': () => options.shutdown,
      })
    }),
  )
}
