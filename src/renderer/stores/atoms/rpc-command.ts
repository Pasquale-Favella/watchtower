import * as Cause from 'effect/Cause'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import type * as Atom from 'effect/reactivity/Atom'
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
