import { agentDriverAccessModes, type AgentDriverFailure, ProtocolError } from '@watchtower/core/ports/agent-driver'
import type { AgentDriverRegistry } from '@watchtower/core/ports/agent-driver-registry'
import {
  HarnessConnectionResolutionError,
  HarnessConnectionResolver,
  type HarnessConnectionResolverOptions,
} from '@watchtower/core/ports/harness-connections'
import type { AgentPromptCatalog } from '@watchtower/shared/schemas/execution'
import { MAX_AGENT_CATALOG_CHOICES } from '@watchtower/shared/schemas/execution'
import type { HarnessConnection } from '@watchtower/shared/schemas/harness-connections'
import type { WorkspaceConnectionInspection } from '@watchtower/shared/schemas/workspace-connections'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import * as Scope from 'effect/Scope'

export interface ConnectionInspectionOptions {
  readonly resolverOptions?: HarnessConnectionResolverOptions
  readonly initializeDeadlineMs?: number
  readonly cleanupDeadlineMs?: number
}

export class ConnectionInspectionError extends Schema.TaggedError<ConnectionInspectionError>()(
  'ConnectionInspectionError',
  {
    message: Schema.Literals([
      'Connection inspection failed.',
      'Connection inspection timed out.',
      'Prompt catalog discovery timed out.',
      'Connection identity did not match the selected installation.',
      'Connection cleanup could not be confirmed.',
    ]),
  },
) {}

const timed = Effect.fnUntraced(function* <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  deadlineMs: number,
  message: ConnectionInspectionError['message'],
) {
  return yield* Effect.timeoutOption(effect, `${deadlineMs} millis`).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.fail(new ConnectionInspectionError({ message })),
        onSome: Effect.succeed,
      }),
    ),
  )
})

/** Inspect one selected immutable catalog entry in a short-lived Scope. */
export const inspectWorkspaceConnection = Effect.fn('inspectWorkspaceConnection')(function* (
  catalog: ReadonlyArray<HarnessConnection>,
  drivers: AgentDriverRegistry['Service'],
  connectionId: string,
  options: ConnectionInspectionOptions = {},
): Effect.fn.Return<
  WorkspaceConnectionInspection,
  ConnectionInspectionError | AgentDriverFailure | HarnessConnectionResolutionError
> {
  const initializeDeadlineMs = options.initializeDeadlineMs ?? 15_000
  const cleanupDeadlineMs = options.cleanupDeadlineMs ?? 5_000
  const selected = catalog.find(connection => connection.id === connectionId)
  if (!selected) return yield* new ConnectionInspectionError({ message: 'Connection inspection failed.' })

  return yield* Effect.scoped(
    Effect.gen(function* () {
      const resolverLayer = HarnessConnectionResolver.layer([selected], options.resolverOptions)
      const resolverContext = yield* Layer.build(resolverLayer)
      const resolver = Context.get(resolverContext, HarnessConnectionResolver)
      const driver = yield* drivers.resolve(selected.driverId)
      const connectOptions = yield* resolver.resolve(connectionId, selected.driverId)
      const connection = yield* timed(
        driver.connect(connectOptions),
        initializeDeadlineMs,
        'Connection inspection timed out.',
      )
      let cleanupConfirmed = false
      const closeConnection = Effect.fnUntraced(function* () {
        const result = yield* Effect.exit(
          Effect.timeoutOption(connection.close(cleanupDeadlineMs), `${cleanupDeadlineMs} millis`),
        )
        if (result._tag === 'Failure' || Option.isNone(result.value))
          return yield* new ConnectionInspectionError({ message: 'Connection cleanup could not be confirmed.' })
        cleanupConfirmed = true
      })
      const scope = yield* Effect.scope
      yield* Scope.addFinalizerExit(scope, () =>
        Effect.suspend(() => (cleanupConfirmed ? Effect.void : closeConnection())).pipe(Effect.orDie),
      )
      if (connection.identity.id !== connectionId || connection.identity.driverId !== selected.driverId) {
        yield* closeConnection()
        return yield* new ConnectionInspectionError({
          message: 'Connection identity did not match the selected installation.',
        })
      }

      const discovered = yield* Effect.exit(
        timed(connection.discover(), initializeDeadlineMs, 'Connection inspection timed out.'),
      )
      // The picker lists choices before the first message, so probe catalogs the passive discover left empty.
      // A failed or slow probe keeps the passive result and says so.
      const probing =
        discovered._tag === 'Success' &&
        connection.probeCatalog !== undefined &&
        (discovered.value.models.length === 0 ||
          discovered.value.modes.length === 0 ||
          discovered.value.configOptions === undefined ||
          discovered.value.configOptions.length === 0)
      const probed =
        probing && connection.probeCatalog
          ? yield* connection.probeCatalog().pipe(
              Effect.timeoutOption(`${Math.min(initializeDeadlineMs, 12_000)} millis`),
              Effect.map(Option.getOrUndefined),
              Effect.catch(() => Effect.succeed(undefined)),
            )
          : undefined
      yield* closeConnection()
      if (discovered._tag === 'Failure') return yield* Effect.failCause(discovered.cause)

      const capabilities = {
        ...discovered.value,
        configOptions: probed?.configOptions ?? discovered.value.configOptions,
        models: (discovered.value.models.length ? discovered.value.models : (probed?.models ?? [])).slice(
          0,
          MAX_AGENT_CATALOG_CHOICES,
        ),
        modes: (discovered.value.modes.length ? discovered.value.modes : (probed?.modes ?? [])).slice(
          0,
          MAX_AGENT_CATALOG_CHOICES,
        ),
      }
      // The Claude SDK only starts its CLI in a probe, so a probe that answered is the protocol evidence.
      const protocolState: 'initialized' | 'not-established' =
        selected.driverId === 'claude-agent-sdk' && probed === undefined ? 'not-established' : 'initialized'
      const choices: 'unknown' | 'session-scoped' = selected.driverId === 'acp' ? 'session-scoped' : 'unknown'
      const signIn = probed?.signIn
      let statusMessage = signIn?.message
      if (probing && probed === undefined) statusMessage = "Could not read this agent's models and sign-in status."
      else if (!signIn && selected.driverId === 'claude-agent-sdk')
        statusMessage = 'Could not verify the Claude sign-in status.'
      return {
        connectionId,
        driverId: selected.driverId,
        protocol: {
          state: protocolState,
          ...(protocolState === 'initialized' && connection.identity.protocolVersion
            ? { version: connection.identity.protocolVersion }
            : {}),
        },
        authentication: signIn?.status ?? ('unknown' as const),
        ...(signIn?.account && (signIn.account.label || signIn.account.email) ? { account: signIn.account } : {}),
        ...(statusMessage ? { statusMessage } : {}),
        accessModes: agentDriverAccessModes(driver),
        capabilities: {
          openSession: capabilities.openSession,
          loadSession: capabilities.loadSession,
          submit: capabilities.submit,
          interrupt: capabilities.interrupt,
          steer: capabilities.steer,
          respond: capabilities.respond,
          reconcile: capabilities.reconcile,
          models: {
            state: capabilities.models.length ? ('connection-scoped' as const) : choices,
            items: capabilities.models,
          },
          modes: {
            state: capabilities.modes.length ? ('connection-scoped' as const) : choices,
            items: capabilities.modes,
          },
          ...(capabilities.promptContent ? { promptContent: capabilities.promptContent } : {}),
          ...(capabilities.configOptions ? { configOptions: capabilities.configOptions } : {}),
        },
      }
    }),
  )
})

/** Discover the selected provider's workspace-scoped skills and slash commands in a disposable connection. */
export const discoverWorkspacePromptCatalog = Effect.fn('discoverWorkspacePromptCatalog')(function* (
  catalog: ReadonlyArray<HarnessConnection>,
  drivers: AgentDriverRegistry['Service'],
  connectionId: string,
  workspacePath: string,
  options: ConnectionInspectionOptions = {},
): Effect.fn.Return<
  AgentPromptCatalog,
  ConnectionInspectionError | AgentDriverFailure | HarnessConnectionResolutionError
> {
  const initializeDeadlineMs = options.initializeDeadlineMs ?? 15_000
  const cleanupDeadlineMs = options.cleanupDeadlineMs ?? 5_000
  const selected = catalog.find(connection => connection.id === connectionId)
  if (!selected) return yield* new ConnectionInspectionError({ message: 'Connection inspection failed.' })

  return yield* Effect.scoped(
    Effect.gen(function* () {
      const resolverContext = yield* Layer.build(HarnessConnectionResolver.layer([selected], options.resolverOptions))
      const resolver = Context.get(resolverContext, HarnessConnectionResolver)
      const driver = yield* drivers.resolve(selected.driverId)
      const resolved = yield* resolver.resolve(connectionId, selected.driverId)
      const connection = yield* timed(
        driver.connect(resolved),
        initializeDeadlineMs,
        'Connection inspection timed out.',
      )
      let cleanupConfirmed = false
      const closeConnection = Effect.fnUntraced(function* () {
        const result = yield* Effect.exit(
          Effect.timeoutOption(connection.close(cleanupDeadlineMs), `${cleanupDeadlineMs} millis`),
        )
        if (result._tag === 'Failure' || Option.isNone(result.value))
          return yield* new ConnectionInspectionError({ message: 'Connection cleanup could not be confirmed.' })
        cleanupConfirmed = true
      })
      const scope = yield* Effect.scope
      yield* Scope.addFinalizerExit(scope, () =>
        Effect.suspend(() => (cleanupConfirmed ? Effect.void : closeConnection())).pipe(Effect.orDie),
      )
      if (connection.identity.id !== connectionId || connection.identity.driverId !== selected.driverId) {
        yield* closeConnection()
        return yield* new ConnectionInspectionError({
          message: 'Connection identity did not match the selected installation.',
        })
      }
      if (!connection.discoverPromptCatalog) {
        yield* closeConnection()
        // The selected agent does not expose a workspace prompt catalog.
        return yield* new ProtocolError({ operation: 'discoverPromptCatalog', driver: selected.driverId })
      }
      const promptCatalog = yield* timed(
        connection.discoverPromptCatalog(workspacePath),
        initializeDeadlineMs,
        'Prompt catalog discovery timed out.',
      )
      yield* closeConnection()
      return promptCatalog
    }),
  )
})
