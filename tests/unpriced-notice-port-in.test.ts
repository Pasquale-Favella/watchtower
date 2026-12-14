import * as Sqlite from '@effect/sql-sqlite-node'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'

import { LedgerIngest } from '../src/core/ports/repository.js'
import { takeQueuedLogRecords } from '../src/infrastructure/ingestion/file-errors.js'
import { initializeLedger } from '../src/infrastructure/sqlite/ledger-initialization.js'
import { LedgerPortsLayer } from '../src/infrastructure/sqlite/ledger-repository.js'
import { buildFixtureCachedCall, buildFixtureCachedFile, buildFixtureCachedTurn } from './fixtures/cached-file.js'
import { withAppPaths } from './support/app-config.js'
import { describe, expect, it } from './support/effect.js'

const ledger = LedgerPortsLayer.pipe(Layer.provideMerge(Sqlite.SqliteClient.layer({ filename: ':memory:' })))

/** Ports one file whose only call is an unpriced model with no recorded cost, so port-in prices it. */
const portInUnpriced = (model: string) =>
  Effect.gen(function* () {
    yield* initializeLedger
    const ingest = yield* LedgerIngest
    const call = { ...buildFixtureCachedCall(0), provider: 'claude', model, costUSD: undefined }
    yield* ingest.portIn({
      provider: 'claude',
      envFingerprint: 'unpriced-notice',
      filePath: `${model}.jsonl`,
      verdict: 'new',
      cachedFile: buildFixtureCachedFile({ turns: [buildFixtureCachedTurn(0, 'Price this', { calls: [call] })] }),
    })
  }).pipe(Effect.provide(ledger))

/** The queued `pricing.unpriced` notices for `model`. */
function unpriced(model: string): string[] {
  return takeQueuedLogRecords()
    .filter(record => record.logEvent === 'pricing.unpriced')
    .map(record => record.fields.model ?? '')
    .filter(name => name === model)
}

// Every model name is unique: the notice is memoized per name for the life of the module.
describe('port-in without the scan pricing capture', () => {
  it.effect("logs the verbose unpriced notice under the caller's AppConfig", () =>
    Effect.gen(function* () {
      takeQueuedLogRecords()
      yield* portInUnpriced('zzz-unpriced-port-in-verbose').pipe(
        withAppPaths({ overrides: { WATCHTOWER_VERBOSE: '1' } }),
      )
      expect(unpriced('zzz-unpriced-port-in-verbose')).toHaveLength(1)
    }),
  )

  it.effect('stays quiet when the record does not set WATCHTOWER_VERBOSE', () =>
    Effect.gen(function* () {
      takeQueuedLogRecords()
      yield* portInUnpriced('zzz-unpriced-port-in-quiet').pipe(withAppPaths({ overrides: {} }))
      expect(unpriced('zzz-unpriced-port-in-quiet')).toHaveLength(0)
    }),
  )
})
