import { isLedgerUnavailableStatus, type LedgerStatus } from '@watchtower/shared/schemas/ledger-status'
import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as Stream from 'effect/Stream'

import { type LedgerClient, ledgerUnavailableCause, LedgerWorker } from './ledger-worker.js'
import { LocalLedgerMcp } from './mcp/local-ledger-mcp.js'
import { createLedgerMcpQueries } from './mcp/query-api.js'

export const prewarmLedgerMcp = Effect.fn('LedgerMcpPrewarm.prewarm')(function* (client: LedgerClient) {
  const mode = yield* client.rpc['ledger-mcp:startup:get']()
  if (mode !== 'at-launch') return
  const local = yield* LocalLedgerMcp
  yield* local.connection(createLedgerMcpQueries(client))
})

const recovered = ([previous, current]: readonly [Option.Option<LedgerStatus>, LedgerStatus]): boolean =>
  current._tag === 'ready' && Option.isSome(previous) && isLedgerUnavailableStatus(previous.value)

/**
 * The launch skipped the prewarm while the ledger was damaged. The rebuild carries the startup
 * setting over before the ledger reads as ready, so the setting read here is the user's.
 */
export const prewarmLedgerMcpAfterRecovery: Effect.Effect<void, never, LedgerWorker | LocalLedgerMcp> = Effect.gen(
  function* () {
    const ledger = yield* LedgerWorker
    const prewarm = (client: LedgerClient) =>
      prewarmLedgerMcp(client).pipe(
        Effect.catchCause(cause => {
          const found = Cause.findError(cause)
          if (found._tag === 'Success' && ledgerUnavailableCause(found.success) !== undefined) return Effect.void
          return Effect.logError('mcp.prewarm failed', cause).pipe(
            Effect.annotateLogs({ event: 'mcp.prewarm', op: 'ledger-mcp', outcome: 'failed' }),
          )
        }),
      )
    yield* ledger.statusChanges.pipe(
      Stream.zipWithPrevious,
      Stream.filter(recovered),
      Stream.runForEach(() =>
        Effect.flatMap(ledger.current, Option.match({ onNone: () => Effect.void, onSome: prewarm })),
      ),
    )
  },
)

export const LedgerMcpPrewarmLive: Layer.Layer<never, never, LedgerWorker | LocalLedgerMcp> = Layer.effectDiscard(
  Effect.forkScoped(prewarmLedgerMcpAfterRecovery),
)
