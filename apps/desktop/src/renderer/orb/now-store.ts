import { RegistryContext, useAtomSet, useAtomValue } from '@effect/atom-react'
import * as Effect from 'effect/Effect'
import { type RefObject, use, useEffect, useRef } from 'react'

import { deliverAnswer, type OrbAnswer, sendAnswer } from '@/renderer/orb/answers.js'
import { answerStatesAtom, orbChatsAtom, orbDraftsAtom, shownItemAtom, writeDraft } from '@/renderer/orb/chats-atoms.js'
import { itemKey } from '@/renderer/orb/chats-view.js'
import { orbControls } from '@/renderer/orb/native-shell.js'
import { PanelRoleClient } from '@/renderer/orb/panel-role-client.js'
import { isolatedCommand } from '@/renderer/platform/atoms/rpc-command.js'
import { useSettled } from '@/renderer/platform/hooks/use-settled'
import { useTick } from '@/renderer/platform/hooks/use-tick'

const answerCommand = isolatedCommand(() =>
  PanelRoleClient.runtime.fn<OrbAnswer>()(answer => Effect.flatMap(PanelRoleClient, rpc => deliverAnswer(rpc, answer))),
)

/** Long enough that a click meant for the item before never answers the next one. */
const ARMED_AFTER_MS = 500

export function useOrbNow() {
  const { summary, working } = useAtomValue(orbChatsAtom)
  const { item, index, total } = useAtomValue(shownItemAtom)
  const show = useAtomSet(shownItemAtom)
  const now = useTick(60_000)
  const key = item && itemKey(item)
  const armed = useSettled(key, ARMED_AFTER_MS) === key
  return { item, armed, index, total, show, working, workingCount: summary.working, now, orbControls }
}

export function useOrbAnswer(key: string) {
  const registry = use(RegistryContext)
  const state = useAtomValue(answerStatesAtom)[key]
  return {
    sending: state === 'sending',
    failed: state === 'failed',
    /** Null while the user is not writing a reply to this item. */
    draft: useAtomValue(orbDraftsAtom)[key] ?? null,
    write: (text: string | null) => writeDraft(registry, key, text),
    send: (answer: OrbAnswer) => void sendAnswer(registry, key, () => answerCommand.run(registry, answer)),
  }
}

/** A focused button that is disabled or removed leaves the focus nowhere, and Escape would no longer fold the panel. */
export function useKeptFocus(): RefObject<HTMLDivElement | null> {
  const ref = useRef<HTMLDivElement>(null)
  const { item, index } = useAtomValue(shownItemAtom)
  const key = item && itemKey(item)
  const state = useAtomValue(answerStatesAtom)[key ?? '']
  const writing = (key ?? '') in useAtomValue(orbDraftsAtom)
  useEffect(() => {
    const { activeElement, body } = document
    if (activeElement === body || activeElement?.matches(':disabled')) ref.current?.focus({ preventScroll: true })
  }, [key, index, state, writing])
  return ref
}
