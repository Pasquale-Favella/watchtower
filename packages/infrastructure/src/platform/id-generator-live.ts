import { createHash, randomBytes, randomUUID } from 'node:crypto'

import { IdGenerator } from '@watchtower/core/ports/id-generator'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'

/** Node's cryptographic random source and SHA-256. */
export const IdGeneratorLive: Layer.Layer<IdGenerator> = Layer.succeed(
  IdGenerator,
  IdGenerator.of({
    randomUuid: Effect.sync(() => randomUUID()),
    randomHex: bytes => Effect.sync(() => randomBytes(bytes).toString('hex')),
    derivedKey: seed => Effect.sync(() => createHash('sha256').update(seed).digest('hex').slice(0, 24)),
  }),
)
