import { createHash } from 'node:crypto'

import * as Effect from 'effect/Effect'
import type * as ChildProcessSpawner from 'effect/process/ChildProcessSpawner'

import type { AgentDriverConnectOptions } from '@/core/ports/agent-driver.js'
import {
  HarnessConnectionResolutionError,
  type HarnessConnectionResolverOptions,
} from '@/core/ports/harness-connections.js'
import { which } from '@/infrastructure/agent-harnesses/detect.js'
import { resolveInstalledClaudeExecutable } from '@/infrastructure/agent-harnesses/drivers/claude/executable.js'
import { harnessSpecs } from '@/infrastructure/agent-harnesses/harnesses/index.js'
import type { HarnessSpec } from '@/infrastructure/agent-harnesses/harnesses/types.js'
import {
  discoverNativeHarnessExecutables,
  isValidatedNativeHarnessExecutable,
  type NativeExecutableDiscoveryOptions,
  type ValidatedNativeHarnessExecutable,
} from '@/infrastructure/agent-harnesses/native-executables.js'
import type { HarnessInstance, HarnessSnapshotService } from '@/infrastructure/agent-harnesses/snapshot.js'
import type { HarnessConnection, HarnessDriverId } from '@/shared/schemas/harness-connections.js'

import { sameHarnessExecutable, STALE_HARNESS_RUNTIME, UNAVAILABLE_ENVIRONMENT } from './runtime-settings.js'

export type { ValidatedNativeHarnessExecutable } from '@/infrastructure/agent-harnesses/native-executables.js'

export interface HarnessConnectionCatalogOptions {
  readonly instances: ReadonlyArray<HarnessInstance>
  /** The Electron executable used to launch bundled JavaScript ACP entries. */
  readonly runtimeExecutable: string
  readonly specs?: ReadonlyArray<HarnessSpec>
  readonly nativeExecutables?: ReadonlyArray<ValidatedNativeHarnessExecutable>
  readonly commandExists?: (command: string) => string | null
}

export interface HarnessConnectionCatalogRow {
  readonly connectionId: string
  readonly label: string
  readonly harnessKind: string
  readonly driverId: HarnessDriverId
  readonly provenance: 'path' | 'bundled' | 'native-discovery'
  readonly availability: 'available'
  /** Runtime capabilities remain unknown until a driver discovers them. */
  readonly capabilities: 'unknown'
}

export interface HarnessConnectionCatalog {
  readonly connections: ReadonlyArray<HarnessConnection>
  readonly rows: ReadonlyArray<HarnessConnectionCatalogRow>
  readonly launchSettings?: HarnessConnectionResolverOptions['launchSettings']
}

function connectionId(parts: ReadonlyArray<string>): string {
  const digest = createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 24)
  return `harness-acp-${digest}`
}

function nativeConnectionId(driverId: Exclude<HarnessDriverId, 'acp'>, instanceId: string): string {
  const digest = createHash('sha256')
    .update(JSON.stringify([driverId, instanceId]))
    .digest('hex')
    .slice(0, 24)
  return `harness-native-${digest}`
}

function detectedAcpConnection(
  instance: HarnessInstance,
  spec: HarnessSpec,
  runtimeExecutable: string,
  commandExists: (command: string) => string | null,
): { readonly connection: HarnessConnection; readonly row: HarnessConnectionCatalogRow } | undefined {
  if (spec.adapter.kind !== 'acp') return undefined

  const { info } = instance
  if (info.bundledEntry && !spec.bundled) return undefined
  const provenance = info.bundledEntry ? 'bundled' : 'path'
  const command = info.bundledEntry ? runtimeExecutable : info.bin
  const args = info.bundledEntry
    ? [info.bundledEntry, ...(spec.adapter.acpConfig.args ?? [])]
    : [...(spec.adapter.acpConfig.args ?? [])]
  // Bundled install paths change on app updates; persisted sessions retain this managed identity.
  const identity = ['acp', instance.instanceId, info.kind, provenance]
  if (provenance === 'path') {
    let identityPath = info.bin
    if (info.binaryOverride) {
      for (const name of spec.commands) {
        const detected = commandExists(name)
        if (!detected) continue
        if (sameHarnessExecutable(detected, info.binaryOverride)) identityPath = detected
        break
      }
    }
    identity.push(identityPath)
  }
  const id = connectionId(identity)
  const connection: HarnessConnection = Object.freeze({
    id,
    driverId: 'acp',
    command,
    args: Object.freeze(args),
    ...(info.bundledEntry ? { nodeRuntime: 'electron' as const } : {}),
  })
  const row: HarnessConnectionCatalogRow = Object.freeze({
    connectionId: id,
    label: info.displayName,
    harnessKind: info.kind,
    driverId: 'acp',
    provenance,
    availability: 'available',
    capabilities: 'unknown',
  })
  return { connection, row }
}

function nativeConnection(executable: ValidatedNativeHarnessExecutable): {
  readonly connection: HarnessConnection
  readonly row: HarnessConnectionCatalogRow
} {
  // The PATH slot is a managed authentication context, not a versioned install directory.
  // Revalidate the replacement binary on discovery, but keep persisted sessions bound to this slot.
  const id = nativeConnectionId(executable.driverId, executable.instanceId)
  const connection: HarnessConnection = Object.freeze({
    id,
    driverId: executable.driverId,
    command: executable.validatedExecutable,
  })
  const row: HarnessConnectionCatalogRow = Object.freeze({
    connectionId: id,
    label: executable.displayName,
    harnessKind: executable.harnessKind,
    driverId: executable.driverId,
    provenance: 'native-discovery',
    availability: 'available',
    capabilities: 'unknown',
  })
  return { connection, row }
}

/** Instance slot of the Claude Agent SDK connection. Persisted sessions stay bound to it across app updates. */
const CLAUDE_SDK_INSTANCE = 'claude:sdk'

function claudeSdkConnection(
  displayName: string,
  commandExists: (command: string) => string | null,
  binaryOverride?: string,
): {
  readonly connection: HarnessConnection
  readonly row: HarnessConnectionCatalogRow
} {
  const detected = binaryOverride ? resolveInstalledClaudeExecutable(process.platform, commandExists) : undefined
  const overridden = binaryOverride
    ? resolveInstalledClaudeExecutable(process.platform, commandExists, undefined, undefined, binaryOverride)
    : undefined
  const distinctOverride = binaryOverride && !sameHarnessExecutable(detected, overridden)
  const id = nativeConnectionId(
    'claude-agent-sdk',
    distinctOverride ? `${CLAUDE_SDK_INSTANCE}:${binaryOverride}` : CLAUDE_SDK_INSTANCE,
  )
  return {
    connection: Object.freeze({ id, driverId: 'claude-agent-sdk' }),
    row: Object.freeze({
      connectionId: id,
      label: displayName,
      harnessKind: 'claude',
      driverId: 'claude-agent-sdk',
      // The SDK runs its own bundled CLI, signed in with the user's Claude Code login.
      provenance: binaryOverride === undefined ? 'bundled' : 'native-discovery',
      availability: 'available',
      capabilities: 'unknown',
    }),
  }
}

/**
 * Build immutable launch definitions from the current detected inventory and trusted Harness specs.
 * an agent with a native driver is offered once, natively: Codex through its app server when a validated binary is
 * found, Claude Code through the Agent SDK. Their ACP adapters are kept only when no native route exists.
 */
export function createDetectedHarnessConnectionCatalog(
  options: HarnessConnectionCatalogOptions,
): HarnessConnectionCatalog {
  const specs = options.specs ?? harnessSpecs
  const commandExists = options.commandExists ?? which
  const specsByKind = new Map(specs.map(spec => [spec.kind, spec]))
  const inventory = new Map(options.instances.map(instance => [instance.info.kind, instance]))
  const available = options.instances.filter(instance => !instance.info.unavailable && instance.status !== 'disabled')
  const native = (options.nativeExecutables ?? available.flatMap(({ info }) => info.nativeExecutable ?? []))
    .filter(executable => {
      const instance = inventory.get(executable.harnessKind)
      return (
        !instance?.info.unavailable &&
        instance?.status !== 'disabled' &&
        (instance?.info.binaryOverride === undefined || executable.binaryOverride === instance.info.binaryOverride) &&
        isValidatedNativeHarnessExecutable(executable)
      )
    })
    .map(nativeConnection)
  const claude = available.find(instance => instance.info.kind === 'claude' && specsByKind.has('claude'))
  if (claude) native.push(claudeSdkConnection(claude.info.displayName, commandExists, claude.info.binaryOverride))
  const nativeKinds = new Set(native.map(entry => entry.row.harnessKind))
  const entries = available.flatMap(instance => {
    const spec = specsByKind.get(instance.info.kind)
    if (
      !spec ||
      instance.info.nativeOnly ||
      (instance.info.kind === 'codex' && instance.info.binaryOverride) ||
      nativeKinds.has(instance.info.kind)
    )
      return []
    const entry = detectedAcpConnection(instance, spec, options.runtimeExecutable, commandExists)
    return entry ? [entry] : []
  })
  entries.push(...native)

  const ids = new Set<string>()
  const launchSettings = new Map<
    string,
    Effect.Effect<NonNullable<AgentDriverConnectOptions['runtime']>, HarnessConnectionResolutionError>
  >()
  for (const { connection, row } of entries) {
    if (ids.has(connection.id)) {
      throw new HarnessConnectionResolutionError({
        code: 'duplicate-id',
        message: 'Harness connection catalog contains duplicate IDs.',
      })
    }
    ids.add(connection.id)
    const info = inventory.get(row.harnessKind)?.info
    const spec = specsByKind.get(row.harnessKind)
    launchSettings.set(
      connection.id,
      Effect.gen(function* () {
        const runtimeIsCurrent = info?.isRuntimeCurrent ?? Effect.succeed(true)
        if (!(yield* runtimeIsCurrent)) {
          return yield* new HarnessConnectionResolutionError({ code: 'not-found', message: STALE_HARNESS_RUNTIME })
        }
        const environment = info?.resolveEnvironment
          ? yield* info.resolveEnvironment.pipe(
              Effect.mapError(
                () => new HarnessConnectionResolutionError({ code: 'not-found', message: UNAVAILABLE_ENVIRONMENT }),
              ),
            )
          : {}
        const customModelIds = yield* info?.customModelIds ?? Effect.succeed([])
        if (!(yield* runtimeIsCurrent)) {
          return yield* new HarnessConnectionResolutionError({ code: 'not-found', message: STALE_HARNESS_RUNTIME })
        }
        return {
          args: info?.launchArgs ?? [],
          scrubEnv: spec?.scrubEnv ?? [],
          environment,
          customModelIds,
          ...(connection.driverId === 'claude-agent-sdk' && info?.binaryOverride
            ? { executable: info.binaryOverride }
            : {}),
        }
      }),
    )
  }

  return Object.freeze({
    connections: Object.freeze(entries.map(entry => entry.connection)),
    rows: Object.freeze(entries.map(entry => entry.row)),
    launchSettings,
  })
}

/** The host invokes this lazily; its composition root supplies the scoped platform spawner. */
export const loadDetectedHarnessConnections = Effect.fn('loadDetectedHarnessConnections')(function* (
  snapshot: HarnessSnapshotService,
  runtimeExecutable: string,
  nativeDiscovery: NativeExecutableDiscoveryOptions = {},
): Effect.fn.Return<ReadonlyArray<HarnessConnection>, unknown, ChildProcessSpawner.ChildProcessSpawner> {
  const rows = yield* snapshot.list()
  const instances = (yield* Effect.forEach(rows, row => snapshot.get(row.instanceId))).filter(
    instance => instance !== undefined,
  )
  const codex = instances.find(instance => instance.info.kind === 'codex')
  const nativeExecutables =
    codex?.info.unavailable || codex?.status === 'disabled'
      ? []
      : codex?.info.nativeExecutable
        ? [codex.info.nativeExecutable]
        : yield* discoverNativeHarnessExecutables({
            ...nativeDiscovery,
            ...(codex?.info.binaryOverride ? { binaryOverride: codex.info.binaryOverride } : {}),
          })
  return yield* Effect.try({
    try: () =>
      createDetectedHarnessConnectionCatalog({
        instances,
        runtimeExecutable,
        nativeExecutables,
      }).connections,
    catch: error => error,
  })
})
