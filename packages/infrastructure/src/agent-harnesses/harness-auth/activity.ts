import { HarnessAuthRpcError, harnessAuthRpcMessages } from '@watchtower/shared/rpc/harness-auth'
import type { HarnessDriver } from '@watchtower/shared/schemas/harness-drivers'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import type * as Scope from 'effect/Scope'

interface Session {
  readonly instanceId: string
  readonly driver: HarnessDriver
  readonly stop: Effect.Effect<void, unknown>
}

/** Coordinates native sessions, sign-in and runtime maintenance in the main isolate. */
export class HarnessSetupActivity extends Context.Service<
  HarnessSetupActivity,
  {
    readonly trackSession: (
      instanceId: string,
      driver: HarnessDriver,
      stop: Effect.Effect<void, unknown>,
    ) => Effect.Effect<void, HarnessAuthRpcError, Scope.Scope>
    readonly stopSessions: (instanceId: string) => Effect.Effect<void, HarnessAuthRpcError>
    readonly acquireAuth: (instanceId: string, driver: HarnessDriver) => (() => void) | undefined
    readonly acquireMaintenance: () => (() => void) | undefined
  }
>()('watchtower/infrastructure/HarnessSetupActivity') {}

export const harnessSetupActivityLayer = Layer.sync(HarnessSetupActivity, () => {
  const sessions = new Set<Session>()
  const auth = new Map<string, HarnessDriver>()
  let maintenance = false
  return HarnessSetupActivity.of({
    trackSession: (instanceId, driver, stop) =>
      Effect.acquireRelease(
        Effect.suspend(() => {
          if (auth.has(instanceId) || (maintenance && driver === 'antigravity')) {
            return Effect.fail(
              new HarnessAuthRpcError({
                code: 'busy',
                message: 'This provider is being set up. Try again when setup finishes.',
              }),
            )
          }
          const session = { instanceId, driver, stop }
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
    acquireAuth: (instanceId, driver) => {
      if ((maintenance && driver === 'antigravity') || auth.has(instanceId)) return undefined
      auth.set(instanceId, driver)
      return () => {
        auth.delete(instanceId)
      }
    },
    acquireMaintenance: () => {
      if (
        maintenance ||
        [...auth.values()].includes('antigravity') ||
        [...sessions].some(session => session.driver === 'antigravity')
      )
        return undefined
      maintenance = true
      return () => {
        maintenance = false
      }
    },
  })
})

export const withRelease = <A, E, R>(release: () => void, effect: Effect.Effect<A, E, R>) =>
  Effect.ensuring(effect, Effect.sync(release))
