import { type NewChatDraftEffect, type NewChatDraftEvent, transitionNewChatDraft } from './new-chat-machine.js'

export { NEW_CHAT_DRAFT_MAX_LENGTH, type StoredNewChatDraft } from './new-chat-machine.js'

const STORAGE_KEY = 'watchtower.workspace.new-chat-draft.v1'

export type NewChatDraftStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

function readStored(storage: NewChatDraftStorage | null): string | null {
  try {
    return storage?.getItem(STORAGE_KEY) ?? null
  } catch {
    return null
  }
}

/** Performs the new-chat draft's storage writes; storage that is missing or full leaves the draft in this window. */
export function runNewChatDraftEffects(storage: NewChatDraftStorage | null, effects: readonly NewChatDraftEffect[]) {
  if (!storage) return
  for (const effect of effects) {
    try {
      if (effect.type === 'clear') storage.removeItem(STORAGE_KEY)
      else storage.setItem(STORAGE_KEY, JSON.stringify(effect.draft))
    } catch {
      // Keep the current window usable when browser storage is unavailable.
    }
  }
}

/** Applies one event to `text` (reading storage for `hydrate` is the caller's job) and performs its writes. */
export function dispatchNewChatDraft(
  storage: NewChatDraftStorage | null,
  text: string,
  event: NewChatDraftEvent,
): string {
  const transition = transitionNewChatDraft(text, event)
  runNewChatDraftEffects(storage, transition.effects)
  return transition.state
}

export function readNewChatDraft(storage: NewChatDraftStorage | null, now = Date.now()): string {
  return dispatchNewChatDraft(storage, '', { type: 'hydrate', stored: readStored(storage), now })
}

export function writeNewChatDraft(storage: NewChatDraftStorage | null, text: string, now = Date.now()): string {
  return dispatchNewChatDraft(storage, '', { type: 'edit', text, now })
}
