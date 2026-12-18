import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Redacted from 'effect/Redacted'

import { AppConfig } from '../../src/infrastructure/config/app-config.js'
import { type AppPaths, appPathsFromEnv, defaultCacheDir } from '../../src/infrastructure/config/environment.js'

/**
 * This process's path record, read from the environment the way a root without main's record reads it (empty strings
 * kept). Read on each call, so a test that sets an env var before calling sees it.
 */
export function ambientAppPaths(): AppPaths {
  return appPathsFromEnv(name => process.env[name], defaultCacheDir())
}

/** The ambient record with some fields replaced (`{ cacheDir }`, `{ overrides }`, …). */
export function appPathsWith(fields: Partial<AppPaths>): AppPaths {
  return { ...ambientAppPaths(), ...fields }
}

/**
 * `AppConfig` as the db-worker builds it: paths from the environment (read when the layer is built), secrets and
 * feature switches from the ambient `ConfigProvider` (the process environment unless a test provides another one).
 */
export const ambientAppConfig: Layer.Layer<AppConfig> = Layer.suspend(() => AppConfig.layerWithPaths(ambientAppPaths()))

/** `AppConfig` whose paths are the ambient record with `fields` replaced; secrets and switches as in `ambientAppConfig`. */
export function appConfigWithPaths(fields: Partial<AppPaths>): Layer.Layer<AppConfig> {
  return Layer.suspend(() => AppConfig.layerWithPaths(appPathsWith(fields)))
}

/** Provides {@link appConfigWithPaths} to an Effect: `effect.pipe(withAppPaths({ cacheDir }))`. */
export function withAppPaths(
  fields: Partial<AppPaths>,
): <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, Exclude<R, AppConfig>> {
  return effect => Effect.provide(effect, appConfigWithPaths(fields))
}

/** The two values Effect consumers read, as plain test inputs. */
export interface AppConfigTestValues {
  readonly vercelGatewayApiKey: Redacted.Redacted<string> | null
  readonly pricingCacheTtlMs: number
}

/** A fixed `AppConfig`: the given secret and TTL, the ambient paths, no other feature switch. */
export function appConfigWithValues(values: AppConfigTestValues): Layer.Layer<AppConfig> {
  return Layer.suspend(() =>
    AppConfig.layerWithValues({
      paths: ambientAppPaths(),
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
