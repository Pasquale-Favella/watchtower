import * as Cause from 'effect/Cause'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Atom from 'effect/reactivity/Atom'
import type * as AtomRegistry from 'effect/reactivity/AtomRegistry'

/**
 * A shared `mutation` atom makes concurrent runs interrupt each other, and a `concurrent` function atom gives them all
 * one joined result. A private atom per run keeps each command's own result.
 */
export function runIsolatedCommand<Arg, Success, Failure>(
  registry: AtomRegistry.AtomRegistry,
  create: () => Atom.AtomResultFn<Arg, Success, Failure>,
  arg: Arg,
): Promise<Success> {
  const atom = create()
  return new Promise<Success>((resolve, reject) => {
    // Subscribing mounts the atom. It starts Initial, so only a settled state after the write below is the result.
    const stop = registry.subscribe(
      atom,
      result => {
        if (AsyncResult.isInitial(result) || result.waiting) return
        queueMicrotask(stop)
        if (AsyncResult.isSuccess(result)) resolve(result.value)
        else reject(Cause.squash(result.cause))
      },
      { immediate: true },
    )
    registry.set(atom, arg)
  })
}

export interface IsolatedCommand<Arg, Success> {
  /** A command's `pending` is `inFlight > 0`. */
  readonly inFlightAtom: Atom.Atom<number>
  readonly run: (registry: AtomRegistry.AtomRegistry, arg: Arg) => Promise<Success>
}

/** Define it at module level next to its hook; the in-flight count lives in each window's registry. */
export function isolatedCommand<Arg, Success, Failure>(
  create: () => Atom.AtomResultFn<Arg, Success, Failure>,
): IsolatedCommand<Arg, Success> {
  const inFlightAtom = Atom.keepAlive(Atom.make(0))
  return {
    inFlightAtom,
    run: (registry, arg) => {
      registry.update(inFlightAtom, count => count + 1)
      return runIsolatedCommand(registry, create, arg).finally(() => {
        registry.update(inFlightAtom, count => count - 1)
      })
    },
  }
}
