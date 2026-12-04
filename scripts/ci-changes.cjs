const { execFileSync } = require('node:child_process')
const { appendFileSync } = require('node:fs')

// Inputs that change what electron-builder produces: build full installers on all three targets.
const installerInputs = new Set([
  'electron-builder.yml',
  'electron-builder.config.cjs',
  'scripts/verify-packaged.cjs',
  'scripts/verify-installer-artifacts.cjs',
  'scripts/prepare-release-artifacts.cjs',
  'scripts/ci-changes.cjs',
  'scripts/ensure-electron.cjs',
  'scripts/generate-icons.cjs',
])
// Dependency inputs can bring native modules: package the macOS universal app too.
const dependencyInputs = new Set(['package.json', 'package-lock.json', '.npmrc', '.node-version', '.nvmrc'])

/**
 * `packaging` names the packaged-app check: `linux` for any app change, `dirs` adds the macOS universal
 * application directory, `installers` builds and verifies every installer, `none` skips it.
 */
function classifyChanges(files) {
  const installers = files.some(
    file =>
      installerInputs.has(file) ||
      file.startsWith('build/') ||
      file.startsWith('.github/workflows/') ||
      file.startsWith('.github/actions/'),
  )
  const dependencies = files.some(file => dependencyInputs.has(file))
  const runtime =
    installers ||
    dependencies ||
    files.some(file => /^(src\/|e2e\/|electron\.vite\.config\.ts$|playwright\.config\.ts$)/.test(file))
  const checks = files.some(file => !/^(?:README\.md|CONTEXT\.md|AGENTS\.md|docs\/.*\.md|\.agents\/.*\.md)$/.test(file))
  let packaging = 'none'
  if (installers) packaging = 'installers'
  else if (dependencies) packaging = 'dirs'
  else if (runtime) packaging = 'linux'
  return { checks, runtime, packaging }
}

if (require.main === module) {
  const base = process.env.CI_BASE_SHA
  const changes = base
    ? classifyChanges(
        execFileSync('git', ['diff', '--no-renames', '--name-only', '-z', base, 'HEAD'], { encoding: 'utf8' })
          .split('\0')
          .filter(Boolean),
      )
    : { checks: true, runtime: true, packaging: 'installers' }
  // A release packages and verifies its own installers after these checks.
  if (process.env.CI_SKIP_PACKAGING === 'true') changes.packaging = 'none'
  for (const [name, value] of Object.entries(changes)) {
    appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`)
  }
}

module.exports = { classifyChanges }
