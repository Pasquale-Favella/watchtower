import type { ChatTarget, OrbCommand } from '@watchtower/shared/rpc/shell'
import type { Section } from '@watchtower/shared/schemas/navigation'
import * as Effect from 'effect/Effect'

import { BeaconRoleClient } from '@/renderer/orb/beacon-role-client.js'
import { PanelRoleClient } from '@/renderer/orb/panel-role-client.js'
import { registry } from '@/renderer/platform/renderer-runtime.js'

const beaconCommand = BeaconRoleClient.runtime.fn<OrbCommand>()(
  command => Effect.flatMap(BeaconRoleClient, rpc => rpc('orb:command', command, { discard: true })),
  { concurrent: true },
)
const panelCommand = PanelRoleClient.runtime.fn<OrbCommand>()(
  command => Effect.flatMap(PanelRoleClient, rpc => rpc('orb:command', command, { discard: true })),
  { concurrent: true },
)
const commandAtom = globalThis.location?.pathname.endsWith('/orb-panel.html') ? panelCommand : beaconCommand
const send = (command: OrbCommand): void => registry.set(commandAtom, command)

export const orbControls = {
  dragStart: (): void => send({ _tag: 'DragStart' }),
  dragMove: (dx: number, dy: number): void => send({ _tag: 'DragMove', dx, dy }),
  dragEnd: (): void => send({ _tag: 'DragEnd' }),
  openApp: (section?: Section): void => send({ _tag: 'OpenApp', section }),
  openChat: ({ projectId, taskId, conversationId }: ChatTarget): void =>
    send({ _tag: 'OpenChat', chat: { projectId, taskId, conversationId } }),
  hide: (): void => send({ _tag: 'Hide' }),
  quit: (): void => send({ _tag: 'Quit' }),
  panelPainted: (): void => send({ _tag: 'PanelPainted' }),
  panelDataReady: (): void => send({ _tag: 'PanelDataReady' }),
}
