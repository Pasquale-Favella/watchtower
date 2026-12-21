import { SecretCipher, SecretCipherError } from '@watchtower/core/ports/secret-cipher'
import {
  type HostBrowserSession,
  HostCapabilityError,
  type HostCapabilityRpcGroup,
  type HostMcpEndpoint,
  type HostOpenDialog,
  type HostSaveDialog,
} from '@watchtower/shared/rpc/host'
import * as Cause from 'effect/Cause'
import * as Context from 'effect/Context'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Layer from 'effect/Layer'
import type * as RpcClient from 'effect/rpc/RpcClient'
import type { RpcClientError } from 'effect/rpc/RpcClientError'
import type * as Scope from 'effect/Scope'
import * as Stream from 'effect/Stream'

export type HostCapabilityClient = RpcClient.FromGroup<typeof HostCapabilityRpcGroup, RpcClientError>

/** How long a capability call waits for the desktop shell to attach while the server expects one. */
const ATTACH_WAIT_MS = 15_000

const unavailable = () => new HostCapabilityError({ code: 'unavailable' })
/** A capability call failed in the shell, or the connection to it dropped. */
const capabilityError = (error: unknown): HostCapabilityError =>
  error instanceof HostCapabilityError ? error : unavailable()

export interface HostCapabilitiesService {
  /** Serves the shell's client to capability calls until the scope closes. A newer attachment replaces an older one. */
  readonly attach: (client: HostCapabilityClient) => Effect.Effect<void, never, Scope.Scope>
  /** Ends every wait for the shell: from the start of the shutdown, a capability call fails at once instead of
   *  waiting for a shell that already detached. */
  readonly close: Effect.Effect<void>
  /** The attached shell. While the server expects one it waits for the attachment; otherwise it fails at once. */
  readonly client: Effect.Effect<HostCapabilityClient, HostCapabilityError>
  readonly openDialog: (request: HostOpenDialog) => Effect.Effect<string | null, HostCapabilityError>
  readonly saveDialog: (request: HostSaveDialog) => Effect.Effect<string | null, HostCapabilityError>
  readonly reveal: (path: string) => Effect.Effect<void, HostCapabilityError>
  /** Opens a file with its default application; the OS error text, empty when it opened. */
  readonly openPath: (path: string) => Effect.Effect<string, HostCapabilityError>
  readonly openExternal: (url: string) => Effect.Effect<void, HostCapabilityError>
  /** The shell's browser endpoint for one Agent Session, held until the scope closes. */
  readonly browserSession: (
    session: HostBrowserSession,
  ) => Effect.Effect<HostMcpEndpoint, HostCapabilityError, Scope.Scope>
}

/**
 * What only the desktop shell can do, reached over its capability connection (ADR 0060): the OS secret store, native
 * dialogs, revealing a file and the Workspace browser. A server without a shell answers `unavailable`.
 */
export class HostCapabilities extends Context.Service<HostCapabilities, HostCapabilitiesService>()(
  'watchtower/server/HostCapabilities',
) {
  /** One instance per server: the endpoint attaches the shell to it and every capability user reads it. */
  static make(options: { readonly expectHost: boolean; readonly attachWaitMs?: number }): HostCapabilitiesService {
    {
      let current = Deferred.makeUnsafe<HostCapabilityClient, HostCapabilityError>()
      let closed = false
      const waitMs = options.attachWaitMs ?? ATTACH_WAIT_MS
      const client: Effect.Effect<HostCapabilityClient, HostCapabilityError> = Effect.suspend(() => {
        const attached = current
        if (closed) return Effect.fail(unavailable())
        if (!options.expectHost) {
          return Deferred.isDoneUnsafe(attached) ? Deferred.await(attached) : Effect.fail(unavailable())
        }
        return Deferred.await(attached).pipe(
          Effect.timeoutOrElse({ duration: waitMs, orElse: () => Effect.fail(unavailable()) }),
        )
      })
      const call = <A, E>(use: (client: HostCapabilityClient) => Effect.Effect<A, E>) =>
        Effect.flatMap(client, use).pipe(Effect.mapError(capabilityError))

      return HostCapabilities.of({
        attach: attachedClient =>
          Effect.acquireRelease(
            Effect.sync(() => {
              if (Deferred.isDoneUnsafe(current))
                current = Deferred.makeUnsafe<HostCapabilityClient, HostCapabilityError>()
              const attachment = current
              Deferred.doneUnsafe(attachment, Exit.succeed(attachedClient))
              return attachment
            }),
            attachment =>
              Effect.sync(() => {
                if (current === attachment) current = Deferred.makeUnsafe<HostCapabilityClient, HostCapabilityError>()
              }),
          ).pipe(Effect.asVoid),
        close: Effect.sync(() => {
          closed = true
          // A call already waiting for an attachment fails now.
          if (!Deferred.isDoneUnsafe(current)) Deferred.doneUnsafe(current, Exit.fail(unavailable()))
        }),
        client,
        openDialog: request => call(host => host['host:dialog:open'](request)),
        saveDialog: request => call(host => host['host:dialog:save'](request)),
        reveal: path => call(host => host['host:reveal']({ path })),
        openPath: path => call(host => host['host:open-path']({ path })),
        openExternal: url => call(host => host['host:open-external']({ url })),
        browserSession: Effect.fn('HostCapabilities.browserSession')(function* (session) {
          const host = yield* client
          const endpoint = yield* Deferred.make<HostMcpEndpoint, HostCapabilityError>()
          // The stream stays open for the session: closing the scope interrupts it, and the shell releases the tabs.
          yield* host['host:browser:session'](session).pipe(
            Stream.runForEach(value => Deferred.succeed(endpoint, value)),
            Effect.andThen(Deferred.fail(endpoint, unavailable())),
            Effect.catchCause(cause => Deferred.fail(endpoint, capabilityError(Cause.squash(cause)))),
            Effect.forkScoped,
          )
          return yield* Deferred.await(endpoint).pipe(Effect.mapError(capabilityError))
        }),
      })
    }
  }

  static layer(options: {
    readonly expectHost: boolean
    readonly attachWaitMs?: number
  }): Layer.Layer<HostCapabilities> {
    return Layer.sync(HostCapabilities, () => HostCapabilities.make(options))
  }
}

/** The OS secret store of the attached shell (Electron safeStorage). Without a shell nothing can be sealed. */
export const hostSecretCipherLayer: Layer.Layer<SecretCipher, never, HostCapabilities> = Layer.effect(
  SecretCipher,
  Effect.map(HostCapabilities, capabilities =>
    SecretCipher.of({
      isAvailable: Effect.flatMap(capabilities.client, host => host['host:secret:available']()).pipe(
        Effect.orElseSucceed(() => false),
      ),
      encrypt: plaintext =>
        Effect.flatMap(capabilities.client, host => host['host:secret:encrypt']({ plaintext })).pipe(
          Effect.mapError(() => new SecretCipherError({ code: 'encrypt-failed' })),
        ),
      decrypt: ciphertext =>
        Effect.flatMap(capabilities.client, host => host['host:secret:decrypt']({ ciphertext })).pipe(
          Effect.mapError(() => new SecretCipherError({ code: 'decrypt-failed' })),
        ),
    }),
  ),
)
