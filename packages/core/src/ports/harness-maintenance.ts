import type { HarnessMaintenanceRow } from '@watchtower/shared/schemas/harness-maintenance'
import type { HarnessKind } from '@watchtower/shared/schemas/harness-settings'
import * as Context from 'effect/Context'
import type * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'

export class HarnessMaintenanceError extends Schema.TaggedError<HarnessMaintenanceError>()('HarnessMaintenanceError', {
  code: Schema.Literals(['not-detected', 'not-updatable', 'busy', 'check-failed', 'update-failed']),
}) {}

export type HarnessInstanceMaintenanceRow = HarnessMaintenanceRow & { readonly displayName: string }

export interface HarnessMaintenanceService {
  /** Cached rows; never runs a package manager. */
  readonly list: Effect.Effect<readonly HarnessInstanceMaintenanceRow[]>
  /** Bypasses the latest-version cache. Without an id, checks every enabled, detected instance. */
  readonly check: (
    instanceId?: string,
  ) => Effect.Effect<readonly HarnessInstanceMaintenanceRow[], HarnessMaintenanceError>
  /** Also drops idle rows. Without an id, applies to all instances. */
  readonly invalidate: (instanceId?: string) => Effect.Effect<void>
  /**
   * Returns the row at once; progress is published as row changes. The update belongs to the
   * service, so it outlives the caller.
   */
  readonly update: (instanceId: string) => Effect.Effect<HarnessInstanceMaintenanceRow, HarnessMaintenanceError>
}

export class HarnessMaintenance extends Context.Service<HarnessMaintenance, HarnessMaintenanceService>()(
  'watchtower/core/HarnessMaintenance',
) {}

export type HarnessSessionAdmission = symbol

/**
 * An update waits for in-flight sessions of the kind to drain and holds new ones until it finishes
 * (ADR 0048).
 */
export interface HarnessInstallationGateService {
  /**
   * An active parent admission of the same kind lets a child session enter during a drain, which
   * would otherwise deadlock.
   */
  readonly withSession: <A, E, R>(
    kind: HarnessKind,
    session: Effect.Effect<A, E, R> | ((admission: HarnessSessionAdmission) => Effect.Effect<A, E, R>),
    parentAdmission?: HarnessSessionAdmission,
  ) => Effect.Effect<A, E, R>
  readonly exclusive: <A, E, R>(kind: HarnessKind, effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>
}

export class HarnessInstallationGate extends Context.Service<HarnessInstallationGate, HarnessInstallationGateService>()(
  'watchtower/core/HarnessInstallationGate',
) {}
