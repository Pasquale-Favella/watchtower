import { describe, expect, it } from 'vitest'

import { classifyRunOutcome, dispatchFenceFor, RunOutcome } from '@/core/application/execution/run-outcome.js'
import { shutdownBudget } from '@/core/application/execution/shutdown-budget.js'

const progress = { terminal: false, shuttingDown: false, submitEntered: true, acknowledged: true }

describe('run outcome', () => {
  it('lets a terminal event win over shutdown and a failed dispatch', () => {
    expect(classifyRunOutcome({ ...progress, terminal: true, shuttingDown: true }, true)).toEqual(RunOutcome.Terminal())
  })

  it('classifies by how far the Run got', () => {
    expect(classifyRunOutcome({ ...progress, shuttingDown: true, submitEntered: false }, true)._tag).toBe('Shutdown')
    expect(classifyRunOutcome({ ...progress, acknowledged: false }, false)._tag).toBe('DispatchUncertain')
    expect(classifyRunOutcome({ ...progress, submitEntered: false, acknowledged: false }, true)._tag).toBe(
      'LaunchFailed',
    )
    expect(classifyRunOutcome(progress, true)._tag).toBe('EventStreamFailed')
    expect(classifyRunOutcome(progress, false)._tag).toBe('EventStreamEnded')
  })

  it('fences only a Run that never reached submit as failed', () => {
    expect(dispatchFenceFor(RunOutcome.LaunchFailed())).toEqual({ reason: 'launch-failed', outcome: 'failed' })
    expect(dispatchFenceFor(RunOutcome.Shutdown())).toEqual({ reason: 'shutdown', outcome: 'uncertain' })
    expect(dispatchFenceFor(RunOutcome.DispatchUncertain())).toEqual({
      reason: 'dispatch-uncertain',
      outcome: 'uncertain',
    })
    expect(dispatchFenceFor(RunOutcome.EventStreamFailed()).reason).toBe('event-stream-failed')
    expect(dispatchFenceFor(RunOutcome.EventStreamEnded()).reason).toBe('event-stream-ended')
  })
})

describe('shutdown budget', () => {
  it('gives two thirds of the deadline to the drain and splits the rest', () => {
    expect(shutdownBudget(10_000)).toEqual({
      drainMs: 6_666,
      forcedCleanupMs: 3_334,
      forcedFiberMs: 1_667,
      forcedScopeMs: 1_667,
    })
  })

  it('keeps every share at least one millisecond', () => {
    expect(shutdownBudget(1)).toEqual({ drainMs: 1, forcedCleanupMs: 1, forcedFiberMs: 1, forcedScopeMs: 1 })
  })
})
