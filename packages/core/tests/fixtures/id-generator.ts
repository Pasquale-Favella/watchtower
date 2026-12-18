import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'

import { IdGenerator } from '../../src/ports/id-generator.js'

/**
 * Deterministic identifiers: UUIDs and hex values count up from zero, and a derived key is the seed's characters
 * folded into 24 hex digits, so equal seeds give equal keys. Not collision-resistant; for tests only.
 */
export const IdGeneratorTest = (): Layer.Layer<IdGenerator> => {
  let counter = 0
  const next = () => (counter += 1)
  return Layer.succeed(
    IdGenerator,
    IdGenerator.of({
      randomUuid: Effect.sync(() => `00000000-0000-4000-8000-${next().toString(16).padStart(12, '0')}`),
      randomHex: bytes =>
        Effect.sync(() =>
          next()
            .toString(16)
            .padStart(bytes * 2, '0')
            .slice(-bytes * 2),
        ),
      derivedKey: seed =>
        Effect.sync(() => {
          const digits = Array.from({ length: 24 }, () => 0)
          for (let index = 0; index < seed.length; index++)
            digits[index % 24] = ((digits[index % 24] ?? 0) * 31 + seed.charCodeAt(index)) % 16
          return digits.map(digit => digit.toString(16)).join('')
        }),
    }),
  )
}
