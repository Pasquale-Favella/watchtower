import * as Config from 'effect/Config'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'

import {
  type AppPaths,
  type AppSecrets,
  Env,
  featuresConfig,
  type FeatureToggles,
  pathsConfig,
  secretsConfig,
} from '@/infrastructure/config/environment.js'

/**
 * The startup configuration of one isolate, read once from the environment
 * through Effect `Config` and the `ConfigProvider` of the composition root.
 *
 * It is composed from the pieces in `environment.ts`: the path snapshot the
 * sync provider seams read (`paths`), credentials (`secrets`, always
 * `Redacted`) and behaviour switches (`features`). A consumer that needs one
 * section reads that section; nothing here re-reads `process.env`.
 */
export interface AppConfigShape {
  readonly paths: AppPaths
  readonly secrets: AppSecrets
  readonly features: FeatureToggles
}

/** The whole config as one `Config`; the root supplies where the cache lives by default. */
export function appConfig(defaultCacheDir: string): Config.Config<AppConfigShape> {
  return Config.all({ paths: pathsConfig(defaultCacheDir), secrets: secretsConfig, features: featuresConfig })
}

export class AppConfig extends Context.Service<AppConfig, AppConfigShape>()('watchtower/config/AppConfig') {
  /** Reads the environment once when the layer is built. The pieces cannot fail, so a failure is a defect. */
  static readonly layer = (defaultCacheDir: string): Layer.Layer<AppConfig> =>
    Layer.effect(AppConfig, Effect.map(appConfig(defaultCacheDir), AppConfig.of).pipe(Effect.orDie))

  static readonly layerWithValues = (values: AppConfigShape): Layer.Layer<AppConfig> =>
    Layer.succeed(AppConfig, AppConfig.of(values))
}

/** `Env` as a view of `AppConfig`, so a root that holds `AppConfig` reads the environment once. */
export const EnvFromAppConfig: Layer.Layer<Env, never, AppConfig> = Layer.effect(
  Env,
  Effect.gen(function* () {
    const config = yield* AppConfig
    return Env.of({
      vercelGatewayApiKey: config.secrets.vercelGatewayApiKey,
      pricingCacheTtlMs: config.features.pricingCacheTtlMs,
    })
  }),
)
