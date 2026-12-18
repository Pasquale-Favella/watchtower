import { defineConfig } from 'vitest/config'

import { projectTestOptions } from './vitest.shared'

const tooling = projectTestOptions('tooling', import.meta.dirname)

// One run over every workspace package. `pnpm --filter <package> test` runs a single package with its own config.
export default defineConfig({
  test: {
    maxWorkers: tooling.maxWorkers,
    projects: [
      'packages/*',
      'apps/*',
      // Repository tooling: CI scripts and the ESLint rules under scripts/.
      { test: tooling },
    ],
  },
})
