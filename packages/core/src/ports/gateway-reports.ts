import * as Context from 'effect/Context'
import type * as Effect from 'effect/Effect'

import type { DateRange } from '../domain/observations/types.js'
import type { GatewayReportRow } from '../domain/providers/gateway-report.js'

export class GatewayReports extends Context.Service<
  GatewayReports,
  {
    readonly enabled: boolean
    /** Interrupting the caller cancels the request. */
    readonly getReport: (range: DateRange) => Effect.Effect<GatewayReportRow[]>
  }
>()('watchtower/application/GatewayReports') {}
