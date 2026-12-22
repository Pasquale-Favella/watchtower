import { LedgerConfig, LedgerIngest, LedgerQueries } from '@watchtower/core/ports/repository'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Layer from 'effect/Layer'
import { describe, expect, it } from 'vitest'

import type { PortInput } from '../src/sqlite/port.js'
import { buildFixtureCachedFile, FIXTURE_SOURCE_PATH } from './fixtures/cached-file.js'
import { atTime, openLedgerFixture } from './fixtures/ledger-runtime.js'

const baseInput = {
  provider: 'opencode',
  envFingerprint: 'env-ports',
  filePath: FIXTURE_SOURCE_PATH,
  repoUrl: 'https://github.com/acme/ports-project',
}

function newPortInput(): PortInput {
  return { ...baseInput, verdict: 'new', cachedFile: buildFixtureCachedFile() } as unknown as PortInput
}

/** A missing port must fail loudly, never answer with `undefined`. */
function reachable<A, R, L>(program: Effect.Effect<A, unknown, R>, layer: Layer.Layer<L>): Promise<boolean> {
  // The static `Effect.provide` overload rejects a graph with a missing port, hence Reflect.apply.
  const provided = Reflect.apply(Effect.provide, undefined, [program, layer]) as Effect.Effect<A, unknown, never>
  const exited = Effect.exit(provided).pipe(Effect.map(exit => Exit.isSuccess(exit)))
  return Reflect.apply(Effect.runPromise, undefined, [exited]) as Promise<boolean>
}

describe('each port is providable in isolation, with the other two absent', () => {
  it('a LedgerQueries fake answers its reads, and ingest + config are unreachable from it', async () => {
    const calls: string[] = []
    const fakeQueries = Layer.succeed(
      LedgerQueries,
      LedgerQueries.of({
        hasSources: () => Effect.succeed(false),
        getSources: () => Effect.sync(() => (calls.push('getSources'), [])),
        getSessions: () => Effect.sync(() => (calls.push('getSessions'), [])),
        getTurns: () => Effect.sync(() => (calls.push('getTurns'), [])),
        getCalls: () => Effect.sync(() => (calls.push('getCalls'), [])),
        getCallFacts: () => Effect.sync(() => (calls.push('getCallFacts'), [])),
        getRequestSnapshotData: () =>
          Effect.sync(() => calls.push('getRequestSnapshotData')).pipe(
            Effect.as({ sources: [], sessions: [], turns: [], calls: [], aliases: [], overrides: [] }),
          ),
      }),
    )

    await expect(
      Effect.runPromise(
        Effect.flatMap(LedgerQueries, queries =>
          Effect.all([
            queries.getSources(),
            queries.getSessions(),
            queries.getTurns(),
            queries.getCalls(),
            queries.getCallFacts(),
            queries.getRequestSnapshotData(),
          ]),
        ).pipe(Effect.provide(fakeQueries)),
      ),
    ).resolves.toEqual([
      [],
      [],
      [],
      [],
      [],
      { sources: [], sessions: [], turns: [], calls: [], aliases: [], overrides: [] },
    ])
    expect(calls).toEqual([
      'getSources',
      'getSessions',
      'getTurns',
      'getCalls',
      'getCallFacts',
      'getRequestSnapshotData',
    ])

    await expect(
      reachable(
        Effect.flatMap(LedgerIngest, ingest => ingest.clear()),
        fakeQueries,
      ),
    ).resolves.toBe(false)
    await expect(
      reachable(
        Effect.flatMap(LedgerConfig, config => config.getRefreshCadence()),
        fakeQueries,
      ),
    ).resolves.toBe(false)
  })

  it('a LedgerIngest fake answers portIn / deleteSource / clear, and queries + config are unreachable', async () => {
    const seen: string[] = []
    const fakeIngest = Layer.succeed(
      LedgerIngest,
      LedgerIngest.of({
        portIn: input =>
          Effect.sync(() => {
            seen.push(`portIn:${input.filePath}`)
            return { verdict: 'new', sourceId: 1, inserted: { sessions: 0, turns: 0, calls: 0 } }
          }),
        deleteSource: (provider, envFingerprint, filePath) =>
          Effect.sync(() => void seen.push(`deleteSource:${provider}:${envFingerprint}:${filePath}`)),
        clear: () => Effect.sync(() => void seen.push('clear')),
      }),
    )

    await expect(
      Effect.runPromise(
        Effect.flatMap(LedgerIngest, ingest =>
          Effect.gen(function* () {
            yield* ingest.portIn(newPortInput())
            yield* ingest.deleteSource('opencode', 'env-ports', 'a.jsonl')
            yield* ingest.clear()
          }),
        ).pipe(Effect.provide(fakeIngest)),
      ),
    ).resolves.toBeUndefined()
    expect(seen).toEqual([`portIn:${FIXTURE_SOURCE_PATH}`, 'deleteSource:opencode:env-ports:a.jsonl', 'clear'])

    await expect(
      reachable(
        Effect.flatMap(LedgerQueries, queries => queries.getCalls()),
        fakeIngest,
      ),
    ).resolves.toBe(false)
    await expect(
      reachable(
        Effect.flatMap(LedgerConfig, config => config.getDisplayCurrency()),
        fakeIngest,
      ),
    ).resolves.toBe(false)
  })

  it('a LedgerConfig fake answers the settings members, and ingest + queries are unreachable', async () => {
    const fakeConfig = Layer.succeed(
      LedgerConfig,
      LedgerConfig.of({
        getModelAliases: () => Effect.succeed([{ model: 'a', aliasOf: 'b' }]),
        setModelAlias: () => Effect.void,
        removeModelAlias: () => Effect.void,
        getPriceOverrides: () => Effect.succeed([]),
        setPriceOverride: () => Effect.void,
        removePriceOverride: () => Effect.void,
        getCurrencyRate: () => Effect.succeed(null),
        setCurrencyRate: () => Effect.void,
        getDisplayCurrency: () => Effect.succeed('EUR'),
        setDisplayCurrency: () => Effect.void,
        getRefreshCadence: () => Effect.succeed('5m'),
        setRefreshCadence: () => Effect.void,
        getLedgerMcpStartupMode: () => Effect.succeed('on-demand'),
        setLedgerMcpStartupMode: () => Effect.void,
        getSkillDismissals: () => Effect.succeed([]),
        dismissSkill: () => Effect.void,
      }),
    )

    await expect(
      Effect.runPromise(
        Effect.flatMap(LedgerConfig, config =>
          Effect.all([config.getModelAliases(), config.getDisplayCurrency(), config.getRefreshCadence()]),
        ).pipe(Effect.provide(fakeConfig)),
      ),
    ).resolves.toEqual([[{ model: 'a', aliasOf: 'b' }], 'EUR', '5m'])

    await expect(
      reachable(
        Effect.flatMap(LedgerIngest, ingest => ingest.clear()),
        fakeConfig,
      ),
    ).resolves.toBe(false)
    await expect(
      reachable(
        Effect.flatMap(LedgerQueries, queries => queries.getTurns()),
        fakeConfig,
      ),
    ).resolves.toBe(false)
  })
})

describe('the live ports share ONE writer connection', () => {
  it('timestamps an ingest through the runtime Clock', async () => {
    const { runtime } = openLedgerFixture()
    const now = new Date('2026-10-16T09:30:00.000Z')
    const sources = await runtime.runPromise(
      atTime(
        Effect.gen(function* () {
          const ingest = yield* LedgerIngest
          yield* ingest.portIn(newPortInput())
          const queries = yield* LedgerQueries
          return yield* queries.getSources()
        }),
        now,
      ),
    )

    expect(sources).toHaveLength(1)
    expect(sources[0]?.lastPortedAt).toBe(now.toISOString())
  })

  it('a row ported through LedgerIngest is readable through LedgerQueries and writable by LedgerConfig', async () => {
    const { runtime } = openLedgerFixture()

    const result = await runtime.runPromise(
      Effect.gen(function* () {
        const ingest = yield* LedgerIngest
        const queries = yield* LedgerQueries
        const config = yield* LedgerConfig

        const ported = yield* ingest.portIn(newPortInput())
        const calls = yield* queries.getCalls()
        const sources = yield* queries.getSources()
        yield* config.setModelAlias('aliased-model', 'real-model')
        const aliases = yield* config.getModelAliases()
        const requestData = yield* queries.getRequestSnapshotData()

        return {
          insertedCalls: ported.inserted.calls,
          callCount: calls.length,
          inputTokens: calls[0]?.inputTokens,
          tools: calls[0]?.tools,
          sourceCount: sources.length,
          aliases,
          requestDataAliases: requestData.aliases,
        }
      }),
    )

    expect(result.insertedCalls).toBeGreaterThan(0)
    expect(result.callCount).toBeGreaterThan(0)
    expect(result.sourceCount).toBe(1)

    // Decoded by the row schema: numbers and arrays, not driver text or raw JSON.
    expect(typeof result.inputTokens).toBe('number')
    expect(Array.isArray(result.tools)).toBe(true)
    expect(result.aliases).toEqual([{ model: 'aliased-model', aliasOf: 'real-model' }])
    expect(result.requestDataAliases).toEqual(result.aliases)

    expect(runtime.runSync(Effect.flatMap(LedgerQueries, queries => queries.getCalls()))).toHaveLength(result.callCount)
    expect(runtime.runSync(Effect.flatMap(LedgerConfig, config => config.getModelAliases()))).toEqual(result.aliases)
  })

  it('deleteSource removes one source; clear empties the fact tables and keeps the config tables', async () => {
    const { runtime } = openLedgerFixture()
    runtime.runSync(Effect.flatMap(LedgerConfig, config => config.setModelAlias('keep-me', 'real-model')))
    runtime.runSync(Effect.flatMap(LedgerConfig, config => config.setRefreshCadence('5m')))

    const deleted = await runtime.runPromise(
      Effect.flatMap(LedgerIngest, ingest => ingest.deleteSource('opencode', 'env-ports', FIXTURE_SOURCE_PATH)),
    )
    expect(deleted).toBeUndefined()
    expect(runtime.runSync(Effect.flatMap(LedgerQueries, queries => queries.getSources()))).toEqual([])

    const after = await runtime.runPromise(
      Effect.gen(function* () {
        const ingest = yield* LedgerIngest
        const queries = yield* LedgerQueries
        yield* ingest.portIn(newPortInput())
        return { before: (yield* queries.getCalls()).length }
      }),
    )
    expect(after.before).toBeGreaterThan(0)

    const cleared = await runtime.runPromise(
      Effect.gen(function* () {
        const ingest = yield* LedgerIngest
        const queries = yield* LedgerQueries
        const config = yield* LedgerConfig
        yield* ingest.clear()
        return {
          sources: yield* queries.getSources(),
          calls: yield* queries.getCalls(),
          aliases: yield* config.getModelAliases(),
          cadence: yield* config.getRefreshCadence(),
        }
      }),
    )

    expect(cleared.sources).toEqual([])
    expect(cleared.calls).toEqual([])
    expect(cleared.aliases).toEqual([{ model: 'keep-me', aliasOf: 'real-model' }])
    expect(cleared.cadence).toBe('5m')
  })
})
