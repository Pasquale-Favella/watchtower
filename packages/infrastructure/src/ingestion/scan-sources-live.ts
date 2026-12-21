import { ScanSources } from '@watchtower/core/ports/ingestion'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as FileSystem from 'effect/FileSystem'
import * as Layer from 'effect/Layer'

import { AppConfig } from '../config/app-config.js'
import { OperationalLog } from '../logging/operational-log.js'
import { HttpFetch } from './fetch-utils.js'
import { runScan } from './scan.js'

export const ScanSourcesLive = Layer.effect(
  ScanSources,
  Effect.gen(function* () {
    // Only the scan's own services are carried over; the caller's fiber keeps its logger, tracer and scope.
    const services = Context.pick(
      AppConfig,
      OperationalLog,
      HttpFetch,
      FileSystem.FileSystem,
    )(yield* Effect.context<AppConfig | OperationalLog | HttpFetch | FileSystem.FileSystem>())
    return ScanSources.of({
      run: (...args) => runScan(...args).pipe(Effect.provide(services)),
    })
  }),
)
