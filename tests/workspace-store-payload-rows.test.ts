import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import * as Sqlite from '@effect/sql-sqlite-node'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as SqlClient from 'effect/sql/SqlClient'

import { WorkspaceStore } from '@/core/ports/workspace-store.js'
import { WorkspaceStoreLive } from '@/infrastructure/sqlite/workspace/workspace-store.js'
import type { DelegationRecord } from '@/shared/schemas/delegation.js'
import type { BeginRunCommand, CreateDelegationCommand, WorkspaceStoreError } from '@/shared/schemas/workspace-store.js'

import { describe, expect, it } from './support/effect.js'

// Stored JSON payload columns decode through row schemas; a malformed row must keep failing as invalid-data.

const ts = '2026-10-29T10:00:00Z'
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

const delegation = (n: number): CreateDelegationCommand => {
  const record: DelegationRecord = {
    id: `dlg-${n}` as never,
    commandId: `delegation:key-${n}`,
    projectId: project.id,
    parentTaskId: parentTask.id,
    parentConversationId: parentConversation.id,
    parentRunId: parentRun.runId,
    childTaskId: `t-child-${n}` as never,
    childConversationId: `c-child-${n}` as never,
    childRunId: `run-child-${n}` as never,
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
  return {
    commandId: record.commandId,
    issuedAt: ts,
    parentRunId: parentRun.runId,
    parentTaskId: parentTask.id,
    parentConversationId: parentConversation.id,
    task: { id: record.childTaskId, projectId: project.id, title: 'Audit', description: '', createdAt: ts },
    conversation: { id: record.childConversationId, title: 'Audit', createdAt: ts },
    record,
    limits: { maxDepth: 1 },
  }
}

const sideTask = { ...parentTask, id: 'side-task:one' as never }
const sideConversation = { ...parentConversation, id: 'side-conversation:one' as never }
const bringBack = {
  id: 'bring-back-one',
  parentTaskId: parentTask.id,
  parentConversationId: parentConversation.id,
  sideChatId: 'side-chat:one',
  sideTaskId: sideTask.id,
  sideConversationId: sideConversation.id,
  sourceRunId: 'side-run-one' as never,
  title: 'Side chat',
  digest: 'Assistant: A finding',
  truncated: false,
  status: 'pending' as const,
  createdAt: ts,
  consumedRunId: null,
  consumedAt: null,
}

/** Runs `body` against a file-backed store with a dispatched parent Run, plus a second connection to corrupt rows. */
const withStore = <A, E>(body: Effect.Effect<A, E, WorkspaceStore | SqlClient.SqlClient>) =>
  Effect.acquireUseRelease(
    Effect.sync(() => mkdtempSync(join(tmpdir(), 'watchtower-payload-rows-'))),
    directory => {
      const filename = join(directory, 'workspace.sqlite')
      const store = WorkspaceStoreLive({ filename })
      return Effect.gen(function* () {
        const workspace = yield* WorkspaceStore
        yield* workspace.registerProject({ project, mainCheckout: checkout })
        yield* workspace.createTask({ task: parentTask, conversation: parentConversation })
        yield* workspace.beginRun(parentRun)
        yield* workspace.claimDispatch(parentRun.runId, 7, ts)
        yield* workspace.acknowledgeDispatch(parentRun.runId, {
          ownerEpoch: 7,
          nativeSessionId: 'native-parent',
          acknowledgedAt: ts,
        })
        return yield* body
      }).pipe(
        // The writer connects only after the store has migrated the file.
        Effect.provide(Layer.provideMerge(Sqlite.SqliteClient.layer({ filename }), store)),
      )
    },
    directory => Effect.sync(() => rmSync(directory, { recursive: true, force: true })),
  )

const corruptDelegation = (id: string, payload: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    yield* sql`UPDATE workspace_delegation SET payload = ${payload}, wake_state = 'pending' WHERE id = ${id}`
  })

describe('workspace store payload rows', () => {
  it.effect('reads a stored Delegation by id and child Task and returns null when there is none', () =>
    withStore(
      Effect.gen(function* () {
        const store = yield* WorkspaceStore
        yield* store.createDelegation(delegation(1))
        expect(yield* store.getDelegation('dlg-1' as never)).toMatchObject({ id: 'dlg-1', depth: 1 })
        expect(yield* store.getDelegationByChildTask('t-child-1' as never)).toMatchObject({ id: 'dlg-1' })
        expect(yield* store.getDelegation('dlg-missing' as never)).toBeNull()
        expect(yield* store.getDelegationByChildTask('t-missing' as never)).toBeNull()
        expect((yield* store.listDelegations({})).items.map(item => item.id)).toEqual(['dlg-1'])
      }),
    ),
  )

  for (const payload of ['{', '{"id":1}', '"text"']) {
    it.effect(`maps the Delegation payload ${payload} to invalid-data on every read`, () =>
      withStore(
        Effect.gen(function* () {
          const store = yield* WorkspaceStore
          yield* store.createDelegation(delegation(1))
          yield* corruptDelegation('dlg-1', payload)
          const reads: ReadonlyArray<Effect.Effect<unknown, WorkspaceStoreError>> = [
            store.getDelegation('dlg-1' as never),
            store.getDelegationByChildTask('t-child-1' as never),
            store.listDelegations({}),
            store.listDueDelegationWakes(10),
            store.markDelegationRead('dlg-1' as never, ts),
          ]
          for (const read of reads) {
            expect(yield* Effect.flip(read)).toMatchObject({ code: 'invalid-data' })
          }
        }),
      ),
    )
  }

  it.effect('does not decode the Delegation row that only tells the page is truncated', () =>
    withStore(
      Effect.gen(function* () {
        const store = yield* WorkspaceStore
        yield* store.createDelegation(delegation(1))
        yield* store.createDelegation(delegation(2))
        yield* corruptDelegation('dlg-1', '{')
        const page = yield* store.listDelegations({ limit: 1 })
        expect(page.items.map(item => item.id)).toEqual(['dlg-2'])
        expect(page.truncated).toBe(true)
      }),
    ),
  )

  it.effect('reads the pending side chat bring-back and maps a malformed one to invalid-data', () =>
    withStore(
      Effect.gen(function* () {
        const store = yield* WorkspaceStore
        yield* store.createTask({
          task: { ...sideTask, sideChat: { parentTaskId: parentTask.id, parentConversationId: parentConversation.id } },
          conversation: sideConversation,
        })
        yield* store.recordDriverEvent(parentRun.runId, {
          ownerEpoch: 7,
          generation: 1,
          eventId: 'parent-completed',
          occurredAt: ts,
          event: { kind: 'turnCompleted' },
        })
        expect(yield* store.readPendingSideChatBringBack(parentConversation.id)).toBeNull()
        expect(yield* store.recordSideChatBringBack(bringBack)).toMatchObject({ _tag: 'recorded' })
        expect(yield* store.readPendingSideChatBringBack(parentConversation.id)).toMatchObject({
          id: 'bring-back-one',
          status: 'pending',
        })
        const sql = yield* SqlClient.SqlClient
        yield* sql`UPDATE workspace_side_chat_bring_back SET payload = '{"id":"bring-back-one"}' WHERE id = 'bring-back-one'`
        expect(yield* Effect.flip(store.readPendingSideChatBringBack(parentConversation.id))).toMatchObject({
          code: 'invalid-data',
        })
      }),
    ),
  )
})
