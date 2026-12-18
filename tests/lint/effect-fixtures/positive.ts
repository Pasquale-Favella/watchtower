import { it } from '@effect/vitest'
import { Effect } from 'effect'

export const retained = Effect.succeed(1)

it.effect('runs an Effect value', () => Effect.succeed(1))
