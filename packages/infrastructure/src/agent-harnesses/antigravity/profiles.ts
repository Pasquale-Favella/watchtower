import { createHash } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { resolve } from 'node:path'

import { HarnessSettingsStore } from '@watchtower/core/ports/harness-settings'
import type { HarnessInstanceId } from '@watchtower/shared/schemas/harness-drivers'
import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Schedule from 'effect/Schedule'
import * as Stream from 'effect/Stream'

import { HarnessSetupActivity, withRelease } from '../harness-auth/activity.js'

export function antigravityProfileDirectory(userData: string, instanceId: HarnessInstanceId): string {
  return resolve(userData, 'harnesses', 'antigravity', createHash('sha256').update(instanceId).digest('hex'))
}

/** A running sign-in of the same instance has its own limit of 300 seconds. */
const SIGN_IN_WAIT = { schedule: Schedule.spaced('1 second'), times: 310 }

/**
 * New sessions and sign-in are excluded while running sessions stop and the folder is deleted, so no process still
 * uses it.
 */
const removeAntigravityProfile = Effect.fn('removeAntigravityProfile')(function* (
  userData: string,
  instanceId: HarnessInstanceId,
) {
  const activity = yield* HarnessSetupActivity
  const release = yield* Effect.suspend(() => {
    const acquired = activity.acquireAuth(instanceId)
    return acquired ? Effect.succeed(acquired) : Effect.fail('busy' as const)
  }).pipe(Effect.retry(SIGN_IN_WAIT))
  yield* withRelease(
    release,
    activity
      .stopSessions(instanceId)
      .pipe(
        Effect.andThen(
          Effect.tryPromise(() =>
            rm(antigravityProfileDirectory(userData, instanceId), { recursive: true, force: true }),
          ),
        ),
      ),
  )
})

export const antigravityProfileRemovalLayer = (userData: string) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const store = yield* HarnessSettingsStore
      if (!store.removals) return
      yield* store.removals.pipe(
        Stream.filter(removal => removal.instance?.driver === 'antigravity'),
        Stream.runForEach(removal =>
          removeAntigravityProfile(userData, removal.instanceId).pipe(
            Effect.catchCause(cause =>
              Effect.logWarning('Could not delete a removed Antigravity profile', Cause.pretty(cause)),
            ),
          ),
        ),
        Effect.forkScoped({ startImmediately: true }),
      )
    }),
  )
