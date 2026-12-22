import * as Effect from 'effect/Effect'

import type { MaintenanceHost } from './host.js'
import {
  commandLine,
  firstLine,
  type HarnessInstallation,
  type HarnessLocation,
  MANUAL_REASONS,
  manualOnly,
  normalizePath,
  probeCommand,
  trimSlashes,
} from './installation.js'

const HOMEBREW_KEG = /^(.*)\/(cellar|caskroom)\/([^/]+)\/[^/]+\//i
/** Long enough for a slow tap fetch, short enough that a stalled one does not hold the check. */
const REFRESH_TIMEOUT_MS = 60_000

/** The Homebrew installation behind a keg path, or null for any other path. An update is offered only when a `brew`
 *  reports the keg's prefix as its own. */
export const resolveHomebrew = Effect.fn('resolveHomebrew')(function* (
  location: HarnessLocation,
  host: MaintenanceHost,
) {
  const keg = HOMEBREW_KEG.exec(location.realPath.replaceAll('\\', '/'))
  if (!keg) return null
  const [, prefix = '', cellar = '', name = ''] = keg
  const kind = cellar.toLowerCase() === 'cellar' ? 'formula' : 'cask'
  const upgrade = commandLine('brew', kind === 'cask' ? ['upgrade', '--cask', name] : ['upgrade', name])
  // PATH first: a wrapper around Homebrew can make the keg's own brew refuse direct calls. An app started from the
  // desktop may not have Homebrew on PATH, so the keg's brew is the fallback.
  const kegBrew = `${prefix}/bin/brew`
  const candidates = new Set([host.which('brew'), host.exists(kegBrew) ? kegBrew : null])
  for (const brew of candidates) {
    if (brew === null) continue
    const output = yield* probeCommand(host, brew, ['--prefix'])
    const reported = output === null ? null : firstLine(output)
    if (!reported || normalizePath(trimSlashes(host.realpath(reported))) !== normalizePath(prefix)) continue
    return {
      ownership: 'brew',
      update: { executable: brew, ...upgrade, lockKey: 'homebrew' },
      latest: { _tag: 'brew', name, kind, brew },
      manualCommand: null,
    } satisfies HarnessInstallation
  }
  return manualOnly('manual', MANUAL_REASONS.brewPrefix, upgrade.display)
})

/** `brew info` reads local metadata that only `brew update` refreshes. A failure keeps the metadata as it is. */
export const refreshHomebrew = Effect.fn('refreshHomebrew')(function* (brew: string, host: MaintenanceHost) {
  // brew reports the opt-out itself, since its own configuration files can set it too.
  const config = yield* probeCommand(host, brew, ['config'])
  if (config === null || config.includes('HOMEBREW_NO_AUTO_UPDATE: set')) return
  yield* probeCommand(host, brew, ['update', '--auto-update'], { timeoutMs: REFRESH_TIMEOUT_MS })
})
