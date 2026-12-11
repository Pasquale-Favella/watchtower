import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Redacted from 'effect/Redacted'

import { AppConfig } from '../../src/infrastructure/config/app-config.js'
import { appPaths } from '../../src/infrastructure/config/environment.js'

/**
 * `AppConfig` as the db-worker builds it: paths from the installed snapshot, secrets and feature switches from the
 * ambient `ConfigProvider` (the process environment unless a test provides another one).
 */
export const ambientAppConfig: Layer.Layer<AppConfig> = Layer.suspend(() => AppConfig.layerWithPaths(appPaths()))

/** The two values Effect consumers read, as plain test inputs. */
export interface AppConfigTestValues {
  readonly vercelGatewayApiKey: Redacted.Redacted<string> | null
  readonly pricingCacheTtlMs: number
}

/** A fixed `AppConfig`: the given secret and TTL, the snapshot's paths, no other feature switch. */
export function appConfigWithValues(values: AppConfigTestValues): Layer.Layer<AppConfig> {
  return Layer.suspend(() =>
    AppConfig.layerWithValues({
      paths: appPaths(),
      secrets: { vercelGatewayApiKey: values.vercelGatewayApiKey },
      features: { pricingCacheTtlMs: values.pricingCacheTtlMs },
    }),
  )
}

/**
 * Gateway-key-only fake for consumers that never touch the pricing cache. Its `Infinity` TTL is a pinned value, not
 * the default: a gateway-key consumer does not assert on expiry either way.
 */
export function appConfigWithGatewayKey(key: string | null): Layer.Layer<AppConfig> {
  return appConfigWithValues({
    vercelGatewayApiKey: key === null ? null : Redacted.make(key),
    pricingCacheTtlMs: Infinity,
  })
}

/** The two values Effect consumers read, as they read them out of `AppConfig`. */
export const readConfigValues: Effect.Effect<AppConfigTestValues, never, AppConfig> = Effect.gen(function* () {
  const config = yield* AppConfig
  return {
    vercelGatewayApiKey: config.secrets.vercelGatewayApiKey,
    pricingCacheTtlMs: config.features.pricingCacheTtlMs,
  }
})
