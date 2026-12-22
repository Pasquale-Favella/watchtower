import { type ElectronApplication, expect, type Page, test } from '@playwright/test'

import { dismissOnboarding, withApp } from './app'
import { switchVertical } from './verticals'

const HEADERS = { Workspace: '[data-slot="chat-header"]', Analytics: '[data-slot="top-bar"]' } as const
const CONTROLS =
  'button, a, input, select, textarea, [role="tab"], [role="menuitem"], [role="combobox"], [contenteditable="true"]'

const appRegion = (window: Page, selector: string): Promise<string> =>
  window
    .locator(selector)
    .first()
    .evaluate(element => getComputedStyle(element).getPropertyValue('app-region'))

async function expectAlignedRows(window: Page, header: string): Promise<void> {
  const rows = await Promise.all(
    ['[data-slot="sidebar-header"]', header].map(selector => window.locator(selector).first().boundingBox()),
  )
  expect(rows.map(row => [row?.y, row?.height])).toEqual([
    [0, 48],
    [0, 48],
  ])
}

/** Labels of the visible controls that reach outside the area the native controls leave to the page. */
async function controlsUnderOverlay(window: Page): Promise<string[]> {
  return window.evaluate(selector => {
    const area = (
      navigator as Navigator & { windowControlsOverlay?: { getTitlebarAreaRect(): DOMRect } }
    ).windowControlsOverlay?.getTitlebarAreaRect()
    if (!area) return ['no window controls overlay']
    return [...document.querySelectorAll<HTMLElement>(selector)]
      .filter(element => element.checkVisibility({ visibilityProperty: true, opacityProperty: true }))
      .filter(element => {
        const box = element.getBoundingClientRect()
        if (box.width <= 1 || box.height <= 1 || box.bottom <= area.top || box.top >= area.bottom) return false
        const covered = box.left < area.left ? area.left - 1 : box.right > area.right ? area.right + 1 : undefined
        // Hit testing leaves out what a scroll container clips or a modal covers.
        return covered !== undefined && element.contains(document.elementFromPoint(covered, box.top + box.height / 2))
      })
      .map(element => element.getAttribute('aria-label') ?? element.textContent ?? element.tagName)
  }, CONTROLS)
}

const expectControlsClear = (window: Page): Promise<void> => expect.poll(() => controlsUnderOverlay(window)).toEqual([])

async function resize(app: ElectronApplication, window: Page, width: number, height: number): Promise<void> {
  await app.evaluate(
    ({ BrowserWindow }, size) => {
      BrowserWindow.getAllWindows()
        .find(item => item.webContents.getURL().endsWith('/index.html'))
        ?.setContentSize(size.width, size.height)
    },
    { width, height },
  )
  await expect.poll(() => window.evaluate(() => innerWidth)).toBe(width)
}

test('the page fills the window and its top row stays clear of the native controls', async () => {
  test.skip(process.platform === 'darwin', 'the overlay buttons are Windows and Linux only')
  await withApp(async ({ app, window }) => {
    await expect.poll(() => appRegion(window, '.titlebar-row')).toBe('drag')
    await dismissOnboarding(window)

    const frame = await app.evaluate(({ BrowserWindow }) => {
      const main = BrowserWindow.getAllWindows().find(item => item.webContents.getURL().endsWith('/index.html'))
      return { outer: main?.getBounds().y, content: main?.getContentBounds().y }
    })
    expect(frame.content).toBe(frame.outer)

    for (const vertical of ['Workspace', 'Analytics'] as const) {
      await resize(app, window, 1280, 820)
      if (vertical === 'Analytics') await switchVertical(window, vertical)
      const header = HEADERS[vertical]
      const trigger = window.locator(`${header} [data-slot="sidebar-trigger"]`)

      await expectAlignedRows(window, header)
      expect(await appRegion(window, header)).toBe('drag')
      expect(await appRegion(window, '[data-slot="sidebar-header"]')).toBe('drag')
      expect(await appRegion(window, `${header} button`)).toBe('no-drag')
      expect(await appRegion(window, '[data-slot="sidebar-header"] button')).toBe('no-drag')
      expect(await appRegion(window, '[data-slot="sidebar-rail"]')).toBe('no-drag')
      if (vertical === 'Workspace') expect(await appRegion(window, '[data-slot="chat-header-title"]')).toBe('no-drag')
      await expectControlsClear(window)

      await trigger.click()
      await expect(window.locator('[data-slot="sidebar"][data-state="collapsed"]')).toBeVisible()
      await expectAlignedRows(window, header)
      await expectControlsClear(window)
      await trigger.click()

      await window.getByRole('button', { name: 'Settings', exact: true }).click()
      expect(await appRegion(window, '[data-slot="dialog-content"]')).toBe('no-drag')
      await resize(app, window, 800, 560)
      await expectControlsClear(window)
      await window.keyboard.press('Escape')
      await expect(window.locator('[data-slot="dialog-content"]')).toBeHidden()

      await resize(app, window, 600, 640)
      await expectControlsClear(window)
      await trigger.click()
      const sidebarSheet = window.locator('[data-slot="sidebar"][data-mobile="true"]')
      await expect(sidebarSheet).toBeVisible()
      await expectControlsClear(window)
      await window.keyboard.press('Escape')
      await expect(sidebarSheet).toBeHidden()
    }

    await resize(app, window, 1280, 820)
    await switchVertical(window, 'Workspace')
    await window.getByRole('button', { name: 'Right panel', exact: true }).click()
    await expect(window.locator('[data-slot="right-panel-header"]')).toBeVisible()
    for (const width of [1280, 1000]) {
      await resize(app, window, width, 820)
      await expectAlignedRows(window, HEADERS.Workspace)
      await expectControlsClear(window)
    }
    await resize(app, window, 700, 640)
    await expect(window.locator('[data-slot="sheet-content"]')).toBeVisible()
    await expectControlsClear(window)
  })
})

const foreground = (window: Page): Promise<string> =>
  window.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--foreground').trim())

test('a theme change recolors the native controls', async () => {
  test.skip(process.platform === 'darwin', 'the overlay buttons are Windows and Linux only')
  await withApp(async ({ app, window }) => {
    await dismissOnboarding(window)
    await app.evaluate(({ BrowserWindow }) => {
      const main = BrowserWindow.getAllWindows().find(item => item.webContents.getURL().endsWith('/index.html'))
      if (!main) throw new Error('no main window')
      const applied: string[] = []
      const setTitleBarOverlay = main.setTitleBarOverlay.bind(main)
      main.setTitleBarOverlay = options => {
        applied.push(String(options.symbolColor))
        setTitleBarOverlay(options)
      }
      Object.assign(globalThis, { appliedOverlays: applied })
    })
    const applied = (): Promise<string[]> =>
      app.evaluate(() => (globalThis as typeof globalThis & { appliedOverlays: string[] }).appliedOverlays)

    await window.emulateMedia({ colorScheme: 'dark' })
    await expect.poll(applied).toHaveLength(1)
    const dark = await foreground(window)
    await window.emulateMedia({ colorScheme: 'light' })
    await expect.poll(applied).toHaveLength(2)
    const light = await foreground(window)
    expect(light).not.toBe(dark)
    expect(await applied()).toEqual([dark, light])
  })
})
