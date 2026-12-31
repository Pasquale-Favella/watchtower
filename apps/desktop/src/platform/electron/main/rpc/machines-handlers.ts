import { MachinesRpcError, MachinesRpcGroup, WindowMachineRpcGroup } from '@watchtower/shared/rpc/machines'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Stream from 'effect/Stream'
import type { WebContents } from 'electron'

import { ServerSupervisor } from '@/platform/electron/main/server/server-supervisor.js'
import type { WindowMachines } from '@/platform/electron/main/window-machines.js'

const unavailable = () => new MachinesRpcError({ code: 'unavailable' })

/** Passed on to this computer's own server, whichever machine the window works on. */
export const machinesHandlers = (windows: WindowMachines, sender: WebContents) =>
  Layer.unwrap(
    Effect.map(ServerSupervisor, server => {
      const command = (tag: 'machines:add' | 'machines:remove' | 'machines:retry') => (payload: { host: string }) =>
        server
          .use(host => host[tag](payload))
          .pipe(Effect.catchTags({ ServerUnavailableError: unavailable, RpcClientError: unavailable }))
      return MachinesRpcGroup.merge(WindowMachineRpcGroup).toLayer({
        'machines:watch': () =>
          server.generations.pipe(
            Stream.switchMap(({ host }) => host['machines:watch']().pipe(Stream.catchCause(() => Stream.empty))),
          ),
        'machines:add': command('machines:add'),
        'machines:remove': command('machines:remove'),
        'machines:retry': command('machines:retry'),
        'window:machine': () => Effect.sync(() => windows.current(sender)),
        'window:use-machine': ({ host }) => Effect.sync(() => windows.use(sender, host)),
      })
    }),
  )
