import type { WorkspaceStore } from '@watchtower/core/ports/workspace-store'
import { chatActivityQuerySchema, chatActivitySchema } from '@watchtower/shared/schemas/orb-chats'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import * as SqlSchema from 'effect/sql/SqlSchema'

import { decodeInput, hiddenProject, storedData, type WorkspaceStoreContext } from './store-support.js'

const decodeQuery = decodeInput(chatActivityQuerySchema, 'Chat activity query is invalid')
const CHATS_MAX = 200

export function makeChatActivity({ sql, guard }: WorkspaceStoreContext) {
  const findActivity = SqlSchema.findAll({
    Request: Schema.Struct({ endedAfter: Schema.String, taskIds: Schema.fromJsonString(Schema.Array(Schema.String)) }),
    Result: chatActivitySchema,
    execute: ({ endedAfter, taskIds }) => sql`
      WITH live AS (
        SELECT r.id, r.task_id, r.status, r.submitted_at, i.conversation_id,
          ROW_NUMBER() OVER (
            PARTITION BY r.task_id
            ORDER BY r.status IN ('uncertain', 'recoveryRequired') DESC, r.submitted_at DESC, r.id DESC
          ) AS position
        FROM workspace_agent_run r JOIN workspace_dispatch_intent i ON i.run_id = r.id
        WHERE r.status IN ('queued', 'starting', 'running', 'awaitingInput', 'interruptRequested')
          OR (r.status IN ('uncertain', 'recoveryRequired') AND i.state NOT IN ('settled', 'failed'))
      ), delegating AS (
        SELECT parent_task_id AS task_id, parent_conversation_id AS conversation_id, MIN(created_at) AS since
        FROM workspace_delegation
        WHERE settled_at IS NULL AND parent_task_id NOT IN (SELECT task_id FROM live)
        GROUP BY parent_task_id
      ), last_run AS (
        SELECT r.task_id, i.conversation_id, r.status,
          COALESCE(json_extract(r.payload, '$.finishedAt'), r.submitted_at) AS since
        FROM workspace_agent_run r JOIN workspace_dispatch_intent i ON i.run_id = r.id
        WHERE r.rowid = (SELECT MAX(newer.rowid) FROM workspace_agent_run newer WHERE newer.task_id = r.task_id)
          AND r.task_id NOT IN (SELECT task_id FROM live)
          AND r.task_id NOT IN (SELECT task_id FROM delegating)
      ), activity AS (
        SELECT task_id, conversation_id,
          CASE
            WHEN status IN ('uncertain', 'recoveryRequired') THEN 'alert'
            WHEN status = 'awaitingInput' OR EXISTS (
              SELECT 1 FROM workspace_driver_request_state s WHERE s.run_id = live.id AND s.state = 'pending'
            ) THEN 'waiting'
            ELSE 'working'
          END AS state,
          CASE WHEN status IN ('uncertain', 'recoveryRequired', 'awaitingInput') THEN COALESCE((
            SELECT e.occurred_at FROM workspace_execution_event e WHERE e.run_id = live.id
            ORDER BY e.sequence DESC LIMIT 1
          ), submitted_at) ELSE submitted_at END AS since
        FROM live WHERE position = 1
        UNION ALL
        SELECT task_id, conversation_id, 'working', since FROM delegating
        UNION ALL
        SELECT task_id, conversation_id,
          CASE
            WHEN status NOT IN ('completed', 'failed') OR julianday(since) < julianday(${endedAfter}) THEN 'idle'
            WHEN status = 'failed' THEN 'failed'
            ELSE 'finished'
          END, since
        FROM last_run
      )
      SELECT a.task_id AS "taskId", a.conversation_id AS "conversationId", t.project_id AS "projectId",
        CASE WHEN COALESCE(json_extract(p.payload, '$.isScratch'), 0) = 0
          THEN COALESCE(json_extract(p.payload, '$.name'), '') END AS "projectName",
        COALESCE(json_extract(t.payload, '$.title'), '') AS title, a.state, a.since
      FROM activity a
      JOIN workspace_task t ON t.id = a.task_id
      JOIN workspace_project p ON p.id = t.project_id
      WHERE t.archived = 0 AND t.side_chat = 0 AND NOT ${hiddenProject(sql, sql`p.payload`)}
        AND (a.state <> 'idle' OR t.id IN (SELECT value FROM json_each(${taskIds})))
        AND (a.state IN ('waiting', 'alert') OR NOT EXISTS (
          SELECT 1 FROM workspace_delegation d WHERE d.child_task_id = t.id
        ))
      ORDER BY CASE a.state WHEN 'waiting' THEN 0 WHEN 'alert' THEN 0 WHEN 'idle' THEN 1 WHEN 'working' THEN 2 ELSE 3 END,
        julianday(a.since) DESC, t.id
      LIMIT ${CHATS_MAX}
    `,
  })

  const listChatActivity: WorkspaceStore['Service']['listChatActivity'] = input =>
    guard(Effect.flatMap(decodeQuery(input), query => storedData(findActivity(query))))

  return { listChatActivity }
}
