import { Rpc, RpcGroup } from 'effect/rpc'
import * as Schema from 'effect/Schema'

import { updateStatusSchema } from '../schemas/updates.js'
import {
  agentSessionIdSchema,
  conversationIdSchema,
  projectIdSchema,
  taskIdSchema,
  workspaceCheckoutIdSchema,
} from '../schemas/workspace.js'
import { MachinesRpcGroup } from './machines.js'
import { StartScan } from './native.js'

/**
 * Two authenticated loopback connections (ADR 0060): on ServerHostRpcGroup the shell is the client,
 * on HostCapabilityRpcGroup it serves what only a native shell can do.
 */

const hostCapabilityMessages = {
  unavailable: 'The desktop shell is not available.',
  cancelled: 'The desktop shell cancelled the request.',
  failed: 'The desktop shell could not complete the request.',
} as const

/** Only the code crosses; the shell logs the cause. */
export class HostCapabilityError extends Schema.TaggedError<HostCapabilityError>()('HostCapabilityError', {
  code: Schema.Literals(['unavailable', 'cancelled', 'failed']),
}) {
  override get message(): string {
    return hostCapabilityMessages[this.code]
  }
}

export const hostFileFilterSchema = Schema.Struct({
  name: Schema.String,
  extensions: Schema.Array(Schema.String),
})

export const hostOpenDialogSchema = Schema.Struct({
  title: Schema.String,
  target: Schema.Literals(['file', 'directory']),
  filters: Schema.optional(Schema.Array(hostFileFilterSchema)),
})
export type HostOpenDialog = Schema.Schema.Type<typeof hostOpenDialogSchema>

export const hostSaveDialogSchema = Schema.Struct({
  title: Schema.String,
  defaultPath: Schema.String,
  filters: Schema.optional(Schema.Array(hostFileFilterSchema)),
})
export type HostSaveDialog = Schema.Schema.Type<typeof hostSaveDialogSchema>

export const hostBrowserSessionSchema = Schema.Struct({
  sessionId: agentSessionIdSchema,
  projectId: projectIdSchema,
  taskId: taskIdSchema,
  conversationId: conversationIdSchema,
  checkoutId: workspaceCheckoutIdSchema,
  workspacePath: Schema.String,
  generation: Schema.Int,
})
export type HostBrowserSession = Schema.Schema.Type<typeof hostBrowserSessionSchema>

export const hostMcpEndpointSchema = Schema.Struct({
  url: Schema.String,
  token: Schema.String,
})
export type HostMcpEndpoint = Schema.Schema.Type<typeof hostMcpEndpointSchema>

/** Served by the desktop shell; the server is the client. */
export const HostCapabilityRpcGroup = RpcGroup.make(
  Rpc.make('host:secret:available', { success: Schema.Boolean }),
  Rpc.make('host:secret:encrypt', {
    payload: { plaintext: Schema.String },
    success: Schema.String,
    error: HostCapabilityError,
  }),
  Rpc.make('host:secret:decrypt', {
    payload: { ciphertext: Schema.String },
    success: Schema.String,
    error: HostCapabilityError,
  }),
  Rpc.make('host:dialog:open', {
    payload: hostOpenDialogSchema,
    success: Schema.NullOr(Schema.String),
    error: HostCapabilityError,
  }),
  Rpc.make('host:dialog:save', {
    payload: hostSaveDialogSchema,
    success: Schema.NullOr(Schema.String),
    error: HostCapabilityError,
  }),
  Rpc.make('host:reveal', { payload: { path: Schema.String }, success: Schema.Void, error: HostCapabilityError }),
  /** Succeeds with the OS error text, empty when the file opened. */
  Rpc.make('host:open-path', { payload: { path: Schema.String }, success: Schema.String, error: HostCapabilityError }),
  Rpc.make('host:open-external', { payload: { url: Schema.String }, success: Schema.Void, error: HostCapabilityError }),
  /** Emits the endpoint once and holds it until the server interrupts the stream. */
  Rpc.make('host:browser:session', {
    payload: hostBrowserSessionSchema,
    success: hostMcpEndpointSchema,
    error: HostCapabilityError,
    stream: true,
  }),
)

/** Served by the server to the desktop shell. */
export const ServerHostRpcGroup = RpcGroup.make(
  StartScan,
  /** The shell binds a preview tab only to a known Task. */
  Rpc.make('host:task:exists', { payload: { taskId: taskIdSchema }, success: Schema.Boolean }),
  /** The current value, then each change. */
  Rpc.make('host:updates:automatic-checks', { success: Schema.Boolean, stream: true }),
  /** The shell owns the updater; the server carries its status on the lifecycle stream. */
  Rpc.make('host:updates:publish', { payload: { status: updateStatusSchema }, success: Schema.Void }),
  /** Starts a graceful shutdown; the shell then waits for the process to exit. */
  Rpc.make('host:shutdown', { success: Schema.Void }),
).merge(MachinesRpcGroup)

export const SERVER_RPC_PATH = '/rpc'
export const SERVER_CAPABILITIES_PATH = '/capabilities'
/** The same RPC as `SERVER_RPC_PATH`, answered by another machine's server (ADR 0068). */
export const machineRpcPath = (host: string): string => `/machines/${encodeURIComponent(host)}/rpc`
/** The second subprotocol carries the connection's token. */
export const SERVER_RPC_PROTOCOL = 'watchtower.rpc.v1'

/** Written to the server's stdin as one JSON line. */
export const serverBootstrapSchema = Schema.Struct({
  version: Schema.Literal(1),
  dataDir: Schema.String,
  appPath: Schema.String,
  appVersion: Schema.String,
  documentsDir: Schema.String,
  downloadsDir: Schema.String,
  isPackaged: Schema.Boolean,
  tokens: Schema.Struct({
    app: Schema.String,
    panel: Schema.String,
    beacon: Schema.String,
    host: Schema.String,
  }),
})
export type ServerBootstrap = Schema.Schema.Type<typeof serverBootstrapSchema>

export const SERVER_ENDPOINT_FILE = 'server.json'

/**
 * Written to the data directory while a standalone server runs, readable by its user only, so the command line finds
 * it. A server the shell launched writes none.
 */
export const serverEndpointFileSchema = Schema.Struct({
  version: Schema.Literal(1),
  pid: Schema.Int,
  port: Schema.Int,
  token: Schema.String,
  appVersion: Schema.String,
})
export type ServerEndpointFile = Schema.Schema.Type<typeof serverEndpointFileSchema>

export const serverFatalCodeSchema = Schema.Literals([
  'bootstrap-invalid',
  /** Another server owns the data directory; the ledger allows one writer (ADR 0023). */
  'data-dir-locked',
  'start-failed',
  /** The data layer failed after the endpoint was already listening. */
  'boot-failed',
])
export type ServerFatalCode = Schema.Schema.Type<typeof serverFatalCodeSchema>

/**
 * JSON lines, the server's only stdout output. `Listening` carries fresh tokens only when the
 * server runs standalone.
 */
export const serverProcessLineSchema = Schema.Union([
  Schema.TaggedStruct('Listening', {
    port: Schema.Int,
    tokens: Schema.optional(serverBootstrapSchema.fields.tokens),
  }),
  Schema.TaggedStruct('Fatal', { code: serverFatalCodeSchema }),
])
export type ServerProcessLine = Schema.Schema.Type<typeof serverProcessLineSchema>
