import { RegistryContext, useAtomValue } from '@effect/atom-react'
import * as Option from 'effect/Option'
import * as Predicate from 'effect/Predicate'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import type * as Atom from 'effect/reactivity/Atom'
import type * as AtomRegistry from 'effect/reactivity/AtomRegistry'
import { RpcClientError } from 'effect/rpc/RpcClientError'
import { useContext, useEffect } from 'react'

import type { RpcQuerySlot } from '@/renderer/platform/atoms/rpc-query.js'
import { type Remote, type RemoteError, remoteErrorMessage, remoteLoading } from '@/renderer/platform/lib/remote.js'

export type { Remote, RemoteError } from '@/renderer/platform/lib/remote.js'

const windowPins = new WeakMap<AtomRegistry.AtomRegistry, Map<object, () => void>>()

function pinWindowResource(registry: AtomRegistry.AtomRegistry, key: object, acquire: () => () => void): void {
  let pins = windowPins.get(registry)
  if (!pins) {
    pins = new Map()
    windowPins.set(registry, pins)
  }
  if (!pins.has(key)) pins.set(key, acquire())
}

/** Owns an activated workflow until the renderer root disposes its window. */
export function pinWindowAtom<A>(registry: AtomRegistry.AtomRegistry, atom: Atom.Atom<A>): void {
  pinWindowResource(registry, atom, () => registry.mount(atom))
}

export function releaseWindowQueries(registry: AtomRegistry.AtomRegistry): void {
  const pins = windowPins.get(registry)
  if (!pins) return
  windowPins.delete(registry)
  for (const release of pins.values()) release()
}

const DISCONNECTED: RemoteError = { kind: 'disconnected', message: 'Application connection unavailable. Reconnecting.' }
const UNKNOWN_FAILURE = 'Unable to load data. Try again.'

/**
 * The displayable error of a failed read: a dropped connection reads as reconnecting, never as the raw RPC error, and a
 * damaged or rebuilding ledger keeps its own kind so the view renders the ledger's state.
 */
export function remoteErrorOf(error: unknown): RemoteError {
  if (error instanceof RpcClientError) return DISCONNECTED
  if (Predicate.isTagged(error, 'LedgerUnavailable'))
    return { kind: 'ledger-unavailable', message: Predicate.isError(error) ? error.message : UNKNOWN_FAILURE }
  return { kind: 'failed', message: Predicate.isError(error) ? error.message : UNKNOWN_FAILURE }
}

function failureError<Value, Error>(result: AsyncResult.Failure<Value, Error>): RemoteError {
  const error = AsyncResult.error(result)
  return Option.isSome(error) ? remoteErrorOf(error.value) : { kind: 'failed', message: UNKNOWN_FAILURE }
}

/** Folds an `AsyncResult` into the `Remote` a component renders; a failed refresh keeps the value it replaced. */
export function remoteOf<Value, Error>(result: AsyncResult.AsyncResult<Value, Error>): Remote<Value> {
  return remoteOfWith(result, failureError)
}

/**
 * `remoteOf` for a read whose failures keep more than a message: `describe` turns the failure into the read's own
 * error (a tagged error carrying its failure code, say). A failed refresh keeps the value it replaced.
 */
export function remoteOfWith<Value, Error, E extends RemoteError>(
  result: AsyncResult.AsyncResult<Value, Error>,
  describe: (failure: AsyncResult.Failure<Value, Error>) => E,
): Remote<Value, E> {
  if (result._tag === 'Initial') return remoteLoading
  if (result._tag === 'Success')
    return { _tag: 'Ready', data: result.value, refreshing: result.waiting, staleError: null }
  const previous = AsyncResult.value(result)
  const error = describe(result)
  return Option.isSome(previous)
    ? { _tag: 'Ready', data: previous.value, refreshing: result.waiting, staleError: error }
    : { _tag: 'Failed', error }
}

/** The displayable message of a failed result (a failed refresh included), or null. */
export function resultErrorMessage<Value, Error>(result: AsyncResult.AsyncResult<Value, Error>): string | null {
  return remoteErrorMessage(remoteOf(result))
}

/**
 * Holds a reader's request in its slot while the reader is mounted and returns the release. The default selects the
 * request and pins the slot for the window, so the last request stays loaded after its reader leaves.
 */
export type RetainRemoteQuery<Request, Value, Error> = (
  registry: AtomRegistry.AtomRegistry,
  slot: RpcQuerySlot<Request, Value, Error>,
  request: Request | null,
) => (() => void) | undefined

function retainForWindow<Request, Value, Error>(
  registry: AtomRegistry.AtomRegistry,
  slot: RpcQuerySlot<Request, Value, Error>,
  request: Request | null,
): undefined {
  pinWindowResource(registry, slot, () => slot.pin(registry))
  registry.set(slot.requestAtom, request)
}

/**
 * Reads one request of a slot. The result comes from the request's own member, keyed by its canonical key, so the first
 * render after a scope change already reads the new request (no loading flash while the slot catches up). The slot's
 * current selection wins when it is the same request, so a restart or a seeded result shows through.
 */
export function useRemote<Request, Value, Error>(
  slot: RpcQuerySlot<Request, Value, Error>,
  request: Request | null,
  retain?: RetainRemoteQuery<Request, Value, Error>,
  key?: (request: Request) => string,
): Remote<Value> {
  const registry = useContext(RegistryContext)
  const selected = useAtomValue(slot.requestAtom)
  const keyOf = key ?? slot.key
  const current = request === null || (selected !== null && keyOf(selected) === keyOf(request))
  const result = useAtomValue(current ? slot.resultAtom : slot.resultFor(request))
  const hold = retain ?? retainForWindow
  useEffect(() => hold(registry, slot, request), [hold, registry, request, slot])
  return request === null ? remoteLoading : remoteOf(result)
}
