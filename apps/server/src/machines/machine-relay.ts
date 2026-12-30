import type { RpcMessagePort } from '@watchtower/shared/rpc/port-protocol'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'

/** Passes frames both ways, unread, until either side closes. */
export const relay = Effect.fn('MachineRelay.run')(function* (near: RpcMessagePort, far: RpcMessagePort) {
  const closed = yield* Deferred.make<undefined>()
  const finish = () => Deferred.doneUnsafe(closed, Exit.succeed(undefined))
  const forward = (from: RpcMessagePort, to: RpcMessagePort) =>
    Effect.gen(function* () {
      const send = (frame: unknown) => to.send(String(frame)).pipe(Effect.catch(() => Effect.sync(finish)))
      yield* Effect.acquireRelease(from.subscribeClose(finish), stop => Effect.sync(stop))
      // Both transports pause their peer through `offer`, so a slow side is never flooded.
      yield* Effect.acquireRelease(
        from.subscribe(() => undefined, send),
        stop => Effect.sync(stop),
      )
    })
  yield* forward(near, far)
  yield* forward(far, near)
  yield* Deferred.await(closed)
  yield* near.close()
  yield* far.close()
}, Effect.scoped)
