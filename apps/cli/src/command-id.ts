import * as Crypto from 'effect/Crypto'
import * as Effect from 'effect/Effect'

/** The server answers a repeated id with the original receipt, so every new intent needs its own. */
export const newCommandId = Effect.flatMap(Crypto.Crypto, crypto => crypto.randomUUIDv4()).pipe(Effect.orDie)
