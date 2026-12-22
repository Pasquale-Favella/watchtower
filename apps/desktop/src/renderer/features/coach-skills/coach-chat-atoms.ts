import * as Atom from 'effect/reactivity/Atom'

import { createRpcQuerySlot } from '@/renderer/platform/atoms/rpc-query.js'
import { ApplicationClient } from '@/renderer/platform/lib/application-rpc.js'

export const coachChatRequest = {}
export const coachChatKey = () => 'coach-chat'
export const coachChatSlot = createRpcQuerySlot({
  key: coachChatKey,
  query: (_: typeof coachChatRequest, serializationKey) =>
    ApplicationClient.query('workspace:getCoachChat', {}, { serializationKey }),
})
/**
 * In the registry, not in the composer: New chat must stay disabled after the composer unmounts when the chat appears.
 */
export const coachChatStartingAtom = Atom.keepAlive(Atom.make(false))
export const saveSkillAtom = ApplicationClient.mutation('skills:save')
export const discardCoachChatAtom = ApplicationClient.mutation('workspace:discardCoachChat')
