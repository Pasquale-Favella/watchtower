import { availableParallelism } from 'node:os'
import { fileURLToPath } from 'node:url'

const setup = (name: string) => fileURLToPath(new URL(`./packages/test-support/src/${name}`, import.meta.url))

/** `root` is the project's package directory: its files run from there wherever Vitest starts. */
export function projectTestOptions(name: string, root: string) {
  return {
    name,
    root,
    include: ['tests/**/*.test.ts'],
    // Bounds native SQLite and process contention. Vitest requires the same value in every project
    // of a group.
    maxWorkers: Math.min(4, availableParallelism()),
    // Real time. Longer integration tests must set their own timeout.
    testTimeout: 20_000,
    env: { WATCHTOWER_TEST_PROJECT_ROOT: root },
    // Any non-loopback connection fails the test, even when the code under test swallows the error.
    setupFiles: [setup('project-root.setup.ts'), setup('refuse-network.setup.ts')],
  }
}
