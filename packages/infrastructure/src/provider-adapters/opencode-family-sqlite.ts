import type { ScanPricing } from '@watchtower/core/domain/pricing/scan-pricing'
import { catchUnlessScanAborted } from '@watchtower/core/ingestion/reconciliation/scan-control'
import * as Effect from 'effect/Effect'
import * as Result from 'effect/Result'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { readdir } from 'fs/promises'
import { join } from 'path'

import { type AppConfig, resolveAppPaths } from '../config/app-config.js'
import { type AppPaths, overrideFor } from '../config/environment.js'
import { fileErrorCode, reportProviderIssue } from '../ingestion/file-errors.js'
import { scanIo } from '../ingestion/scan-io.js'
import { blobToText, isSqliteAvailable, isSqliteBusyError, type SqliteDatabase } from '../ingestion/sqlite.js'
import { captureScanPricing } from '../pricing/models.js'
import { makeProviderSqlite, tableIsReadable, toError } from './provider-sqlite.js'
import {
  buildAssistantCallResult,
  decodeMessageRole,
  decodeMessageValue,
  decodeOpenCodeJson,
  decodePartValue,
  decodeV2ModelReferenceValue,
  type MessageData,
  parseTimestamp,
  type PartData,
  sanitize,
} from './session-message.js'
import type { ParsedProviderCall, ProviderScanContext, SessionParser, SessionSource } from './types.js'

// Reads only the OpenCode family's schema: the tool itself and forks that write the same tables. Each provider
// declares which schema generations it may be read as, so OpenCode's migrations cannot affect a fork (ADR 0006).
// Statements that name a table are literals inside a generation and never interpolated: descriptors are exported,
// so a table name could come from anywhere.

type MessageRow = {
  session_id: string
  id: string
  time_created: number
  data: Uint8Array | string
  // Set by the 2.x normalizer, which has already decoded this row.
  decodedData?: MessageData
  // The 2.x normalizer could not decode the fields it needs.
  decodedFailure?: boolean
}

// After the `session_part` migration an assistant row keeps `content: []` and its parts arrive as `V2PartRow`s;
// before it, content is inline in `data`.
export type V2MessageRow = {
  session_id: string
  id: string
  type: string
  seq: number
  time_created: number
  data: Uint8Array | string
}

// From OpenCode migration `20261029002625_session_part`. `type` is authoritative over any type inside `data`.
export type V2PartRow = {
  message_id: string
  type: string
  data: Uint8Array | string
}

// Text columns are read as BLOB: node:sqlite aborts the process on invalid UTF-8.
export type SessionRow = {
  id: string
  directory: Uint8Array | string | null
  title: Uint8Array | string | null
  time_created: number
}

type SessionTokenRow = {
  cost?: number
  tokens_input?: number
  tokens_output?: number
  tokens_reasoning?: number
  tokens_cache_read?: number
  tokens_cache_write?: number
  model_id?: string
}

const sqliteTextSchema = Schema.Union([Schema.String, Schema.Uint8Array])
const nullableSqliteTextSchema = Schema.NullOr(sqliteTextSchema)
const sessionRowSchema = Schema.Struct({
  id: Schema.String,
  directory: nullableSqliteTextSchema,
  title: nullableSqliteTextSchema,
  time_created: Schema.Finite,
})
const legacyMessageRowSchema = Schema.Struct({
  session_id: Schema.String,
  id: Schema.String,
  time_created: Schema.Finite,
  data: sqliteTextSchema,
})
const partRowSchema = Schema.Struct({ message_id: Schema.String, data: sqliteTextSchema })
const v2PartRowSchema = Schema.Struct({ message_id: Schema.String, type: Schema.String, data: sqliteTextSchema })
const v2MessageRowSchema = Schema.Struct({
  session_id: Schema.String,
  id: Schema.String,
  type: Schema.String,
  seq: Schema.Finite,
  time_created: Schema.Finite,
  data: sqliteTextSchema,
})
const objectSchema = Schema.Record(Schema.String, Schema.Unknown)
const decodeSessionRow = Schema.decodeUnknownResult(sessionRowSchema)
const decodeLegacyMessageRow = Schema.decodeUnknownResult(legacyMessageRowSchema)
const decodePartRow = Schema.decodeUnknownResult(partRowSchema)
const decodeV2MessageRow = Schema.decodeUnknownResult(v2MessageRowSchema)
const decodeV2PartRow = Schema.decodeUnknownResult(v2PartRowSchema)
const decodeObject = Schema.decodeUnknownResult(objectSchema)
const decodeNumericCost = Schema.decodeUnknownResult(Schema.Number)

// The session row's own totals, used only when its messages yield nothing.
export type SessionTotals = {
  cost: number
  input: number
  output: number
  reasoning: number
  cacheRead: number
  cacheWrite: number
  model: string | undefined
}

export type NormalizedMessages = {
  messages: MessageRow[]
  partsByMsg: Map<string, PartData[]>
  // For the verbose "yielded 0 calls" notice only.
  partRowCount: number
}

// One schema generation of the family. Every statement that names one of its tables lives here; the table name
// fields are only for logs and tests.
export type SqliteGeneration = {
  label: string
  sessionTable: string
  messageTable: string
  // `null` when the generation can be read without a part table.
  partTable: string | null
  normalizeMessages: (db: SqliteDatabase, sessionId: string) => NormalizedMessages
  // `null` when there are none or the read failed: this is only a fallback.
  readSessionTotals: (db: SqliteDatabase, sessionId: string) => SessionTotals | null
  // `undefined` when the schema has no `directory` column: the session loses its project, not its history.
  readSessionDirectory: (db: SqliteDatabase, sessionId: string) => string | undefined
  // Checked per session: one that never migrated is read where its rows live.
  hasSession: (db: SqliteDatabase, sessionId: string) => boolean
  projectSessions: (db: SqliteDatabase) => SessionRow[]
  // In declaration order; empty means the generation is available.
  missingTables: (db: SqliteDatabase) => string[]
}

// A generation missing any table is not available: half a migration would read as no messages.
function availableGenerations(db: SqliteDatabase, generations: readonly SqliteGeneration[]): SqliteGeneration[] {
  return generations.filter(g => g.missingTables(db).length === 0)
}

// The first declared generation that is readable. A busy database throws, so it is not recorded as an empty period.
export function detectGeneration(
  db: SqliteDatabase,
  generations: readonly SqliteGeneration[],
): SqliteGeneration | null {
  return availableGenerations(db, generations)[0] ?? null
}

// Chosen per session, not per database: a session that never migrated exists only in the older tables. An unknown
// id uses the preferred generation.
function generationForSession(
  db: SqliteDatabase,
  sessionId: string,
  available: readonly SqliteGeneration[],
): SqliteGeneration {
  for (const generation of available) {
    if (generation.hasSession(db, sessionId)) return generation
  }
  return available[0]!
}

function missingTables(db: SqliteDatabase, generations: readonly SqliteGeneration[]): string[] {
  const missing: string[] = []
  for (const generation of generations) {
    for (const table of generation.missingTables(db)) {
      if (!missing.includes(table)) missing.push(table)
    }
  }
  return missing
}

const warnedSchemas = new Map<string, Set<string>>()

function warnUnrecognizedSchemaOnce(providerLabel: string, missing: string[]): void {
  const providerSet = warnedSchemas.get(providerLabel) ?? new Set()
  const key = missing.slice().sort().join(',')
  if (providerSet.has(key)) return
  providerSet.add(key)
  warnedSchemas.set(providerLabel, providerSet)
  reportProviderIssue(providerLabel, 'schema-drift')
}

export type SqliteProviderConfig = {
  providerName: string
  displayName: string
  dbDir: string
  dbFilePrefix: string
  // Most preferred first. The reader never assumes a generation that is not declared here.
  generations: readonly SqliteGeneration[]
}

const LEGACY_MESSAGES_SQL = `WITH RECURSIVE session_tree(id) AS (
            SELECT id FROM session WHERE id = ?
            UNION
            SELECT child.id
            FROM session child
            JOIN session_tree parent ON child.parent_id = parent.id
            WHERE child.time_archived IS NULL
          )
          SELECT session_id, id, time_created, CAST(data AS BLOB) AS data
          FROM message
          WHERE session_id IN (SELECT id FROM session_tree)
          ORDER BY time_created ASC, id ASC`

const LEGACY_PARTS_SQL = `WITH RECURSIVE session_tree(id) AS (
            SELECT id FROM session WHERE id = ?
            UNION
            SELECT child.id
            FROM session child
            JOIN session_tree parent ON child.parent_id = parent.id
            WHERE child.time_archived IS NULL
          )
          SELECT message_id, CAST(data AS BLOB) AS data
          FROM part
          WHERE session_id IN (SELECT id FROM session_tree)
          ORDER BY message_id, id`

const LEGACY_SESSION_TOTALS_SQL = `SELECT cost, tokens_input, tokens_output, tokens_reasoning, tokens_cache_read, tokens_cache_write, model_id FROM session WHERE id = ?`

const LEGACY_SESSION_DIR_SQL = `SELECT CAST(directory AS BLOB) AS directory FROM session WHERE id = ?`

const LEGACY_HAS_SESSION_SQL = `SELECT id FROM session WHERE id = ?`

const LEGACY_PROJECTION_SQL = `SELECT id, CAST(directory AS BLOB) AS directory, CAST(title AS BLOB) AS title, time_created FROM session WHERE time_archived IS NULL AND parent_id IS NULL ORDER BY time_created DESC`

// `time_created` is not unique across a forked session tree, so `session_id` and `seq` make the order stable.
// Archived children are excluded, as in the 1.x walk, or their tokens would be over-counted.
const V2_MESSAGES_SQL = `WITH RECURSIVE session_tree(id) AS (
            SELECT id FROM session_v2 WHERE id = ?
            UNION
            SELECT child.id
            FROM session_v2 child
            JOIN session_tree parent ON child.parent_id = parent.id
            WHERE child.time_archived IS NULL
          )
          SELECT session_id, id, type, seq, time_created, CAST(data AS BLOB) AS data
          FROM session_message
          WHERE session_id IN (SELECT id FROM session_tree)
          ORDER BY time_created ASC, session_id ASC, seq ASC`

// Ordered by message and `ordinal`, as OpenCode rebuilds the content.
const V2_PARTS_SQL = `WITH RECURSIVE session_tree(id) AS (
            SELECT id FROM session_v2 WHERE id = ?
            UNION
            SELECT child.id
            FROM session_v2 child
            JOIN session_tree parent ON child.parent_id = parent.id
            WHERE child.time_archived IS NULL
          )
          SELECT message_id, type, CAST(data AS BLOB) AS data
          FROM session_part
          WHERE session_id IN (SELECT id FROM session_tree)
          ORDER BY message_id ASC, ordinal ASC`

const V2_PART_TABLE_PROBE_SQL = 'SELECT 1 AS one FROM session_part LIMIT 1'

const V2_SESSION_TOTALS_SQL = `SELECT cost, tokens_input, tokens_output, tokens_reasoning, tokens_cache_read, tokens_cache_write, model_id FROM session_v2 WHERE id = ?`

const V2_SESSION_DIR_SQL = `SELECT CAST(directory AS BLOB) AS directory FROM session_v2 WHERE id = ?`

const V2_HAS_SESSION_SQL = `SELECT id FROM session_v2 WHERE id = ?`

const V2_PROJECTION_SQL = `SELECT id, CAST(directory AS BLOB) AS directory, CAST(title AS BLOB) AS title, time_created FROM session_v2 WHERE time_archived IS NULL AND parent_id IS NULL ORDER BY time_created DESC`

function decodeRecord(value: unknown): Record<string, unknown> | null {
  const decoded = decodeObject(value)
  return Result.isSuccess(decoded) ? decoded.success : null
}

// Drops rows that are not model calls (`idle`, `synthetic`, `system`, `*-switched`). Keeps `compaction`, a real
// completion with its own cost and tokens.
// `partRows` must be ordered by message and ordinal. Inline content follows them, because an older build may still
// write inline after the migration.
export function v2RowsToLegacyShape(
  rows: readonly V2MessageRow[],
  partRows: readonly V2PartRow[] = [],
): {
  messages: MessageRow[]
  partsByMsg: Map<string, PartData[]>
} {
  const messages: MessageRow[] = []
  const partsByMsg = new Map<string, PartData[]>()
  const storedContent = groupPartRowContent(partRows)

  for (const row of rows) {
    const decodedPayload = decodeOpenCodeJson(blobToText(row.data))
    if (Result.isFailure(decodedPayload)) continue
    const payload = decodeRecord(decodedPayload.success)
    if (payload === null) continue

    const base = { session_id: row.session_id, id: row.id, time_created: row.time_created }

    if (row.type === 'user') {
      messages.push({ ...base, data: JSON.stringify({ role: 'user' }), decodedData: { role: 'user' } })
      const text = payload['text']
      if (typeof text === 'string' && text.length > 0) {
        partsByMsg.set(row.id, [{ type: 'text', text }])
      }
      continue
    }

    if (row.type !== 'assistant' && row.type !== 'compaction') continue

    const rawData: Record<string, unknown> = { role: 'assistant' }

    // 2.x nests the model as `{ id, providerID }`. Rebuilt as `providerID/id`, because pricing tries the prefixed
    // id first.
    const model = payload['model']
    const modelRef = decodeV2ModelReferenceValue(model)
    if (Result.isFailure(modelRef)) rawData['modelID'] = model
    if (Result.isSuccess(modelRef) && modelRef.success) {
      const providerID = modelRef.success.providerID
      const modelID = modelRef.success.id
      if (typeof providerID === 'string' && providerID.length > 0) rawData['providerID'] = providerID
      if (
        typeof providerID === 'string' &&
        providerID.length > 0 &&
        typeof modelID === 'string' &&
        modelID.length > 0
      ) {
        rawData['modelID'] = `${providerID}/${modelID}`
      }
    }

    const cost = decodeNumericCost(payload['cost'])
    if (Result.isSuccess(cost)) rawData['cost'] = cost.success
    rawData['tokens'] = payload['tokens']
    const decodedData = decodeMessageValue(rawData, 'assistant')
    // `decodedData` spares the parser a second validation of the same row.
    messages.push({
      ...base,
      data: JSON.stringify(rawData),
      ...(Result.isSuccess(decodedData) ? { decodedData: decodedData.success } : {}),
      ...(Result.isFailure(decodedData) ? { decodedFailure: true } : {}),
    })

    const inline = payload['content']
    const inlineContent: readonly unknown[] = Array.isArray(inline) ? inline : []
    const stored = row.type === 'assistant' ? storedContent.get(row.id) : undefined
    const parts = contentToParts(stored ? [...stored, ...inlineContent] : inlineContent)
    if (parts.length > 0) partsByMsg.set(row.id, parts)
  }

  return { messages, partsByMsg }
}

// The row's `type` wins over any type inside `data`, as in OpenCode. A corrupt part is skipped, not the session.
function groupPartRowContent(partRows: readonly V2PartRow[]): Map<string, unknown[]> {
  const grouped = new Map<string, unknown[]>()
  for (const partRow of partRows) {
    const decodedData = decodeOpenCodeJson(blobToText(partRow.data))
    if (Result.isFailure(decodedData)) continue
    const record = decodeRecord(decodedData.success)
    if (record === null) continue
    const list = grouped.get(partRow.message_id) ?? []
    list.push({ ...record, type: partRow.type })
    grouped.set(partRow.message_id, list)
  }
  return grouped
}

function contentToParts(content: readonly unknown[]): PartData[] {
  const parts: PartData[] = []
  for (const element of content) {
    const contentRecord = decodeRecord(element)
    if (!contentRecord) continue
    const type = contentRecord['type']
    const candidate =
      type === 'tool'
        ? { type, tool: contentRecord['name'], state: contentRecord['state'] }
        : { type, text: contentRecord['text'] }
    const decodedPart = decodePartValue(candidate)
    if (
      Result.isSuccess(decodedPart) &&
      (decodedPart.success.type === 'text' ||
        decodedPart.success.type === 'reasoning' ||
        decodedPart.success.type === 'tool')
    ) {
      if (decodedPart.success.type === 'tool' || (decodedPart.success.text && decodedPart.success.text.length > 0)) {
        parts.push(
          decodedPart.success.type === 'tool'
            ? { ...decodedPart.success, state: { input: decodedPart.success.state?.input ?? {} } }
            : decodedPart.success,
        )
      }
    }
  }
  return parts
}

// Forks declare this generation too, so do not adapt it to a single tool.
export const OPENCODE_FAMILY_1X: SqliteGeneration = {
  label: '1.x',
  sessionTable: 'session',
  messageTable: 'message',
  partTable: 'part',
  normalizeMessages(db, sessionId) {
    const messages = db.query(LEGACY_MESSAGES_SQL, [sessionId]).flatMap(raw => {
      const decoded = decodeLegacyMessageRow(raw)
      return Result.isSuccess(decoded) ? [decoded.success] : []
    })
    const rawParts = db.query(LEGACY_PARTS_SQL, [sessionId])
    const partsByMsg = new Map<string, PartData[]>()
    for (const raw of rawParts) {
      const decodedPart = decodePartRow(raw)
      if (Result.isFailure(decodedPart)) continue
      const part = decodedPart.success
      try {
        const decodedData = decodeOpenCodeJson(blobToText(part.data))
        if (Result.isFailure(decodedData)) continue
        const decodedPart = decodePartValue(decodedData.success)
        if (Result.isFailure(decodedPart)) continue
        const parsed = decodedPart.success
        const list = partsByMsg.get(part.message_id) ?? []
        list.push(parsed)
        partsByMsg.set(part.message_id, list)
      } catch {
        // corrupt part data
      }
    }
    return { messages, partsByMsg, partRowCount: rawParts.length }
  },
  // A schema without these columns yields `null`. A busy database throws, so it does not pass for a session without
  // totals.
  readSessionTotals(db, sessionId) {
    try {
      const rows = db.query<SessionTokenRow>(LEGACY_SESSION_TOTALS_SQL, [sessionId])
      if (rows.length === 0) return null
      const r = rows[0]!
      return {
        cost: r.cost ?? 0,
        input: r.tokens_input ?? 0,
        output: r.tokens_output ?? 0,
        reasoning: r.tokens_reasoning ?? 0,
        cacheRead: r.tokens_cache_read ?? 0,
        cacheWrite: r.tokens_cache_write ?? 0,
        model: r.model_id ?? undefined,
      }
    } catch (err) {
      if (isSqliteBusyError(err)) throw err
      return null
    }
  },
  // Older schemas have no `directory` column. A busy database throws.
  readSessionDirectory(db, sessionId) {
    try {
      const rows = db.query<{ directory: Uint8Array | string }>(LEGACY_SESSION_DIR_SQL, [sessionId])
      return blobToText(rows[0]?.directory) || undefined
    } catch (err) {
      if (isSqliteBusyError(err)) throw err
      return undefined
    }
  },
  hasSession(db, sessionId) {
    try {
      return db.query<{ id: string }>(LEGACY_HAS_SESSION_SQL, [sessionId]).length > 0
    } catch (err) {
      if (isSqliteBusyError(err)) throw err
      return false
    }
  },
  projectSessions(db) {
    return db.query<SessionRow>(LEGACY_PROJECTION_SQL)
  },
  missingTables(db) {
    const missing: string[] = []
    if (!tableIsReadable(db, 'SELECT 1 AS one FROM session LIMIT 1')) missing.push('session')
    if (!tableIsReadable(db, 'SELECT 1 AS one FROM message LIMIT 1')) missing.push('message')
    if (!tableIsReadable(db, 'SELECT 1 AS one FROM part LIMIT 1')) missing.push('part')
    return missing
  },
}

// `session_part` is optional, and `partTable` stays `null` because it names a required table.
// OpenCode 2.x freezes the 1.x tables at the upgrade, so one database holds both generations.
export const OPENCODE_FAMILY_2X: SqliteGeneration = {
  label: '2.x',
  sessionTable: 'session_v2',
  messageTable: 'session_message',
  partTable: null,
  normalizeMessages(db, sessionId) {
    const rows = db.query(V2_MESSAGES_SQL, [sessionId]).flatMap(raw => {
      const decoded = decodeV2MessageRow(raw)
      return Result.isSuccess(decoded) ? [decoded.success] : []
    })
    // A database without the part table, or with an empty one, reads inline content. A busy probe throws.
    const rawParts = tableIsReadable(db, V2_PART_TABLE_PROBE_SQL) ? db.query(V2_PARTS_SQL, [sessionId]) : []
    const partRows = rawParts.flatMap(raw => {
      const decoded = decodeV2PartRow(raw)
      return Result.isSuccess(decoded) ? [decoded.success] : []
    })
    const shape = v2RowsToLegacyShape(rows, partRows)
    return { ...shape, partRowCount: rawParts.length }
  },
  readSessionTotals(db, sessionId) {
    try {
      const rows = db.query<SessionTokenRow>(V2_SESSION_TOTALS_SQL, [sessionId])
      if (rows.length === 0) return null
      const r = rows[0]!
      return {
        cost: r.cost ?? 0,
        input: r.tokens_input ?? 0,
        output: r.tokens_output ?? 0,
        reasoning: r.tokens_reasoning ?? 0,
        cacheRead: r.tokens_cache_read ?? 0,
        cacheWrite: r.tokens_cache_write ?? 0,
        model: r.model_id ?? undefined,
      }
    } catch (err) {
      if (isSqliteBusyError(err)) throw err
      return null
    }
  },
  readSessionDirectory(db, sessionId) {
    try {
      const rows = db.query<{ directory: Uint8Array | string }>(V2_SESSION_DIR_SQL, [sessionId])
      return blobToText(rows[0]?.directory) || undefined
    } catch (err) {
      if (isSqliteBusyError(err)) throw err
      return undefined
    }
  },
  hasSession(db, sessionId) {
    try {
      return db.query<{ id: string }>(V2_HAS_SESSION_SQL, [sessionId]).length > 0
    } catch (err) {
      if (isSqliteBusyError(err)) throw err
      return false
    }
  },
  projectSessions(db) {
    return db.query<SessionRow>(V2_PROJECTION_SQL)
  },
  // `session_part` is optional, so it is never reported missing.
  missingTables(db) {
    const missing: string[] = []
    if (!tableIsReadable(db, 'SELECT 1 AS one FROM session_v2 LIMIT 1')) missing.push('session_v2')
    if (!tableIsReadable(db, 'SELECT 1 AS one FROM session_message LIMIT 1')) missing.push('session_message')
    return missing
  },
}

// `paths` pins the record; without it the stream reads `AppConfig.paths` when it runs.
export function createSqliteSessionParser(
  source: SessionSource,
  seenKeys: Set<string>,
  config: SqliteProviderConfig,
  paths?: AppPaths,
  pricing?: ScanPricing,
  context?: ProviderScanContext,
): SessionParser<AppConfig> {
  const activePricing = context?.pricing ?? pricing ?? captureScanPricing(paths)
  const segments = source.path.split(':')
  const sessionId = segments[segments.length - 1]!
  const dbPath = segments.slice(0, -1).join(':')
  const sqlite = makeProviderSqlite(config.providerName)

  const parseStream: SessionParser<AppConfig>['parseStream'] = onUnparsedCall =>
    Stream.scoped(
      Stream.unwrap(
        Effect.gen(function* () {
          const verbose = overrideFor(yield* resolveAppPaths(paths), 'WATCHTOWER_VERBOSE') === '1'
          if (!isSqliteAvailable()) {
            reportProviderIssue(config.displayName, 'sqlite-unavailable')
            return Stream.empty
          }

          const acquired = yield* sqlite.acquire(dbPath).pipe(
            Effect.catchTag('ProviderDatabaseError', error => {
              if (error.operation === 'open') {
                reportProviderIssue(config.displayName, fileErrorCode(error.cause, 'db-open-failed'))
                return Effect.succeed(null)
              }
              return Effect.fail(error)
            }),
          )
          if (!acquired) return Stream.empty
          const db = acquired.db

          const initialized = yield* Effect.try({
            try: () => {
              const available = availableGenerations(db, config.generations)
              if (available.length === 0) {
                warnUnrecognizedSchemaOnce(config.displayName, missingTables(db, config.generations))
                return null
              }
              const generation = generationForSession(db, sessionId, available)
              const sessionDir = generation.readSessionDirectory(db, sessionId)
              const normalized = generation.normalizeMessages(db, sessionId)
              return { generation, sessionDir, ...normalized }
            },
            catch: cause => sqlite.error('read', cause),
          }).pipe(Effect.catch(error => sqlite.closeOwned(acquired).pipe(Effect.andThen(Effect.fail(error)))))
          if (!initialized) return Stream.fromEffectDrain(sqlite.closeOwned(acquired))

          const currentUserMessageBySession = new Map<string, string>()
          let yieldCount = 0
          let parseFailCount = 0
          let roleSkipCount = 0
          const messageStream = Stream.fromIterable(initialized.messages).pipe(
            Stream.mapEffect(
              msg =>
                Effect.gen(function* () {
                  let decodedValue: unknown = undefined
                  let role: string
                  if (msg.decodedData) {
                    role = msg.decodedData.role
                  } else if (msg.decodedFailure) {
                    role = 'assistant'
                  } else {
                    const json = decodeOpenCodeJson(blobToText(msg.data))
                    if (Result.isFailure(json)) {
                      parseFailCount++
                      if (onUnparsedCall) yield* onUnparsedCall
                      return null
                    }
                    decodedValue = json.success
                    const roleResult = decodeMessageRole(decodedValue)
                    if (Result.isFailure(roleResult)) {
                      parseFailCount++
                      if (onUnparsedCall) yield* onUnparsedCall
                      return null
                    }
                    role = roleResult.success
                  }

                  if (role === 'user') {
                    const textParts = (initialized.partsByMsg.get(msg.id) ?? [])
                      .filter(part => part.type === 'text')
                      .map(part => part.text ?? '')
                      .filter(Boolean)
                    if (textParts.length > 0) currentUserMessageBySession.set(msg.session_id, textParts.join(' '))
                    return null
                  }
                  if (role !== 'assistant' && role !== 'model') {
                    roleSkipCount++
                    return null
                  }

                  const dedupKey = `${config.providerName}:${msg.session_id}:${msg.id}`
                  if (seenKeys.has(dedupKey)) return null
                  if (msg.decodedFailure) {
                    parseFailCount++
                    seenKeys.add(dedupKey)
                    yieldCount++
                    if (onUnparsedCall) yield* onUnparsedCall
                    return null
                  }
                  const decoded = msg.decodedData
                    ? Result.succeed(msg.decodedData)
                    : decodeMessageValue(decodedValue, role)
                  if (Result.isFailure(decoded)) {
                    parseFailCount++
                    seenKeys.add(dedupKey)
                    yieldCount++
                    if (onUnparsedCall) yield* onUnparsedCall
                    return null
                  }
                  const callResult = yield* Effect.try({
                    try: () =>
                      buildAssistantCallResult({
                        providerName: config.providerName,
                        dedupKey,
                        sessionId,
                        data: decoded.success,
                        parts: initialized.partsByMsg.get(msg.id) ?? [],
                        timeCreatedMs: msg.time_created,
                        userMessage: currentUserMessageBySession.get(msg.session_id) ?? '',
                        ...(initialized.sessionDir ? { directory: initialized.sessionDir } : {}),
                        pricing: activePricing,
                      }),
                    catch: toError,
                  })
                  if (Result.isFailure(callResult)) {
                    parseFailCount++
                    seenKeys.add(dedupKey)
                    yieldCount++
                    if (onUnparsedCall) yield* onUnparsedCall
                    return null
                  }
                  const call = callResult.success
                  if (!call) return null
                  seenKeys.add(dedupKey)
                  yieldCount++
                  return call
                }),
              { concurrency: 1 },
            ),
            Stream.filter((call): call is ParsedProviderCall => call !== null),
            Stream.rechunk(1),
          )

          const fallbackStream = Stream.unwrap(
            Effect.gen(function* () {
              if (yieldCount === 0 && initialized.messages.length > 0) {
                const sessionTokens = yield* Effect.try({
                  try: () => initialized.generation.readSessionTotals(db, sessionId),
                  catch: cause => sqlite.error('read', cause),
                })
                if (sessionTokens && (sessionTokens.cost > 0 || sessionTokens.input > 0 || sessionTokens.output > 0)) {
                  const dedupKey = `${config.providerName}:${sessionId}:session-level`
                  if (!seenKeys.has(dedupKey)) {
                    seenKeys.add(dedupKey)
                    const model = sessionTokens.model ?? 'unknown'
                    const costUSD = yield* Effect.try({
                      try: () => {
                        const calculated = activePricing.calculateCost(
                          model,
                          sessionTokens.input,
                          sessionTokens.output,
                          sessionTokens.cacheWrite,
                          sessionTokens.cacheRead,
                          0,
                        )
                        return calculated === 0 && sessionTokens.cost > 0 ? sessionTokens.cost : calculated
                      },
                      catch: toError,
                    })
                    const timestamp = yield* Effect.try({
                      try: () => parseTimestamp(initialized.messages[0]!.time_created),
                      catch: toError,
                    })
                    const call: ParsedProviderCall = {
                      provider: config.providerName,
                      model,
                      inputTokens: sessionTokens.input,
                      outputTokens: sessionTokens.output,
                      cacheCreationInputTokens: sessionTokens.cacheWrite,
                      cacheReadInputTokens: sessionTokens.cacheRead,
                      cachedInputTokens: sessionTokens.cacheRead,
                      reasoningTokens: sessionTokens.reasoning,
                      webSearchRequests: 0,
                      costUSD,
                      tools: [],
                      bashCommands: [],
                      timestamp,
                      speed: 'standard',
                      deduplicationKey: dedupKey,
                      userMessage: '',
                      sessionId,
                      ...(initialized.sessionDir
                        ? { projectPath: initialized.sessionDir, workingDirectory: initialized.sessionDir }
                        : {}),
                    }
                    return Stream.make(call)
                  }
                }
              }
              if (yieldCount === 0 && verbose) {
                process.stderr.write(
                  `watchtower: ${config.displayName} session has ${initialized.messages.length} messages ` +
                    `(${parseFailCount} unparseable, ${roleSkipCount} non-user/assistant roles) ` +
                    `but yielded 0 calls. Parts: ${initialized.partRowCount}.\n`,
                )
              }
              return Stream.empty
            }),
          )
          // Closed here so that a close failure stays a typed error; the scope finalizer covers an early stop or
          // interruption.
          return Stream.concat(
            Stream.concat(messageStream, fallbackStream),
            Stream.fromEffectDrain(sqlite.closeOwned(acquired)),
          ).pipe(
            Stream.catch(error =>
              Stream.fromEffect(sqlite.closeOwned(acquired).pipe(Effect.andThen(Effect.fail(error)))),
            ),
          )
        }),
      ),
    )

  return {
    parseStream,
  }
}

// A session present in two generations is returned once, by the preferred one.
function projectAvailableGenerations(db: SqliteDatabase, available: readonly SqliteGeneration[]): SessionRow[] {
  const rows: SessionRow[] = []
  const claimed = new Set<string>()
  for (const generation of available) {
    for (const raw of generation.projectSessions(db)) {
      const decoded = decodeSessionRow(raw)
      if (Result.isFailure(decoded)) continue
      const row = decoded.success
      if (claimed.has(row.id)) continue
      claimed.add(row.id)
      rows.push(row)
    }
  }
  return rows
}

export const discoverSqliteSessionsEffect = Effect.fnUntraced(function* (
  config: SqliteProviderConfig,
): Effect.fn.Return<SessionSource[], Error> {
  if (!isSqliteAvailable()) return []
  const entries = yield* scanIo(() => readdir(config.dbDir)).pipe(catchUnlessScanAborted(() => Effect.succeed([])))
  const dbPaths = entries
    .filter(file => file.startsWith(config.dbFilePrefix) && file.endsWith('.db'))
    .map(file => join(config.dbDir, file))
  const sessions: SessionSource[] = []
  const sqlite = makeProviderSqlite(config.providerName)

  for (const dbPath of dbPaths) {
    const rows = yield* sqlite
      .withDatabase(dbPath, db => {
        const available = availableGenerations(db, config.generations)
        return available.length === 0 ? [] : projectAvailableGenerations(db, available)
      })
      .pipe(
        Effect.catchTag('ProviderDatabaseError', error =>
          error.operation === 'close' ? Effect.fail(toError(error.cause)) : Effect.succeed([]),
        ),
      )
    for (const row of rows) {
      const dir = blobToText(row.directory)
      const title = blobToText(row.title)
      sessions.push({
        path: `${dbPath}:${row.id}`,
        project: dir ? sanitize(dir) : sanitize(title),
        provider: config.providerName,
        ...(dir ? { workingDirectory: dir } : {}),
      })
    }
  }
  return sessions
})
