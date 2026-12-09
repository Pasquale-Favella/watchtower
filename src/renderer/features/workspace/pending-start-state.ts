import {
  emptyPendingStartStore,
  PENDING_START_SAVE_FAILED,
  PENDING_START_STORAGE_UNAVAILABLE,
  type PendingStartEvent,
  type PendingStartRecord,
  type PendingStartStore,
  type PendingStartStoredValue,
  type PendingStartTransition,
  transitionPendingStart,
} from './pending-start-machine.js'

export {
  emptyPendingStartStore,
  PENDING_START_MAX_CONVERSATIONS,
  PENDING_START_MAX_PROMPT_LENGTH,
  PENDING_START_RETENTION_MS,
  type PendingStartCommand,
  type PendingStartRecord,
  type PendingStartStore,
} from './pending-start-machine.js'

const STORAGE_KEY = 'watchtower.workspace.pending-starts.v1'

export type PendingStartStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

export const canClearCapturedDraft = (currentDraft: string, capturedDraft: string): boolean =>
  currentDraft === capturedDraft

/** Reads the raw stored intents for the `hydrate` event. */
export function readPendingStartStorage(storage: PendingStartStorage | null): PendingStartStoredValue {
  if (!storage) return { _tag: 'unavailable' }
  try {
    return { _tag: 'read', value: storage.getItem(STORAGE_KEY) }
  } catch {
    return { _tag: 'unreadable' }
  }
}

/** Performs a transition's storage writes and returns the store that results, which names any write that failed. */
export function runPendingStartTransition(
  storage: PendingStartStorage | null,
  transition: PendingStartTransition,
): PendingStartStore {
  for (const effect of transition.effects) {
    if (!storage) return { records: effect.recordsIfFailed, error: PENDING_START_STORAGE_UNAVAILABLE }
    try {
      if (effect.type === 'clear') storage.removeItem(STORAGE_KEY)
      else storage.setItem(STORAGE_KEY, JSON.stringify(effect.records))
    } catch {
      return { records: effect.recordsIfFailed, error: PENDING_START_SAVE_FAILED }
    }
  }
  return transition.state
}

/** Applies one event to `store` and performs its writes against `storage`. */
export function dispatchPendingStart(
  storage: PendingStartStorage | null,
  store: PendingStartStore,
  event: PendingStartEvent,
): PendingStartStore {
  return runPendingStartTransition(storage, transitionPendingStart(store, event))
}

export function readPendingStartStore(storage: PendingStartStorage | null, now = Date.now()): PendingStartStore {
  return dispatchPendingStart(storage, emptyPendingStartStore, {
    type: 'hydrate',
    stored: readPendingStartStorage(storage),
    now,
  })
}

export function capturePendingStart(
  storage: PendingStartStorage | null,
  store: PendingStartStore,
  input: {
    readonly conversationId: PendingStartRecord['conversationId']
    readonly command: unknown
    readonly rawDraft: string
  },
  now = Date.now(),
): PendingStartStore {
  return dispatchPendingStart(storage, store, { type: 'capture', ...input, now })
}

export function markPendingStartUncertain(
  storage: PendingStartStorage | null,
  store: PendingStartStore,
  conversationId: PendingStartRecord['conversationId'],
  commandId: string,
  now = Date.now(),
): PendingStartStore {
  return dispatchPendingStart(storage, store, { type: 'mark-uncertain', conversationId, commandId, now })
}

export function clearPendingStart(
  storage: PendingStartStorage | null,
  store: PendingStartStore,
  conversationId: PendingStartRecord['conversationId'],
  commandId: string,
): PendingStartStore {
  return dispatchPendingStart(storage, store, { type: 'clear', conversationId, commandId })
}
