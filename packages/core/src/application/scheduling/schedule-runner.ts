import type {
  ScheduleAction,
  ScheduleRunId,
  ScheduleRunReason,
  SettleScheduleRunCommand,
} from '@watchtower/shared/schemas/schedule'
import * as Clock from 'effect/Clock'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'

import { staleStart } from '../../domain/scheduling/due-schedule.js'
import type { WorkspaceStore } from '../../ports/workspace-store.js'

export type ScheduleActionResult = Pick<SettleScheduleRunCommand, 'status' | 'reason' | 'agentRunId'>

export const skippedAction = (reason: ScheduleRunReason): ScheduleActionResult => ({
  status: 'skipped',
  reason,
  agentRunId: null,
})

/** Must be idempotent on the run id: after a crash a start can run again. */
export type ScheduleActionHandlers = {
  readonly [K in ScheduleAction['_tag']]: (
    action: Extract<ScheduleAction, { readonly _tag: K }>,
    runId: ScheduleRunId,
  ) => Effect.Effect<ScheduleActionResult, unknown>
}

const perform = (
  handlers: ScheduleActionHandlers,
  action: ScheduleAction,
  runId: ScheduleRunId,
): Effect.Effect<ScheduleActionResult, unknown> => {
  switch (action._tag) {
    case 'director.check':
      return handlers['director.check'](action, runId)
    case 'automation.run':
      return handlers['automation.run'](action, runId)
  }
}

/** A failed action is recorded, not retried: the next due time tries again. */
export const makeScheduleRunner = (
  store: Pick<WorkspaceStore['Service'], 'getQueuedScheduleRun' | 'settleScheduleRun'>,
  handlers: ScheduleActionHandlers,
) =>
  Effect.fn('ScheduleRunner.run')(function* (runId: ScheduleRunId) {
    const run = yield* store.getQueuedScheduleRun(runId)
    if (!run) return
    const late = staleStart(run.timing, Date.parse(run.claimedAt), yield* Clock.currentTimeMillis)
    const result =
      run.current && !late
        ? yield* perform(handlers, run.action, runId).pipe(
            Effect.catch(error =>
              Effect.logWarning('schedule.action.failed', error).pipe(
                Effect.annotateLogs({ event: 'schedule.action.failed', action: run.action._tag }),
                Effect.as({ status: 'failed' as const, reason: 'unavailable' as const, agentRunId: null }),
              ),
            ),
          )
        : skippedAction(run.current ? 'missed' : 'changed')
    yield* store.settleScheduleRun({ runId, ...result, settledAt: DateTime.formatIso(yield* DateTime.now) })
  })
