import type { ChatSummary } from '@watchtower/shared/schemas/machines'

export type ChatNews = 'needs-you' | 'finished' | 'failed'

type Seen = Pick<ChatSummary, 'needsYou' | 'pendingRequestId' | 'status' | 'lastRunStatus'>

const WORKING: ReadonlySet<ChatSummary['status']> = new Set(['queued', 'starting', 'running', 'awaitingInput'])

/** What changed that the user would want to hear about. A run they stopped is not news. */
export function chatNews(before: Seen | undefined, now: Seen): ChatNews | undefined {
  if (now.needsYou)
    return before?.needsYou && before.pendingRequestId === now.pendingRequestId ? undefined : 'needs-you'
  if (!before || !WORKING.has(before.status)) return undefined
  if (now.status === 'uncertain' || now.status === 'recoveryRequired') return 'failed'
  if (now.status !== 'idle') return undefined
  if (now.lastRunStatus === 'completed') return 'finished'
  return now.lastRunStatus === 'failed' ? 'failed' : undefined
}

/** Compares each list of a machine's chats with the one before. The first says how things stand, so it has no news. */
export function makeChatNewsReader() {
  const machines = new Map<string | null, ReadonlyMap<string, Seen>>()
  return (
    machine: string | null,
    chats: readonly ChatSummary[],
  ): ReadonlyArray<{ readonly chat: ChatSummary; readonly news: ChatNews }> => {
    const before = machines.get(machine)
    machines.set(machine, new Map(chats.map(chat => [chat.id, chat])))
    if (!before) return []
    return chats.flatMap(chat => {
      const news = chatNews(before.get(chat.id), chat)
      return news ? [{ chat, news }] : []
    })
  }
}
