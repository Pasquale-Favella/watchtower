import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'

import { CurrencyCommandValidationError } from '@watchtower/core/application/commands/currency-commands'
import { LedgerConfigValidationError } from '@watchtower/core/application/commands/ledger-config-commands'
import { ScanAbortedError } from '@watchtower/core/ingestion/reconciliation/scan-control'
import { LedgerIngest, LedgerQueries } from '@watchtower/core/ports/repository'
import { type EngineServices, openEngineRuntime } from '@watchtower/infrastructure/runtime/engine-runtime'
import { UnsupportedLedgerSchemaVersion } from '@watchtower/infrastructure/sqlite/ledger-initialization'
import { buildFixtureCachedFile, FIXTURE_SOURCE_PATH } from '@watchtower/infrastructure/testing/fixtures/cached-file'
import { type WorkerEvent, WorkerRpcError } from '@watchtower/shared/rpc/worker'
import { describe, expect, it } from '@watchtower/test-support/effect'
import { externalDependencies } from '@watchtower/test-support/esbuild'
import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Schema from 'effect/Schema'
import * as Scope from 'effect/Scope'
import * as SqlError from 'effect/sql/SqlError'
import { build } from 'esbuild'
import { afterAll, beforeAll } from 'vitest'

import { DbWorkerShuttingDownError, workerRpcError } from '../src/platform/electron/workers/rpc-errors.js'
import { openWorkerRpcTransport } from '../src/platform/electron/workers/rpc-transport.js'

const genericMessage = 'The database worker operation failed.'
let tempRoot = ''
let workerPath = ''

beforeAll(async () => {
  tempRoot = await mkdtemp(join(process.cwd(), 'node_modules', '.watchtower-worker-error-test-'))
  workerPath = join(tempRoot, 'db-worker.mjs')
  await build({
    entryPoints: [fileURLToPath(new URL('../src/platform/electron/workers/entry.ts', import.meta.url))],
    outfile: workerPath,
    bundle: true,
    plugins: [externalDependencies],
    platform: 'node',
    format: 'esm',
    logLevel: 'silent',
  })
})

afterAll(async () => {
  if (tempRoot) await rm(tempRoot, { recursive: true, force: true })
})

/** Runs `use` on an engine runtime over `dbPath`, disposed afterwards. */
const withEngine = <A, E>(dbPath: string, use: Effect.Effect<A, E, EngineServices>) =>
  Effect.acquireUseRelease(
    Effect.sync(() => openEngineRuntime(dbPath)),
    runtime => Effect.flatMap(runtime.contextEffect, services => Effect.provide(use, services)),
    runtime => runtime.disposeEffect,
  )

const seedLedger = (directory: string) =>
  Effect.gen(function* () {
    const dbPath = join(directory, 'ledger.db')
    yield* withEngine(
      dbPath,
      Effect.flatMap(LedgerIngest, ingest =>
        ingest.portIn({
          provider: 'opencode',
          envFingerprint: 'worker-protocol-errors',
          filePath: FIXTURE_SOURCE_PATH,
          verdict: 'new',
          cachedFile: buildFixtureCachedFile(),
        }),
      ),
    )
    return dbPath
  })

const rejectedSnapshot = (dbPath: string) =>
  withEngine(dbPath, Effect.flip(Effect.flatMap(LedgerQueries, queries => queries.getRequestSnapshotData())))

/** Opens the production db-worker over `dbPath` and its typed transport; the
 * transport and the thread close with the enclosing scope. */
const productionWorker = (dbPath: string) =>
  Effect.gen(function* () {
    const token = Math.random().toString(16).slice(2)
    const worker = yield* Effect.acquireRelease(
      Effect.sync(
        () =>
          new Worker(workerPath, {
            workerData: {
              dbPath,
              dataDir: join(tempRoot, `data-${token}`),
              cacheDir: join(tempRoot, `cache-${token}`),
            },
          }),
      ),
      worker => Effect.promise(() => worker.terminate()),
    )
    const events: WorkerEvent[] = []
    const transport = yield* openWorkerRpcTransport(worker, {
      onEvent: event => events.push(event),
      onFailure: () => {},
    })
    // Graceful shutdown before the transport closes, as the client does.
    yield* Effect.addFinalizer(() =>
      worker.threadId === -1 ? Effect.void : Effect.ignore(transport.client['worker:shutdown'](undefined)),
    )
    yield* transport.ready
    return { client: transport.client, events }
  })

/** The outcome of a `store:views` read, with the events applied when it settled. */
const storeViewsOutcome = (dbPath: string) =>
  Effect.gen(function* () {
    const scope = yield* Scope.make()
    const { client, events } = yield* productionWorker(dbPath).pipe(Scope.provide(scope))
    const outcome = yield* client['store:views'](undefined).pipe(
      Effect.match({
        onSuccess: value => ({ value }),
        // The tests assert the error class before reading its fields.
        onFailure: error => ({ error: error as WorkerRpcError, eventsAtRejection: [...events] }),
      }),
    )
    yield* Scope.close(scope, Exit.void)
    return { outcome, events: [...events] }
  })

function sqlFailure(reason: SqlError.SqlErrorReason): SqlError.SqlError {
  return new SqlError.SqlError({ reason })
}

describe('typed worker RPC error mapping', () => {
  it.live('maps actual Effect.runPromise SQL and Schema rejections from corrupted SQLite data', () =>
    Effect.gen(function* () {
      const schemaDir = yield* Effect.promise(() => mkdtemp(join(tempRoot, 'row-schema-')))
      const schemaPath = yield* seedLedger(schemaDir)
      const schemaWriter = new DatabaseSync(schemaPath)
      schemaWriter.exec("UPDATE ledger_call SET speed = 'hyperdrive' WHERE call_index = 0")
      schemaWriter.close()

      const schemaFailure = yield* rejectedSnapshot(schemaPath)
      expect(Schema.isSchemaError(schemaFailure)).toBe(true)
      expect(workerRpcError(schemaFailure, 'query-failed').code).toBe('invalid-stored-data')
      expect(workerRpcError(schemaFailure, 'query-failed').message).toBe(genericMessage)
      expect(JSON.stringify(workerRpcError(schemaFailure, 'query-failed'))).not.toContain('hyperdrive')

      const sqlDir = yield* Effect.promise(() => mkdtemp(join(tempRoot, 'missing-table-')))
      const sqlPath = yield* seedLedger(sqlDir)
      const sqlWriter = new DatabaseSync(sqlPath)
      sqlWriter.exec('DROP TABLE ledger_turn')
      sqlWriter.close()

      const sqlFailure = yield* rejectedSnapshot(sqlPath)
      expect(SqlError.isSqlError(sqlFailure)).toBe(true)
      expect(workerRpcError(sqlFailure, 'query-failed').code).toBe('database-operation-failed')
    }),
  )

  it.live(
    'sends real SQLite and invalid-row failures through the native RPC boundary with prior safe logs',
    () =>
      Effect.gen(function* () {
        const schemaDir = yield* Effect.promise(() => mkdtemp(join(tempRoot, 'rpc-row-schema-')))
        const schemaPath = yield* seedLedger(schemaDir)
        const schemaWriter = new DatabaseSync(schemaPath)
        schemaWriter.exec("UPDATE ledger_call SET speed = 'hyperdrive' WHERE call_index = 0")
        schemaWriter.close()

        const schemaResult = yield* storeViewsOutcome(schemaPath)
        expect('error' in schemaResult.outcome).toBe(true)
        if ('error' in schemaResult.outcome) {
          expect(schemaResult.outcome.error).toBeInstanceOf(WorkerRpcError)
          expect(schemaResult.outcome.error).toMatchObject({
            _tag: 'WorkerRpcError',
            code: 'invalid-stored-data',
            eventSequence: expect.any(Number),
          })
          expect(schemaResult.outcome.eventsAtRejection.filter(isQueryErrorLog)).toHaveLength(1)
          expect(schemaResult.outcome.error.eventSequence).toBeGreaterThan(0)
        }
        const schemaLogs = schemaResult.events.filter(isQueryErrorLog)
        expect(schemaLogs).toHaveLength(1)
        expect(schemaLogs[0]).toMatchObject({
          event: 'oplog',
          level: 'error',
          logEvent: 'ledger.query.error',
          fields: { op: 'ledger.query', code: 'schema' },
        })
        expect(JSON.stringify(schemaLogs)).not.toMatch(/hyperdrive|ledger_call|ledger\.db|C:\\|\/Users\//i)

        const sqlDir = yield* Effect.promise(() => mkdtemp(join(tempRoot, 'rpc-missing-table-')))
        const sqlPath = yield* seedLedger(sqlDir)
        const sqlWriter = new DatabaseSync(sqlPath)
        sqlWriter.exec('DROP TABLE ledger_turn')
        sqlWriter.close()

        const sqlResult = yield* storeViewsOutcome(sqlPath)
        expect('error' in sqlResult.outcome).toBe(true)
        if ('error' in sqlResult.outcome) {
          expect(sqlResult.outcome.error).toBeInstanceOf(WorkerRpcError)
          expect(sqlResult.outcome.error).toMatchObject({
            _tag: 'WorkerRpcError',
            code: 'database-operation-failed',
            eventSequence: expect.any(Number),
          })
          expect(sqlResult.outcome.eventsAtRejection.filter(isQueryErrorLog)).toHaveLength(1)
        }
        const sqlLogs = sqlResult.events.filter(isQueryErrorLog)
        expect(sqlLogs).toHaveLength(1)
        expect(sqlLogs[0]).toMatchObject({
          event: 'oplog',
          level: 'error',
          logEvent: 'ledger.query.error',
          fields: { op: 'ledger.query', code: 'effect-sql-sql' },
        })
        expect(JSON.stringify(sqlLogs)).not.toMatch(/ledger_turn|ledger\.db|C:\\|\/Users\//i)
      }),
    30_000,
  )

  it('maps known SQL failure reasons to safe intent codes', () => {
    const cases = [
      [new SqlError.ConnectionError({ cause: new Error('C:\\private\\ledger.db') }), 'database-unavailable'],
      [new SqlError.AuthenticationError({ cause: new Error('secret token') }), 'database-access-denied'],
      [new SqlError.AuthorizationError({ cause: new Error('private access detail') }), 'database-access-denied'],
      [new SqlError.SqlSyntaxError({ cause: new Error('SELECT * FROM private_table') }), 'database-query-invalid'],
      [new SqlError.UnknownError({ cause: new Error('SQL and path') }), 'database-operation-failed'],
    ] as const

    for (const [reason, code] of cases) {
      const result = workerRpcError(sqlFailure(reason), 'query-failed')
      expect(result.code).toBe(code)
      expect(result.message).toBe(genericMessage)
      expect(JSON.stringify(result)).not.toMatch(/private|secret|SELECT|ledger\.db/i)
    }
  })

  it('maps stored-data, schema-version, and command validation failures safely', () => {
    const schemaFailure = Schema.decodeUnknownResult(Schema.Number)('not a number')
    if (schemaFailure._tag !== 'Failure') throw new Error('expected schema decoding to fail')

    expect(workerRpcError(schemaFailure.failure, 'query-failed').code).toBe('invalid-stored-data')
    expect(
      workerRpcError(
        new UnsupportedLedgerSchemaVersion({
          version: 99,
          latestSupported: 4,
          message: 'private database path C:\\users\\person\\ledger.db',
        }),
        'initialization-failed',
      ).code,
    ).toBe('unsupported-schema-version')
    expect(
      workerRpcError(
        new LedgerConfigValidationError({ message: 'prices must be non-negative numbers' }),
        'command-failed',
      ).code,
    ).toBe('invalid-request')
    expect(
      workerRpcError(
        new CurrencyCommandValidationError({ message: 'invalid ISO 4217 currency code' }),
        'command-failed',
      ).code,
    ).toBe('invalid-request')
  })

  it('maps scan cancellation, Effect interruption, and shutdown without exposing details', () => {
    expect(workerRpcError(new ScanAbortedError({ message: 'scan aborted' }), 'query-failed').code).toBe('cancelled')
    expect(workerRpcError(Cause.interrupt(7), 'query-failed').code).toBe('cancelled')
    expect(workerRpcError(DbWorkerShuttingDownError.make(), 'command-failed').code).toBe('shutting-down')
    expect(workerRpcError(Cause.fail(DbWorkerShuttingDownError.make()), 'command-failed').code).toBe('shutting-down')
  })

  it('maps untyped cancellation and shutdown failures the way their typed errors map', () => {
    expect(workerRpcError(new Error('scan aborted'), 'query-failed').code).toBe('cancelled')
    expect(workerRpcError(new Error('All fibers interrupted without error'), 'query-failed').code).toBe('cancelled')
    expect(workerRpcError(Cause.fail(new Error('scan aborted')), 'query-failed').code).toBe('cancelled')
    expect(workerRpcError(new Error('db-worker is shutting down'), 'command-failed').code).toBe('shutting-down')
    expect(workerRpcError(Cause.fail(new Error('db-worker is shutting down')), 'command-failed').code).toBe(
      'shutting-down',
    )
    expect(workerRpcError(Cause.interrupt(), 'command-failed').code).toBe('cancelled')
    for (const message of [
      'model and alias target must be non-empty strings',
      'model must be a non-empty string',
      'prices must be non-negative numbers',
      'invalid ISO 4217 currency code',
    ]) {
      expect(workerRpcError(new Error(message), 'command-failed')).toMatchObject({
        code: 'invalid-request',
        message: genericMessage,
      })
      expect(workerRpcError(Cause.fail(new Error(message)), 'command-failed').code).toBe('invalid-request')
    }
    // Only the exact messages classify, and the result still carries no error text.
    expect(workerRpcError(new Error('scan aborted at C:\\users\\person'), 'query-failed')).toMatchObject({
      code: 'query-failed',
      message: genericMessage,
    })
  })

  it('keeps typed failures ahead of interruption and untyped messages in one cause', () => {
    const interruptedThenShutdown = Cause.combine(Cause.interrupt(3), Cause.fail(DbWorkerShuttingDownError.make()))
    expect(workerRpcError(interruptedThenShutdown, 'command-failed').code).toBe('shutting-down')
    const untypedThenTyped = Cause.combine(
      Cause.fail(new Error('scan aborted')),
      Cause.fail(new UnsupportedLedgerSchemaVersion({ version: 99, latestSupported: 4, message: 'private' })),
    )
    expect(workerRpcError(untypedThenTyped, 'query-failed').code).toBe('unsupported-schema-version')
    expect(workerRpcError(Cause.die(new Error('scan aborted')), 'query-failed').code).toBe('query-failed')
    const untypedValidationThenShutdown = Cause.combine(
      Cause.fail(new Error('model must be a non-empty string')),
      Cause.fail(DbWorkerShuttingDownError.make()),
    )
    expect(workerRpcError(untypedValidationThenShutdown, 'command-failed').code).toBe('shutting-down')
  })

  it('uses the caller fallback for unknown failures and defects without leaking causes', () => {
    const privateError = new Error('private ledger row C:\\users\\person\\ledger.db')
    const mappedError = workerRpcError(privateError, 'initialization-failed')
    const mappedDefect = workerRpcError(Cause.die(new Error('private defect and SQL')), 'query-failed')

    expect(mappedError).toMatchObject({ code: 'initialization-failed', message: genericMessage })
    expect(mappedDefect).toMatchObject({ code: 'query-failed', message: genericMessage })
    expect(JSON.stringify([mappedError, mappedDefect])).not.toMatch(/private|ledger\.db|SQL/i)

    const alreadyTyped = new WorkerRpcError({
      code: 'invalid-stored-data',
      message: genericMessage,
      eventSequence: 12,
    })
    expect(workerRpcError(alreadyTyped, 'query-failed')).toBe(alreadyTyped)
    expect(workerRpcError(Cause.fail(alreadyTyped), 'query-failed')).toBe(alreadyTyped)
  })
})

function isQueryErrorLog(event: WorkerEvent): event is Extract<WorkerEvent, { readonly event: 'oplog' }> {
  return event.event === 'oplog' && event.level === 'error' && event.logEvent === 'ledger.query.error'
}
