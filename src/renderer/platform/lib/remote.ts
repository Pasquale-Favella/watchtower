/**
 * The state of one remote read as a component renders it: one tag, never parallel loading/error/data fields.
 *
 * Hooks build it from an `AsyncResult` (`remoteOf` in `platform/hooks/use-remote-query.ts`); components cannot import
 * `effect/reactivity`, and the error they get is already a fixed, displayable message. A read whose failures carry more
 * than a message (a failure code the view branches on) widens `E` with its own tagged error.
 */
export type Remote<V, E extends RemoteError = RemoteError> =
  | { readonly _tag: 'Loading' }
  | {
      readonly _tag: 'Ready'
      readonly data: V
      /** A refresh is running; `data` is the last value until it lands. */
      readonly refreshing: boolean
      /** The last refresh failed; `data` is the value from before it. */
      readonly staleError: E | null
    }
  | { readonly _tag: 'Failed'; readonly error: E }

export interface RemoteError {
  /**
   * `disconnected`: the application connection dropped and is reconnecting. `ledger-unavailable`: the usage ledger is
   * damaged or being rebuilt, so the read shows the ledger's own state. `failed`: the read itself failed.
   */
  readonly kind: 'disconnected' | 'ledger-unavailable' | 'failed'
  readonly message: string
}

export const remoteLoading: Remote<never, never> = { _tag: 'Loading' }

/** The same read with its data mapped; loading and failed reads pass through. */
export function remoteMap<A, B, E extends RemoteError = RemoteError>(
  remote: Remote<A, E>,
  f: (data: A) => B,
): Remote<B, E> {
  return remote._tag === 'Ready' ? { ...remote, data: f(remote.data) } : remote
}

/** The data a ready read holds, or null while it loads or after it failed with nothing to show. */
export function remoteData<V>(remote: Remote<V, RemoteError>): V | null {
  return remote._tag === 'Ready' ? remote.data : null
}

/**
 * Reads a nullable payload as `Remote<V>`: a ready `null` is still loading, or failed when the read carried an error
 * (its stale error, else `missing`). This is how the older snapshot callers treated a null payload.
 */
export function remoteNonNull<V>(remote: Remote<V | null>, missing?: RemoteError): Remote<V> {
  if (remote._tag !== 'Ready' || remote.data !== null) return remote as Remote<V>
  const error = remote.staleError ?? missing ?? null
  return error === null ? remoteLoading : { _tag: 'Failed', error }
}

/** The error to show: a failed first read, or a failed refresh behind stale data. */
export function remoteError<E extends RemoteError>(remote: Remote<unknown, E>): E | null {
  if (remote._tag === 'Failed') return remote.error
  return remote._tag === 'Ready' ? remote.staleError : null
}

/**
 * True when one of the reads was refused because the usage ledger is damaged or being rebuilt: the view shows the
 * damaged-ledger state (`DamagedLedgerPanel`) instead of the error text. `RemoteBoundary` and `RemoteNotice` do this
 * on their own; content that reads `Remote`s as text checks it first.
 */
export function remoteLedgerUnavailable(...remotes: ReadonlyArray<Remote<unknown>>): boolean {
  return remotes.some(remote => remoteError(remote)?.kind === 'ledger-unavailable')
}

/** The message of `remoteError`, for content that shows the error as text; null when there is none. */
export function remoteErrorMessage(remote: Remote<unknown>): string | null {
  return remoteError(remote)?.message ?? null
}
