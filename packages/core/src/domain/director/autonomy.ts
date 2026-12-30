import {
  DIRECTOR_MESSAGES_IN_A_ROW,
  type DirectorChatFacts,
  type DirectorProposal,
  type DirectorSettings,
} from '@watchtower/shared/schemas/director'

import { directorSkip } from './stopped-chats.js'

/** What Autonomous may not send waits in Review, exactly as in Learning. */
export function sendsByItself(
  { mode }: Pick<DirectorSettings, 'mode'>,
  chat: DirectorChatFacts,
  { outcome, status }: Pick<DirectorProposal, 'outcome' | 'status'>,
  now: number,
): boolean {
  if (mode !== 'autonomous' || status !== 'waiting') return false
  if (outcome !== 'message' && outcome !== 'retry') return false
  if (chat.directorMessages >= DIRECTOR_MESSAGES_IN_A_ROW) return false
  // The idle wait chose the chats of this check; what matters now is that nothing else is happening in this one.
  return directorSkip({ ...chat, handled: false }, now, 0) === null
}
