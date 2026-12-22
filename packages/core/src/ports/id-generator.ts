import * as Context from 'effect/Context'
import type * as Effect from 'effect/Effect'

/** Random values come from a cryptographic source in production. */
export class IdGenerator extends Context.Service<
  IdGenerator,
  {
    readonly randomUuid: Effect.Effect<string>
    readonly randomHex: (bytes: number) => Effect.Effect<string>
    /**
     * The first 96 bits of the SHA-256 of `seed`, as lowercase hex. Persisted in command ids, so
     * the derivation must not change.
     */
    readonly derivedKey: (seed: string) => Effect.Effect<string>
  }
>()('watchtower/core/IdGenerator') {}
