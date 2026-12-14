import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import * as SqlClient from 'effect/sql/SqlClient'
import type { SqlError } from 'effect/sql/SqlError'
import * as SqlSchema from 'effect/sql/SqlSchema'

import type { ScanPricing } from '@/core/domain/pricing/scan-pricing.js'
import { LedgerIngest } from '@/core/ports/repository.js'
import { AppConfig } from '@/infrastructure/config/app-config.js'
import { captureScanPricing } from '@/infrastructure/pricing/models.js'
import { mapFileToLedgerRows, type PortInput } from '@/infrastructure/sqlite/port.js'
import type { PortResult } from '@/shared/schemas/ledger.js'

type SourceInput = ReturnType<typeof mapFileToLedgerRows>['source']
type RunResult = { changes: number | bigint; lastInsertRowid: number | bigint }

// `id` is the rowid alias (INTEGER PRIMARY KEY), so SQLite always stores an integer and the driver, which does not use
// safe integers, reads it as a number. A row that still fails this schema is a stored-data failure the port reports.
const sourceIdRow = Schema.Struct({ id: Schema.Number })
const sourceKey = Schema.Struct({ provider: Schema.String, envFingerprint: Schema.String, filePath: Schema.String })

export const LedgerIngestLive = Layer.effect(
  LedgerIngest,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const findSource = SqlSchema.findOneOption({
      Request: sourceKey,
      Result: sourceIdRow,
      execute: ({ provider, envFingerprint, filePath }) =>
        sql.unsafe('SELECT id FROM ledger_source WHERE provider = ? AND env_fingerprint = ? AND file_path = ?', [
          provider,
          envFingerprint,
          filePath,
        ]),
    })
    const findSourceId = Effect.fnUntraced(function* (provider: string, envFingerprint: string, filePath: string) {
      const row = yield* findSource({ provider, envFingerprint, filePath })
      return Option.isSome(row) ? row.value.id : null
    })

    const upsertSource = Effect.fnUntraced(function* (
      source: SourceInput,
      now: string,
      repoUrl?: string,
      project?: string,
    ) {
      const existing = yield* findSourceId(source.provider, source.envFingerprint, source.filePath)
      if (existing !== null) {
        yield* sql.unsafe(
          `
          UPDATE ledger_source SET
            fingerprint_dev = ?, fingerprint_ino = ?, fingerprint_mtime_ms = ?, fingerprint_size_bytes = ?,
            repo_url = CASE WHEN ? IS NOT NULL THEN ? ELSE repo_url END,
            project = CASE WHEN ? IS NOT NULL THEN ? ELSE project END,
            last_ported_at = ?
          WHERE id = ?
        `,
          [
            source.fingerprint.dev,
            source.fingerprint.ino,
            source.fingerprint.mtimeMs,
            source.fingerprint.sizeBytes,
            repoUrl ?? null,
            repoUrl ?? null,
            project ?? null,
            project ?? null,
            now,
            existing,
          ],
        )
        return existing
      }

      const result = (yield* sql.unsafe(
        `
        INSERT INTO ledger_source (
          provider, env_fingerprint, file_path, repo_url, project,
          fingerprint_dev, fingerprint_ino, fingerprint_mtime_ms, fingerprint_size_bytes, last_ported_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
        [
          source.provider,
          source.envFingerprint,
          source.filePath,
          repoUrl ?? null,
          project ?? null,
          source.fingerprint.dev,
          source.fingerprint.ino,
          source.fingerprint.mtimeMs,
          source.fingerprint.sizeBytes,
          now,
        ],
      ).raw) as unknown as RunResult
      return Number(result.lastInsertRowid)
    })

    const deleteSourceRows = Effect.fnUntraced(function* (sourceId: number) {
      yield* sql.unsafe('DELETE FROM ledger_call WHERE source_id = ?', [sourceId])
      yield* sql.unsafe('DELETE FROM ledger_turn WHERE source_id = ?', [sourceId])
      yield* sql.unsafe('DELETE FROM ledger_session WHERE source_id = ?', [sourceId])
    })

    const deleteSource = Effect.fn('LedgerIngest.deleteSource')(function* (
      provider: string,
      envFingerprint: string,
      filePath: string,
    ): Effect.fn.Return<void, SqlError | Schema.SchemaError> {
      const sourceId = yield* findSourceId(provider, envFingerprint, filePath)
      if (sourceId === null) return
      return yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* deleteSourceRows(sourceId)
          yield* sql.unsafe('DELETE FROM ledger_source WHERE id = ?', [sourceId])
        }),
      )
    })

    const insertSessions = Effect.fnUntraced(function* (
      sourceId: number,
      session: ReturnType<typeof mapFileToLedgerRows>['session'],
    ) {
      const result = (yield* sql.unsafe(
        `
        INSERT OR IGNORE INTO ledger_session (
          source_id, session_id, project, project_path, working_directory, canonical_project, canonical_cwd,
          agent_type, title, pr_links_json, is_sidechain, parent_session_id, agent_spawn_links_json, mcp_inventory_json,
          ambiguous_spawn_agent_ids_json, ever_had_branch
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
        [
          sourceId,
          session.sessionId,
          session.project,
          session.projectPath,
          session.workingDirectory,
          session.canonicalProject,
          session.canonicalCwd,
          session.agentType,
          session.title,
          JSON.stringify(session.prLinks),
          session.isSidechain ? 1 : 0,
          session.parentSessionId,
          JSON.stringify(session.agentSpawnLinks),
          JSON.stringify(session.mcpInventory),
          JSON.stringify(session.ambiguousSpawnAgentIds),
          session.everHadBranch ? 1 : 0,
        ],
      ).raw) as unknown as RunResult
      return Number(result.changes)
    })

    const insertTurns = Effect.fnUntraced(function* (
      sourceId: number,
      turns: ReturnType<typeof mapFileToLedgerRows>['turns'],
    ) {
      let inserted = 0
      for (const turn of turns) {
        const result = (yield* sql.unsafe(
          `
          INSERT OR IGNORE INTO ledger_turn (
            source_id, session_id, turn_index, timestamp, user_message, git_branch, pr_refs_json,
            spawn_tool_use_ids_json, category, sub_category, retries, has_edits
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `,
          [
            sourceId,
            turn.sessionId,
            turn.turnIndex,
            turn.timestamp,
            turn.userMessage,
            turn.gitBranch,
            JSON.stringify(turn.prRefs),
            JSON.stringify(turn.spawnToolUseIds),
            turn.category,
            turn.subCategory,
            turn.retries,
            turn.hasEdits ? 1 : 0,
          ],
        ).raw) as unknown as RunResult
        inserted += Number(result.changes)
      }
      return inserted
    })

    const insertCalls = Effect.fnUntraced(function* (
      sourceId: number,
      calls: ReturnType<typeof mapFileToLedgerRows>['calls'],
    ) {
      let inserted = 0
      for (const call of calls) {
        const result = (yield* sql.unsafe(
          `
          INSERT OR IGNORE INTO ledger_call (
            source_id, session_id, turn_index, call_index, dedup_key, provider, model, timestamp, speed,
            project, project_path, working_directory, base_cost_usd, is_estimated, savings_usd, savings_baseline_model,
            input_tokens, output_tokens, cache_creation_input_tokens, cache_read_input_tokens, cached_input_tokens,
            reasoning_tokens, web_search_requests, cache_creation_one_hour_tokens, agent_type,
            tools_json, mcp_tools_json, skills_json, subagent_types_json, bash_commands_json,
            tool_sequence_json,
            loc_added, loc_removed, interrupted, user_modified, tool_errors, edit_failed
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `,
          [
            sourceId,
            call.sessionId,
            call.turnIndex,
            call.callIndex,
            call.dedupKey,
            call.provider,
            call.model,
            call.timestamp,
            call.speed,
            call.project,
            call.projectPath,
            call.workingDirectory,
            call.baseCostUSD,
            call.isEstimated ? 1 : 0,
            call.savingsUSD,
            call.savingsBaselineModel,
            call.inputTokens,
            call.outputTokens,
            call.cacheCreationInputTokens,
            call.cacheReadInputTokens,
            call.cachedInputTokens,
            call.reasoningTokens,
            call.webSearchRequests,
            call.cacheCreationOneHourTokens,
            call.agentType,
            JSON.stringify(call.tools),
            JSON.stringify(call.mcpTools),
            JSON.stringify(call.skills),
            JSON.stringify(call.subagentTypes),
            JSON.stringify(call.bashCommands),
            JSON.stringify(call.toolSequence),
            call.locAdded,
            call.locRemoved,
            call.interrupted ? 1 : 0,
            call.userModified ? 1 : 0,
            call.toolErrors,
            call.editFailed,
          ],
        ).raw) as unknown as RunResult
        inserted += Number(result.changes)
      }
      return inserted
    })

    const clear = Effect.fn('LedgerIngest.clear')(function* (): Effect.fn.Return<void, SqlError> {
      return yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* sql.unsafe('DELETE FROM ledger_call')
          yield* sql.unsafe('DELETE FROM ledger_turn')
          yield* sql.unsafe('DELETE FROM ledger_session')
          yield* sql.unsafe('DELETE FROM ledger_source')
        }),
      )
    })

    const portIn = Effect.fn('LedgerIngest.portIn')(function* (
      input: PortInput,
      pricing?: ScanPricing,
    ): Effect.fn.Return<PortResult, SqlError | Schema.SchemaError> {
      const { provider, envFingerprint, filePath, verdict, cachedFile, repoUrl, durable } = input

      if (verdict === 'unchanged') {
        const sourceId = yield* findSourceId(provider, envFingerprint, filePath)
        if (sourceId !== null || cachedFile.failed) {
          return { verdict, sourceId, inserted: { sessions: 0, turns: 0, calls: 0 } }
        }
      }

      // A caller without the scan's capture prices with the caller's AppConfig, which gates the unpriced notice.
      const config = yield* Effect.serviceOption(AppConfig)
      const mapped = mapFileToLedgerRows(
        input,
        pricing ?? captureScanPricing(Option.getOrUndefined(Option.map(config, ({ paths }) => paths))),
      )
      const now = DateTime.formatIso(yield* DateTime.now)

      return yield* sql.withTransaction(
        Effect.gen(function* () {
          const sourceId = yield* upsertSource(mapped.source, now, repoUrl, input.project)
          if (verdict === 'modified' && !durable) yield* deleteSourceRows(sourceId)
          const inserted = {
            sessions: yield* insertSessions(sourceId, mapped.session),
            turns: yield* insertTurns(sourceId, mapped.turns),
            calls: yield* insertCalls(sourceId, mapped.calls),
          }
          return { verdict, sourceId, inserted }
        }),
      )
    })
    return LedgerIngest.of({ portIn, deleteSource, clear })
  }),
)
