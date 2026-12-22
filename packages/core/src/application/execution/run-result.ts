import { agentDriverEventSchema } from '@watchtower/shared/schemas/execution'
import type { AgentRunId, ConversationId } from '@watchtower/shared/schemas/workspace'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'

import type { WorkspaceStore } from '../../ports/workspace-store.js'

const decodeAgentDriverEvent = Schema.decodeUnknownOption(agentDriverEventSchema)

const MAX_PAGES = 200

export interface RunResult {
  /** Keeps the end of the text, where the final answer is. */
  readonly text: string
  readonly truncated: boolean
}

/**
 * Excludes tool output. The text is untrusted data from another agent and is framed as such on
 * delivery.
 */
export const captureRunResult = Effect.fnUntraced(function* (
  store: WorkspaceStore['Service'],
  conversationId: ConversationId,
  runId: AgentRunId,
  maxChars: number,
): Effect.fn.Return<RunResult, Error> {
  let afterSequence = 0
  let pages = 0
  const chunks: string[] = []
  while (pages < MAX_PAGES) {
    const page = yield* store
      .readConversationPage(conversationId, afterSequence, 200)
      .pipe(Effect.mapError(() => new Error('Run result could not be read.')))
    pages += 1
    for (const item of page.items) {
      const event = item.event
      if (event.kind !== 'driverEvent' || event.runId !== runId || event.payloadTruncated) continue
      const decoded = decodeAgentDriverEvent(event.data['event'])
      if (decoded._tag === 'None' || decoded.value.kind !== 'textDelta') continue
      chunks.push(decoded.value.text)
    }
    if (!page.hasMore || page.nextAfterSequence === null) break
    afterSequence = page.nextAfterSequence
  }
  const full = chunks.join('')
  return full.length > maxChars
    ? { text: full.slice(full.length - maxChars), truncated: true }
    : { text: full, truncated: false }
})
