import { optionalEnvString } from '@watchtower/infrastructure/config/environment'
import * as Config from 'effect/Config'
import * as ConfigProvider from 'effect/ConfigProvider'
import * as Effect from 'effect/Effect'

/** What the Electron shell reads from its own launch environment. */
export interface DesktopConfig {
  /** The dev server electron-vite starts; unset in a packaged app, which loads the built renderer. */
  readonly rendererUrl: string | undefined
  /** Set by the AppImage runtime to the image's path; the Linux updater replaces that file. */
  readonly appImage: string | undefined
  /** Development only: the built server entry to launch instead of the one beside the shell (ADR 0060). */
  readonly serverEntry: string | undefined
}

export const desktopConfig: Config.Config<DesktopConfig> = Config.all({
  rendererUrl: optionalEnvString('ELECTRON_RENDERER_URL'),
  appImage: optionalEnvString('APPIMAGE'),
  serverEntry: optionalEnvString('WATCHTOWER_SERVER_ENTRY'),
})

/** The shell reads the live `process.env`, as the server does, keeping Node's case-insensitive lookup on Windows. */
const shellConfigProvider = ConfigProvider.fromEnvRecord(process.env, { preserveEmptyStrings: true })

/** The Electron shell's launch settings, read synchronously for module-level wiring in the main entry. */
export function loadDesktopConfig(configProvider: ConfigProvider.ConfigProvider = shellConfigProvider): DesktopConfig {
  return Effect.runSync(desktopConfig.parse(configProvider))
}
