import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'

import { GatewayReports } from '@/core/ports/gateway-reports.js'
import { AppConfig } from '@/infrastructure/config/app-config.js'
import { HttpFetch } from '@/infrastructure/ingestion/fetch-utils.js'
import { fetchVercelGatewayReportEffect } from '@/infrastructure/provider-adapters/vercel-gateway.js'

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
