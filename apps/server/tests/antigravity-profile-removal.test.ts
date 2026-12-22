import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { HarnessSettingsStore } from '@watchtower/core/ports/harness-settings'
import {
  antigravityProfileDirectory,
  antigravityProfileRemovalLayer,
} from '@watchtower/infrastructure/agent-harnesses/antigravity/profiles'
import {
  HarnessSetupActivity,
  harnessSetupActivityLayer,
} from '@watchtower/infrastructure/agent-harnesses/harness-auth/activity'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Queue from 'effect/Queue'
import { afterEach, beforeEach } from 'vitest'

import { harnessSettingsMemoryLayer } from '../src/harness-settings-store.js'

let userData: string
beforeEach(async () => {
  userData = await mkdtemp(join(process.cwd(), '.antigravity-profiles-'))
})
afterEach(async () => {
  await rm(userData, { recursive: true, force: true })
})

/** `removed` waits until a removed instance's profile cleanup has finished. */
function withInstances<A, E>(
  instances: Record<string, unknown>,
  program: (removed: Effect.Effect<string>) => Effect.Effect<A, E, HarnessSettingsStore | HarnessSetupActivity>,
) {
  return Effect.gen(function* () {
    const released = yield* Queue.unbounded<string>()
    // Profile removal holds the instance's sign-in slot until its files are gone.
    const activityLayer = Layer.effect(
      HarnessSetupActivity,
      Effect.map(Effect.service(HarnessSetupActivity), activity =>
        HarnessSetupActivity.of({
          ...activity,
          acquireAuth: instanceId => {
            const release = activity.acquireAuth(instanceId)
            return (
              release &&
              (() => {
                release()
                Queue.offerUnsafe(released, instanceId)
              })
            )
          },
        }),
      ),
    ).pipe(Layer.provide(harnessSetupActivityLayer))
    const layer = antigravityProfileRemovalLayer(userData).pipe(
      Layer.provideMerge(
        Layer.merge(activityLayer, harnessSettingsMemoryLayer(JSON.stringify({ version: 2, instances }))),
      ),
    )
    return yield* program(Queue.take(released)).pipe(Effect.provide(layer))
  })
}

describe('Antigravity profile removal', () => {
  const profileFile = (instanceId: string) =>
    Effect.promise(async () => {
      const directory = antigravityProfileDirectory(userData, instanceId)
      await mkdir(directory, { recursive: true })
      await writeFile(join(directory, 'token.json'), '{}')
      return directory
    })
  const gone = (path: string) =>
    Effect.promise(() =>
      stat(path).then(
        () => false,
        () => true,
      ),
    )

  it.effect('stops the sessions of a removed extra instance, then deletes its profile and nothing else', () =>
    Effect.gen(function* () {
      const work = yield* profileFile('agy_work')
      const other = yield* profileFile('agy_other')
      const stopped: string[] = []
      yield* withInstances(
        {
          agy_work: { driver: 'antigravity', enabled: true },
          agy_other: { driver: 'antigravity', enabled: true },
          codex_work: { driver: 'codex' },
        },
        removed =>
          Effect.scoped(
            Effect.gen(function* () {
              const store = yield* HarnessSettingsStore
              const activity = yield* HarnessSetupActivity
              yield* activity.trackSession(
                'agy_work',
                gone(work).pipe(Effect.map(deleted => stopped.push(deleted ? 'late' : 'stopped'))),
              )
              yield* store.apply({ _tag: 'remove', instanceId: 'codex_work' })
              yield* store.apply({ _tag: 'remove', instanceId: 'agy_work' })
              expect(yield* removed).toBe('agy_work')
            }),
          ),
      )
      expect(stopped).toEqual(['stopped'])
      expect(yield* gone(work)).toBe(true)
      expect(yield* gone(other)).toBe(false)
    }),
  )

  it.effect('deletes the profile when the default instance is reset', () =>
    Effect.gen(function* () {
      const profile = yield* profileFile('antigravity')
      yield* withInstances({ antigravity: { driver: 'antigravity', enabled: true } }, removed =>
        Effect.gen(function* () {
          yield* (yield* HarnessSettingsStore).apply({ _tag: 'remove', instanceId: 'antigravity' })
          expect(yield* removed).toBe('antigravity')
        }),
      )
      expect(yield* gone(profile)).toBe(true)
    }),
  )
})
