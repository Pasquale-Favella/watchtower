import { defineConfig } from '@playwright/test'

/** Runs the bundles in `out/`: build them first. */
export default defineConfig({
  testDir: './e2e',
  // First launch scans the host's real assistant sources, so the ceiling is generous.
  timeout: 300_000,
  workers: 1,
  // One worker still runs tests in order; this lets `--shard` split by test instead of by file.
  fullyParallel: true,
  // CI runners stall an Electron launch or a CDP call now and then. The report still lists a retried test as flaky, and
  // a real regression fails every attempt.
  retries: process.env.CI ? 2 : 0,
  forbidOnly: Boolean(process.env.CI),
  reporter: process.env.CI ? [['list'], ['github']] : [['list']],
  expect: {
    timeout: 30_000,
  },
})
