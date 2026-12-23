import type { BrowserWindow, BrowserWindowConstructorOptions, TitleBarOverlay } from 'electron'

/** The page lays its top row out from the geometry this produces, plus one pixel for the row's bottom border. */
export const TITLE_BAR_OVERLAY_HEIGHT = 47
/** macOS places the traffic lights by their corner, and Electron does not report their size. */
const TRAFFIC_LIGHT_SIZE = 14

/** The page paints behind the controls, dialog scrims included. Linux does not draw a fully transparent overlay. */
const OVERLAY: TitleBarOverlay = { color: '#01000000', height: TITLE_BAR_OVERLAY_HEIGHT }

/** The page's theme tokens stay the only source of the window's colors. */
const READ_THEME = `(() => {
  const style = getComputedStyle(document.documentElement)
  return { background: style.getPropertyValue('--background').trim(), foreground: style.getPropertyValue('--foreground').trim() }
})()`

const hasTitleBarOverlay = (platform: NodeJS.Platform): boolean => platform === 'win32' || platform === 'linux'

/** A platform without native controls over the page keeps its own frame. */
export function windowChromeOptions(
  platform: NodeJS.Platform,
): Pick<BrowserWindowConstructorOptions, 'titleBarOverlay' | 'titleBarStyle' | 'trafficLightPosition'> {
  if (platform === 'darwin') {
    const inset = Math.round((TITLE_BAR_OVERLAY_HEIGHT - TRAFFIC_LIGHT_SIZE) / 2)
    return {
      titleBarStyle: 'hiddenInset',
      trafficLightPosition: { x: inset, y: inset },
      // Exposes the traffic lights' geometry to the page.
      titleBarOverlay: { height: TITLE_BAR_OVERLAY_HEIGHT },
    }
  }
  return hasTitleBarOverlay(platform) ? { titleBarStyle: 'hidden', titleBarOverlay: OVERLAY } : {}
}

/** Colors the window and its controls like the page. */
export async function applyPageTheme(window: BrowserWindow, platform: NodeJS.Platform): Promise<void> {
  try {
    // The frame answers at once; webContents.executeJavaScript waits until the page has loaded.
    const theme = (await window.webContents.mainFrame.executeJavaScript(READ_THEME)) as {
      readonly background: string
      readonly foreground: string
    }
    if (theme.background) window.setBackgroundColor(theme.background)
    if (theme.foreground && hasTitleBarOverlay(platform))
      window.setTitleBarOverlay({ ...OVERLAY, symbolColor: theme.foreground })
  } catch {
    // The page reloaded or closed meanwhile; a reloaded page reports its theme again.
  }
}
