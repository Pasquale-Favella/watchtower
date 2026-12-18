import { conversationIdSchema, taskIdSchema, workspaceCheckoutIdSchema } from '@watchtower/shared/schemas/workspace'
import { describe, expect, it } from '@watchtower/test-support/effect'

import type { WorkspaceRequest } from '@/renderer/features/workspace/lib.js'
import {
  emptyPendingStartStore,
  hydratingPendingStartStore,
  PENDING_START_RETENTION_MS,
  type PendingStartEvent,
  type PendingStartRecord,
  type PendingStartStore,
  transitionPendingStart,
} from '@/renderer/features/workspace/pending-start/pending-start-machine.js'
import {
  dispatchPendingStart,
  type PendingStartStorage,
} from '@/renderer/features/workspace/pending-start/pending-start-state.js'

const command = (index = 1, prompt = `prompt ${index}`): WorkspaceRequest<'workspace:startRun'> => ({
  commandId: `command-${index}`,
  taskId: taskIdSchema.make(`task-${index}`),
  conversationId: conversationIdSchema.make(`conversation-${index}`),
  checkoutId: workspaceCheckoutIdSchema.make(`checkout-${index}`),
  generation: 1,
  driverId: 'harness',
  connectionId: 'connection-1',
  prompt,
  modelId: null,
  modeId: null,
  nativeSessionId: null,
  retryOfRunId: null,
})
const record = (state: PendingStartRecord['state'], index = 1, updatedAt = 10): PendingStartRecord => ({
  conversationId: command(index).conversationId,
  command: command(index),
  rawDraft: `draft ${index}`,
  state,
  updatedAt,
})
const store = (...records: PendingStartRecord[]): PendingStartStore => ({
  records: Object.fromEntries(records.map(value => [value.conversationId, value])),
  error: null,
})
const capture = (index = 1, overrides: Partial<{ prompt: string; rawDraft: string }> = {}): PendingStartEvent => ({
  type: 'capture',
  conversationId: command(index).conversationId,
  command: command(index, overrides.prompt),
  rawDraft: overrides.rawDraft ?? `draft ${index}`,
  now: 50,
})
const stored = (value: string | null) => ({ _tag: 'read', value }) as const
const conversation = command().conversationId

describe('pending Run start machine', () => {
  it.each<{
    readonly name: string
    readonly from: PendingStartStore
    readonly event: PendingStartEvent
    readonly state: PendingStartStore
    readonly effects: unknown[]
  }>([
    {
      name: 'hydrate without storage blocks delivery',
      from: hydratingPendingStartStore,
      event: { type: 'hydrate', stored: { _tag: 'unavailable' }, now: 1 },
      state: { records: {}, error: 'Persistent storage is unavailable. Run delivery is blocked.' },
      effects: [],
    },
    {
      name: 'hydrate from unreadable storage blocks sending',
      from: hydratingPendingStartStore,
      event: { type: 'hydrate', stored: { _tag: 'unreadable' }, now: 1 },
      state: { records: {}, error: 'Pending Run intents could not be read. Sending is blocked.' },
      effects: [],
    },
    {
      name: 'hydrate with nothing stored unblocks sending',
      from: hydratingPendingStartStore,
      event: { type: 'hydrate', stored: stored(null), now: 1 },
      state: emptyPendingStartStore,
      effects: [],
    },
    {
      name: 'hydrate of malformed JSON blocks sending',
      from: hydratingPendingStartStore,
      event: { type: 'hydrate', stored: stored('{bad'), now: 1 },
      state: { records: {}, error: 'Stored pending Run intent data is invalid. Sending is blocked.' },
      effects: [],
    },
    {
      name: 'hydrate of a record under another key fails validation',
      from: hydratingPendingStartStore,
      event: { type: 'hydrate', stored: stored(JSON.stringify({ other: record('uncertain') })), now: 1 },
      state: { records: {}, error: 'Stored pending Run intent data failed validation. Sending is blocked.' },
      effects: [],
    },
    {
      name: 'hydrate of uncertain records writes nothing',
      from: hydratingPendingStartStore,
      event: { type: 'hydrate', stored: stored(JSON.stringify(store(record('uncertain')).records)), now: 11 },
      state: store(record('uncertain')),
      effects: [],
    },
    {
      name: 'hydrate restores a record another window left pending as uncertain and saves that',
      from: hydratingPendingStartStore,
      event: { type: 'hydrate', stored: stored(JSON.stringify(store(record('pending')).records)), now: 11 },
      state: store(record('uncertain')),
      effects: [
        {
          type: 'save',
          records: store(record('uncertain')).records,
          recordsIfFailed: store(record('uncertain')).records,
        },
      ],
    },
    {
      name: 'hydrate keeps an expired record and flags it',
      from: hydratingPendingStartStore,
      event: {
        type: 'hydrate',
        stored: stored(JSON.stringify(store(record('uncertain', 1, 1)).records)),
        now: PENDING_START_RETENTION_MS + 2,
      },
      state: {
        records: store(record('uncertain', 1, 1)).records,
        error: 'An unresolved Run intent is older than 60 days. Retry that exact command before starting new work.',
      },
      effects: [],
    },
    {
      name: 'capture before hydrate stays blocked and writes nothing',
      from: hydratingPendingStartStore,
      event: capture(),
      state: hydratingPendingStartStore,
      effects: [],
    },
    {
      name: 'capture saves a new pending record and rolls back to the previous records on failure',
      from: store(record('uncertain', 2)),
      event: capture(),
      state: store(record('uncertain', 2), record('pending', 1, 50)),
      effects: [
        {
          type: 'save',
          records: store(record('uncertain', 2), record('pending', 1, 50)).records,
          recordsIfFailed: store(record('uncertain', 2)).records,
        },
      ],
    },
    {
      name: 'a retry of an uncertain record marks it pending again',
      from: store(record('uncertain')),
      event: capture(),
      state: store(record('pending', 1, 50)),
      effects: [
        {
          type: 'save',
          records: store(record('pending', 1, 50)).records,
          recordsIfFailed: store(record('uncertain')).records,
        },
      ],
    },
    {
      name: 'a second capture while the first is in flight is a no-op',
      from: store(record('pending')),
      event: capture(),
      state: store(record('pending')),
      effects: [],
    },
    {
      name: 'a retry with an edited draft is refused',
      from: store(record('uncertain')),
      event: capture(1, { rawDraft: 'edited' }),
      state: { ...store(record('uncertain')), error: 'A retry must use the original pending Run payload and draft.' },
      effects: [],
    },
    {
      name: 'clear removes the matching record and keeps it uncertain if the removal fails',
      from: store(record('pending')),
      event: { type: 'clear', conversationId: conversation, commandId: 'command-1' },
      state: emptyPendingStartStore,
      effects: [{ type: 'clear', recordsIfFailed: store(record('uncertain')).records }],
    },
    {
      name: 'clear of another command leaves the record',
      from: store(record('pending')),
      event: { type: 'clear', conversationId: conversation, commandId: 'other' },
      state: store(record('pending')),
      effects: [],
    },
    {
      name: 'mark-uncertain saves the record as uncertain',
      from: store(record('pending')),
      event: { type: 'mark-uncertain', conversationId: conversation, commandId: 'command-1', now: 60 },
      state: store(record('uncertain', 1, 60)),
      effects: [
        {
          type: 'save',
          records: store(record('uncertain', 1, 60)).records,
          recordsIfFailed: store(record('uncertain', 1, 60)).records,
        },
      ],
    },
  ])('$name', ({ from, event, state, effects }) => {
    const transition = transitionPendingStart(from, event)
    expect(transition.state).toEqual(state)
    expect(transition.effects).toEqual(effects)
  })

  describe('driver', () => {
    const failing = (method: 'setItem' | 'removeItem'): PendingStartStorage => ({
      getItem: () => null,
      setItem: () => {
        if (method === 'setItem') throw new Error('full')
      },
      removeItem: () => {
        if (method === 'removeItem') throw new Error('denied')
      },
    })

    it('keeps the previous records when a capture cannot be saved', () => {
      expect(dispatchPendingStart(failing('setItem'), store(record('uncertain', 2)), capture())).toEqual({
        records: store(record('uncertain', 2)).records,
        error: 'Pending Run intent could not be saved. A Run was not started.',
      })
    })

    it('keeps a cleared record as uncertain when the removal fails', () => {
      const event: PendingStartEvent = { type: 'clear', conversationId: conversation, commandId: 'command-1' }
      expect(dispatchPendingStart(failing('removeItem'), store(record('pending')), event)).toEqual({
        records: store(record('uncertain')).records,
        error: 'Pending Run intent could not be saved. A Run was not started.',
      })
    })

    it('blocks a capture when the window has no storage', () => {
      expect(dispatchPendingStart(null, emptyPendingStartStore, capture())).toEqual({
        records: {},
        error: 'Persistent storage is unavailable. Run delivery is blocked.',
      })
    })
  })
})
