import type { DispatchFailureCommand } from '@watchtower/shared/schemas/workspace-store'
import * as Data from 'effect/Data'

/** Every outcome but `Terminal` lacks a terminal native event, so the store must fence it. */
export type RunOutcome = Data.TaggedEnum<{
  Terminal: Record<never, never>
  Shutdown: Record<never, never>
  /** Submit was never acknowledged, so the agent may or may not have the prompt. */
  DispatchUncertain: Record<never, never>
  LaunchFailed: Record<never, never>
  EventStreamFailed: Record<never, never>
  EventStreamEnded: Record<never, never>
}>

export const RunOutcome = Data.taggedEnum<RunOutcome>()

export interface RunProgress {
  readonly terminal: boolean
  readonly shuttingDown: boolean
  readonly submitEntered: boolean
  readonly acknowledged: boolean
}

/** In priority order: a terminal event wins over everything else. */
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

export type FencedRunOutcome = Exclude<RunOutcome, { readonly _tag: 'Terminal' }>

const fences: { readonly [Tag in FencedRunOutcome['_tag']]: DispatchFence } = {
  Shutdown: { reason: 'shutdown', outcome: 'uncertain' },
  DispatchUncertain: { reason: 'dispatch-uncertain', outcome: 'uncertain' },
  LaunchFailed: { reason: 'launch-failed', outcome: 'failed' },
  EventStreamFailed: { reason: 'event-stream-failed', outcome: 'uncertain' },
  EventStreamEnded: { reason: 'event-stream-ended', outcome: 'uncertain' },
}

export const dispatchFenceFor = (outcome: FencedRunOutcome): DispatchFence => fences[outcome._tag]
