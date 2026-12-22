# App updates download in the background

Status: accepted
Amends: [ADR 0012](0012-local-first-privacy-manual-updates.md) (updates require explicit actions) and
[ADR 0048](0048-harness-settings-and-maintenance.md) §3 (automatic checks every 4 hours that never download).
Related: ADR 0059 (notices as toasts), ADR 0060 (standalone server process).

## Context

An update took three waits: the check, a click to download, and a second click to install. A failed check dropped
an offer that was already on screen, a failed download ended in a generic error whose button only checked again, and
an install that did not apply left no trace: the app came back on the old version and offered the same update.

## Decision

1. **Automatic checks.** The app checks GitHub Releases 15 seconds after launch, then every hour, and 15 seconds after
   the machine resumes from sleep. A failed automatic check is tried once more after 2 minutes. Coding agent CLIs are
   also checked every hour, on their own timer (ADR 0048).
2. **Background download.** When an automatic check finds an update, the app downloads it: at most one background
   attempt per version and run, never on a connection the system reports as metered, and never for a version whose last
   install did not apply. A check the user starts downloads nothing. When the system cannot say whether the connection
   is metered, it counts as not metered.
3. **Installing is always a click.** Nothing is installed on quit or without the user asking.
4. **One toggle.** The existing automatic update setting stops the checks, the retry and new background downloads. A
   download that is already running finishes.
5. **An offer survives failures.** A failed check keeps the offer or the downloaded update. A failed download returns to
   the offer with a message, and one click tries again. A clicked download checks for a newer release first and uses the
   known one when that check fails. If the downloaded file is gone when the user installs, the app downloads it again
   and does not quit.
6. **Install record.** Before installing, the app writes `update-install.json` (from version, target version, start
   time) in its data directory. When it starts on the same version, the offer says that the update was not applied. The
   record is ignored for its first 5 minutes, because the installer may still be running, and deleted once the version
   changed.
7. **macOS checks only without a Developer ID.** An ad-hoc signed app cannot be replaced in place, so those builds check,
   show the release and link to its page. Windows (NSIS) and AppImage install in the app. Linux deb packages keep the
   release page only.

## Consequences

- A background download adds network traffic (the artifact, from GitHub's hosts) that no click started. It carries the
  same connection metadata as before and nothing about the user, and the toggle turns it off.
- The connection cost is read with a short system command (PowerShell on Windows, NetworkManager over `busctl` on
  Linux) just before a background download. macOS has no such query, so its connections count as not metered.
- The updater's state is one tagged value in the shell; the wire status is a projection of it and its schema is
  unchanged.
