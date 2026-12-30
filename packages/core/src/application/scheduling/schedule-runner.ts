import type {
  ScheduleAction,
  ScheduleRunId,
  ScheduleRunReason,
  SettleScheduleRunCommand,
} from '@watchtower/shared/schemas/schedule'
import type { AgentRunId } from '@watchtower/shared/schemas/workspace'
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

export interface ScheduleActionHandler<Action extends ScheduleAction> {
  /** The agent run an earlier delivery of this start left behind when the app quit before it was recorded. */
  readonly findStarted: (action: Action, runId: ScheduleRunId) => Effect.Effect<AgentRunId | null, unknown>
  readonly start: (action: Action, runId: ScheduleRunId) => Effect.Effect<ScheduleActionResult, unknown>
}

export type ScheduleActionHandlers = {
  readonly [K in ScheduleAction['_tag']]: ScheduleActionHandler<Extract<ScheduleAction, { readonly _tag: K }>>
}

const deliver = <Action extends ScheduleAction>(
  handler: ScheduleActionHandler<Action>,
  action: Action,
  { id, refused }: { readonly id: ScheduleRunId; readonly refused: ScheduleRunReason | null },
) =>
  Effect.gen(function* () {
    const agentRunId = yield* handler.findStarted(action, id)
    if (agentRunId) return { status: 'started' as const, reason: null, agentRunId }
    return refused ? skippedAction(refused) : yield* handler.start(action, id)
  })

const perform = (
  handlers: ScheduleActionHandlers,
  action: ScheduleAction,
  run: Parameters<typeof deliver>[2],
): Effect.Effect<ScheduleActionResult, unknown> => {
  switch (action._tag) {
    case 'director.check':
      return deliver(handlers['director.check'], action, run)
    case 'automation.run':
      return deliver(handlers['automation.run'], action, run)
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
    const { action } = run
    const late = staleStart(run.timing, Date.parse(run.claimedAt), yield* Clock.currentTimeMillis)
    const refused = run.current ? (late ? 'missed' : null) : 'changed'
    const result = yield* perform(handlers, action, { id: runId, refused }).pipe(
      Effect.catch(error =>
        Effect.logWarning('schedule.action.failed', error).pipe(
          Effect.annotateLogs({ event: 'schedule.action.failed', action: action._tag }),
          Effect.as({ status: 'failed' as const, reason: 'unavailable' as const, agentRunId: null }),
        ),
      ),
    )
    yield* store.settleScheduleRun({ runId, ...result, settledAt: DateTime.formatIso(yield* DateTime.now) })
  })
