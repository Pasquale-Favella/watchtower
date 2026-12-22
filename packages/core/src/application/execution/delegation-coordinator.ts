import {
  DELEGATION_RESULT_MAX_CHARS,
  DelegationError,
  type DelegationId,
  type DelegationRecord,
  type DelegationSettledStatus,
} from '@watchtower/shared/schemas/delegation'
import { agentDriverEventSchema, type AgentRunStatus } from '@watchtower/shared/schemas/execution'
import type { AgentRunId, TaskId } from '@watchtower/shared/schemas/workspace'
import type {
  BeginRunCommand,
  DelegationQuery,
  ReopenDelegationCommand,
  WorkspaceExecutionEvent,
  WorkspaceStoreError,
} from '@watchtower/shared/schemas/workspace-store'
import * as Context from 'effect/Context'
import * as DateTime from 'effect/DateTime'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'

import { delegationStatusFromRun, isSettledDelegationStatus } from '../../domain/delegation/status.js'
import { delegationWakePrompt } from '../../domain/delegation/wake.js'
import { WorkspaceStore } from '../../ports/workspace-store.js'
import { ExecutionService, type ExecutionServiceError } from '../commands/execution-service.js'
import { makeKeyedMutex } from './keyed-mutex.js'
import { captureRunResult } from './run-result.js'

const decodeAgentDriverEvent = Schema.decodeUnknownOption(agentDriverEventSchema)

const RUN_TERMINAL: ReadonlySet<AgentRunStatus> = new Set<AgentRunStatus>([
  'interrupted',
  'completed',
  'failed',
  'uncertain',
  'recoveryRequired',
])

const RECOVERY_BATCH = 200

const now = Effect.map(DateTime.now, DateTime.formatIso)

const notFound = () => new DelegationError({ code: 'not-found', message: 'Delegation was not found.' })

/**
 * The first child Run keeps the original id, so a wake queued by an older version is not queued
 * twice. Each later child Run owes its own wake.
 */
const wakeCommandId = (record: Pick<DelegationRecord, 'id' | 'childRunId' | 'wakeAttempts'>): string => {
  const base =
    record.childRunId === null || record.childRunId === `run-${record.id.slice('dlg-'.length)}`
      ? `delegation-wake:${record.id}`
      : `delegation-wake:${record.id}:${record.childRunId}`
  // A lost delivery gets its own id, while a replay of the same attempt still dedupes.
  const lost = record.wakeAttempts ?? 0
  return lost === 0 ? base : `${base}:retry-${lost}`
}

/**
 * Register before the child launches, so a child that settles during launch hands over its result
 * instead of queueing a wake.
 */
export interface DelegationWatch {
  /** Null on timeout, after upgrading the wake to `always`. */
  readonly awaitSettled: (timeoutMs: number) => Effect.Effect<DelegationRecord | null, WorkspaceStoreError>
  /** For a watch never awaited to the end, such as an interrupted caller. Idempotent. */
  readonly release: () => Effect.Effect<void>
}

/**
 * Each Delegation changes under its own lock, so a settle, a cancel and a wait timeout never
 * interleave.
 */
export class DelegationCoordinator extends Context.Service<
  DelegationCoordinator,
  {
    readonly observe: (event: WorkspaceExecutionEvent) => Effect.Effect<void>
    readonly runFinished: (claim: { readonly runId: AgentRunId; readonly taskId: TaskId }) => Effect.Effect<void>
    /**
     * Under the Delegation lock: a cancel lands either before the launch decision, which then
     * launches nothing, or after it, and interrupts the Run.
     */
    readonly launch: (
      delegationId: DelegationId,
      command: BeginRunCommand,
    ) => Effect.Effect<boolean, WorkspaceStoreError | ExecutionServiceError | DelegationError>
    /**
     * Null when the Delegation is still live, so the caller can message the running child instead.
     */
    readonly resume: (
      delegationId: DelegationId,
      reopen: ReopenDelegationCommand,
      command: BeginRunCommand,
    ) => Effect.Effect<DelegationRecord | null, WorkspaceStoreError | ExecutionServiceError | DelegationError>
    /** Call before the child launches. */
    readonly watch: (
      delegationId: DelegationId,
    ) => Effect.Effect<DelegationWatch, WorkspaceStoreError | DelegationError>
    /**
     * For a child Run that never started. The parent hears of it through the wake or an attached
     * waiter.
     */
    readonly settleLaunchFailure: (
      delegationId: DelegationId,
    ) => Effect.Effect<DelegationRecord, WorkspaceStoreError | ExecutionServiceError | DelegationError>
    /**
     * Sends no wake. A child whose Run was never claimed has no worker to report back, so it
     * settles here.
     */
    readonly cancel: (
      delegationId: DelegationId,
    ) => Effect.Effect<DelegationRecord, WorkspaceStoreError | ExecutionServiceError | DelegationError>
    /**
     * Never re-dispatches a child, because the parent Run that asked for it has ended. Owed wakes
     * are replayed by the outbox, not here.
     */
    readonly recover: (ownerEpoch: number) => Effect.Effect<void, WorkspaceStoreError | ExecutionServiceError>
    /** Outbox handler. Idempotent: the follow-up is keyed by the wake command id. */
    readonly deliverWake: (
      delegationId: DelegationId,
      settledAt: string,
    ) => Effect.Effect<void, WorkspaceStoreError | ExecutionServiceError>
  }
>()('watchtower/core/application/DelegationCoordinator') {
  static readonly layer = Layer.effect(
    DelegationCoordinator,
    Effect.gen(function* () {
      const store = yield* WorkspaceStore
      const execution = yield* ExecutionService
      const waiters = new Map<DelegationId, Deferred.Deferred<DelegationRecord>>()
      const { withLock } = makeKeyedMutex<DelegationId>()

      /**
       * The wake stays `pending` in the queue and becomes `delivered` when the parent's next turn
       * shows it.
       */
      const enqueueWake = Effect.fn('DelegationCoordinator.enqueueWake')(function* (record: DelegationRecord) {
        yield* execution.enqueueFollowUp({
          commandId: wakeCommandId(record),
          issuedAt: yield* now,
          taskId: record.parentTaskId,
          conversationId: record.parentConversationId,
          prompt: delegationWakePrompt(record),
          origin: 'delegation',
          delegationId: record.id,
        })
      })

      function delegations(query: Pick<DelegationQuery, 'parentTaskId' | 'parentRunId' | 'activeOnly' | 'wakeState'>) {
        return Stream.paginate<DelegationQuery['before'], DelegationRecord, WorkspaceStoreError>(undefined, before =>
          store.listDelegations({ ...query, before, limit: 50 }).pipe(
            Effect.map(page => {
              const last = page.items.at(-1)
              const next =
                page.truncated && last ? Option.some({ createdAt: last.createdAt, id: last.id }) : Option.none()
              return [page.items, next] as const
            }),
          ),
        )
      }

      const markWakesDelivered = Effect.fn('DelegationCoordinator.markWakesDelivered')(function* (taskId: TaskId) {
        const pending = delegations({ parentTaskId: taskId, wakeState: 'pending' })
        const first = Option.getOrUndefined(yield* Stream.runHead(pending))
        if (!first) return
        const conversation = yield* store.readConversationPage(first.parentConversationId, 0, 100, undefined, {
          direction: 'backward',
        })
        // A resumed Delegation settles more than once, so only a wake message after this settlement
        // counts.
        const latestWake = new Map<string, string>()
        for (const item of conversation.items) {
          const message = item.userMessage
          if (!message?.delegation) continue
          const seen = latestWake.get(message.delegation.delegationId)
          if (!seen || message.createdAt > seen) latestWake.set(message.delegation.delegationId, message.createdAt)
        }
        yield* Stream.runForEach(pending, record => {
          const wakeAt = latestWake.get(record.id)
          if (!wakeAt || record.settledAt === null || wakeAt < record.settledAt) return Effect.void
          // A resume may have replaced this settlement since the listing.
          return withLock(
            record.id,
            Effect.gen(function* () {
              const current = yield* store.getDelegation(record.id)
              if (!current || current.settledAt !== record.settledAt || current.wakeState !== 'pending') return
              yield* store.setDelegationWake({
                commandId: `delegation-wake-delivered:${record.id}`,
                delegationId: record.id,
                wakeState: 'delivered',
                occurredAt: yield* now,
              })
            }),
          )
        })
      })

      /**
       * Call under the Delegation lock, so a waiter is either attached or detached, never both. A
       * `settledOnly` wake with an attached waiter owes nothing; otherwise the store enqueues the
       * owed wake in the same transaction.
       */
      const finish = Effect.fn('DelegationCoordinator.finish')(function* (
        record: Pick<DelegationRecord, 'id' | 'wake'>,
        outcome: {
          readonly status: DelegationSettledStatus
          readonly resultText: string | null
          readonly resultTruncated: boolean
        },
      ) {
        const waiter = waiters.get(record.id)
        const settled = yield* store.settleDelegation({
          commandId: `delegation-settle:${record.id}`,
          delegationId: record.id,
          status: outcome.status,
          resultText: outcome.resultText,
          resultTruncated: outcome.resultTruncated,
          occurredAt: yield* now,
          wakeState: record.wake === 'settledOnly' && waiter !== undefined ? 'disposed' : 'pending',
        })
        waiters.delete(record.id)
        if (waiter) yield* Deferred.succeed(waiter, settled)
        return settled
      })

      const deliverWake = Effect.fn('DelegationCoordinator.deliverWake')(function* (
        delegationId: DelegationId,
        settledAt: string,
      ) {
        yield* withLock(
          delegationId,
          Effect.gen(function* () {
            const current = yield* store.getDelegation(delegationId)
            // Delivered, disposed, or replaced by a later settlement: nothing is owed.
            if (!current || current.wakeState !== 'pending' || current.settledAt !== settledAt) return
            yield* enqueueWake(current)
          }),
        )
      })

      const queuedParentMessages = Effect.fn('DelegationCoordinator.queuedParentMessages')(function* (
        record: DelegationRecord,
      ) {
        const found: Array<{ readonly commandId: string; readonly held: boolean }> = []
        let afterPosition = 0
        while (true) {
          const page = yield* store.listQueuedFollowUps(record.childConversationId, { afterPosition, limit: 50 })
          for (const item of page.items) {
            const delegation = item.origin === 'chat' ? item.chatSender?.delegation : undefined
            if (delegation?.id === record.id && delegation.from === 'parent')
              found.push({ commandId: item.commandId, held: item.held === true })
          }
          if (page.nextAfterPosition === null) return found
          afterPosition = page.nextAfterPosition
        }
      })

      /**
       * Call under the Delegation lock. A completed child with a queued parent message does not
       * settle: the queue promotes it into the next child Run, so the result and wake come once.
       * Any other ending settles and drops those messages, which would start a Run no Delegation
       * follows.
       */
      const settleFromRun = Effect.fn('DelegationCoordinator.settleFromRun')(function* (
        record: DelegationRecord,
        runStatus: AgentRunStatus,
      ) {
        const status = delegationStatusFromRun({
          runStatus,
          cancelRequested: record.cancelRequestedAt !== null,
          pendingRequest: false,
        })
        if (!isSettledDelegationStatus(status)) return record
        const queued = yield* queuedParentMessages(record)
        if (status === 'completed' && queued.some(item => !item.held)) return record
        for (const item of queued)
          yield* execution
            .cancelQueuedFollowUp(record.childConversationId, item.commandId)
            .pipe(Effect.catch(() => Effect.void))
        const result = record.childRunId
          ? yield* captureRunResult(
              store,
              record.childConversationId,
              record.childRunId,
              DELEGATION_RESULT_MAX_CHARS,
            ).pipe(Effect.catch(() => Effect.succeed({ text: '', truncated: false })))
          : { text: '', truncated: false }
        return yield* finish(record, {
          status,
          resultText: result.text.length > 0 ? result.text : null,
          resultTruncated: result.truncated,
        })
      })

      const launchFailure = {
        status: 'failed',
        resultText: 'The delegated task could not start.',
        resultTruncated: false,
      } as const

      const settleLaunchFailure = Effect.fn('DelegationCoordinator.settleLaunchFailure')(function* (
        delegationId: DelegationId,
      ) {
        return yield* withLock(
          delegationId,
          Effect.gen(function* () {
            const current = yield* store.getDelegation(delegationId)
            if (!current) return yield* Effect.fail(notFound())
            if (current.settledAt !== null) return current
            return yield* finish(current, launchFailure)
          }),
        )
      })

      const launch = Effect.fn('DelegationCoordinator.launch')(function* (
        delegationId: DelegationId,
        command: BeginRunCommand,
      ) {
        return yield* withLock(
          delegationId,
          Effect.gen(function* () {
            const current = yield* store.getDelegation(delegationId)
            if (!current) return yield* Effect.fail(notFound())
            if (current.settledAt !== null || current.cancelRequestedAt !== null) return false
            yield* execution.start(command, { parentRunId: current.parentRunId })
            return true
          }),
        )
      })

      const resume = Effect.fn('DelegationCoordinator.resume')(function* (
        delegationId: DelegationId,
        reopen: ReopenDelegationCommand,
        command: BeginRunCommand,
      ) {
        return yield* withLock(
          delegationId,
          Effect.gen(function* () {
            const current = yield* store.getDelegation(delegationId)
            if (!current) return yield* Effect.fail(notFound())
            if (current.childRunId === reopen.childRunId) return current
            if (current.settledAt === null) return null
            const reopened = yield* store.reopenDelegation(reopen)
            const started = yield* Effect.exit(execution.start(command, { parentRunId: reopened.parentRunId }))
            if (started._tag === 'Success') return reopened
            return yield* finish(reopened, launchFailure)
          }),
        )
      })

      const childRun = Effect.fn('DelegationCoordinator.childRun')(function* (record: DelegationRecord) {
        if (!record.childRunId) return null
        const snapshot = yield* store.readTaskSnapshot(record.childTaskId, RECOVERY_BATCH)
        return snapshot.runs.find(run => run.id === record.childRunId) ?? null
      })

      const childRunStatus = (record: DelegationRecord) => Effect.map(childRun(record), run => run?.status ?? null)

      const cancelRecord = Effect.fn('DelegationCoordinator.cancel')(function* (delegationId: DelegationId) {
        return yield* withLock(
          delegationId,
          Effect.gen(function* () {
            const current = yield* store.getDelegation(delegationId)
            if (!current) return yield* Effect.fail(notFound())
            if (current.settledAt !== null) return current
            const requested = yield* store.requestDelegationCancel(delegationId, yield* now)
            // The parent asked for the stop, so no wake is owed.
            yield* store.setDelegationWake({
              commandId: `delegation-wake-cancelled:${delegationId}`,
              delegationId,
              wakeState: 'disposed',
              occurredAt: yield* now,
            })
            // The store caps a page at 50 items.
            let afterPosition = 0
            while (true) {
              const queued = yield* store.listQueuedFollowUps(requested.childConversationId, {
                afterPosition,
                limit: 50,
              })
              for (const item of queued.items)
                yield* execution.cancelQueuedFollowUp(requested.childConversationId, item.commandId)
              if (queued.nextAfterPosition === null) break
              afterPosition = queued.nextAfterPosition
            }
            const runStatus = yield* childRunStatus(requested)
            if (runStatus === null || runStatus === 'queued')
              return yield* finish(requested, { status: 'cancelled', resultText: null, resultTruncated: false })
            if (requested.childRunId)
              yield* execution.interrupt(requested.childRunId).pipe(Effect.catch(() => Effect.void))
            return (yield* store.getDelegation(delegationId)) ?? requested
          }),
        )
      })

      const observe = Effect.fn('DelegationCoordinator.observe')(function* (event: WorkspaceExecutionEvent) {
        if (event.kind !== 'driverEvent') return
        const decoded = decodeAgentDriverEvent(event.data['event'])
        if (Option.isNone(decoded)) return
        const driver = decoded.value
        if (driver.kind === 'turnStarted') yield* markWakesDelivered(event.taskId)
      })

      const runFinished = Effect.fn('DelegationCoordinator.runFinished')(
        function* (claim: { readonly runId: AgentRunId; readonly taskId: TaskId }) {
          const child = yield* store.getDelegationByChildTask(claim.taskId)
          if (child && child.childRunId === claim.runId) {
            yield* withLock(
              child.id,
              Effect.gen(function* () {
                const current = yield* store.getDelegation(child.id)
                if (!current || current.settledAt !== null) return
                const runStatus = yield* childRunStatus(current)
                if (runStatus === null || !RUN_TERMINAL.has(runStatus)) return
                yield* settleFromRun(current, runStatus)
              }),
            )
          }
          // A completed parent keeps its children running; their wakes start it again.
          const started = delegations({ parentRunId: claim.runId, activeOnly: true })
          if (Option.isNone(yield* Stream.runHead(started))) return
          const snapshot = yield* store.readTaskSnapshot(claim.taskId, RECOVERY_BATCH)
          if (snapshot.runs.find(run => run.id === claim.runId)?.status !== 'interrupted') return
          yield* Stream.runForEach(started, delegation => cancelRecord(delegation.id).pipe(Effect.ignore))
        },
        Effect.catchCause(() => Effect.void),
      )

      const upgradeWake = Effect.fn('DelegationCoordinator.upgradeWake')(function* (delegationId: DelegationId) {
        const current = yield* store.getDelegation(delegationId)
        if (!current || current.settledAt !== null || current.wake === 'always') return
        yield* store.setDelegationWake({
          commandId: `delegation-wake-upgraded:${delegationId}`,
          delegationId,
          wakeState: current.wakeState,
          wake: 'always',
          occurredAt: yield* now,
        })
      })

      /** After detaching, the result queues as a wake. */
      const detachWaiter = (delegationId: DelegationId, deferred: Deferred.Deferred<DelegationRecord>) =>
        withLock(
          delegationId,
          Effect.suspend(() => {
            if (waiters.get(delegationId) !== deferred) return Effect.void
            waiters.delete(delegationId)
            return upgradeWake(delegationId)
          }),
        )

      const watch = Effect.fn('DelegationCoordinator.watch')(function* (delegationId: DelegationId) {
        const deferred = yield* Deferred.make<DelegationRecord>()
        yield* withLock(
          delegationId,
          Effect.gen(function* () {
            const current = yield* store.getDelegation(delegationId)
            if (!current) return yield* Effect.fail(notFound())
            if (current.settledAt !== null) yield* Deferred.succeed(deferred, current)
            else waiters.set(delegationId, deferred)
          }),
        )
        return {
          awaitSettled: timeoutMs =>
            Effect.gen(function* () {
              const result = yield* Deferred.await(deferred).pipe(Effect.timeoutOption(timeoutMs))
              if (Option.isSome(result)) return result.value
              yield* detachWaiter(delegationId, deferred)
              // Settlement takes the waiter under the lock, so a completed deferred means its
              // result is here.
              if (!(yield* Deferred.isDone(deferred))) return null
              return yield* Deferred.await(deferred)
            }),
          release: () => detachWaiter(delegationId, deferred).pipe(Effect.ignore),
        } satisfies DelegationWatch
      })

      const recoverDelegation = Effect.fn('DelegationCoordinator.recoverDelegation')(function* (
        delegationId: DelegationId,
        ownerEpoch: number,
      ) {
        const record = yield* store.getDelegation(delegationId)
        if (!record || record.settledAt !== null) return
        const read = yield* childRun(record).pipe(Effect.option)
        if (Option.isNone(read)) return
        const run = read.value
        if (run === null) {
          // The app stopped between a resume and its launch: nothing will report back, so it
          // settles as a failed launch.
          if (record.childRunId === null) return
          yield* withLock(
            record.id,
            Effect.gen(function* () {
              const current = yield* store.getDelegation(record.id)
              if (!current || current.settledAt !== null || (yield* childRunStatus(current)) !== null) return
              yield* finish(current, launchFailure)
            }),
          ).pipe(Effect.catch(() => Effect.void))
          return
        }
        if (run.status === 'queued') {
          yield* withLock(
            record.id,
            Effect.gen(function* () {
              const current = yield* store.getDelegation(record.id)
              if (!current || current.settledAt !== null || !current.childRunId) return
              if ((yield* childRunStatus(current)) !== 'queued') return
              yield* store.failDispatch(current.childRunId, {
                ownerEpoch,
                occurredAt: yield* now,
                outcome: 'failed',
                reason: 'launch-failed',
              })
              yield* finish(current, launchFailure)
            }),
          ).pipe(Effect.catch(() => Effect.void))
          return
        }
        if (!RUN_TERMINAL.has(run.status)) return
        yield* withLock(
          record.id,
          Effect.gen(function* () {
            const current = yield* store.getDelegation(record.id)
            if (!current || current.settledAt !== null) return
            if (run.status === 'failed' && run.failure === 'launch-failed') yield* finish(current, launchFailure)
            else yield* settleFromRun(current, run.status)
          }),
        )
      })

      const recover = Effect.fn('DelegationCoordinator.recover')(function* (ownerEpoch: number) {
        // Listed first: a replayed wake can start a parent that creates new Delegations, and those
        // must not be treated as abandoned.
        const candidates: Array<DelegationId> = []
        yield* Stream.runForEach(delegations({ activeOnly: true }), record =>
          Effect.sync(() => candidates.push(record.id)),
        )
        for (const delegationId of candidates) yield* recoverDelegation(delegationId, ownerEpoch)
      })

      return DelegationCoordinator.of({
        observe: event => observe(event).pipe(Effect.catchCause(() => Effect.void)),
        runFinished,
        watch,
        settleLaunchFailure,
        launch,
        resume,
        cancel: cancelRecord,
        recover,
        deliverWake,
      })
    }),
  )
}
