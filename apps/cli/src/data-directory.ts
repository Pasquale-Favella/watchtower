import * as Config from 'effect/Config'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as Path from 'effect/Path'

/** Electron names its `userData` directory after the desktop package, so both see the same chats. */
const DESKTOP_APP_NAME = 'watchtower-desktop'

export const homeDirectory = Config.String(process.platform === 'win32' ? 'USERPROFILE' : 'HOME')

const environment = Config.all({
  home: homeDirectory,
  appData: Config.option(Config.String('APPDATA')),
  xdgConfigHome: Config.option(Config.String('XDG_CONFIG_HOME')),
})

export const desktopDataDirectory = Effect.fn('DataDirectory.desktop')(function* (platform: NodeJS.Platform) {
  const path = yield* Path.Path
  const { home, appData, xdgConfigHome } = yield* environment
  switch (platform) {
    case 'darwin':
      return path.join(home, 'Library', 'Application Support', DESKTOP_APP_NAME)
    case 'win32':
      return path.join(
        Option.getOrElse(appData, () => path.join(home, 'AppData', 'Roaming')),
        DESKTOP_APP_NAME,
      )
    default:
      return path.join(
        Option.getOrElse(xdgConfigHome, () => path.join(home, '.config')),
        DESKTOP_APP_NAME,
      )
  }
})
