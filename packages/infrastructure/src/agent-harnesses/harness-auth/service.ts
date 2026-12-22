import { randomUUID } from 'node:crypto'

import {
  type HarnessLaunch,
  type HarnessLauncherInput,
  HarnessLaunchers,
} from '@watchtower/core/ports/harness-launchers'
import { HarnessSettingsStore } from '@watchtower/core/ports/harness-settings'
import { HarnessSetupEvents } from '@watchtower/core/ports/harness-setup-events'
import type { HarnessAuthRpcError } from '@watchtower/shared/rpc/harness-auth'
import {
  type HarnessAuthCancelInput,
  type HarnessAuthCompleteInput,
  type HarnessAuthInteraction,
  type HarnessAuthMethod,
  type HarnessAuthRespondInput,
  type HarnessAuthStartInput,
  type HarnessAuthState,
  idleHarnessAuthState,
} from '@watchtower/shared/schemas/harness-auth'
import {
  type AntigravityAuthMethod,
  DEFAULT_ANTIGRAVITY_AUTH_METHOD,
} from '@watchtower/shared/schemas/harness-driver-config'
import * as Cause from 'effect/Cause'
import * as Context from 'effect/Context'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Fiber from 'effect/Fiber'
import * as Layer from 'effect/Layer'
import { ChildProcessSpawner } from 'effect/process'
import type * as Scope from 'effect/Scope'

import { antigravityAuthConfig } from '../antigravity/launcher.js'
import {
  type AntigravityAuthorization,
  antigravityLoginResponse,
  antigravityLoopbackResponse,
  forwardAntigravityCallback,
} from '../antigravity/oauth.js'
import { harnessInstanceRuntimeKey } from '../runtime-settings.js'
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
  /** Excludes new sessions until the effect finishes. */
  readonly withInstanceStopped?: <A, E, R>(
    instanceId: string,
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | HarnessAuthRpcError, R>
  /** Runs in the background once the instance accepts sessions again, so it can inspect the new account. */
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

/** A CLI without its own Gemini Enterprise method serves those accounts through its Google sign-in. */
function advertisedSignIn(configured: string, advertised: readonly RegistryAuthMethod[]): string | undefined {
  if (!advertised.length) return configured
  return [configured, DEFAULT_ANTIGRAVITY_AUTH_METHOD].find(id => advertised.some(method => method.id === id))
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
      /**
       * Methods a registry agent advertised, keyed by instance ID and valid only for the runtime key that
       * advertised them.
       */
      const discovered = new Map<string, { runtimeKey: string; methods: readonly RegistryAuthMethod[] }>()
      const discoveredMethods = (instanceId: string, configured: HarnessLauncherInput['instance']) => {
        const cached = discovered.get(instanceId)
        return cached?.runtimeKey === harnessInstanceRuntimeKey(configured) ? cached.methods : undefined
      }

      const snapshot = (instanceId: string) => states.get(instanceId) ?? idleHarnessAuthState(instanceId)
      const publish = Effect.fn('HarnessAuth.publish')(function* (id: string, patch: Partial<HarnessAuthState>) {
        const state = { ...snapshot(id), ...patch }
        states.set(id, state)
        yield* events.publishAuth(state)
        return state
      })
      const accountPending = options.onChanged !== undefined
      const changes = new Map<string, symbol>()
      const notifyChanged = (id: string) =>
        Effect.suspend(() => {
          if (!options.onChanged) return Effect.void
          const change = Symbol()
          changes.set(id, change)
          return options.onChanged(id).pipe(
            Effect.interruptible,
            // A later change interrupts this inspection, and its own answer is still to come.
            Effect.ensuring(
              Effect.suspend(() => (changes.get(id) === change ? publish(id, { accountPending: false }) : Effect.void)),
            ),
          )
        }).pipe(Effect.forkIn(scope, { startImmediately: true }))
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
        const launch = yield* prepareSetupLaunch(resolution)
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
          const methodId = advertisedSignIn(flow.methodId, registryAuthMethods(initialized))
          if (!methodId) return yield* authError('not-supported')
          yield* rpc
            .request(initialized.info ? 'auth/login' : 'authenticate', { methodId })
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
        discovered.set(flow.instanceId, { runtimeKey: harnessInstanceRuntimeKey(configured), methods: advertised })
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
            return { ...existing, methods: [methods[method]] }
          }
          if (configured.driver !== 'acp-registry') return existing
          // A state read never starts the agent: its methods are known only after a sign-in has started it.
          return { ...existing, methods: (discoveredMethods(id, configured) ?? []).map(registryMethod) }
        }),
        start: Effect.fn('HarnessAuth.start')(function* ({ instanceId, methodId }) {
          const configured = yield* instance(instanceId)
          const { driver } = configured
          if (driver !== 'antigravity' && driver !== 'acp-registry') return yield* authError('not-supported')
          const release = activity.acquireAuth(instanceId)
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
              const advertised = discoveredMethods(instanceId, configured) ?? []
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
            const initial = yield* publish(instanceId, {
              phase: 'starting',
              flowId: flow.id,
              methodId: method ?? null,
              methods: choices,
              interaction: null,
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
                      accountPending,
                      message: 'Signed in.',
                      interaction: null,
                    })
                    yield* notifyChanged(instanceId)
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
          const release = activity.acquireAuth(id)
          if (!release) return yield* authError('busy')
          const logout = Effect.gen(function* () {
            const launch = yield* prepareSetupLaunch(yield* resolve(id, configured))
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
                  accountPending,
                  message: 'Signed out.',
                }),
              ),
            ),
          ).pipe(Effect.tap(() => notifyChanged(id)))
        }, Effect.uninterruptible),
      })
    }),
  )
}
