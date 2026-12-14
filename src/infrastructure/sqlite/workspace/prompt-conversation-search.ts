import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import * as SqlSchema from 'effect/sql/SqlSchema'

import type { WorkspaceStoreContext } from '@/infrastructure/sqlite/workspace/store-support.js'
import {
  promptConversationMatchesSchema,
  type promptConversationSearchSchema,
} from '@/shared/schemas/prompt-context.js'
import { conversationIdSchema, taskIdSchema } from '@/shared/schemas/workspace.js'
import { normalizeSearchQuery, scorePromptCommandMatch } from '@/shared/search-ranking.js'

const decodeEffectPromptConversationMatches = Schema.decodeEffect(promptConversationMatchesSchema)

const rowSchema = Schema.Struct({
  conversationId: conversationIdSchema,
  taskId: taskIdSchema,
  title: Schema.String,
  updatedAt: Schema.String,
})

export function makePromptConversationSearch(ctx: WorkspaceStoreContext) {
  const { sql } = ctx

  /** The visible top-level Conversations other than the excluded one, with their display title. */
  const findCandidates = SqlSchema.findAll({
    Request: Schema.String,
    Result: rowSchema,
    execute: excludeConversationId => sql`
      SELECT c.id AS "conversationId", c.task_id AS "taskId",
        COALESCE(NULLIF(json_extract(c.payload, '$.title'), ''), json_extract(t.payload, '$.title')) AS title,
        COALESCE(json_extract(c.payload, '$.updatedAt'), json_extract(t.payload, '$.updatedAt')) AS "updatedAt"
      FROM workspace_conversation c
      JOIN workspace_task t ON t.id = c.task_id
      JOIN workspace_project p ON p.id = t.project_id
      WHERE t.archived = 0 AND json_extract(p.payload, '$.archivedAt') IS NULL
        AND COALESCE(json_extract(p.payload, '$.isCoach'), 0) = 0
        AND t.side_chat = 0
        AND NOT EXISTS (SELECT 1 FROM workspace_delegation d WHERE d.child_task_id = t.id)
        AND c.id != ${excludeConversationId}
    `,
  })

  /** Rank titles inside the storage worker; only the best eight identities cross its RPC boundary. */
  const searchPromptConversations = Effect.fn('WorkspaceStore.searchPromptConversations')(function* (
    request: Schema.Schema.Type<typeof promptConversationSearchSchema>,
  ) {
    const rows = yield* findCandidates(request.excludeConversationId ?? '')
    const needle = normalizeSearchQuery(request.query)
    const ranked: Array<{ readonly row: Schema.Schema.Type<typeof rowSchema>; readonly score: number }> = []
    for (const row of rows) {
      const score = needle ? scorePromptCommandMatch(row.title, undefined, needle) : 0
      if (score === null) continue
      ranked.push({ row, score })
      ranked.sort(
        (a, b) =>
          a.score - b.score ||
          b.row.updatedAt.localeCompare(a.row.updatedAt) ||
          a.row.conversationId.localeCompare(b.row.conversationId),
      )
      if (ranked.length > 8) ranked.pop()
    }
    return yield* decodeEffectPromptConversationMatches(
      ranked.map(({ row }) => ({
        conversationId: row.conversationId,
        taskId: row.taskId,
        title: row.title.slice(0, 512),
      })),
    )
  })

  return { searchPromptConversations }
}

export type PromptConversationSearch = ReturnType<typeof makePromptConversationSearch>
