import type { HarnessMaintenanceSpec } from '../harnesses/types.js'
import { type HarnessInstallation, MANUAL_REASONS } from './installation.js'

const majorOf = (version: string) => Number(version.split('.', 1)[0])

/** The maintenance facts of the installed generation. An unreadable version counts as the first one. */
export function maintenanceForVersion(spec: HarnessMaintenanceSpec, version: string | null): HarnessMaintenanceSpec {
  const next = spec.nextGeneration
  return next && version !== null && majorOf(version) >= next.major ? next.maintenance : spec
}

/** An older generation is updated only to a version known to belong to it: some owners (Homebrew, the CLI's own
 *  updater) follow the newest release across the line. An unread installed version proves no generation. */
export function keepGeneration(
  installation: HarnessInstallation,
  spec: HarnessMaintenanceSpec,
  currentVersion: string | null,
  latestVersion: string | null,
): { readonly installation: HarnessInstallation; readonly latestVersion: string | null } {
  const next = spec.nextGeneration
  if (!next || !installation.update) return { installation, latestVersion }
  if (currentVersion === null || latestVersion === null)
    return { installation: { ...installation, update: null }, latestVersion }
  if (majorOf(latestVersion) < next.major) return { installation, latestVersion }
  return {
    installation: { ...installation, update: null, manualReason: MANUAL_REASONS.generation },
    latestVersion: null,
  }
}
