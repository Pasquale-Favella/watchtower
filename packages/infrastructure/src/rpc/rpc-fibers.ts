import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import type * as Fiber from 'effect/Fiber'
import * as FiberSet from 'effect/FiberSet'
import * as Layer from 'effect/Layer'

/** A disconnect interrupts only its own fiber; quit interrupts all of them and waits. */
export class RendererRpcFibers extends Context.Service<
  RendererRpcFibers,
  {
    readonly serve: <R>(server: Effect.Effect<never, never, R>) => Effect.Effect<Fiber.Fiber<never>, never, R>
    readonly interruptAll: Effect.Effect<void>
    readonly size: Effect.Effect<number>
  }
>()('watchtower/main/RendererRpcFibers') {
  static readonly layer: Layer.Layer<RendererRpcFibers> = Layer.effect(
    RendererRpcFibers,
    Effect.gen(function* () {
      const fibers = yield* FiberSet.make<never, never>()
      return RendererRpcFibers.of({
        serve: server => FiberSet.run(fibers, server),
        interruptAll: FiberSet.clear(fibers),
        size: FiberSet.size(fibers),
      })
    }),
  )
}
