import type { ParsedProviderCall, ProbeRoot, SessionSource } from '@watchtower/shared/schemas/providers'
import type { Effect, Stream } from 'effect'
export type { ParsedProviderCall, ProbeRoot, SessionSource } from '@watchtower/shared/schemas/providers'

import type { DateRange } from '@watchtower/core/domain/observations/types'
import type { ScanPricing } from '@watchtower/core/domain/pricing/scan-pricing'
import type { GatewayReportRow } from '@watchtower/core/domain/providers/gateway-report'

import type { AppConfig } from '../config/app-config.js'

export interface ProviderScanServices {
  /** Scans supply this after loading prices; only direct callers fall back to a capture made by the factory. */
  readonly pricing?: ScanPricing
  readonly gatewayEnabled?: boolean
  readonly fetchGatewayReport?: (range: DateRange) => Effect.Effect<GatewayReportRow[], Error>
}

/** Cancellation is fiber interruption; adapters never see an AbortSignal. */
export type ProviderScanContext = ProviderScanServices

export type SessionParser<R = never> = {
  /** `onUnparsedCall` counts a rejected call without exposing its data. */
  parseStream: (onUnparsedCall?: Effect.Effect<void>) => Stream.Stream<ParsedProviderCall, Error, R>
}

export type DiscoverableProvider<R = never> = {
  name: string
  displayName: string
  // Live API data with no file: it cannot be fingerprinted, so it is fetched on every run.
  network?: boolean
  // The tool may prune its own old records, so cached entries are never evicted and still count when their source
  // is gone.
  durableSources?: boolean
  modelDisplayName(model: string): string
  toolDisplayName(rawTool: string): string
  discoverSessionsEffect: (context?: ProviderScanContext) => Effect.Effect<SessionSource[], Error, AppConfig | R>
  // The locations discovery scans, so a diagnostic can tell a missing tool from a wrong override.
  probeRootsEffect?(): Effect.Effect<ProbeRoot[], Error, AppConfig>
}

export type Provider<R = never> = DiscoverableProvider<R> & {
  createSessionParser(
    source: SessionSource,
    seenKeys: Set<string>,
    dateRange?: DateRange,
    context?: ProviderScanContext,
  ): SessionParser<R>
}
