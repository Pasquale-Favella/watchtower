import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { _electron as electron, expect, type Page, test } from '@playwright/test'
import type { UpdateStatus } from '@watchtower/shared/schemas/updates'
import { build } from 'vite'

import { dismissOnboarding, withApp } from './app'
import { switchVertical } from './verticals'

interface FixtureGlobal {
  readonly lifecycleProbe: {
    readonly counts: { readonly unexpectedRequests: readonly string[]; readonly rpcConnects: number }
    diagnostics(): { readonly navigationReadiness: string }
    showSidebarUpdate(): void
    showUpdatesPane(): void
    publishUpdate(status: UpdateStatus): void
  }
}

/** An app update the release fixture can publish: available, with notes the popover and About can show. */
const AVAILABLE_RELEASE: UpdateStatus = {
  revision: 1,
  currentVersion: '0.2.0',
  latestVersion: '0.3.0',
  updateAvailable: true,
  tag: 'v0.3.0',
  phase: 'available',
  installSupported: true,
  progress: null,
  message: null,
  releaseName: 'Providers settings',
  releaseNotes: 'Harness settings and a Providers pane.\n\n- Enable, rename and configure every Harness',
  releaseDate: '2026-11-25T00:00:00Z',
  checkedAt: '2026-11-25T09:00:00Z',
}

test('the sidebar keeps Settings and Updates icon buttons in both verticals', async () => {
  await withApp(async ({ window }) => {
    await dismissOnboarding(window)
    await expect(window.getByRole('button', { name: 'Settings', exact: true })).toBeVisible()
    await expect(window.getByRole('button', { name: 'Updates', exact: true })).toBeVisible()
    await switchVertical(window, 'Analytics')
    await expect(window.getByRole('button', { name: 'Settings', exact: true })).toBeVisible()
    await expect(window.getByRole('button', { name: 'Updates', exact: true })).toBeVisible()
  })
})

// The dev build reports the updater as unsupported, so an available update cannot be reached through the real app.
// The lifecycle fixture renders the real sidebar button and About section and publishes update status through the
// same lifecycle channel, which is the only fake-update mechanism the e2e suite has.
test("an available update shows its release notes under What's new in the sidebar and About", async () => {
  const directory = mkdtempSync(join(tmpdir(), 'watchtower-sidebar-updates-'))
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    await build({
      configFile: false,
      root: resolve('e2e/fixtures'),
      base: './',
      esbuild: { jsx: 'automatic' },
      define: { 'process.env.NODE_ENV': JSON.stringify('development') },
      resolve: { alias: { '@': resolve('src') } },
      logLevel: 'error',
      build: {
        outDir: join(directory, 'renderer'),
        minify: false,
        rollupOptions: { input: resolve('e2e/fixtures/renderer-lifecycle.html') },
      },
    })
    app = await electron.launch({
      args: [
        ...(process.platform === 'linux' ? ['--no-sandbox'] : []),
        resolve('e2e/fixtures/renderer-lifecycle-main.mjs'),
        join(directory, 'renderer/renderer-lifecycle.html'),
        `--user-data-dir=${join(directory, 'profile')}`,
      ],
    })
    const page: Page = await app.firstWindow()
    const pageErrors: string[] = []
    page.on('pageerror', error => pageErrors.push(error.message))

    await expect
      .poll(() =>
        page.evaluate(
          () => (globalThis as unknown as Partial<FixtureGlobal>).lifecycleProbe?.diagnostics().navigationReadiness,
        ),
      )
      .toBe('ready')
    await page.evaluate(() => (globalThis as unknown as FixtureGlobal).lifecycleProbe.showSidebarUpdate())
    await page.evaluate(
      status => (globalThis as unknown as FixtureGlobal).lifecycleProbe.publishUpdate(status),
      AVAILABLE_RELEASE,
    )

    const updates = page.getByRole('button', { name: 'Updates', exact: true })
    await expect(updates).toHaveAttribute('data-update-action', 'download')
    await updates.hover()
    await expect(page.getByText("What's new", { exact: true })).toBeVisible()
    await expect(page.getByText('Providers settings', { exact: true })).toBeVisible()
    await expect(page.getByText('Enable, rename and configure every Harness', { exact: true })).toBeVisible()

    await page.mouse.move(0, 0)
    await page.evaluate(() => (globalThis as unknown as FixtureGlobal).lifecycleProbe.showUpdatesPane())
    await page.getByRole('button', { name: "What's new", exact: true }).click()
    const notes = page.getByRole('dialog', { name: "What's new", exact: true })
    await expect(notes).toBeVisible()
    await expect(notes.getByText('Enable, rename and configure every Harness', { exact: true })).toBeVisible()
    expect(pageErrors).toEqual([])
    // A request the fixture cannot answer drops the connection, and an update published while it reconnects is lost.
    expect(
      await page.evaluate(() => {
        const { unexpectedRequests, rpcConnects } = (globalThis as unknown as FixtureGlobal).lifecycleProbe.counts
        return { unexpectedRequests, rpcConnects }
      }),
    ).toEqual({ unexpectedRequests: [], rpcConnects: 1 })
  } finally {
    await app?.close()
    rmSync(directory, { recursive: true, force: true })
  }
})
