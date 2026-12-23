import { HarnessAuthRpcError, harnessAuthRpcMessages } from '@watchtower/shared/rpc/harness-auth'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import type * as Scope from 'effect/Scope'

interface Session {
  readonly instanceId: string
  readonly stop: Effect.Effect<void, unknown>
}

export class HarnessSetupActivity extends Context.Service<
  HarnessSetupActivity,
  {
    readonly trackSession: (
      instanceId: string,
      stop: Effect.Effect<void, unknown>,
    ) => Effect.Effect<void, HarnessAuthRpcError, Scope.Scope>
    readonly stopSessions: (instanceId: string) => Effect.Effect<void, HarnessAuthRpcError>
    readonly acquireAuth: (instanceId: string) => (() => void) | undefined
  }
>()('watchtower/infrastructure/HarnessSetupActivity') {}

export const harnessSetupActivityLayer = Layer.sync(HarnessSetupActivity, () => {
  const sessions = new Set<Session>()
  const auth = new Set<string>()
  return HarnessSetupActivity.of({
    trackSession: (instanceId, stop) =>
      Effect.acquireRelease(
        Effect.suspend(() => {
          if (auth.has(instanceId)) {
            return Effect.fail(
              new HarnessAuthRpcError({
                code: 'busy',
                message: 'This provider is being set up. Try again when setup finishes.',
              }),
            )
          }
          const session = { instanceId, stop }
          sessions.add(session)
          return Effect.succeed(session)
        }),
        session =>
          Effect.sync(() => {
            sessions.delete(session)
          }),
      ).pipe(Effect.asVoid),
    stopSessions: instanceId =>
      Effect.suspend(() =>
        Effect.forEach(
          [...sessions].filter(session => session.instanceId === instanceId),
          session =>
            session.stop.pipe(
              Effect.mapError(
                () =>
                  new HarnessAuthRpcError({
                    code: 'busy',
                    message: harnessAuthRpcMessages.busy,
                  }),
              ),
            ),
          { concurrency: 'unbounded', discard: true },
        ),
      ),
    acquireAuth: instanceId => {
      if (auth.has(instanceId)) return undefined
      auth.add(instanceId)
      return () => {
        auth.delete(instanceId)
      }
    },
  })
})

export const withRelease = <A, E, R>(release: () => void, effect: Effect.Effect<A, E, R>) =>
  Effect.ensuring(effect, Effect.sync(release))
