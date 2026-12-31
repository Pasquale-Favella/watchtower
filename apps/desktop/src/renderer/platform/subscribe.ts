import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Atom from 'effect/reactivity/Atom'
import type * as AtomRegistry from 'effect/reactivity/AtomRegistry'

import { ApplicationClient } from '@/renderer/platform/lib/application-rpc'
import { RendererProtocolLayer } from '@/renderer/platform/lib/rpc-connection'
import { type RoleConnectionReadiness, runRoleLifecycle } from '@/renderer/platform/lib/rpc-events'
import { navigateToChat, navigateToSection } from '@/renderer/platform/navigation.js'
import { registry, runtime } from '@/renderer/platform/renderer-runtime.js'

export const navigationReadinessAtom = Atom.keepAlive(Atom.make<RoleConnectionReadiness>('inactive'))
const navigationRuntime = runtime(get => Layer.merge(get(ApplicationClient.runtime.layer), RendererProtocolLayer))
export const navigationAtom = navigationRuntime.atom(get =>
  runRoleLifecycle(get, {
    readinessAtom: navigationReadinessAtom,
    events: () => Effect.map(ApplicationClient, rpc => rpc('shell:events', undefined)),
    apply: event =>
      Effect.sync(() => {
        if (event._tag === 'Ready') get.registry.set(navigationReadinessAtom, 'ready')
        else if (event._tag === 'Navigate') navigateToSection(event.section)
        else if (event._tag === 'OpenChat') navigateToChat(event.chat)
        return true
      }),
  }),
)
export function subscribeToNavigation(owner: AtomRegistry.AtomRegistry = registry): () => void {
  return owner.mount(navigationAtom)
}
