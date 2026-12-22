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
import * as Data from 'effect/Data'
import * as Deferred from 'effect/Deferred'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import type * as RpcClient from 'effect/rpc/RpcClient'
import type { RpcClientError } from 'effect/rpc/RpcClientError'
import type * as Scope from 'effect/Scope'
import * as Stream from 'effect/Stream'
import * as SubscriptionRef from 'effect/SubscriptionRef'

export type HostCapabilityClient = RpcClient.FromGroup<typeof HostCapabilityRpcGroup, RpcClientError>

/** How long a capability call waits for the desktop shell to attach while the server expects one. */
const ATTACH_WAIT = Duration.seconds(15)

/** The shell's attachment. `Closed` is final: the server is shutting down. */
type HostAttachment = Data.TaggedEnum<{
  Detached: Record<never, never>
  Attached: { readonly client: HostCapabilityClient }
  Closed: Record<never, never>
}>
const HostAttachment = Data.taggedEnum<HostAttachment>()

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
) {}

export interface HostCapabilitiesOptions {
  /** A desktop shell will attach: calls wait for it instead of failing at once. */
  readonly expectHost: boolean
  readonly attachWait?: Duration.Input | undefined
}

/** One instance per server: the endpoint attaches the shell to it and every capability user reads it. */
export const HostCapabilitiesLive = (options: HostCapabilitiesOptions): Layer.Layer<HostCapabilities> =>
  Layer.effect(
    HostCapabilities,
    Effect.gen(function* () {
      const attachment = yield* SubscriptionRef.make<HostAttachment>(HostAttachment.Detached())

      const client = SubscriptionRef.changes(attachment).pipe(
        Stream.filter(state => !options.expectHost || state._tag !== 'Detached'),
        Stream.runHead,
        Effect.timeoutOption(options.attachWait ?? ATTACH_WAIT),
        Effect.map(Option.flatten),
        Effect.flatMap(state =>
          Option.isSome(state) && state.value._tag === 'Attached'
            ? Effect.succeed(state.value.client)
            : Effect.fail(unavailable()),
        ),
        Effect.withSpan('HostCapabilities.client'),
      )
      const call = <A, E>(use: (host: HostCapabilityClient) => Effect.Effect<A, E>) =>
        Effect.flatMap(client, use).pipe(Effect.mapError(capabilityError))

      const attach = Effect.fn('HostCapabilities.attach')(function* (attached: HostCapabilityClient) {
        yield* Effect.acquireRelease(
          SubscriptionRef.update(attachment, state =>
            state._tag === 'Closed' ? state : HostAttachment.Attached({ client: attached }),
          ),
          () =>
            SubscriptionRef.update(attachment, state =>
              state._tag === 'Attached' && state.client === attached ? HostAttachment.Detached() : state,
            ),
        )
      })
      const openDialog = Effect.fn('HostCapabilities.openDialog')((request: HostOpenDialog) =>
        call(host => host['host:dialog:open'](request)),
      )
      const saveDialog = Effect.fn('HostCapabilities.saveDialog')((request: HostSaveDialog) =>
        call(host => host['host:dialog:save'](request)),
      )
      const reveal = Effect.fn('HostCapabilities.reveal')((path: string) => call(host => host['host:reveal']({ path })))
      const openPath = Effect.fn('HostCapabilities.openPath')((path: string) =>
        call(host => host['host:open-path']({ path })),
      )
      const openExternal = Effect.fn('HostCapabilities.openExternal')((url: string) =>
        call(host => host['host:open-external']({ url })),
      )
      const browserSession = Effect.fn('HostCapabilities.browserSession')(function* (session: HostBrowserSession) {
        const host = yield* client
        const endpoint = yield* Deferred.make<HostMcpEndpoint, HostCapabilityError>()
        // The stream stays open for the session: closing the scope interrupts it, and the shell releases the tabs.
        yield* host['host:browser:session'](session).pipe(
          Stream.runForEach(value => Deferred.succeed(endpoint, value)),
          Effect.andThen(Deferred.fail(endpoint, unavailable())),
          Effect.catchCause(cause => Deferred.fail(endpoint, capabilityError(Cause.squash(cause)))),
          Effect.forkScoped,
        )
        return yield* Deferred.await(endpoint)
      })

      return HostCapabilities.of({
        attach,
        close: SubscriptionRef.set(attachment, HostAttachment.Closed()),
        client,
        openDialog,
        saveDialog,
        reveal,
        openPath,
        openExternal,
        browserSession,
      })
    }),
  )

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
