import { HarnessSettingsStore } from '@watchtower/core/ports/harness-settings'
import { rpcBoundary } from '@watchtower/infrastructure/rpc/rpc-boundary'
import { ServerHostRpcGroup } from '@watchtower/shared/rpc/host'
import type { WorkspaceStoreError } from '@watchtower/shared/schemas/workspace-store'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Stream from 'effect/Stream'

import { HostUpdateStatus } from '../host/host-updates.js'
import { Machines } from '../machines/machines.js'
import { WorkspaceHost } from '../workspace/host.js'

/** An unreadable store is logged and reads as an absent Task. */
const taskLookup = rpcBoundary<WorkspaceStoreError, false>({
  op: 'rpc.host',
  expected: error => (error.code === 'not-found' ? false : undefined),
  unexpected: () => false,
})

export interface HostHandlerOptions {
  /** Does not wait for the shutdown to finish. */
  readonly shutdown: Effect.Effect<void>
}

export function hostHandlers(options: HostHandlerOptions) {
  return Layer.unwrap(
    Effect.gen(function* () {
      const updates = yield* HostUpdateStatus
      const workspace = yield* WorkspaceHost
      const settings = yield* HarnessSettingsStore
      const machines = yield* Machines
      return ServerHostRpcGroup.omit('scan:start').toLayer({
        'host:task:exists': ({ taskId }) =>
          taskLookup
            .effect(Effect.as(workspace.store.readTaskDetail(taskId, { limit: 1 }), true))
            .pipe(Effect.catch(missing => Effect.succeed(missing))),
        'host:updates:automatic-checks': () =>
          Stream.fromEffect(Effect.map(settings.get, stored => stored.automaticUpdateChecks)).pipe(
            Stream.concat(Stream.map(settings.changes, view => view.automaticUpdateChecks)),
            Stream.changes,
          ),
        'host:updates:publish': ({ status }) => updates.publish(status),
        'host:shutdown': () => options.shutdown,
        'machines:watch': () => machines.changes,
        'machines:add': ({ host }) => machines.add(host),
        'machines:remove': ({ host }) => machines.remove(host),
        'machines:retry': ({ host }) => machines.retry(host),
      })
    }),
  )
}
