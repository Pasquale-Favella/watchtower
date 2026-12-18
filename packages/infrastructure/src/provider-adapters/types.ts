import type { ParsedProviderCall, ProbeRoot, SessionSource } from '@watchtower/shared/schemas/providers'
import type { Effect, Stream } from 'effect'
export type { ParsedProviderCall, ProbeRoot, SessionSource } from '@watchtower/shared/schemas/providers'

import type { DateRange } from '@watchtower/core/domain/observations/types'
import type { ScanPricing } from '@watchtower/core/domain/pricing/scan-pricing'
import type { GatewayReportRow } from '@watchtower/core/domain/providers/gateway-report'

import type { AppConfig } from '../config/app-config.js'

/** Effect capabilities captured once by the scan's composition root. */
export interface ProviderScanServices {
  /** Production scans supply this after loading pricing. Factories capture a
   * fallback only for direct legacy callers; remove those fallbacks when all
   * direct factory/helper and ingest callers supply scan-owned pricing. */
  readonly pricing?: ScanPricing
  readonly gatewayEnabled?: boolean
  readonly fetchGatewayReport?: (range: DateRange) => Effect.Effect<GatewayReportRow[], Error>
}

/** What each scan hands provider discovery and parsing. Cancellation is fiber
 * interruption of the scan; adapters never see an AbortSignal. */
export type ProviderScanContext = ProviderScanServices

export type SessionParser<R = never> = {
  /** Native parser path. The per-file collector supplies an Effect to count
   * rejected calls before canonical emission, without exposing raw data. */
  parseStream: (onUnparsedCall?: Effect.Effect<void>) => Stream.Stream<ParsedProviderCall, Error, R>
}

/** Provider metadata and discovery are also used by aggregate parsers such as Claude. */
export type DiscoverableProvider<R = never> = {
  name: string
  displayName: string
  // Data comes from a live API fetch (no on-disk file). Such sources can't be
  // fingerprinted or incrementally cached, so the parser re-fetches every run.
  network?: boolean
  // Source data is managed by an external process that may prune old records
  // (e.g. VS Code's OTel agent-traces.db). Cached entries for discovered paths
  // are never evicted, and orphaned entries (paths no longer discovered) are
  // kept and included in query-time aggregation so the monthly total never drops.
  durableSources?: boolean
  modelDisplayName(model: string): string
  toolDisplayName(rawTool: string): string
  /** Native discovery used by the scan and direct callers. */
  discoverSessionsEffect: (context?: ProviderScanContext) => Effect.Effect<SessionSource[], Error, AppConfig | R>
  // The exact directories/dbs discoverSessionsEffect() scans, resolved the same way.
  // Optional: providers that implement it let the diagnostic probe show and
  // existence-check the probed paths even when zero sessions are found (so
  // "tool not installed" vs "wrong override" is distinguishable).
  probeRootsEffect?(): Effect.Effect<ProbeRoot[], Error, AppConfig>
}

/** Providers with per-source session parsing expose a native Effect stream. */
export type Provider<R = never> = DiscoverableProvider<R> & {
  createSessionParser(
    source: SessionSource,
    seenKeys: Set<string>,
    dateRange?: DateRange,
    context?: ProviderScanContext,
  ): SessionParser<R>
}
