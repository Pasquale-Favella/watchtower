import { SecretCipher, type SecretCipherError } from '@watchtower/core/ports/secret-cipher'
import { rpcBoundary } from '@watchtower/infrastructure/rpc/rpc-boundary'
import {
  type HostBrowserSession,
  HostCapabilityError,
  HostCapabilityRpcGroup,
  type HostMcpEndpoint,
  type HostOpenDialog,
  type HostSaveDialog,
} from '@watchtower/shared/rpc/host'
import * as Effect from 'effect/Effect'
import type * as Scope from 'effect/Scope'
import * as Stream from 'effect/Stream'
import { BrowserWindow, dialog, shell } from 'electron'

export interface HostCapabilityHandlerOptions {
  /** The Workspace browser endpoint of one Agent Session, held until the scope closes. */
  readonly browserSession: (
    session: HostBrowserSession,
  ) => Effect.Effect<HostMcpEndpoint, HostCapabilityError, Scope.Scope>
}

/** Only the capability's code crosses; a cipher failure or a native defect is logged here with its cause. */
const boundary = rpcBoundary<HostCapabilityError | SecretCipherError, HostCapabilityError>({
  op: 'rpc.host-capabilities',
  expected: error => (error._tag === 'HostCapabilityError' ? error : undefined),
  unexpected: () => new HostCapabilityError({ code: 'failed' }),
})

/** A dialog is modal to the focused window, as it was when the engine ran in this process. */
const parentWindow = (): BrowserWindow | undefined => BrowserWindow.getFocusedWindow() ?? undefined

const fileFilters = (filters: HostOpenDialog['filters']) =>
  filters ? { filters: filters.map(filter => ({ ...filter, extensions: [...filter.extensions] })) } : {}

const showOpenDialog = Effect.fn('HostCapabilities.openDialog')(function* (request: HostOpenDialog) {
  const options = {
    title: request.title,
    properties: [request.target === 'file' ? ('openFile' as const) : ('openDirectory' as const)],
    ...fileFilters(request.filters),
  }
  const parent = parentWindow()
  const selected = yield* Effect.promise(() =>
    parent ? dialog.showOpenDialog(parent, options) : dialog.showOpenDialog(options),
  )
  return selected.canceled ? null : (selected.filePaths[0] ?? null)
})

const showSaveDialog = Effect.fn('HostCapabilities.saveDialog')(function* (request: HostSaveDialog) {
  const options = { title: request.title, defaultPath: request.defaultPath, ...fileFilters(request.filters) }
  const parent = parentWindow()
  const picked = yield* Effect.promise(() =>
    parent ? dialog.showSaveDialog(parent, options) : dialog.showSaveDialog(options),
  )
  return picked.canceled || !picked.filePath ? null : picked.filePath
})

/** What the shell serves the Watchtower server over its capability connection (ADR 0060). */
export function hostCapabilityHandlers(options: HostCapabilityHandlerOptions) {
  return HostCapabilityRpcGroup.toLayer(
    Effect.map(SecretCipher, cipher => ({
      'host:secret:available': () => cipher.isAvailable,
      'host:secret:encrypt': ({ plaintext }) => boundary.effect(cipher.encrypt(plaintext)),
      'host:secret:decrypt': ({ ciphertext }) => boundary.effect(cipher.decrypt(ciphertext)),
      'host:dialog:open': request => boundary.effect(showOpenDialog(request)),
      'host:dialog:save': request => boundary.effect(showSaveDialog(request)),
      'host:reveal': ({ path }) => boundary.effect(Effect.sync(() => shell.showItemInFolder(path))),
      'host:open-path': ({ path }) => boundary.effect(Effect.promise(() => shell.openPath(path))),
      'host:open-external': ({ url }) => boundary.effect(Effect.promise(() => shell.openExternal(url))),
      'host:browser:session': session =>
        boundary.stream(
          Stream.unwrap(
            Effect.map(options.browserSession(session), endpoint =>
              Stream.concat(Stream.succeed(endpoint), Stream.never),
            ),
          ),
        ),
    })),
  )
}
