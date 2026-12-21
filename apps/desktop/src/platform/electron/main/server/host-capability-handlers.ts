import { SecretCipher } from '@watchtower/core/ports/secret-cipher'
import {
  type HostBrowserSession,
  HostCapabilityError,
  HostCapabilityRpcGroup,
  type HostMcpEndpoint,
} from '@watchtower/shared/rpc/host'
import * as Effect from 'effect/Effect'
import type * as Scope from 'effect/Scope'
import * as Stream from 'effect/Stream'
import { BrowserWindow, dialog, shell } from 'electron'

const failed = () => new HostCapabilityError({ code: 'failed' })

export interface HostCapabilityHandlerOptions {
  /** The Workspace browser endpoint of one Agent Session, held until the scope closes. */
  readonly browserSession: (
    session: HostBrowserSession,
  ) => Effect.Effect<HostMcpEndpoint, HostCapabilityError, Scope.Scope>
}

/** A dialog is modal to the focused window, as it was when the engine ran in this process. */
const parentWindow = (): BrowserWindow | undefined => BrowserWindow.getFocusedWindow() ?? undefined

/** What the shell serves the Watchtower server over its capability connection (ADR 0060). */
export function hostCapabilityHandlers(options: HostCapabilityHandlerOptions) {
  return HostCapabilityRpcGroup.toLayer(
    Effect.map(SecretCipher, cipher => ({
      'host:secret:available': () => cipher.isAvailable,
      'host:secret:encrypt': ({ plaintext }) => cipher.encrypt(plaintext).pipe(Effect.mapError(failed)),
      'host:secret:decrypt': ({ ciphertext }) => cipher.decrypt(ciphertext).pipe(Effect.mapError(failed)),
      'host:dialog:open': request =>
        Effect.tryPromise({
          try: async () => {
            const properties: Array<'openFile' | 'openDirectory'> = [
              request.target === 'file' ? 'openFile' : 'openDirectory',
            ]
            const dialogOptions = {
              title: request.title,
              properties,
              ...(request.filters
                ? { filters: request.filters.map(filter => ({ ...filter, extensions: [...filter.extensions] })) }
                : {}),
            }
            const parent = parentWindow()
            const selected = parent
              ? await dialog.showOpenDialog(parent, dialogOptions)
              : await dialog.showOpenDialog(dialogOptions)
            return selected.canceled ? null : (selected.filePaths[0] ?? null)
          },
          catch: failed,
        }),
      'host:dialog:save': request =>
        Effect.tryPromise({
          try: async () => {
            const dialogOptions = {
              title: request.title,
              defaultPath: request.defaultPath,
              ...(request.filters
                ? { filters: request.filters.map(filter => ({ ...filter, extensions: [...filter.extensions] })) }
                : {}),
            }
            const parent = parentWindow()
            const picked = parent
              ? await dialog.showSaveDialog(parent, dialogOptions)
              : await dialog.showSaveDialog(dialogOptions)
            return picked.canceled || !picked.filePath ? null : picked.filePath
          },
          catch: failed,
        }),
      'host:reveal': ({ path }) => Effect.try({ try: () => shell.showItemInFolder(path), catch: failed }),
      'host:open-path': ({ path }) => Effect.tryPromise({ try: () => shell.openPath(path), catch: failed }),
      'host:open-external': ({ url }) => Effect.tryPromise({ try: () => shell.openExternal(url), catch: failed }),
      'host:browser:session': session =>
        Stream.unwrap(
          Effect.map(options.browserSession(session), endpoint =>
            Stream.concat(Stream.succeed(endpoint), Stream.never),
          ),
        ),
    })),
  )
}
