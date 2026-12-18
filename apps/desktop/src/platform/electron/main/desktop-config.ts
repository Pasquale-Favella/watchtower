import { optionalEnvString } from '@watchtower/infrastructure/config/environment'
import * as Config from 'effect/Config'

/** What the Electron shell reads from its own launch environment. */
export interface DesktopConfig {
  /** The dev server electron-vite starts; unset in a packaged app, which loads the built renderer. */
  readonly rendererUrl: string | undefined
  /** Set by the AppImage runtime to the image's path; the Linux updater replaces that file. */
  readonly appImage: string | undefined
}

export const desktopConfig: Config.Config<DesktopConfig> = Config.all({
  rendererUrl: optionalEnvString('ELECTRON_RENDERER_URL'),
  appImage: optionalEnvString('APPIMAGE'),
})
