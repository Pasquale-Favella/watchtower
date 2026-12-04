import { readdirSync, readFileSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, URL } from 'node:url'
import { transformAsync } from '@babel/core'
import type { Plugin } from 'vite'
import { defineConfig } from 'vitest/config'
import { reactCompilerBabelPlugin } from './react-compiler.config'

// Renderer code and the tests that render it run through the same React Compiler transform as the app build, so a
// test sees the compiled components and hooks. Main, worker and Node-only tests skip Babel entirely.
const renderingTests = new Set(
  readdirSync('tests').filter(
    name => name.endsWith('.test.ts') && /from 'react(?:-dom)?(?:\/[\w-]+)?'/.test(readFileSync(join('tests', name), 'utf8')),
  ),
)
function compiled(path: string): boolean {
  const normalized = path.replaceAll('\\', '/')
  const test = /\/tests\/([^/]+)$/.exec(normalized)?.[1]
  return /\/src\/renderer\/.*\.[jt]sx?$/.test(normalized) || (test !== undefined && renderingTests.has(test))
}

// @vitejs/plugin-react drops the compiler from SSR transforms, and Vitest's Node environment transforms every module
// for SSR, so the compiler runs here on its own, before esbuild strips types and JSX.
const reactCompiler: Plugin = {
  name: 'watchtower:react-compiler',
  enforce: 'pre',
  async transform(code, id) {
    const [path = ''] = id.split('?')
    if (path.includes('/node_modules/') || !compiled(path)) return null
    const result = await transformAsync(code, {
      filename: path,
      babelrc: false,
      configFile: false,
      parserOpts: { plugins: path.endsWith('x') ? ['typescript', 'jsx'] : ['typescript'] },
      plugins: [reactCompilerBabelPlugin],
      sourceMaps: true,
    })
    return result?.code ? { code: result.code, map: result.map } : null
  },
}

export default defineConfig({
  plugins: [reactCompiler],
  resolve: {
    // Every process uses the same source-root alias as TypeScript and Electron Vite.
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  test: {
    include: ['tests/**/*.test.ts'],
    // Bound native SQLite/process fixture contention on large development hosts.
    maxWorkers: Math.min(4, availableParallelism()),
    // Bound stalled tests in real time. Virtual-time tests also use
    // runEffectTest to interrupt parked fibers; longer integration tests
    // must set their own explicit timeout.
    testTimeout: 20_000,
    // Any non-loopback connection fails the test, even when the code under test swallows the error.
    setupFiles: ['tests/support/refuse-network.setup.ts'],
  }
})
