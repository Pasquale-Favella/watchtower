const { execFileSync } = require('node:child_process')
const { appendFileSync } = require('node:fs')

// Inputs that change what electron-builder produces: build full installers on all three targets.
const installerInputs = new Set([
  'apps/desktop/electron-builder.yml',
  'apps/desktop/electron-builder.config.cjs',
  'apps/desktop/scripts/verify-packaged.cjs',
  'apps/desktop/scripts/verify-installer-artifacts.cjs',
  'apps/desktop/scripts/prepare-release-artifacts.cjs',
  'apps/desktop/scripts/ensure-electron.cjs',
  'apps/desktop/scripts/generate-icons.cjs',
  'scripts/ci-changes.cjs',
])
// Dependency inputs can bring native modules: package the macOS universal app too. Every workspace manifest counts,
// and pnpm-workspace.yaml holds the catalog versions, the node_modules layout and the allowed install scripts.
const dependencyInputs = new Set(['pnpm-lock.yaml', 'pnpm-workspace.yaml', '.npmrc', '.node-version', '.nvmrc'])
const isDependencyInput = file =>
  dependencyInputs.has(file) || /^(?:(?:apps|packages)\/[^/]+\/)?package\.json$/.test(file)

// The Workspace terminal's native side: its code and tests, and every input that can change the installed node-pty.
const isTerminalInput = file =>
  /^packages\/infrastructure\/(?:src\/terminal\/|tests\/terminal-)/.test(file) ||
  isDependencyInput(file) ||
  file === '.github/workflows/test.yml' ||
  file.startsWith('.github/actions/') ||
  file === 'scripts/ci-changes.cjs'

/**
 * `terminal` selects the macOS terminal check. `packaging` names the packaged-app check: `linux` for any app change,
 * `dirs` adds the macOS universal application directory, `installers` builds and verifies every installer, `none`
 * skips it.
 */
function classifyChanges(files) {
  const installers = files.some(
    file =>
      installerInputs.has(file) ||
      file.startsWith('apps/desktop/build/') ||
      file.startsWith('.github/workflows/') ||
      file.startsWith('.github/actions/'),
  )
  const dependencies = files.some(isDependencyInput)
  const runtime =
    installers ||
    dependencies ||
    files.some(file =>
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
