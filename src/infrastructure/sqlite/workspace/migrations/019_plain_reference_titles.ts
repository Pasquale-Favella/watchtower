import * as Effect from 'effect/Effect'
import * as SqlClient from 'effect/sql/SqlClient'

import type { SqliteMigration } from '@/infrastructure/sqlite/sqlite-migrations.js'
import { repairCutTitle } from '@/shared/lib/task-title.js'

export const migration: SqliteMigration = {
  version: 19,
  name: 'plain_reference_titles',
  // Titles were cut from the first prompt line, which could stop in the middle of a reference link. Titles now show a
  // reference by its label; existing ones are repaired once. A delegation cut its title at 80 characters, so anything
  // that long may have been cut.
  up: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    for (const table of ['workspace_task', 'workspace_conversation', 'workspace_delegation'] as const) {
      const rows = (yield* sql.unsafe(
        `SELECT id, json_extract(payload, '$.title') AS title FROM ${table} WHERE json_extract(payload, '$.title') LIKE '%[%'`,
      )) as ReadonlyArray<{ readonly id: string; readonly title: string | null }>
      for (const row of rows) {
        if (!row.title) continue
        const repaired = repairCutTitle(row.title, 80)
        if (repaired && repaired !== row.title)
          yield* sql.unsafe(`UPDATE ${table} SET payload = json_set(payload, '$.title', ?) WHERE id = ?`, [
            repaired,
            row.id,
          ])
      }
    }
  }),
}
