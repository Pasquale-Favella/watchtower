import { defineConfig } from 'vitest/config'

import { projectTestOptions } from './vitest.shared'

const tooling = projectTestOptions('tooling', import.meta.dirname)

export default defineConfig({
  test: {
    maxWorkers: tooling.maxWorkers,
    projects: [
      'packages/*',
      'apps/*',
      // CI scripts and the ESLint rules under scripts/.
      { test: tooling },
    ],
  },
})
