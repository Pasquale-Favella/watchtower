import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'

import { HarnessLaunchers } from '@watchtower/core/ports/harness-launchers'
import { HarnessSettingsStore } from '@watchtower/core/ports/harness-settings'
import { HarnessSetupEvents } from '@watchtower/core/ports/harness-setup-events'
import {
  HarnessSetupActivity,
  harnessSetupActivityLayer,
} from '@watchtower/infrastructure/agent-harnesses/harness-auth/activity'
import {
  type HarnessAuthOptions,
  HarnessAuthService,
  harnessAuthServiceLayer,
} from '@watchtower/infrastructure/agent-harnesses/harness-auth/service'
import { NodePlatformLive } from '@watchtower/infrastructure/platform/platform-live'
import type { HarnessAuthState } from '@watchtower/shared/schemas/harness-auth'
import type { AntigravityAuthMethod } from '@watchtower/shared/schemas/harness-driver-config'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { harnessSettingsMemoryLayer } from '../src/harness-settings-store.js'

let userData: string
beforeEach(async () => {
  userData = await mkdtemp(join(process.cwd(), '.harness-auth-'))
})
afterEach(async () => {
  await rm(userData, { recursive: true, force: true })
})

const launch = () => Effect.succeed({ command: 'fake', args: [], env: {} })
const request = () => Effect.succeed({})
const connect: NonNullable<HarnessAuthOptions['connect']> = () =>
  Effect.succeed({
    rpc: { request },
    initialized: { protocolVersion: 1, agentCapabilities: { auth: { logout: {} } } },
  })
const codeRedirect = 'https://antigravity.google/oauth-callback'
const codeAuthorization = {
  redirectUri: codeRedirect,
  state: 'current-login',
  authorizationUrl:
    'https://accounts.google.com/o/oauth2/auth?' +
    new URLSearchParams({
      redirect_uri: codeRedirect,
      state: 'current-login',
      response_type: 'code',
    }),
}

function fixture<A, E>(
  run: (
    waitFor: (phase: HarnessAuthState['phase']) => Effect.Effect<HarnessAuthState>,
  ) => Effect.Effect<A, E, HarnessAuthService | HarnessSetupActivity | HarnessSettingsStore>,
  options: Partial<HarnessAuthOptions> = {},
  method: AntigravityAuthMethod = 'oauth-personal',
) {
  const events: HarnessAuthState[] = []
  return Effect.runPromise(
    Effect.gen(function* () {
      const waiters = new Map<HarnessAuthState['phase'], Deferred.Deferred<HarnessAuthState>>()
      const waitFor = (phase: HarnessAuthState['phase']) =>
        Effect.gen(function* () {
          const published = events.find(state => state.phase === phase)
          if (published) return published
          const waiter = yield* Deferred.make<HarnessAuthState>()
          waiters.set(phase, waiter)
          return yield* Deferred.await(waiter)
        })
      const dependencies = Layer.mergeAll(
        NodePlatformLive,
        harnessSetupActivityLayer,
        Layer.succeed(HarnessLaunchers, { antigravity: launch, acpRegistry: launch }),
        harnessSettingsMemoryLayer(
          JSON.stringify({
            version: 2,
            automaticUpdateChecks: false,
            instances: {
              antigravity: { driver: 'antigravity', config: { authMethod: method } },
              localDemo: { driver: 'acp-registry', config: { source: 'local', commandPath: 'fake' } },
            },
          }),
        ),
        HarnessSetupEvents.fromCallbacks({
          onAuthChange: state => {
            events.push(state)
            const waiter = waiters.get(state.phase)
            if (waiter) Deferred.doneUnsafe(waiter, Effect.succeed(state))
          },
        }),
      )
      const layer = harnessAuthServiceLayer({ userData, connect, ...options }).pipe(Layer.provideMerge(dependencies))
      const result = yield* run(waitFor).pipe(Effect.provide(layer))
      return { result, events }
    }).pipe(Effect.timeout('5 seconds')),
  )
}

describe('Harness sign-in service', () => {
  it('stops sessions, opens personal sign-in, accepts a pasted code and verifies', async () => {
    const observed: string[] = []
    const loginWithCode: NonNullable<HarnessAuthOptions['loginWithCode']> = (_, onAuthorization, code) =>
      Effect.gen(function* () {
        observed.push('login')
        yield* onAuthorization(codeAuthorization)
        observed.push(yield* code)
      })
    const { events, result } = await fixture(
      waitFor =>
        Effect.scoped(
          Effect.gen(function* () {
            const service = yield* HarnessAuthService
            const activity = yield* HarnessSetupActivity
            yield* activity.trackSession(
              'antigravity',
              Effect.sync(() => {
                observed.push('stop')
              }),
            )
            const initial = yield* service.start({ instanceId: 'antigravity' })
            expect(initial.phase).toBe('starting')
            const waiting = yield* waitFor('waiting')
            expect(waiting.interaction).toMatchObject({
              type: 'browser',
              requiresConsent: true,
              acceptsCallback: false,
            })
            const answered = yield* service.respond({
              instanceId: waiting.instanceId,
              flowId: waiting.flowId!,
              interactionId: waiting.interaction!.id,
              response: { type: 'browser', action: 'accept' },
            })
            expect(answered.interaction).toMatchObject({
              type: 'credentials',
              fields: [{ name: 'code', secret: true }],
            })
            const respond = (code: string) =>
              service.respond({
                instanceId: waiting.instanceId,
                flowId: waiting.flowId!,
                interactionId: answered.interaction!.id,
                response: { type: 'credentials', values: { code } },
              })
            expect(yield* Effect.result(respond('bad\ninput'))).toMatchObject({
              _tag: 'Failure',
              failure: { code: 'invalid-response' },
            })
            yield* respond('one-time-secret')
            return yield* waitFor('succeeded')
          }),
        ),
      { loginWithCode },
    )
    expect(observed).toEqual(['stop', 'login', 'one-time-secret'])
    expect(events.map(state => state.phase)).toEqual(['starting', 'waiting', 'waiting', 'verifying', 'succeeded'])
    expect(result).toMatchObject({ phase: 'succeeded', interaction: null })
    expect(JSON.stringify(events)).not.toContain('one-time-secret')
  })

  it('forwards only the accepted loopback callback for this flow', async () => {
    const redirectUri = 'http://127.0.0.1:39123/'
    const authorizationUrl =
      'https://accounts.google.com/o/oauth2/v2/auth?' +
      new URLSearchParams({
        redirect_uri: redirectUri,
        state: 'current-login',
        response_type: 'code',
      })
    const forwarded: string[] = []
    const { result } = await fixture(
      waitFor =>
        Effect.gen(function* () {
          const auth = yield* HarnessAuthService
          yield* auth.start({ instanceId: 'antigravity' })
          const waiting = yield* waitFor('waiting')
          const callback = (callbackUrl: string) =>
            auth.complete({
              instanceId: waiting.instanceId,
              flowId: waiting.flowId!,
              callbackUrl,
            })
          const valid = redirectUri + '?state=current-login&code=secret'
          expect(yield* Effect.result(callback(valid))).toMatchObject({
            _tag: 'Failure',
            failure: { code: 'callback-rejected' },
          })
          yield* auth.respond({
            instanceId: waiting.instanceId,
            flowId: waiting.flowId!,
            interactionId: waiting.interaction!.id,
            response: { type: 'browser', action: 'accept' },
          })
          expect(yield* Effect.result(callback(valid.replace('39123', '39124')))).toMatchObject({
            _tag: 'Failure',
            failure: { code: 'callback-rejected' },
          })
          yield* callback(valid)
          return yield* waitFor('succeeded')
        }),
      {
        connect: (_, onAuthorization) =>
          Effect.gen(function* () {
            const done = yield* Deferred.make()
            if (onAuthorization) yield* onAuthorization({ authorizationUrl, redirectUri, state: 'current-login' })
            return {
              rpc: {
                request: () =>
                  Effect.gen(function* () {
                    if (!forwarded.length) {
                      yield* Effect.repeat(Effect.sleep('5 millis'), { while: () => !forwarded.length })
                    }
                    yield* Deferred.succeed(done, undefined)
                    return {}
                  }),
              },
              initialized: { protocolVersion: 1 },
            }
          }),
        forwardCallback: callback =>
          Effect.sync(() => {
            forwarded.push(callback.href)
            return true
          }),
      },
      'oauth-business',
    )
    expect(forwarded).toEqual([redirectUri + '?state=current-login&code=secret'])
    expect(result.phase).toBe('succeeded')
  })

  it('signs Gemini Enterprise in with a method the CLI advertises', async () => {
    const signInWith = async (phase: HarnessAuthState['phase'], ...offered: string[]) => {
      const used: unknown[] = []
      await fixture(
        waitFor =>
          Effect.gen(function* () {
            yield* (yield* HarnessAuthService).start({ instanceId: 'antigravity' })
            return yield* waitFor(phase)
          }),
        {
          connect: () =>
            Effect.succeed({
              initialized: { protocolVersion: 1, authMethods: offered.map(id => ({ id })) },
              rpc: {
                request: (_, params) =>
                  Effect.sync(() => {
                    used.push(params)
                    return {}
                  }),
              },
            }),
        },
        'oauth-business',
      )
      return used
    }
    expect(await signInWith('succeeded', 'oauth-personal', 'oauth-business')).toEqual([{ methodId: 'oauth-business' }])
    expect(await signInWith('succeeded', 'oauth-personal', 'gemini-api-key')).toEqual([{ methodId: 'oauth-personal' }])
    expect(await signInWith('succeeded')).toEqual([{ methodId: 'oauth-business' }])
    expect(await signInWith('failed', 'gemini-api-key')).toEqual([])
  })

  it('verifies Connect via initialization and stops the instance again before ACP logout', async () => {
    const actions: string[] = []
    const { result } = await fixture(
      waitFor =>
        Effect.gen(function* () {
          const service = yield* HarnessAuthService
          yield* service.start({ instanceId: 'antigravity' })
          yield* waitFor('succeeded')
          return yield* service.logout('antigravity')
        }),
      {
        withInstanceStopped: (_, effect) =>
          Effect.sync(() => {
            actions.push('stop')
          }).pipe(Effect.andThen(effect)),
        connect: () =>
          Effect.sync(() => {
            actions.push('initialize')
            return {
              initialized: { protocolVersion: 1, agentCapabilities: { auth: { logout: {} } } },
              rpc: {
                request: method =>
                  Effect.sync(() => {
                    actions.push(method)
                    return {}
                  }),
              },
            }
          }),
      },
      'gemini-api-key',
    )
    expect(actions).toEqual(['stop', 'initialize', 'stop', 'initialize', 'logout'])
    expect(result).toMatchObject({ phase: 'idle', accountPending: false })
  })

  it('marks the account pending until the agent was asked again, also when a sign-out follows a sign-in', async () => {
    const asked: Deferred.Deferred<boolean>[] = []
    const { events } = await fixture(
      waitFor =>
        Effect.gen(function* () {
          const service = yield* HarnessAuthService
          const pending = Effect.map(service.state('antigravity'), state => state.accountPending)
          yield* service.start({ instanceId: 'antigravity' })
          expect((yield* waitFor('succeeded')).accountPending).toBe(true)
          expect((yield* service.logout('antigravity')).accountPending).toBe(true)
          yield* Effect.yieldNow
          expect(asked).toHaveLength(2)
          yield* Deferred.succeed(asked[0]!, true)
          yield* Effect.yieldNow
          expect(yield* pending).toBe(true)
          yield* Deferred.succeed(asked[1]!, true)
          yield* Effect.yieldNow
          expect(yield* pending).toBe(false)
        }),
      {
        onChanged: () =>
          Effect.gen(function* () {
            const answer = yield* Deferred.make<boolean>()
            asked.push(answer)
            yield* Deferred.await(answer)
          }),
      },
      'gemini-api-key',
    )
    expect(events.at(-1)).toMatchObject({ phase: 'idle', accountPending: false })
  })

  it('cancels an active sign-in and rejects stale responses', async () => {
    const { result } = await fixture(
      waitFor =>
        Effect.gen(function* () {
          const service = yield* HarnessAuthService
          const starting = yield* service.start({ instanceId: 'antigravity' })
          yield* waitFor('waiting')
          const input = { instanceId: starting.instanceId, flowId: starting.flowId! }
          const result = yield* service.cancel(input)
          expect(yield* Effect.result(service.cancel(input))).toMatchObject({
            _tag: 'Failure',
            failure: { code: 'unknown-flow' },
          })
          return result
        }),
      { loginWithCode: (_, onAuthorization) => onAuthorization(codeAuthorization).pipe(Effect.andThen(Effect.never)) },
    )
    expect(result).toMatchObject({ phase: 'cancelled', interaction: null })
  })

  it('discovers ACP methods on start, never on a state read, and keeps them across unrelated edits', async () => {
    const rpc = vi.fn(request)
    let spawned = 0
    const { result } = await fixture(
      waitFor =>
        Effect.gen(function* () {
          const service = yield* HarnessAuthService
          const store = yield* HarnessSettingsStore
          expect((yield* service.state('localDemo')).methods).toEqual([])
          expect(spawned).toBe(0)
          yield* service.start({ instanceId: 'localDemo' })
          expect(yield* waitFor('failed')).toMatchObject({ message: expect.stringContaining('DEMO_KEY') })
          expect(spawned).toBe(1)
          // A new settings object with the same runtime key keeps the cache.
          yield* store.apply({
            _tag: 'set-identity',
            instanceId: 'localDemo',
            displayName: 'Renamed',
            accentColor: null,
          })
          const state = yield* service.state('localDemo')
          expect(state.methods.map(method => method.id)).toEqual(['environment', 'terminal', 'agent'])
          expect(spawned).toBe(1)
          const start = (methodId: string) => service.start({ instanceId: 'localDemo', methodId })
          expect(yield* Effect.result(start('environment'))).toMatchObject({
            _tag: 'Failure',
            failure: { message: expect.stringContaining('DEMO_KEY') },
          })
          expect(yield* Effect.result(start('terminal'))).toMatchObject({
            _tag: 'Failure',
            failure: { message: 'Terminal sign-in is unsupported in this build.' },
          })
          yield* start('agent')
          return yield* waitFor('succeeded')
        }),
      {
        connect: () =>
          Effect.sync(() => {
            spawned += 1
          }).pipe(
            Effect.as({
              rpc: { request: rpc },
              initialized: {
                protocolVersion: 1,
                authMethods: [
                  { id: 'environment', type: 'env_var', vars: [{ name: 'DEMO_KEY' }] },
                  { id: 'terminal', type: 'terminal' },
                  { id: 'agent', type: 'agent' },
                ],
              },
            }),
          ),
      },
    )
    expect(rpc).toHaveBeenCalledExactlyOnceWith('authenticate', { methodId: 'agent' })
    expect(result).toMatchObject({ phase: 'succeeded', methodId: 'agent' })
  })
})
