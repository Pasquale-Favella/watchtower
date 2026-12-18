import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import * as Sqlite from '@effect/sql-sqlite-node'
import { WorkspaceStore } from '@watchtower/core/ports/workspace-store'
import type { DelegationRecord } from '@watchtower/shared/schemas/delegation'
import type { BeginRunCommand } from '@watchtower/shared/schemas/workspace-store'
import { describe, expect, it } from '@watchtower/test-support/effect'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as SqlClient from 'effect/sql/SqlClient'

import { WorkspaceStoreLive } from '../src/sqlite/workspace/workspace-store.js'

const ts = '2026-10-29T10:00:00Z'

/** A real workspace database, plus a second connection the test uses to seed and inspect outbox rows. */
const withOutboxDatabase = <A, E>(body: Effect.Effect<A, E, WorkspaceStore | SqlClient.SqlClient>) =>
  Effect.acquireRelease(
    Effect.sync(() => mkdtempSync(join(tmpdir(), 'watchtower-outbox-'))),
    directory => Effect.sync(() => rmSync(directory, { recursive: true, force: true })),
  ).pipe(
    Effect.flatMap(directory => {
      const filename = join(directory, 'workspace.sqlite')
      // The store migrates first; the seeding connection opens the migrated file afterwards.
      const layer = Sqlite.SqliteClient.layer({ filename }).pipe(Layer.provideMerge(WorkspaceStoreLive({ filename })))
      return Effect.provide(body, layer)
    }),
  )

const seed = (
  kind: string,
  payload: unknown,
  options: { readonly dedupeKey?: string; readonly availableAt?: number } = {},
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    yield* sql`
      INSERT INTO workspace_effect_outbox (kind, payload, status, attempts, available_at, created_at, dedupe_key)
      VALUES (${kind}, ${JSON.stringify(payload)}, 'pending', 0, ${options.availableAt ?? 0}, ${ts}, ${options.dedupeKey ?? null})
    `
  })

const rows = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  return yield* sql`SELECT id, status, attempts, available_at, claimed_by, last_error FROM workspace_effect_outbox ORDER BY id`
})

const project = { id: 'p-1' as never, name: 'Project', repositoryIdentity: 'repo:one', createdAt: ts, updatedAt: ts }
const checkout = { id: 'co-1' as never, kind: 'main' as const, path: 'C:/repo', createdAt: ts }
const parentTask = { id: 't-parent' as never, projectId: project.id, title: 'Parent', description: '', createdAt: ts }
const parentConversation = { id: 'c-parent' as never, title: 'Parent chat', createdAt: ts }
const parentRun: BeginRunCommand = {
  commandId: 'cmd-parent',
  issuedAt: ts,
  runId: 'run-parent' as never,
  taskId: parentTask.id,
  conversationId: parentConversation.id,
  checkoutId: checkout.id,
  provisionalAgentSessionId: 'session-parent',
  generation: 1,
  driverId: 'claude-agent-sdk',
  connectionId: 'claude-1',
  prompt: 'Coordinate the audit',
}

/** A running parent Run with one Delegation per id, none of them settled. */
const seedDelegations = (ids: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const store = yield* WorkspaceStore
    yield* store.registerProject({ project, mainCheckout: checkout })
    yield* store.createTask({ task: parentTask, conversation: parentConversation })
    yield* store.beginRun(parentRun)
    yield* store.claimDispatch(parentRun.runId, 7, ts)
    yield* store.acknowledgeDispatch(parentRun.runId, { ownerEpoch: 7, nativeSessionId: 'native', acknowledgedAt: ts })
    for (const id of ids) {
      const record: DelegationRecord = {
        id: id as never,
        commandId: `delegation:${id}`,
        projectId: project.id,
        parentTaskId: parentTask.id,
        parentConversationId: parentConversation.id,
        parentRunId: parentRun.runId,
        childTaskId: `task-${id}` as never,
        childConversationId: `conv-${id}` as never,
        childRunId: `run-${id}` as never,
        checkoutId: checkout.id,
        depth: 1,
        title: 'Audit',
        driverId: 'codex-app-server',
        connectionId: 'codex-1',
        modelId: null,
        modeId: null,
        accessMode: 'approval-required',
        accessModeRequested: null,
        accessModeSteppedDownFrom: null,
        isolation: 'shared',
        status: 'queued',
        wake: 'always',
        wakeState: 'notDue',
        pendingRequest: null,
        resultText: null,
        resultTruncated: false,
        cancelRequestedAt: null,
        resultReadAt: null,
        createdAt: ts,
        settledAt: null,
      }
      yield* store.createDelegation({
        commandId: record.commandId,
        issuedAt: ts,
        parentRunId: parentRun.runId,
        parentTaskId: parentTask.id,
        parentConversationId: parentConversation.id,
        task: { id: record.childTaskId, projectId: project.id, title: 'Audit', description: '', createdAt: ts },
        conversation: { id: record.childConversationId, title: 'Audit', createdAt: ts },
        record,
        limits: { maxDepth: 1 },
      })
    }
  })

const settle = (delegationId: string, wakeState?: 'pending' | 'disposed') =>
  Effect.flatMap(WorkspaceStore, store =>
    store.settleDelegation({
      commandId: `settle-${delegationId}`,
      delegationId: delegationId as never,
      status: 'completed',
      resultText: null,
      resultTruncated: false,
      occurredAt: ts,
      ...(wakeState ? { wakeState } : {}),
    }),
  )

const wake = (delegationId: string) => ({ _tag: 'delegation.wake', delegationId, settledAt: ts })
const pump = { _tag: 'followUp.pump', reason: 'git-initialized' }

describe('workspace effect outbox store', () => {
  it.effect('claims due entries oldest first for the current owner only, and reports the next due time', () =>
    withOutboxDatabase(
      Effect.gen(function* () {
        const store = yield* WorkspaceStore
        const { ownerEpoch } = yield* store.acquireOwnerEpoch(ts)
        yield* seed('delegation.wake', wake('dlg-1'))
        yield* seed('followUp.pump', pump)
        yield* seed('delegation.wake', wake('dlg-2'), { availableAt: 5_000 })

        expect(yield* store.readOutboxDueAt()).toBe(0)
        const claim = yield* store.claimOutboxEffects({ ownerEpoch, now: 1_000, limit: 100 })
        expect(claim.entries.map(entry => [entry.id, entry.attempts, entry.effect._tag])).toEqual([
          [1, 1, 'delegation.wake'],
          [2, 1, 'followUp.pump'],
        ])
        expect(claim.nextDueAt).toBe(5_000)
        // Claimed entries are not handed out twice.
        expect((yield* store.claimOutboxEffects({ ownerEpoch, now: 1_000, limit: 100 })).entries).toEqual([])

        const stale = yield* Effect.flip(
          store.claimOutboxEffects({ ownerEpoch: ownerEpoch + 1, now: 9_000, limit: 100 }),
        )
        expect(stale.code).toBe('stale-epoch')
      }),
    ),
  )

  it.effect('settles entries as done, retried at a later time, or dead, and ignores a replayed settlement', () =>
    withOutboxDatabase(
      Effect.gen(function* () {
        const store = yield* WorkspaceStore
        const { ownerEpoch } = yield* store.acquireOwnerEpoch(ts)
        yield* seed('delegation.wake', wake('dlg-1'))
        yield* seed('delegation.wake', wake('dlg-2'))
        yield* seed('delegation.wake', wake('dlg-3'))
        yield* store.claimOutboxEffects({ ownerEpoch, now: 0, limit: 100 })

        yield* store.settleOutboxEffect({ id: 1, ownerEpoch, outcome: { _tag: 'done' } })
        yield* store.settleOutboxEffect({ id: 1, ownerEpoch, outcome: { _tag: 'done' } })
        yield* store.settleOutboxEffect({
          id: 2,
          ownerEpoch,
          outcome: { _tag: 'retry', availableAt: 2_000, error: 'handler-failed' },
        })
        yield* store.settleOutboxEffect({ id: 3, ownerEpoch, outcome: { _tag: 'dead', error: 'handler-failed' } })

        expect(yield* rows).toEqual([
          { id: 1, status: 'done', attempts: 1, available_at: 0, claimed_by: ownerEpoch, last_error: null },
          {
            id: 2,
            status: 'pending',
            attempts: 1,
            available_at: 2_000,
            claimed_by: null,
            last_error: 'handler-failed',
          },
          { id: 3, status: 'dead', attempts: 1, available_at: 0, claimed_by: ownerEpoch, last_error: 'handler-failed' },
        ])
        expect(yield* store.readOutboxDueAt()).toBe(2_000)
        expect(yield* store.countDeadOutboxEffects()).toBe(1)
        expect((yield* store.claimOutboxEffects({ ownerEpoch, now: 1_999, limit: 100 })).entries).toEqual([])
        const retried = yield* store.claimOutboxEffects({ ownerEpoch, now: 2_000, limit: 100 })
        expect(retried.entries.map(entry => [entry.id, entry.attempts])).toEqual([[2, 2]])
        expect(retried.nextDueAt).toBeNull()
      }),
    ),
  )

  it.effect('releases entries a retired owner left claimed, so the next owner runs them again', () =>
    withOutboxDatabase(
      Effect.gen(function* () {
        const store = yield* WorkspaceStore
        const first = yield* store.acquireOwnerEpoch(ts)
        yield* seed('delegation.wake', wake('dlg-1'))
        yield* seed('followUp.pump', pump, { dedupeKey: 'followUp.pump' })
        yield* seed('delegation.wake', wake('dlg-2'))
        yield* store.claimOutboxEffects({ ownerEpoch: first.ownerEpoch, now: 0, limit: 100 })
        yield* store.settleOutboxEffect({ id: 3, ownerEpoch: first.ownerEpoch, outcome: { _tag: 'done' } })
        // A new pump request lands while the claimed one is still running, then the app stops.
        yield* seed('followUp.pump', pump, { dedupeKey: 'followUp.pump' })

        const second = yield* store.acquireOwnerEpoch(ts)
        // The old owner can no longer settle what it claimed.
        const stale = yield* Effect.flip(
          store.settleOutboxEffect({ id: 1, ownerEpoch: first.ownerEpoch, outcome: { _tag: 'done' } }),
        )
        expect(stale.code).toBe('stale-epoch')
        expect((yield* rows).map(row => [row.id, row.status])).toEqual([
          [1, 'pending'],
          [2, 'done'],
          [4, 'pending'],
        ])
        const claim = yield* store.claimOutboxEffects({ ownerEpoch: second.ownerEpoch, now: 0, limit: 100 })
        expect(claim.entries.map(entry => [entry.id, entry.attempts])).toEqual([
          [1, 2],
          [4, 1],
        ])
      }),
    ),
  )

  it.effect('gives up an entry this version cannot read instead of handing it out', () =>
    withOutboxDatabase(
      Effect.gen(function* () {
        const store = yield* WorkspaceStore
        const { ownerEpoch } = yield* store.acquireOwnerEpoch(ts)
        yield* seed('future.kind', { _tag: 'future.kind' })
        yield* seed('delegation.wake', { _tag: 'followUp.pump', reason: 'git-initialized' })
        yield* seed('followUp.pump', pump)

        const claim = yield* store.claimOutboxEffects({ ownerEpoch, now: 0, limit: 1 })
        expect(claim.entries).toEqual([])
        expect(claim.abandoned).toEqual([{ id: 1, kind: 'future.kind', attempts: 1 }])
        const next = yield* store.claimOutboxEffects({ ownerEpoch, now: 0, limit: 100 })
        expect(next.entries.map(entry => entry.id)).toEqual([3])
        expect(next.abandoned).toEqual([{ id: 2, kind: 'delegation.wake', attempts: 1 }])
        expect((yield* rows).map(row => [row.id, row.status, row.last_error])).toEqual([
          [1, 'dead', 'invalid-payload'],
          [2, 'dead', 'invalid-payload'],
          [3, 'claimed', null],
        ])
        // Dead rows outlive their owner, so a later owner still counts them.
        yield* store.acquireOwnerEpoch(ts)
        expect(yield* store.countDeadOutboxEffects()).toBe(2)
      }),
    ),
  )

  it.effect('commits an owed wake with the Delegation settlement, once, and never for a disposed Delegation', () =>
    withOutboxDatabase(
      Effect.gen(function* () {
        const store = yield* WorkspaceStore
        yield* seedDelegations(['dlg-owed', 'dlg-direct', 'dlg-cancelled', 'dlg-legacy'])
        yield* store.setDelegationWake({
          commandId: 'cancel-wake',
          delegationId: 'dlg-cancelled' as never,
          wakeState: 'disposed',
          occurredAt: ts,
        })

        expect(yield* settle('dlg-owed', 'pending')).toMatchObject({ wakeState: 'pending', settledAt: ts })
        // A replayed settlement returns the stored one and owes nothing more.
        yield* settle('dlg-owed', 'pending')
        expect(yield* settle('dlg-direct', 'disposed')).toMatchObject({ wakeState: 'disposed' })
        expect(yield* settle('dlg-cancelled', 'pending')).toMatchObject({ wakeState: 'disposed' })
        expect(yield* settle('dlg-legacy')).toMatchObject({ wakeState: 'notDue' })

        const sql = yield* SqlClient.SqlClient
        expect(yield* sql`SELECT kind, payload, status, dedupe_key FROM workspace_effect_outbox ORDER BY id`).toEqual([
          {
            kind: 'delegation.wake',
            payload: JSON.stringify(wake('dlg-owed')),
            status: 'pending',
            dedupe_key: `delegation.wake:dlg-owed:${ts}`,
          },
        ])
      }),
    ),
  )
})
