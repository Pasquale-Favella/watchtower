import * as Context from 'effect/Context'
import type * as Effect from 'effect/Effect'

import type { GatewayReportRow } from '@/core/domain/providers/gateway-report.js'
import type { DateRange } from '@/core/domain/observations/types.js'

export class GatewayReports extends Context.Service<
  GatewayReports,
  {
    readonly enabled: boolean
    /** Interrupting the caller cancels the request. */
    readonly getReport: (range: DateRange) => Effect.Effect<GatewayReportRow[]>
  }
>()('watchtower/application/GatewayReports') {}
