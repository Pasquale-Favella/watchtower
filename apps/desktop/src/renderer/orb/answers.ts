import type { PanelRpcGroup } from '@watchtower/shared/rpc/application'
import type { DirectorProposal } from '@watchtower/shared/schemas/director'
import type { AgentRequest, AgentRequestDecision } from '@watchtower/shared/schemas/execution'
import * as Effect from 'effect/Effect'
import type * as AtomRegistry from 'effect/reactivity/AtomRegistry'
import type * as RpcClient from 'effect/rpc/RpcClient'
import type * as RpcGroup from 'effect/rpc/RpcGroup'

import { answerStatesAtom, writeDraft } from '@/renderer/orb/chats-atoms.js'

export type OrbAnswer =
  | { readonly _tag: 'Respond'; readonly request: AgentRequest; readonly decision: AgentRequestDecision }
  | { readonly _tag: 'Approve'; readonly proposalId: DirectorProposal['id']; readonly message: string | null }
  | { readonly _tag: 'Skip'; readonly proposalId: DirectorProposal['id'] }

type PanelClient<E> = RpcClient.RpcClient.Flat<RpcGroup.Rpcs<typeof PanelRpcGroup>, E>

export const deliverAnswer = Effect.fnUntraced(function* <E>(rpc: PanelClient<E>, answer: OrbAnswer) {
  switch (answer._tag) {
    case 'Respond': {
      const { runId, generation, requestId } = answer.request
      const { decision } = answer
      yield* rpc('workspace:respond', { commandId: crypto.randomUUID(), runId, generation, requestId, decision })
      return
    }
    case 'Approve':
      yield* rpc('director:approve', { proposalId: answer.proposalId, message: answer.message })
      return
    case 'Skip':
      yield* rpc('director:dismiss', { proposalId: answer.proposalId })
  }
})

/** The agent can refuse an answer that the app accepted, and then the item stays. */
const CONFIRMED_WITHIN_MS = 10_000

/** A sent answer stays `sending` until the workspace drops the item, so it cannot be sent twice. */
export async function sendAnswer(
  registry: AtomRegistry.AtomRegistry,
  key: string,
  deliver: () => Promise<void>,
): Promise<void> {
  if (registry.get(answerStatesAtom)[key] === 'sending') return
  registry.update(answerStatesAtom, states => ({ ...states, [key]: 'sending' as const }))
  const fail = () =>
    registry.update(answerStatesAtom, states =>
      states[key] === 'sending' ? { ...states, [key]: 'failed' as const } : states,
    )
  try {
    await deliver()
  } catch {
    fail()
    return
  }
  writeDraft(registry, key, null)
  globalThis.setTimeout(fail, CONFIRMED_WITHIN_MS)
}
