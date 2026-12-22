const { execFileSync } = require('node:child_process')
const { appendFileSync } = require('node:fs')

// Inputs that change what electron-builder produces: build full installers on all three targets.
const installerInputs = new Set([
  'apps/desktop/electron-builder.yml',
  'apps/desktop/electron-builder.config.cjs',
  'apps/desktop/scripts/verify-packaged.cjs',
  'apps/desktop/scripts/verify-installer-artifacts.cjs',
  '.github/workflows/e2e.yml',
])
// Inputs that change the installed modules: package the macOS universal app too, where native modules break.
// The root package.json pins pnpm. A dependency edit in any other manifest also changes the lockfile, because CI
// installs are frozen.
const dependencyInputs = new Set([
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'package.json',
  '.npmrc',
  '.node-version',
  '.nvmrc',
  'apps/desktop/scripts/ensure-electron.cjs',
])
// The workflow and the selection behind these checks: run the application checks, not the installers they leave alone.
const pipelineInputs = new Set(['.github/workflows/test.yml', 'scripts/ci-changes.cjs'])

// The Workspace terminal's native side: its code and tests, and every input that can change the installed node-pty.
const isTerminalInput = file =>
  /^packages\/infrastructure\/(?:src\/terminal\/|tests\/terminal-)/.test(file) ||
  dependencyInputs.has(file) ||
  pipelineInputs.has(file) ||
  file.startsWith('.github/actions/')

/**
 * `terminal` selects the macOS terminal check. `packaging` names the packaged-app check: `linux` for any app change,
 * `dirs` adds the macOS universal application directory, `installers` builds and verifies every installer, `none`
 * skips it.
 */
function classifyChanges(files) {
  const installers = files.some(
    file => installerInputs.has(file) || file.startsWith('apps/desktop/build/') || file.startsWith('.github/actions/'),
  )
  const dependencies = files.some(file => dependencyInputs.has(file))
  const runtime =
    installers ||
    dependencies ||
    files.some(
      file =>
        pipelineInputs.has(file) ||
        /^(?:apps|packages)\/[^/]+\/package\.json$/.test(file) ||
        // The server and the engine packages ship inside the app; test-support and the packages' tests do not.
        /^(?:packages\/(?:shared|core|infrastructure)\/src\/|apps\/server\/(?:src|scripts)\/|apps\/desktop\/(?:src|e2e)\/|apps\/desktop\/(?:electron\.vite|playwright)\.config\.ts$)/.test(
          file,
        ),
    )
  const checks = files.some(file => !/^(?:README\.md|CONTEXT\.md|AGENTS\.md|docs\/.*\.md|\.agents\/.*\.md)$/.test(file))
  let packaging = 'none'
  if (installers) packaging = 'installers'
  else if (dependencies) packaging = 'dirs'
  else if (runtime) packaging = 'linux'
  return { checks, runtime, terminal: files.some(isTerminalInput), packaging }
}

if (require.main === module) {
  const base = process.env.CI_BASE_SHA
  const changes = base
    ? classifyChanges(
        execFileSync('git', ['diff', '--no-renames', '--name-only', '-z', base, 'HEAD'], { encoding: 'utf8' })
          .split('\0')
          .filter(Boolean),
      )
    : { checks: true, runtime: true, terminal: true, packaging: 'installers' }
  // A release packages and verifies its own installers after these checks.
  if (process.env.CI_SKIP_PACKAGING === 'true') changes.packaging = 'none'
  for (const [name, value] of Object.entries(changes)) {
    appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`)
  }
}

module.exports = { classifyChanges }
