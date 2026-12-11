import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as FileSystem from 'effect/FileSystem'
import * as Layer from 'effect/Layer'

import { ScanSources } from '@/core/ports/ingestion.js'
import { Env } from '@/infrastructure/config/environment.js'
import { HttpFetch } from '@/infrastructure/ingestion/fetch-utils.js'
import { runScan } from '@/infrastructure/ingestion/scan.js'
import { OperationalLog } from '@/infrastructure/logging/operational-log.js'

export const ScanSourcesLive = Layer.effect(
  ScanSources,
  Effect.gen(function* () {
    // Only the scan's own services are carried over; the caller's fiber keeps its logger, tracer and scope.
    const services = Context.pick(
      Env,
      OperationalLog,
      HttpFetch,
      FileSystem.FileSystem,
    )(yield* Effect.context<Env | OperationalLog | HttpFetch | FileSystem.FileSystem>())
    return ScanSources.of({
      run: (...args) => runScan(...args).pipe(Effect.provide(services)),
    })
  }),
)
