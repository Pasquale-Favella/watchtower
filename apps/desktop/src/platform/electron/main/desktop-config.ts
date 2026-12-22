import { optionalEnvString } from '@watchtower/infrastructure/config/environment'
import * as Config from 'effect/Config'
import * as ConfigProvider from 'effect/ConfigProvider'
import * as Effect from 'effect/Effect'

export interface DesktopConfig {
  /** Unset in a packaged app, which loads the built renderer. */
  readonly rendererUrl: string | undefined
  /** The image's path, set by the AppImage runtime; the Linux updater replaces that file. */
  readonly appImage: string | undefined
  /** Development only (ADR 0060). */
  readonly serverEntry: string | undefined
}

export const desktopConfig: Config.Config<DesktopConfig> = Config.all({
  rendererUrl: optionalEnvString('ELECTRON_RENDERER_URL'),
  appImage: optionalEnvString('APPIMAGE'),
  serverEntry: optionalEnvString('WATCHTOWER_SERVER_ENTRY'),
})

/** The live `process.env` keeps Node's case-insensitive lookup on Windows. */
const shellConfigProvider = ConfigProvider.fromEnvRecord(process.env, { preserveEmptyStrings: true })

export function loadDesktopConfig(configProvider: ConfigProvider.ConfigProvider = shellConfigProvider): DesktopConfig {
  return Effect.runSync(desktopConfig.parse(configProvider))
}
