import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Redacted from 'effect/Redacted'

import { AppConfig } from '../../src/config/app-config.js'
import { type AppPaths, appPathsFromEnv, defaultCacheDir } from '../../src/config/environment.js'

/** Read on each call, so a test that sets an env var before calling sees it. */
export function ambientAppPaths(): AppPaths {
  return appPathsFromEnv(name => process.env[name], defaultCacheDir())
}

export function appPathsWith(fields: Partial<AppPaths>): AppPaths {
  return { ...ambientAppPaths(), ...fields }
}

/** Paths are read when the layer is built; secrets and feature switches come from the ambient `ConfigProvider`. */
export const ambientAppConfig: Layer.Layer<AppConfig> = Layer.suspend(() => AppConfig.layerWithPaths(ambientAppPaths()))

export function appConfigWithPaths(fields: Partial<AppPaths>): Layer.Layer<AppConfig> {
  return Layer.suspend(() => AppConfig.layerWithPaths(appPathsWith(fields)))
}

export function withAppPaths(
  fields: Partial<AppPaths>,
): <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, Exclude<R, AppConfig>> {
  return effect => Effect.provide(effect, appConfigWithPaths(fields))
}

export interface AppConfigTestValues {
  readonly vercelGatewayApiKey: Redacted.Redacted<string> | null
  readonly pricingCacheTtlMs: number
}

/** Uses the ambient paths and no other feature switch. */
export function appConfigWithValues(values: AppConfigTestValues): Layer.Layer<AppConfig> {
  return Layer.suspend(() =>
    AppConfig.layerWithValues({
      paths: ambientAppPaths(),
      secrets: { vercelGatewayApiKey: values.vercelGatewayApiKey },
      features: { pricingCacheTtlMs: values.pricingCacheTtlMs },
    }),
  )
}

/** For consumers that never touch the pricing cache: the `Infinity` TTL is a pinned value, not the default. */
export function appConfigWithGatewayKey(key: string | null): Layer.Layer<AppConfig> {
  return appConfigWithValues({
    vercelGatewayApiKey: key === null ? null : Redacted.make(key),
    pricingCacheTtlMs: Infinity,
  })
}

export const readConfigValues: Effect.Effect<AppConfigTestValues, never, AppConfig> = Effect.gen(function* () {
  const config = yield* AppConfig
  return {
    vercelGatewayApiKey: config.secrets.vercelGatewayApiKey,
    pricingCacheTtlMs: config.features.pricingCacheTtlMs,
  }
})
