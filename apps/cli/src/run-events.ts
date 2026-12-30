import type { WorkspaceRpcError } from '@watchtower/shared/rpc/workspace'
import {
  type AgentDriverEvent,
  agentDriverEventSchema,
  type AgentRequest,
  type AgentRun,
} from '@watchtower/shared/schemas/execution'
import type { AgentRunId, ConversationId } from '@watchtower/shared/schemas/workspace'
import {
  deliveryOutcomeSchema,
  type WorkspaceConversationPage,
  type WorkspaceExecutionEvent,
  workspaceExecutionEventSchema,
  type WorkspacePayloadReference,
} from '@watchtower/shared/schemas/workspace-store'
import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as Ref from 'effect/Ref'
import type { RpcClientError } from 'effect/rpc/RpcClientError'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'

import { isActive } from './chats.js'
import { CliFailure } from './failure.js'
import { WorkspaceClient } from './workspace-client.js'

export type RunOutcome = 'completed' | 'failed' | 'interrupted' | 'uncertain'

/** What a person following a Run needs to see. */
export type RunUpdate =
  | { readonly _tag: 'Text'; readonly text: string; readonly itemId: string | null }
  | { readonly _tag: 'Tool'; readonly name: string; readonly detail: string | null }
  | { readonly _tag: 'Notice'; readonly message: string }
  | { readonly _tag: 'Request'; readonly request: AgentRequest }
  | { readonly _tag: 'RequestResolved'; readonly requestId: string }
  | { readonly _tag: 'Ended'; readonly outcome: RunOutcome; readonly message: string | null }

const PAYLOAD_PAGE_LIMIT = 65_536

const decodeDriverEvent = Schema.decodeUnknownOption(agentDriverEventSchema)
const decodeExecutionEventJson = Schema.decodeUnknownEffect(Schema.fromJsonString(workspaceExecutionEventSchema))

const ended = (outcome: RunOutcome, message: string | null = null): RunUpdate => ({ _tag: 'Ended', outcome, message })

function driverUpdate(event: AgentDriverEvent): RunUpdate | null {
  switch (event.kind) {
    case 'textDelta':
      return { _tag: 'Text', text: event.text, itemId: event.itemId ?? null }
    case 'toolStarted':
      return { _tag: 'Tool', name: event.name, detail: event.command ?? event.paths?.[0] ?? event.description ?? null }
    case 'nativeNotice':
      return { _tag: 'Notice', message: event.message }
    case 'requestPending':
      return { _tag: 'Request', request: event.request }
    case 'requestResolved':
      return { _tag: 'RequestResolved', requestId: event.requestId }
    case 'turnCompleted':
      return ended('completed')
    case 'turnFailed':
      return ended('failed', event.message)
    case 'turnInterrupted':
      return ended('interrupted')
    default:
      return null
  }
}

export function runUpdate(event: WorkspaceExecutionEvent): RunUpdate | null {
  switch (event.kind) {
    case 'driverEvent':
      return Option.match(decodeDriverEvent(event.data.event), { onNone: () => null, onSome: driverUpdate })
    case 'runFailed':
      return ended('failed', 'The agent could not start.')
    case 'runUncertain':
    case 'runRecoveryRequired':
      return ended('uncertain', 'The server lost track of the agent. Its work may be incomplete.')
    default:
      return null
  }
}

/** A large event arrives shortened, with a reference to its full content. */
const fullEvent = Effect.fnUntraced(function* (reference: WorkspacePayloadReference) {
  const client = yield* WorkspaceClient
  let json = ''
  let afterOffset: number | null = 0
  while (afterOffset !== null) {
    const page: { readonly json: string; readonly nextAfterOffset: number | null } = yield* client[
      'workspace:readWorkspacePayload'
    ]({ reference, afterOffset, limit: PAYLOAD_PAGE_LIMIT })
    json += page.json
    afterOffset = page.nextAfterOffset
  }
  return yield* decodeExecutionEventJson(json)
})

const connectionLost = CliFailure.failed('The connection to the server was lost.')

/**
 * The Run's updates after a sequence, up to and including its end. When the server drops a slow reader the stream
 * resumes from the last event it received.
 */
export const followRun = (runId: AgentRunId, afterSequence: number) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const client = yield* WorkspaceClient
      const cursor = yield* Ref.make(afterSequence)
      const events = Stream.unwrap(
        Effect.map(Ref.get(cursor), sequence => client['workspace:events']({ afterSequence: sequence })),
      ).pipe(
        Stream.flatMap(frame => Stream.fromIterable(frame.page.events)),
        Stream.tap(event => Ref.set(cursor, event.sequence)),
      )
      const resumed: typeof events = events.pipe(
        Stream.catchIf(
          error => error._tag === 'WorkspaceRpcError' && error.code === 'stream-overflow',
          () => resumed,
        ),
      )
      return resumed.pipe(
        // A server that stops interrupts the call, which must not read as this command being interrupted.
        Stream.catchCause((cause): Stream.Stream<never, CliFailure | WorkspaceRpcError | RpcClientError> =>
          Cause.hasInterruptsOnly(cause) ? Stream.fail(connectionLost) : Stream.failCause(cause),
        ),
        Stream.concat(Stream.fail(connectionLost)),
        Stream.filter(event => event.runId === runId),
        Stream.mapEffect(event => (event.payloadRef ? fullEvent(event.payloadRef) : Effect.succeed(event))),
        Stream.map(runUpdate),
        Stream.filter(update => update !== null),
        Stream.takeUntil(update => update._tag === 'Ended'),
      )
    }),
  )

const HISTORY_PAGE_LIMIT = 500

const decodeDelivery = Schema.decodeUnknownOption(
  Schema.Struct({ requestId: Schema.String, outcome: deliveryOutcomeSchema.fields.outcome }),
)

function delivery(event: WorkspaceExecutionEvent) {
  return event.kind === 'requestResponseSettled' ? Option.getOrNull(decodeDelivery(event.data)) : null
}

function answeredRequest(event: WorkspaceExecutionEvent): string | null {
  const settled = delivery(event)
  if (settled) return settled.outcome === 'accepted' ? settled.requestId : null
  const update = runUpdate(event)
  return update?._tag === 'RequestResolved' ? update.requestId : null
}

function pendingRequest(event: WorkspaceExecutionEvent): string | null {
  const update = runUpdate(event)
  return update?._tag === 'Request' ? update.request.requestId : null
}

/** Where a Run's events begin, and which of its requests nobody can answer any more. */
export const runHistory = Effect.fn('RunEvents.history')(function* (conversationId: ConversationId, run: AgentRun) {
  const client = yield* WorkspaceClient
  const settled = new Set<string>()
  const refused = new Set<string>()
  let beforeSequence: number | undefined
  while (true) {
    const page: WorkspaceConversationPage = yield* client['workspace:readConversationPage']({
      conversationId,
      afterSequence: 0,
      limit: HISTORY_PAGE_LIMIT,
      direction: 'backward',
      ...(beforeSequence === undefined ? {} : { beforeSequence }),
    })
    const events = page.items.map(item => item.event).filter(event => event.runId === run.id)
    for (const event of events) {
      const requestId = isActive(run) ? answeredRequest(event) : pendingRequest(event)
      if (requestId !== null) settled.add(requestId)
      const answer = delivery(event)
      if (answer && answer.outcome !== 'accepted') refused.add(answer.requestId)
    }
    const first = events.find(event => event.kind === 'runQueued')
    if (first) return { afterSequence: first.sequence - 1, settled, refused }
    if (!page.hasMore || page.nextBeforeSequence == null) return { afterSequence: 0, settled, refused }
    beforeSequence = page.nextBeforeSequence
  }
})
