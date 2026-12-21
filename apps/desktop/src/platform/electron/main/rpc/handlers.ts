import * as Analytics from '@watchtower/shared/rpc/analytics'
import { ConfigRpcGroup } from '@watchtower/shared/rpc/config'
import {
  type AnalyticsCallError,
  AnalyticsRpcError,
  type ConfigCallError,
  ConfigRpcError,
} from '@watchtower/shared/rpc/errors'
import * as Effect from 'effect/Effect'

import { ledgerUnavailableCause } from '@/platform/electron/main/ledger-worker.js'
import { rpcBoundary } from '@/platform/electron/main/rpc/rpc-boundary.js'
import { DbWorker } from '@/platform/electron/workers/db-worker.js'

const queryFailed = () => new AnalyticsRpcError({ code: 'query-failed', message: 'Analytics query failed' })
const commandFailed = () => new ConfigRpcError({ code: 'command-failed', message: 'Configuration command failed' })

// A worker request's typed failure is expected: the worker logs its own failures. A defect here is a main-side bug,
// so it is logged and crosses as the same fixed error. A request the ledger refused because it is damaged or being
// rebuilt crosses as `LedgerUnavailable`, so the window shows the ledger's state instead of a generic error.
const readBoundary = rpcBoundary<unknown, AnalyticsCallError>({
  op: 'rpc.analytics',
  expected: error => ledgerUnavailableCause(error) ?? queryFailed(),
  unexpected: queryFailed,
})
const commandBoundary = rpcBoundary<unknown, ConfigCallError>({
  op: 'rpc.config',
  expected: error => ledgerUnavailableCause(error) ?? commandFailed(),
  unexpected: commandFailed,
})

/** The worker remains the data owner. Its typed transport already decoded each
 * result with the worker group's schemas; these handlers only translate
 * failures to the renderer group's fixed errors. */
export function analyticsHandlers(role: 'app' | 'panel' = 'app') {
  return Analytics.AnalyticsRpcGroup.toLayer(
    Effect.gen(function* () {
      const worker = yield* DbWorker
      const read = <A, E>(effect: Effect.Effect<A, E>): Effect.Effect<A, AnalyticsCallError> =>
        readBoundary.effect(effect)
      return {
        'store:views': () => read(worker['store:views']()),
        'store:projects': () => read(worker['store:projects']()),
        'store:sessions': request => read(worker['store:sessions'](request)),
        'store:session': request => read(worker['store:session'](request)),
        'store:analytics': () => read(worker['store:analytics']()),
        'overview:query': request => {
          const { scope } = request
          if (
            role === 'panel' &&
            ((scope.period !== 'today' && scope.period !== '30days') ||
              scope.provider !== undefined ||
              scope.range !== undefined)
          ) {
            return Effect.fail(new AnalyticsRpcError({ code: 'invalid-request', message: 'Invalid analytics request' }))
          }
          return read(worker['overview:query'](request))
        },
        'sessions:view': request => read(worker['sessions:view'](request)),
        'pullRequests:view': request => read(worker['pullRequests:view'](request)),
        'spend:view': request => read(worker['spend:view'](request)),
        'models:view': request => read(worker['models:view'](request)),
        'compare:view': request => read(worker['compare:view'](request)),
        'optimize:view': request => read(worker['optimize:view'](request)),
        'optimize:yield': request => read(worker['optimize:yield'](request)),
        'skills:view': request => read(worker['skills:view'](request)),
        'store:search': request => read(worker['store:search'](request)),
      }
    }),
  )
}

export function configHandlers<R>(
  configRevision: Effect.Effect<number, never, R>,
  ledgerGeneration: Effect.Effect<number, never, R> = Effect.succeed(0),
) {
  return ConfigRpcGroup.toLayer(
    Effect.gen(function* () {
      const worker = yield* DbWorker
      const command = <A, E>(effect: Effect.Effect<A, E>): Effect.Effect<A, ConfigCallError> =>
        commandBoundary.effect(effect)
      const write = <E>(effect: Effect.Effect<{ readonly ok: true }, E>) =>
        Effect.gen(function* () {
          yield* command(effect)
          // Worker events precede its acknowledgement on the same port. This revision
          // therefore includes this write, even when another window also changed config.
          return { ok: true as const, configRevision: yield* configRevision }
        })
      return {
        'models:getAliases': () => command(worker['models:getAliases']()),
        'models:addAlias': request => write(worker['models:addAlias'](request)),
        'models:removeAlias': request => write(worker['models:removeAlias'](request)),
        'models:getPriceOverrides': () => command(worker['models:getPriceOverrides']()),
        'models:setPrice': request => write(worker['models:setPrice'](request)),
        'models:removePriceOverride': request => write(worker['models:removePriceOverride'](request)),
        'cadence:get': () => command(worker['cadence:get']()),
        'cadence:set': request => command(worker['cadence:set'](request)),
        'currency:get': () => command(worker['currency:get']()),
        'currency:set': request => command(worker['currency:set'](request)),
        'currency:list': () => command(worker['currency:list']()),
        'store:status': () => command(worker['store:status']()),
        'settings:info': () => command(worker['settings:info']()),
        'settings:clear': () =>
          command(worker['settings:clear']()).pipe(
            Effect.flatMap(settings =>
              Effect.map(ledgerGeneration, generation => ({ settings, ledgerGeneration: generation })),
            ),
          ),
        'pricing:refresh': () => command(worker['pricing:refresh']()),
      }
    }),
  )
}
