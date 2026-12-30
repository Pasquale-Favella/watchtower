import { projectIdSchema, taskIdSchema } from '@watchtower/shared/schemas/workspace'
import {
  NO_PROJECT_LABEL,
  WORKSPACE_CHAT_SEARCH_LIMIT,
  type WorkspaceChatMatch,
  workspaceChatMatchSchema,
  type workspaceChatSearchSchema,
} from '@watchtower/shared/schemas/workspace-chat-search'
import { scoreSearchWords } from '@watchtower/shared/search-ranking'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import * as SqlSchema from 'effect/sql/SqlSchema'

import type { WorkspaceStoreContext } from './store-support.js'

const decodeChatMatches = Schema.decodeEffect(Schema.Array(workspaceChatMatchSchema))

const rowSchema = Schema.Struct({
  taskId: taskIdSchema,
  projectId: projectIdSchema,
  projectName: Schema.NullOr(Schema.String),
  title: Schema.String,
  activityAt: Schema.String,
})

export function makeChatSearch(ctx: WorkspaceStoreContext) {
  const { sql } = ctx

  const task = sql`CASE WHEN json_valid(t.payload) THEN t.payload END`
  const project = sql`CASE WHEN json_valid(p.payload) THEN p.payload END`

  /** Newest activity first. A damaged row is left out, so it cannot fail the search for every Project. */
  const findChats = SqlSchema.findAll({
    Request: Schema.Void,
    Result: rowSchema,
    execute: () => sql`
      SELECT t.id AS "taskId", t.project_id AS "projectId",
        CASE WHEN COALESCE(json_extract(${project}, '$.isScratch'), 0) = 1 THEN NULL
          ELSE json_extract(${project}, '$.name') END AS "projectName",
        json_extract(${task}, '$.title') AS title,
        MAX(
          COALESCE(json_extract(${task}, '$.updatedAt'), ''),
          COALESCE((SELECT MAX(e.occurred_at) FROM workspace_execution_event e WHERE e.task_id = t.id), '')
        ) AS "activityAt"
      FROM workspace_task t
      JOIN workspace_project p ON p.id = t.project_id
      WHERE t.archived = 0 AND t.side_chat = 0
        AND json_type(${task}, '$.title') = 'text'
        AND json_type(${project}, '$.name') = 'text'
        AND json_extract(${project}, '$.archivedAt') IS NULL
        AND COALESCE(json_extract(${project}, '$.isCoach'), 0) = 0
        AND NOT EXISTS (SELECT 1 FROM workspace_delegation d WHERE d.child_task_id = t.id)
      ORDER BY "activityAt" DESC, t.id ASC
    `,
  })

  /** Ranked inside the storage worker so only the best matches cross its RPC boundary. */
  const searchChats = Effect.fn('WorkspaceStore.searchChats')(function* (
    request: Schema.Schema.Type<typeof workspaceChatSearchSchema>,
  ) {
    const rows = yield* findChats(undefined)
    const ranked: Array<{ readonly row: WorkspaceChatMatch; readonly score: number }> = []
    for (const row of rows) {
      const score = scoreSearchWords([row.title, row.projectName ?? NO_PROJECT_LABEL], request.query)
      if (score !== null) ranked.push({ row, score })
    }
    // The sort is stable, so equal matches stay in activity order.
    ranked.sort((left, right) => left.score - right.score)
    return yield* decodeChatMatches(ranked.slice(0, WORKSPACE_CHAT_SEARCH_LIMIT).map(({ row }) => row))
  })

  return { searchChats }
}
