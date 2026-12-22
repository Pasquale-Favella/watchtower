/**
 * One tag, never parallel loading/error/data fields. Widen `E` with a tagged error when a view branches on the failure.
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
   * `disconnected`: the connection dropped and is reconnecting. `ledger-unavailable`: the usage ledger is damaged or
   * being rebuilt.
   */
  readonly kind: 'disconnected' | 'ledger-unavailable' | 'failed'
  readonly message: string
}

export const remoteLoading: Remote<never, never> = { _tag: 'Loading' }

/** Loading and failed reads pass through. */
export function remoteMap<A, B, E extends RemoteError = RemoteError>(
  remote: Remote<A, E>,
  f: (data: A) => B,
): Remote<B, E> {
  return remote._tag === 'Ready' ? { ...remote, data: f(remote.data) } : remote
}

/** Null while it loads or after it failed with nothing to show. */
export function remoteData<V>(remote: Remote<V, RemoteError>): V | null {
  return remote._tag === 'Ready' ? remote.data : null
}

/**
 * A ready `null` counts as still loading, or as failed when the read carried an error (its stale error, else
 * `missing`).
 */
export function remoteNonNull<V>(remote: Remote<V | null>, missing?: RemoteError): Remote<V> {
  if (remote._tag !== 'Ready' || remote.data !== null) return remote as Remote<V>
  const error = remote.staleError ?? missing ?? null
  return error === null ? remoteLoading : { _tag: 'Failed', error }
}

/** Covers a failed first read and a failed refresh behind stale data. */
export function remoteError<E extends RemoteError>(remote: Remote<unknown, E>): E | null {
  if (remote._tag === 'Failed') return remote.error
  return remote._tag === 'Ready' ? remote.staleError : null
}

/**
 * `RemoteBoundary` and `RemoteNotice` check this themselves; content that reads `Remote`s as text must check it first.
 */
export function remoteLedgerUnavailable(...remotes: ReadonlyArray<Remote<unknown>>): boolean {
  return remotes.some(remote => remoteError(remote)?.kind === 'ledger-unavailable')
}

/** For content that shows the error as text. */
export function remoteErrorMessage(remote: Remote<unknown>): string | null {
  return remoteError(remote)?.message ?? null
}
