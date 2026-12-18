import { expect, type Page } from '@playwright/test'

type Vertical = 'Analytics' | 'Workspace'

export async function switchVertical(window: Page, vertical: Vertical): Promise<void> {
  const tourPending = !(await isTourDone(window, vertical))
  await window.getByRole('button', { name: /^Switch application,/ }).click()
  await window.getByRole('menuitem', { name: new RegExp(`^${vertical}`) }).click()
  // Each vertical shows its own tour on the first visit, and the open modal hides the shell from the
  // accessibility tree: skip it before checking the switcher.
  if (tourPending) await skipTour(window)
  await expect(window.getByRole('button', { name: `Switch application, ${vertical}` })).toBeVisible()
}

async function isTourDone(window: Page, vertical: Vertical): Promise<boolean> {
  const key = vertical === 'Analytics' ? 'analyticsOnboarded' : 'workspaceOnboarded'
  return window.evaluate(preference => {
    try {
      const stored = JSON.parse(localStorage.getItem('watchtower:settings') ?? '{}') as {
        state?: Record<string, unknown>
      }
      return stored.state?.[preference] === true
    } catch {
      return false
    }
  }, key)
}

async function skipTour(window: Page): Promise<void> {
  const skip = window.getByRole('button', { name: 'Skip', exact: true })
  await skip.click()
  await expect(skip).toBeHidden()
}
