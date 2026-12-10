import { expect, type Locator, type Page, test } from '@playwright/test'

import { dismissOnboarding, expectSingleMainWindow, waitForAnyVisible, withApp } from './app'
import { switchVertical } from './verticals'

/**
 * Section walk (tracks #133): every sidebar destination renders its view
 * without renderer errors, on whatever host data the read-only boot scan
 * finds. Markers are data-independent — one locator per possible view state
 * (content OR empty), never values, counts, or URLs (memory-history router).
 *
 * The list mirrors the app's section order (NAV_SECTIONS in
 * src/renderer/platform/shortcuts.ts) by label on purpose: e2e stays out of
 * the renderer module graph (node context, no `@` alias), so a new Section
 * updates this map plus the registry — the Record type keeps the map
 * exhaustive.
 */
const SECTIONS = [
  'Overview',
  'Sessions',
  'Pull requests',
  'Spend',
  'Optimize',
  'Models',
  'Compare',
  'Coach & Skills',
  'Settings',
] as const

type SectionName = (typeof SECTIONS)[number]

const MARKERS: Record<SectionName, (window: Page) => Locator[]> = {
  Overview: window => [window.getByText('Total spend', { exact: true })],
  Sessions: window => [
    window.getByRole('textbox', { name: 'Search sessions' }),
    window.getByText('No sessions in this range yet.'),
  ],
  'Pull requests': window => [window.getByText('Attributed pull requests'), window.getByText(/PR links are captured/)],
  Spend: window => [window.getByText('Daily spend by model'), window.getByText('No model spend in this range yet.')],
  // Readiness is independent of the number or type of findings.
  Optimize: window => [window.getByRole('tab', { name: /^Waste/ })],
  Models: window => [window.getByRole('tab', { name: 'By model' })],
  Compare: window => [
    window.getByRole('combobox', { name: 'First model' }),
    window.getByText('Need at least two models with usage in this range to compare.'),
  ],
  'Coach & Skills': window => [
    window.getByRole('region', { name: 'Coach & Skills' }).getByRole('heading', { name: 'Coach & Skills', level: 2 }),
  ],
  Settings: window => [window.getByRole('navigation', { name: 'Settings groups' })],
}

test('every section renders without errors', async () => {
  await withApp(async ({ app, window }) => {
    await expect(window).toHaveTitle(/Watchtower/)
    await dismissOnboarding(window)
    await switchVertical(window, 'Analytics')

    for (const nav of SECTIONS) {
      await window.getByRole('button', { name: nav, exact: true }).click()
      await waitForAnyVisible(MARKERS[nav](window))
      if (nav === 'Coach & Skills') {
        const coach = window.getByRole('region', { name: 'Coach & Skills' })
        // A new coach chat has no in-chat header: the top bar carries the title and New chat appears once a chat exists.
        await expect(coach.getByRole('button', { name: 'New chat' })).toHaveCount(0)
        await expect(coach.getByRole('button', { name: 'Agent and model' })).toBeVisible()
        await expect(coach.getByRole('button', { name: /conversation details|terminal|right panel/i })).toHaveCount(0)
      }
      if (nav === 'Optimize') {
        await window.getByRole('tab', { name: 'Outcomes', exact: true }).click()
        await expect(window.getByRole('heading', { name: 'Delivery evidence', exact: true })).toBeVisible()
        await expect(window.getByRole('group', { name: 'Filter delivery outcomes' })).toBeVisible()
        await window.getByRole('button', { name: /^Unknown/ }).click()
        await expect(window.getByRole('button', { name: /^Unknown/ })).toHaveAttribute('aria-pressed', 'true')
        await window.getByRole('button', { name: /^All outcomes/ }).click()
        await window.locator('details').first().locator('summary').click()
        await window.screenshot({ path: 'test-results/optimize-outcomes.png', fullPage: true })
        await window.getByRole('tab', { name: 'Reverts', exact: true }).click()
        await expect(window.getByRole('heading', { name: 'Sessions with reverted changes' })).toBeVisible()
        await window.getByRole('tab', { name: /^Waste/ }).click()
        await expect(window.getByRole('heading', { name: 'Review opportunities' })).toBeVisible()
      }
    }

    await expectSingleMainWindow(app)
  })
})
