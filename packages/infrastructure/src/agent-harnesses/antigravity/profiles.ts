import { createHash } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { resolve } from 'node:path'

import type { HarnessInstanceId } from '@watchtower/shared/schemas/harness-drivers'
import * as Effect from 'effect/Effect'
import * as Schedule from 'effect/Schedule'

import { HarnessSetupActivity, withRelease } from '../harness-auth/activity.js'

/** The private profile of one Antigravity instance (ADR 0049): its sign-in, settings and history. */
export function antigravityProfileDirectory(userData: string, instanceId: HarnessInstanceId): string {
  return resolve(userData, 'harnesses', 'antigravity', createHash('sha256').update(instanceId).digest('hex'))
}

/** How long a removal waits for a running sign-in of the same instance to finish (its own limit is 300 seconds). */
const SIGN_IN_WAIT = { schedule: Schedule.spaced('1 second'), times: 310 }

/**
 * Deletes the profile of a removed or reset Antigravity instance. New sessions and sign-in are excluded for the
 * instance while its running sessions stop and the folder is deleted, so no process still uses it.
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
