import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import type { BrowserWindow } from 'electron'
import { describe, expect, it, vi } from 'vitest'

import {
  applyPageTheme,
  TITLE_BAR_OVERLAY_HEIGHT,
  windowChromeOptions,
} from '../src/platform/electron/main/window-chrome.js'

const css = readFileSync(join(import.meta.dirname, '../src/renderer/assets/main.css'), 'utf8')

function fakeWindow(readTheme: () => Promise<unknown>) {
  const window = {
    webContents: { mainFrame: { executeJavaScript: readTheme } },
    setBackgroundColor: vi.fn(),
    setTitleBarOverlay: vi.fn(),
  }
  return { window, native: window as unknown as BrowserWindow }
}

describe('window chrome', () => {
  it('has the same row height in the stylesheet for a window without the overlay', () => {
    expect(css).toContain(`env(titlebar-area-height, ${TITLE_BAR_OVERLAY_HEIGHT}px)`)
  })

  it.each(['win32', 'linux'] as const)('draws the native controls over the page on %s', platform => {
    expect(windowChromeOptions(platform)).toMatchObject({
      titleBarStyle: 'hidden',
      titleBarOverlay: { height: TITLE_BAR_OVERLAY_HEIGHT },
    })
  })

  it('centers the traffic lights in the row on macOS', () => {
    const { trafficLightPosition, titleBarStyle } = windowChromeOptions('darwin')
    expect(titleBarStyle).toBe('hiddenInset')
    expect(Math.abs((trafficLightPosition?.y ?? 0) * 2 + 14 - TITLE_BAR_OVERLAY_HEIGHT)).toBeLessThanOrEqual(1)
  })

  it('keeps the native frame on other platforms', () => {
    expect(windowChromeOptions('freebsd')).toEqual({})
  })

  it('colors the window and its controls from the page theme', async () => {
    const { window, native } = fakeWindow(async () => ({ background: '#123456', foreground: '#abcdef' }))
    await applyPageTheme(native, 'win32')
    expect(window.setBackgroundColor).toHaveBeenCalledWith('#123456')
    expect(window.setTitleBarOverlay).toHaveBeenCalledWith(
      expect.objectContaining({ symbolColor: '#abcdef', height: TITLE_BAR_OVERLAY_HEIGHT }),
    )
  })

  it('leaves the traffic lights alone on macOS', async () => {
    const { window, native } = fakeWindow(async () => ({ background: '#123456', foreground: '#abcdef' }))
    await applyPageTheme(native, 'darwin')
    expect(window.setBackgroundColor).toHaveBeenCalledOnce()
    expect(window.setTitleBarOverlay).not.toHaveBeenCalled()
  })

  it('survives a page that goes away while its theme is read', async () => {
    const { window, native } = fakeWindow(() => Promise.reject(new Error('gone')))
    await expect(applyPageTheme(native, 'win32')).resolves.toBeUndefined()
    expect(window.setBackgroundColor).not.toHaveBeenCalled()
  })
})
