import * as Cause from 'effect/Cause'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Atom from 'effect/reactivity/Atom'
import type * as AtomRegistry from 'effect/reactivity/AtomRegistry'

/**
 * Runs one command on a fresh, single-use atom and resolves with that run's own result.
 *
 * A command atom holds one result for every run on it: runs through a shared `mutation` atom interrupt each other,
 * and concurrent runs of a `concurrent` function atom all read the same joined result. Two commands in flight at once
 * (two Harnesses updating, a picker write beside a Settings write) would then resolve with each other's result. A
 * private atom per run keeps them apart.
 */
export function runIsolatedCommand<Arg, Success, Failure>(
  registry: AtomRegistry.AtomRegistry,
  create: () => Atom.AtomResultFn<Arg, Success, Failure>,
  arg: Arg,
): Promise<Success> {
  const atom = create()
  return new Promise<Success>((resolve, reject) => {
    // Subscribing mounts the atom for the length of the run. It starts Initial, so only the settled state after the
    // write below is taken as the result.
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
  /** How many runs are in flight in a registry; a command's `pending` is `inFlight > 0`. */
  readonly inFlightAtom: Atom.Atom<number>
  readonly run: (registry: AtomRegistry.AtomRegistry, arg: Arg) => Promise<Success>
}

/**
 * A command whose every run goes through `runIsolatedCommand`, with an in-flight count a hook reads for its pending
 * state. Define it at module level next to the hook; the count lives in each window's registry.
 */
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
