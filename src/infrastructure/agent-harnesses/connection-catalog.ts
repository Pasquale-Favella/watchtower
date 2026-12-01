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
import { isHarnessKind } from '@/shared/schemas/harness-drivers.js'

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
  readonly instanceId?: string
  readonly driver?: string
  readonly displayName?: string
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

type CatalogEntry = { readonly connection: HarnessConnection; readonly row: HarnessConnectionCatalogRow }

function instanceConnectionId(instanceId: string, driver: string): string {
  return connectionId(['instance', instanceId, driver])
}

function rowFor(
  connection: HarnessConnection,
  instanceId: string,
  driver: string,
  displayName: string,
  provenance: HarnessConnectionCatalogRow['provenance'],
): HarnessConnectionCatalogRow {
  return Object.freeze({
    connectionId: connection.id,
    instanceId,
    driver,
    displayName,
    label: displayName,
    harnessKind: driver,
    driverId: connection.driverId,
    provenance,
    availability: 'available',
    capabilities: 'unknown',
  })
}

function detectedAcpConnection(
  instance: HarnessInstance,
  spec: HarnessSpec,
  runtimeExecutable: string,
  commandExists: (command: string) => string | null,
): CatalogEntry | undefined {
  if (spec.adapter.kind !== 'acp') return undefined

  const { info } = instance
  if (info.bundledEntry && !spec.bundled) return undefined
  const provenance = info.bundledEntry ? 'bundled' : 'path'
  const command = info.bundledEntry ? runtimeExecutable : info.bin
  const args = info.bundledEntry
    ? [info.bundledEntry, ...(spec.adapter.acpConfig.args ?? [])]
    : [...(spec.adapter.acpConfig.args ?? [])]
  // Bundled install paths change on app updates; persisted sessions retain this managed identity.
  const extra = isHarnessKind(info.kind) && instance.instanceId !== info.kind
  const identity = ['acp', instance.instanceId, info.kind, provenance]
  if (!extra && provenance === 'path') {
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
  const id = extra ? instanceConnectionId(instance.instanceId, instance.info.kind) : connectionId(identity)
  const connection: HarnessConnection = Object.freeze({
    id,
    driverId: 'acp',
    command,
    args: Object.freeze(args),
    ...(info.bundledEntry ? { nodeRuntime: 'electron' as const } : {}),
  })
  return { connection, row: rowFor(connection, instance.instanceId, info.kind, info.displayName, provenance) }
}

function resolvedAcpConnection(instance: HarnessInstance): CatalogEntry | undefined {
  const { info, instanceId } = instance
  const launch = info.resolvedLaunch
  if (!launch) return undefined
  const connection: HarnessConnection = Object.freeze({
    id: instanceConnectionId(instanceId, info.kind),
    driverId: 'acp',
    command: launch.command,
    args: Object.freeze([...launch.args]),
  })
  return { connection, row: rowFor(connection, instanceId, info.kind, info.displayName, 'path') }
}

function nativeConnection(executable: ValidatedNativeHarnessExecutable, instance?: HarnessInstance): CatalogEntry {
  // The PATH slot is a managed authentication context; its ID survives updates and moves.
  const id =
    instance && instance.instanceId !== executable.harnessKind
      ? instanceConnectionId(instance.instanceId, instance.info.kind)
      : nativeConnectionId(executable.driverId, executable.instanceId)
  const connection: HarnessConnection = Object.freeze({
    id,
    driverId: executable.driverId,
    command: executable.validatedExecutable,
  })
  return {
    connection,
    row: rowFor(
      connection,
      instance?.instanceId ?? executable.harnessKind,
      executable.harnessKind,
      instance?.info.displayName ?? executable.displayName,
      'native-discovery',
    ),
  }
}

/** Instance slot of the Claude Agent SDK connection. Persisted sessions stay bound to it across app updates. */
const CLAUDE_SDK_INSTANCE = 'claude:sdk'

function claudeSdkConnection(
  { info, instanceId }: HarnessInstance,
  commandExists: (command: string) => string | null,
): CatalogEntry {
  const { binaryOverride } = info
  const detected = binaryOverride ? resolveInstalledClaudeExecutable(process.platform, commandExists) : undefined
  const overridden = binaryOverride
    ? resolveInstalledClaudeExecutable(process.platform, commandExists, undefined, undefined, binaryOverride)
    : undefined
  const distinctOverride = binaryOverride && !sameHarnessExecutable(detected, overridden)
  const id =
    instanceId !== 'claude'
      ? instanceConnectionId(instanceId, info.kind)
      : nativeConnectionId(
          'claude-agent-sdk',
          distinctOverride ? `${CLAUDE_SDK_INSTANCE}:${binaryOverride}` : CLAUDE_SDK_INSTANCE,
        )
  const connection = Object.freeze({ id, driverId: 'claude-agent-sdk' as const })
  return {
    connection,
    row: rowFor(connection, instanceId, 'claude', info.displayName, binaryOverride ? 'native-discovery' : 'bundled'),
  }
}

/**
 * Build immutable launch definitions from the current detected inventory and trusted Harness specs.
 * Each Codex instance uses its app server when a validated binary is found. Claude Code uses the Agent SDK.
 * The built-in ACP adapters are a fallback when a native route is unavailable.
 */
export function createDetectedHarnessConnectionCatalog(
  options: HarnessConnectionCatalogOptions,
): HarnessConnectionCatalog {
  const specs = options.specs ?? harnessSpecs
  const commandExists = options.commandExists ?? which
  const specsByKind = new Map(specs.map(spec => [spec.kind, spec]))
  const inventory = new Map(options.instances.map(instance => [instance.instanceId, instance]))
  const available = options.instances.filter(instance => !instance.info.unavailable && instance.status !== 'disabled')
  const native: CatalogEntry[] = []
  for (const executable of options.nativeExecutables ?? []) {
    const instance = inventory.get(executable.harnessKind)
    if (
      !instance?.info.unavailable &&
      instance?.status !== 'disabled' &&
      (instance?.info.binaryOverride === undefined || executable.binaryOverride === instance.info.binaryOverride) &&
      isValidatedNativeHarnessExecutable(executable)
    ) {
      native.push(nativeConnection(executable, instance))
    }
  }
  const explicitNativeIds = new Set(native.map(entry => entry.row.instanceId))
  const entries: CatalogEntry[] = []
  for (const instance of available) {
    const { info, instanceId } = instance
    if (explicitNativeIds.has(instanceId)) continue
    if (info.nativeExecutable && isValidatedNativeHarnessExecutable(info.nativeExecutable)) {
      native.push(nativeConnection(info.nativeExecutable, instance))
      continue
    }
    const spec = specsByKind.get(info.kind)
    if (info.kind === 'claude' && spec) {
      native.push(claudeSdkConnection(instance, commandExists))
      continue
    }
    const entry = info.resolvedLaunch
      ? resolvedAcpConnection(instance)
      : spec && !info.nativeOnly && !(info.kind === 'codex' && info.binaryOverride)
        ? detectedAcpConnection(instance, spec, options.runtimeExecutable, commandExists)
        : undefined
    if (entry) entries.push(entry)
  }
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
    const info = inventory.get(row.instanceId ?? row.harnessKind)?.info
    const launch = info?.resolvedLaunch
    const scrubEnv = specsByKind.get(row.harnessKind)?.scrubEnv ?? info?.scrubEnv ?? []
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
          : (launch?.env ?? {})
        const customModelIds = yield* info?.customModelIds ?? Effect.succeed([])
        if (!(yield* runtimeIsCurrent)) {
          return yield* new HarnessConnectionResolutionError({ code: 'not-found', message: STALE_HARNESS_RUNTIME })
        }
        return {
          args: info?.launchArgs ?? [],
          scrubEnv: [...scrubEnv, ...(launch?.scrubEnv ?? [])],
          ...(launch?.cwd === undefined ? {} : { cwd: launch.cwd }),
          environment,
          customModelIds,
          ...(launch?.prepareSession ? { prepareEnvironment: launch.prepareSession } : {}),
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

const currentInstances = Effect.fnUntraced(function* (snapshot: HarnessSnapshotService) {
  const rows = yield* snapshot.list()
  return (yield* Effect.forEach(rows, row => snapshot.get(row.instanceId))).filter(instance => instance !== undefined)
})

export const loadHarnessConnectionCatalog = Effect.fn('loadHarnessConnectionCatalog')(function* (
  snapshot: HarnessSnapshotService,
  runtimeExecutable: string,
) {
  const instances = yield* currentInstances(snapshot)
  return yield* Effect.try(() => createDetectedHarnessConnectionCatalog({ instances, runtimeExecutable }))
})

/** The host invokes this lazily; its composition root supplies the scoped platform spawner. */
export const loadDetectedHarnessConnections = Effect.fn('loadDetectedHarnessConnections')(function* (
  snapshot: HarnessSnapshotService,
  runtimeExecutable: string,
  nativeDiscovery: NativeExecutableDiscoveryOptions = {},
): Effect.fn.Return<ReadonlyArray<HarnessConnection>, unknown, ChildProcessSpawner.ChildProcessSpawner> {
  const instances = yield* currentInstances(snapshot)
  const codex = instances.find(instance => instance.instanceId === 'codex')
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
