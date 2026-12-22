import * as Config from 'effect/Config'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'

import {
  type AppPaths,
  type AppSecrets,
  featuresConfig,
  type FeatureToggles,
  pathsConfig,
  secretsConfig,
} from './environment.js'

export interface AppConfigShape {
  readonly paths: AppPaths
  readonly secrets: AppSecrets
  readonly features: FeatureToggles
}

export function appConfig(defaultCacheDir: string): Config.Config<AppConfigShape> {
  return Config.all({ paths: pathsConfig(defaultCacheDir), secrets: secretsConfig, features: featuresConfig })
}

export class AppConfig extends Context.Service<AppConfig, AppConfigShape>()('watchtower/config/AppConfig') {
  /** The config pieces cannot fail, so a failure here is a defect. */
  static readonly layer = (defaultCacheDir: string): Layer.Layer<AppConfig> =>
    Layer.effect(AppConfig, Effect.map(appConfig(defaultCacheDir), AppConfig.of).pipe(Effect.orDie))

  /**
   * For a worker that receives main's paths: credentials are read from its own environment and never cross the
   * worker boundary.
   */
  static readonly layerWithPaths = (paths: AppPaths): Layer.Layer<AppConfig> =>
    Layer.effect(
      AppConfig,
      Effect.map(Config.all({ secrets: secretsConfig, features: featuresConfig }), ({ secrets, features }) =>
        AppConfig.of({ paths, secrets, features }),
      ).pipe(Effect.orDie),
    )

  static readonly layerWithValues = (values: AppConfigShape): Layer.Layer<AppConfig> =>
    Layer.succeed(AppConfig, AppConfig.of(values))
}

export const configuredCacheDir: Effect.Effect<string, never, AppConfig> = AppConfig.useSync(
  config => config.paths.cacheDir,
)

/** `pinned` lets a test hand a provider factory its own record. */
export function resolveAppPaths(pinned: AppPaths | undefined): Effect.Effect<AppPaths, never, AppConfig> {
  return pinned === undefined ? AppConfig.useSync(config => config.paths) : Effect.succeed(pinned)
}
