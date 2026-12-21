import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Atom from 'effect/reactivity/Atom'
import type * as AtomRegistry from 'effect/reactivity/AtomRegistry'

import { createQuerySelectionState } from '@/renderer/platform/atoms/query-slot.js'

interface Selection<Request, Value, Error> {
  readonly request: Request
  readonly key: string
  readonly resultAtom: Atom.Atom<AsyncResult.AsyncResult<Value, Error>>
}

export interface RpcQuerySlotOptions<Request, Value, Error> {
  readonly key: (request: Request) => string
  /** Returns a native RPC result atom, normally from AtomRpc.query. */
  readonly query: (request: Request, selectionId: string) => Atom.Atom<AsyncResult.AsyncResult<Value, Error>>
}

export interface RpcQuerySlot<Request, Value, Error> {
  /** The canonical identity of a request; two requests with the same key read the same query. */
  readonly key: (request: Request) => string
  readonly requestAtom: Atom.Writable<Request | null, Request | null>
  readonly resultAtom: Atom.Atom<AsyncResult.AsyncResult<Value, Error>>
  /**
   * The result of one request, keyed by its canonical key. It is the atom the slot reads once that request is
   * selected, so a reader can render it before (and without) selecting it.
   */
  readonly resultFor: (request: Request) => Atom.Atom<AsyncResult.AsyncResult<Value, Error>>
  readonly refreshAtom: Atom.Writable<AsyncResult.AsyncResult<Value, Error>, void>
  readonly resetAtom: Atom.Writable<Request | null, void>
  readonly pin: (registry: AtomRegistry.AtomRegistry) => () => void
}

/** Clears the current result, then reselects its request as a fresh query member. */
export function restartRpcQuery<Request, Value, Error>(
  registry: AtomRegistry.AtomRegistry,
  query: RpcQuerySlot<Request, Value, Error>,
): void {
  const request = registry.get(query.requestAtom)
  registry.set(query.resetAtom, undefined)
  if (request !== null) registry.set(query.requestAtom, request)
}

let nextSelectionId = 0

/**
 * Memoizes one atom per string key with `Atom.family` while the atom needs the request the key was made from: the
 * request is handed to the family only for the synchronous call that may build the member.
 */
function keyedByRequest<Request, A extends object>(make: (request: Request, id: string) => A) {
  const building: { request: Request | undefined; active: boolean } = { request: undefined, active: false }
  const family = Atom.family((id: string) => {
    if (!building.active) throw new Error(`Query member ${id} was built without its request.`)
    return make(building.request as Request, id)
  })
  return (request: Request, id: string): A => {
    building.request = request
    building.active = true
    const member = family(id)
    building.request = undefined
    building.active = false
    return member
  }
}

/**
 * Keys whose generation a slot remembers. A key without one reads the slot's base generation, and every eviction moves
 * that base to a new generation, so an evicted key never reads a member it was given before.
 */
export const GENERATION_LIMIT = 256

/**
 * A bounded, single-selection slot backed by native AtomRpc query atoms.
 *
 * Every request key maps to one query member (`resultFor`), memoized with `Atom.family`: a reader renders its own
 * request's member at once, and selecting that request later points the slot at the same member, so nothing refetches.
 * A key the slot leaves (another request, a clear or a reset) moves to a new generation, so coming back to it reads a
 * fresh member and a response the old one was still waiting for never lands.
 */
export function createRpcQuerySlot<Request, Value, Error>(
  options: RpcQuerySlotOptions<Request, Value, Error>,
): RpcQuerySlot<Request, Value, Error> {
  const generations = new Map<string, number>()
  let nextGeneration = 0
  let baseGeneration = 0
  const leave = (selection: { readonly key: string }) => {
    generations.delete(selection.key)
    generations.set(selection.key, ++nextGeneration)
    if (generations.size > GENERATION_LIMIT) {
      generations.delete(generations.keys().next().value ?? selection.key)
      // The evicted key may still have a mounted reader holding its old member; a new base keeps it from coming back.
      baseGeneration = ++nextGeneration
    }
  }
  const refreshSignals = new WeakMap<object, Atom.Writable<number>>()
  const member = keyedByRequest((request: Request) => {
    const refreshSignal = Atom.make(0)
    const sourceAtom = options.query(request, `selection-${++nextSelectionId}`)
    const resultAtom = Atom.makeRefreshOnSignal(refreshSignal)(sourceAtom)
    refreshSignals.set(resultAtom, refreshSignal)
    return resultAtom
  })
  const memberAtom = (request: Request, key: string) =>
    member(request, JSON.stringify([generations.get(key) ?? baseGeneration, key]))

  const makeSelection = (request: Request, key: string): Selection<Request, Value, Error> => ({
    request,
    key,
    resultAtom: memberAtom(request, key),
  })
  const { selectionAtom, requestAtom } = createQuerySelectionState(options.key, makeSelection, leave)

  const resultAtom = Atom.keepAlive(
    Atom.readable(get => {
      const selection = get(selectionAtom)
      return selection === undefined ? AsyncResult.initial() : get(selection.resultAtom)
    }),
  )

  // The member is chosen when a reader first evaluates; a mounted reader keeps it, and an unselected key is never left.
  const reader = keyedByRequest((request: Request, key: string) => Atom.readable(get => get(memberAtom(request, key))))

  const refreshAtom = Atom.writable(
    get => get(resultAtom),
    context => {
      const selection = context.get(selectionAtom)
      const refreshSignal = selection === undefined ? undefined : refreshSignals.get(selection.resultAtom)
      if (refreshSignal !== undefined) context.set(refreshSignal, context.get(refreshSignal) + 1)
    },
  )

  const resetAtom = Atom.writable(
    get => get(requestAtom),
    context => {
      const selection = context.get(selectionAtom)
      if (selection !== undefined) leave(selection)
      context.set(selectionAtom, undefined)
    },
  )

  return {
    key: options.key,
    requestAtom,
    resultAtom,
    resultFor: request => reader(request, options.key(request)),
    refreshAtom,
    resetAtom,
    pin: registry => {
      const unmount = registry.mount(resultAtom)
      let pinned = true
      return () => {
        if (!pinned) return
        pinned = false
        unmount()
      }
    },
  }
}
