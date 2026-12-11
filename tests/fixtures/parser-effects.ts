import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem'
import * as Effect from 'effect/Effect'

import { Env } from '../../src/infrastructure/config/environment.js'
import { HttpFetch } from '../../src/infrastructure/ingestion/fetch-utils.js'
import { type DeltaHandler, parseAllSessionsEffect } from '../../src/infrastructure/ingestion/parser.js'
import type { ProviderScanServices } from '../../src/infrastructure/provider-adapters/types.js'
import type { DateRange, ProjectSummary } from '../../src/core/domain/observations/types.js'
import type { ScanDelta } from '../../src/shared/schemas/scan.js'

type PromiseDeltaHandler = (delta: ScanDelta, pricing?: Parameters<DeltaHandler>[1]) => void | Promise<void>

/** Run the native parser with the production runtime services at the test boundary. */
export function runParseAllSessionsForTest(
  dateRange?: DateRange,
  providerFilter?: string,
  onDelta?: PromiseDeltaHandler,
  onUnparsed?: (provider: string, count: number) => void,
  services: ProviderScanServices = {},
): Promise<ProjectSummary[]> {
  const nativeDelta: DeltaHandler | undefined = onDelta
    ? (delta, pricing) =>
        Effect.acquireUseRelease(
          Effect.sync(() => {
            const promise = Promise.resolve().then(() => {
              return onDelta(delta, pricing)
            })
            const drain = promise.then(
              () => undefined,
              () => undefined,
            )
            return { promise, drain }
          }),
          owned =>
            Effect.tryPromise({
              try: () => owned.promise,
              catch: cause => (cause instanceof Error ? cause : new Error(String(cause), { cause })),
            }),
          owned => Effect.void.pipe(Effect.ensuring(Effect.promise(() => owned.drain))),
        )
    : undefined

  return Effect.runPromise(
    parseAllSessionsEffect(dateRange, providerFilter, nativeDelta, onUnparsed, services).pipe(
      Effect.provide(Env.layer),
      Effect.provide(HttpFetch.layerWithFetch(globalThis.fetch)),
      Effect.provide(NodeFileSystem.layer),
    ),
  )
}
