import type { WorkspaceStore } from '@watchtower/core/ports/workspace-store'
import type { AgentDriverEvent } from '@watchtower/shared/schemas/execution'
import type { RecordDriverEventCommand } from '@watchtower/shared/schemas/workspace-store'
import type * as Effect from 'effect/Effect'

import { withWriteSignal } from './outbox-signal.js'

/** Writes that can change what `listChatActivity` or the waiting proposals return. */
export const CHAT_ACTIVITY_WRITES = [
  'beginRun',
  'claimDispatch',
  'acknowledgeDispatch',
  'failDispatch',
  'requestInterrupt',
  'recoverWorker',
  'releaseDispatchAfterCleanup',
  'releaseRetiredDispatches',
  'enqueueFollowUp',
  'cancelQueuedFollowUp',
  'promoteNextFollowUp',
  'createTask',
  'renameTask',
  'setTaskArchived',
  'createDelegation',
  'settleDelegation',
  'reopenDelegation',
  'createDirectorProposal',
  'approveDirectorProposal',
  'dismissDirectorProposal',
] as const satisfies ReadonlyArray<keyof WorkspaceStore['Service']>

/** The other events, text above all, arrive many times a second and change no state. */
const STATE_EVENTS: ReadonlySet<AgentDriverEvent['kind']> = new Set([
  'turnStarted',
  'turnCompleted',
  'turnFailed',
  'turnInterrupted',
  'goalTurnStarted',
  'goalTurnCompleted',
  'requestPending',
  'requestResolved',
])

export const withChatActivitySignal = (
  store: WorkspaceStore['Service'],
  signal: Effect.Effect<void>,
): WorkspaceStore['Service'] =>
  withWriteSignal(
    withWriteSignal(store, CHAT_ACTIVITY_WRITES, signal),
    ['recordDriverEvent'],
    signal,
    (_runId, command) => STATE_EVENTS.has((command as RecordDriverEventCommand).event.kind),
  )
