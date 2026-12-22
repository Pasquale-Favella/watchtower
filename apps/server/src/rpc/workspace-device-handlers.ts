import { WorkspaceDevices } from '@watchtower/core/ports/workspace-devices'
import { rpcBoundary } from '@watchtower/infrastructure/rpc/rpc-boundary'
import type { HostOpenDialog } from '@watchtower/shared/rpc/host'
import { WorkspaceDeviceRpcGroup } from '@watchtower/shared/rpc/workspace-devices'
import { WorkspaceDeviceError, workspaceDeviceMessages } from '@watchtower/shared/schemas/workspace-devices'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'

const isWorkspaceDeviceError = Schema.is(WorkspaceDeviceError)

const commandFailed = () =>
  new WorkspaceDeviceError({ code: 'command-failed', message: workspaceDeviceMessages['command-failed'] })

const safe = rpcBoundary({
  op: 'rpc.devices',
  expected: (error: unknown) => (isWorkspaceDeviceError(error) ? error : undefined),
  unexpected: commandFailed,
  interrupted: commandFailed,
}).effect

export interface WorkspaceDeviceHandlerOptions {
  /** The shell's open dialog (ADR 0060); null when the user cancelled it. */
  readonly chooseInstallPath: (request: HostOpenDialog) => Effect.Effect<string | null, unknown>
}

export function workspaceDeviceHandlers(options: WorkspaceDeviceHandlerOptions) {
  return Layer.unwrap(
    Effect.gen(function* () {
      const devices = yield* WorkspaceDevices
      return WorkspaceDeviceRpcGroup.toLayer({
        'devices:connect': request => safe(devices.connect(request.address)),
        'devices:list': () => safe(devices.list),
        'devices:boot': request => safe(devices.boot(request)),
        'devices:shutdown': request => safe(devices.shutdown(request)),
        'devices:screenshot': request => safe(devices.screenshot(request)),
        'devices:action': request => safe(devices.action(request)),
        'devices:install': request =>
          safe(
            Effect.gen(function* () {
              const path = yield* options.chooseInstallPath(
                request.platform === 'android'
                  ? {
                      title: 'Install Android app',
                      target: 'file',
                      filters: [{ name: 'Android application', extensions: ['apk'] }],
                    }
                  : { title: 'Install iOS simulator app', target: 'directory' },
              )
              if (path === null) return { installed: false }
              yield* devices.install(request, path)
              return { installed: true }
            }),
          ),
      })
    }),
  )
}
