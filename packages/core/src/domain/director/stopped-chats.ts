import { DIRECTOR_DEFAULT_IDLE_MINUTES, type DirectorChatFacts } from '@watchtower/shared/schemas/director'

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
export function directorSkip(
  chat: DirectorChatFacts,
  now: number,
  idleMinutes = DIRECTOR_DEFAULT_IDLE_MINUTES,
): DirectorSkip | null {
  if (chat.runStatus !== 'completed' && chat.runStatus !== 'failed') return 'not-stopped'
  if (chat.stoppedByUser) return 'stopped-by-user'
  if (chat.pendingRequest) return 'pending-request'
  if (chat.queued) return 'queued-message'
  if (chat.activeDelegation) return 'active-delegation'
  if (chat.handled) return 'already-handled'
  const idle = now - Date.parse(chat.stoppedAt)
  if (idle < idleMinutes * 60_000) return 'recent'
  if (idle > DIRECTOR_MAX_IDLE_MS) return 'old'
  return null
}

export const stoppedChats = (
  chats: ReadonlyArray<DirectorChatFacts>,
  now: number,
  idleMinutes?: number,
): ReadonlyArray<DirectorChatFacts> => chats.filter(chat => directorSkip(chat, now, idleMinutes) === null)

/** A turn whose checks recorded nothing is not paid for again and again. The user can still press Check now. */
export const DIRECTOR_AUTOMATIC_CHECKS_MAX = 2

/** The least tried come first, so chats whose check keeps failing never keep the others waiting. */
export const automaticallyChecked = (chats: ReadonlyArray<DirectorChatFacts>): ReadonlyArray<DirectorChatFacts> =>
  chats
    .filter(chat => chat.checks < DIRECTOR_AUTOMATIC_CHECKS_MAX)
    .toSorted((left, right) => left.checkAttempts - right.checkAttempts)
