import type { SideChatError, SideChatRecord } from '@watchtower/shared/schemas/workspace-side-chats'
import * as Context from 'effect/Context'
import type * as Effect from 'effect/Effect'

/** Durable side chat records, keyed by side chat id. */
export class SideChatPersistence extends Context.Service<
  SideChatPersistence,
  {
    readonly get: (id: string) => Effect.Effect<SideChatRecord | null, SideChatError>
    readonly put: (record: SideChatRecord) => Effect.Effect<void, SideChatError>
    readonly list: () => Effect.Effect<readonly SideChatRecord[], SideChatError>
    readonly remove: (id: string) => Effect.Effect<void, SideChatError>
  }
>()('watchtower/core/SideChatPersistence') {}
