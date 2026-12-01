import * as Schema from 'effect/Schema'

import { harnessDriverSchema } from '@/shared/schemas/harness-drivers.js'

/**
 * Managed Runtime install (ADR 0049): a Harness runtime Watchtower downloads, verifies and keeps under its own
 * profile for one driver (Antigravity today). Every install, cancel and removal is an explicit click; the
 * manifest check follows the automatic update check toggle. Progress is pushed as `HarnessInstallChanged`.
 */

const operationIdSchema = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128))
const versionSchema = Schema.String.check(Schema.isTrimmed(), Schema.isMinLength(1), Schema.isMaxLength(128))
const byteCount = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

export const harnessInstallPhaseSchema = Schema.Literals([
  'idle',
  'downloading',
  'extracting',
  'verifying',
  'succeeded',
  'failed',
  'cancelled',
])
export type HarnessInstallPhase = typeof harnessInstallPhaseSchema.Type

export const harnessInstallStateSchema = Schema.Struct({
  driver: harnessDriverSchema,
  /** The running or last operation, null when none ran in this app session. */
  operationId: Schema.NullOr(operationIdSchema),
  phase: harnessInstallPhaseSchema,
  downloadedBytes: byteCount,
  totalBytes: Schema.NullOr(byteCount),
  /** The version the manifest offers, null before a manifest check. */
  version: Schema.NullOr(versionSchema),
  /** The managed runtime on disk, null when none is installed. */
  installedVersion: Schema.NullOr(versionSchema),
  /** True when an install or update can start now. */
  canInstall: Schema.Boolean,
  canRemove: Schema.Boolean,
  /** Fixed user-facing text for the current phase or failure; never raw tool output. */
  message: Schema.NullOr(Schema.String.check(Schema.isMaxLength(512))),
})
export type HarnessInstallState = typeof harnessInstallStateSchema.Type

export const harnessInstallDriverInputSchema = Schema.Struct({ driver: harnessDriverSchema })
export type HarnessInstallDriverInput = typeof harnessInstallDriverInputSchema.Type

export const harnessInstallCancelInputSchema = Schema.Struct({
  driver: harnessDriverSchema,
  operationId: operationIdSchema,
})
export type HarnessInstallCancelInput = typeof harnessInstallCancelInputSchema.Type

/** The state a driver without a managed runtime reports. */
export const idleHarnessInstallState = (driver: HarnessInstallState['driver']): HarnessInstallState => ({
  driver,
  operationId: null,
  phase: 'idle',
  downloadedBytes: 0,
  totalBytes: null,
  version: null,
  installedVersion: null,
  canInstall: false,
  canRemove: false,
  message: null,
})
