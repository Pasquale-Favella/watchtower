import * as Schema from 'effect/Schema'

import { harnessInstanceIdSchema, harnessKindSchema } from './harness-drivers.js'

/**
 * Harness Maintenance (ADR 0048): version advisory, installation ownership and the explicit Harness update.
 * Renderer-safe: commands are display strings, output is capped and sanitized in main.
 */

/** Who installed the Harness CLI, which decides whether a one-click update is possible. */
export const harnessInstallationOwnershipSchema = Schema.Literals([
  'npm',
  'pnpm',
  'bun',
  'yarn',
  'volta',
  'mise',
  'vite-plus',
  'brew',
  'native',
  'bundled',
  'manual',
  'unknown',
])
export type HarnessInstallationOwnership = typeof harnessInstallationOwnershipSchema.Type

export const HARNESS_UPDATE_OUTPUT_LIMIT = 10_000
const MAX_TEXT = 512
const shortText = Schema.String.check(Schema.isMaxLength(MAX_TEXT))
const isoTimestamp = Schema.String.check(Schema.isMaxLength(64))

export const harnessVersionAdvisoryStatusSchema = Schema.Literals(['current', 'behind_latest', 'unknown'])
export type HarnessVersionAdvisoryStatus = typeof harnessVersionAdvisoryStatusSchema.Type

export const harnessVersionAdvisorySchema = Schema.Struct({
  status: harnessVersionAdvisoryStatusSchema,
  ownership: harnessInstallationOwnershipSchema,
  currentVersion: Schema.NullOr(shortText),
  latestVersion: Schema.NullOr(shortText),
  /** Display-only command (e.g. `npm install -g @openai/codex@latest`) for "copy manual command". */
  updateCommand: Schema.NullOr(shortText),
  /** True only when Watchtower can run the update itself (its owner is known and can be driven). */
  canUpdate: Schema.Boolean,
  /** Why no one-click update is offered (manual install, bundled server, unknown ownership). */
  manualReason: Schema.optionalKey(shortText),
})
export type HarnessVersionAdvisory = typeof harnessVersionAdvisorySchema.Type

export const harnessUpdateStatusSchema = Schema.Literals(['queued', 'running', 'succeeded', 'failed', 'unchanged'])
export type HarnessUpdateStatus = typeof harnessUpdateStatusSchema.Type

export const harnessUpdateStateSchema = Schema.Struct({
  status: harnessUpdateStatusSchema,
  startedAt: Schema.NullOr(isoTimestamp),
  finishedAt: Schema.NullOr(isoTimestamp),
  /** Fixed message per outcome, never raw tool output. */
  message: Schema.NullOr(shortText),
  /** Capped, path-redacted tail of the package manager output. */
  outputTail: Schema.NullOr(Schema.String.check(Schema.isMaxLength(HARNESS_UPDATE_OUTPUT_LIMIT))),
})
export type HarnessUpdateState = typeof harnessUpdateStateSchema.Type

/** One row per Harness Instance whose CLI Watchtower can inspect (ADR 0049). Today only the default instance of
 *  each spec-backed kind has a row, so `instanceId` equals `driver`. */
export const harnessMaintenanceRowSchema = Schema.Struct({
  instanceId: harnessInstanceIdSchema,
  driver: harnessKindSchema,
  /** The instance's display name, so a row can be labelled without the settings. Older rows omit it. */
  displayName: Schema.optionalKey(shortText),
  advisory: harnessVersionAdvisorySchema,
  /** Null until an update has been requested in this app session. */
  updateState: Schema.NullOr(harnessUpdateStateSchema),
  /** ISO time of the last version check, null when never checked. */
  checkedAt: Schema.NullOr(isoTimestamp),
})
export type HarnessMaintenanceRow = typeof harnessMaintenanceRowSchema.Type

export const harnessMaintenanceRowsSchema = Schema.Array(harnessMaintenanceRowSchema)
export type HarnessMaintenanceRows = typeof harnessMaintenanceRowsSchema.Type
