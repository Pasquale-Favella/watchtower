import * as Schema from 'effect/Schema'

import { workspaceStartRunRequestSchema } from '@/shared/rpc/workspace.js'
import { WORKSPACE_PROMPT_MAX_LENGTH } from '@/shared/schemas/prompt-context.js'
import { conversationIdSchema } from '@/shared/schemas/workspace.js'

const decodeUnknownOptionWorkspaceStartRunRequest = Schema.decodeUnknownOption(workspaceStartRunRequestSchema)

/**
 * The pending Run start store as a pure state machine: `transitionPendingStart` takes the store and an event and returns
 * the next store with the storage writes it needs, as data. The driver in `pending-start-state.ts` performs the writes
 * and, when one fails, applies the store the effect names for that case.
 */

export const PENDING_START_MAX_CONVERSATIONS = 40
export const PENDING_START_RETENTION_MS = 60 * 24 * 60 * 60 * 1000
export const PENDING_START_MAX_PROMPT_LENGTH = WORKSPACE_PROMPT_MAX_LENGTH

const pendingStartRecordSchema = Schema.Struct({
  conversationId: conversationIdSchema,
  command: workspaceStartRunRequestSchema,
  rawDraft: Schema.String,
  state: Schema.Literals(['pending', 'uncertain']),
  updatedAt: Schema.Number.check(Schema.isFinite()),
})
const pendingStartRecordsSchema = Schema.Record(Schema.String, pendingStartRecordSchema)
const decodeUnknownOptionPendingStartRecords = Schema.decodeUnknownOption(pendingStartRecordsSchema)

export type PendingStartRecord = Schema.Schema.Type<typeof pendingStartRecordSchema>
export type PendingStartCommand = Schema.Schema.Type<typeof workspaceStartRunRequestSchema>
export type PendingStartRecords = Readonly<Record<string, PendingStartRecord>>
export interface PendingStartStore {
  readonly records: PendingStartRecords
  readonly error: string | null
}

export const emptyPendingStartStore: PendingStartStore = { records: {}, error: null }
/** The store before a window has read its saved intents: sending stays blocked until `hydrate` lands. */
export const hydratingPendingStartStore: PendingStartStore = { records: {}, error: 'Checking saved Run intents…' }

export const PENDING_START_STORAGE_UNAVAILABLE = 'Persistent storage is unavailable. Run delivery is blocked.'
export const PENDING_START_SAVE_FAILED = 'Pending Run intent could not be saved. A Run was not started.'

/** What the driver found under the storage key. */
export type PendingStartStoredValue =
  | { readonly _tag: 'unavailable' }
  | { readonly _tag: 'unreadable' }
  | { readonly _tag: 'read'; readonly value: string | null }

export type PendingStartEvent =
  | { readonly type: 'hydrate'; readonly stored: PendingStartStoredValue; readonly now: number }
  | {
      readonly type: 'capture'
      readonly conversationId: PendingStartRecord['conversationId']
      readonly command: unknown
      readonly rawDraft: string
      readonly now: number
    }
  | {
      readonly type: 'mark-uncertain'
      readonly conversationId: PendingStartRecord['conversationId']
      readonly commandId: string
      readonly now: number
    }
  | {
      readonly type: 'clear'
      readonly conversationId: PendingStartRecord['conversationId']
      readonly commandId: string
    }

/**
 * A storage write. `save` stores `records` (never empty); `clear` removes the key. When the write fails the store
 * becomes `recordsIfFailed` with the driver's failure message as its error.
 */
export type PendingStartEffect =
  | { readonly type: 'save'; readonly records: PendingStartRecords; readonly recordsIfFailed: PendingStartRecords }
  | { readonly type: 'clear'; readonly recordsIfFailed: PendingStartRecords }

export interface PendingStartTransition {
  readonly state: PendingStartStore
  readonly effects: readonly PendingStartEffect[]
}

const stay = (state: PendingStartStore): PendingStartTransition => ({ state, effects: [] })

function persisting(
  records: PendingStartRecords,
  error: string | null,
  recordsIfFailed: PendingStartRecords,
): PendingStartTransition {
  return {
    state: { records, error },
    effects: [
      Object.keys(records).length === 0
        ? { type: 'clear', recordsIfFailed }
        : { type: 'save', records, recordsIfFailed },
    ],
  }
}

function hydrate(stored: PendingStartStoredValue, now: number): PendingStartTransition {
  if (stored._tag === 'unavailable') return stay({ records: {}, error: PENDING_START_STORAGE_UNAVAILABLE })
  if (stored._tag === 'unreadable')
    return stay({ records: {}, error: 'Pending Run intents could not be read. Sending is blocked.' })
  if (!stored.value) return stay(emptyPendingStartStore)

  const invalid = stay({ records: {}, error: 'Stored pending Run intent data is invalid. Sending is blocked.' })
  let decoded: PendingStartRecords
  try {
    const result = decodeUnknownOptionPendingStartRecords(JSON.parse(stored.value))
    if (result._tag === 'None') return invalid
    decoded = result.value
  } catch {
    return invalid
  }

  const entries = Object.entries(decoded)
  if (entries.length > PENDING_START_MAX_CONVERSATIONS)
    return stay({
      records: {},
      error: 'Pending Run intent storage is over its limit. Resolve existing intents before sending.',
    })
  for (const [key, record] of entries) {
    if (
      key !== record.conversationId ||
      record.command.conversationId !== record.conversationId ||
      record.command.prompt.length > PENDING_START_MAX_PROMPT_LENGTH ||
      record.rawDraft.length > PENDING_START_MAX_PROMPT_LENGTH
    )
      return stay({ records: {}, error: 'Stored pending Run intent data failed validation. Sending is blocked.' })
  }

  // A record another window left pending is no longer in flight here: it is restored as uncertain.
  const records = Object.fromEntries(entries.map(([key, record]) => [key, { ...record, state: 'uncertain' as const }]))
  const expired = entries.some(([, record]) => now - record.updatedAt > PENDING_START_RETENTION_MS)
  const error = expired
    ? 'An unresolved Run intent is older than 60 days. Retry that exact command before starting new work.'
    : null
  return entries.some(([, record]) => record.state === 'pending')
    ? persisting(records, error, records)
    : stay({ records, error })
}

function capture(
  store: PendingStartStore,
  event: Extract<PendingStartEvent, { readonly type: 'capture' }>,
): PendingStartTransition {
  const command = decodeUnknownOptionWorkspaceStartRunRequest(event.command)
  if (command._tag === 'None' || command.value.conversationId !== event.conversationId)
    return stay({ ...store, error: 'Pending Run intent does not match this Conversation. Sending is blocked.' })
  if (
    command.value.prompt.length > PENDING_START_MAX_PROMPT_LENGTH ||
    event.rawDraft.length > PENDING_START_MAX_PROMPT_LENGTH
  )
    return stay({ ...store, error: 'This prompt exceeds the 12,000 character pending Run limit.' })
  const previous = store.records[event.conversationId]
  if (previous) {
    if (previous.command.commandId !== command.value.commandId)
      return stay({
        ...store,
        error: 'This Conversation has an unresolved Run intent. Retry that exact command first.',
      })
    const sameCommand = JSON.stringify(previous.command) === JSON.stringify(command.value)
    if (!sameCommand || previous.rawDraft !== event.rawDraft)
      return stay({ ...store, error: 'A retry must use the original pending Run payload and draft.' })
    if (previous.state === 'pending') return stay(store)
    return persisting(
      { ...store.records, [event.conversationId]: { ...previous, state: 'pending', updatedAt: event.now } },
      null,
      store.records,
    )
  }
  if (store.error) return stay(store)
  if (Object.keys(store.records).length >= PENDING_START_MAX_CONVERSATIONS)
    return stay({
      ...store,
      error: 'The 40 pending Run intent limit is full. Resolve an existing intent before starting another Run.',
    })
  const record: PendingStartRecord = {
    conversationId: event.conversationId,
    command: command.value,
    rawDraft: event.rawDraft,
    state: 'pending',
    updatedAt: event.now,
  }
  return persisting({ ...store.records, [event.conversationId]: record }, null, store.records)
}

export function transitionPendingStart(store: PendingStartStore, event: PendingStartEvent): PendingStartTransition {
  switch (event.type) {
    case 'hydrate':
      return hydrate(event.stored, event.now)
    case 'capture':
      return capture(store, event)
    case 'mark-uncertain': {
      const record = store.records[event.conversationId]
      if (!record || record.command.commandId !== event.commandId) return stay(store)
      const records = {
        ...store.records,
        [event.conversationId]: { ...record, state: 'uncertain' as const, updatedAt: event.now },
      }
      return persisting(records, null, records)
    }
    case 'clear': {
      const record = store.records[event.conversationId]
      if (!record || record.command.commandId !== event.commandId) return stay(store)
      const records = Object.fromEntries(Object.entries(store.records).filter(([key]) => key !== event.conversationId))
      // A failed removal keeps the intent, now uncertain, so it is retried rather than lost.
      return persisting(records, null, {
        ...store.records,
        [event.conversationId]: { ...record, state: 'uncertain' },
      })
    }
  }
}
