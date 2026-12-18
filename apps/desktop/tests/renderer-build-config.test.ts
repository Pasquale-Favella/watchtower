import { globSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'

import { describe, expect, it } from 'vitest'

import config from '../electron.vite.config'
import { useStableHandler } from '../src/renderer/platform/hooks/use-stable-handler.js'

const rendererRoot = resolve('src/renderer')
const posix = (path: string) => path.replaceAll('\\', '/')

/** Every module the renderer starts as a worker through `new Worker(new URL(...))`, relative to the renderer root. */
function workerModules(): readonly string[] {
  return globSync('**/*.{ts,tsx}', { cwd: rendererRoot }).flatMap(file =>
    [
      ...readFileSync(join(rendererRoot, file), 'utf8').matchAll(/new (?:Shared)?Worker\(\s*new URL\(\s*'([^']+)'/g),
    ].map(([, url = '']) => posix(relative(rendererRoot, resolve(rendererRoot, dirname(file), url)))),
  )
}

describe('renderer build configuration', () => {
  it('scans every worker module for dev dependencies, so a worker start does not make Vite reload the window', () => {
    const { renderer } = config as { renderer?: { optimizeDeps?: { entries?: string | string[] } } }
    const entries = renderer?.optimizeDeps?.entries ?? []
    const scanned = new Set(globSync(entries, { cwd: rendererRoot }).map(posix))
    const workers = workerModules()

    expect(workers.length).toBeGreaterThan(0)
    expect(workers.filter(path => !scanned.has(path))).toEqual([])
    expect([...scanned]).toEqual(expect.arrayContaining(['index.html', 'orb.html', 'orb-panel.html']))
  })

  it('runs renderer code through the React Compiler, as the app build does', () => {
    // Compiled functions read and write their memo cache slots as $[0], $[1], ...
    expect(String(useStableHandler)).toMatch(/\$\[0\]/)
  })
})
