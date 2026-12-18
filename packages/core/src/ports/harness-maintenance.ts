import type { HarnessMaintenanceRow } from '@watchtower/shared/schemas/harness-maintenance'
import type { HarnessKind } from '@watchtower/shared/schemas/harness-settings'
import * as Context from 'effect/Context'
import type * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'

/** Typed Harness Maintenance failures (ADR 0048). The RPC layer maps each code to a fixed message. */
export class HarnessMaintenanceError extends Schema.TaggedError<HarnessMaintenanceError>()('HarnessMaintenanceError', {
  code: Schema.Literals(['not-detected', 'not-updatable', 'busy', 'check-failed', 'update-failed']),
}) {}

export type HarnessInstanceMaintenanceRow = HarnessMaintenanceRow & { readonly displayName: string }

/** Version advisories, installation ownership and the explicit Harness update (ADR 0048 §4, §6). */
export interface HarnessMaintenanceService {
  /** Cached rows; never runs a package manager. */
  readonly list: Effect.Effect<readonly HarnessInstanceMaintenanceRow[]>
  /** Explicit check of one instance (or every enabled, detected instance); bypasses the latest-version cache. */
  readonly check: (
    instanceId?: string,
  ) => Effect.Effect<readonly HarnessInstanceMaintenanceRow[], HarnessMaintenanceError>
  /** Clears cached checks and drops idle rows for one instance, or for all instances. */
  readonly invalidate: (instanceId?: string) => Effect.Effect<void>
  /** Queues the update of one instance and returns its row at once; progress is published as row changes.
   *  The update fiber belongs to the service, so it outlives the caller. */
  readonly update: (instanceId: string) => Effect.Effect<HarnessInstanceMaintenanceRow, HarnessMaintenanceError>
}

export class HarnessMaintenance extends Context.Service<HarnessMaintenance, HarnessMaintenanceService>()(
  'watchtower/core/HarnessMaintenance',
) {}

/** In-process identity issued by the gate for one active session. */
export type HarnessSessionAdmission = symbol

/**
 * Keeps a Harness update and the Agent Sessions of the same kind apart (ADR 0048 §6).
 * Sessions share the installation; an update waits for in-flight sessions to drain and holds new ones
 * until it finishes.
 */
export interface HarnessInstallationGateService {
  /**
   * Runs session work with its own permit. An active same-kind parent admission lets it enter during a drain.
   * An invalid admission takes the normal path through the gate.
   */
  readonly withSession: <A, E, R>(
    kind: HarnessKind,
    session: Effect.Effect<A, E, R> | ((admission: HarnessSessionAdmission) => Effect.Effect<A, E, R>),
    parentAdmission?: HarnessSessionAdmission,
  ) => Effect.Effect<A, E, R>
  /** Runs an update after the kind's in-flight sessions finish; new sessions queue behind it. */
  readonly exclusive: <A, E, R>(kind: HarnessKind, effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>
}

export class HarnessInstallationGate extends Context.Service<HarnessInstallationGate, HarnessInstallationGateService>()(
  'watchtower/core/HarnessInstallationGate',
) {}
