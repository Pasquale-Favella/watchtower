import { TerminalRpcError, terminalRpcMessages } from '@watchtower/shared/rpc/terminal'
import {
  type DraftTerminalTarget,
  type TerminalId,
  terminalIdSchema,
  type TerminalOwner,
  type TerminalOwnerRequest,
  terminalSessionKey,
  type TerminalTarget,
  terminalTarget,
  terminalTargetPayload,
  terminalTargetSchema,
} from '@watchtower/shared/schemas/terminal'
import type { TaskId, WorkspaceCheckoutId } from '@watchtower/shared/schemas/workspace'
import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as Queue from 'effect/Queue'
import * as Atom from 'effect/reactivity/Atom'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'

import { ApplicationClient, ApplicationProtocolLayer } from '@/renderer/platform/lib/application-rpc.js'

import type { TerminalSessionEvent } from './terminal-storage.js'

const isTerminalRpcError = Schema.is(TerminalRpcError)

const terminalRuntime = ApplicationClient.runtime.factory(get =>
  Layer.merge(get(ApplicationClient.runtime.layer), ApplicationProtocolLayer),
)

export type TerminalSessionListener = (event: TerminalSessionEvent) => void

type SessionCommand =
  | { readonly _tag: 'write'; readonly data: string }
  | { readonly _tag: 'resize'; readonly cols: number; readonly rows: number }

const RECONNECT_MIN_MS = 250
const RECONNECT_MAX_MS = 5_000
/** These failures will not change on retry, so the pane reports them and stops. */
const PERMANENT_CODES = new Set(['cwd-unavailable', 'limit-reached', 'spawn-failed', 'invalid-request', 'conflict'])
const CONNECTION_LOST = 'Connection interrupted. Reconnecting.'

const listeners = new Map<string, Set<TerminalSessionListener>>()
const commandQueues = new Map<string, Queue.Queue<SessionCommand>>()

function publish(key: string, event: TerminalSessionEvent): void {
  for (const listener of [...(listeners.get(key) ?? [])]) listener(event)
}

/** Registers a pane for one session's events. Frames are delivered synchronously, in server order. */
export function subscribeTerminalSession(
  taskId: TerminalOwner,
  terminalId: TerminalId,
  listener: TerminalSessionListener,
): () => void {
  const key = terminalSessionKey(taskId, terminalId)
  const set = listeners.get(key) ?? new Set<TerminalSessionListener>()
  set.add(listener)
  listeners.set(key, set)
  return () => {
    set.delete(listener)
    if (set.size === 0 && listeners.get(key) === set) listeners.delete(key)
  }
}

/** Queues input or a resize for one attached session. Commands are sent in the order they were queued. */
export function sendTerminalCommand(taskId: TerminalOwner, terminalId: TerminalId, command: SessionCommand): boolean {
  const queue = commandQueues.get(terminalSessionKey(taskId, terminalId))
  return queue !== undefined && Queue.offerUnsafe(queue, command)
}

const failureMessage = (error: unknown): string => (isTerminalRpcError(error) ? error.message : CONNECTION_LOST)

/** Why a restart command was rejected. Nothing retries it, so a lost connection is not reported as reconnecting. */
export const restartFailureMessage = (error: unknown): string =>
  isTerminalRpcError(error) ? error.message : terminalRpcMessages.failed

/** Reconnect waits double from the minimum up to the maximum. */
function reconnectDelayMs(attempt: number): number {
  return Math.min(RECONNECT_MAX_MS, RECONNECT_MIN_MS * 2 ** attempt)
}

function createSessionAtom(taskId: TerminalOwner, terminalId: TerminalId) {
  const key = terminalSessionKey(taskId, terminalId)
  return terminalRuntime.atom(get =>
    Effect.gen(function* () {
      const rpc = yield* ApplicationClient
      const commands = yield* Queue.unbounded<SessionCommand>()
      commandQueues.set(key, commands)
      get.addFinalizer(() => {
        if (commandQueues.get(key) === commands) commandQueues.delete(key)
      })
      yield* Effect.forkChild(
        Stream.runForEach(Stream.fromQueue(commands), command =>
          (command._tag === 'write'
            ? rpc('terminal:write', { ...terminalTargetPayload(taskId), terminalId, data: command.data })
            : rpc('terminal:resize', {
                ...terminalTargetPayload(taskId),
                terminalId,
                cols: command.cols,
                rows: command.rows,
              })
          ).pipe(Effect.ignore),
        ),
      )

      let opened = false
      let attempt = 0
      while (true) {
        if (!opened) {
          const outcome = yield* Effect.exit(rpc('terminal:open', { ...terminalTargetPayload(taskId), terminalId }))
          if (Exit.isSuccess(outcome)) {
            opened = true
          } else {
            if (Cause.hasInterruptsOnly(outcome.cause)) return
            const failure = Option.getOrUndefined(Cause.findErrorOption(outcome.cause))
            publish(key, { _tag: 'failed', message: failureMessage(failure) })
            if (isTerminalRpcError(failure) && PERMANENT_CODES.has(failure.code)) return
            yield* Effect.sleep(reconnectDelayMs(attempt))
            attempt += 1
            continue
          }
        }

        const streamed = yield* Effect.exit(
          Stream.runForEach(rpc('terminal:attach', { ...terminalTargetPayload(taskId), terminalId }), frame =>
            Effect.sync(() => {
              attempt = 0
              publish(key, frame)
            }),
          ),
        )
        if (Exit.isSuccess(streamed)) {
          publish(key, { _tag: 'ended' })
          return
        }
        if (Cause.hasInterruptsOnly(streamed.cause)) return
        const failure = Option.getOrUndefined(Cause.findErrorOption(streamed.cause))
        if (isTerminalRpcError(failure) && failure.code === 'not-found') {
          publish(key, { _tag: 'ended' })
          return
        }
        if (isTerminalRpcError(failure) && failure.code === 'stream-overflow') {
          // The server ended a slow stream; a new attach begins with a fresh snapshot after a short pause.
          attempt = 0
          yield* Effect.sleep(RECONNECT_MIN_MS)
          continue
        }
        publish(key, { _tag: 'failed', message: failureMessage(failure) })
        yield* Effect.sleep(reconnectDelayMs(attempt))
        attempt += 1
        opened = false
      }
    }),
  )
}

/**
 * The family key of one session: its owner target and terminal id. The target is rebuilt field by field, so the
 * same session always gets the same key (one attachment), whatever property order the caller's object had.
 */
export function terminalSessionAtomKey(owner: TerminalOwner, terminalId: TerminalId): string {
  const target = terminalTarget(owner)
  const canonical: TerminalTarget =
    target.kind === 'task'
      ? { kind: 'task', taskId: target.taskId }
      : {
          kind: 'draft',
          draftId: target.draftId,
          projectId: target.projectId,
          ...(target.checkoutId ? { checkoutId: target.checkoutId } : {}),
        }
  return JSON.stringify([canonical, terminalId])
}

const sessionAtomKeySchema = Schema.fromJsonString(Schema.Tuple([terminalTargetSchema, terminalIdSchema]))
const decodeSessionAtomKey = Schema.decodeUnknownSync(sessionAtomKeySchema)

/**
 * One live attachment per session, keyed by `terminalSessionAtomKey`. Mounting it opens the session if needed, then
 * streams its snapshot and output. Unmounting ends the stream; the server keeps the process running.
 */
export const terminalSessionAtom = Atom.family((key: string) => {
  const [target, terminalId] = decodeSessionAtomKey(key)
  return createSessionAtom(target, terminalId)
})

export interface TerminalTabInput extends TerminalOwnerRequest {
  readonly terminalId: TerminalId
  readonly cols?: number | undefined
  readonly rows?: number | undefined
}

/** Tab commands are independent, so they run concurrently; each one reports its own result. */
export const openTerminalAtom = terminalRuntime.fn<TerminalTabInput>()(
  input => Effect.flatMap(ApplicationClient, rpc => rpc('terminal:open', input)),
  { concurrent: true },
)

export const restartTerminalAtom = terminalRuntime.fn<TerminalTabInput>()(
  input => Effect.flatMap(ApplicationClient, rpc => rpc('terminal:restart', input)),
  { concurrent: true },
)

export const closeTerminalAtom = terminalRuntime.fn<TerminalOwnerRequest & { readonly terminalId: TerminalId }>()(
  input => Effect.flatMap(ApplicationClient, rpc => rpc('terminal:close', input)),
  { concurrent: true },
)

export const listTerminalsAtom = () =>
  terminalRuntime.fn<TerminalOwnerRequest>()(
    input => Effect.flatMap(ApplicationClient, rpc => rpc('terminal:list', input)),
    { concurrent: true },
  )

export const adoptDraftTerminalsAtom = terminalRuntime.fn<{
  readonly draft: DraftTerminalTarget
  readonly taskId: TaskId
  readonly checkoutId?: WorkspaceCheckoutId | undefined
}>()(input => Effect.flatMap(ApplicationClient, rpc => rpc('terminal:adoptDraft', input)), { concurrent: true })

export const makeCloseTerminalAtom = () =>
  terminalRuntime.fn<TerminalOwnerRequest & { readonly terminalId: TerminalId }>()(
    input => Effect.flatMap(ApplicationClient, rpc => rpc('terminal:close', input)),
    { concurrent: true },
  )
