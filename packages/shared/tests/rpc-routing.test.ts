import { describe, expect, it } from 'vitest'

import {
  ApplicationRpcGroup,
  BeaconRpcGroup,
  DesktopApplicationRpcGroup,
  DesktopBeaconRpcGroup,
  DesktopPanelRpcGroup,
  PanelRpcGroup,
  ServerApplicationRpcGroup,
  ServerBeaconRpcGroup,
  ServerPanelRpcGroup,
} from '../src/rpc/application.js'
import { rpcRouteFor, type RpcWindowRole } from '../src/rpc/routing.js'

const tagsOf = (group: { readonly requests: ReadonlyMap<string, unknown> }): string[] =>
  [...group.requests.keys()].sort()

const roles: ReadonlyArray<{
  readonly role: RpcWindowRole
  readonly full: { readonly requests: ReadonlyMap<string, unknown> }
  readonly desktop: { readonly requests: ReadonlyMap<string, unknown> }
  readonly server: { readonly requests: ReadonlyMap<string, unknown> }
}> = [
  { role: 'app', full: ApplicationRpcGroup, desktop: DesktopApplicationRpcGroup, server: ServerApplicationRpcGroup },
  { role: 'panel', full: PanelRpcGroup, desktop: DesktopPanelRpcGroup, server: ServerPanelRpcGroup },
  { role: 'beacon', full: BeaconRpcGroup, desktop: DesktopBeaconRpcGroup, server: ServerBeaconRpcGroup },
]

describe('window RPC routing (ADR 0060)', () => {
  it.each(roles)('splits the $role group between the shell and the server without overlap or gap', group => {
    const desktop = tagsOf(group.desktop)
    const server = tagsOf(group.server)
    expect(desktop.filter(tag => server.includes(tag))).toEqual([])
    expect([...desktop, ...server].sort()).toEqual(tagsOf(group.full))
  })

  it.each(roles)('routes every $role request to the process whose group serves it', group => {
    for (const tag of tagsOf(group.desktop)) expect(rpcRouteFor(group.role, tag)).toBe('desktop')
    for (const tag of tagsOf(group.server)) expect(rpcRouteFor(group.role, tag)).toBe('server')
  })

  it('sends a tag no group knows to the server, which refuses it', () => {
    expect(rpcRouteFor('app', 'not:a-tag')).toBe('server')
  })
})
