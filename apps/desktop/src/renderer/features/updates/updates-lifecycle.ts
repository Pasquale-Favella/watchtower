import * as Effect from 'effect/Effect'

import type { AppLifecycleHandler } from '@/renderer/platform/atoms/rpc-lifecycle'
import { ApplicationClient } from '@/renderer/platform/lib/application-rpc'

import { updateStatusChangedAtom } from './updates-atoms'

/** The app update status follows the lifecycle stream and is re-read after every snapshot. */
export const updatesLifecycleHandler: AppLifecycleHandler = {
  onEvent: (registry, event) => {
    if (event._tag === 'UpdateChanged') registry.set(updateStatusChangedAtom, event.status)
  },
  resync: registry =>
    Effect.gen(function* () {
      const client = yield* ApplicationClient
      const updater = yield* Effect.result(client('updates:status', undefined))
      if (updater._tag === 'Success') registry.set(updateStatusChangedAtom, updater.success)
    }),
}
