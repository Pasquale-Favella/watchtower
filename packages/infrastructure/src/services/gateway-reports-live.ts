import { GatewayReports } from '@watchtower/core/ports/gateway-reports'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'

import { AppConfig } from '../config/app-config.js'
import { HttpFetch } from '../ingestion/fetch-utils.js'
import { fetchVercelGatewayReportEffect } from '../provider-adapters/vercel-gateway.js'

export const GatewayReportsLive = Layer.effect(
  GatewayReports,
  Effect.gen(function* () {
    const http = yield* HttpFetch
    const config = yield* AppConfig
    return GatewayReports.of({
      enabled: config.secrets.vercelGatewayApiKey !== null,
      getReport: range =>
        fetchVercelGatewayReportEffect(range).pipe(
          Effect.provideService(HttpFetch, http),
          Effect.provideService(AppConfig, config),
        ),
    })
  }),
)
