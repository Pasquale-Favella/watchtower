import type { DispatchFailureCommand } from '@watchtower/shared/schemas/workspace-store'
import * as Data from 'effect/Data'

/**
 * How a worker's dispatch ended, read from how far the Run got. Every outcome but `Terminal` leaves the Run without a
 * terminal native event, so the store must fence it with a dispatch failure.
 */
export type RunOutcome = Data.TaggedEnum<{
  /** The native turn reported completion, interruption or failure; the store already holds the result. */
  Terminal: Record<never, never>
  /** Shutdown stopped the Run before it could finish. */
  Shutdown: Record<never, never>
  /** Submit was attempted but never acknowledged, so the agent may or may not have the prompt. */
  DispatchUncertain: Record<never, never>
  /** The Run never reached submit. */
  LaunchFailed: Record<never, never>
  /** The accepted turn's event stream failed before a terminal event. */
  EventStreamFailed: Record<never, never>
  /** The accepted turn's event stream ended before a terminal event. */
  EventStreamEnded: Record<never, never>
}>

export const RunOutcome = Data.taggedEnum<RunOutcome>()

export interface RunProgress {
  readonly terminal: boolean
  readonly shuttingDown: boolean
  readonly submitEntered: boolean
  readonly acknowledged: boolean
}

/** Classifies a finished dispatch. The checks run in priority order: a terminal event wins over everything else. */
export const classifyRunOutcome = (progress: RunProgress, dispatchFailed: boolean): RunOutcome => {
  if (progress.terminal) return RunOutcome.Terminal()
  if (progress.shuttingDown) return RunOutcome.Shutdown()
  if (progress.submitEntered && !progress.acknowledged) return RunOutcome.DispatchUncertain()
  if (!progress.submitEntered) return RunOutcome.LaunchFailed()
  return dispatchFailed ? RunOutcome.EventStreamFailed() : RunOutcome.EventStreamEnded()
}

export interface DispatchFence {
  readonly reason: DispatchFailureCommand['reason']
  readonly outcome: DispatchFailureCommand['outcome']
}

/** An outcome the store must fence: every one but `Terminal`. */
export type FencedRunOutcome = Exclude<RunOutcome, { readonly _tag: 'Terminal' }>

const fences: { readonly [Tag in FencedRunOutcome['_tag']]: DispatchFence } = {
  Shutdown: { reason: 'shutdown', outcome: 'uncertain' },
  DispatchUncertain: { reason: 'dispatch-uncertain', outcome: 'uncertain' },
  LaunchFailed: { reason: 'launch-failed', outcome: 'failed' },
  EventStreamFailed: { reason: 'event-stream-failed', outcome: 'uncertain' },
  EventStreamEnded: { reason: 'event-stream-ended', outcome: 'uncertain' },
}

/** The dispatch failure that fences a non-terminal outcome. */
export const dispatchFenceFor = (outcome: FencedRunOutcome): DispatchFence => fences[outcome._tag]
