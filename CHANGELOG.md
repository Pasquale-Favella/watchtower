# Changelog

What changed for people who use Watchtower, newest version first. Internal work is left out; each version links to its full
list of commits. Versions follow [Semantic Versioning](https://semver.org), and while the major version is 0 a minor
version can change existing behaviour.

## [0.3.1] - 2026-12-30

Watchtower now runs your coding agents as well as measuring them. The app opens on the new Workspace, and everything from
0.2 lives under Analytics in the sidebar.

Version 0.3.0 was tagged first, but its installers were never published. This release has the same content.

### Before you update

- On macOS, download the DMG and replace the app yourself. In-app installation needs a Developer ID signature, which these
  builds don't have.
- **Restart to install** closes running agents and terminals.

### Added

- **Workspace:** chat with Claude Code, Codex and other installed agents in your local projects, with approvals, questions
  and queued follow-ups in the chat.
- Terminals, a browser the agent can drive and a file editor in each chat. Git projects also get diff review, commits and
  pull requests.
- Agents can delegate tasks, open chats and message other chats. You can fork a chat, reply to a response or explore in a
  side chat.
- `@` and `#` in the composer reference files, chats, models and pull requests.
- Antigravity runs through your own `agy` CLI.
- Compare can be limited to one project.
- Pull requests in Analytics can check their live status on request, and setup findings can open in a new chat.
- Theme cards, accent colours and a reduce motion switch.

### Changed

- Updates download in the background, except on metered connections. Installing always waits for your click, and you can
  turn this off in Settings.
- The interface fills the window up to its top edge.
- The engine runs in its own process, and the hidden orb and panel use less memory and CPU.
- Large CSV exports use much less memory, but take longer to write.

### Fixed

- Outcomes recognize squash-merged pull requests.
- Resumed Copilot sessions are counted correctly. Their files are read again once after the update.
- Figures no longer show old values after a currency, price or settings change.

## [0.2.11] - 2026-10-22

### Changed

- CSV exports save as a single ZIP through the system save dialog, with readable CSV files and a README inside.
- Optimize bases its findings and delivery outcomes on the evidence available, with a revised summary.

### Fixed

- Empty CSV tables keep their column headers, and non-ASCII text survives opening an export in Excel.
- The app shows where an export was saved, and handles cancelled and failed exports consistently.
- On Windows, background workers start when the environment spells `Path` in mixed case.

## [0.2.10] - 2026-10-21

### Added

- The startup screen shows the tools it finds, and how many files it has read, while the first scan runs.

## [0.2.9] - 2026-10-21

### Changed

- Installer file names no longer include the version, so the download links always lead to the latest release.

## [0.2.8] - 2026-10-21

First published release with the changes from 0.2.7.

### Fixed

- Release builds no longer fail when no signing certificate is configured.

## [0.2.7] - 2026-10-21

Tagged, but not published as a release.

### Added

- Check for updates, download them and restart to install from Settings.

### Fixed

- Daily charts no longer lose their last day around some daylight saving changes.

## [0.2.6] - 2026-10-16

### Added

- Background mode: Watchtower keeps scanning from the system tray after you close the window, with a floating orb and a
  compact spend panel.

## [0.2.5] - 2026-08-13

### Fixed

- The macOS universal build packages correctly again.

## [0.2.4] - 2026-08-13

### Added

- The adapters that connect Coach & Skills to Claude Code and Pi ship with the app.

## [0.2.3] - 2026-08-12

### Fixed

- On Windows, switching agent in Coach & Skills resets its workspace reliably. The app now asks before switching.

## [0.2.2] - 2026-08-12

### Changed

- Coach & Skills drafts each `SKILL.md` from the evidence in your history.

## [0.2.1] - 2026-08-12

First published release with the changes from 0.2.0.

### Fixed

- The macOS universal build includes the bundled Codex engine correctly.

## [0.2.0] - 2026-08-12

Tagged, but not published as a release.

### Added

- **Coach & Skills:** chat with your own coding agent about your usage, with answers taken from your local ledger. It
  suggests skills from the patterns you repeat, and drafts them with you.
- Searchable model pickers in Settings, and loading placeholders in every view.

## [0.1.1] - 2026-08-10

Tagged, but not published as a release. It added the pipeline that builds the installers for all three platforms.

## [0.1.0] - 2026-08-10

First version: a local dashboard of token usage and spend for 38 AI coding tools, read from the session files they already
keep on disk.

### Added

- Overview, Sessions, Pull Requests, Spend, Optimize, Models and Compare.
- Price overrides, model aliases, display currencies and data export.
- Installers for Windows, macOS and Linux.

[0.3.1]: https://github.com/Pasquale-Favella/watchtower/compare/v0.2.11...v0.3.1
[0.2.11]: https://github.com/Pasquale-Favella/watchtower/compare/v0.2.10...v0.2.11
[0.2.10]: https://github.com/Pasquale-Favella/watchtower/compare/v0.2.9...v0.2.10
[0.2.9]: https://github.com/Pasquale-Favella/watchtower/compare/v0.2.8...v0.2.9
[0.2.8]: https://github.com/Pasquale-Favella/watchtower/compare/v0.2.7...v0.2.8
[0.2.7]: https://github.com/Pasquale-Favella/watchtower/compare/v0.2.6...v0.2.7
[0.2.6]: https://github.com/Pasquale-Favella/watchtower/compare/v0.2.5...v0.2.6
[0.2.5]: https://github.com/Pasquale-Favella/watchtower/compare/v0.2.4...v0.2.5
[0.2.4]: https://github.com/Pasquale-Favella/watchtower/compare/v0.2.3...v0.2.4
[0.2.3]: https://github.com/Pasquale-Favella/watchtower/compare/v0.2.2...v0.2.3
[0.2.2]: https://github.com/Pasquale-Favella/watchtower/compare/v0.2.1...v0.2.2
[0.2.1]: https://github.com/Pasquale-Favella/watchtower/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/Pasquale-Favella/watchtower/compare/v0.1.1...v0.2.0
[0.1.1]: https://github.com/Pasquale-Favella/watchtower/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/Pasquale-Favella/watchtower/tree/v0.1.0
