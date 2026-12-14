import * as Schema from 'effect/Schema'

import { WORKSPACE_PROMPT_MAX_LENGTH } from '@/shared/schemas/prompt-context.js'

/**
 * The stored new-chat draft as a pure state machine. The state is the draft text; storage writes come back as effects
 * that the driver in `new-chat-state.ts` performs. A failed write keeps the text in this window.
 */

export const NEW_CHAT_DRAFT_MAX_LENGTH = WORKSPACE_PROMPT_MAX_LENGTH
export const NEW_CHAT_DRAFT_RETENTION_MS = 30 * 24 * 60 * 60 * 1000

const storedDraftSchema = Schema.Struct({ text: Schema.String, updatedAt: Schema.Number })
const decodeUnknownOptionStoredDraft = Schema.decodeUnknownOption(storedDraftSchema)
export type StoredNewChatDraft = Schema.Schema.Type<typeof storedDraftSchema>

export type NewChatDraftEvent =
  /** `stored` is the raw stored value, or null when nothing is stored or it could not be read. */
  | { readonly type: 'hydrate'; readonly stored: string | null; readonly now: number }
  | { readonly type: 'edit'; readonly text: string; readonly now: number }
  /** Clears the draft only while it still holds `expectedText`, so an acknowledgement never erases newer typing. */
  | { readonly type: 'clear-if-unchanged'; readonly expectedText: string; readonly now: number }

export type NewChatDraftEffect =
  { readonly type: 'save'; readonly draft: StoredNewChatDraft } | { readonly type: 'clear' }

export interface NewChatDraftTransition {
  readonly state: string
  readonly effects: readonly NewChatDraftEffect[]
}

function edit(text: string, now: number): NewChatDraftTransition {
  const bounded = text.slice(0, NEW_CHAT_DRAFT_MAX_LENGTH)
  return {
    state: bounded,
    effects: [bounded ? { type: 'save', draft: { text: bounded, updatedAt: now } } : { type: 'clear' }],
  }
}

function hydrate(stored: string | null, now: number): NewChatDraftTransition {
  if (!stored) return { state: '', effects: [] }
  let parsed: unknown
  try {
    parsed = JSON.parse(stored)
  } catch {
    return { state: '', effects: [] }
  }
  const draft = decodeUnknownOptionStoredDraft(parsed)
  if (draft._tag === 'None' || now - draft.value.updatedAt > NEW_CHAT_DRAFT_RETENTION_MS)
    return { state: '', effects: [{ type: 'clear' }] }
  return { state: draft.value.text.slice(0, NEW_CHAT_DRAFT_MAX_LENGTH), effects: [] }
}

export function transitionNewChatDraft(text: string, event: NewChatDraftEvent): NewChatDraftTransition {
  switch (event.type) {
    case 'hydrate':
      return hydrate(event.stored, event.now)
    case 'edit':
      return edit(event.text, event.now)
    case 'clear-if-unchanged':
      return text === event.expectedText ? edit('', event.now) : { state: text, effects: [] }
  }
}
