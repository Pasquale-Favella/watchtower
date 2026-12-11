import * as Data from 'effect/Data'
import type * as Exit from 'effect/Exit'

import type { ExecutionServiceError } from '@/core/application/execution/execution-service-error.js'

/**
 * Where the execution service is in its life. It only moves forward: Accepting, then Stopping once `stopAll` begins,
 * then Stopped with the shutdown result that every later `stopAll` returns.
 */
export type ExecutionPhase = Data.TaggedEnum<{
  Accepting: Record<never, never>
  Stopping: {
    /** Shutdown stopped waiting for an admitted operation; one that launches a Run afterwards fails it instead. */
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
  /**
   * Set once any owned native resource could not be confirmed closed. Queued follow-ups stay held from then on, because
   * a native process may still own their Conversation.
   */
  readonly nativeCleanupUnconfirmed: boolean
}

export const initialExecutionLifecycle: ExecutionLifecycle = {
  phase: ExecutionPhase.Accepting(),
  nativeCleanupUnconfirmed: false,
}

export const isStopping = (lifecycle: ExecutionLifecycle): boolean => lifecycle.phase._tag !== 'Accepting'

export const isAdmissionExpired = (lifecycle: ExecutionLifecycle): boolean =>
  lifecycle.phase._tag !== 'Accepting' && lifecycle.phase.admissionExpired

/** Whether queued follow-ups may be promoted. */
export const canPumpFollowUps = (lifecycle: ExecutionLifecycle): boolean =>
  !isStopping(lifecycle) && !lifecycle.nativeCleanupUnconfirmed
