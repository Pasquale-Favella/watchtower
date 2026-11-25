import { randomUUID } from 'node:crypto'

import * as Cause from 'effect/Cause'
import * as Context from 'effect/Context'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Fiber from 'effect/Fiber'
import * as Layer from 'effect/Layer'
import { ChildProcessSpawner } from 'effect/process'
import type * as Scope from 'effect/Scope'

import { type HarnessLaunch, type HarnessLauncherInput, HarnessLaunchers } from '@/core/ports/harness-launchers.js'
import { HarnessSettingsStore } from '@/core/ports/harness-settings.js'
import { HarnessSetupEvents } from '@/core/ports/harness-setup-events.js'
import { antigravityAuthConfig } from '@/infrastructure/agent-harnesses/antigravity/launcher.js'
import {
  type AntigravityAuthorization,
  antigravityLoginResponse,
  antigravityLoopbackResponse,
  forwardAntigravityCallback,
} from '@/infrastructure/agent-harnesses/antigravity/oauth.js'
import type { HarnessAuthRpcError } from '@/shared/rpc/harness-auth.js'
import {
  type HarnessAuthCancelInput,
  type HarnessAuthCompleteInput,
  type HarnessAuthInteraction,
  type HarnessAuthMethod,
  type HarnessAuthRespondInput,
  type HarnessAuthStartInput,
  type HarnessAuthState,
  idleHarnessAuthState,
} from '@/shared/schemas/harness-auth.js'
import type { AntigravityAuthMethod } from '@/shared/schemas/harness-driver-config.js'

import { HarnessSetupActivity, withRelease } from './activity.js'
import {
  authError,
  codeLogin,
  type OnAuthorization,
  prepareSetupLaunch,
  type RegistryAuthMethod,
  registryAuthMethods,
  setupPeer,
} from './setup-peer.js'

type AuthResult = Effect.Effect<HarnessAuthState, HarnessAuthRpcError>
type Driver = 'antigravity' | 'acp-registry'
type ProcessRequirements = Scope.Scope | ChildProcessSpawner.ChildProcessSpawner

export interface HarnessAuthOptions {
  readonly userData: string
  /** Stops this instance's native sessions and excludes new ones until the effect finishes. */
  readonly withInstanceStopped?: <A, E, R>(
    instanceId: string,
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | HarnessAuthRpcError, R>
  readonly onChanged?: (instanceId: string) => Effect.Effect<void>
  readonly browserExecutable?: string
  readonly connect?: typeof setupPeer
  readonly loginWithCode?: (
    launch: HarnessLaunch,
    onAuthorization: OnAuthorization,
    code: Effect.Effect<string>,
  ) => Effect.Effect<void, HarnessAuthRpcError, ChildProcessSpawner.ChildProcessSpawner>
  readonly forwardCallback?: typeof forwardAntigravityCallback
}

export class HarnessAuthService extends Context.Service<
  HarnessAuthService,
  {
    readonly state: (instanceId: string) => AuthResult
    readonly start: (input: HarnessAuthStartInput) => AuthResult
    readonly respond: (input: HarnessAuthRespondInput) => AuthResult
    readonly complete: (input: HarnessAuthCompleteInput) => AuthResult
    readonly cancel: (input: HarnessAuthCancelInput) => AuthResult
    readonly logout: (instanceId: string) => AuthResult
  }
>()('watchtower/infrastructure/HarnessAuthService') {}

const methods: Record<AntigravityAuthMethod, HarnessAuthMethod> = {
  'oauth-personal': { id: 'oauth-personal', label: 'Google account', description: null, interaction: 'browser' },
  'oauth-business': { id: 'oauth-business', label: 'Gemini Enterprise', description: null, interaction: 'browser' },
  'gemini-api-key': { id: 'gemini-api-key', label: 'Gemini API key', description: null, interaction: 'credentials' },
  'agent-platform': { id: 'agent-platform', label: 'Agent Platform', description: null, interaction: 'credentials' },
}

function registryGuidance(method: RegistryAuthMethod): string {
  if (method.type === 'terminal') return 'Terminal sign-in is unsupported in this build.'
  return method.variables.length
    ? `Set ${method.variables.join(', ')} in this provider’s environment settings.`.slice(0, 512)
    : 'Set the required variables in this provider’s environment settings.'
}

function registryMethod(method: RegistryAuthMethod, index: number): HarnessAuthMethod {
  const label =
    method.type === 'agent' ? 'Agent sign-in' : method.type === 'env_var' ? 'Environment variables' : 'Terminal'
  return {
    id: method.id,
    label: index > 0 ? `${label} (${index + 1})` : label,
    description: method.type === 'agent' ? null : registryGuidance(method),
    interaction: method.type === 'env_var' ? 'credentials' : 'browser',
  }
}

interface Flow {
  readonly id: string
  readonly instanceId: string
  readonly methodId: string | undefined
  readonly code: Deferred.Deferred<string>
  authorization?: AntigravityAuthorization
  authorizationKind?: 'code' | 'loopback'
  responding?: boolean
  fiber?: Fiber.Fiber<void>
}

export function harnessAuthServiceLayer(options: HarnessAuthOptions) {
  return Layer.effect(
    HarnessAuthService,
    Effect.gen(function* () {
      const store = yield* HarnessSettingsStore
      const launchers = yield* HarnessLaunchers
      const events = yield* HarnessSetupEvents
      const activity = yield* HarnessSetupActivity
      const scope = yield* Effect.scope
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const connect = options.connect ?? setupPeer
      const loginWithCode = options.loginWithCode ?? codeLogin
      const withInstanceStopped: NonNullable<HarnessAuthOptions['withInstanceStopped']> =
        options.withInstanceStopped ??
        ((instanceId, effect) => activity.stopSessions(instanceId).pipe(Effect.andThen(effect)))
      const states = new Map<string, HarnessAuthState>()
      const flows = new Map<string, Flow>()
      const discovered = new Map<
        string,
        { instance: HarnessLauncherInput['instance']; methods: readonly RegistryAuthMethod[] }
      >()

      const snapshot = (instanceId: string) => states.get(instanceId) ?? idleHarnessAuthState(instanceId)
      const publish = Effect.fn('HarnessAuth.publish')(function* (id: string, patch: Partial<HarnessAuthState>) {
        const state = { ...snapshot(id), ...patch }
        states.set(id, state)
        yield* events.publishAuth(state)
        return state
      })
      const instance = Effect.fn('HarnessAuth.instance')(function* (instanceId: string) {
        const entries = yield* store.instances
        const entry = entries.find(item => item.instanceId === instanceId)
        if (!entry) return yield* authError('unknown-instance')
        return entry.instance
      })
      const resolve = Effect.fn('HarnessAuth.resolve')(function* (
        instanceId: string,
        configured: HarnessLauncherInput['instance'],
      ) {
        const [environment, secrets] = yield* Effect.all(
          [store.resolvedEnvironment(instanceId), store.resolvedSecretConfig(instanceId)],
          { concurrency: 'unbounded' },
        ).pipe(
          Effect.mapError(error =>
            authError(error.code === 'encryption-unavailable' ? 'encryption-unavailable' : 'sign-in-failed'),
          ),
        )
        const input = { instanceId, instance: configured, environment, secrets }
        const launcher = configured.driver === 'antigravity' ? launchers.antigravity : launchers.acpRegistry
        return yield* launcher(input).pipe(Effect.mapError(error => authError('sign-in-failed', error.message)))
      })
      const verify = (id: string) =>
        publish(id, { phase: 'verifying', interaction: null, message: 'Checking sign-in.' })

      const discover = Effect.fn('HarnessAuth.discover')(
        function* (instanceId: string, configured: HarnessLauncherInput['instance']) {
          const cached = discovered.get(instanceId)
          if (cached?.instance === configured) return cached.methods
          const launch = yield* resolve(instanceId, configured)
          const peer = yield* connect(launch)
          const advertised = registryAuthMethods(peer.initialized)
          discovered.set(instanceId, { instance: configured, methods: advertised })
          return advertised
        },
        Effect.scoped,
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.timeoutOrElse({ duration: '15 seconds', orElse: () => Effect.fail(authError('sign-in-failed')) }),
      )

      const waitForAuthorization = (flow: Flow, kind: 'code' | 'loopback') =>
        Effect.fn('HarnessAuth.waitForAuthorization')(function* (authorization: AntigravityAuthorization) {
          if (flow.authorization) return
          flow.authorization = authorization
          flow.authorizationKind = kind
          yield* publish(flow.instanceId, {
            phase: 'waiting',
            message: 'Open Google sign-in to continue.',
            interaction: {
              type: 'browser',
              id: randomUUID(),
              url: authorization.authorizationUrl,
              requiresConsent: true,
              acceptsCallback: kind === 'loopback',
            },
          })
        })

      const signInAntigravity = Effect.fn('HarnessAuth.signInAntigravity')(function* (
        flow: Flow,
        configured: HarnessLauncherInput['instance'],
      ): Effect.fn.Return<void, HarnessAuthRpcError, ProcessRequirements> {
        const resolution = yield* resolve(flow.instanceId, configured)
        const launch = yield* prepareSetupLaunch(options.userData, resolution)
        if (flow.methodId === 'oauth-personal') {
          yield* loginWithCode(launch, waitForAuthorization(flow, 'code'), Deferred.await(flow.code))
          if (!(yield* Deferred.isDone(flow.code))) return yield* authError('sign-in-failed')
          yield* connect(launch)
          return
        }
        if (flow.methodId === 'oauth-business') {
          const { rpc, initialized } = yield* connect(
            launch,
            waitForAuthorization(flow, 'loopback'),
            options.browserExecutable,
          )
          yield* rpc
            .request(initialized.info ? 'auth/login' : 'authenticate', { methodId: flow.methodId })
            .pipe(Effect.mapError(() => authError('sign-in-failed')))
        }
        yield* verify(flow.instanceId)
        if (flow.methodId === 'oauth-business') return
        yield* connect(launch)
      })

      const signInRegistry = Effect.fn('HarnessAuth.signInRegistry')(function* (
        flow: Flow,
        configured: HarnessLauncherInput['instance'],
      ): Effect.fn.Return<void, HarnessAuthRpcError, ProcessRequirements> {
        const launch = yield* resolve(flow.instanceId, configured)
        const { rpc, initialized } = yield* connect(launch)
        const advertised = registryAuthMethods(initialized)
        discovered.set(flow.instanceId, { instance: configured, methods: advertised })
        const method = flow.methodId ? advertised.find(item => item.id === flow.methodId) : advertised[0]
        if (!method) return yield* authError('not-supported')
        yield* publish(flow.instanceId, { methods: advertised.map(registryMethod), methodId: method.id })
        if (method.type !== 'agent') return yield* authError('not-supported', registryGuidance(method))
        yield* verify(flow.instanceId)
        yield* rpc
          .request(initialized.info ? 'auth/login' : 'authenticate', { methodId: method.id })
          .pipe(Effect.mapError(() => authError('sign-in-failed')))
      })

      const strategies = {
        antigravity: signInAntigravity,
        'acp-registry': signInRegistry,
      } satisfies Record<Driver, typeof signInAntigravity>

      const active = Effect.fn('HarnessAuth.active')(function* (id: string, flowId: string) {
        const flow = flows.get(id)
        if (flow?.id !== flowId || !flow.fiber) return yield* authError('unknown-flow')
        return { flow, fiber: flow.fiber }
      })

      return HarnessAuthService.of({
        state: Effect.fn('HarnessAuth.state')(function* (id) {
          const configured = yield* instance(id)
          const existing = snapshot(id)
          if (flows.has(id)) return existing
          if (configured.driver === 'antigravity') {
            const method = antigravityAuthConfig({
              instanceId: id,
              instance: configured,
              environment: {},
              secrets: {},
            }).method
            return {
              ...existing,
              methods: [methods[method]],
              signedIn: existing.methodId === method && existing.signedIn,
            }
          }
          if (
            configured.driver !== 'acp-registry' ||
            (discovered.has(id) && discovered.get(id)?.instance === configured)
          ) {
            const cached = discovered.get(id)
            return cached ? { ...existing, methods: cached.methods.map(registryMethod) } : existing
          }
          const advertised = yield* discover(id, configured).pipe(Effect.orElseSucceed(() => []))
          if (flows.has(id)) return snapshot(id)
          return { ...snapshot(id), methods: advertised.map(registryMethod) }
        }),
        start: Effect.fn('HarnessAuth.start')(function* ({ instanceId, methodId }) {
          const configured = yield* instance(instanceId)
          const { driver } = configured
          if (driver !== 'antigravity' && driver !== 'acp-registry') return yield* authError('not-supported')
          const release = activity.acquireAuth(instanceId, driver)
          if (!release) return yield* authError('busy')
          return yield* Effect.gen(function* () {
            let choices: readonly HarnessAuthMethod[]
            if (driver === 'antigravity') {
              const method = antigravityAuthConfig({
                instanceId,
                instance: configured,
                environment: {},
                secrets: {},
              }).method
              if (methodId && methodId !== method) return yield* authError('not-supported')
              methodId = method
              choices = [methods[method]]
            } else {
              const cached = discovered.get(instanceId)
              const advertised = cached?.instance === configured ? cached.methods : []
              choices = advertised.map(registryMethod)
              methodId ??= configured.config?.authMethodId
              const selected = methodId ? advertised.find(item => item.id === methodId) : advertised[0]
              if (selected && selected.type !== 'agent')
                return yield* authError('not-supported', registryGuidance(selected))
              methodId ??= selected?.id
            }
            const method = methodId
            const flow: Flow = { id: randomUUID(), instanceId, methodId: method, code: yield* Deferred.make<string>() }
            flows.set(instanceId, flow)
            const prior = snapshot(instanceId)
            const initial = yield* publish(instanceId, {
              phase: 'starting',
              flowId: flow.id,
              methodId: method ?? null,
              methods: choices,
              interaction: null,
              account: null,
              signedIn: prior.methodId === method && prior.signedIn,
              message: 'Starting sign-in.',
            })
            flow.fiber = yield* withInstanceStopped(instanceId, strategies[driver](flow, configured)).pipe(
              Effect.scoped,
              Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
              Effect.timeoutOrElse({
                duration: '300 seconds',
                orElse: () => Effect.fail(authError('sign-in-failed', 'Sign-in expired. Start again.')),
              }),
              Effect.onExit(exit =>
                Effect.gen(function* () {
                  flows.delete(instanceId)
                  release()
                  if (exit._tag === 'Success') {
                    yield* publish(instanceId, {
                      phase: 'succeeded',
                      signedIn: true,
                      message: 'Signed in.',
                      interaction: null,
                    })
                    yield* options.onChanged?.(instanceId) ?? Effect.void
                  } else if (Cause.hasInterruptsOnly(exit.cause)) {
                    yield* publish(instanceId, { phase: 'cancelled', message: 'Sign-in cancelled.', interaction: null })
                  } else {
                    const failure = Cause.findErrorOption(exit.cause)
                    const message =
                      failure._tag === 'Some' ? failure.value.message : authError('sign-in-failed').message
                    yield* publish(instanceId, { phase: 'failed', message, interaction: null })
                  }
                }),
              ),
              Effect.ignore,
              Effect.forkIn(scope, { uninterruptible: false }),
            )
            return initial
          }).pipe(
            Effect.onExit(exit =>
              Effect.sync(() => {
                if (exit._tag === 'Failure') release()
              }),
            ),
          )
        }, Effect.uninterruptible),
        respond: Effect.fn('HarnessAuth.respond')(function* ({ instanceId, flowId, interactionId, response }) {
          const { flow, fiber } = yield* active(instanceId, flowId)
          const interaction = snapshot(instanceId).interaction
          if (!interaction || interaction.id !== interactionId || interaction.type !== response.type || flow.responding)
            return yield* authError('invalid-response')
          if (response.type === 'browser' && interaction.type === 'browser') {
            if (response.action === 'decline') {
              yield* Fiber.interrupt(fiber)
              return snapshot(instanceId)
            }
            if (!interaction.requiresConsent) return snapshot(instanceId)
            const next: HarnessAuthInteraction =
              flow.authorizationKind === 'code'
                ? {
                    type: 'credentials',
                    id: randomUUID(),
                    fields: [{ name: 'code', label: 'Google sign-in code or callback URL', secret: true }],
                  }
                : { ...interaction, requiresConsent: false }
            return yield* publish(instanceId, { interaction: next, message: 'Finish signing in with Google.' })
          }
          if (response.type !== 'credentials' || !flow.authorization || flow.authorizationKind !== 'code')
            return yield* authError('invalid-response')
          const code = antigravityLoginResponse(flow.authorization, response.values['code'] ?? '')
          if (!code) return yield* authError('invalid-response')
          const verifying = yield* verify(instanceId)
          yield* Deferred.succeed(flow.code, code)
          return verifying
        }, Effect.uninterruptible),
        complete: Effect.fn('HarnessAuth.complete')(function* ({ instanceId, flowId, callbackUrl }) {
          const { flow } = yield* active(instanceId, flowId)
          const interaction = snapshot(instanceId).interaction
          if (
            flow.authorizationKind !== 'loopback' ||
            !flow.authorization ||
            interaction?.type !== 'browser' ||
            interaction.requiresConsent ||
            flow.responding
          )
            return yield* authError('callback-rejected')
          const callback = antigravityLoopbackResponse(flow.authorization, callbackUrl)
          if (!callback) return yield* authError('callback-rejected')
          flow.responding = true
          return yield* Effect.gen(function* () {
            const delivered = yield* (options.forwardCallback ?? forwardAntigravityCallback)(callback)
            if (flows.get(instanceId) !== flow || snapshot(instanceId).phase !== 'waiting') return snapshot(instanceId)
            if (!delivered) return yield* authError('callback-rejected', 'Could not deliver the sign-in response.')
            return yield* verify(instanceId)
          }).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                flow.responding = false
              }),
            ),
          )
        }),
        cancel: Effect.fn('HarnessAuth.cancel')(function* ({ instanceId, flowId }) {
          const { fiber } = yield* active(instanceId, flowId)
          yield* Fiber.interrupt(fiber)
          return snapshot(instanceId)
        }),
        logout: Effect.fn('HarnessAuth.logout')(function* (id) {
          const configured = yield* instance(id)
          if (configured.driver !== 'antigravity' && configured.driver !== 'acp-registry')
            return yield* authError('not-supported')
          const release = activity.acquireAuth(id, configured.driver)
          if (!release) return yield* authError('busy')
          const logout = Effect.gen(function* () {
            const resolution = yield* resolve(id, configured)
            const launch =
              configured.driver === 'antigravity' ? yield* prepareSetupLaunch(options.userData, resolution) : resolution
            const { rpc, initialized } = yield* connect(launch)
            if (!initialized.info && !initialized.agentCapabilities?.auth?.logout)
              return yield* authError('not-supported')
            yield* rpc.request(initialized.info ? 'auth/logout' : 'logout', {})
          }).pipe(
            Effect.scoped,
            Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
            Effect.mapError(() => authError('logout-failed')),
          )
          return yield* withRelease(
            release,
            withInstanceStopped(id, logout).pipe(
              Effect.interruptible,
              Effect.timeoutOrElse({ duration: '300 seconds', orElse: () => Effect.fail(authError('logout-failed')) }),
              Effect.flatMap(() =>
                publish(id, {
                  phase: 'idle',
                  flowId: null,
                  interaction: null,
                  signedIn: false,
                  account: null,
                  message: 'Signed out.',
                }),
              ),
              Effect.tap(() => options.onChanged?.(id) ?? Effect.void),
            ),
          )
        }, Effect.uninterruptible),
      })
    }),
  )
}
