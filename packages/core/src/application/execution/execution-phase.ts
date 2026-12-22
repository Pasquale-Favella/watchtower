import * as Data from 'effect/Data'
import type * as Exit from 'effect/Exit'

import type { ExecutionServiceError } from './execution-service-error.js'

export type ExecutionPhase = Data.TaggedEnum<{
  Accepting: Record<never, never>
  Stopping: {
    /**
     * Shutdown stopped waiting for an admitted operation, which must then fail its Run instead of
     * launching it.
     */
    readonly admissionExpired: boolean
    readonly workerScopeClosed: boolean
  }
  Stopped: {
    readonly admissionExpired: boolean
    readonly result: Exit.Exit<void, ExecutionServiceError>
  }
}>

export const ExecutionPhase = Data.taggedEnum<ExecutionPhase>()

export type StoppingPhase = Extract<ExecutionPhase, { readonly _tag: 'Stopping' }>

export interface ExecutionLifecycle {
  readonly phase: ExecutionPhase
  /** Queued follow-ups stay held once set: a native process may still own their Conversation. */
  readonly nativeCleanupUnconfirmed: boolean
}

export const initialExecutionLifecycle: ExecutionLifecycle = {
  phase: ExecutionPhase.Accepting(),
  nativeCleanupUnconfirmed: false,
}

export const isStopping = (lifecycle: ExecutionLifecycle): boolean => lifecycle.phase._tag !== 'Accepting'

export const isAdmissionExpired = (lifecycle: ExecutionLifecycle): boolean =>
  lifecycle.phase._tag !== 'Accepting' && lifecycle.phase.admissionExpired

export const canPumpFollowUps = (lifecycle: ExecutionLifecycle): boolean =>
  !isStopping(lifecycle) && !lifecycle.nativeCleanupUnconfirmed
