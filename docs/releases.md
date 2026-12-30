# App updates and release verification

Watchtower uses electron-builder 26 and electron-updater 6.8.9 with public
GitHub Releases. The app checks 15 seconds after launch, every hour, and after
the machine resumes, and downloads an update it finds in the background unless
the connection is metered. The automatic update setting turns this off; the
buttons in Settings > About keep working. A download is verified before it is
offered. Restart to install closes the server, windows and the operational log
before starting the installer. Closing Watchtower normally does not authorize
installation. See [ADR 0061](adr/0061-background-update-downloads.md).

Before installing, the app writes `update-install.json` in its data directory.
If the next start still runs the old version, the update offer says it was not
applied and is not downloaded again without a click.

On Windows, Restart to install requests a silent NSIS update and relaunch,
including for assisted initial installations. Windows may still request
elevation when required. Initial installation keeps its existing setup wizard.

The About view reads a transient Effect Atom state machine. Its app-window root
loads update status and receives main-owned lifecycle events over the versioned
RPC connection, including while Settings is closed. Request IDs and main-process
status revisions prevent late replies or progress events from replacing newer
state. The main process still owns installation.

Windows NSIS installations and Linux AppImage support in-app updates. Linux
deb installations use a package manager or manual replacement. Development
builds and Windows application directories use the release-page fallback.
macOS builds with ad-hoc signing check for updates and link to the release page,
but do not download or install them. The first move from
an old release to an updater-enabled release requires a manual upgrade.
Install the first Developer ID macOS release manually over any ad-hoc build.

## Signing configuration

The repository currently has no signing secrets provisioned. Configuration
alone does not establish that signed artifacts or signed upgrades work.

Configure these GitHub Actions secrets before claiming signed release support:

| Platform | Secrets                                                                                            |
| -------- | -------------------------------------------------------------------------------------------------- |
| Windows  | `WIN_CSC_LINK`, `WIN_CSC_KEY_PASSWORD`                                                             |
| macOS    | `MAC_CSC_LINK`, `MAC_CSC_KEY_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID` |

The CSC link is a base64 signing certificate or a supported certificate URL.
The workflow maps platform credentials into electron-builder's `CSC_LINK`
and `CSC_KEY_PASSWORD`. The macOS certificate must be Developer ID Application.
With a certificate configured, `forceCodeSigning` prevents silent unsigned
fallback. macOS also requires notarization credentials, enables hardened
runtime, and notarizes the result. Local packaging uses the same CSC and Apple
environment variables through `electron-builder.config.cjs`.
Blank `CSC_LINK` values from missing CI secrets are removed before packaging
so electron-builder uses the unsigned or ad-hoc fallback instead of importing
an empty certificate path. Empty certificate passwords remain valid.

Without credentials, macOS uses ad-hoc signing, hardened runtime is disabled,
and package metadata disables in-app installation. Keep signing identity
consistent across future releases. Windows unsigned builds retain checksum
verification over HTTPS; configure Windows signing for publisher validation.
Do not disable the updater's signature or checksum checks to bypass failures.

## Publishing

The pull request that sets the new version also adds its section to `CHANGELOG.md`. The GitHub release notes, which the
app shows under What's new, say the same.

The tag must equal `v` followed by the version in `apps/desktop/package.json`. The checks on
the tagged commit and all three packaging jobs run side by side, and all must
succeed before publication. The packaging jobs run with `--publish never` and
upload artifacts, `latest*.yml`, and blockmaps to the final release job.
Each packaging job verifies the actual installer artifacts before uploading
them. The final job validates manifest versions, referenced artifacts and
blockmaps, then publishes the complete release. Each format has exactly one
artifact, named `Watchtower-<os>-<arch>.<ext>`. No download copies are created.
The GitHub updater provider resolves filenames under `/releases/download/<tag>/`,
so update URLs remain tied to a version even though filenames stay stable.
This also preserves the README's `/releases/latest/download/` links.
The README's Linux download links use the builder's actual architecture suffixes,
`x86_64` for AppImage and `amd64` for deb.
The first update from the previous versioned naming scheme may use a full
download if the old differential blockmap cannot be found. electron-updater
retains checksum verification for that download.
No publish token or certificate is embedded in the application.

## CI selection

`test.yml` is the only automatic PR workflow. It keeps the required `Lint`
and `Typecheck + tests` check names. Documentation-only changes run formatting;
code and test changes also run typechecks, unit tests and Windows process
regressions. Runtime changes additionally call `e2e.yml` within the same run,
in parallel with those checks rather than after them.

Packaged-app checks scale with what changed:

- Runtime changes build and verify the Linux application directory.
  So do changes to `test.yml`, `scripts/ci-changes.cjs` and the `package.json`
  of an app or package.
- Dependency changes (`pnpm-lock.yaml`, `pnpm-workspace.yaml`, the root
  `package.json`, `.npmrc`, `ensure-electron.cjs`) also build and verify the
  macOS universal application directory, where native modules break. A dependency
  edited in another `package.json` always changes the lockfile too.
- Packaging inputs (electron-builder config, `apps/desktop/build/`, the
  `verify-*` scripts), `e2e.yml` and `.github/actions/` build and verify every
  installer format instead. Installer acceptance launches the packaged app, so no
  directory build runs then. These installers use the release formats at the
  lowest compression level, because nobody downloads them; the release compresses
  fully and verifies the result before publishing.
- `release.yml`, `prepare-release-artifacts.cjs` and `generate-icons.cjs` run in
  no PR job, so a change to them runs the core checks only. Icons themselves live
  in `apps/desktop/build/`, a packaging input.

The macOS terminal check starts a real shell from a fresh install. It runs when a
dependency input, `pty.ts` or `spawn-helper.ts` changes, and before every release.

The Linux/Windows Electron suite fails its job when a test fails every attempt.
It is not a required check. All jobs share `.github/actions/setup`, which installs
the pnpm version `package.json` pins, caches the lockfile's supply-chain
verification and the Electron downloads, and runs a frozen install. Only Linux
caches the pnpm store: on Windows and macOS restoring it saves no time.

The Windows suite runs in three shards and the Linux suite in two. Playwright
splits by number of tests, so `e2e.yml` passes shard weights that even out the
measured durations. Adjust them when one shard is clearly slower than the others.

Protected `main` requires the PR checks, so merging does not start a second
copy of CI. Use `workflow_dispatch` on `test.yml` to run full checks manually,
including after an exceptional direct push. Superseded PR runs are cancelled.
Tags still run core checks and the Electron suite on the exact release commit,
and build and verify the artifacts that will be published at the same time. The release
skips PR installer acceptance, because its build job verifies the same installers. Release builds are never replaced with
artifacts from an earlier PR or an unsigned build.

## Required installed upgrade acceptance

Run these checks with disposable installations and isolated user profiles.
Record OS, architecture, source and destination versions, signing identity,
artifact names, and results in the PR or release record. Packaging or mocked
service tests do not substitute for installed upgrade acceptance.

- Install version N and create a ledger and settings changes. Leave an active
  scan or harness operation running before requesting the upgrade.
- Publish N+1 and start N with automatic updates on. Confirm it downloads in the
  background, progress appears, and the ready state does not install on normal quit.
- Repeat with automatic updates off, and on a metered connection. Confirm no
  download occurs until requested.
- Cancel an installer, wait 5 minutes and start N again. Confirm the offer says
  the update was not applied.
- Relaunch, check and download again, then choose Restart to install. Confirm
  child processes close, N+1 launches, and the ledger and settings remain.
- Exercise offline checks, a failed or interrupted download, retry, and a
  deliberately mismatched checksum. Failed verification must never install.
- Verify Windows NSIS and Linux AppImage updates. Verify deb and unpacked
  directory fallbacks. On macOS, test the manual ad-hoc-to-Developer-ID
  migration, then N-to-N+1 with the same Developer ID on Intel and Apple Silicon.
- For assisted Windows installations, confirm the update applies without
  reopening the setup wizard and relaunches the app in its existing installation
  directory. Verify per-user installs and per-machine installs requiring elevation.
- Verify Windows publisher signatures and macOS code signatures, notarization,
  and launch behavior with Gatekeeper enabled.

Installed N-to-N+1 acceptance and signed macOS migration remain open until
executed with release artifacts and the required credentials.
