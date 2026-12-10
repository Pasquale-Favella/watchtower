/**
 * The state of one remote read as a component renders it: one tag, never parallel loading/error/data fields.
 *
 * Hooks build it from an `AsyncResult` (`remoteOf` in `platform/hooks/use-remote-query.ts`); components cannot import
 * `effect/reactivity`, and the error they get is already a fixed, displayable message.
 */
export type Remote<V> =
  | { readonly _tag: 'Loading' }
  | {
      readonly _tag: 'Ready'
      readonly data: V
      /** A refresh is running; `data` is the last value until it lands. */
      readonly refreshing: boolean
      /** The last refresh failed; `data` is the value from before it. */
      readonly staleError: RemoteError | null
    }
  | { readonly _tag: 'Failed'; readonly error: RemoteError }

export interface RemoteError {
  /** `disconnected`: the application connection dropped and is reconnecting. `failed`: the read itself failed. */
  readonly kind: 'disconnected' | 'failed'
  readonly message: string
}

export const remoteLoading: Remote<never> = { _tag: 'Loading' }

/** The data a ready read holds, or null while it loads or after it failed with nothing to show. */
export function remoteData<V>(remote: Remote<V>): V | null {
  return remote._tag === 'Ready' ? remote.data : null
}

/** The error to show: a failed first read, or a failed refresh behind stale data. */
export function remoteError(remote: Remote<unknown>): RemoteError | null {
  if (remote._tag === 'Failed') return remote.error
  return remote._tag === 'Ready' ? remote.staleError : null
}
