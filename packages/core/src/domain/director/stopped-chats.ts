import type { DirectorChatFacts } from '@watchtower/shared/schemas/director'

/** A chat needs this long without activity before Director looks at it. */
export const DIRECTOR_MIN_IDLE_MS = 3 * 60_000
export const DIRECTOR_MAX_IDLE_MS = 7 * 24 * 60 * 60_000

export type DirectorSkip =
  | 'not-stopped'
  | 'stopped-by-user'
  | 'pending-request'
  | 'queued-message'
  | 'active-delegation'
  | 'already-handled'
  | 'recent'
  | 'old'

/** Null when Director may look at the chat. A Run the user interrupted stays with the user. */
export function directorSkip(chat: DirectorChatFacts, now: number): DirectorSkip | null {
  if (chat.runStatus !== 'completed' && chat.runStatus !== 'failed') return 'not-stopped'
  if (chat.stoppedByUser) return 'stopped-by-user'
  if (chat.pendingRequest) return 'pending-request'
  if (chat.queued) return 'queued-message'
  if (chat.activeDelegation) return 'active-delegation'
  if (chat.handled) return 'already-handled'
  const idle = now - Date.parse(chat.stoppedAt)
  if (idle < DIRECTOR_MIN_IDLE_MS) return 'recent'
  if (idle > DIRECTOR_MAX_IDLE_MS) return 'old'
  return null
}

export const stoppedChats = (chats: ReadonlyArray<DirectorChatFacts>, now: number): ReadonlyArray<DirectorChatFacts> =>
  chats.filter(chat => directorSkip(chat, now) === null)
