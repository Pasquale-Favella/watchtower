import { mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import { expect } from '@playwright/test'
import { build } from 'vite'

import { dismissOnboarding, launchApp } from './app'
import { switchVertical } from './verticals'

type Launched = Awaited<ReturnType<typeof launchApp>>

/** Opens Design in a new profile that holds one design with this many screens. */
export async function withDesign(
  screens: number,
  run: (opened: { launched: Launched; directory: string; designName: string }) => Promise<void>,
) {
  const directory = mkdtempSync(join(resolve('.'), '.watchtower-design-'))
  let launched: Launched | undefined
  try {
    await build({
      configFile: false,
      resolve: { alias: { '@': resolve('src') } },
      logLevel: 'error',
      build: {
        ssr: resolve('e2e/fixtures/designs-seed.ts'),
        outDir: join(directory, 'seed'),
        emptyOutDir: true,
        rollupOptions: { output: { format: 'es', entryFileNames: 'seed.mjs' } },
      },
    })
    const seed = (await import(
      pathToFileURL(join(directory, 'seed/seed.mjs')).href
    )) as typeof import('./fixtures/designs-seed')
    launched = await launchApp(directory, profile => seed.seedDesign(profile, directory, screens))
    const { window } = launched
    await dismissOnboarding(window)
    await window.setViewportSize({ width: 1440, height: 900 })
    await switchVertical(window, 'Design')
    await run({ launched, directory, designName: seed.DESIGN_NAME })
    expect(launched.pageErrors).toEqual([])
  } finally {
    await launched?.close()
    rmSync(directory, { recursive: true, force: true })
  }
}
