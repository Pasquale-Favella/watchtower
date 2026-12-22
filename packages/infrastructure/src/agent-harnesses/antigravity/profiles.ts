import { createHash } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { resolve } from 'node:path'

import type { HarnessInstanceId } from '@watchtower/shared/schemas/harness-drivers'
import * as Effect from 'effect/Effect'
import * as Schedule from 'effect/Schedule'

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
export const removeAntigravityProfile = Effect.fn('removeAntigravityProfile')(function* (
  userData: string,
  instanceId: HarnessInstanceId,
) {
  const activity = yield* HarnessSetupActivity
  const release = yield* Effect.suspend(() => {
    const acquired = activity.acquireAuth(instanceId, 'antigravity')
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
