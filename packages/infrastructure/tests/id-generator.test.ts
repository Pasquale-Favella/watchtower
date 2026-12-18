import { createHash } from 'node:crypto'

import { IdGenerator } from '@watchtower/core/ports/id-generator'
import { IdGeneratorTest } from '@watchtower/core/testing/fixtures/id-generator'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Effect from 'effect/Effect'
import type * as Layer from 'effect/Layer'

import { IdGeneratorLive } from '../src/platform/id-generator-live.js'

const run = <A>(layer: Layer.Layer<IdGenerator>, program: (ids: IdGenerator['Service']) => Effect.Effect<A>) =>
  Effect.flatMap(IdGenerator, program).pipe(Effect.provide(layer))

describe('IdGeneratorLive', () => {
  it.effect('derives the same key as the persisted command-id scheme', () =>
    Effect.gen(function* () {
      const seed = 'run-1:send:client-1'
      const legacy = createHash('sha256').update(seed).digest('hex').slice(0, 24)
      expect(yield* run(IdGeneratorLive, ids => ids.derivedKey(seed))).toBe(legacy)
    }),
  )

  it.effect('returns v4 UUIDs and hex of the requested length', () =>
    Effect.gen(function* () {
      const [first, second, hex] = yield* run(IdGeneratorLive, ids =>
        Effect.all([ids.randomUuid, ids.randomUuid, ids.randomHex(4)]),
      )
      expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
      expect(second).not.toBe(first)
      expect(hex).toMatch(/^[0-9a-f]{8}$/)
    }),
  )
})

describe('IdGeneratorTest', () => {
  it.effect('is deterministic per layer instance', () =>
    Effect.gen(function* () {
      const values = (layer: Layer.Layer<IdGenerator>) =>
        run(layer, ids =>
          Effect.all([ids.randomUuid, ids.randomHex(4), ids.derivedKey('seed'), ids.derivedKey('seed')]),
        )
      const first = yield* values(IdGeneratorTest())
      expect(first).toEqual(yield* values(IdGeneratorTest()))
      expect(first[0]).toBe('00000000-0000-4000-8000-000000000001')
      expect(first[1]).toBe('00000002')
      expect(first[2]).toMatch(/^[0-9a-f]{24}$/)
      expect(first[2]).toBe(first[3])
    }),
  )
})
