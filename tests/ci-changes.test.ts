import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const { classifyChanges } = require('../scripts/ci-changes.cjs') as {
  classifyChanges: (files: string[]) => {
    checks: boolean
    runtime: boolean
    terminal: boolean
    packaging: string
  }
}

describe('CI change selection', () => {
  it('still checks removed runtime code when a rename moves it into documentation', () => {
    const directory = mkdtempSync(join(tmpdir(), 'watchtower-ci-'))
    function git(...args: string[]): string {
      return execFileSync('git', args, {
        cwd: directory,
        encoding: 'utf8',
        windowsHide: true,
        env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(directory, 'git-config') },
      }).trim()
    }
    try {
      git('init', '--quiet')
      mkdirSync(join(directory, 'apps', 'desktop', 'src'), { recursive: true })
      writeFileSync(join(directory, 'apps', 'desktop', 'src', 'example.ts'), 'export const example = true\n')
      git('add', '.')
      git('-c', 'user.name=CI test', '-c', 'user.email=ci@example.com', 'commit', '--quiet', '-m', 'base')
      const base = git('rev-parse', 'HEAD')
      mkdirSync(join(directory, 'docs'))
      renameSync(join(directory, 'apps', 'desktop', 'src', 'example.ts'), join(directory, 'docs', 'example.md'))
      git('add', '.')
      git('-c', 'user.name=CI test', '-c', 'user.email=ci@example.com', 'commit', '--quiet', '-m', 'move')
      const output = join(directory, 'outputs')
      execFileSync(process.execPath, [fileURLToPath(new URL('../scripts/ci-changes.cjs', import.meta.url))], {
        cwd: directory,
        env: { ...process.env, CI_BASE_SHA: base, GITHUB_OUTPUT: output },
        windowsHide: true,
      })
      expect(readFileSync(output, 'utf8')).toBe('checks=true\nruntime=true\nterminal=false\npackaging=linux\n')
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('keeps documentation-only PRs out of test and packaging jobs', () => {
    expect(classifyChanges(['README.md', 'docs/releases.md'])).toEqual({
      checks: false,
      runtime: false,
      terminal: false,
      packaging: 'none',
    })
  })

  it.each([
    'apps/desktop/src/platform/electron/main/index.ts',
    'apps/desktop/e2e/app.ts',
    'packages/shared/src/schemas/overview.ts',
    'packages/core/src/ports/process.ts',
    'apps/server/src/server.ts',
    'apps/server/scripts/build.mjs',
    'packages/infrastructure/src/pricing/data/pricing-fallback.json',
    'apps/desktop/package.json',
    'packages/infrastructure/package.json',
  ])('verifies the Linux application directory for runtime change %s without building installers', file => {
    expect(classifyChanges([file])).toEqual({ checks: true, runtime: true, terminal: false, packaging: 'linux' })
  })

  it.each([
    'package.json',
    'pnpm-lock.yaml',
    'pnpm-workspace.yaml',
    '.npmrc',
    'apps/desktop/scripts/ensure-electron.cjs',
  ])('adds the macOS application directory when %s changes', file => {
    expect(classifyChanges([file])).toEqual({ checks: true, runtime: true, terminal: true, packaging: 'dirs' })
  })

  it.each([
    'apps/desktop/electron-builder.config.cjs',
    'apps/desktop/build/icon.png',
    'apps/desktop/scripts/verify-packaged.cjs',
    '.github/workflows/e2e.yml',
    '.github/actions/setup/action.yml',
  ])('builds installers when packaging input %s changes', file => {
    expect(classifyChanges([file])).toMatchObject({ checks: true, runtime: true, packaging: 'installers' })
  })

  it.each(['.github/workflows/test.yml', 'scripts/ci-changes.cjs'])(
    'runs the application checks without installers when %s changes',
    file => {
      expect(classifyChanges([file])).toEqual({ checks: true, runtime: true, terminal: false, packaging: 'linux' })
    },
  )

  it.each([
    '.github/workflows/release.yml',
    'apps/desktop/scripts/prepare-release-artifacts.cjs',
    'apps/desktop/scripts/generate-icons.cjs',
  ])('keeps %s, which no PR job runs, in the core checks', file => {
    expect(classifyChanges([file])).toEqual({ checks: true, runtime: false, terminal: false, packaging: 'none' })
  })

  it.each([
    'packages/infrastructure/src/terminal/pty.ts',
    'packages/infrastructure/src/terminal/spawn-helper.ts',
    'pnpm-lock.yaml',
    'pnpm-workspace.yaml',
  ])('checks the terminal on macOS when %s changes', file => {
    expect(classifyChanges([file]).terminal).toBe(true)
  })

  it.each([
    'packages/infrastructure/src/terminal/shell.ts',
    'packages/infrastructure/tests/terminal-pty.test.ts',
    '.github/actions/setup/action.yml',
  ])('does not wait for a macOS runner to check the terminal when %s changes', file => {
    expect(classifyChanges([file]).terminal).toBe(false)
  })

  it('keeps tests and unfamiliar files in the core checks', () => {
    expect(
      classifyChanges([
        'apps/desktop/tests/updates.test.ts',
        'packages/core/tests/report.test.ts',
        'packages/test-support/src/effect.ts',
        'new-config.json',
      ]),
    ).toEqual({
      checks: true,
      runtime: false,
      terminal: false,
      packaging: 'none',
    })
  })
})
