import { availableParallelism } from 'node:os'
import { fileURLToPath } from 'node:url'

const setup = (name: string) => fileURLToPath(new URL(`./packages/test-support/src/${name}`, import.meta.url))

/**
 * Test options every Watchtower project shares. `root` is the project's package directory: its files run from
 * there whether Vitest starts at the repository root or inside the package.
 */
export function projectTestOptions(name: string, root: string) {
  return {
    name,
    root,
    include: ['tests/**/*.test.ts'],
    // Bound native SQLite/process fixture contention on large development hosts. Every project uses the same
    // bound, which Vitest requires when projects run in one group.
    maxWorkers: Math.min(4, availableParallelism()),
    // Bound stalled tests in real time. Virtual-time tests also use runEffectTest to interrupt parked fibers; longer
    // integration tests must set their own explicit timeout.
    testTimeout: 20_000,
    env: { WATCHTOWER_TEST_PROJECT_ROOT: root },
    // Any non-loopback connection fails the test, even when the code under test swallows the error.
    setupFiles: [setup('project-root.setup.ts'), setup('refuse-network.setup.ts')],
  }
}
