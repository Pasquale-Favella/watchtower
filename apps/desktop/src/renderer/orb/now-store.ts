import { useAtomSet, useAtomValue } from '@effect/atom-react'
import type { DirectorProposal } from '@watchtower/shared/schemas/director'
import type { AgentRequest, AgentRequestDecision } from '@watchtower/shared/schemas/execution'
import * as Effect from 'effect/Effect'

import { answerStatesAtom, orbChatsAtom, orbDraftAtom, shownItemAtom } from '@/renderer/orb/chats-atoms.js'
import { orbControls } from '@/renderer/orb/native-shell.js'
import { PanelRoleClient } from '@/renderer/orb/panel-role-client.js'
import { isolatedCommand } from '@/renderer/platform/atoms/rpc-command.js'
import { useTick } from '@/renderer/platform/hooks/use-tick'
import { registry } from '@/renderer/platform/renderer-runtime.js'

export type OrbAnswer =
  | { readonly _tag: 'Respond'; readonly request: AgentRequest; readonly decision: AgentRequestDecision }
  | { readonly _tag: 'Approve'; readonly proposalId: DirectorProposal['id']; readonly message: string | null }
  | { readonly _tag: 'Skip'; readonly proposalId: DirectorProposal['id'] }

const answerCommand = isolatedCommand(() =>
  PanelRoleClient.runtime.fn<OrbAnswer>()(answer =>
    Effect.gen(function* () {
      const rpc = yield* PanelRoleClient
      switch (answer._tag) {
        case 'Respond': {
          const { runId, generation, requestId } = answer.request
          yield* rpc('workspace:respond', {
            commandId: crypto.randomUUID(),
            runId,
            generation,
            requestId,
            decision: answer.decision,
          })
          return
        }
        case 'Approve':
          yield* rpc('director:approve', { proposalId: answer.proposalId, message: answer.message })
          return
        case 'Skip':
          yield* rpc('director:dismiss', { proposalId: answer.proposalId })
      }
    }),
  ),
)

/** A sent answer stays `sending` until the workspace drops the item, so it cannot be sent twice. */
async function sendAnswer(key: string, answer: OrbAnswer): Promise<void> {
  if (registry.get(answerStatesAtom)[key] === 'sending') return
  registry.update(answerStatesAtom, states => ({ ...states, [key]: 'sending' as const }))
  try {
    await answerCommand.run(registry, answer)
    registry.update(orbDraftAtom, draft => (draft?.key === key ? null : draft))
  } catch {
    registry.update(answerStatesAtom, states => (key in states ? { ...states, [key]: 'failed' as const } : states))
  }
}

export function useOrbNow() {
  const { summary, working } = useAtomValue(orbChatsAtom)
  const { item, index, total } = useAtomValue(shownItemAtom)
  const show = useAtomSet(shownItemAtom)
  const now = useTick(60_000)
  return { item, index, total, show, working, workingCount: summary.working, now, orbControls }
}

export function useOrbAnswer(key: string) {
  const state = useAtomValue(answerStatesAtom)[key]
  const draft = useAtomValue(orbDraftAtom)
  const setDraft = useAtomSet(orbDraftAtom)
  return {
    sending: state === 'sending',
    failed: state === 'failed',
    /** Null while the user is not writing a reply to this item. */
    draft: draft?.key === key ? draft.text : null,
    write: (text: string | null) => setDraft(text === null ? null : { key, text }),
    send: (answer: OrbAnswer) => void sendAnswer(key, answer),
  }
}
